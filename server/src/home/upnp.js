// Opens router ports automatically with UPnP (the "IGD" feature Sky Hubs and most home routers have), no dependencies.
import dgram from 'node:dgram';
import net from 'node:net';

const TYPES = ['urn:schemas-upnp-org:service:WANIPConnection:1', 'urn:schemas-upnp-org:service:WANIPConnection:2', 'urn:schemas-upnp-org:service:WANPPPConnection:1'];

function ssdpFind(timeoutMs = 3500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Set();
    const done = () => { try { sock.close(); } catch { /* closed */ } resolve([...found]); };
    sock.on('message', (msg) => { const m = /^location:\s*(.+)$/im.exec(String(msg)); if (m) found.add(m[1].trim()); });
    sock.on('error', done);
    sock.bind(0, () => {
      for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'upnp:rootdevice']) {
        const q = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`;
        sock.send(q, 1900, '239.255.255.250');
      }
    });
    setTimeout(done, timeoutMs);
  });
}

async function describe(location) {
  const xml = await (await fetch(location, { signal: AbortSignal.timeout(4000) })).text();
  for (const type of TYPES) {
    const i = xml.indexOf(type);
    if (i < 0) continue;
    const ctl = /<controlURL>([^<]+)<\/controlURL>/.exec(xml.slice(i));
    if (ctl) return { type, control: new URL(ctl[1], location).toString(), host: new URL(location).hostname, port: Number(new URL(location).port) || 80 };
  }
  return null;
}

const localAddressTo = (host, port) => new Promise((resolve) => {
  const s = net.connect(port, host, () => { const a = s.localAddress; s.destroy(); resolve(a); });
  s.on('error', () => resolve(null));
  s.setTimeout(3000, () => { s.destroy(); resolve(null); });
});

async function soap(gw, action, args) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${gw.type}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(gw.control, { method: 'POST', body, headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${gw.type}#${action}"` }, signal: AbortSignal.timeout(5000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${/<errorDescription>([^<]*)/.exec(text)?.[1] || `HTTP ${res.status}`}`);
  return text;
}

export async function findGateway() {
  for (const loc of await ssdpFind()) {
    try {
      const gw = await describe(loc);
      if (gw) { gw.localIp = await localAddressTo(gw.host, gw.port); return gw; }
    } catch { /* try the next device */ }
  }
  return null;
}

export async function externalIp(gw) {
  try { return /<NewExternalIPAddress>([^<]*)/.exec(await soap(gw, 'GetExternalIPAddress', {}))?.[1] || ''; } catch { return ''; }
}

export async function mapPort(gw, external, internal, description) {
  const args = (lease) => ({ NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'TCP', NewInternalPort: internal, NewInternalClient: gw.localIp, NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: lease });
  try { await soap(gw, 'AddPortMapping', args(0)); } catch { await soap(gw, 'AddPortMapping', args(86400)); } // some routers refuse permanent leases
}

export async function unmapPort(gw, external) {
  try { await soap(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'TCP' }); } catch { /* already gone */ }
}

// 10/8, 172.16/12, 192.168/16 and 100.64/10 (carrier-grade NAT) are not reachable from the internet
export const isPrivateIp = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.)/.test(ip);
