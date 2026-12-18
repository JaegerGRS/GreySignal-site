document.querySelectorAll('form[data-confirm]').forEach(function (f) {
  f.addEventListener('submit', function (e) {
    if (!confirm(f.dataset.confirm)) e.preventDefault();
  });
});

// keep the unread badge and tab title fresh
var base = document.title;
function poll() {
  fetch('/admin/api/unread', { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j) return;
      var b = document.getElementById('unreadBadge');
      if (b) { b.textContent = j.unread; b.hidden = !j.unread; }
      document.title = (j.unread ? '(' + j.unread + ') ' : '') + base;
    })
    .catch(function () {});
}
if (document.getElementById('unreadBadge')) setInterval(poll, 30000);
