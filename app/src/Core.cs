// Grey Signal PC companion: shares this PC's specs and live stats with the Ubuntu VPS.
// Built with the C# compiler that ships with Windows (C# 5), so no extra tools are needed. See pc-app\build.cmd.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("Grey Signal")]
[assembly: AssemblyProduct("Grey Signal")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace GreySignal
{
    class Config
    {
        public string Server = "";
        public string Token = "";
        public string LhmUrl = "http://127.0.0.1:8085/data.json";
        public bool AutoStart = true;

        public static readonly string Dir = Environment.GetEnvironmentVariable("GS_RIG_DIR") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "GreySignal");
        public static readonly string FilePath = Path.Combine(Dir, "rig-config.json");
        public static readonly string DataDir = Path.Combine(Dir, "data");
        public static readonly string LogFile = Path.Combine(Dir, "agent.log");
        public bool Ready { get { return Server.Length > 0 && Token.Length > 0; } }

        static string Str(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToString(v).Trim() : ""; }

        public static Config Load()
        {
            var c = new Config();
            bool migratedFromWindowsHosting = false;
            try
            {
                if (File.Exists(FilePath))
                {
                    var d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(FilePath));
                    c.Server = Str(d, "server").TrimEnd('/'); c.Token = Str(d, "token");
                    string lhm = Str(d, "lhmUrl"); if (lhm.Length > 0) c.LhmUrl = lhm;
                    // This Windows app no longer hosts the website. Forget legacy local-only tokens instead of
                    // accidentally trying to publish them to localhost.
                    string oldMode = Str(d, "mode");
                    if (oldMode != "vps") { c.Server = ""; c.Token = ""; migratedFromWindowsHosting = true; }
                    if (Str(d, "autoStart") == "False") c.AutoStart = false;
                }
            }
            catch { }
            if (migratedFromWindowsHosting) c.Save();
            return c;
        }

        public void Save()
        {
            Directory.CreateDirectory(Dir);
            var d = new Dictionary<string, object>();
            d["server"] = Server; d["token"] = Token; d["mode"] = "vps"; d["autoStart"] = AutoStart;
            if (LhmUrl != "http://127.0.0.1:8085/data.json") d["lhmUrl"] = LhmUrl;
            File.WriteAllText(FilePath, new JavaScriptSerializer().Serialize(d), new UTF8Encoding(false));
        }

        // GSP1 keys contain the VPS HTTPS address and a short-lived, single-use pairing secret.
        public static bool TryParsePairingCode(string code, out string server, out string key)
        {
            server = ""; key = "";
            try
            {
                code = Regex.Replace(code ?? "", @"\s+", "");
                if (!code.StartsWith("GSP1.", StringComparison.Ordinal)) return false;
                string b = code.Substring(5).Replace('-', '+').Replace('_', '/');
                while (b.Length % 4 != 0) b += "=";
                var d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(Convert.FromBase64String(b)));
                server = Str(d, "u").TrimEnd('/');
                key = Str(d, "k");
                var u = new Uri(server);
                return u.Scheme == Uri.UriSchemeHttps && key.Length >= 32;
            }
            catch { return false; }
        }
    }

    static class Log
    {
        static readonly object Gate = new object();
        public static void Write(string m)
        {
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Config.Dir);
                    var fi = new FileInfo(Config.LogFile);
                    if (fi.Exists && fi.Length > 200 * 1024) File.WriteAllLines(Config.LogFile, File.ReadAllLines(Config.LogFile).Skip(1000).ToArray());
                    File.AppendAllText(Config.LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + m + Environment.NewLine);
                }
            }
            catch { }
        }
    }

    class SiteResult { public int Code; public bool Ok; public bool Mitigated; public string Body = ""; public string Error = ""; }

    class Site
    {
        readonly Config cfg;
        readonly HttpClient http;

        public Site(Config c)
        {
            cfg = c;
            System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.Tls12;
            http = new HttpClient();
            http.Timeout = TimeSpan.FromSeconds(8);
            http.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "GreySignalPC/1.0 (+PC companion)");
        }

        public SiteResult Call(string path, string json)
        {
            var r = new SiteResult();
            try
            {
                var req = new HttpRequestMessage(json == null ? HttpMethod.Get : HttpMethod.Post, cfg.Server + path);
                if (cfg.Token.Length > 0) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + cfg.Token);
                if (json != null) req.Content = new StringContent(json, Encoding.UTF8, "application/json");
                using (var resp = http.SendAsync(req).Result)
                {
                    r.Code = (int)resp.StatusCode; r.Ok = resp.IsSuccessStatusCode; r.Mitigated = resp.Headers.Contains("cf-mitigated");
                    string b = resp.Content.ReadAsStringAsync().Result ?? "";
                    r.Body = b.Length > 400 ? b.Substring(0, 400) : b;
                }
            }
            catch (Exception ex)
            {
                while (ex.InnerException != null) ex = ex.InnerException; // the deepest message is the useful one
                r.Error = ex.Message;
            }
            return r;
        }

        // Plain-English explanation of what to fix.
        public string Diagnose(SiteResult r)
        {
            string s = cfg.Server;
            if (r.Error.Length > 0)
            {
                string e = r.Error;
                if (Regex.IsMatch(e, "name|resolve|host", RegexOptions.IgnoreCase)) return "Can't find " + s + ". Check the VPS address and that its hostname resolves to the VPS.";
                if (Regex.IsMatch(e, "SSL|TLS|certificate|secure channel|trust", RegexOptions.IgnoreCase)) return "Secure connection to " + s + " failed. Check that the VPS hostname has a valid HTTPS certificate.";
                if (Regex.IsMatch(e, "timed out|timeout|canceled|cancelled", RegexOptions.IgnoreCase)) return "Timed out reaching " + s + ". The site may be down or slow.";
                if (Regex.IsMatch(e, "connect|refused|actively", RegexOptions.IgnoreCase)) return "Can't connect to " + s + ". Is the site online, and is the address right?";
                return "Could not connect: " + e;
            }
            switch (r.Code)
            {
                case 200: return "Connected.";
                case 401: return "The site rejected the key. Create a fresh pairing key in Admin > Settings.";
                case 429: return "Too many attempts from this PC. Wait a few minutes.";
                case 403:
                    if (r.Mitigated || Regex.IsMatch(r.Body, "challenge|Just a moment|Attention Required", RegexOptions.IgnoreCase))
                        return "The VPS security layer blocked this request. Check the VPS firewall or proxy rules.";
                    return "The VPS refused the request (403). Check the VPS firewall, proxy and pairing status.";
                case 404: return "The site doesn't know /api/rig. Is it updated and running at " + s + "?";
                case 502: return "The site is up but the app behind it is not responding (502).";
                case 503: return "The site is temporarily unavailable (503).";
                case 521: case 522: case 523: case 524: case 525: case 526: return "The public proxy could not reach the VPS (HTTP " + r.Code + "). Check VPS health, DNS, firewall and HTTPS.";
                default: return "Unexpected response from the site (HTTP " + r.Code + ").";
            }
        }
    }

    static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct MEMORYSTATUSEX
        {
            public uint dwLength, dwMemoryLoad;
            public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
        }
        [DllImport("kernel32.dll")] public static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX m);
        [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr h);
        public static MEMORYSTATUSEX Memory()
        {
            var m = new MEMORYSTATUSEX(); m.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX)); GlobalMemoryStatusEx(ref m); return m;
        }
    }

    // Live numbers: CPU, memory, disk, network, NVIDIA GPU, and optional LibreHardwareMonitor sensors.
    class Sampler
    {
        readonly string lhmUrl;
        readonly string smi;
        PerformanceCounter cpu, disk;
        readonly List<PerformanceCounter[]> net = new List<PerformanceCounter[]>();
        DateTime netRefresh = DateTime.MinValue;
        readonly HttpClient lhm = new HttpClient();

        public Sampler(string lhmUrl)
        {
            this.lhmUrl = lhmUrl;
            lhm.Timeout = TimeSpan.FromMilliseconds(800);
            smi = FindSmi();
            try { cpu = new PerformanceCounter("Processor", "% Processor Time", "_Total"); cpu.NextValue(); } catch { }
            try { disk = new PerformanceCounter("PhysicalDisk", "% Disk Time", "_Total"); disk.NextValue(); } catch { }
        }

        public static string FindSmi()
        {
            string[] candidates = {
                Path.Combine(Environment.SystemDirectory, "nvidia-smi.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"NVIDIA Corporation\NVSMI\nvidia-smi.exe") };
            foreach (var c in candidates) if (File.Exists(c)) return c;
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try { if (dir.Length > 0 && File.Exists(Path.Combine(dir, "nvidia-smi.exe"))) return Path.Combine(dir, "nvidia-smi.exe"); } catch { }
            }
            return null;
        }

        public static string Run(string exe, string args, int timeoutMs)
        {
            try
            {
                var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
                using (var p = Process.Start(psi))
                {
                    string o = p.StandardOutput.ReadToEnd();
                    if (!p.WaitForExit(timeoutMs)) { try { p.Kill(); } catch { } return ""; }
                    return o;
                }
            }
            catch { return ""; }
        }

        public static double? Num(string x)
        {
            double d;
            return double.TryParse((x ?? "").Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out d) ? (double?)d : null;
        }

        void RefreshNet()
        {
            net.Clear();
            try
            {
                var cat = new PerformanceCounterCategory("Network Interface");
                foreach (string n in cat.GetInstanceNames())
                {
                    if (Regex.IsMatch(n, "Loopback|isatap|Teredo|Pseudo|Virtual|vEthernet|VPN|Bluetooth", RegexOptions.IgnoreCase)) continue;
                    var rx = new PerformanceCounter("Network Interface", "Bytes Received/sec", n);
                    var tx = new PerformanceCounter("Network Interface", "Bytes Sent/sec", n);
                    rx.NextValue(); tx.NextValue();
                    net.Add(new[] { rx, tx });
                }
            }
            catch { }
            netRefresh = DateTime.UtcNow;
        }

        public Dictionary<string, object> Sample()
        {
            var s = new Dictionary<string, object>();
            try { if (cpu != null) s["cpuLoad"] = Math.Round(cpu.NextValue(), 1); } catch { }
            try { if (disk != null) s["diskPct"] = Math.Min(100.0, Math.Round(disk.NextValue(), 1)); } catch { }
            var m = Native.Memory();
            if (m.ullTotalPhys > 0)
            {
                s["ramPct"] = Math.Round(100.0 * (m.ullTotalPhys - m.ullAvailPhys) / m.ullTotalPhys, 1);
                s["ramUsedGb"] = Math.Round((m.ullTotalPhys - m.ullAvailPhys) / 1073741824.0, 1);
            }
            if (smi != null)
            {
                string line = (Run(smi, "--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,clocks.gr,power.draw,fan.speed --format=csv,noheader,nounits", 3000) ?? "")
                    .Split('\n').FirstOrDefault() ?? "";
                var f = Regex.Split(line.Trim(), @",\s*");
                if (f.Length >= 7)
                {
                    string[] keys = { "gpuLoad", "gpuTemp", "gpuVramUsedMb", "gpuVramMb", "gpuClock", "gpuPower", "gpuFan" };
                    for (int i = 0; i < 7; i++) { var v = Num(f[i]); if (v.HasValue) s[keys[i]] = v.Value; }
                }
            }
            if ((DateTime.UtcNow - netRefresh).TotalSeconds > 60) RefreshNet();
            if (net.Count > 0)
            {
                double rx = 0, tx = 0;
                try { foreach (var p in net) { rx += p[0].NextValue(); tx += p[1].NextValue(); } s["netDown"] = Math.Round(rx * 8 / 1e6, 2); s["netUp"] = Math.Round(tx * 8 / 1e6, 2); }
                catch { netRefresh = DateTime.MinValue; }
            }
            foreach (var kv in Lhm()) s[kv.Key] = kv.Value;
            return s;
        }

        // optional: LibreHardwareMonitor's remote web server (Options > Remote Web Server) adds CPU temperature, clock and power
        Dictionary<string, object> Lhm()
        {
            var o = new Dictionary<string, object>();
            try
            {
                var root = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 200 }.DeserializeObject(lhm.GetStringAsync(lhmUrl).Result);
                var leaves = new List<KeyValuePair<string, string[]>>();
                Walk(root, "", leaves);
                Func<string, double?> num = v => { var mm = Regex.Match(v ?? "", @"-?\d+[\.,]?\d*"); return mm.Success ? Num(mm.Value.Replace(',', '.')) : null; };
                var cpuLeaf = leaves.FirstOrDefault(l => Regex.IsMatch(l.Key, "(Intel|AMD|Core|Ryzen).*/Temperatures/"));
                if (cpuLeaf.Key != null)
                {
                    string basePath = Regex.Replace(cpuLeaf.Key, "/Temperatures/.*", "");
                    var temps = leaves.Where(l => l.Key.StartsWith(basePath + "/Temperatures/")).ToList();
                    var pkg = temps.FirstOrDefault(l => Regex.IsMatch(l.Value[0], "Package|Tctl|Average"));
                    if (pkg.Key == null && temps.Count > 0) pkg = temps[0];
                    if (pkg.Key != null) { var t = num(pkg.Value[1]); if (t.HasValue) o["cpuTemp"] = t.Value; }
                    var pw = leaves.FirstOrDefault(l => l.Key.StartsWith(basePath + "/Powers/") && l.Value[0].Contains("Package"));
                    if (pw.Key != null) { var p = num(pw.Value[1]); if (p.HasValue) o["cpuPower"] = p.Value; }
                    var clocks = leaves.Where(l => l.Key.StartsWith(basePath + "/Clocks/") && l.Value[0].Contains("Core #")).Select(l => num(l.Value[1])).Where(v => v.HasValue).Select(v => v.Value).ToList();
                    if (clocks.Count > 0) o["cpuClock"] = Math.Round(clocks.Average());
                }
            }
            catch { }
            return o;
        }

        static void Walk(object node, string path, List<KeyValuePair<string, string[]>> leaves)
        {
            var d = node as Dictionary<string, object>;
            if (d == null) return;
            object t; string text = d.TryGetValue("Text", out t) ? Convert.ToString(t) : "";
            string p = path + "/" + text;
            object ch; var kids = d.TryGetValue("Children", out ch) ? ch as System.Collections.ArrayList : null;
            if (kids != null && kids.Count > 0) { foreach (var c in kids) Walk(c, p, leaves); return; }
            object v;
            if (d.TryGetValue("Value", out v) && v != null && Convert.ToString(v).Length > 0) leaves.Add(new KeyValuePair<string, string[]>(p, new[] { text, Convert.ToString(v) }));
        }
    }

    // The full spec reading (CPU, GPU, RAM, board, drives, monitors, gear). No hostname, username, serials, IPs or file names.
    static class Specs
    {
        static readonly Dictionary<string, string> Mfr = new Dictionary<string, string> {
            { "GBT", "Gigabyte" }, { "GSM", "LG" }, { "SAM", "Samsung" }, { "DEL", "Dell" }, { "ACI", "Asus" }, { "AUS", "Asus" }, { "BNQ", "BenQ" },
            { "MSI", "MSI" }, { "AOC", "AOC" }, { "LEN", "Lenovo" }, { "HWP", "HP" }, { "PHL", "Philips" }, { "VSC", "ViewSonic" }, { "ACR", "Acer" }, { "NEC", "NEC" } };
        static readonly Dictionary<int, string> MemType = new Dictionary<int, string> { { 20, "DDR" }, { 21, "DDR2" }, { 24, "DDR3" }, { 26, "DDR4" }, { 34, "DDR5" }, { 35, "LPDDR5" } };

        static string Clean(string s) { return Regex.Replace(Regex.Replace(s ?? "", @"\(R\)|\(TM\)|\(tm\)|\(r\)|CPU|Processor", "", RegexOptions.IgnoreCase), @"\s+", " ").Trim(); }
        static List<ManagementBaseObject> Q(string query, string scope = @"root\cimv2")
        {
            var l = new List<ManagementBaseObject>();
            try { using (var s = new ManagementObjectSearcher(scope, query)) foreach (ManagementBaseObject o in s.Get()) l.Add(o); } catch { }
            return l;
        }
        static string S(ManagementBaseObject o, string k) { try { return Convert.ToString(o[k]) ?? ""; } catch { return ""; } }
        static double D(ManagementBaseObject o, string k) { try { return Convert.ToDouble(o[k], CultureInfo.InvariantCulture); } catch { return 0; } }

        public static Dictionary<string, object> Read()
        {
            var r = new Dictionary<string, object>();
            r["schema"] = 1; r["updated"] = DateTime.UtcNow.ToString("o");

            var c = Q("SELECT Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed,LoadPercentage FROM Win32_Processor").FirstOrDefault();
            if (c != null)
                r["cpu"] = new Dictionary<string, object> { { "name", Regex.Replace(Clean(S(c, "Name")), @"\s*@.*$", "") }, { "cores", (int)D(c, "NumberOfCores") },
                    { "threads", (int)D(c, "NumberOfLogicalProcessors") }, { "baseMhz", (int)D(c, "MaxClockSpeed") }, { "loadPct", (int)D(c, "LoadPercentage") } };

            var gpus = new List<object>();
            string smi = Sampler.FindSmi();
            if (smi != null)
            {
                foreach (string line in Sampler.Run(smi, "--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu,driver_version,clocks.gr,clocks.mem --format=csv,noheader,nounits", 5000).Split('\n'))
                {
                    var f = Regex.Split(line.Trim(), @",\s*");
                    if (f.Length < 8) continue;
                    gpus.Add(new Dictionary<string, object> { { "name", f[0] }, { "vramMb", (int)(Sampler.Num(f[1]) ?? 0) }, { "vramUsedMb", (int)(Sampler.Num(f[2]) ?? 0) }, { "loadPct", (int)(Sampler.Num(f[3]) ?? 0) },
                        { "tempC", (int)(Sampler.Num(f[4]) ?? 0) }, { "driver", f[5] }, { "coreMhz", (int)(Sampler.Num(f[6]) ?? 0) }, { "memMhz", (int)(Sampler.Num(f[7]) ?? 0) } });
                }
            }
            if (gpus.Count == 0)
                foreach (var g in Q("SELECT Name,AdapterRAM,DriverVersion FROM Win32_VideoController"))
                    if (Regex.IsMatch(S(g, "Name"), "NVIDIA|AMD|Radeon|Intel|Arc"))
                        gpus.Add(new Dictionary<string, object> { { "name", S(g, "Name") }, { "vramMb", (int)Math.Round(D(g, "AdapterRAM") / 1048576.0) }, { "driver", S(g, "DriverVersion") } });
            r["gpus"] = gpus;

            var mods = Q("SELECT Capacity,SMBIOSMemoryType,ConfiguredClockSpeed,Manufacturer FROM Win32_PhysicalMemory");
            double totalMb = mods.Sum(m => D(m, "Capacity")) / 1048576.0;
            var m0 = mods.FirstOrDefault();
            string type; int st = m0 == null ? 0 : (int)D(m0, "SMBIOSMemoryType");
            if (!MemType.TryGetValue(st, out type)) type = "";
            r["ram"] = new Dictionary<string, object> { { "totalGb", (int)Math.Round(totalMb / 1024) }, { "modules", mods.Count }, { "type", type },
                { "speedMhz", m0 == null ? 0 : (int)D(m0, "ConfiguredClockSpeed") }, { "brand", m0 == null ? "" : Regex.Replace(S(m0, "Manufacturer"), @"\s+", " ").Trim() }, { "usedPct", (int)Native.Memory().dwMemoryLoad } };

            var bb = Q("SELECT Manufacturer,Product FROM Win32_BaseBoard").FirstOrDefault();
            var bios = Q("SELECT SMBIOSBIOSVersion FROM Win32_BIOS").FirstOrDefault();
            if (bb != null) r["board"] = new Dictionary<string, object> { { "maker", Regex.Replace(S(bb, "Manufacturer"), @"Technology Co\., Ltd\.|Inc\.", "").Trim() }, { "model", S(bb, "Product") }, { "bios", bios == null ? "" : S(bios, "SMBIOSBIOSVersion") } };

            var os = Q("SELECT Caption,BuildNumber,OSArchitecture,LastBootUpTime FROM Win32_OperatingSystem").FirstOrDefault();
            if (os != null)
            {
                double up = 0;
                try { up = (DateTime.Now - ManagementDateTimeConverter.ToDateTime(S(os, "LastBootUpTime"))).TotalHours; } catch { }
                r["os"] = new Dictionary<string, object> { { "name", S(os, "Caption").Replace("Microsoft ", "") }, { "build", S(os, "BuildNumber") }, { "arch", S(os, "OSArchitecture") }, { "uptimeHours", Math.Round(up, 1) } };
            }

            var drives = new List<Dictionary<string, object>>();
            double diskTotal = 0;
            string[] busNames = { "Unknown", "SCSI", "ATAPI", "ATA", "1394", "SSA", "Fibre", "USB", "RAID", "iSCSI", "SAS", "SATA", "SD", "MMC", "Virtual", "FB Virtual", "Spaces", "NVMe" };
            foreach (var d in Q("SELECT FriendlyName,MediaType,BusType,Size FROM MSFT_PhysicalDisk", @"root\Microsoft\Windows\Storage").OrderByDescending(x => D(x, "Size")))
            {
                int mt = (int)D(d, "MediaType"), bt = (int)D(d, "BusType");
                string mtype = mt == 4 ? "SSD" : mt == 3 ? "HDD" : mt == 5 ? "SCM" : "Drive";
                string model = Regex.Replace(S(d, "FriendlyName"), @"\s+", " ").Trim();
                string bus = bt >= 0 && bt < busNames.Length ? busNames[bt] : "";
                int gb = (int)Math.Round(D(d, "Size") / 1073741824.0);
                diskTotal += gb;
                var same = drives.FirstOrDefault(x => (string)x["model"] == model && (int)x["sizeGb"] == gb && (string)x["bus"] == bus);
                if (same != null) same["count"] = (int)same["count"] + 1;
                else drives.Add(new Dictionary<string, object> { { "model", model }, { "type", mtype }, { "bus", bus }, { "sizeGb", gb }, { "count", 1 } });
            }
            double vol = 0, free = 0;
            foreach (var v in Q("SELECT Size,FreeSpace FROM Win32_LogicalDisk WHERE DriveType=3")) { vol += D(v, "Size"); free += D(v, "FreeSpace"); }
            r["storage"] = new Dictionary<string, object> { { "totalGb", (int)diskTotal }, { "usedGb", (int)Math.Round((vol - free) / 1073741824.0) }, { "volumeGb", (int)Math.Round(vol / 1073741824.0) }, { "drives", drives } };

            var vc = Q("SELECT CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate FROM Win32_VideoController WHERE CurrentHorizontalResolution > 0").FirstOrDefault();
            var mons = new List<string>();
            foreach (var m in Q("SELECT UserFriendlyName,ManufacturerName FROM WmiMonitorID", @"root\wmi"))
            {
                string n = Ascii(m["UserFriendlyName"]), v = Ascii(m["ManufacturerName"]), mk;
                if (n.Length == 0) continue;
                mons.Add(((Mfr.TryGetValue(v, out mk) ? mk : v) + " " + n).Trim());
            }
            r["display"] = new Dictionary<string, object> { { "monitors", mons }, { "width", vc == null ? 0 : (int)D(vc, "CurrentHorizontalResolution") },
                { "height", vc == null ? 0 : (int)D(vc, "CurrentVerticalResolution") }, { "refreshHz", vc == null ? 0 : (int)D(vc, "CurrentRefreshRate") } };

            r["gear"] = Gear();
            return r;
        }

        static string Ascii(object o)
        {
            var a = o as ushort[]; if (a == null) return "";
            return new string(a.Where(x => x != 0).Select(x => (char)x).ToArray()).Trim();
        }

        // extras.json in %APPDATA%\GreySignal (the app's Gear button opens it): case, keyboard, mouse... things Windows cannot detect
        static Dictionary<string, object> Gear()
        {
            var g = new Dictionary<string, object>();
            foreach (string path in new[] { Path.Combine(Config.Dir, "extras.json") })
            {
                try
                {
                    if (!File.Exists(path)) continue;
                    foreach (var kv in new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(path)))
                        if (kv.Value != null && Convert.ToString(kv.Value).Trim().Length > 0) g[kv.Key] = Convert.ToString(kv.Value).Trim();
                    break;
                }
                catch { }
            }
            return g;
        }
    }
}
