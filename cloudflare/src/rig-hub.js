// Durable Object that relays real-time PC stats: the PC app POSTs a sample every ~2 s and every open Rig page
// receives it instantly as server-sent events. One global instance ("main") is used.
import { sanitizeLive } from './rig.js';

const enc = new TextEncoder();
const MAX_CLIENTS = 300;

export class RigHub {
  constructor(state) {
    this.state = state;
    this.clients = new Set();
    this.last = null;
    this.lastAt = 0;
    this.lastPost = 0;
    this.lastPersist = 0;
    this.timer = null;
    // restore the most recent sample after the object was evicted from memory
    state.blockConcurrencyWhile(async () => {
      const saved = await state.storage.get('last');
      if (saved) { this.last = saved.sample; this.lastAt = saved.at; }
    });
  }

  age() { return this.last ? Math.round((Date.now() - this.lastAt) / 1000) : null; }

  send(client, event, data) {
    client.writer.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)).catch(() => this.drop(client));
  }
  broadcast(event, data) { for (const c of this.clients) this.send(c, event, data); }
  drop(client) {
    this.clients.delete(client);
    if (!this.clients.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/live') {
      const sample = sanitizeLive(await request.json().catch(() => null));
      if (!sample) return Response.json({ ok: false }, { status: 422 });
      const t = Date.now();
      if (t - this.lastPost < 400) return Response.json({ ok: false, error: 'Slow down', viewers: this.clients.size }, { status: 429 });
      this.lastPost = t; this.last = sample; this.lastAt = t;
      this.broadcast('live', { ...sample, age: 0 });
      // persist now and then so a restart does not forget the PC was just online
      if (t - this.lastPersist > 10000) { this.lastPersist = t; await this.state.storage.put('last', { sample, at: t }); }
      // the PC app slows down when nobody is watching, which keeps this object (and its cost) idle
      return Response.json({ ok: true, viewers: this.clients.size });
    }

    if (request.method === 'GET' && url.pathname === '/status') {
      return Response.json({ viewers: this.clients.size, lastAgeSec: this.age() });
    }

    if (request.method === 'GET' && url.pathname === '/stream') {
      if (this.clients.size >= MAX_CLIENTS) return new Response('Too many viewers', { status: 429 });
      const { readable, writable } = new TransformStream();
      const client = { writer: writable.getWriter() };
      this.clients.add(client);
      client.writer.closed.catch(() => {}).then(() => this.drop(client));
      this.send(client, 'hello', { age: this.age() });
      if (this.last) this.send(client, 'live', { ...this.last, age: this.age() });
      if (!this.timer) this.timer = setInterval(() => this.broadcast('tick', { age: this.age() }), 5000);
      return new Response(readable, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' },
      });
    }

    return new Response('Not found', { status: 404 });
  }
}
