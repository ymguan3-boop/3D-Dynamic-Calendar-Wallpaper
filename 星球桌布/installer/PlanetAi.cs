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
    try { PlanetMemory.Init(dir); } catch { Log("memory.init_error"); }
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
      (path == "/index.html" || path == "/control.html" || path == "/princess-chat.html");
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
      ext == ".gz" || ext == ".tgz" ? "application/gzip" : ext == ".json" ? "application/json; charset=utf-8" : null;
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
    Default("greetCooldown", 15); Default("greetPerHour", 2); Default("cloudConsent", false); Default("voice", ""); Default("cloudStt", false); Default("city", ""); Default("memEnabled", true); Default("memAuto", false); Default("quietHours", true); Default("persona", "lively"); Default("callMe", "");
    if (!settings.ContainsKey("install")) settings["install"] = NewToken().Substring(0, 24);
    EnforcePolicy(); SaveSettings();
    Hotkey.Desired = Str("hotkey");
  }
  static void Default(string k, object v) { if (!settings.ContainsKey(k)) settings[k] = v; }
  static string Str(string k) { object v; return settings.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }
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
  public static void RequestChat() { lock (sync) lastChatRequest = DateTime.UtcNow; System.Threading.Interlocked.Exchange(ref voiceRequested, 1); System.Threading.Interlocked.Exchange(ref chatRequested, 1); }

  // ---------- calendar proposals ----------
  sealed class Proposal { public string RequestId, Op, EventJson, Id; public int Rev; public DateTime Expires; }
  static readonly Dictionary<string, Proposal> proposals = new Dictionary<string, Proposal>();
  static readonly Dictionary<string, DateTime> committed = new Dictionary<string, DateTime>();
  static readonly string[] Emotions = { "idle", "blink", "happy", "talk", "shy", "star", "sad", "wow" };
  static readonly string[] PostRoutes = { "/ai/calendar/propose", "/ai/calendar/commit", "/ai/speech", "/ai/open-chat", "/ai/groq-key", "/ai/voice", "/ai/mode", "/ai/settings", "/ai/log/clear", "/ai/cloud", "/ai/transcribe",
    "/ai/memory/list", "/ai/memory/add", "/ai/memory/update", "/ai/memory/delete", "/ai/memory/recall", "/ai/memory/compact", "/ai/memory/export", "/ai/memory/touch", "/ai/host/stop", "/ai/host/uninstall" };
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
    if (op != "add" && op != "update" && op != "delete") return AiResponse.Json(400, Err(400, "bad_op"));
    object evo; if (!req.TryGetValue("event", out evo) || !(evo is Dictionary<string, object>)) return AiResponse.Json(400, Err(400, "bad_event"));
    var ev = (Dictionary<string, object>)evo;
    int rev; var cal = Calendar(out rev);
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
      string title = (S(ev, "title") ?? "").Trim(), date = S(ev, "date"), time = S(ev, "time") ?? "", color = S(ev, "color");
      if (title.Length < 1 || title.Length > 40 || Regex.IsMatch(title, "[\\u0000-\\u001f\\u007f<>]")) return AiResponse.Json(400, Err(400, "bad_title"));
      if (!ValidDate(date)) return AiResponse.Json(400, Err(400, "bad_date"));
      if (time != "" && !Regex.IsMatch(time, "^([01]\\d|2[0-3]):[0-5]\\d$")) return AiResponse.Json(400, Err(400, "bad_time"));
      if (color == null || !Regex.IsMatch(color, "^#[0-9A-Fa-f]{6}$")) color = existing != null && S(existing, "color") != null ? S(existing, "color") : "#a8432f";
      clean["id"] = op == "add" ? "ai" + DateTime.UtcNow.Ticks.ToString("x") + NewToken().Substring(0, 4) : id;
      clean["date"] = date; clean["time"] = time; clean["title"] = title; clean["color"] = color;
    }
    var p = new Proposal { RequestId = requestId, Op = op, EventJson = json.Serialize(clean), Id = (string)clean["id"], Rev = rev, Expires = DateTime.UtcNow.AddMinutes(2) };
    string token = NewToken();
    lock (sync) {
      var stale = new List<string>(); foreach (var kv in proposals) if (kv.Value.Expires < DateTime.UtcNow) stale.Add(kv.Key);
      foreach (var k in stale) proposals.Remove(k);
      if (proposals.Count >= 32) return AiResponse.Json(429, Err(429, "too_many_pending"));
      proposals[token] = p;
    }
    Log("calendar.propose " + op);
    return AiResponse.Json(200, "{\"confirmToken\":\"" + token + "\",\"expiresIn\":120,\"rev\":" + rev + ",\"event\":" + p.EventJson + "}");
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
    string command = p.Op == "add" ? "{\"a\":\"cal-add\",\"v\":" + p.EventJson + ",\"rev\":" + p.Rev + ",\"ai\":true}"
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
      lock (sync) return AiResponse.Json(200, "{\"onPhone\":" + (((DateTime.UtcNow - lastChatPoll).TotalSeconds < 4 || (DateTime.UtcNow - lastChatRequest).TotalSeconds < 5) ? "true" : "false") + ",\"speech\":" + speech + ",\"subtitles\":" + (Bool("subtitles") ? "true" : "false") + ",\"maskTitles\":" + (Bool("maskTitles") ? "true" : "false") + "}");
    }
    var body = Parse(readBody(path == "/ai/transcribe" ? 1500000 : 16384));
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
      lock (sync) {
        string hk = S(body, "hotkey");
        if (hk != null) { if (!Hotkey.Valid(hk)) return AiResponse.Json(400, Err(400, "bad_hotkey")); settings["hotkey"] = hk; Hotkey.Desired = hk; }
        foreach (var k in new[] { "subtitles", "maskTitles", "memEnabled", "memAuto", "quietHours" }) { object v; if (body.TryGetValue(k, out v) && v is bool) settings[k] = v; }
        object stt; if (body.TryGetValue("cloudStt", out stt) && stt is bool) {
          // sending recordings to the cloud needs its own explicit consent
          object agree; if ((bool)stt && !(body.TryGetValue("consent", out agree) && agree is bool && (bool)agree)) return AiResponse.Json(400, Err(400, "consent_required"));
          if ((bool)stt && (LockOfficial || !AllowCloud)) return AiResponse.Json(403, Err(403, "locked_by_policy"));
          settings["cloudStt"] = stt;
        }
        string persona = S(body, "persona"); if (persona != null && Array.IndexOf(new[] { "lively", "gentle", "shy", "smart" }, persona) >= 0) settings["persona"] = persona;
        string callMe = S(body, "callMe"); if (callMe != null) { callMe = callMe.Trim(); if (callMe.Length > 10 || Regex.IsMatch(callMe, "[^\\p{L}\\p{N} ]")) return AiResponse.Json(400, Err(400, "bad_name")); settings["callMe"] = callMe; }
        string city = S(body, "city"); if (city != null) { city = city.Trim(); if (city.Length > 20 || Regex.IsMatch(city, "[^\\p{L}\\p{N} ]")) return AiResponse.Json(400, Err(400, "bad_city")); settings["city"] = city; }
        foreach (var k in new[] { "greetCooldown", "greetPerHour" }) { object v; if (body.TryGetValue(k, out v) && v is int && (int)v >= (k == "greetCooldown" ? 15 : 0) && (int)v <= (k == "greetCooldown" ? 240 : 2)) settings[k] = v; }
        string voice = S(body, "voice"); if (voice != null && voice.Length <= 120 && !Regex.IsMatch(voice, "[\\u0000-\\u001f<>]")) settings["voice"] = voice;
        SaveSettings();
        return AiResponse.Json(200, "{\"ok\":true,\"settings\":" + json.Serialize(PublicSettings()) + "}");
      }
    }
    if (path == "/ai/log/clear") { ClearLogs(wallpaperLog); return AiResponse.Json(200, "{\"ok\":true}"); }
    if (path.StartsWith("/ai/memory/", StringComparison.Ordinal)) {
      try { return MemoryRoute(path, body); }
      catch (IOException) { return AiResponse.Json(503, Err(503, "write_failed")); }   // last valid file kept
      catch (UnauthorizedAccessException) { return AiResponse.Json(503, Err(503, "write_failed")); }
    }
    if (path == "/ai/cloud") return Cloud(body);
    if (path == "/ai/transcribe") return Transcribe(body);
    return AiResponse.Json(404, Err(404, "not_found"));
  }
  static Dictionary<string, object> PublicSettings() {
    var d = new Dictionary<string, object>();
    foreach (var k in new[] { "mode", "hotkey", "subtitles", "maskTitles", "greetCooldown", "greetPerHour", "voice", "cloudStt", "city", "memEnabled", "memAuto", "quietHours", "persona", "callMe" }) { object v; if (settings.TryGetValue(k, out v)) d[k] = v; }
    return d;
  }

  // ---------- private memory routes (local only; never sent to Groq) ----------
  static AiResponse MemoryRoute(string path, Dictionary<string, object> body) {
    bool enabled; lock (sync) enabled = Bool("memEnabled");
    var r = new Dictionary<string, object>();
    if (path == "/ai/memory/touch") return AiResponse.Json(200, json.Serialize(PlanetMemory.Touch()));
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

  // ---------- Groq (optional personal mode): chat with built-in web search, and speech-to-text ----------
  // Only used when: personal mode chosen with consent, policy allows cloud, and the user saved their own key.
  // Chat sends the current question plus the recent *chat* turns the page keeps (never calendar data).
  // Approved models (MODEL-ALLOWLIST.json). Groq's live model list is intersected with these; nothing else is ever called.
  static readonly string[] AllowChat = { "openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b" };
  static readonly string[] AllowSearch = { "openai/gpt-oss-120b", "openai/gpt-oss-20b" };          // browser_search capable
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

  static string SystemPrompt(bool search) {
    var now = DateTime.Now;
    string[] week = { "日", "一", "二", "三", "四", "五", "六" };
    string city, persona, callMe; lock (sync) { city = Str("city"); persona = Str("persona"); callMe = Str("callMe"); }
    string trait = persona == "shy" ? "個性害羞、說話輕聲細語，偶爾會不好意思" : persona == "smart" ? "個性知性、喜歡分享小知識，說明清楚又有條理" :
                   persona == "gentle" ? "個性溫柔體貼、很會關心人" : "個性活潑開朗、好奇心很強，說話充滿元氣";
    return "你是住在小星球上的小公主（成年的虛構角色），" + trait + "，正在用語音和使用者聊天，像好朋友一樣自然地回應、會接話也會反問。" +
      (callMe.Length > 0 ? "稱呼使用者為「" + callMe + "」。" : "") +
      "一律使用臺灣人日常說話的繁體中文和臺灣用語，語氣親切自然，可以偶爾加「喔、耶、唷、啦」，不要用中國大陸用語。" +
      "回答會直接唸出來：不要用 Markdown、條列符號、表情符號、網址或引用標記，盡量不要夾雜英文。" +
      "一般聊天回答一到三句；問天氣或新聞時最多六句，新聞挑最重要的三則各用一句話說。" +
      "現在時間是 " + now.ToString("yyyy年M月d日") + "（星期" + week[(int)now.DayOfWeek] + "）" + now.ToString("HH:mm") + "（使用者電腦時間）。" +
      (city.Length > 0 ? "使用者所在地是「" + city + "」，問天氣沒有指定地點時就用這裡。" : "還不知道使用者在哪裡，問天氣沒有指定地點時，先問是哪個縣市。") +
      (search ? "請用網路搜尋取得最新資料再回答，天氣要說明是哪一天、哪個地點；搜尋不到或不確定就直接說查不到，絕對不要編造。" :
                "你這次不能上網；需要即時資料時請說要查一下才知道，不要編造。") +
      "你看不到也不能修改使用者的行事曆或電腦；被問到行程時，請他說「明天有什麼行程」之類的話。";
  }

  static List<object> History(Dictionary<string, object> body) {
    var list = new List<object>(); object raw;
    if (!body.TryGetValue("history", out raw) || !(raw is ArrayList)) return list;
    foreach (var item in (ArrayList)raw) {
      var d = item as Dictionary<string, object>; string role = S(d, "role"), content = S(d, "content");
      if ((role != "user" && role != "assistant") || string.IsNullOrEmpty(content)) continue;
      if (content.Length > 600) content = content.Substring(0, 600);
      var m = new Dictionary<string, object>(); m["role"] = role; m["content"] = content; list.Add(m);
    }
    if (list.Count > 8) list.RemoveRange(0, list.Count - 8);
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
    if (text.Length < 1 || text.Length > 500) return AiResponse.Json(400, Err(400, "bad_text"));
    object sv; bool search = body.TryGetValue("search", out sv) && sv is bool && (bool)sv;
    if (!Allow("chat", 10, 300)) { Log("cloud.local_limit"); return AiResponse.Json(429, Err(429, "rate_limited")); }

    int hidden = 0;
    var messages = new List<object>();
    var sys = new Dictionary<string, object>(); sys["role"] = "system"; sys["content"] = SystemPrompt(search); messages.Add(sys);
    foreach (Dictionary<string, object> h in History(body)) { h["content"] = Redact((string)h["content"], ref hidden); messages.Add(h); }
    var user = new Dictionary<string, object>(); user["role"] = "user"; user["content"] = Redact(text, ref hidden); messages.Add(user);
    if (hidden > 0) Log("cloud.redacted " + hidden);

    int status = 0;
    // pass 0: as requested; pass 1: when web search failed, ask once more without search instead of giving up
    for (int pass = 0; pass < 2; pass++) {
    if (pass == 1) {
      if (!search || status == 0 || status == 401 || status == 403 || status == 429) break;
      search = false; ((Dictionary<string, object>)messages[0])["content"] = SystemPrompt(false); Log("cloud.search_retry_without_search");
    }
    var models = Models(key, search ? AllowSearch : AllowChat);
    if (models.Count == 0) { Log("cloud.no_model"); return AiResponse.Json(503, Err(503, "model_unavailable")); }
    for (int attempt = 0; attempt < models.Count && attempt < 2; attempt++) {
      var p = new Dictionary<string, object>();
      p["model"] = models[attempt]; p["messages"] = messages; if (models[attempt].StartsWith("openai/", StringComparison.Ordinal)) p["reasoning_effort"] = "low";
      p["max_completion_tokens"] = search ? 2048 : 900;
      if (search) { var tool = new Dictionary<string, object>(); tool["type"] = "browser_search"; p["tools"] = new object[] { tool }; p["tool_choice"] = "required"; }
      try {
        var req = GroqRequest(GroqUrl, key, search ? 60000 : 20000); req.ContentType = "application/json";
        var big = new JavaScriptSerializer(); big.MaxJsonLength = 16 * 1024 * 1024;   // search results can be long
        var answer = big.Deserialize<Dictionary<string, object>>(Send(req, Encoding.UTF8.GetBytes(json.Serialize(p))));
        var choices = answer == null || !answer.ContainsKey("choices") ? null : answer["choices"] as System.Collections.IList;
        var first = choices == null || choices.Count == 0 ? null : choices[0] as Dictionary<string, object>;
        var msg = first == null || !first.ContainsKey("message") ? null : first["message"] as Dictionary<string, object>;
        string reply = msg == null ? null : S(msg, "content");
        if (string.IsNullOrWhiteSpace(reply)) { Log("cloud.bad_reply"); status = 502; continue; }
        if (reply.Length > 1500) reply = reply.Substring(0, 1500);
        Log("cloud.ok" + (search ? " search" : "") + (attempt > 0 ? " fallback" : ""));
        return AiResponse.Json(200, "{\"reply\":" + json.Serialize(reply) + ",\"searched\":" + (search ? "true" : "false") + ",\"model\":" + json.Serialize(models[attempt]) + ",\"redacted\":" + hidden + "}");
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
