(function () {
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasIO = 'IntersectionObserver' in window;

  var yr = $('#year'); if (yr) yr.textContent = new Date().getFullYear();

  // active nav link from <body data-page>
  var page = document.body.dataset.page;
  $$('.nav-links a[data-nav]').forEach(function (a) { if (a.dataset.nav === page) a.classList.add('active'); });

  // mobile menu
  var toggle = $('#menuToggle'), links = $('#navLinks');
  function closeMenu() { links.classList.remove('open'); toggle.setAttribute('aria-expanded', 'false'); }
  if (toggle && links) {
    toggle.addEventListener('click', function () {
      toggle.setAttribute('aria-expanded', String(links.classList.toggle('open')));
    });
    links.addEventListener('click', function (e) { if (e.target.closest('a')) closeMenu(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); });
  }

  // scroll progress + back to top
  var bar = $('#progress'), top = $('#toTop');
  function onScroll() {
    var h = document.documentElement.scrollHeight - innerHeight;
    if (bar) bar.style.width = (h > 0 ? scrollY / h * 100 : 0) + '%';
    if (top) top.classList.toggle('show', scrollY > 600);
  }
  addEventListener('scroll', onScroll, { passive: true }); onScroll();
  if (top) top.addEventListener('click', function () { scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' }); });

  // reveal on scroll
  var revealEls = $$('.reveal');
  if (hasIO) {
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: .12 });
    revealEls.forEach(function (el) { io.observe(el); });
  } else revealEls.forEach(function (el) { el.classList.add('in'); });

  // counters
  var counters = $$('[data-count]');
  function renderCount(el, v) { el.innerHTML = v + '<em>' + (el.dataset.suffix || '') + '</em>'; }
  if (hasIO && !reduce) {
    var co = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        co.unobserve(e.target);
        var el = e.target, end = +el.dataset.count, t0 = performance.now();
        (function tick(t) {
          var p = Math.min((t - t0) / 1200, 1);
          renderCount(el, Math.round(end * (1 - Math.pow(1 - p, 3))));
          if (p < 1) requestAnimationFrame(tick);
        })(t0);
      });
    }, { threshold: .5 });
    counters.forEach(function (el) { renderCount(el, 0); co.observe(el); });
  } else counters.forEach(function (el) { renderCount(el, el.dataset.count); });

  // hero status + reticle parallax
  var ms = $('#missionStatus'), ps = $('#planStatus'), art = $('#artboard'), rw = $('#reticleWrap');
  var statuses = [['Plan: Adapting', 'Plan: TBD'], ['Plan: Improvising', 'Plan: Gone'], ['Plan: Abandoned', 'Plan: What plan?'], ['Plan: Full send', 'Plan: Vibes']];
  if (ms && ps && !reduce) {
    var si = 0;
    setInterval(function () { si = (si + 1) % statuses.length; ms.textContent = statuses[si][0]; ps.textContent = statuses[si][1]; }, 3200);
  }
  if (art && rw && !reduce) {
    art.addEventListener('mousemove', function (e) {
      var r = art.getBoundingClientRect();
      rw.style.transform = 'translate(' + ((e.clientX - r.left) / r.width - .5) * 24 + 'px,' + ((e.clientY - r.top) / r.height - .5) * 24 + 'px)';
    });
    art.addEventListener('mouseleave', function () { rw.style.transform = ''; });
  }

  // plan generator
  var planBtn = $('#planBtn');
  if (planBtn) {
    var verbs = ['Flank', 'Breach', 'Hold', 'Rush', 'Scout', 'Distract', 'Overwatch', 'Sneak past'];
    var targets = ['the objective', 'the loud one', 'the stairs everyone avoids', 'the building with no exits', 'the sniper nest', 'the extraction point', 'whatever that noise was'];
    var twists = ['Nobody checks the map.', 'Comms go silent immediately.', 'Someone drops the one grenade.', 'Plan B is just Plan A, louder.', 'Everyone assumes someone else has the keycard.', 'The sniper is, in fact, me.'];
    var pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
    planBtn.addEventListener('click', function () {
      $('#planOut').innerHTML = '<b>Operation ' + Math.floor(Math.random() * 900 + 100) + '</b><p>' + pick(verbs) + ' ' + pick(targets) + '. ' + pick(twists) + '</p>';
    });
  }

  // schedule: highlight today
  var today = new Date().getDay();
  $$('#sched li').forEach(function (li) { if (+li.dataset.day === today) li.classList.add('today'); });

  // video filters
  var chips = $$('.chip[data-filter]');
  chips.forEach(function (c) {
    c.addEventListener('click', function () {
      chips.forEach(function (x) { x.classList.toggle('on', x === c); x.setAttribute('aria-pressed', String(x === c)); });
      $$('.clip[data-cat]').forEach(function (clip) {
        clip.hidden = c.dataset.filter !== 'all' && clip.dataset.cat !== c.dataset.filter;
      });
    });
  });

  // outbound link tracking: counts clicks on links that leave the site (no cookies, no personal data)
  function trackOut(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || !/^https?:$/.test(a.protocol) || a.host === location.host) return;
    var data = new URLSearchParams({ url: a.href, page: location.pathname });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/click', data);
    else fetch('/api/click', { method: 'POST', body: data, keepalive: true }).catch(function () {});
  }
  document.addEventListener('click', trackOut, true);
  document.addEventListener('auxclick', trackOut, true);
  // contact form -> /api/contact (lands in the admin inbox at /admin)
  var form = $('#contactForm');
  if (form) {
    $('#formTime').value = Date.now();
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = $('#formMsg'), btn = form.querySelector('button[type=submit]');
      var d = new FormData(form);
      if (!d.get('name') || !d.get('email') || !d.get('message')) { msg.textContent = 'Name, email and message are required.'; return; }
      btn.disabled = true; msg.textContent = 'Transmitting...';
      fetch('/api/contact', { method: 'POST', body: new URLSearchParams(d), credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (j.ok) { form.reset(); $('#formTime').value = Date.now(); msg.textContent = 'Transmission received. Grey will reply by email.'; }
          else msg.textContent = j.error || 'Something went wrong.';
        })
        .catch(function () { msg.textContent = 'Could not reach the inbox. Try again, or message on YouTube/Twitch.'; })
        .then(function () { btn.disabled = false; });
    });
  }
})();
