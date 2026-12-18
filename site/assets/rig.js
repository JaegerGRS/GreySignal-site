(function () {
  var $ = function (s) { return document.querySelector(s); };
  var statusEl = $('#rigStatus');
  if (!statusEl) return;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function has(v) { return v !== undefined && v !== null && v !== ''; }

  // Windows reports drive sizes in GiB; show the familiar marketing size (e.g. 932 -> 1 TB)
  function fmtDisk(gib) {
    var gb = gib * 1.0737;
    if (gb >= 950) { var tb = Math.round(gb / 100) / 10; return (tb % 1 === 0 ? tb.toFixed(0) : tb.toFixed(1)) + ' TB'; }
    return Math.round(gb) + ' GB';
  }
  function fmtGb(gb) { return gb >= 1024 ? (gb / 1024).toFixed(1) + ' TB' : gb + ' GB'; }
  function ago(iso) {
    var s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function uptime(h) { var d = Math.floor(h / 24); return d ? d + 'd ' + Math.floor(h % 24) + 'h' : Math.floor(h) + 'h'; }
  function card(label, value, detail) {
    var c = el('article', 'rig-card');
    c.appendChild(el('small', null, label));
    c.appendChild(el('b', null, value));
    if (detail) c.appendChild(el('span', null, detail));
    return c;
  }

  // ---------- live meters ----------
  var HISTORY = 60;
  var METERS = [
    { k: 'cpuLoad', label: 'CPU load', unit: '%', max: 100, warn: 90 },
    { k: 'cpuTemp', label: 'CPU temperature', unit: '°C', max: 100, warn: 85 },
    { k: 'cpuClock', label: 'CPU clock', unit: ' MHz', max: 5500 },
    { k: 'cpuPower', label: 'CPU power', unit: ' W', max: 150 },
    { k: 'gpuLoad', label: 'GPU load', unit: '%', max: 100, warn: 95 },
    { k: 'gpuTemp', label: 'GPU temperature', unit: '°C', max: 100, warn: 83 },
    { k: 'gpuClock', label: 'GPU clock', unit: ' MHz', max: 2500 },
    { k: 'gpuPower', label: 'GPU power', unit: ' W', max: 350 },
    { k: 'gpuFan', label: 'GPU fan', unit: '%', max: 100 },
    { k: 'vram', label: 'VRAM', unit: '%', max: 100, warn: 92,
      derive: function (d) { return has(d.gpuVramUsedMb) && d.gpuVramMb ? 100 * d.gpuVramUsedMb / d.gpuVramMb : undefined; },
      text: function (v, d) { return (d.gpuVramUsedMb / 1024).toFixed(1) + ' / ' + (d.gpuVramMb / 1024).toFixed(0) + ' GB'; } },
    { k: 'ramPct', label: 'RAM in use', unit: '%', max: 100, warn: 92,
      text: function (v, d) { return has(d.ramUsedGb) ? d.ramUsedGb.toFixed(1) + ' GB · ' + Math.round(v) + '%' : Math.round(v) + '%'; } },
    { k: 'diskPct', label: 'Disk activity', unit: '%', max: 100 },
    { k: 'netDown', label: 'Download', unit: ' Mbps', dyn: 10 },
    { k: 'netUp', label: 'Upload', unit: ' Mbps', dyn: 10 }
  ];
  var rows = {};
  var live = null, liveAt = 0, staticRig = null;

  function buildRow(m) {
    var wrap = el('div', 'meter');
    var head = el('div', 'meter-head');
    var val = el('b', null, '–');
    head.appendChild(el('span', null, m.label));
    head.appendChild(val);
    var bar = el('div', 'meter-bar');
    var fill = el('i');
    bar.appendChild(fill);
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 22');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'spark');
    svg.setAttribute('aria-hidden', 'true');
    var line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.appendChild(line);
    wrap.appendChild(head); wrap.appendChild(bar); wrap.appendChild(svg);
    $('#rigLive').appendChild(wrap);
    return { m: m, val: val, fill: fill, line: line, hist: [] };
  }

  function fmtVal(m, v) {
    if (m.unit === ' Mbps') return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' Mbps';
    return Math.round(v) + m.unit;
  }

  function updateMeters(d) {
    METERS.forEach(function (m) {
      var v = m.derive ? m.derive(d) : d[m.k];
      if (!has(v)) return;
      var r = rows[m.k] || (rows[m.k] = buildRow(m));
      r.hist.push(v);
      if (r.hist.length > HISTORY) r.hist.shift();
      var max = m.max || Math.max(m.dyn, Math.max.apply(null, r.hist) * 1.15);
      var pct = Math.max(1, Math.min(100, 100 * v / max));
      r.fill.style.width = pct + '%';
      r.fill.className = m.warn && v >= m.warn ? 'hot' : '';
      r.val.textContent = m.text ? m.text(v, d) : fmtVal(m, v);
      var offset = 100 - 100 * (r.hist.length - 1) / (HISTORY - 1);
      var pts = r.hist.map(function (h, i) {
        var x = r.hist.length > 1 ? 100 * i / (HISTORY - 1) + offset : 100;
        return x.toFixed(1) + ',' + (21 - Math.max(0, Math.min(1, h / max)) * 20).toFixed(1);
      }).join(' ');
      r.line.setAttribute('points', pts);
    });
    $('#rigLiveWrap').hidden = !Object.keys(rows).length;
  }

  function isLive() { return live && Date.now() - liveAt < 10000; }

  function setStatus() {
    var online = staticRig && Date.now() - Date.parse(staticRig.updated) < 15 * 60 * 1000;
    if (isLive()) {
      statusEl.className = 'rig-status on live';
      statusEl.textContent = 'LIVE · streaming from my PC';
    } else if (online) {
      statusEl.className = 'rig-status on';
      statusEl.textContent = 'PC online · updated ' + ago(staticRig.updated);
    } else if (staticRig) {
      statusEl.className = 'rig-status off';
      statusEl.textContent = 'PC offline · last seen ' + ago(staticRig.updated);
    } else {
      statusEl.className = 'rig-status off';
      statusEl.textContent = 'Specs not published yet';
    }
    var h = $('#rigLiveHint');
    if (h) h.textContent = isLive() ? 'Updating in real time.' : 'Showing the last reading. Live values return when the PC is on.';
  }

  // ---------- static specs ----------
  function render(r) {
    staticRig = r;
    var g = (r.gpus && r.gpus[0]) || null;
    var cards = $('#rigCards'); clear(cards);
    var cpu = r.cpu || {}, ram = r.ram || {}, st = r.storage || {}, dp = r.display || {}, bd = r.board || {}, os = r.os || {};
    if (cpu.name) cards.appendChild(card('Processor', cpu.name, [cpu.cores && cpu.cores + ' cores', cpu.threads && cpu.threads + ' threads', cpu.baseMhz && (cpu.baseMhz / 1000).toFixed(1) + ' GHz base'].filter(Boolean).join(' · ')));
    if (g) cards.appendChild(card('Graphics', g.name, [g.vramMb && Math.round(g.vramMb / 1024) + ' GB VRAM', g.driver && 'driver ' + g.driver].filter(Boolean).join(' · ')));
    if (ram.totalGb) cards.appendChild(card('Memory', ram.totalGb + ' GB ' + (ram.type || ''), [ram.modules > 1 && ram.modules + ' × ' + Math.round(ram.totalGb / ram.modules) + ' GB', ram.speedMhz && ram.speedMhz + ' MHz', ram.brand].filter(Boolean).join(' · ')));
    if (st.totalGb) {
      var used = st.volumeGb ? Math.round(100 * st.usedGb / st.volumeGb) : null;
      cards.appendChild(card('Storage', fmtDisk(st.totalGb) + ' total', [(st.drives || []).reduce(function (a, d) { return a + (d.count || 1); }, 0) + ' drives', used !== null && fmtGb(st.usedGb) + ' used (' + used + '%)'].filter(Boolean).join(' · ')));
    }
    if (dp.monitors && dp.monitors.length) cards.appendChild(card('Display', dp.monitors.join(' + '), dp.width ? dp.width + '×' + dp.height + (dp.refreshHz ? ' @ ' + dp.refreshHz + ' Hz' : '') : ''));
    if (bd.model) cards.appendChild(card('Motherboard', [bd.maker, bd.model].filter(Boolean).join(' '), bd.bios ? 'BIOS ' + bd.bios : ''));
    if (os.name) cards.appendChild(card('System', os.name, [os.build && 'Build ' + os.build, has(os.uptimeHours) && 'up ' + uptime(os.uptimeHours)].filter(Boolean).join(' · ')));

    // before any live sample arrives, show the load values from the last reading
    if (!live && !Object.keys(rows).length && Date.now() - Date.parse(r.updated) < 15 * 60 * 1000) {
      var seed = {};
      if (has(cpu.loadPct)) seed.cpuLoad = cpu.loadPct;
      if (g) { seed.gpuLoad = g.loadPct; seed.gpuTemp = g.tempC; seed.gpuVramUsedMb = g.vramUsedMb; seed.gpuVramMb = g.vramMb; seed.gpuClock = g.coreMhz; }
      if (has(ram.usedPct)) seed.ramPct = ram.usedPct;
      updateMeters(seed);
    }

    var dl = $('#rigDrives'); clear(dl);
    (st.drives || []).forEach(function (d) {
      var li = el('li');
      li.appendChild(el('span', 'dn', (d.count > 1 ? d.count + ' × ' : '') + d.model));
      li.appendChild(el('span', 'dt', [d.type, d.bus].filter(Boolean).join(' · ')));
      li.appendChild(el('b', null, fmtDisk(d.sizeGb)));
      dl.appendChild(li);
    });
    $('#rigDrivesWrap').hidden = !dl.firstChild;

    var gear = $('#rigGear'); clear(gear);
    Object.keys(r.gear || {}).forEach(function (k) {
      var li = el('li');
      li.appendChild(el('span', 'dt', k));
      li.appendChild(el('b', null, r.gear[k]));
      gear.appendChild(li);
    });
    $('#rigGearWrap').hidden = !gear.firstChild;
    setStatus();
  }

  function loadStatic() {
    fetch('/api/rig.json', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('none'); return r.json(); })
      .then(function (r) { if (!r || r.published === false || !r.updated) throw new Error('none'); render(r); })
      .catch(setStatus);
  }

  // ---------- real-time stream ----------
  function connect() {
    if (!window.EventSource) return;
    var es = new EventSource('/api/rig/stream');
    es.addEventListener('live', function (e) {
      var d;
      try { d = JSON.parse(e.data); } catch (x) { return; }
      if (d.age > 10) return; // an old sample replayed on connect is not "live"
      live = d;
      liveAt = Date.now();
      updateMeters(live);
      setStatus();
    });
    es.addEventListener('tick', function (e) {
      try {
        var t = JSON.parse(e.data);
        if (t.age === null || t.age > 10) { live = null; liveAt = 0; }
      } catch (x) { /* ignore */ }
      setStatus();
    });
  }

  loadStatic();
  connect();
  setInterval(setStatus, 3000);
  setInterval(function () { if (!document.hidden) loadStatic(); }, 120000);
})();
