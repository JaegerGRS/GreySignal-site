// The contact form, and the private page where people read and write back. The same file runs on every site.
// Made in "F:\Projects\IT\Control Room\site". Change it there, then run scripts/to-sites.mjs.
(() => {
  'use strict';
  const KEY = /^#([A-Za-z0-9_-]{43})$/, SAVED = 'my-messages';
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
  const saved = () => { try { const l = JSON.parse(localStorage.getItem(SAVED)); return Array.isArray(l) ? l.filter(s => KEY.test('#' + s.key)) : []; } catch { return []; } };
  const save = list => { try { localStorage.setItem(SAVED, JSON.stringify(list.slice(0, 20))); } catch {} };
  const ask = async (what, body) => {
    try { const r = await fetch('/api/chat/' + what, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); return { ...j, ok: r.ok && j.ok === true, status: r.status }; }
    catch { return { ok: false, status: 0, error: 'You seem to be offline. Try again when you’re back.' }; }
  };

  const form = document.querySelector('form[data-chat]');
  if (form) {
    const f = form.elements, said = form.querySelector('[data-said]'), send = form.querySelector('[type=submit]'), label = send.textContent;
    const email = f.namedItem('email'), notify = f.namedItem('notify'), need = () => { email.required = notify.checked; }; notify.addEventListener('change', need); need();
    const say = (text, bad) => { said.hidden = !text; said.textContent = text; said.classList.toggle('chat-bad', !!bad); };
    form.addEventListener('submit', async e => {
      e.preventDefault(); if (send.disabled || !form.reportValidity()) return;
      send.disabled = true; send.textContent = 'Sending'; say('');
      const v = n => f.namedItem(n)?.value || '', text = v('message'), r = await ask('start', { name: v('name'), email: v('email'), topic: v('topic'), text, notify: notify.checked, website: v('website') });
      send.disabled = false; send.textContent = label;
      if (!r.ok) return say(r.error || 'That didn’t send. Your words are still here, so try again.', true);
      save([{ key: r.key, at: Date.now(), first: text.trim().slice(0, 80) }, ...saved()]); form.reset(); location.href = form.dataset.chat + '#' + r.key;
    });
  }

  const box = document.getElementById('chat'); if (!box) return;
  const { owner, contact } = box.dataset, title = document.title, day = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  let key = '', timer, began = 0, count = 0, draft = null;
  const p = (text, cls) => el('p', { className: cls || '' }, text), button = (text, onclick, cls) => el('button', { type: 'button', className: cls || box.dataset.button, onclick }, text);

  function front() {
    const mine = saved(); key = '';
    box.replaceChildren(...(mine.length ? [p('These are the messages you sent from this device.'), el('ul', { className: 'chat-list' }, ...mine.map(s => el('li', {}, el('a', { href: '#' + s.key }, el('span', {}, s.first || 'Message'), el('time', {}, day(s.at))))))] : [p('Nothing here on this device. When you send a message, the answer shows up on this page.')]),
      el('p', {}, el('a', { href: contact, className: box.dataset.button }, mine.length ? 'Send another message' : 'Send a message')));
  }
  const bubble = m => el('li', { className: m.you ? 'chat-you' : '' }, el('p', { className: 'chat-who' }, m.you ? 'You' : owner, el('time', {}, day(m.at))), p(m.text, 'chat-text'));

  function build() {
    const words = el('textarea', { id: 'chat-words', rows: 4, maxLength: 4000, required: true, className: box.dataset.input || '' }), send = el('button', { type: 'submit', className: box.dataset.primary }, 'Send');
    const said = el('p', { className: 'chat-said', role: 'status' }), write = el('form', { className: 'chat-write' }, el('label', { htmlFor: 'chat-words' }, 'Write back'), words, send);
    write.addEventListener('submit', async e => {
      e.preventDefault(); if (send.disabled || !words.value.trim()) return; send.disabled = true; said.textContent = 'Sending'; const here = key; if (draft?.text !== words.value) draft = { id: crypto.randomUUID(), text: words.value };
      const r = await ask('send', { key, ...draft }); send.disabled = false; if (here !== key) return;
      if (!r.ok) { said.textContent = r.error || 'That didn’t send. Your words are still here, so try again.'; return; }
      words.value = ''; draft = null; said.textContent = r.waiting ? 'Saved. It arrives as soon as the server is back.' : 'Sent.'; began = Date.now(); load();
    });
    const copy = button('Copy the link', async () => { try { await navigator.clipboard.writeText(location.href); said.textContent = 'Copied.'; } catch { said.textContent = 'Copy it from the address bar at the top.'; } });
    const bin = button('Delete this conversation', async () => {
      if (!window.confirm('Delete this conversation? It goes for both of you and can’t be undone.')) return;
      const r = await ask('forget', { key }); if (!r.ok) { said.textContent = r.error || 'That didn’t work. Try again.'; return; } save(saved().filter(s => s.key !== key)); location.hash = ''; front();
    });
    box.replaceChildren(el('ol', { className: 'chat-talk' }), p('', 'chat-note'), write, said, el('div', { className: 'chat-keep' }, el('p', {}, 'This page is private. The link is the only way back to it, so keep it somewhere safe and don’t share it.'), el('div', { className: 'chat-buttons' }, copy, bin)));
  }
  async function load() {
    clearTimeout(timer); const here = key, r = await ask('read', { key: here }); if (here !== key) return;
    if (r.status === 404) { save(saved().filter(s => s.key !== here)); key = ''; box.replaceChildren(p(r.error || 'This conversation isn’t here.'), el('p', {}, el('a', { href: contact, className: box.dataset.button }, 'Send a message'))); return; }
    if (!box.querySelector('.chat-talk')) build();
    const note = box.querySelector('.chat-note'), talk = box.querySelector('.chat-talk');
    if (r.ok) {
      const theirs = r.messages.filter(m => !m.you).length, stamp = r.messages.map(m => m.id).join();
      if (!r.offline || r.messages.length > talk.children.length) { if (talk.dataset.stamp !== stamp) { talk.replaceChildren(...r.messages.map(bubble)); talk.dataset.stamp = stamp; } if (document.hidden && theirs > count) document.title = 'New reply'; count = theirs; }
      box.querySelector('.chat-write').hidden = r.closed === true;
      note.textContent = r.closed ? 'This conversation is closed.' : r.offline ? `The server that keeps these messages is off right now. What you send is saved and arrives when it’s back.` : theirs ? '' : `${owner} has your message. The answer shows up here.`;
    } else note.textContent = r.error || 'Can’t load this right now. It keeps trying.';
    if (!document.hidden) timer = setTimeout(load, Date.now() - began < 300_000 ? 8000 : 30_000);
  }
  function go() { const k = KEY.exec(location.hash)?.[1]; clearTimeout(timer); document.title = title; if (!k) return front(); if (k !== key) { key = k; draft = null; count = 0; began = Date.now(); box.replaceChildren(p('Opening your conversation')); } if (!saved().some(s => s.key === k)) save([{ key: k, at: Date.now(), first: '' }, ...saved()]); load(); }
  addEventListener('hashchange', go); document.addEventListener('visibilitychange', () => { if (!document.hidden && key) { document.title = title; load(); } }); go();
})();
