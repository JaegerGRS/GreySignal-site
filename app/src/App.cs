using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace GreySignal
{
    static class Program
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";

        public static bool AutoStart
        {
            get { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k != null && k.GetValue("GreySignal") != null; }
            set
            {
                using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    k.DeleteValue("GreySignalRig", false);
                    if (value) k.SetValue("GreySignal", "\"" + Application.ExecutablePath + "\" --hidden");
                    else k.DeleteValue("GreySignal", false);
                }
            }
        }

        [STAThread]
        static int Main(string[] args)
        {
            var flags = new HashSet<string>(args, StringComparer.OrdinalIgnoreCase);
            var cfg = Config.Load();
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

            if (flags.Contains("--once")) { Console.WriteLine(ser.Serialize(new Sampler(cfg.LhmUrl).Sample())); return 0; }
            if (flags.Contains("--specs")) { Console.WriteLine(ser.Serialize(Specs.Read())); return 0; }
            if (flags.Contains("--check"))
            {
                if (!cfg.Ready) { Console.WriteLine("Not paired yet. Open Grey Signal and paste the one-time key from your VPS admin."); return 2; }
                var site = new Site(cfg);
                var r = site.Call("/api/rig/ping", null);
                Console.WriteLine((r.Ok ? "OK  " : "FAILED  ") + site.Diagnose(r));
                return r.Ok ? 0 : 1;
            }

            bool created;
            using (var mutex = new Mutex(true, "Local\\GreySignalApp", out created))
            {
                var show = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\GreySignalShow");
                if (!created) { show.Set(); return 0; } // already running: bring its window forward
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var app = new TrayApp(cfg, flags.Contains("--hidden"), show);
                int si = Array.FindIndex(args, a => a.Equals("--screenshot", StringComparison.OrdinalIgnoreCase));
                if (si >= 0 && si + 1 < args.Length)
                {
                    var shot = new System.Windows.Forms.Timer { Interval = 6000 };
                    shot.Tick += delegate { app.Snapshot(args[si + 1]); Environment.Exit(0); };
                    shot.Start();
                }
                Application.Run(app);
                GC.KeepAlive(mutex);
            }
            return 0;
        }
    }

    class TrayApp : ApplicationContext
    {
        public Config cfg;
        readonly NotifyIcon tray = new NotifyIcon();
        readonly ToolStripMenuItem miStatus, miPause;
        readonly Dictionary<string, Icon> icons = new Dictionary<string, Icon>();
        readonly Control sync = new Control();
        readonly Thread worker;
        volatile bool paused, stop, reconnect;
        volatile int viewers = 1;
        public volatile string State = "starting", Message = "Starting...", LiveText = "";
        MainForm form;

        public bool Paused { get { return paused; } }

        public TrayApp(Config c, bool hidden, EventWaitHandle showSignal)
        {
            cfg = c;
            sync.CreateControl(); var h = sync.Handle;
            icons["ok"] = Dot(Color.FromArgb(0x34, 0xc7, 0x59)); icons["error"] = Dot(Color.FromArgb(0xff, 0x5a, 0x1f));
            icons["paused"] = Dot(Color.FromArgb(0x8e, 0x8e, 0x93)); icons["starting"] = Dot(Color.FromArgb(0xff, 0xcc, 0x00));

            var menu = new ContextMenuStrip();
            miStatus = new ToolStripMenuItem("Starting...") { Enabled = false };
            menu.Items.Add(miStatus);
            menu.Items.Add("-");
            menu.Items.Add("Open Grey Signal", null, delegate { ShowMain(); });
            menu.Items.Add("Open website", null, delegate { OpenSite(""); });
            menu.Items.Add("Open admin", null, delegate { OpenSite("/admin"); });
            miPause = new ToolStripMenuItem("Pause rig sharing") { CheckOnClick = true };
            miPause.Click += delegate { SetPaused(miPause.Checked); };
            menu.Items.Add(miPause);
            menu.Items.Add("-");
            menu.Items.Add("Quit Grey Signal (stops sharing this PC)", null, delegate { Quit(); });

            tray.ContextMenuStrip = menu;
            tray.Icon = icons["starting"];
            tray.Text = "Grey Signal - starting";
            tray.DoubleClick += delegate { ShowMain(); };
            tray.Visible = true;

            // a second launch of the app just brings this window forward
            var waiter = new Thread(delegate() { while (!stop) { if (showSignal.WaitOne(1000)) sync.BeginInvoke(new Action(ShowMain)); } }) { IsBackground = true };
            waiter.Start();

            try { Program.AutoStart = cfg.AutoStart; } catch { }
            Log.Write("Started as a VPS PC companion.");
            worker = new Thread(Loop) { IsBackground = true, Name = "rig-loop" };
            worker.Start();
            sync.BeginInvoke(new Action(delegate { if (!hidden) ShowMain(); }));
        }

        static Icon Dot(Color c)
        {
            using (var bmp = new Bitmap(16, 16))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);
                    using (var b = new SolidBrush(c)) g.FillEllipse(b, 1, 1, 13, 13);
                    using (var p = new Pen(Color.FromArgb(160, 0, 0, 0))) g.DrawEllipse(p, 1, 1, 13, 13);
                }
                IntPtr hi = bmp.GetHicon();
                var icon = (Icon)Icon.FromHandle(hi).Clone();
                Native.DestroyIcon(hi);
                return icon;
            }
        }

        public void ShowMain()
        {
            if (form == null || form.IsDisposed) form = new MainForm(this);
            form.Show(); form.WindowState = FormWindowState.Normal; form.Activate(); form.BringToFront();
        }

        public void Snapshot(string path)
        {
            ShowMain();
            using (var bmp = new Bitmap(form.Width, form.Height)) { form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height)); bmp.Save(path); }
        }

        public void OpenSite(string path)
        {
            if (!cfg.Ready) { ShowMain(); return; }
            OpenSiteAt(cfg.Server, path);
        }

        public bool OpenSiteAt(string address, string path)
        {
            Uri uri;
            if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || uri.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(uri.UserInfo))
                return false;
            try
            {
                Process.Start(new ProcessStartInfo(uri.GetLeftPart(UriPartial.Authority) + path) { UseShellExecute = true });
                return true;
            }
            catch (Exception ex) { Log.Write("Could not open site: " + ex.Message); return false; }
        }

        public void ConnectVps(Config c)
        {
            cfg.Server = c.Server; cfg.Token = c.Token; cfg.Save();
            reconnect = true;
            SetState("starting", "Connecting...");
        }

        public void SetPaused(bool value)
        {
            paused = value;
            if (miPause.Checked != value) miPause.Checked = value;
        }

        public void SetAutoStart(bool on) { cfg.AutoStart = on; cfg.Save(); try { Program.AutoStart = on; } catch { } }

        static string Short(string t) { return t.Length > 60 ? t.Substring(0, 57) + "..." : t; }

        void SetState(string s, string message)
        {
            if (s == State && message == Message) return;
            string prev = State; State = s; Message = message;
            Log.Write("[" + s + "] " + message);
            sync.BeginInvoke(new Action(delegate
            {
                tray.Icon = icons[s];
                tray.Text = Short("Grey Signal - " + message);
                miStatus.Text = Short(message);
                if (s == "ok" && prev != "ok") tray.ShowBalloonTip(3000, "Grey Signal", "Connected. Your rig is live on the site.", ToolTipIcon.Info);
                if (s == "error" && prev != "error") tray.ShowBalloonTip(8000, "Grey Signal", message, ToolTipIcon.Warning);
            }));
        }

        static string Describe(Dictionary<string, object> s)
        {
            Func<string, string, string> f = (k, fmt) => s.ContainsKey(k) ? string.Format(fmt, s[k]) : null;
            var parts = new List<string>();
            foreach (var p in new[] { f("cpuLoad", "CPU {0:0}%"), f("gpuLoad", "GPU {0:0}%"), f("gpuTemp", "{0:0}C"), f("ramPct", "RAM {0:0}%") }) if (p != null) parts.Add(p);
            return string.Join("  ", parts.ToArray());
        }

        // sharing loop: live sample every 2 s while people watch, every 10 s otherwise; full specs every 5 minutes
        void Loop()
        {
            DateTime lastSpecs = DateTime.MinValue;
            int fails = 0;
            string target = "";
            Site site = null; Sampler sampler = null;
            var ser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            while (!stop)
            {
                var t0 = DateTime.UtcNow;
                try
                {
                    string server, token;
                    server = cfg.Server; token = cfg.Token;
                    if (!cfg.Ready) { SetState("starting", "Waiting for a VPS pairing key"); Thread.Sleep(1000); continue; }
                    if (reconnect || site == null || target != server + "|" + token)
                    {
                        var rc = new Config { Server = server, Token = token, LhmUrl = cfg.LhmUrl };
                        site = new Site(rc); sampler = new Sampler(cfg.LhmUrl);
                        target = server + "|" + token; reconnect = false; lastSpecs = DateTime.MinValue; fails = 0;
                    }
                    if (paused) { SetState("paused", "Sharing paused"); Thread.Sleep(500); continue; }

                    if ((DateTime.UtcNow - lastSpecs).TotalMinutes >= 5)
                    {
                        var rs = site.Call("/api/rig", ser.Serialize(Specs.Read()));
                        lastSpecs = rs.Ok ? DateTime.UtcNow : DateTime.UtcNow.AddMinutes(-4); // retry in a minute
                    }
                    var sample = sampler.Sample();
                    LiveText = Describe(sample);
                    var r = site.Call("/api/rig/live", ser.Serialize(sample));
                    if (r.Ok || r.Code == 429)
                    {
                        fails = 0;
                        try { viewers = Convert.ToInt32(ser.Deserialize<Dictionary<string, object>>(r.Body)["viewers"]); } catch { }
                        SetState("ok", "Live: sharing your PC");
                    }
                    else { fails++; SetState("error", site.Diagnose(r)); }
                }
                catch (Exception ex) { fails++; SetState("error", ex.Message); }

                int wait = fails > 3 ? Math.Min(30000, 2000 * fails) : (viewers <= 0 ? 10000 : 2000);
                int spent = (int)(DateTime.UtcNow - t0).TotalMilliseconds;
                for (int left = wait - spent; left > 0 && !stop && !reconnect; left -= 200) Thread.Sleep(Math.Min(200, left));
            }
        }

        void Quit()
        {
            stop = true;
            tray.Visible = false; tray.Dispose();
            Log.Write("Quit from tray");
            ExitThread();
        }
    }

    // Lightweight Windows companion: connect this PC to the Linux-hosted site and view sharing status.
    class MainForm : Form
    {
        static readonly Color Bg = Color.FromArgb(17, 18, 20), Card = Color.FromArgb(28, 30, 33), Accent = Color.FromArgb(255, 90, 31), Muted = Color.FromArgb(150, 154, 160), Green = Color.FromArgb(0x34, 0xc7, 0x59);
        readonly TrayApp app;
        readonly Label dotLbl = new Label(), stateLbl = new Label(), status = new Label(), live = new Label();
        readonly TextBox siteAddress = new TextBox(), code = new TextBox();
        readonly Button connect = new Button(), getKey = new Button(), cancel = new Button();
        readonly CheckBox auto = new CheckBox();
        readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer();

        public MainForm(TrayApp app)
        {
            this.app = app;
            Text = "Grey Signal";
            FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(500, 390);
            BackColor = Bg; ForeColor = Color.White; Font = new Font("Segoe UI", 9.5f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var header = new Panel { Left = 0, Top = 0, Width = 500, Height = 64, BackColor = Card };
            header.Controls.Add(new Panel { Left = 0, Top = 0, Width = 5, Height = 64, BackColor = Accent });
            header.Controls.Add(new Label { Text = "GREY SIGNAL", Left = 19, Top = 8, Width = 270, Height = 27, Font = new Font("Segoe UI Semibold", 15f) });
            header.Controls.Add(new Label { Text = "Connect this PC to your VPS-hosted site", Left = 20, Top = 35, Width = 360, Height = 18, ForeColor = Muted });
            dotLbl.SetBounds(412, 11, 16, 16); dotLbl.Paint += PaintDot; header.Controls.Add(dotLbl);
            stateLbl.SetBounds(325, 34, 153, 18); stateLbl.TextAlign = ContentAlignment.MiddleRight; stateLbl.ForeColor = Muted; header.Controls.Add(stateLbl);
            Controls.Add(header);

            Add(this, "Site address", 22, 78, 450, Muted);
            siteAddress.SetBounds(22, 98, 456, 27); Style(siteAddress); siteAddress.Text = app.cfg.Server;
            Controls.Add(siteAddress);
            Add(this, "Pairing key (leave empty to use the saved connection)", 22, 139, 456, Muted);
            code.SetBounds(22, 159, 456, 42); code.Multiline = true; code.WordWrap = false; code.ScrollBars = ScrollBars.Horizontal; Style(code);
            code.TextChanged += PairingCodeChanged;
            Controls.Add(code);
            auto.Text = "Start with Windows (runs quietly in the background)"; auto.SetBounds(22, 213, 456, 22); auto.ForeColor = Color.White; auto.Checked = app.cfg.AutoStart;
            Controls.Add(auto);
            Add(this, "Create a one-time key in site admin > Settings.", 22, 242, 456, Muted);
            Add(this, "Expires after 10 minutes · single use · sent over HTTPS.", 22, 262, 456, Muted);
            status.SetBounds(22, 292, 456, 36); status.ForeColor = Muted; Controls.Add(status);
            live.SetBounds(22, 329, 456, 20); live.ForeColor = Accent; live.Font = new Font("Consolas", 9f); Controls.Add(live);

            getKey.SetBounds(22, 353, 145, 28); StyleBtn(getKey); getKey.Text = "Get key from site";
            getKey.Click += delegate
            {
                string address;
                if (!TrySiteAddress(siteAddress.Text, out address)) { ShowStatus("Enter a valid HTTPS site address first.", Accent); return; }
                if (!app.OpenSiteAt(address, "/admin")) ShowStatus("Could not open the site. Check its address.", Accent);
            };
            Controls.Add(getKey);
            cancel.SetBounds(284, 353, 78, 28); StyleBtn(cancel); cancel.Text = "Cancel"; cancel.Click += delegate { Hide(); };
            Controls.Add(cancel);
            connect.SetBounds(370, 353, 108, 28); connect.FlatStyle = FlatStyle.Flat; connect.FlatAppearance.BorderSize = 0; connect.BackColor = Accent; connect.ForeColor = Color.Black; connect.Text = "Save and start"; connect.Font = new Font("Segoe UI Semibold", 9f);
            connect.Click += OnConnect; Controls.Add(connect);

            tick.Interval = 1000; tick.Tick += delegate { Sync(); }; tick.Start();
            Sync();
        }

        void PairingCodeChanged(object sender, EventArgs e)
        {
            string server, key;
            if (Config.TryParsePairingCode(code.Text, out server, out key)) siteAddress.Text = server;
        }

        static bool TrySiteAddress(string text, out string address)
        {
            address = "";
            Uri uri;
            if (!Uri.TryCreate((text ?? "").Trim(), UriKind.Absolute, out uri) || uri.Scheme != Uri.UriSchemeHttps
                || !string.IsNullOrEmpty(uri.UserInfo) || uri.AbsolutePath != "/" || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment)) return false;
            address = uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
            return true;
        }

        void ShowStatus(string text, Color color) { status.Text = text; status.ForeColor = color; }

        void OnConnect(object sender, EventArgs e)
        {
            string address;
            if (!TrySiteAddress(siteAddress.Text, out address)) { ShowStatus("Enter a valid HTTPS site address.", Accent); return; }
            if (code.Text.Trim().Length == 0)
            {
                if (!app.cfg.Ready) { ShowStatus("Create a one-time pairing key in site admin > Settings.", Accent); return; }
                if (!string.Equals(address, app.cfg.Server, StringComparison.OrdinalIgnoreCase))
                {
                    ShowStatus("This address changed. Create a new pairing key for the new site.", Accent);
                    return;
                }
                app.SetAutoStart(auto.Checked);
                app.ConnectVps(app.cfg);
                ShowStatus("Saved. Starting rig sharing...", Green);
                return;
            }

            string keyServer, key;
            if (!Config.TryParsePairingCode(code.Text, out keyServer, out key))
            {
                ShowStatus("Invalid key. Create a new one in site admin > Settings.", Accent);
                return;
            }
            if (!string.Equals(address, keyServer, StringComparison.OrdinalIgnoreCase))
            {
                ShowStatus("The key is for " + keyServer + ". Use that site address or create a new key.", Accent);
                return;
            }

            connect.Enabled = false;
            ShowStatus("Connecting securely...", Muted);
            var test = new Config { Server = keyServer };
            ThreadPool.QueueUserWorkItem(delegate
            {
                var site = new Site(test);
                var payload = new JavaScriptSerializer().Serialize(new Dictionary<string, object> { { "key", key }, { "label", "Grey Signal PC" } });
                var exchanged = site.Call("/api/rig/pair", payload);
                if (!exchanged.Ok)
                {
                    string error = exchanged.Code == 401 ? "Key expired or already used. Create a new one in site admin > Settings." :
                        exchanged.Code == 429 ? "Too many attempts. Wait, then create a new key." :
                        site.Diagnose(exchanged);
                    try { BeginInvoke(new Action(delegate { connect.Enabled = true; ShowStatus("Could not connect. " + error, Accent); })); }
                    catch (InvalidOperationException) { }
                    return;
                }

                string message;
                bool saved = false;
                try
                {
                    var d = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(exchanged.Body);
                    string returnedServer = Convert.ToString(d["server"]).TrimEnd('/');
                    string returnedToken = Convert.ToString(d["token"]);
                    if (!string.Equals(returnedServer, keyServer, StringComparison.OrdinalIgnoreCase) || returnedToken.Length < 40)
                        throw new InvalidDataException("The VPS returned an invalid connection.");
                    test.Server = returnedServer;
                    test.Token = returnedToken;
                    app.SetAutoStart(auto.Checked);
                    app.ConnectVps(test);
                    saved = true;

                    var verify = new Site(test).Call("/api/rig/ping", null);
                    message = verify.Ok ? "Connected. Rig sharing is starting." : "Paired. The app saved the connection and will retry: " + new Site(test).Diagnose(verify);
                }
                catch (Exception ex)
                {
                    Log.Write("Pairing response could not be verified: " + ex.Message);
                    message = saved ? "Paired. The app will retry the connection." : "The key was accepted but could not be saved. Check the connection log and create a new key if needed.";
                }

                try
                {
                    BeginInvoke(new Action(delegate
                    {
                        connect.Enabled = true;
                        if (saved) { code.Clear(); siteAddress.Text = test.Server; }
                        ShowStatus(message, saved ? Green : Accent);
                    }));
                }
                catch (InvalidOperationException) { }
            });
        }

        string dotState = "starting";
        void PaintDot(object s, PaintEventArgs e)
        {
            Color c = dotState == "ok" ? Green : dotState == "error" ? Accent : dotState == "paused" ? Muted : Color.FromArgb(255, 204, 0);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (var b = new SolidBrush(c)) e.Graphics.FillEllipse(b, 1, 1, 13, 13);
        }

        void Sync()
        {
            dotState = app.State; dotLbl.Invalidate();
            stateLbl.Text = app.State == "ok" ? "LIVE" : app.State == "error" ? "PROBLEM" : app.State == "paused" ? "PAUSED" : "CONNECTING";
            if (app.cfg.Ready && !siteAddress.Focused && siteAddress.TextLength == 0) siteAddress.Text = app.cfg.Server;
            if (app.cfg.Ready)
            {
                string current = app.State == "ok" ? "Connected · sharing rig stats" :
                    app.State == "paused" ? "Connected · sharing paused" :
                    app.State == "error" ? app.Message : "Connecting to " + app.cfg.Server;
                status.Text = current;
                status.ForeColor = app.State == "error" ? Accent : app.State == "paused" ? Muted : Green;
                live.Text = app.LiveText.Length > 0 ? app.LiveText : "Waiting for PC readings...";
            }
            else
            {
                live.Text = "";
                if (app.State == "error" && !connect.Focused) ShowStatus(app.Message, Accent);
                else if (status.Text.Length == 0) ShowStatus("Not connected", Muted);
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); return; }
            base.OnFormClosing(e);
        }

        static void Add(Control parent, string t, int x, int y, int w, Color? col = null, float size = 9.5f, bool bold = false)
        {
            parent.Controls.Add(new Label { Text = t, Left = x, Top = y, Width = w, Height = size > 12 ? 26 : 20, ForeColor = col ?? Color.White,
                Font = new Font(bold ? "Segoe UI Semibold" : "Segoe UI", size) });
        }
        static void Style(TextBox t) { t.BackColor = Color.FromArgb(17, 18, 20); t.ForeColor = Color.White; t.BorderStyle = BorderStyle.FixedSingle; }
        static void StyleBtn(Button b) { b.FlatStyle = FlatStyle.Flat; b.FlatAppearance.BorderColor = Color.FromArgb(90, 93, 98); b.ForeColor = Color.White; b.BackColor = Card; }
        static void Btn(Control parent, string t, int x, int y, int w, EventHandler click)
        {
            var b = new Button { Text = t, Left = x, Top = y, Width = w, Height = 28 }; StyleBtn(b); b.Click += click; parent.Controls.Add(b);
        }
    }

}
