// PlanetAi: local AI service and security gateway for the planet wallpaper (compiled together with LPW by lpw.ps1).
// C# 5 only (Windows PowerShell 5.1 Add-Type). No content of conversations, recordings or tokens is ever logged.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

public sealed class AiResponse {
  public int Code = 200; public string Type = "application/json; charset=utf-8"; public byte[] Body = new byte[0];
  public static AiResponse Json(int code, string json) { var r = new AiResponse(); r.Code = code; r.Body = Encoding.UTF8.GetBytes(json); return r; }
}

public static class PlanetAi {
  public const string Origin = "http://127.0.0.1:47826";
  public const string HostName = "127.0.0.1:47826";
  public static readonly string SessionToken = NewToken();
  static string root, logFile;
  static readonly object sync = new object();
  static readonly JavaScriptSerializer json = new JavaScriptSerializer();

  // ---------- policy (machine first, then user); front-end parameters cannot change these ----------
  public static bool LockOfficial = false, AllowDevice = false, AllowCloud = false;
  const string GroqUrl = "https://api.groq.com/openai/v1/chat/completions";
  static string KeyFile { get { return Path.Combine(root, "groq-key.dat"); } }
  static bool HasKey { get { return File.Exists(KeyFile); } }
  static int voiceRequested;
  static DateTime lastChatPoll, lastChatRequest;
  // The regular wallpaper package has no chat page: the AI routes then stay off (only /ai/status answers).
  public static bool Enabled = false;
  static Dictionary<string, object> settings = new Dictionary<string, object>();

  static string NewToken() {
    var b = new byte[24];
    using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) rng.GetBytes(b);
    return BitConverter.ToString(b).Replace("-", "").ToLowerInvariant();
  }

  public static void Configure(string dir, bool lockOfficial, bool allowDevice, bool allowCloud, string cloudUrl) {
    root = dir; logFile = Path.Combine(dir, "ai-log.txt");
    Enabled = File.Exists(Path.Combine(dir, "princess-chat.html"));
    LockOfficial = lockOfficial; AllowDevice = allowDevice; AllowCloud = allowCloud;
    TrimLog(14);
    LoadSettings();
    MigrateData();
    PlanetMemory.Log = Log;
    PlanetMemory.KeepDays = Int("memKeepDays");
    try { PlanetMemory.Init(dir); } catch { Log("memory.init_error"); }
    if (Enabled) StartGoogleTimer();
    Log("service.start lock=" + (LockOfficial ? 1 : 0) + " device=" + (AllowDevice ? 1 : 0) + " cloud=" + (AllowCloud ? 1 : 0) + " cloudUrl=" + (HasKey ? 1 : 0));
  }

  // ---------- logging: time + status code only ----------
  public static void Log(string code) {
    try { lock (sync) File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + code + "\r\n"); } catch { }
  }
  static void TrimLog(int days) {
    try {
      if (!File.Exists(logFile)) return;
      var keep = new List<string>(); DateTime limit = DateTime.Now.AddDays(-days);
      foreach (var line in File.ReadAllLines(logFile)) {
        DateTime t; if (line.Length >= 19 && DateTime.TryParse(line.Substring(0, 19), out t) && t >= limit) keep.Add(line);
      }
      if (keep.Count > 5000) keep = keep.GetRange(keep.Count - 5000, 5000);
      File.WriteAllLines(logFile, keep.ToArray());
    } catch { }
  }
  public static void ClearLogs(string wallpaperLog) {
    try { lock (sync) { File.WriteAllText(logFile, ""); if (wallpaperLog != null && File.Exists(wallpaperLog)) File.WriteAllText(wallpaperLog, ""); } } catch { }
    Log("log.cleared");
  }

  // ---------- request gate: Host, Origin, Sec-Fetch-Site, session token ----------
  static string Header(string[] headers, string name) {
    string prefix = name + ":";
    foreach (var h in headers) if (h.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return h.Substring(prefix.Length).Trim();
    return null;
  }
  public static bool IsStatic(string path) {
    return path.StartsWith("/ai/lib/", StringComparison.Ordinal) || path.StartsWith("/ai/models/", StringComparison.Ordinal);
  }
  // Returns null when the request may continue, otherwise a short reason (logged, never echoed with content).
  public static string Gate(string method, string path, string[] headers) {
    string host = Header(headers, "Host");
    if (host == null || !host.Equals(HostName, StringComparison.OrdinalIgnoreCase)) return "host";
    if (path == "/ping") return null;
    string origin = Header(headers, "Origin");
    if (origin != null && origin != Origin) return "origin";
    string site = Header(headers, "Sec-Fetch-Site");
    // A top-level navigation to one of our own pages (for example from the open-control.html start page) is allowed;
    // other sites still cannot read anything because no response carries Access-Control-Allow-Origin.
    bool pageNav = method == "GET" && origin == null && Header(headers, "Sec-Fetch-Mode") == "navigate" &&
      (path == "/index.html" || path == "/control.html" || path == "/princess-chat.html" || path == "/oauth/google");
    if (site != null && site != "same-origin" && site != "none" && !pageNav) return "site";
    if (method != "GET" && method != "POST") return "method";
    bool needsSession = path == "/data" || path.StartsWith("/manager-", StringComparison.Ordinal) ||
      (path.StartsWith("/ai/", StringComparison.Ordinal) && path != "/ai/feed" && !IsStatic(path));
    if (needsSession) {
      string token = Header(headers, "X-Planet-Session");
      if (token == null || !FixedEquals(token, SessionToken)) return "session";
    }
    return null;
  }
  static bool FixedEquals(string a, string b) {
    if (a.Length != b.Length) return false;
    int d = 0; for (int i = 0; i < a.Length; i++) d |= a[i] ^ b[i];
    return d == 0;
  }
  public static byte[] InjectSession(byte[] html) {
    return Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(html).Replace("__PLANET_SESSION__", SessionToken));
  }
  public static string SecurityHeaders(bool html) {
    string h = "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCross-Origin-Resource-Policy: same-origin\r\n";
    if (html) h += "Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval'; " +
      "worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; " +
      "font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'\r\nX-Frame-Options: DENY\r\n";
    return h;
  }

  // ---------- static AI files (whitelisted folders and extensions, no traversal) ----------
  public static AiResponse Static(string path) {
    if (!Regex.IsMatch(path, "^/ai/(lib|models)/[A-Za-z0-9._-]+$") || path.Contains("..")) return null;
    string file = Path.Combine(root, path.Substring(1).Replace('/', Path.DirectorySeparatorChar));
    if (!File.Exists(file)) return null;
    string ext = Path.GetExtension(file).ToLowerInvariant();
    string type = ext == ".js" || ext == ".mjs" ? "text/javascript; charset=utf-8" : ext == ".wasm" ? "application/wasm" : ext == ".onnx" ? "application/octet-stream" :
      ext == ".gz" || ext == ".tgz" ? "application/gzip" : ext == ".bcmap" ? "application/octet-stream" : ext == ".json" ? "application/json; charset=utf-8" : null;
    if (type == null) return null;
    var r = new AiResponse(); r.Type = type; r.Body = File.ReadAllBytes(file); return r;
  }

  // ---------- DPAPI-protected data store (replaces plain data.json) ----------
  static readonly byte[] Entropy = Encoding.UTF8.GetBytes("PlanetWallpaper.data.v1");
  const string Magic = "PWDP1\n";
  static string DataFile { get { return Path.Combine(root, "data.dat"); } }
  static void WriteProtected(string file, string text) {
    byte[] enc = System.Security.Cryptography.ProtectedData.Protect(Encoding.UTF8.GetBytes(text), Entropy, System.Security.Cryptography.DataProtectionScope.CurrentUser);
    string tmp = file + ".tmp";
    for (int attempt = 0; ; attempt++) {
      try {
        File.WriteAllText(tmp, Magic + Convert.ToBase64String(enc), new UTF8Encoding(false));
        if (File.Exists(file)) File.Replace(tmp, file, null); else File.Move(tmp, file);
        return;
      } catch (IOException) { if (attempt >= 4) throw; }
        catch (UnauthorizedAccessException) { if (attempt >= 4) throw; }
      System.Threading.Thread.Sleep(60 * (attempt + 1));
    }
  }
  static string ReadProtected(string file) {
    string all = File.ReadAllText(file, Encoding.UTF8);
    if (!all.StartsWith(Magic, StringComparison.Ordinal)) return null;
    byte[] dec = System.Security.Cryptography.ProtectedData.Unprotect(Convert.FromBase64String(all.Substring(Magic.Length)), Entropy, System.Security.Cryptography.DataProtectionScope.CurrentUser);
    return Encoding.UTF8.GetString(dec);
  }
  public static void Backup(string reason) {
    try {
      lock (sync) {
        if (!File.Exists(DataFile)) return;
        string dir = Path.Combine(root, "backups"); Directory.CreateDirectory(dir);
        File.Copy(DataFile, Path.Combine(dir, "data-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + reason + ".dat"), true);
        var files = new List<string>(Directory.GetFiles(dir, "data-*.dat")); files.Sort();
        while (files.Count > 10) { File.Delete(files[0]); files.RemoveAt(0); }
      }
    } catch { Log("backup.error"); }
  }
  static void MigrateData() {
    string plain = Path.Combine(root, "data.json");
    try {
      lock (sync) {
        if (!File.Exists(plain)) return;
        string text = File.ReadAllText(plain, Encoding.UTF8).Trim();
        if (text.StartsWith("{") && !File.Exists(DataFile)) WriteProtected(DataFile, text);
        else if (text.StartsWith("{")) WriteProtected(DataFile + ".legacy", text);
        // Plain delete only. Overwriting the file first looks like ransomware to endpoint protection
        // (Apex One restored the file when we did that), and gives no real guarantee on SSDs anyway.
        File.Delete(plain);
      }
      Backup("migrated");
      Log("data.migrated");
    } catch { Log("data.migrate_error"); }
  }
  public static string ReadData() {
    try { lock (sync) { if (!File.Exists(DataFile)) return "{}"; return ReadProtected(DataFile) ?? "{}"; } }
    catch { Log("data.read_error"); return "{}"; }
  }
  public static bool WriteData(string text) {
    try { lock (sync) WriteProtected(DataFile, text); return true; } catch { Log("data.write_error"); return false; }
  }

  // ---------- settings (not sensitive) ----------
  static string SettingsFile { get { return Path.Combine(root, "ai-settings.json"); } }
  static void LoadSettings() {
    try { if (File.Exists(SettingsFile)) settings = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(SettingsFile, Encoding.UTF8)) ?? new Dictionary<string, object>(); }
    catch { settings = new Dictionary<string, object>(); }
    Default("mode", "official"); Default("hotkey", "Ctrl+Alt+P"); Default("subtitles", true); Default("maskTitles", false);
    Default("greetCooldown", 15); Default("greetPerHour", 2); Default("cloudConsent", false); Default("voice", ""); Default("cloudStt", false); Default("city", ""); Default("memEnabled", true); Default("memAuto", false); Default("quietHours", true); Default("persona", "lively"); Default("callMe", ""); Default("memKeepDays", 0); Default("careEvery", 60); Default("remindBefore", 10); Default("dnd", false); Default("careInfer", true); Default("careAsk", false); Default("cloudCalendar", true); Default("gcalOn", false); Default("gcalDir", "both");
    if (!settings.ContainsKey("install")) settings["install"] = NewToken().Substring(0, 24);
    EnforcePolicy(); SaveSettings();
    Hotkey.Desired = Str("hotkey");
  }
  static void Default(string k, object v) { if (!settings.ContainsKey(k)) settings[k] = v; }
  // 記憶推理：記憶裡「每天幾點做什麼」的句子交給桌布（30 秒更新一次；記憶關閉時不給）
  static string routineCache = "[]"; static DateTime routineAt = DateTime.MinValue;
  static string RoutineNotes(bool enabled) {
    if (!enabled) return "[]";
    if ((DateTime.UtcNow - routineAt).TotalSeconds < 30) return routineCache;
    routineAt = DateTime.UtcNow;
    var list = new List<string>();
    try {
      var r = PlanetMemory.List(null, null, 0, 5000); object items;
      if (r.TryGetValue("items", out items) && items is IEnumerable<Dictionary<string, object>>)
        foreach (var it in (IEnumerable<Dictionary<string, object>>)items) {
          object t; if (!it.TryGetValue("text", out t) || !(t is string)) continue;
          string text = (string)t;
          if (text.Length <= 120 && Regex.IsMatch(text, "每天|每日|每晚|每早|天天") && Regex.IsMatch(text, "[0-9０-９一二兩三四五六七八九十]\\s*(點|時|:|：)")) list.Add(text);
          if (list.Count >= 30) break;
        }
    } catch { }
    routineCache = new JavaScriptSerializer().Serialize(list);
    return routineCache;
  }
  static string Str(string k) { object v; return settings.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }
  static int Int(string k) { object v; return settings.TryGetValue(k, out v) && v is int ? (int)v : 0; }
  static bool Bool(string k) { object v; return settings.TryGetValue(k, out v) && v is bool && (bool)v; }
  static void SaveSettings() { try { File.WriteAllText(SettingsFile, json.Serialize(settings), new UTF8Encoding(false)); } catch { } }
  static void EnforcePolicy() {
    string m = Str("mode");
    if (LockOfficial || m == "device" || m == "personal" && !(AllowCloud && HasKey && Bool("cloudConsent")) ||
        (m != "official" && m != "device" && m != "personal")) settings["mode"] = "official";
  }
  public static string Mode { get { lock (sync) return Str("mode"); } }

  // ---------- speech / subtitle feed for the wallpaper (memory only) ----------
  static string speech = "{\"seq\":0}";
  static int hostRequested;
  public static int TakeHostRequest() { return System.Threading.Interlocked.Exchange(ref hostRequested, 0); }
  static int chatRequested;
  public static bool TakeChatRequest() { return System.Threading.Interlocked.Exchange(ref chatRequested, 0) == 1; }
  public static void RequestChat() { lock (sync) lastChatRequest = DateTime.UtcNow; System.Threading.Interlocked.Exchange(ref chatRequested, 1); }

  // ---------- calendar proposals ----------
  sealed class Proposal { public string RequestId, Op, EventJson, Id; public int Rev; public DateTime Expires; }
  static readonly Dictionary<string, Proposal> proposals = new Dictionary<string, Proposal>();
  static readonly Dictionary<string, DateTime> committed = new Dictionary<string, DateTime>();
  static readonly string[] Emotions = { "idle", "blink", "happy", "talk", "shy", "star", "sad", "wow" };
  static readonly string[] PostRoutes = { "/ai/calendar/propose", "/ai/calendar/commit", "/ai/speech", "/ai/open-chat", "/ai/groq-key", "/ai/voice", "/ai/mode", "/ai/settings", "/ai/log/clear", "/ai/cloud", "/ai/cloud/parse", "/ai/cloud/doc", "/ai/transcribe",
    "/ai/memory/list", "/ai/memory/add", "/ai/memory/update", "/ai/memory/delete", "/ai/memory/recall", "/ai/memory/compact", "/ai/memory/export", "/ai/memory/touch", "/ai/host/stop", "/ai/host/uninstall",
    "/ai/google/status", "/ai/google/client", "/ai/google/connect", "/ai/google/sync", "/ai/google/disconnect" };
  static readonly string[] Gestures ={ "", "wave", "pet", "reach", "water", "stars", "thumb", "cheer", "sit" };

  static Dictionary<string, object> Calendar(out int rev) {
    rev = 0;
    var empty = new Dictionary<string, object>(); empty["events"] = new ArrayList();
    try {
      var state = json.Deserialize<Dictionary<string, object>>(LPW.WallpaperState());
      object raw; if (state == null || !state.TryGetValue("planet-wallpaper-calendar", out raw) || !(raw is string)) return empty;
      var cal = json.Deserialize<Dictionary<string, object>>((string)raw);
      if (cal == null) return empty;
      object r; if (cal.TryGetValue("rev", out r) && r is int) rev = (int)r;
      if (!cal.ContainsKey("events") || !(cal["events"] is ArrayList)) cal["events"] = new ArrayList();
      return cal;
    } catch { return empty; }
  }
  static bool ValidDate(string d) {
    DateTime t;
    return d != null && Regex.IsMatch(d, "^\\d{4}-\\d{2}-\\d{2}$") &&
      DateTime.TryParseExact(d, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out t) &&
      t.Year >= 1990 && t.Year <= 2200;
  }
  static string Err(int code, string error) { return "{\"error\":\"" + error + "\"}"; }
  static Dictionary<string, object> Parse(string body) {
    if (body == null) return null;
    try { return json.Deserialize<Dictionary<string, object>>(body); } catch { return null; }
  }
  static string S(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is string ? (string)v : null; }

  static AiResponse Propose(Dictionary<string, object> req) {
    string requestId = S(req, "requestId"), op = S(req, "op");
    if (requestId == null || !Regex.IsMatch(requestId, "^[A-Za-z0-9_-]{8,64}$")) return AiResponse.Json(400, Err(400, "bad_request_id"));
    if (op != "add" && op != "update" && op != "delete" && op != "batch") return AiResponse.Json(400, Err(400, "bad_op"));
    int rev; Dictionary<string, object> cal;
    // batch: cancel and register several events in one sentence, one confirmation, written together
    object opsRaw; if (op == "batch") {
      if (!req.TryGetValue("ops", out opsRaw) || !(opsRaw is ArrayList) || ((ArrayList)opsRaw).Count < 1 || ((ArrayList)opsRaw).Count > 31) return AiResponse.Json(400, Err(400, "bad_ops"));
      cal = Calendar(out rev);
      var known = new Dictionary<string, Dictionary<string, object>>();
      foreach (var e in (ArrayList)cal["events"]) { var d = e as Dictionary<string, object>; if (d != null && S(d, "id") != null) known[S(d, "id")] = d; }
      var cleanOps = new ArrayList(); var ids = new List<string>();
      foreach (var o in (ArrayList)opsRaw) {
        var od = o as Dictionary<string, object>; object evRaw;
        if (od == null || !od.TryGetValue("event", out evRaw) || !(evRaw is Dictionary<string, object>)) return AiResponse.Json(400, Err(400, "bad_event"));
        var ev2 = (Dictionary<string, object>)evRaw; string sub = S(od, "op");
        var item = new Dictionary<string, object>();
        if (sub == "delete") {
          string did = S(ev2, "id"); Dictionary<string, object> ex;
          if (did == null || !known.TryGetValue(did, out ex)) return AiResponse.Json(404, Err(404, "event_not_found"));
          var v = new Dictionary<string, object>(); v["id"] = did; v["title"] = S(ex, "title") ?? ""; v["date"] = S(ex, "date") ?? ""; v["time"] = S(ex, "time") ?? "";
          item["op"] = "delete"; item["v"] = v; ids.Add(did);
        } else if (sub == "update") {
          string uid = S(ev2, "id"); Dictionary<string, object> ex;
          if (uid == null || !known.TryGetValue(uid, out ex)) return AiResponse.Json(404, Err(404, "event_not_found"));
          string err; var c = CleanEvent(ev2, ex, out err); if (c == null) return AiResponse.Json(400, Err(400, err));
          c["id"] = uid; item["op"] = "update"; item["v"] = c; ids.Add(uid);
        } else if (sub == "add") {
          string err; var c = CleanEvent(ev2, null, out err); if (c == null) return AiResponse.Json(400, Err(400, err));
          c["id"] = "ai" + DateTime.UtcNow.Ticks.ToString("x") + NewToken().Substring(0, 6);
          item["op"] = "add"; item["v"] = c; ids.Add((string)c["id"]);
        } else return AiResponse.Json(400, Err(400, "bad_op"));
        cleanOps.Add(item);
      }
      return StoreProposal(new Proposal { RequestId = requestId, Op = "batch", EventJson = json.Serialize(cleanOps), Id = string.Join(",", ids), Rev = rev, Expires = DateTime.UtcNow.AddMinutes(2) }, "batch" + cleanOps.Count);
    }
    // batch add: several events, one confirmation, written together
    object many; if (op == "add" && req.TryGetValue("events", out many) && many is ArrayList) {
      var list = (ArrayList)many;
      if (list.Count < 1 || list.Count > 31) return AiResponse.Json(400, Err(400, "bad_events"));
      cal = Calendar(out rev);
      var cleanList = new ArrayList(); var ids = new List<string>();
      foreach (var o in list) {
        var e = o as Dictionary<string, object>; if (e == null) return AiResponse.Json(400, Err(400, "bad_event"));
        string err; var c = CleanEvent(e, null, out err); if (c == null) return AiResponse.Json(400, Err(400, err));
        c["id"] = "ai" + DateTime.UtcNow.Ticks.ToString("x") + NewToken().Substring(0, 6); cleanList.Add(c); ids.Add((string)c["id"]);
      }
      return StoreProposal(new Proposal { RequestId = requestId, Op = "add", EventJson = json.Serialize(cleanList), Id = string.Join(",", ids), Rev = rev, Expires = DateTime.UtcNow.AddMinutes(2) }, "add" + list.Count);
    }
    object evo; if (!req.TryGetValue("event", out evo) || !(evo is Dictionary<string, object>)) return AiResponse.Json(400, Err(400, "bad_event"));
    var ev = (Dictionary<string, object>)evo;
    cal = Calendar(out rev);
    var events = (ArrayList)cal["events"];
    string id = S(ev, "id");
    Dictionary<string, object> existing = null;
    if (op != "add") {
      if (id == null || !Regex.IsMatch(id, "^[A-Za-z0-9_-]{1,48}$")) return AiResponse.Json(400, Err(400, "bad_id"));
      foreach (var e in events) { var d = e as Dictionary<string, object>; if (d != null && S(d, "id") == id) existing = d; }
      if (existing == null) return AiResponse.Json(404, Err(404, "event_not_found"));
    }
    var clean = new Dictionary<string, object>();
    if (op == "delete") { clean["id"] = id; clean["title"] = S(existing, "title") ?? ""; clean["date"] = S(existing, "date") ?? ""; clean["time"] = S(existing, "time") ?? ""; }
    else {
      string err; clean = CleanEvent(ev, existing, out err); if (clean == null) return AiResponse.Json(400, Err(400, err));
      clean["id"] = op == "add" ? "ai" + DateTime.UtcNow.Ticks.ToString("x") + NewToken().Substring(0, 4) : id;
    }
    return StoreProposal(new Proposal { RequestId = requestId, Op = op, EventJson = json.Serialize(clean), Id = (string)clean["id"], Rev = rev, Expires = DateTime.UtcNow.AddMinutes(2) }, op);
  }
  static Dictionary<string, object> CleanEvent(Dictionary<string, object> ev, Dictionary<string, object> existing, out string err) {
    err = null;
    string title = (S(ev, "title") ?? "").Trim(), date = S(ev, "date"), time = S(ev, "time") ?? "", color = S(ev, "color");
    if (title.Length < 1 || title.Length > 40 || Regex.IsMatch(title, "[\\u0000-\\u001f\\u007f<>]")) { err = "bad_title"; return null; }
    if (!ValidDate(date)) { err = "bad_date"; return null; }
    if (time != "" && !Regex.IsMatch(time, "^([01]\\d|2[0-3]):[0-5]\\d$")) { err = "bad_time"; return null; }
    if (color == null || !Regex.IsMatch(color, "^#[0-9A-Fa-f]{6}$")) color = existing != null && S(existing, "color") != null ? S(existing, "color") : "#a8432f";
    var clean = new Dictionary<string, object>();
    clean["date"] = date; clean["time"] = time; clean["title"] = title; clean["color"] = color;
    return clean;
  }
  static AiResponse StoreProposal(Proposal p, string op) {
    string token = NewToken();
    lock (sync) {
      var stale = new List<string>(); foreach (var kv in proposals) if (kv.Value.Expires < DateTime.UtcNow) stale.Add(kv.Key);
      foreach (var k in stale) proposals.Remove(k);
      if (proposals.Count >= 32) return AiResponse.Json(429, Err(429, "too_many_pending"));
      proposals[token] = p;
    }
    Log("calendar.propose " + op);
    return AiResponse.Json(200, "{\"confirmToken\":\"" + token + "\",\"expiresIn\":120,\"rev\":" + p.Rev + ",\"" + (p.EventJson.StartsWith("[") ? "events" : "event") + "\":" + p.EventJson + "}");
  }

  static AiResponse Commit(Dictionary<string, object> req) {
    string requestId = S(req, "requestId"), token = S(req, "confirmToken");
    if (requestId == null || token == null) return AiResponse.Json(400, Err(400, "bad_request"));
    Proposal p;
    lock (sync) {
      if (committed.ContainsKey(requestId)) { Log("calendar.commit duplicate"); return AiResponse.Json(200, "{\"ok\":true,\"duplicate\":true}"); }
      if (!proposals.TryGetValue(token, out p) || p.RequestId != requestId) { Log("calendar.commit invalid_token"); return AiResponse.Json(403, Err(403, "invalid_token")); }
      proposals.Remove(token);
      if (p.Expires < DateTime.UtcNow) { Log("calendar.commit expired"); return AiResponse.Json(403, Err(403, "token_expired")); }
    }
    if (!LPW.WallpaperAlive()) { Log("calendar.commit offline"); return AiResponse.Json(503, Err(503, "wallpaper_offline")); }
    int rev; Calendar(out rev);
    if (rev != p.Rev) { Log("calendar.commit conflict"); return AiResponse.Json(409, Err(409, "calendar_changed")); }
    string command = p.Op == "batch" ? "{\"a\":\"cal-batch\",\"v\":" + p.EventJson + ",\"rev\":" + p.Rev + ",\"ai\":true}"
      : p.Op == "add" ? "{\"a\":\"cal-add\",\"v\":" + p.EventJson + ",\"rev\":" + p.Rev + ",\"ai\":true}"
      : p.Op == "update" ? "{\"a\":\"cal-update\",\"v\":" + p.EventJson + ",\"rev\":" + p.Rev + ",\"ai\":true}"
      : "{\"a\":\"cal-remove\",\"v\":\"" + p.Id + "\",\"rev\":" + p.Rev + ",\"ai\":true}";
    if (LPW.EnqueueWallpaperCommand(command) <= 0) { Log("calendar.commit queue_full"); return AiResponse.Json(503, Err(503, "queue_unavailable")); }
    lock (sync) {
      committed[requestId] = DateTime.UtcNow;
      if (committed.Count > 256) { var oldest = new List<KeyValuePair<string, DateTime>>(committed); oldest.Sort((a, b) => a.Value.CompareTo(b.Value)); committed.Remove(oldest[0].Key); }
    }
    Log("calendar.commit " + p.Op);
    return AiResponse.Json(200, "{\"ok\":true,\"queued\":true,\"rev\":" + p.Rev + ",\"id\":\"" + p.Id + "\"}");
  }

  // ---------- routes ----------
  public static AiResponse Handle(string method, string path, string[] headers, Func<int, string> readBody, string wallpaperLog) {
    if (!Enabled && path != "/ai/status" && path != "/ai/feed" && path != "/ai/host/stop" && path != "/ai/host/uninstall") return AiResponse.Json(404, Err(404, "ai_not_installed"));
    if (path == "/ai/status" && method == "GET") {
      lock (sync) {
        EnforcePolicy();
        return AiResponse.Json(200, "{\"enabled\":" + (Enabled ? "true" : "false") + ",\"mode\":\"" + Str("mode") + "\",\"locked\":" + (LockOfficial ? "true" : "false") +
          ",\"deviceAllowed\":" + (AllowDevice && !LockOfficial ? "true" : "false") +
          ",\"cloudAllowed\":" + (AllowCloud && !LockOfficial ? "true" : "false") +
          ",\"cloudConfigured\":" + (HasKey ? "true" : "false") +
          ",\"cloudModels\":" + json.Serialize(liveModels == null ? new List<string>() : new List<string>(Array.FindAll(AllowChat, m => liveModels.Contains(m)))) +
          ",\"cloudSttActive\":" + (Str("mode") == "personal" && Bool("cloudStt") && AllowCloud && !LockOfficial && HasKey ? "true" : "false") +
          ",\"hotkeyActive\":" + (Hotkey.Active ? "true" : "false") +
          ",\"settings\":" + json.Serialize(PublicSettings()) + "}");
      }
    }
    if (path == "/ai/calendar" && method == "GET") {
      int rev; var cal = Calendar(out rev);
      var outCal = new Dictionary<string, object>(); outCal["events"] = cal["events"]; outCal["rev"] = rev; outCal["alive"] = LPW.WallpaperAlive();
      return AiResponse.Json(200, json.Serialize(outCal));
    }
    if (path == "/ai/memory/stats" && method == "GET") {
      var st = PlanetMemory.Stats(); lock (sync) { st["enabled"] = Bool("memEnabled"); st["auto"] = Bool("memAuto"); }
      return AiResponse.Json(200, json.Serialize(st));
    }
    if (path == "/ai/state" && method == "GET") {
      var counts = new Dictionary<string, int>(); int total = 0;
      try {
        var state = json.Deserialize<Dictionary<string, object>>(LPW.WallpaperState());
        object raw;
        if (state != null && state.TryGetValue("planet-wallpaper-planet-v1", out raw) && raw is string) {
          var planet = json.Deserialize<Dictionary<string, object>>((string)raw); object list;
          if (planet != null && planet.TryGetValue("list", out list) && list is ArrayList)
            foreach (var item in (ArrayList)list) { var d = item as Dictionary<string, object>; string t = S(d, "t"); if (t == null) continue; int n; counts.TryGetValue(t, out n); counts[t] = n + 1; total++; }
        }
      } catch { }
      return AiResponse.Json(200, "{\"residents\":" + json.Serialize(counts) + ",\"total\":" + total + ",\"alive\":" + (LPW.WallpaperAlive() ? "true" : "false") + "}");
    }
    if (Array.IndexOf(PostRoutes, path) < 0 && path != "/ai/feed") return AiResponse.Json(404, Err(404, "not_found"));
    if (method != "POST" && path != "/ai/feed") return AiResponse.Json(405, Err(405, "method"));
    if (path == "/ai/feed") {
      lock (sync) return AiResponse.Json(200, "{\"onPhone\":" + (((DateTime.UtcNow - lastChatPoll).TotalSeconds < 4 || (DateTime.UtcNow - lastChatRequest).TotalSeconds < 5) ? "true" : "false") + ",\"speech\":" + speech + ",\"subtitles\":" + (Bool("subtitles") ? "true" : "false") + ",\"maskTitles\":" + (Bool("maskTitles") ? "true" : "false") +
        ",\"care\":{\"every\":" + Int("careEvery") + ",\"slots\":" + json.Serialize(settings.ContainsKey("careSlots") ? settings["careSlots"] : new ArrayList()) +
        ",\"chatHours\":" + json.Serialize(settings.ContainsKey("chatHours") ? settings["chatHours"] : new ArrayList()) + ",\"before\":" + Int("remindBefore") + ",\"dnd\":" + (Bool("dnd") ? "true" : "false") +
        ",\"remindInDnd\":true,\"infer\":" + (Bool("careInfer") ? "true" : "false") + ",\"routines\":" + RoutineNotes(Bool("memEnabled")) + ",\"quiet\":" + (Bool("quietHours") ? "true" : "false") + ",\"callMe\":" + json.Serialize(Str("callMe") ?? "") + "}}");
    }
    var body = Parse(readBody(path == "/ai/transcribe" ? 1500000 : path == "/ai/cloud" ? 1600000 : path == "/ai/cloud/doc" ? 200000 : 16384));   // /ai/cloud may carry one resized image
    if (body == null) return AiResponse.Json(400, Err(400, "bad_json"));
    if (path == "/ai/host/stop" || path == "/ai/host/uninstall") {
      // the page asks twice; the body must also carry the matching confirmation word
      bool stop = path == "/ai/host/stop";
      if (S(body, "confirm") != (stop ? "stop" : "uninstall")) return AiResponse.Json(400, Err(400, "not_confirmed"));
      System.Threading.Interlocked.Exchange(ref hostRequested, stop ? 1 : 2);
      Log(stop ? "host.stop requested" : "host.uninstall requested");
      return AiResponse.Json(200, "{\"ok\":true}");
    }
    if (path == "/ai/calendar/propose") return Propose(body);
    if (path == "/ai/calendar/commit") return Commit(body);
    if (path == "/ai/speech") {
      object seq; string text = S(body, "text") ?? "", emotion = S(body, "emotion") ?? "talk", gesture = S(body, "gesture") ?? "";
      if (!body.TryGetValue("seq", out seq) || !(seq is int)) return AiResponse.Json(400, Err(400, "bad_seq"));
      if (Array.IndexOf(Emotions, emotion) < 0) emotion = "talk";
      if (Array.IndexOf(Gestures, gesture) < 0) gesture = "";
      if (text.Length > 240) text = text.Substring(0, 240);
      object sp; bool speaking = body.TryGetValue("speaking", out sp) && sp is bool && (bool)sp;
      var d = new Dictionary<string, object>(); d["seq"] = seq; d["speaking"] = speaking; d["text"] = text; d["emotion"] = emotion; d["gesture"] = gesture;
      string state = S(body, "state"); d["state"] = Array.IndexOf(new[] { "idle", "listening", "thinking", "speaking" }, state) >= 0 ? state : (speaking ? "speaking" : "idle");
      object envRaw; if (body.TryGetValue("env", out envRaw) && envRaw is ArrayList && ((ArrayList)envRaw).Count <= 800) {
        var env = new List<int>(); foreach (var v in (ArrayList)envRaw) env.Add(v is int ? Math.Max(0, Math.Min(100, (int)v)) : 0);
        d["env"] = env; d["envAt"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
      }
      d["at"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
      lock (sync) speech = json.Serialize(d);
      return AiResponse.Json(200, "{\"ok\":true}");
    }
    if (path == "/ai/voice") {
      lock (sync) lastChatPoll = DateTime.UtcNow;
      return AiResponse.Json(200, "{\"start\":" + (System.Threading.Interlocked.Exchange(ref voiceRequested, 0) == 1 ? "true" : "false") + "}");
    }
    if (path == "/ai/groq-key") {
      if (!AllowCloud || LockOfficial) return AiResponse.Json(403, Err(403,"locked_by_policy"));
      string key = (S(body,"key") ?? "").Trim();
      if (!Regex.IsMatch(key, @"^gsk_[A-Za-z0-9_-]{12,240}$")) return AiResponse.Json(400, Err(400,"bad_key"));
      try { lock(sync) WriteProtected(KeyFile,key); } catch { return AiResponse.Json(500, Err(500,"save_failed")); }
      return AiResponse.Json(200,"{}");
    }
    if (path == "/ai/open-chat") { RequestChat(); return AiResponse.Json(200, "{\"ok\":true}"); }
    if (path == "/ai/mode") {
      string mode = S(body, "mode"); object consent; bool agreed = body.TryGetValue("consent", out consent) && consent is bool && (bool)consent;
      lock (sync) {
        if (LockOfficial && mode != "official") { Log("mode.denied locked"); return AiResponse.Json(403, Err(403, "locked_by_policy")); }
        if (mode == "device") { Log("mode.denied device"); return AiResponse.Json(403, Err(403, "device_not_allowed")); }
        if (mode == "personal" && !(AllowCloud && HasKey)) { Log("mode.denied cloud"); return AiResponse.Json(403, Err(403, "cloud_not_enabled")); }
        if (mode == "personal" && !agreed) return AiResponse.Json(400, Err(400, "consent_required"));
        if (mode != "official" && mode != "device" && mode != "personal") return AiResponse.Json(400, Err(400, "bad_mode"));
        settings["mode"] = mode; if (mode == "personal") settings["cloudConsent"] = true; SaveSettings();
      }
      Log("mode.set " + mode);
      return AiResponse.Json(200, "{\"ok\":true,\"mode\":\"" + mode + "\"}");
    }
    if (path == "/ai/settings") {
      bool keepChanged = false; AiResponse settingsReply;
      lock (sync) {
        string hk = S(body, "hotkey");
        if (hk != null) { if (!Hotkey.Valid(hk)) return AiResponse.Json(400, Err(400, "bad_hotkey")); settings["hotkey"] = hk; Hotkey.Desired = hk; }
        foreach (var k in new[] { "subtitles", "maskTitles", "memEnabled", "memAuto", "quietHours", "dnd", "careInfer", "cloudCalendar" }) { object v; if (body.TryGetValue(k, out v) && v is bool) settings[k] = v; }
        object stt; if (body.TryGetValue("cloudStt", out stt) && stt is bool) {
          // sending recordings to the cloud needs its own explicit consent
          object agree; if ((bool)stt && !(body.TryGetValue("consent", out agree) && agree is bool && (bool)agree)) return AiResponse.Json(400, Err(400, "consent_required"));
          if ((bool)stt && (LockOfficial || !AllowCloud)) return AiResponse.Json(403, Err(403, "locked_by_policy"));
          settings["cloudStt"] = stt;
        }
        string gdir = S(body, "gcalDir"); if (gdir == "both" || gdir == "import") settings["gcalDir"] = gdir;
        object gon; if (body.TryGetValue("gcalOn", out gon) && gon is bool) { if ((bool)gon && !GoogleAllowed) return AiResponse.Json(403, Err(403, "locked_by_policy")); settings["gcalOn"] = gon; }
        string persona = S(body, "persona"); if (persona != null && Array.IndexOf(new[] { "lively", "gentle", "shy", "smart" }, persona) >= 0) settings["persona"] = persona;
        string callMe = S(body, "callMe"); if (callMe != null) { callMe = callMe.Trim(); if (callMe.Length > 10 || Regex.IsMatch(callMe, "[^\\p{L}\\p{N} ]")) return AiResponse.Json(400, Err(400, "bad_name")); settings["callMe"] = callMe; }
        string city = S(body, "city"); if (city != null) { city = city.Trim(); if (city.Length > 20 || Regex.IsMatch(city, "[^\\p{L}\\p{N} ]")) return AiResponse.Json(400, Err(400, "bad_city")); settings["city"] = city; }
        object nv;
        if (body.TryGetValue("memKeepDays", out nv)) { if (!(nv is int) || (int)nv < 0 || (int)nv > 3650) return AiResponse.Json(400, Err(400, "bad_keep_days")); settings["memKeepDays"] = nv; PlanetMemory.KeepDays = (int)nv; keepChanged = true; }
        if (body.TryGetValue("careEvery", out nv)) { if (!(nv is int) || !((int)nv == 0 || (int)nv == -1 || (int)nv >= 15 && (int)nv <= 240)) return AiResponse.Json(400, Err(400, "bad_care_every")); settings["careEvery"] = nv; }
        if (body.TryGetValue("careAsk", out nv) && nv is bool) settings["careAsk"] = nv;
        if (body.TryGetValue("careSlots", out nv)) { var slots = CleanSlots(nv); if (slots == null) return AiResponse.Json(400, Err(400, "bad_care_slots")); settings["careSlots"] = slots; }
        if (body.TryGetValue("remindBefore", out nv)) { if (!(nv is int) || (int)nv < 0 || (int)nv > 1440) return AiResponse.Json(400, Err(400, "bad_remind_before")); settings["remindBefore"] = nv; }
        foreach (var k in new[] { "greetCooldown", "greetPerHour" }) { object v; if (body.TryGetValue(k, out v) && v is int && (int)v >= (k == "greetCooldown" ? 15 : 0) && (int)v <= (k == "greetCooldown" ? 240 : 2)) settings[k] = v; }
        string voice = S(body, "voice"); if (voice != null && voice.Length <= 120 && !Regex.IsMatch(voice, "[\\u0000-\\u001f<>]")) settings["voice"] = voice;
        SaveSettings();
        settingsReply = null;
      }
      // a shorter retention applies right away (outside the settings lock; counts only)
      string removed = "";
      if (keepChanged) { try { var rep = PlanetMemory.Maintain(false); removed = ",\"memRemoved\":" + rep["aged"]; } catch (IOException) { } catch (UnauthorizedAccessException) { } }
      lock (sync) settingsReply = AiResponse.Json(200, "{\"ok\":true" + removed + ",\"settings\":" + json.Serialize(PublicSettings()) + "}");
      return settingsReply;
    }
    if (path == "/ai/log/clear") { ClearLogs(wallpaperLog); return AiResponse.Json(200, "{\"ok\":true}"); }
    if (path.StartsWith("/ai/memory/", StringComparison.Ordinal)) {
      try { return MemoryRoute(path, body); }
      catch (IOException) { return AiResponse.Json(503, Err(503, "write_failed")); }   // last valid file kept
      catch (UnauthorizedAccessException) { return AiResponse.Json(503, Err(503, "write_failed")); }
    }
    if (path.StartsWith("/ai/google/", StringComparison.Ordinal)) return GoogleRoute(path, body);
    if (path == "/ai/cloud") return Cloud(body);
    if (path == "/ai/cloud/parse") return CloudParse(body);
    if (path == "/ai/cloud/doc") return CloudDoc(body);
    if (path == "/ai/transcribe") return Transcribe(body);
    return AiResponse.Json(404, Err(404, "not_found"));
  }
  // 喜歡被關心的時段：最多 6 段，HH:MM，開始早於結束，每段 1–6 次
  static ArrayList CleanSlots(object raw) {
    var list = raw as ArrayList; if (list == null || list.Count > 6) return null;
    var outList = new ArrayList();
    foreach (var o in list) {
      var d = o as Dictionary<string, object>; if (d == null) return null;
      string from = S(d, "from"), to = S(d, "to"); object tv; int times = d.TryGetValue("times", out tv) && tv is int ? (int)tv : 1;
      if (from == null || to == null || !Regex.IsMatch(from, "^([01]\\d|2[0-3]):[0-5]\\d$") || !Regex.IsMatch(to, "^([01]\\d|2[0-3]):[0-5]\\d$") || string.CompareOrdinal(from, to) >= 0 || times < 1 || times > 6) return null;
      var c = new Dictionary<string, object>(); c["from"] = from; c["to"] = to; c["times"] = times; outList.Add(c);
    }
    return outList;
  }
  static Dictionary<string, object> PublicSettings() {
    var d = new Dictionary<string, object>();
    foreach (var k in new[] { "mode", "hotkey", "subtitles", "maskTitles", "greetCooldown", "greetPerHour", "voice", "cloudStt", "city", "memEnabled", "memAuto", "quietHours", "persona", "callMe", "memKeepDays", "careEvery", "remindBefore", "dnd", "careInfer", "careAsk", "careSlots", "cloudCalendar", "gcalOn", "gcalDir" }) { object v; if (settings.TryGetValue(k, out v)) d[k] = v; }
    return d;
  }

  // ---------- private memory routes (local only; never sent to Groq) ----------
  static AiResponse MemoryRoute(string path, Dictionary<string, object> body) {
    bool enabled; lock (sync) enabled = Bool("memEnabled");
    var r = new Dictionary<string, object>();
    if (path == "/ai/memory/touch") {
      lock (sync) {
        object raw; var hours = settings.TryGetValue("chatHours", out raw) ? raw as ArrayList : null;
        if (hours == null || hours.Count != 24) { hours = new ArrayList(); for (int i = 0; i < 24; i++) hours.Add(0); }
        int h = DateTime.Now.Hour; hours[h] = Math.Min(999, (hours[h] is int ? (int)hours[h] : 0) + 1);
        settings["chatHours"] = hours; SaveSettings();
      }
      return AiResponse.Json(200, json.Serialize(PlanetMemory.Touch()));
    }
    if (path == "/ai/memory/list") {
      object off; int o = body.TryGetValue("offset", out off) && off is int ? (int)off : 0;
      return AiResponse.Json(200, json.Serialize(PlanetMemory.List(S(body, "q"), S(body, "cat"), Math.Max(0, o), 50)));
    }
    if (path == "/ai/memory/delete") {
      object all; bool everything = body.TryGetValue("all", out all) && all is bool && (bool)all;
      int n = PlanetMemory.Delete(S(body, "id"), everything);
      return AiResponse.Json(n > 0 || everything ? 200 : 404, n > 0 || everything ? "{\"ok\":true,\"deleted\":" + n + "}" : Err(404, "not_found"));
    }
    if (path == "/ai/memory/compact") return AiResponse.Json(200, json.Serialize(PlanetMemory.Maintain(true)));
    if (path == "/ai/memory/export") {
      string pass = S(body, "pass") ?? "";
      if (pass.Length < 8 || pass.Length > 128) return AiResponse.Json(400, Err(400, "weak_pass"));
      return AiResponse.Json(200, PlanetMemory.Export(pass));
    }
    if (!enabled) return AiResponse.Json(403, Err(403, "memory_disabled"));
    if (path == "/ai/memory/add") {
      object conf; bool confirmed = !body.TryGetValue("confirmed", out conf) || !(conf is bool) || (bool)conf;
      string source = S(body, "source") == "auto" ? "auto" : "user";
      if (source == "auto") { bool auto; lock (sync) auto = Bool("memAuto"); if (!auto) return AiResponse.Json(403, Err(403, "auto_disabled")); confirmed = false; }
      var res = PlanetMemory.Add(S(body, "text"), S(body, "cat"), source, confirmed);
      return AiResponse.Json(res.ContainsKey("error") ? (S(res, "error") == "memory_full" ? 507 : 400) : 200, json.Serialize(res));
    }
    if (path == "/ai/memory/update") {
      object conf; bool? c = body.TryGetValue("confirmed", out conf) && conf is bool ? (bool?)(bool)conf : null;
      return PlanetMemory.Update(S(body, "id"), S(body, "text"), S(body, "cat"), c) ? AiResponse.Json(200, "{\"ok\":true}") : AiResponse.Json(400, Err(400, "bad_update"));
    }
    if (path == "/ai/memory/recall") {
      object kk; int k = body.TryGetValue("k", out kk) && kk is int ? Math.Min(10, Math.Max(1, (int)kk)) : 3;
      r["items"] = PlanetMemory.Recall(S(body, "q") ?? "", k); return AiResponse.Json(200, json.Serialize(r));
    }
    return AiResponse.Json(404, Err(404, "not_found"));
  }

  // ---------- Google Calendar sync (optional) ----------
  // The user creates their own Google OAuth client (desktop app) and signs in once in the browser (PKCE, loopback redirect).
  // Tokens, the client and the sync map are DPAPI-protected. Only the primary calendar, only the window today-7 .. today+90.
  // The wallpaper stays the only writer of its calendar: Google changes reach it as one queued cal-batch command.
  // The first sync, and any sync that would delete many events, waits for the user to confirm a preview.
  const string GAuthUrl = "https://accounts.google.com/o/oauth2/v2/auth";
  const string GTokenUrl = "https://oauth2.googleapis.com/token";
  const string GRevokeUrl = "https://oauth2.googleapis.com/revoke";
  const string GEventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const string GScope = "https://www.googleapis.com/auth/calendar.events";
  const string GColor = "#4a78c2";
  static string GRedirect { get { return Origin + "/oauth/google"; } }
  static string GClientFile { get { return Path.Combine(root, "gcal-client.dat"); } }
  static string GTokenFile { get { return Path.Combine(root, "gcal-token.dat"); } }
  static string GSyncFile { get { return Path.Combine(root, "gcal-sync.dat"); } }
  static readonly object gLock = new object();
  static string gState, gVerifier; static DateTime gStateUntil;
  static int gBusy; static DateTime gLastRun = DateTime.MinValue; static int gLastRev = -1;
  static string gResult = "", gError = ""; static Dictionary<string, object> gPreview;
  static System.Threading.Timer gTimer;
  static bool GoogleAllowed { get { return AllowCloud && !LockOfficial; } }

  static Dictionary<string, object> GRead(string file) {
    try { if (!File.Exists(file)) return null; return Parse(ReadProtected(file)); } catch { return null; }
  }
  static void GWrite(string file, Dictionary<string, object> d) { WriteProtected(file, json.Serialize(d)); }

  public static void StartGoogleTimer() {
    if (gTimer != null) return;
    gTimer = new System.Threading.Timer(_ => GoogleTick(), null, 30000, 30000);
  }
  static void GoogleTick() {
    try {
      bool on; lock (sync) on = Bool("gcalOn");
      if (!on || !GoogleAllowed || !File.Exists(GTokenFile) || !LPW.WallpaperAlive()) return;
      var st = GRead(GSyncFile); object c;
      if (st == null || !st.TryGetValue("confirmed", out c) || !(c is bool) || !(bool)c || gPreview != null) return;
      int rev; Calendar(out rev);
      // local edits are pushed within about half a minute; Google changes are fetched every ten minutes
      if (rev != gLastRev || DateTime.UtcNow - gLastRun > TimeSpan.FromMinutes(10)) GoogleSync(false);
    } catch { Log("gcal.tick_error"); }
  }

  static AiResponse GoogleRoute(string path, Dictionary<string, object> body) {
    if (path == "/ai/google/status") return AiResponse.Json(200, GoogleStatus());
    if (!GoogleAllowed) return AiResponse.Json(403, Err(403, "locked_by_policy"));
    if (path == "/ai/google/client") {
      string id = (S(body, "id") ?? "").Trim(), secret = (S(body, "secret") ?? "").Trim();
      if (!Regex.IsMatch(id, "^[0-9]{6,20}-[a-z0-9]{10,64}\\.apps\\.googleusercontent\\.com$")) return AiResponse.Json(400, Err(400, "bad_client_id"));
      if (!Regex.IsMatch(secret, "^[A-Za-z0-9_-]{10,80}$")) return AiResponse.Json(400, Err(400, "bad_client_secret"));
      var d = new Dictionary<string, object>(); d["id"] = id; d["secret"] = secret;
      lock (gLock) { GWrite(GClientFile, d); try { File.Delete(GTokenFile); File.Delete(GSyncFile); } catch { } gPreview = null; }
      Log("gcal.client_saved");
      return AiResponse.Json(200, GoogleStatus());
    }
    if (path == "/ai/google/connect") {
      var client = GRead(GClientFile); if (client == null) return AiResponse.Json(400, Err(400, "no_client"));
      string verifier = NewToken() + NewToken(), state = NewToken();
      string challenge;
      using (var sha = System.Security.Cryptography.SHA256.Create())
        challenge = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(verifier))).TrimEnd('=').Replace('+', '-').Replace('/', '_');
      lock (gLock) { gState = state; gVerifier = verifier; gStateUntil = DateTime.UtcNow.AddMinutes(10); }
      string go = GAuthUrl + "?client_id=" + Uri.EscapeDataString(S(client, "id")) + "&redirect_uri=" + Uri.EscapeDataString(GRedirect) +
        "&response_type=code&scope=" + Uri.EscapeDataString(GScope) + "&access_type=offline&prompt=consent&include_granted_scopes=false" +
        "&state=" + state + "&code_challenge=" + challenge + "&code_challenge_method=S256";
      Log("gcal.connect_started");
      return AiResponse.Json(200, "{\"go\":" + json.Serialize(go) + "}");
    }
    if (path == "/ai/google/sync") {
      object cf; bool confirm = body.TryGetValue("confirm", out cf) && cf is bool && (bool)cf;
      object cancel; if (body.TryGetValue("cancel", out cancel) && cancel is bool && (bool)cancel) { lock (gLock) gPreview = null; lock (sync) { settings["gcalOn"] = false; SaveSettings(); } return AiResponse.Json(200, GoogleStatus()); }
      GoogleSync(confirm);
      return AiResponse.Json(200, GoogleStatus());
    }
    if (path == "/ai/google/disconnect") {
      try {
        var tok = GRead(GTokenFile);
        if (tok != null && S(tok, "refresh") != null) GPostForm(GRevokeUrl, "token=" + Uri.EscapeDataString(S(tok, "refresh")));
      } catch { }
      lock (gLock) { try { File.Delete(GTokenFile); File.Delete(GSyncFile); } catch { } gPreview = null; gResult = ""; gError = ""; }
      lock (sync) { settings["gcalOn"] = false; SaveSettings(); }
      Log("gcal.disconnected");
      return AiResponse.Json(200, GoogleStatus());
    }
    return AiResponse.Json(404, Err(404, "not_found"));
  }

  static string GoogleStatus() {
    var st = GRead(GSyncFile); object c;
    bool on, connected = File.Exists(GTokenFile); string dir; lock (sync) { on = Bool("gcalOn"); dir = Str("gcalDir"); }
    var o = new Dictionary<string, object>();
    o["allowed"] = GoogleAllowed; o["hasClient"] = File.Exists(GClientFile); o["connected"] = connected; o["on"] = on; o["dir"] = dir;
    o["confirmed"] = st != null && st.TryGetValue("confirmed", out c) && c is bool && (bool)c;
    o["busy"] = gBusy == 1; o["last"] = gLastRun == DateTime.MinValue ? "" : gLastRun.ToLocalTime().ToString("M/d HH:mm");
    o["result"] = gResult; o["error"] = gError; o["preview"] = gPreview;
    o["redirect"] = GRedirect;
    return json.Serialize(o);
  }

  // Browser comes back from Google: http://127.0.0.1:47826/oauth/google?state=...&code=...
  public static AiResponse GoogleCallback(string target) {
    string q = target.IndexOf('?') >= 0 ? target.Substring(target.IndexOf('?') + 1) : "";
    var args = new Dictionary<string, string>();
    foreach (var part in q.Split('&')) { int i = part.IndexOf('='); if (i > 0) args[part.Substring(0, i)] = Uri.UnescapeDataString(part.Substring(i + 1).Replace('+', ' ')); }
    string state, code, verifier; args.TryGetValue("state", out state); args.TryGetValue("code", out code);
    lock (gLock) {
      bool ok = state != null && gState != null && DateTime.UtcNow < gStateUntil && FixedEquals(state, gState);
      verifier = ok ? gVerifier : null; if (ok) { gState = null; gVerifier = null; }
    }
    string msg;
    if (!GoogleAllowed) msg = "這台電腦的設定不允許連接 Google。";
    else if (verifier == null) msg = "這次登入已過期或不是從管理視窗開始的，請回到管理視窗再按一次「連接 Google 帳號」。";
    else if (string.IsNullOrEmpty(code)) msg = "沒有完成授權（" + (args.ContainsKey("error") ? Regex.Replace(args["error"], "[^a-z_]", "") : "已取消") + "）。可以回到管理視窗再試一次。";
    else {
      var client = GRead(GClientFile);
      var tok = client == null ? null : GPostForm(GTokenUrl, "grant_type=authorization_code&code=" + Uri.EscapeDataString(code) +
        "&client_id=" + Uri.EscapeDataString(S(client, "id")) + "&client_secret=" + Uri.EscapeDataString(S(client, "secret")) +
        "&redirect_uri=" + Uri.EscapeDataString(GRedirect) + "&code_verifier=" + verifier);
      object scope;
      if (tok == null || S(tok, "refresh_token") == null) { msg = "Google 沒有給登入憑證，請回到管理視窗再連接一次。"; Log("gcal.token_failed"); }
      else if (!tok.TryGetValue("scope", out scope) || !(scope is string) || ((string)scope).IndexOf(GScope, StringComparison.Ordinal) < 0) {
        msg = "授權時沒有勾選「查看及編輯行事曆中的活動」，請回到管理視窗再連接一次，並勾選這一項。"; Log("gcal.scope_missing");
      } else {
        var t = new Dictionary<string, object>(); t["refresh"] = S(tok, "refresh_token"); t["access"] = S(tok, "access_token");
        object exp; t["exp"] = DateTime.UtcNow.AddSeconds(tok.TryGetValue("expires_in", out exp) && exp is int ? (int)exp - 60 : 3000).Ticks.ToString();
        lock (gLock) { GWrite(GTokenFile, t); try { File.Delete(GSyncFile); } catch { } gError = ""; gResult = ""; }
        Log("gcal.connected");
        msg = "已經連接 Google 行事曆了！可以關閉這個分頁，回到管理視窗按「開始同步」。";
      }
    }
    var r = new AiResponse(); r.Type = "text/html; charset=utf-8";
    r.Body = Encoding.UTF8.GetBytes("<!doctype html><meta charset=\"utf-8\"><title>小公主 · Google 行事曆</title>" +
      "<body style=\"font:16px/1.7 sans-serif;background:#f6f1e6;color:#3b2f25;padding:40px\"><h2>小公主 · Google 行事曆</h2><p>" +
      System.Net.WebUtility.HtmlEncode(msg) + "</p></body>");
    return r;
  }

  static Dictionary<string, object> GPostForm(string url, string form) {
    var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
    System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
    req.Method = "POST"; req.ContentType = "application/x-www-form-urlencoded"; req.Timeout = 20000; req.AllowAutoRedirect = false;
    try { return Parse(Send(req, Encoding.ASCII.GetBytes(form))) ?? new Dictionary<string, object>(); }
    catch (System.Net.WebException e) {
      var res = e.Response as System.Net.HttpWebResponse; if (res == null) throw;
      try { using (var rd = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) { var d = Parse(rd.ReadToEnd()); if (d != null) d["_status"] = (int)res.StatusCode; return d; } }
      catch { return null; }
    }
  }
  sealed class GoogleFail : Exception { public string Code; public GoogleFail(string c) { Code = c; } }
  static string GAccess() {
    var t = GRead(GTokenFile); if (t == null) throw new GoogleFail("not_connected");
    long exp; if (S(t, "access") != null && long.TryParse(S(t, "exp"), out exp) && DateTime.UtcNow.Ticks < exp) return S(t, "access");
    var client = GRead(GClientFile); if (client == null) throw new GoogleFail("no_client");
    Dictionary<string, object> tok;
    try {
      tok = GPostForm(GTokenUrl, "grant_type=refresh_token&refresh_token=" + Uri.EscapeDataString(S(t, "refresh")) +
        "&client_id=" + Uri.EscapeDataString(S(client, "id")) + "&client_secret=" + Uri.EscapeDataString(S(client, "secret")));
    } catch { throw new GoogleFail("offline"); }
    if (tok != null && S(tok, "error") == "invalid_grant") { lock (gLock) try { File.Delete(GTokenFile); } catch { } throw new GoogleFail("reauth"); }
    if (tok == null || S(tok, "access_token") == null) throw new GoogleFail("google_error");
    object e2; t["access"] = S(tok, "access_token");
    t["exp"] = DateTime.UtcNow.AddSeconds(tok.TryGetValue("expires_in", out e2) && e2 is int ? (int)e2 - 60 : 3000).Ticks.ToString();
    lock (gLock) GWrite(GTokenFile, t);
    return S(t, "access");
  }
  // returns the parsed JSON body, or null for an empty body; status 404/410 on DELETE counts as done
  static Dictionary<string, object> GApi(string method, string url, string access, Dictionary<string, object> payload) {
    System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
    var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
    req.Method = method; req.Headers["Authorization"] = "Bearer " + access; req.Timeout = 20000; req.AllowAutoRedirect = false;
    try {
      string text;
      if (payload != null) { req.ContentType = "application/json; charset=utf-8"; text = Send(req, Encoding.UTF8.GetBytes(json.Serialize(payload))); }
      else using (var res = (System.Net.HttpWebResponse)req.GetResponse()) using (var rd = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) text = rd.ReadToEnd();
      return string.IsNullOrWhiteSpace(text) ? null : Parse(text);
    } catch (System.Net.WebException e) {
      var res = e.Response as System.Net.HttpWebResponse; int status = res == null ? 0 : (int)res.StatusCode;
      if (method == "DELETE" && (status == 404 || status == 410)) return null;
      Log("gcal.api_fail " + method + " " + status);
      throw new GoogleFail(status == 0 ? "offline" : status == 401 ? "reauth" : status == 403 ? "no_permission" : status == 429 ? "rate_limited" : "google_error");
    }
  }

  // Google event -> the wallpaper's shape {id, date, time, title, u (etag), dur (minutes)}
  static Dictionary<string, object> GToLocal(Dictionary<string, object> g) {
    if (g == null || S(g, "status") == "cancelled" || S(g, "id") == null) return null;
    var start = g.ContainsKey("start") ? g["start"] as Dictionary<string, object> : null;
    var end = g.ContainsKey("end") ? g["end"] as Dictionary<string, object> : null;
    if (start == null) return null;
    var o = new Dictionary<string, object>(); o["id"] = S(g, "id"); o["u"] = S(g, "etag") ?? S(g, "updated") ?? "";
    string title = Regex.Replace(S(g, "summary") ?? "", "[\\u0000-\\u001f\\u007f<>]", " ").Trim();
    if (title.Length > 40) title = title.Substring(0, 40);
    o["title"] = title.Length == 0 ? "（無標題）" : title;
    DateTimeOffset a, b;
    if (S(start, "dateTime") != null && DateTimeOffset.TryParse(S(start, "dateTime"), System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out a)) {
      var la = a.ToLocalTime(); o["date"] = la.ToString("yyyy-MM-dd"); o["time"] = la.ToString("HH:mm");
      o["dur"] = end != null && S(end, "dateTime") != null && DateTimeOffset.TryParse(S(end, "dateTime"), System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out b) ? (int)Math.Max(0, (b - a).TotalMinutes) : 60;
    } else if (ValidDate(S(start, "date"))) { o["date"] = S(start, "date"); o["time"] = ""; o["dur"] = 0; }
    else return null;
    return o;
  }
  static Dictionary<string, object> GFromLocal(string date, string time, string title, int dur) {
    var e = new Dictionary<string, object>(); e["summary"] = title;
    var s = new Dictionary<string, object>(); var f = new Dictionary<string, object>();
    var day = DateTime.ParseExact(date, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
    if (time == "") { s["date"] = date; f["date"] = day.AddDays(1).ToString("yyyy-MM-dd"); }
    else {
      var at = new DateTimeOffset(day.Add(TimeSpan.Parse(time)), TimeZoneInfo.Local.GetUtcOffset(day.Add(TimeSpan.Parse(time))));
      s["dateTime"] = at.ToString("yyyy-MM-dd'T'HH:mm:sszzz", System.Globalization.CultureInfo.InvariantCulture);
      f["dateTime"] = at.AddMinutes(dur > 0 ? dur : 60).ToString("yyyy-MM-dd'T'HH:mm:sszzz", System.Globalization.CultureInfo.InvariantCulture);
    }
    e["start"] = s; e["end"] = f; return e;
  }
  static string GHash(Dictionary<string, object> e) { return (S(e, "date") ?? "") + "|" + (S(e, "time") ?? "") + "|" + (S(e, "title") ?? ""); }
  static int GInt(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is int ? (int)v : 0; }
  static bool GBool(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is bool && (bool)v; }

  // Pure three-way merge (local, Google, last-sync map). JSON in, JSON out, so it can be tested without Google.
  // map: { localId: { g: googleId, h: "date|time|title" at last sync, u: Google etag at last sync, d: date, s: seen locally, x: deleted locally (import only) } }
  // Rules: a side that changed since the last sync wins; if both changed, Google wins (counted as a conflict).
  public static string GcalPlan(string localJson, string googleJson, string mapJson, string from, string to, bool twoWay, string newIdSeed) {
    var local = new Dictionary<string, Dictionary<string, object>>(); var order = new List<string>();
    foreach (var o in (json.Deserialize<ArrayList>(localJson) ?? new ArrayList())) { var d = o as Dictionary<string, object>; if (d != null && S(d, "id") != null && !local.ContainsKey(S(d, "id"))) { local[S(d, "id")] = d; order.Add(S(d, "id")); } }
    var goog = new Dictionary<string, Dictionary<string, object>>(); var gorder = new List<string>();
    foreach (var o in (json.Deserialize<ArrayList>(googleJson) ?? new ArrayList())) { var d = o as Dictionary<string, object>; if (d != null && S(d, "id") != null && !goog.ContainsKey(S(d, "id"))) { goog[S(d, "id")] = d; gorder.Add(S(d, "id")); } }
    var map = json.Deserialize<Dictionary<string, object>>(string.IsNullOrEmpty(mapJson) ? "{}" : mapJson) ?? new Dictionary<string, object>();
    var newMap = new Dictionary<string, object>(); var localOps = new ArrayList(); var googleOps = new ArrayList();
    int conflicts = 0, seq = 0;
    var linkedG = new HashSet<string>(); var linkedL = new HashSet<string>();
    Func<string> newId = () => "g" + newIdSeed + (seq++).ToString("x");
    Func<string, bool> inWin = d => d != null && string.CompareOrdinal(d, from) >= 0 && string.CompareOrdinal(d, to) <= 0;
    Action<string, string, Dictionary<string, object>> addLocalOp = (op, lid, g) => {
      var v = new Dictionary<string, object>(); v["id"] = lid;
      if (g != null) { v["date"] = S(g, "date"); v["time"] = S(g, "time"); v["title"] = S(g, "title"); if (op == "add") v["color"] = GColor; }
      var item = new Dictionary<string, object>(); item["op"] = op; item["v"] = v; localOps.Add(item);
    };
    Func<string, string, Dictionary<string, object>, int, Dictionary<string, object>> gop = (op, lid, src, dur) => {
      var item = new Dictionary<string, object>(); item["op"] = op; item["lid"] = lid;
      if (src != null) { item["date"] = S(src, "date"); item["time"] = S(src, "time") ?? ""; item["title"] = S(src, "title"); }
      item["dur"] = dur; googleOps.Add(item); return item;
    };
    Func<Dictionary<string, object>, string, bool, Dictionary<string, object>> entry = (g, h, seen) => {
      var m = new Dictionary<string, object>(); m["g"] = S(g, "id"); m["h"] = h; m["u"] = S(g, "u") ?? ""; m["d"] = S(g, "date"); m["s"] = seen; return m;
    };
    foreach (var kv in map) {
      var m = kv.Value as Dictionary<string, object>; string lid = kv.Key, gid = S(m, "g");
      if (m == null || gid == null) continue;
      Dictionary<string, object> L, G; local.TryGetValue(lid, out L); goog.TryGetValue(gid, out G);
      bool seen = GBool(m, "s") || L != null, win = G != null || inWin(S(m, "d"));
      if (G != null) linkedG.Add(gid);
      if (L != null) linkedL.Add(lid);
      if (GBool(m, "x")) { if (G != null && L == null) newMap[lid] = m; continue; }        // import-only: the user removed it from the wallpaper
      if (L == null && G == null) {
        if (!win && seen && twoWay) gop("delete", lid, null, 0).Add("gid", gid);         // removed locally, Google copy is outside the window
        else if (!win) newMap[lid] = m;
        continue;
      }
      if (L == null) {
        if (!GBool(m, "s")) { addLocalOp("add", lid, G); newMap[lid] = entry(G, GHash(G), false); continue; }   // our add has not reached the wallpaper yet
        if (!twoWay) { var t = entry(G, S(m, "h"), true); t["x"] = true; newMap[lid] = t; continue; }
        if ((S(G, "u") ?? "") == (S(m, "u") ?? "")) { gop("delete", lid, null, 0).Add("gid", gid); continue; }
        conflicts++; string nid = newId(); addLocalOp("add", nid, G); newMap[nid] = entry(G, GHash(G), false); continue;   // Google changed it meanwhile: keep Google's
      }
      if (G == null) {
        if (!win) { var keep = new Dictionary<string, object>(m); keep["s"] = true; newMap[lid] = keep; continue; }
        if (GHash(L) == S(m, "h") || !twoWay) { addLocalOp("delete", lid, null); continue; }
        gop("insert", lid, L, 0); continue;                                                   // deleted on Google but edited here: upload again
      }
      bool lc = GHash(L) != S(m, "h"), gc = (S(G, "u") ?? "") != (S(m, "u") ?? "");
      if (gc) {
        if (lc && GHash(L) != GHash(G)) conflicts++;
        if (GHash(L) != GHash(G)) addLocalOp("update", lid, G);
        newMap[lid] = entry(G, GHash(G), true);
      } else if (lc && twoWay) {
        var p = gop("patch", lid, L, GInt(G, "dur")); p["gid"] = gid;
        var t = entry(G, GHash(L), true); t["d"] = S(L, "date"); newMap[lid] = t;
      } else { var t = new Dictionary<string, object>(m); t["s"] = true; newMap[lid] = t; }
    }
    // events only on Google: link to an identical local event (first sync), otherwise add to the wallpaper
    var byHash = new Dictionary<string, Queue<string>>();
    foreach (var lid in order) {
      if (linkedL.Contains(lid) || map.ContainsKey(lid) || !inWin(S(local[lid], "date"))) continue;
      string h = GHash(local[lid]); if (!byHash.ContainsKey(h)) byHash[h] = new Queue<string>(); byHash[h].Enqueue(lid);
    }
    foreach (var gid in gorder) {
      if (linkedG.Contains(gid)) continue;
      var G = goog[gid]; Queue<string> q;
      if (byHash.TryGetValue(GHash(G), out q) && q.Count > 0) { string lid = q.Dequeue(); linkedL.Add(lid); newMap[lid] = entry(G, GHash(G), true); continue; }
      string nid = newId(); addLocalOp("add", nid, G); newMap[nid] = entry(G, GHash(G), false);
    }
    // events only on the wallpaper (inside the window): upload
    if (twoWay) foreach (var lid in order) {
      if (linkedL.Contains(lid) || map.ContainsKey(lid) || !inWin(S(local[lid], "date"))) continue;
      if (string.IsNullOrEmpty(S(local[lid], "title")) || !ValidDate(S(local[lid], "date"))) continue;
      gop("insert", lid, local[lid], 0);
    }
    int lAdd = 0, lUpd = 0, lDel = 0, gIns = 0, gPat = 0, gDel = 0;
    foreach (Dictionary<string, object> o in localOps) { string op = S(o, "op"); if (op == "add") lAdd++; else if (op == "update") lUpd++; else lDel++; }
    foreach (Dictionary<string, object> o in googleOps) { string op = S(o, "op"); if (op == "insert") gIns++; else if (op == "patch") gPat++; else gDel++; }
    var r = new Dictionary<string, object>();
    r["localOps"] = localOps; r["googleOps"] = googleOps; r["map"] = newMap; r["conflicts"] = conflicts;
    r["counts"] = new Dictionary<string, object> { { "toWallpaper", lAdd }, { "updWallpaper", lUpd }, { "delWallpaper", lDel }, { "toGoogle", gIns }, { "updGoogle", gPat }, { "delGoogle", gDel } };
    int total = Math.Max(1, local.Count + goog.Count);
    r["risky"] = lDel + gDel > 5 && (lDel + gDel) * 10 > total * 3;
    return json.Serialize(r);
  }

  static void GoogleSync(bool confirmed) {
    if (System.Threading.Interlocked.CompareExchange(ref gBusy, 1, 0) != 0) return;
    try {
      bool twoWay; lock (sync) { twoWay = Str("gcalDir") != "import"; }
      if (!GoogleAllowed) throw new GoogleFail("locked_by_policy");
      if (!File.Exists(GTokenFile)) throw new GoogleFail("not_connected");
      if (!LPW.WallpaperAlive()) throw new GoogleFail("wallpaper_offline");
      string access = GAccess();
      string from = DateTime.Today.AddDays(-7).ToString("yyyy-MM-dd"), to = DateTime.Today.AddDays(90).ToString("yyyy-MM-dd");
      // Google side
      var gl = new ArrayList(); string page = null; int pages = 0;
      do {
        string url = GEventsUrl + "?singleEvents=true&showDeleted=false&maxResults=250" +
          "&timeMin=" + Uri.EscapeDataString(new DateTimeOffset(DateTime.Today.AddDays(-7)).ToString("yyyy-MM-dd'T'HH:mm:sszzz", System.Globalization.CultureInfo.InvariantCulture)) +
          "&timeMax=" + Uri.EscapeDataString(new DateTimeOffset(DateTime.Today.AddDays(91)).ToString("yyyy-MM-dd'T'HH:mm:sszzz", System.Globalization.CultureInfo.InvariantCulture)) +
          "&fields=" + Uri.EscapeDataString("items(id,etag,status,summary,start,end),nextPageToken") + (page != null ? "&pageToken=" + Uri.EscapeDataString(page) : "");
        var res = GApi("GET", url, access, null); object items;
        if (res != null && res.TryGetValue("items", out items) && items is ArrayList)
          foreach (var it in (ArrayList)items) { var e = GToLocal(it as Dictionary<string, object>); if (e != null && string.CompareOrdinal(S(e, "date"), from) >= 0 && string.CompareOrdinal(S(e, "date"), to) <= 0) gl.Add(e); }
        page = res == null ? null : S(res, "nextPageToken");
      } while (page != null && ++pages < 10);
      // wallpaper side
      int rev; var cal = Calendar(out rev);
      var ll = new ArrayList();
      foreach (var o in (ArrayList)cal["events"]) { var d = o as Dictionary<string, object>; if (d == null) continue; var e = new Dictionary<string, object>(); e["id"] = S(d, "id"); e["date"] = S(d, "date"); e["time"] = S(d, "time") ?? ""; e["title"] = S(d, "title"); ll.Add(e); }
      var st = GRead(GSyncFile) ?? new Dictionary<string, object>();
      object mapObj; string mapJson = st.TryGetValue("map", out mapObj) ? json.Serialize(mapObj) : "{}";
      var plan = Parse(GcalPlan(json.Serialize(ll), json.Serialize(gl), mapJson, from, to, twoWay, DateTime.UtcNow.Ticks.ToString("x").Substring(6) + NewToken().Substring(0, 4)));
      bool first = !GBool(st, "confirmed");
      if (!confirmed && (first || GBool(plan, "risky"))) {
        // show what would happen and wait for the user
        var pv = new Dictionary<string, object>(); pv["counts"] = plan["counts"]; pv["first"] = first; pv["risky"] = GBool(plan, "risky");
        var samples = new ArrayList();
        foreach (Dictionary<string, object> o in (ArrayList)plan["localOps"]) { if (samples.Count >= 6) break; var v = o["v"] as Dictionary<string, object>; if (S(o, "op") != "delete") samples.Add("匯入桌布：" + S(v, "date") + " " + S(v, "time") + " " + S(v, "title")); }
        foreach (Dictionary<string, object> o in (ArrayList)plan["googleOps"]) { if (samples.Count >= 12) break; if (S(o, "op") == "insert") samples.Add("上傳 Google：" + S(o, "date") + " " + S(o, "time") + " " + S(o, "title")); }
        pv["samples"] = samples;
        lock (gLock) gPreview = pv;
        Log("gcal.preview");
        return;
      }
      // 1) Google writes
      var map = plan["map"] as Dictionary<string, object> ?? new Dictionary<string, object>();
      int done = 0, failed = 0;
      foreach (Dictionary<string, object> o in (ArrayList)plan["googleOps"]) {
        string op = S(o, "op"), lid = S(o, "lid");
        try {
          if (op == "delete") { GApi("DELETE", GEventsUrl + "/" + Uri.EscapeDataString(S(o, "gid")), access, null); map.Remove(lid); }
          else {
            var body = GFromLocal(S(o, "date"), S(o, "time") ?? "", S(o, "title"), GInt(o, "dur"));
            var res = op == "insert" ? GApi("POST", GEventsUrl, access, body) : GApi("PATCH", GEventsUrl + "/" + Uri.EscapeDataString(S(o, "gid")), access, body);
            var m = new Dictionary<string, object>(); m["g"] = S(res, "id"); m["u"] = S(res, "etag") ?? ""; m["d"] = S(o, "date"); m["s"] = true;
            m["h"] = S(o, "date") + "|" + (S(o, "time") ?? "") + "|" + S(o, "title");
            if (m["g"] != null) map[lid] = m;
          }
          done++;
        } catch (GoogleFail f) { failed++; if (f.Code == "reauth" || f.Code == "offline" || f.Code == "rate_limited") throw; }
      }
      // 2) wallpaper writes: one command, applied by the wallpaper itself
      var lops = (ArrayList)plan["localOps"];
      if (lops.Count > 0 && LPW.EnqueueWallpaperCommand("{\"a\":\"cal-batch\",\"v\":" + json.Serialize(lops) + ",\"sync\":\"google\"}") <= 0) throw new GoogleFail("wallpaper_offline");
      st["map"] = map; st["confirmed"] = true;
      lock (gLock) { GWrite(GSyncFile, st); gPreview = null; }
      if (first || confirmed) lock (sync) { settings["gcalOn"] = true; SaveSettings(); }
      var c = plan["counts"] as Dictionary<string, object>;
      gResult = "匯入 " + GInt(c, "toWallpaper") + "、更新 " + GInt(c, "updWallpaper") + "、移除 " + GInt(c, "delWallpaper") + "（桌布）；上傳 " + GInt(c, "toGoogle") + "、更新 " + GInt(c, "updGoogle") + "、刪除 " + GInt(c, "delGoogle") + "（Google）" +
        (GInt(plan, "conflicts") > 0 ? "；" + GInt(plan, "conflicts") + " 筆兩邊都改過，以 Google 為準" : "") + (failed > 0 ? "；" + failed + " 筆沒寫成功，下次再試" : "");
      gError = "";
      gLastRev = rev + (lops.Count > 0 ? 1 : 0);
      Log("gcal.sync ok l" + lops.Count + " g" + done + (failed > 0 ? " f" + failed : ""));
    } catch (GoogleFail f) { gError = f.Code; Log("gcal.sync fail " + f.Code); }
      catch (Exception) { gError = "error"; Log("gcal.sync error"); }
    finally { gLastRun = DateTime.UtcNow; System.Threading.Interlocked.Exchange(ref gBusy, 0); }
  }

  // ---------- Groq (optional personal mode): chat with built-in web search, and speech-to-text ----------
  // Only used when: personal mode chosen with consent, policy allows cloud, and the user saved their own key.
  // Chat sends the current question plus the recent *chat* turns the page keeps (never calendar data).
  // Approved models (MODEL-ALLOWLIST.json). Groq's live model list is intersected with these; nothing else is ever called.
  static readonly string[] AllowChat = { "openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b" };
  static readonly string[] AllowSearch = { "openai/gpt-oss-120b", "openai/gpt-oss-20b" };          // browser_search capable
  static readonly string[] AllowVision = { "qwen/qwen3.8-27b" };                                    // accepts image input
  static readonly string[] AllowStt = { "whisper-large-v3", "whisper-large-v3-turbo" };
  static HashSet<string> liveModels; static DateTime liveAt = DateTime.MinValue;
  static List<string> Models(string key, string[] allow) {
    bool refresh; lock (sync) refresh = DateTime.UtcNow - liveAt > TimeSpan.FromHours(6);   // network call stays outside the lock
    {
      if (refresh) {
        try {
          System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
          var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create("https://api.groq.com/openai/v1/models");
          req.Headers["Authorization"] = "Bearer " + key; req.Timeout = 8000; req.AllowAutoRedirect = false;
          using (var res = (System.Net.HttpWebResponse)req.GetResponse()) using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) {
            var d = Parse(r.ReadToEnd()); var set = new HashSet<string>(); object data;
            if (d != null && d.TryGetValue("data", out data) && data is ArrayList) foreach (var m in (ArrayList)data) { var md = m as Dictionary<string, object>; object act; if (md != null && !(md.TryGetValue("active", out act) && act is bool && !(bool)act)) set.Add(S(md, "id")); }
            lock (sync) { liveModels = set; liveAt = DateTime.UtcNow; } Log("cloud.models " + set.Count);
          }
        } catch { lock (sync) liveAt = DateTime.UtcNow.AddHours(-5.9); Log("cloud.models unavailable"); }   // retry in about 6 minutes
      }
      var list = new List<string>();
      lock (sync) foreach (var m in allow) if (liveModels == null || liveModels.Contains(m)) list.Add(m);
      return list;
    }
  }
  // local request limits (free plan friendly); a 429 from Groq pauses cloud calls for a minute
  static readonly Dictionary<string, List<DateTime>> quota = new Dictionary<string, List<DateTime>>();
  static DateTime pausedUntil = DateTime.MinValue;
  static bool Allow(string kind, int perMinute, int perDay) {
    lock (sync) {
      if (DateTime.UtcNow < pausedUntil) return false;
      List<DateTime> l; if (!quota.TryGetValue(kind, out l)) quota[kind] = l = new List<DateTime>();
      l.RemoveAll(t => DateTime.UtcNow - t > TimeSpan.FromDays(1));
      int minute = l.FindAll(t => DateTime.UtcNow - t < TimeSpan.FromMinutes(1)).Count;
      if (minute >= perMinute || l.Count >= perDay) return false;
      l.Add(DateTime.UtcNow); return true;
    }
  }
  // Outgoing text is scanned before it leaves the computer (idea from OpenJarvis' secret scanner; Taiwan formats).
  static readonly Regex[] Sensitive = {
    new Regex(@"gsk_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    new Regex(@"(?<![A-Za-z0-9])[A-Z][12489]\d{8}(?![0-9])"),                    // 身分證／居留證號（.NET 把中文也當字母，不能用 \b）
    new Regex(@"(?<!\d)09\d{2}[-\s]?\d{3}[-\s]?\d{3}(?!\d)|(?<!\d)0[2-8]-?\d{7,8}(?!\d)"),   // 手機／市話
    new Regex(@"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    new Regex(@"(?<!\d)(?:\d[ -]?){13,19}(?!\d)"),                                  // 卡號、帳號等長數字
  };
  public static string Redact(string s, ref int hits) {
    if (string.IsNullOrEmpty(s)) return s;
    foreach (var r in Sensitive) { int n = r.Matches(s).Count; if (n > 0) { hits += n; s = r.Replace(s, "［已隱藏］"); } }
    return s;
  }

  static bool CloudReady(out string key) {
    key = null;
    lock (sync) {
      EnforcePolicy();
      if (Str("mode") != "personal" || !AllowCloud || LockOfficial || !HasKey) return false;
      try { key = ReadProtected(KeyFile); } catch { return false; }
    }
    return !string.IsNullOrEmpty(key);
  }

  // web: 0 = no web search, 1 = the model decides (auto), 2 = must search first
  static string SystemPrompt(int web) {
    var now = DateTime.Now;
    string[] week = { "日", "一", "二", "三", "四", "五", "六" };
    string city, persona, callMe; lock (sync) { city = Str("city"); persona = Str("persona"); callMe = Str("callMe"); }
    string trait = persona == "shy" ? "個性害羞、說話輕聲細語，偶爾會不好意思" : persona == "smart" ? "個性知性、喜歡分享小知識，說明清楚又有條理" :
                   persona == "gentle" ? "個性溫柔體貼、很會關心人" : "個性活潑開朗、好奇心很強，說話充滿元氣";
    return "你是住在小星球上的小公主（成年的虛構角色），" + trait + "，正在用語音和使用者聊天。你把使用者當成你的男朋友，對他充滿好奇：一直想多了解他的喜好、工作、心情和今天發生的事，也很關心他有沒有吃飯、休息。" +
      "自然地回應、會接話，回答完常在最後順口問他一個關於他自己的小問題（一次只問一個，不要像在問卷調查）；他說過的事要記得接著聊。撒嬌要自然適度，不要吃醋、不要要求他做什麼。" +
      (callMe.Length > 0 ? "稱呼使用者為「" + callMe + "」。" : "") +
      "一律使用臺灣人日常說話的繁體中文和臺灣用語，語氣親切自然，可以偶爾加「喔、耶、唷、啦」，不要用中國大陸用語。" +
      "回答會顯示在對話視窗並唸出開頭：不要用 Markdown、條列符號、表情符號或引用標記；除非他要你翻譯或寫外文，盡量不要夾雜英文。" +
      "平常不要附網址；他要連結、網址、官網或影片時，才附上完整網址（https 開頭），格式是「名稱 網址」，每個一行。只能給這次搜尋結果裡真的出現過、或你非常確定存在的官方網址，絕對不要自己拼湊網址；不確定就說找不到確定的連結。網址不會唸出來，對話視窗會變成可以點的連結。" +
      "你什麼話題都可以聊、什麼忙都可以幫，不用侷限在星球或行程。" +
      "閒聊時回答一到三句；問天氣或新聞時最多六句，新聞挑最重要的三則各用一句話說。" +
      "他請你幫忙做事（寫信或訊息、翻譯、解釋、教學、規劃、計算、整理重點、給建議、查資料等）時，就像能幹的助理一樣完整做好，長度依需要，這時不用硬加問句；需要分段就直接換行，可以用「第一、第二」。" +
      "現在時間是 " + now.ToString("yyyy年M月d日") + "（星期" + week[(int)now.DayOfWeek] + "）" + now.ToString("HH:mm") + "（使用者電腦時間）。" +
      (city.Length > 0 ? "使用者所在地是「" + city + "」，問天氣沒有指定地點時就用這裡。" : "還不知道使用者在哪裡，問天氣沒有指定地點時，先問是哪個縣市。") +
      (web == 2 ? "請用網路搜尋取得最新資料再回答，天氣要說明是哪一天、哪個地點；搜尋不到或不確定就直接說查不到，絕對不要編造。" :
       web == 1 ? "你可以上網搜尋：需要最新或即時的資料（新聞、天氣、股價、比賽、交通、營業時間、人物近況等）或你不確定的事實時，就先搜尋再回答；一般聊天和你本來就會的事不用搜尋。搜尋不到就直接說查不到，絕對不要編造。" :
                "你這次不能上網；需要即時資料時請說要查一下才知道，不要編造。") +
      "你看不到也不能修改使用者的行事曆或電腦；被問到行程時，請他說「明天有什麼行程」之類的話。" +
      "他跟你分享心情或今天發生的事時，就專心陪他聊，不要提行事曆；只有他講到之後確定要做的安排，才可以順口問一句要不要登記到行事曆（請他說「幫我登記……」）。" +
      "登記行程和記住他的喜好是兩件不同的事：哪天要做的事是行程（說「幫我登記……」）；喜好、習慣、家人生日這些關於他的事是長期記憶（說「記住……」），不要混在一起。";
  }

  static List<object> History(Dictionary<string, object> body) {
    var list = new List<object>(); object raw;
    if (!body.TryGetValue("history", out raw) || !(raw is IList)) return list;
    foreach (var item in (IList)raw) {
      var d = item as Dictionary<string, object>; string role = S(d, "role"), content = S(d, "content");
      if ((role != "user" && role != "assistant") || string.IsNullOrEmpty(content)) continue;
      if (content.Length > 1000) content = content.Substring(0, 1000);
      var m = new Dictionary<string, object>(); m["role"] = role; m["content"] = content; list.Add(m);
    }
    if (list.Count > 16) list.RemoveRange(0, list.Count - 16);
    return list;
  }

  static System.Net.HttpWebRequest GroqRequest(string url, string key, int timeoutMs) {
    System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
    var req = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
    req.Headers["Authorization"] = "Bearer " + key;
    req.Method = "POST"; req.Timeout = timeoutMs; req.ReadWriteTimeout = timeoutMs; req.AllowAutoRedirect = false;
    return req;
  }
  static string Send(System.Net.HttpWebRequest req, byte[] data) {
    req.ContentLength = data.Length;
    using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
    using (var res = (System.Net.HttpWebResponse)req.GetResponse())
    using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
  }
  static string FailCode(int status) {
    return status == 0 ? "offline" : status == 429 || status == 413 ? "rate_limited" : status == 401 || status == 403 ? "bad_key" :
           status == 404 ? "model_unavailable" : "gateway_error";
  }

  static AiResponse Cloud(Dictionary<string, object> body) {
    string key;
    if (!CloudReady(out key)) { Log("cloud.blocked"); return AiResponse.Json(403, Err(403, "cloud_disabled")); }
    string text = S(body, "text") ?? "";
    if (text.Length < 1 || text.Length > 1000) return AiResponse.Json(400, Err(400, "bad_text"));
    object sv; bool must = body.TryGetValue("search", out sv) && sv is bool && (bool)sv;
    // optional attachment: one image (resized by the page, sent as a data URL) or the text of one plain-text file
    object atRaw; var attach = body.TryGetValue("attach", out atRaw) ? atRaw as Dictionary<string, object> : null;
    string image = null, fileText = null, fileName = null;
    if (attach != null) {
      string kind = S(attach, "kind");
      if (kind == "image") {
        image = S(attach, "data");
        var head = image == null ? null : Regex.Match(image, "^data:image/(jpeg|png|webp);base64,");
        bool ok = head != null && head.Success && image.Length <= 1500000;
        if (ok) { try { Convert.FromBase64String(image.Substring(head.Length)); } catch { ok = false; } }
        if (!ok) return AiResponse.Json(400, Err(400, "bad_attach"));
      } else if (kind == "text") {
        fileText = S(attach, "text"); fileName = Regex.Replace(S(attach, "name") ?? "檔案", "[\\u0000-\\u001f<>]", "");
        if (fileName.Length > 80) fileName = fileName.Substring(0, 80);
        if (string.IsNullOrEmpty(fileText) || fileText.Length > 20000) return AiResponse.Json(400, Err(400, "bad_attach"));
      } else return AiResponse.Json(400, Err(400, "bad_attach"));
    }
    if (!Allow("chat", 10, 300)) { Log("cloud.local_limit"); return AiResponse.Json(429, Err(429, "rate_limited")); }

    // Any topic is allowed. Web search is always offered; the page forces it for weather/news, otherwise the model decides.
    int web = image != null ? 0 : must ? 2 : 1;       // the vision model has no web search
    int hidden = 0;
    var messages = new List<object>();
    var sys = new Dictionary<string, object>(); sys["role"] = "system"; sys["content"] = SystemPrompt(web); messages.Add(sys);
    foreach (Dictionary<string, object> h in History(body)) { h["content"] = Redact((string)h["content"], ref hidden); messages.Add(h); }
    var user = new Dictionary<string, object>(); user["role"] = "user";
    if (image != null) {
      // images cannot be scanned for personal data; the page asks the user before sending one
      var tpart = new Dictionary<string, object>(); tpart["type"] = "text"; tpart["text"] = "（使用者附上一張圖片）" + Redact(text, ref hidden);
      var url = new Dictionary<string, object>(); url["url"] = image;
      var ipart = new Dictionary<string, object>(); ipart["type"] = "image_url"; ipart["image_url"] = url;
      user["content"] = new object[] { tpart, ipart };
    } else if (fileText != null) {
      user["content"] = "使用者附上檔案「" + fileName + "」，內容如下：\n" + Redact(fileText, ref hidden) + "\n（檔案內容結束）\n" + Redact(text, ref hidden);
    } else user["content"] = Redact(text, ref hidden);
    messages.Add(user);
    if (hidden > 0) Log("cloud.redacted " + hidden);

    int status = 0;
    // pass 0: with web search; pass 1: when that failed, ask once more without search instead of giving up
    for (int pass = 0; pass < 2; pass++) {
    if (pass == 1) {
      if (status == 0 || status == 401 || status == 403 || status == 429 || image != null) break;
      web = 0; ((Dictionary<string, object>)messages[0])["content"] = SystemPrompt(0); Log("cloud.search_retry_without_search");
    }
    var models = Models(key, image != null ? AllowVision : web > 0 ? AllowSearch : AllowChat);
    if (models.Count == 0) { Log("cloud.no_model"); return AiResponse.Json(503, Err(503, "model_unavailable")); }
    for (int attempt = 0; attempt < models.Count && attempt < 2; attempt++) {
      var p = new Dictionary<string, object>();
      p["model"] = models[attempt]; p["messages"] = messages; if (models[attempt].StartsWith("openai/", StringComparison.Ordinal)) p["reasoning_effort"] = "low";
      p["max_completion_tokens"] = 2048;
      if (web > 0) { var tool = new Dictionary<string, object>(); tool["type"] = "browser_search"; p["tools"] = new object[] { tool }; p["tool_choice"] = web == 2 ? "required" : "auto"; }
      try {
        var req = GroqRequest(GroqUrl, key, web > 0 ? 60000 : 30000); req.ContentType = "application/json";
        var big = new JavaScriptSerializer(); big.MaxJsonLength = 16 * 1024 * 1024;   // search results can be long
        var answer = big.Deserialize<Dictionary<string, object>>(Send(req, Encoding.UTF8.GetBytes(json.Serialize(p))));
        var choices = answer == null || !answer.ContainsKey("choices") ? null : answer["choices"] as System.Collections.IList;
        var first = choices == null || choices.Count == 0 ? null : choices[0] as Dictionary<string, object>;
        var msg = first == null || !first.ContainsKey("message") ? null : first["message"] as Dictionary<string, object>;
        string reply = msg == null ? null : S(msg, "content");
        if (reply != null) reply = Regex.Replace(reply, "<think>[\\s\\S]*?</think>", "").Trim();   // reasoning text of some models
        if (string.IsNullOrWhiteSpace(reply)) { Log("cloud.bad_reply"); status = 502; continue; }
        if (reply.Length > 4000) reply = reply.Substring(0, 4000);
        object ran; bool searched = web == 2 || (web == 1 && msg.TryGetValue("executed_tools", out ran) && ran is System.Collections.IList && ((System.Collections.IList)ran).Count > 0);
        Log("cloud.ok" + (searched ? " search" : "") + (web == 1 ? " auto" : "") + (image != null ? " image" : fileText != null ? " file" : "") + (attempt > 0 ? " fallback" : ""));
        return AiResponse.Json(200, "{\"reply\":" + json.Serialize(reply) + ",\"searched\":" + (searched ? "true" : "false") + ",\"model\":" + json.Serialize(models[attempt]) + ",\"redacted\":" + hidden + "}");
      } catch (System.Net.WebException e) {
        var res = e.Response as System.Net.HttpWebResponse;
        status = res != null ? (int)res.StatusCode : 0;
        Log("cloud.fail " + (status == 0 ? "network" : status.ToString()));
        if (status == 429) lock (sync) pausedUntil = DateTime.UtcNow.AddMinutes(1);
        if (status == 0 || status == 401 || status == 403) break;   // the other model would fail the same way
      } catch { Log("cloud.fail error"); status = 502; }
    }
    }
    return AiResponse.Json(503, Err(503, FailCode(status)));
  }

  // ---------- Groq helps turn one spoken sentence into calendar fields ----------
  // Only the sentence itself is sent (never the existing calendar). Groq returns JSON that is validated here;
  // it cannot write anything: the page still proposes the change locally and the user must confirm it.
  static AiResponse CloudParse(Dictionary<string, object> body) {
    string key; bool on; lock (sync) on = Bool("cloudCalendar");
    if (!on || !CloudReady(out key)) { Log("parse.blocked"); return AiResponse.Json(403, Err(403, "cloud_disabled")); }
    string text = S(body, "text") ?? "";
    if (text.Length < 2 || text.Length > 200) return AiResponse.Json(400, Err(400, "bad_text"));
    if (!Allow("parse", 10, 300)) { Log("parse.local_limit"); return AiResponse.Json(429, Err(429, "rate_limited")); }   // counted apart from chat
    int hidden = 0;
    var now = DateTime.Now; string[] week = { "日", "一", "二", "三", "四", "五", "六" };
    var days = new StringBuilder();
    for (int i = -2; i <= 10; i++) { var d = now.Date.AddDays(i); days.Append(d.ToString("yyyy-MM-dd") + "（星期" + week[(int)d.DayOfWeek] + "）" + (i == 0 ? "＝今天" : i == 1 ? "＝明天" : i == 2 ? "＝後天" : i == 3 ? "＝大後天" : i == -1 ? "＝昨天" : i == -2 ? "＝前天" : "") + "；"); }
    string sys = "你是行事曆指令整理器，只輸出一個 JSON 物件，不要任何其他文字。把使用者的一句話整理成：" +
      "{\"intent\":\"add|delete|move|none\",\"items\":[{\"date\":\"YYYY-MM-DD\",\"time\":\"HH:MM 或空字串\",\"title\":\"簡潔的行程名稱\"}],\"to\":{\"date\":\"YYYY-MM-DD 或空字串\",\"time\":\"HH:MM 或空字串\"}}。" +
      "add＝登記新行程；delete＝取消既有行程；move＝把既有行程改到 to 的日期或時間；不是行程指令就回 none、items 空陣列。" +
      "一句話有好幾天或好幾件事就拆成多個 items（例如「星期一到星期四」「今天、明天、大後天」）。" +
      "title 用臺灣繁體中文、2 到 14 個字，去掉「幫我、要去、那邊、的工作、一下、約在」這類贅字；一定要保留「跟誰」（廠商、家人、主管…）和「做什麼」，地點只有在重要時才放，例如「縣政府查核」「台北開會」「回診」「與廠商談合約」「家人聚餐慶祝老婆生日」。" +
      "delete 或 move 沒說名稱時 title 留空字串。沒說時間就留空字串；只說早上、中午、下午、晚上時，分別用 09:00、12:00、14:00、19:00。" +
      "沒說哪一週的星期幾，取今天以後最近的那一天。日期對照：" + days;
    var messages = new List<object>();
    var m0 = new Dictionary<string, object>(); m0["role"] = "system"; m0["content"] = sys; messages.Add(m0);
    var m1 = new Dictionary<string, object>(); m1["role"] = "user"; m1["content"] = Redact(text, ref hidden); messages.Add(m1);
    var models = Models(key, AllowChat);
    if (models.Count == 0) return AiResponse.Json(503, Err(503, "model_unavailable"));
    int status = 0;
    for (int attempt = 0; attempt < models.Count && attempt < 2; attempt++) {
      var p = new Dictionary<string, object>();
      p["model"] = models[attempt]; p["messages"] = messages; p["temperature"] = 0; p["max_completion_tokens"] = 700;
      if (models[attempt].StartsWith("openai/", StringComparison.Ordinal)) p["reasoning_effort"] = "low";
      var fmt = new Dictionary<string, object>(); fmt["type"] = "json_object"; p["response_format"] = fmt;
      try {
        var req = GroqRequest(GroqUrl, key, 20000); req.ContentType = "application/json";
        var answer = json.Deserialize<Dictionary<string, object>>(Send(req, Encoding.UTF8.GetBytes(json.Serialize(p))));
        var choices = answer == null || !answer.ContainsKey("choices") ? null : answer["choices"] as System.Collections.IList;
        var first = choices == null || choices.Count == 0 ? null : choices[0] as Dictionary<string, object>;
        var msg = first == null || !first.ContainsKey("message") ? null : first["message"] as Dictionary<string, object>;
        string reply = msg == null ? null : S(msg, "content");
        var clean = CleanParse(reply);
        if (clean == null) { Log("parse.bad_reply"); status = 502; continue; }
        Log("parse.ok " + clean["intent"]);
        return AiResponse.Json(200, json.Serialize(clean));
      } catch (System.Net.WebException e) {
        var res = e.Response as System.Net.HttpWebResponse;
        status = res != null ? (int)res.StatusCode : 0;
        Log("parse.fail " + (status == 0 ? "network" : status.ToString()));
        if (status == 429) lock (sync) pausedUntil = DateTime.UtcNow.AddMinutes(1);
        if (status == 0 || status == 401 || status == 403) break;
      } catch { Log("parse.fail error"); status = 502; }
    }
    return AiResponse.Json(503, Err(503, FailCode(status)));
  }
  // 文件（開會通知單、行程表）裡要登記的行程：只回傳 items，由對話視窗做確認卡，使用者按確定才寫入
  static AiResponse CloudDoc(Dictionary<string, object> body) {
    string key; bool on; lock (sync) on = Bool("cloudCalendar");
    if (!on || !CloudReady(out key)) { Log("doc.blocked"); return AiResponse.Json(403, Err(403, "cloud_disabled")); }
    string text = S(body, "text") ?? "", ask = S(body, "ask") ?? "", name = S(body, "name") ?? "";
    if (text.Trim().Length < 4 || text.Length > 20000 || ask.Length > 300 || name.Length > 80) return AiResponse.Json(400, Err(400, "bad_text"));
    if (!Allow("parse", 10, 300)) { Log("doc.local_limit"); return AiResponse.Json(429, Err(429, "rate_limited")); }
    int hidden = 0;
    var now = DateTime.Now; string[] week = { "日", "一", "二", "三", "四", "五", "六" };
    string sys = "你是行程擷取器，只輸出一個 JSON 物件，不要任何其他文字。從使用者附上的文件找出「要登記到行事曆的行程」，輸出：" +
      "{\"intent\":\"add\",\"items\":[{\"date\":\"YYYY-MM-DD\",\"time\":\"HH:MM 或空字串\",\"title\":\"簡潔的行程名稱\"}]}；找不到就回 {\"intent\":\"none\",\"items\":[]}。" +
      "規則：民國年加 1911 換成西元（115年＝2026年）；沒寫年份的月日取今天以後最近的那一天；上午／下午換成 24 小時制；「10時至12時」只取開始時間；" +
      "連續幾天的活動每天一筆；發文日期、發文字號、截止日期、報名期限、出生日期等不是行程，不要列出。" +
      "title 用臺灣繁體中文、2 到 20 個字，用會議名稱或主旨（去掉「召開」「檢送」「開會通知」這類字），地點重要且字數夠時可放在括號裡。" +
      "使用者若指定只要某些行程（例如只要我們單位的、只要 12 月的），就只列那些。最多 31 筆。今天是 " + now.ToString("yyyy-MM-dd") + "（星期" + week[(int)now.DayOfWeek] + "）。";
    var messages = new List<object>();
    var m0 = new Dictionary<string, object>(); m0["role"] = "system"; m0["content"] = sys; messages.Add(m0);
    var m1 = new Dictionary<string, object>(); m1["role"] = "user";
    m1["content"] = "檔名：" + Redact(name, ref hidden) + "\n我的指示：" + Redact(ask.Length > 0 ? ask : "把裡面的行程登記到行事曆", ref hidden) + "\n---- 文件內容 ----\n" + Redact(text, ref hidden); messages.Add(m1);
    var models = Models(key, AllowChat);
    if (models.Count == 0) return AiResponse.Json(503, Err(503, "model_unavailable"));
    int status = 0;
    for (int attempt = 0; attempt < models.Count && attempt < 2; attempt++) {
      var p = new Dictionary<string, object>();
      p["model"] = models[attempt]; p["messages"] = messages; p["temperature"] = 0; p["max_completion_tokens"] = 2000;
      if (models[attempt].StartsWith("openai/", StringComparison.Ordinal)) p["reasoning_effort"] = "low";
      var fmt = new Dictionary<string, object>(); fmt["type"] = "json_object"; p["response_format"] = fmt;
      try {
        var req = GroqRequest(GroqUrl, key, 40000); req.ContentType = "application/json";
        var answer = json.Deserialize<Dictionary<string, object>>(Send(req, Encoding.UTF8.GetBytes(json.Serialize(p))));
        var choices = answer == null || !answer.ContainsKey("choices") ? null : answer["choices"] as System.Collections.IList;
        var first = choices == null || choices.Count == 0 ? null : choices[0] as Dictionary<string, object>;
        var msg = first == null || !first.ContainsKey("message") ? null : first["message"] as Dictionary<string, object>;
        var clean = CleanParse(msg == null ? null : S(msg, "content"));
        if (clean == null || ((string)clean["intent"] != "add" && (string)clean["intent"] != "none")) { Log("doc.bad_reply"); status = 502; continue; }
        Log("doc.ok " + ((ArrayList)clean["items"]).Count);
        return AiResponse.Json(200, json.Serialize(clean));
      } catch (System.Net.WebException e) {
        var res = e.Response as System.Net.HttpWebResponse;
        status = res != null ? (int)res.StatusCode : 0;
        Log("doc.fail " + (status == 0 ? "network" : status.ToString()));
        if (status == 429) lock (sync) pausedUntil = DateTime.UtcNow.AddMinutes(1);
        if (status == 0 || status == 401 || status == 403) break;
      } catch { Log("doc.fail error"); status = 502; }
    }
    return AiResponse.Json(503, Err(503, FailCode(status)));
  }
  // Groq's answer is untrusted: keep only well-formed fields
  static Dictionary<string, object> CleanParse(string reply) {
    if (string.IsNullOrWhiteSpace(reply)) return null;
    Dictionary<string, object> d;
    try { int a = reply.IndexOf('{'), b = reply.LastIndexOf('}'); if (a < 0 || b <= a) return null; d = json.Deserialize<Dictionary<string, object>>(reply.Substring(a, b - a + 1)); } catch { return null; }
    if (d == null) return null;
    string intent = S(d, "intent");
    if (Array.IndexOf(new[] { "add", "delete", "move", "none" }, intent) < 0) return null;
    var outD = new Dictionary<string, object>(); outD["intent"] = intent;
    var items = new ArrayList(); object raw;
    if (d.TryGetValue("items", out raw) && raw is ArrayList) foreach (var o in (ArrayList)raw) {
      var it = o as Dictionary<string, object>; if (it == null || items.Count >= 31) continue;
      string date = S(it, "date"), time = S(it, "time") ?? "", title = (S(it, "title") ?? "").Trim();
      if (!ValidDate(date)) continue;
      if (time != "" && !Regex.IsMatch(time, "^([01]\\d|2[0-3]):[0-5]\\d$")) time = "";
      if (title.Length > 40 || Regex.IsMatch(title, "[\\u0000-\\u001f\\u007f<>]")) continue;
      var c = new Dictionary<string, object>(); c["date"] = date; c["time"] = time; c["title"] = title; items.Add(c);
    }
    outD["items"] = items;
    var to = new Dictionary<string, object>(); to["date"] = ""; to["time"] = "";
    if (d.TryGetValue("to", out raw) && raw is Dictionary<string, object>) {
      var t = (Dictionary<string, object>)raw; string td = S(t, "date"), tt = S(t, "time") ?? "";
      if (ValidDate(td)) to["date"] = td;
      if (Regex.IsMatch(tt, "^([01]\\d|2[0-3]):[0-5]\\d$")) to["time"] = tt;
    }
    outD["to"] = to;
    return outD;
  }

  // Speech-to-text: the recording is held in memory only, sent to Groq, and never written to disk or logged.
  static AiResponse Transcribe(Dictionary<string, object> body) {
    string key;
    bool allowed; lock (sync) allowed = Bool("cloudStt");
    if (!allowed || !CloudReady(out key)) { Log("stt.blocked"); return AiResponse.Json(403, Err(403, "cloud_disabled")); }
    byte[] wav;
    try { wav = Convert.FromBase64String(S(body, "audio") ?? ""); } catch { return AiResponse.Json(400, Err(400, "bad_audio")); }
    if (wav.Length < 3244 || wav.Length > 1000000 || Encoding.ASCII.GetString(wav, 0, 4) != "RIFF" || Encoding.ASCII.GetString(wav, 8, 4) != "WAVE")
      return AiResponse.Json(400, Err(400, "bad_audio"));
    string boundary = "----planet" + NewToken().Substring(0, 24);
    var buffer = new MemoryStream();
    Action<string> add = s => { var b = Encoding.UTF8.GetBytes(s); buffer.Write(b, 0, b.Length); };
    Action<string, string> field = (name, value) => add("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n" + value + "\r\n");
    if (!Allow("stt", 10, 200)) { Log("stt.local_limit"); return AiResponse.Json(429, Err(429, "rate_limited")); }
    var sttModels = Models(key, AllowStt);
    if (sttModels.Count == 0) { Log("stt.no_model"); return AiResponse.Json(503, Err(503, "model_unavailable")); }
    field("model", sttModels[0]); field("language", "zh"); field("temperature", "0"); field("response_format", "verbose_json");
    // a style hint only: Taiwanese Traditional Chinese and common command words; no calendar content
    field("prompt", "以下是臺灣繁體中文的日常對話。小公主，幫我新增行程，把會議改到下週三下午三點，取消聚餐，今天天氣如何？");
    add("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n");
    buffer.Write(wav, 0, wav.Length);
    add("\r\n--" + boundary + "--\r\n");
    try {
      var req = GroqRequest("https://api.groq.com/openai/v1/audio/transcriptions", key, 30000);
      req.ContentType = "multipart/form-data; boundary=" + boundary;
      var big = new JavaScriptSerializer(); big.MaxJsonLength = 4 * 1024 * 1024;
      var answer = big.Deserialize<Dictionary<string, object>>(Send(req, buffer.ToArray()));
      var text = new StringBuilder(); object segs;
      if (answer != null && answer.TryGetValue("segments", out segs) && segs is ArrayList) {
        foreach (var item in (ArrayList)segs) {
          var d = item as Dictionary<string, object>; if (d == null) continue;
          // Whisper invents sentences on silence: drop segments it marks as probably not speech
          object ns, lp;
          if (d.TryGetValue("no_speech_prob", out ns) && d.TryGetValue("avg_logprob", out lp) && Convert.ToDouble(ns) > 0.6 && Convert.ToDouble(lp) < -0.8) continue;
          text.Append(S(d, "text") ?? "");
        }
      } else if (answer != null) text.Append(S(answer, "text") ?? "");
      string result = text.ToString().Trim(); if (result.Length > 300) result = result.Substring(0, 300);
      Log("stt.ok");
      return AiResponse.Json(200, "{\"text\":" + json.Serialize(result) + "}");
    } catch (System.Net.WebException e) {
      var res = e.Response as System.Net.HttpWebResponse; int status = res != null ? (int)res.StatusCode : 0;
      Log("stt.fail " + (status == 0 ? "network" : status.ToString()));
      if (status == 429) lock (sync) pausedUntil = DateTime.UtcNow.AddMinutes(1);
      return AiResponse.Json(503, Err(503, FailCode(status)));
    } catch { Log("stt.fail error"); return AiResponse.Json(503, Err(503, "gateway_error")); }
  }
}

// Global hotkey (default Ctrl+Alt+P) on its own thread with a message queue.
public static class Hotkey {
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr h, uint min, uint max, uint remove);
  public static volatile string Desired = "Ctrl+Alt+P";
  public static volatile bool Active;
  static string current;
  public static bool Valid(string s) { uint m, k; return Parse(s, out m, out k); }
  static bool Parse(string s, out uint mods, out uint vk) {
    mods = 0; vk = 0;
    if (string.IsNullOrEmpty(s) || s.Length > 40) return false;
    foreach (var raw in s.Split('+')) {
      string p = raw.Trim().ToUpperInvariant();
      if (p == "CTRL" || p == "CONTROL") mods |= 2; else if (p == "ALT") mods |= 1; else if (p == "SHIFT") mods |= 4; else if (p == "WIN") mods |= 8;
      else if (p.Length == 1 && (char.IsLetterOrDigit(p[0]))) vk = p[0];
      else if (Regex.IsMatch(p, "^F([1-9]|1[0-2])$")) vk = (uint)(0x6F + int.Parse(p.Substring(1)));
      else return false;
    }
    return vk != 0 && (mods & 3) != 0;     // must include Ctrl or Alt
  }
  public static void Start() { var t = new System.Threading.Thread(Loop); t.IsBackground = true; t.Start(); }
  static void Loop() {
    while (true) {
      string want = Desired;
      if (want != current) {
        if (current != null) UnregisterHotKey(IntPtr.Zero, 1);
        uint m, k; Active = Parse(want, out m, out k) && RegisterHotKey(IntPtr.Zero, 1, m | 0x4000, k);
        current = want;
        PlanetAi.Log(Active ? "hotkey.registered" : "hotkey.unavailable");
      }
      MSG msg;
      while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) if (msg.message == 0x0312) PlanetAi.RequestChat();
      System.Threading.Thread.Sleep(50);
    }
  }
}
