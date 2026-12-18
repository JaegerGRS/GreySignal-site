GREY SIGNAL: START HERE
=======================

The website, admin inbox and stats run on Cloudflare at https://greysignal.uk (main), or on your own Ubuntu server.
Windows is only a small PC pairing and telemetry app.

1. Deploy the website: run cloudflare\setup.ps1 -AttachDomain (see docs\2-deploy-to-cloudflare.txt), or follow
   docs\5-self-host-on-a-server.txt to self-host on an Ubuntu server.
2. Build/install the Windows companion with Build.cmd / Grey Signal Setup.msi.
3. Open https://greysignal.uk/admin (or your server address plus /admin), create a one-time pairing key, and paste it into Grey Signal on Windows.
4. Manage paired PCs in /admin > Settings; view the Windows PC's published hardware and live readings at /rig.html.

The browser admin is the VPS control panel. The Windows app remains on the gaming PC because it reads that PC's
hardware; it only connects outward over HTTPS and receives a unique credential that can be revoked in VPS Admin >
Settings. Windows does NOT host the website, expose a port, need Tailscale, or require Node.js. A free IP-based
hostname is needed for trusted HTTPS when you do not own a domain; see the VPS guide. That hostname points directly
to your VPS and does not provide DDoS protection. Check your VPS provider's network-level protection before sharing
the IP publicly.

Guides
  docs\1-run-locally.txt            the Windows PC companion and pairing
  docs\4-security.txt               security practices
  docs\5-self-host-on-a-server.txt Hostinger Ubuntu VPS deployment and pairing
  docs\2-deploy-to-cloudflare.txt   separate Cloudflare Workers hosting alternative

Folders
  app/          Windows companion source (C#)
  server/       Ubuntu VPS website engine (Node.js)
  site/         website pages. Edit site/build.ps1; it builds for https://greysignal.uk unless you pass -Origin with another public HTTPS URL.
  deploy/       Docker, Caddy and firewall configuration for Linux
  cloudflare/   optional Cloudflare Worker version
  installer/    Windows companion MSI build
  docs/         setup guides
  dist/         generated build output (safe to regenerate)

VPS data (inbox, stats and mail keys when configured) is in Docker volume appdata. Back it up off-server. Mail delivery
requires a domain you control; the site and admin inbox work without one.

Tests:  cd server ; npm test      cd cloudflare ; npm test
