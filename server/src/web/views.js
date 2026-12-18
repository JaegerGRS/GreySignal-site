import { config } from '../config.js';

export const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fmtDate = (ts) => new Date(ts * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: config.statsTz });

export function layout(title, body, { csrf = '', unread = 0, folder = '', q = '', authed = true } = {}) {
  const nav = authed
    ? `<nav class="anav" aria-label="Admin">
        <a href="/admin" class="${folder === 'dashboard' ? 'on' : ''}">Dashboard</a>
        <a href="/admin?f=inbox" class="${folder === 'inbox' ? 'on' : ''}">Inbox${unread ? ` <b class="badge" id="unreadBadge">${unread}</b>` : '<b class="badge" id="unreadBadge" hidden></b>'}</a>
        <a href="/admin?f=sent" class="${folder === 'sent' ? 'on' : ''}">Sent</a>
        <a href="/admin?f=archive" class="${folder === 'archive' ? 'on' : ''}">Archive</a>
        <a href="/admin?f=trash" class="${folder === 'trash' ? 'on' : ''}">Trash</a>
        <a href="/admin/compose" class="${folder === 'compose' ? 'on' : ''}">Compose</a>
        <a href="/admin/stats" class="${folder === 'stats' ? 'on' : ''}">Stats</a>
        <a href="/admin/settings" class="${folder === 'settings' ? 'on' : ''}">Settings</a>
        <form class="search" action="/admin" method="get"><input name="q" value="${e(q)}" placeholder="Search" aria-label="Search"></form>
        <form method="post" action="/admin/logout"><input type="hidden" name="csrf" value="${e(csrf)}"><button class="chip" type="submit">Log out</button></form>
      </nav>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${e(title)} — Grey Signal Mail</title>
<link rel="icon" href="/assets/logo.png">
<link rel="stylesheet" href="/assets/style.css"><link rel="stylesheet" href="/assets/admin.css"></head>
<body class="admin"><div class="wrap awrap"><header class="ahead"><a class="brand" href="/admin"><img class="brand-mark" src="/assets/logo.png" alt="" width="43" height="43"><span class="brand-name">Grey<span>Mail</span></span></a>${nav}</header>
<main>${body}</main></div><script src="/assets/admin.js" defer></script></body></html>`;
}

export function loginPage(error = '') {
  return layout('Login', `<div class="eyebrow">${e(config.domain)}</div><h1 class="ah1">Inbox login</h1>
${error ? `<p class="err">${e(error)}</p>` : ''}
<form class="form panel narrow" method="post" action="/admin/login"><label>Password<input type="password" name="password" required autofocus autocomplete="current-password"></label>
<button class="button" type="submit">Enter</button></form>`, { authed: false });
}
