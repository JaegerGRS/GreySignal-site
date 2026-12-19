# Grey Signal

The website for **Grey Signal**, an extraction shooter and tactical FPS channel: [greysignal.uk](https://greysignal.uk).
Streams on [Twitch](https://www.twitch.tv/grey_signal) and [YouTube](https://www.youtube.com/@GreySignalYT).

The repo holds three parts:

- **Website**: the public pages, plus a private admin area with an inbox, stats and paired PCs.
- **Windows companion app**: runs on the gaming PC and publishes its hardware and live readings to the site's `/rig.html` page. It only connects outward over HTTPS and uses a credential you can revoke in Admin > Settings.
- **Two ways to host it**: a Cloudflare Worker (the main one, used for greysignal.uk) or a self-hosted Node.js server with Docker and Caddy.

## Folders

| Folder | What is in it |
|---|---|
| `site/` | Website pages. Edit `site/build.ps1`; it builds for `https://greysignal.uk` unless you pass `-Origin` |
| `cloudflare/` | Cloudflare Worker version: D1 database, Durable Objects, Email |
| `server/` | Self-hosted Node.js version |
| `deploy/` | Docker, Caddy and firewall configuration for a Linux server |
| `app/` | Windows companion source (C#) |
| `installer/` | Windows companion MSI build |
| `docs/` | Setup guides |
| `scripts/` | Helpers, such as the Open Graph image generator |

## Deploy to Cloudflare

Needs Node.js 20+ and the domain's DNS on Cloudflare.

```powershell
cd cloudflare
powershell -ExecutionPolicy Bypass -File setup.ps1 -AttachDomain
```

The script signs you in to Cloudflare in your browser, creates the database, applies the schema, deploys and attaches `greysignal.uk` and `www`. Then it asks for an admin password, which you type in. It also generates the PC app token, stored as a Cloudflare secret. It never prints the token; copy the PC app setup code from Admin > Settings.

Email (inbox forwarding and replies) needs Email Routing and Email Sending turned on in the Cloudflare dashboard. See `docs/2-deploy-to-cloudflare.txt`.

To self-host on Ubuntu instead, see `docs/5-self-host-on-a-server.txt`.

## Run locally

```powershell
cd cloudflare
npm install
npm run db:local
npm run dev
```

Local secrets go in `cloudflare/.dev.vars`, which git ignores. Never commit real passwords or tokens.

## Tests

```powershell
cd server; npm test
cd ../cloudflare; npm test
```

## Windows companion

Build it with `Build.cmd`, which builds the app and the `Grey Signal Setup.msi` installer. Pair a PC from Admin > Settings: create a one-time pairing key and paste it into the app. See `docs/1-windows-app.txt`.

## Security

- Passwords and tokens are Cloudflare secrets, never files in this repo.
- The admin area refuses every login until a 12+ character admin password is set.
- The PC endpoints refuse every request until the PC app token is set.

More in `docs/4-security.txt`.

Part of the [jaegergrs.com](https://jaegergrs.com) network, alongside [jaethetech.com](https://jaethetech.com).
