// Checks the home-hosting pieces that can be tested without a router: config rules, Caddyfile, address classes.
process.env.GS_NO_SETTINGS_FILE = '1';
process.env.DATA_DIR = (await import('node:os')).tmpdir() + '/gs-home-test';
Object.assign(process.env, { HOME_HOSTING: '1', DOMAIN: 'greysignal.uk', SITE_URL: 'https://greysignal.uk', ADMIN_PASSWORD: 'x'.repeat(14), FORWARD_TO: 'me@gmail.test', HTTP_PORT: '8080' });
const { config } = await import('../src/config.js');
const { caddyfile } = await import('../src/home/caddy.js');
const { isPrivateIp } = await import('../src/home/upnp.js');

let failed = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failed++; };
ok(config.homeHosting && config.trustProxy && config.localAdminOnly, 'home hosting turns on proxy trust and keeps the admin local-only');
ok(config.bindAddress === '127.0.0.1' && config.smtpBind === '127.0.0.1', 'the engine itself still only listens on this PC');
ok(!config.secureCookies, 'admin cookies work on http://localhost');
const cf = caddyfile();
ok(/respond @admin 404/.test(cf) && /\/admin\/\*/.test(cf), 'the Caddyfile never serves /admin to the internet');
ok(cf.includes('greysignal.uk, www.greysignal.uk') && cf.includes('127.0.0.1:8080') && cf.includes('flush_interval -1'), 'the Caddyfile serves the site and the live stream');
ok(/http:\/\/ \{[\s\S]*respond @admin 404/.test(cf), 'reaching the PC by its bare address works over http, still without the admin');
ok(isPrivateIp('192.168.0.1') && isPrivateIp('100.64.1.1') && isPrivateIp('10.1.2.3') && !isPrivateIp('8.8.8.8'), 'shared/private (CGNAT) addresses are recognised');
config.homeNoDomain = true;
const nd = caddyfile();
ok(!nd.includes('greysignal.uk') && /http:\/\/ \{[\s\S]*respond @admin 404/.test(nd), 'no domain yet: only the bare-address site is served, no certificates are requested');
process.exit(failed ? 1 : 0);
