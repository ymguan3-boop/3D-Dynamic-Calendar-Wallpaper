using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Private companion memory (v4.4 Lite chapter 04).
// Stored apart from the official data (data.dat) in <install>\memory\: JSON -> GZip -> DPAPI (CurrentUser).
// Categories: S pinned (never removed automatically), A important, B general chat (may be summarised),
// C repeated small talk (merged), D temporary (expires). Limits use the real bytes on disk
// (main file + previous valid copy + temp file): 5 MB de-duplicate, 10 MB summarise old B, 15 MB full pass,
// 20 MB cap (only B/C/D may be evicted; when the rest still does not fit, new writes are refused).
// Contents are never written to logs; only counts and status codes.
public static class PlanetMemory {
  public static long DedupeAt = 5L << 20, SummarizeAt = 10L << 20, FullAt = 15L << 20, Cap = 20L << 20;
  static readonly object mlock = new object();
  static readonly byte[] Entropy = Encoding.UTF8.GetBytes("PlanetWallpaper.memory.v1");
  static readonly byte[] Head = Encoding.ASCII.GetBytes("PWMEM1");
  static readonly string[] Cats = { "S", "A", "B", "C", "D" };
  static string dir;
  static List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
  static Dictionary<string, object> fam = new Dictionary<string, object>();
  static Dictionary<string, List<int>> index = new Dictionary<string, List<int>>();
  static long lastRaw;
  static bool refused;            // the last write did not fit: reported as "full" until something is removed
  const long Headroom = 64 << 10;  // one more item must fit with room to spare (main file + backup)
  static readonly JavaScriptSerializer js = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
  static System.Threading.Timer timer;
  public static Action<string> Log = s => { };

  static string MainFile { get { return Path.Combine(dir, "memory.dat"); } }
  static string BackFile { get { return Path.Combine(dir, "memory.bak"); } }
  static string TempFile { get { return Path.Combine(dir, "memory.tmp"); } }

  public static void Init(string root) {
    lock (mlock) {
      dir = Path.Combine(root, "memory");
      Directory.CreateDirectory(dir);
      Load();
    }
    // daily idle check at low priority (also runs after writes)
    if (timer == null) timer = new System.Threading.Timer(_ => { try { lock (mlock) Maintain(false); } catch { } }, null, TimeSpan.FromMinutes(10), TimeSpan.FromHours(6));
  }

  // ---------- storage ----------
  static byte[] Pack(string text) {
    var ms = new MemoryStream();
    using (var gz = new GZipStream(ms, CompressionLevel.Optimal, true)) { var b = Encoding.UTF8.GetBytes(text); gz.Write(b, 0, b.Length); }
    byte[] enc = System.Security.Cryptography.ProtectedData.Protect(ms.ToArray(), Entropy, System.Security.Cryptography.DataProtectionScope.CurrentUser);
    var all = new byte[Head.Length + enc.Length];
    Buffer.BlockCopy(Head, 0, all, 0, Head.Length); Buffer.BlockCopy(enc, 0, all, Head.Length, enc.Length);
    return all;
  }
  static string Unpack(byte[] all) {
    for (int i = 0; i < Head.Length; i++) if (all.Length <= Head.Length || all[i] != Head[i]) throw new InvalidDataException("header");
    var enc = new byte[all.Length - Head.Length]; Buffer.BlockCopy(all, Head.Length, enc, 0, enc.Length);
    byte[] gzBytes = System.Security.Cryptography.ProtectedData.Unprotect(enc, Entropy, System.Security.Cryptography.DataProtectionScope.CurrentUser);
    using (var gz = new GZipStream(new MemoryStream(gzBytes), CompressionMode.Decompress))
    using (var r = new StreamReader(gz, Encoding.UTF8)) return r.ReadToEnd();
  }
  static bool TryLoad(string file) {
    try {
      if (!File.Exists(file)) return false;
      refused = false;
      var text = Unpack(File.ReadAllBytes(file));
      var d = js.Deserialize<Dictionary<string, object>>(text);
      var list = new List<Dictionary<string, object>>();
      object raw; if (d.TryGetValue("items", out raw) && raw is ArrayList) foreach (var o in (ArrayList)raw) { var it = o as Dictionary<string, object>; if (it != null) list.Add(it); }
      items = list;
      object f; fam = d.TryGetValue("fam", out f) && f is Dictionary<string, object> ? (Dictionary<string, object>)f : new Dictionary<string, object>();
      lastRaw = Encoding.UTF8.GetByteCount(text);
      return true;
    } catch { return false; }
  }
  static void Load() {
    // crash or a damaged file: fall back to the previous valid copy
    if (!TryLoad(MainFile)) { if (TryLoad(BackFile)) Log("memory.recovered_from_backup"); else { items = new List<Dictionary<string, object>>(); fam = new Dictionary<string, object>(); } }
    Reindex();
  }
  static void Save(bool purgeBackup) {
    var d = new Dictionary<string, object>(); d["v"] = 1; d["items"] = items; d["fam"] = fam;
    string text = js.Serialize(d); lastRaw = Encoding.UTF8.GetByteCount(text);
    byte[] packed = Pack(text);
    // Antivirus or the search indexer may hold a fresh file for a moment: retry, and if it still fails
    // go back to the last valid file on disk instead of keeping an in-memory state that was never saved.
    for (int attempt = 1; ; attempt++) {
      try {
        File.WriteAllBytes(TempFile, packed);                       // a failure here leaves the last valid file untouched
        if (File.Exists(MainFile)) File.Replace(TempFile, MainFile, BackFile); else File.Move(TempFile, MainFile);
        // after a delete the backup must not keep the removed text
        if (purgeBackup) File.Copy(MainFile, BackFile, true);
        return;
      } catch (IOException) {
        if (attempt >= 5) { Log("memory.write_failed"); try { File.Delete(TempFile); } catch { } Load(); throw; }
        System.Threading.Thread.Sleep(150 * attempt);
      } catch (UnauthorizedAccessException) {
        if (attempt >= 5) { Log("memory.write_failed"); try { File.Delete(TempFile); } catch { } Load(); throw; }
        System.Threading.Thread.Sleep(150 * attempt);
      }
    }
  }
  public static long DiskBytes() {
    long n = 0; foreach (var f in new[] { MainFile, BackFile, TempFile }) if (File.Exists(f)) n += new FileInfo(f).Length;
    return n;
  }

  // ---------- text helpers ----------
  static string Norm(string s) { return Regex.Replace((s ?? "").ToLowerInvariant(), "[\\s\\p{P}\\p{S}]+", ""); }
  static HashSet<string> Grams(string s) {
    var n = Norm(s); var g = new HashSet<string>();
    for (int i = 0; i + 1 < n.Length; i++) g.Add(n.Substring(i, 2));
    if (n.Length == 1) g.Add(n);
    return g;
  }
  static bool Negated(string s) { return Regex.IsMatch(s ?? "", "不|沒|別|討厭|不要|never|not"); }
  static string S(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? v.ToString() : null; }
  static int I(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is int ? (int)v : 0; }
  static DateTime T(Dictionary<string, object> d, string k) { DateTime t; return DateTime.TryParse(S(d, k), null, System.Globalization.DateTimeStyles.RoundtripKind, out t) ? t : DateTime.MinValue; }
  static string Now() { return DateTime.UtcNow.ToString("o"); }
  // last time the user said or confirmed it (falls back to the creation time)
  static DateTime Last(Dictionary<string, object> d) { DateTime u = T(d, "updated"), c = T(d, "created"); return u > c ? u : c; }
  // how long memories are kept, in days (0 = forever); set from the user's settings
  public static int KeepDays = 0;
  static int Rank(string cat) { return Array.IndexOf(Cats, cat); }   // lower = more important
  static void Reindex() {
    index = new Dictionary<string, List<int>>();
    for (int i = 0; i < items.Count; i++) foreach (var g in Grams(S(items[i], "text"))) { List<int> l; if (!index.TryGetValue(g, out l)) index[g] = l = new List<int>(); l.Add(i); }
  }
  // candidates that share bigrams with the text, with the Jaccard similarity
  static List<KeyValuePair<int, double>> Similar(string text, double min) {
    var q = Grams(text); var shared = new Dictionary<int, int>();
    foreach (var g in q) { List<int> l; if (index.TryGetValue(g, out l)) foreach (var i in l) { int c; shared.TryGetValue(i, out c); shared[i] = c + 1; } }
    var res = new List<KeyValuePair<int, double>>();
    foreach (var kv in shared) {
      if (kv.Key >= items.Count) continue;
      int other = Grams(S(items[kv.Key], "text")).Count;
      double j = kv.Value / (double)(q.Count + other - kv.Value);
      if (j >= min) res.Add(new KeyValuePair<int, double>(kv.Key, j));
    }
    res.Sort((a, b) => b.Value.CompareTo(a.Value));
    return res;
  }
  public static string Classify(string text) {
    if (Regex.IsMatch(text, "生日|紀念日|週年|永遠|一定要記得|千萬別忘|很重要|過敏")) return "S";
    if (Regex.IsMatch(text, "今天|等一下|待會|這次|剛剛")) return "D";
    if (Regex.IsMatch(text, "喜歡|愛|討厭|最愛|習慣|叫我|住在|養了|工作|職業|名字")) return "A";
    return "B";
  }
  static bool ValidText(string t) { return !string.IsNullOrWhiteSpace(t) && t.Length <= 500 && !Regex.IsMatch(t, "[\\u0000-\\u0008\\u000b-\\u001f]"); }

  // ---------- write ----------
  // returns { ok, id, merged?, conflict? } or { error }
  public static Dictionary<string, object> Add(string text, string cat, string source, bool confirmed) {
    lock (mlock) {
      var r = new Dictionary<string, object>();
      text = (text ?? "").Trim();
      if (!ValidText(text)) { r["error"] = "bad_text"; return r; }
      if (cat == null || Rank(cat) < 0) cat = Classify(text);
      if (DiskBytes() + Headroom >= Cap) { Maintain(true); if (DiskBytes() + Headroom >= Cap) { refused = true; Log("memory.full"); r["error"] = "memory_full"; return r; } }
      string key = Norm(text);
      foreach (var kv in Similar(text, 0.6)) {
        var it = items[kv.Key];
        bool opposite = Norm(S(it, "text")) != key && Negated(S(it, "text")) != Negated(text);
        if (!opposite && kv.Value < 0.8) continue;                 // 不夠像：當成新的記憶
        if (opposite) {
          // 「喜歡咖啡」和「不喜歡咖啡」：不自動合併，留給使用者確認
          var c = NewItem(text, cat, source, false); c["conflict"] = S(it, "id"); items.Add(c); Reindex(); Save(false);
          r["ok"] = true; r["id"] = c["id"]; r["conflict"] = S(it, "id"); Log("memory.add conflict"); return r;
        }
        // 重複：保留較新的說法與較重要的分類，次數加一
        it["text"] = text.Length >= S(it, "text").Length || Norm(S(it, "text")) == key ? text : S(it, "text");
        if (Rank(cat) < Rank(S(it, "cat"))) it["cat"] = cat;
        it["updated"] = Now(); it["count"] = I(it, "count") + 1;
        if (confirmed) it["confirmed"] = true;
        Reindex(); Save(false); AfterWrite();
        r["ok"] = true; r["id"] = S(it, "id"); r["merged"] = true; Log("memory.add merged"); return r;
      }
      var n = NewItem(text, cat, source, confirmed); items.Add(n); Reindex(); Save(false); AfterWrite();
      r["ok"] = true; r["id"] = n["id"]; Log("memory.add " + cat);
      return r;
    }
  }
  static Dictionary<string, object> NewItem(string text, string cat, string source, bool confirmed) {
    var d = new Dictionary<string, object>();
    d["id"] = "m" + DateTime.UtcNow.Ticks.ToString("x") + Guid.NewGuid().ToString("N").Substring(0, 6);
    d["text"] = text; d["cat"] = cat; d["source"] = source ?? "user"; d["confirmed"] = confirmed; d["count"] = 1;
    d["created"] = Now(); d["updated"] = d["created"];
    if (cat == "D") d["expires"] = DateTime.UtcNow.AddDays(7).ToString("o");
    return d;
  }
  // test helper: add many items with one save (synthetic data only)
  public static int AddBatch(IList<string> texts, string cat, int ageDays) {
    lock (mlock) {
      int n = 0;
      foreach (var t in texts) {
        if (!ValidText(t)) continue;
        if (DiskBytes() + Headroom >= Cap) { refused = true; break; }
        var it = NewItem(t, cat, "test", true); var when = DateTime.UtcNow.AddDays(-ageDays).ToString("o"); it["created"] = when; it["updated"] = when;
        if (cat == "D") it["expires"] = DateTime.UtcNow.AddDays(ageDays > 7 ? -1 : 7).ToString("o");
        items.Add(it); n++;
      }
      Reindex(); Save(false); AfterWrite();
      // the batch went past the cap: give back the part that does not fit (it was never accepted)
      int added = n;
      while (DiskBytes() > Cap && added > 0) {
        int drop = Math.Max(1, added / 20);
        items.RemoveRange(items.Count - drop, drop); added -= drop; n -= drop; refused = true;
        Reindex(); Save(true);
      }
      return n;
    }
  }
  public static bool Update(string id, string text, string cat, bool? confirmed) {
    lock (mlock) {
      var it = items.Find(x => S(x, "id") == id); if (it == null) return false;
      if (text != null) { if (!ValidText(text)) return false; it["text"] = text.Trim(); }
      if (cat != null && Rank(cat) >= 0) it["cat"] = cat;
      if (confirmed.HasValue) { it["confirmed"] = confirmed.Value; if (confirmed.Value) it.Remove("conflict"); }
      it["updated"] = Now(); Reindex(); Save(true); Log("memory.update");
      return true;
    }
  }
  public static int Delete(string id, bool all) {
    lock (mlock) {
      int n = all ? items.Count : items.RemoveAll(x => S(x, "id") == id);
      if (all) items.Clear();
      if (n > 0) { Reindex(); Save(true); refused = false; Log("memory.delete " + n); }
      return n;
    }
  }

  // ---------- maintenance ----------
  static void AfterWrite() { if (DiskBytes() >= DedupeAt) Maintain(false); }
  // returns a short report (counts only)
  public static Dictionary<string, object> Maintain(bool force) {
    lock (mlock) {
      var rep = new Dictionary<string, object>(); long before = DiskBytes(); rep["before"] = before;
      int expired = items.RemoveAll(x => S(x, "cat") == "D" && T(x, "expires") != DateTime.MinValue && T(x, "expires") < DateTime.UtcNow);
      // retention chosen by the user (0 = keep forever); pinned memories (S) are never removed automatically
      int aged = 0;
      if (KeepDays > 0) {
        DateTime limit = DateTime.UtcNow.AddDays(-KeepDays);
        aged = items.RemoveAll(x => S(x, "cat") != "S" && Last(x) < limit);
        expired += aged;
      }
      rep["aged"] = aged;
      int deduped = 0, summarised = 0, evicted = 0, merged = 0;
      if (force || before >= DedupeAt) deduped = Dedupe();
      if (force || before >= SummarizeAt) summarised = Summarize(before >= FullAt || force ? 1 : 14);
      if (force || before >= FullAt) merged = MergeSmallTalk();
      Reindex();
      if (expired + deduped + summarised + merged > 0) Save(true);
      // over the cap: drop only low-importance content, oldest first (D, then C, then B)
      foreach (var cat in new[] { "D", "C", "B" }) {
        while (DiskBytes() >= Cap) {
          var victims = items.FindAll(x => S(x, "cat") == cat);
          if (victims.Count == 0) break;
          victims.Sort((a, b) => T(a, "updated").CompareTo(T(b, "updated")));
          int drop = Math.Max(1, victims.Count / 10);
          for (int i = 0; i < drop; i++) items.Remove(victims[i]);
          evicted += drop; Reindex(); Save(true);
        }
      }
      rep["expired"] = expired; rep["deduped"] = deduped; rep["summarised"] = summarised; rep["mergedSmallTalk"] = merged; rep["evicted"] = evicted;
      if (evicted + expired + summarised + deduped + merged > 0) refused = false;
      rep["after"] = DiskBytes(); rep["full"] = refused || DiskBytes() + Headroom >= Cap;
      if (expired + deduped + summarised + merged + evicted > 0) Log("memory.maintain e" + expired + " d" + deduped + " s" + summarised + " m" + merged + " x" + evicted);
      return rep;
    }
  }
  static int Dedupe() {
    var seen = new Dictionary<string, Dictionary<string, object>>(); int removed = 0;
    var keep = new List<Dictionary<string, object>>();
    foreach (var it in items) {
      string k = Norm(S(it, "text")); Dictionary<string, object> first;
      if (seen.TryGetValue(k, out first)) {
        first["count"] = I(first, "count") + Math.Max(1, I(it, "count"));
        if (Rank(S(it, "cat")) < Rank(S(first, "cat"))) first["cat"] = S(it, "cat");
        if (T(it, "updated") > T(first, "updated")) first["updated"] = S(it, "updated");
        removed++;
      } else { seen[k] = it; keep.Add(it); }
    }
    items = keep; return removed;
  }
  // extractive digest per day for general chat older than N days: keeps the original sentences only, no invented facts
  static int Summarize(int olderThanDays) {
    var limit = DateTime.UtcNow.AddDays(-olderThanDays);
    var groups = new Dictionary<string, List<Dictionary<string, object>>>();
    foreach (var it in items) if (S(it, "cat") == "B" && S(it, "source") != "summary" && T(it, "created") < limit) {
      string day = T(it, "created").ToLocalTime().ToString("yyyy-MM-dd"); List<Dictionary<string, object>> l;
      if (!groups.TryGetValue(day, out l)) groups[day] = l = new List<Dictionary<string, object>>(); l.Add(it);
    }
    int removed = 0;
    foreach (var kv in groups) {
      if (kv.Value.Count < 2) continue;
      // score sentences by how many frequent bigrams of the day they contain; keep the best three
      var freq = new Dictionary<string, int>();
      foreach (var it in kv.Value) foreach (var g in Grams(S(it, "text"))) { int c; freq.TryGetValue(g, out c); freq[g] = c + 1; }
      var scored = kv.Value.ConvertAll(it => { double s = 0; var gs = Grams(S(it, "text")); foreach (var g in gs) s += freq[g]; return new KeyValuePair<double, string>(s / Math.Max(1, gs.Count), S(it, "text")); });
      scored.Sort((a, b) => b.Key.CompareTo(a.Key));
      var picked = new List<string>(); int len = 0;
      foreach (var p in scored) { if (picked.Count >= 3 || len > 300) break; string t = p.Value.Length > 120 ? p.Value.Substring(0, 120) + "…" : p.Value; picked.Add(t); len += t.Length; }
      var digest = NewItem("（" + kv.Key + " 聊天摘要，共 " + kv.Value.Count + " 則）" + string.Join(" ／ ", picked.ToArray()), "B", "summary", true);
      digest["created"] = S(kv.Value[0], "created"); digest["count"] = kv.Value.Count;
      foreach (var it in kv.Value) items.Remove(it);
      items.Add(digest); removed += kv.Value.Count - 1;
    }
    return removed;
  }
  static int MergeSmallTalk() {
    var c = items.FindAll(x => S(x, "cat") == "C");
    if (c.Count < 2) return 0;
    var keep = c[c.Count - 1]; int total = 0;
    foreach (var it in c) total += Math.Max(1, I(it, "count"));
    foreach (var it in c) if (it != keep) items.Remove(it);
    keep["count"] = total; keep["updated"] = Now();
    return c.Count - 1;
  }

  // ---------- read ----------
  // keyword (bigram) relevance with category and recency weight; no vector model
  public static List<Dictionary<string, object>> Recall(string q, int k) {
    lock (mlock) {
      var res = new List<Dictionary<string, object>>();
      var qs = Grams(q); if (qs.Count == 0) return res;
      var score = new Dictionary<int, double>();
      foreach (var g in qs) {
        List<int> l; if (!index.TryGetValue(g, out l)) continue;
        double idf = Math.Log(1 + items.Count / (double)l.Count);
        foreach (var i in l) { double s; score.TryGetValue(i, out s); score[i] = s + idf; }
      }
      var list = new List<KeyValuePair<int, double>>();
      foreach (var kv in score) {
        var it = items[kv.Key];
        double coverage = kv.Value / qs.Count;
        double ageDays = Math.Max(0, (DateTime.UtcNow - T(it, "updated")).TotalDays);
        double w = coverage * (1 + 0.15 * Math.Pow(0.5, ageDays / 30)) * (S(it, "cat") == "S" ? 1.3 : S(it, "cat") == "A" ? 1.15 : 1);
        list.Add(new KeyValuePair<int, double>(kv.Key, w));
      }
      list.Sort((a, b) => b.Value.CompareTo(a.Value));
      foreach (var kv in list) {
        if (res.Count >= k || kv.Value < 0.35) break;
        var copy = new Dictionary<string, object>(items[kv.Key]); copy["score"] = Math.Round(kv.Value, 3); res.Add(copy);
      }
      return res;
    }
  }
  public static Dictionary<string, object> List(string q, string cat, int offset, int limit) {
    lock (mlock) {
      var src = string.IsNullOrEmpty(q) ? new List<Dictionary<string, object>>(items) : Recall(q, 200);
      if (!string.IsNullOrEmpty(cat)) src = src.FindAll(x => S(x, "cat") == cat);
      if (string.IsNullOrEmpty(q)) src.Sort((a, b) => { int c = Rank(S(a, "cat")).CompareTo(Rank(S(b, "cat"))); return c != 0 ? c : T(b, "updated").CompareTo(T(a, "updated")); });
      var d = new Dictionary<string, object>(); d["total"] = src.Count;
      d["items"] = src.GetRange(Math.Min(offset, src.Count), Math.Max(0, Math.Min(limit, src.Count - Math.Min(offset, src.Count))));
      return d;
    }
  }
  public static Dictionary<string, object> Stats() {
    lock (mlock) {
      var d = new Dictionary<string, object>(); var by = new Dictionary<string, int>();
      foreach (var c in Cats) by[c] = 0;
      int conflicts = 0; foreach (var it in items) { string c = S(it, "cat"); if (c != null && by.ContainsKey(c)) by[c]++; if (S(it, "conflict") != null) conflicts++; }
      d["items"] = items.Count; d["byCategory"] = by; d["conflicts"] = conflicts;
      d["diskBytes"] = DiskBytes(); d["uncompressedBytes"] = lastRaw; d["capBytes"] = Cap;
      d["thresholds"] = new long[] { DedupeAt, SummarizeAt, FullAt, Cap }; d["full"] = refused || DiskBytes() + Headroom >= Cap;
      d["familiarity"] = Familiarity();
      return d;
    }
  }

  // ---------- familiarity: counts only the days the user chose to talk; never decreases ----------
  public static Dictionary<string, object> Touch() {
    lock (mlock) {
      string today = DateTime.Now.ToString("yyyy-MM-dd");
      object raw; var days = fam.TryGetValue("days", out raw) && raw is ArrayList ? (ArrayList)raw : new ArrayList();
      if (!days.Contains(today)) { days.Add(today); fam["days"] = days; fam["total"] = (fam.ContainsKey("total") && fam["total"] is int ? (int)fam["total"] : 0) + 1; if (days.Count > 60) days.RemoveRange(0, days.Count - 60); Save(false); }
      return Familiarity();
    }
  }
  static Dictionary<string, object> Familiarity() {
    int total = fam.ContainsKey("total") && fam["total"] is int ? (int)fam["total"] : 0;
    var d = new Dictionary<string, object>(); d["days"] = total; d["level"] = total >= 14 ? 3 : total >= 5 ? 2 : total >= 2 ? 1 : 0;
    return d;
  }

  // ---------- encrypted export (passphrase, AES-256-CBC + HMAC-SHA256, PBKDF2 200k) ----------
  public static string Export(string pass) {
    lock (mlock) {
      var d = new Dictionary<string, object>(); d["v"] = 1; d["items"] = items; d["exported"] = Now();
      byte[] plain = Encoding.UTF8.GetBytes(js.Serialize(d));
      var salt = new byte[16]; var iv = new byte[16];
      using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) { rng.GetBytes(salt); rng.GetBytes(iv); }
      byte[] key;
      using (var kdf = new System.Security.Cryptography.Rfc2898DeriveBytes(pass, salt, 200000)) key = kdf.GetBytes(64);
      var encKey = new byte[32]; var macKey = new byte[32]; Buffer.BlockCopy(key, 0, encKey, 0, 32); Buffer.BlockCopy(key, 32, macKey, 0, 32);
      byte[] cipher;
      using (var aes = System.Security.Cryptography.Aes.Create()) { aes.Key = encKey; aes.IV = iv; using (var e = aes.CreateEncryptor()) cipher = e.TransformFinalBlock(plain, 0, plain.Length); }
      byte[] mac; using (var h = new System.Security.Cryptography.HMACSHA256(macKey)) { var m = new byte[iv.Length + cipher.Length]; Buffer.BlockCopy(iv, 0, m, 0, iv.Length); Buffer.BlockCopy(cipher, 0, m, iv.Length, cipher.Length); mac = h.ComputeHash(m); }
      var o = new Dictionary<string, object>(); o["format"] = "PlanetWallpaper-memory-export-v1"; o["kdf"] = "PBKDF2-SHA1-200000"; o["cipher"] = "AES-256-CBC+HMAC-SHA256";
      o["salt"] = Convert.ToBase64String(salt); o["iv"] = Convert.ToBase64String(iv); o["data"] = Convert.ToBase64String(cipher); o["mac"] = Convert.ToBase64String(mac);
      Log("memory.export " + items.Count);
      return js.Serialize(o);
    }
  }
}
