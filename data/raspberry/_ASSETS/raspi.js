// raspi.js - the Raspberry library's shared front end (window.Raspi).
//
// ONE feed per machine: every tile and page that shows a machine subscribes to
// the same poll of raspberry/stats (3 s), so four tiles cost one request, not
// four. A feed stops by itself when its last subscriber's element leaves the
// page, and waits while the tab is hidden.
//
//   Raspi.watch(el, peer, fn)        fn(stats | null, errorText) on every sample
//   Raspi.gauge(host, title)         -> { set({p, num, unit, sub, level}) }
//   Raspi.tile(el, metric, opts)     a whole dashboard tile: cpu | memory | disk | temperature
//   Raspi.metrics / fmtKb / fmtUptime
//
// peer is a peer uuid, or empty / 'local' for this machine. A peer that still
// runs the old library (no stats command) is read through its old info command.
// Everything a machine reports is drawn with textContent, never as markup.
(function(){
  if (window.Raspi) return;
  var NS = 'http://www.w3.org/2000/svg';
  var PERIOD = 3000;
  var STALL = 15000;
  var feeds = {};

  var CSS = ''
    + '.raspi-gauge{position:relative;width:100%;aspect-ratio:1;color:var(--text,#d8dee6);font-family:var(--sans,system-ui,sans-serif);user-select:none}'
    + '.raspi-gauge svg{position:absolute;inset:0;width:100%;height:100%}'
    + '.raspi-gauge circle{fill:none;stroke-width:9;stroke-linecap:round;transform:rotate(135deg);transform-origin:60px 60px}'
    + '.raspi-g-track{stroke:var(--line,#333b44)}'
    + '.raspi-g-val{stroke:var(--good,#4fae6e);transition:stroke-dasharray .6s ease,stroke .3s}'
    + '.raspi-gauge.warn .raspi-g-val{stroke:var(--accent,#f0a63c)}'
    + '.raspi-gauge.bad .raspi-g-val{stroke:var(--danger,#c15a5a)}'
    + '.raspi-g-mid{position:absolute;left:0;right:0;top:27%;text-align:center;line-height:1}'
    + '.raspi-g-num{font-size:30px;font-weight:500;letter-spacing:-.02em}'
    + '.raspi-g-unit{font-size:13px;color:var(--text-dim,#8a94a0);margin-left:1px}'
    + '.raspi-g-sub{margin-top:6px;font-size:11px;color:var(--text-dim,#8a94a0);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 22%}'
    + '.raspi-g-title{position:absolute;left:0;right:0;bottom:4%;text-align:center;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 18%}'
    + '.raspi-gauge.nodata .raspi-g-num{color:var(--text-dim,#8a94a0)}';

  function style(){
    if (document.getElementById('raspi-style')) return;
    var s = document.createElement('style');
    s.id = 'raspi-style';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function num(v){ var n = Number(v); return isFinite(n) ? n : 0; }

  function fmtKb(kb){
    var v = num(kb), u = ['KB', 'MB', 'GB', 'TB', 'PB'], i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (v >= 100 || i == 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i];
  }

  function fmtUptime(s){
    s = Math.max(0, Math.floor(num(s)));
    var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    if (d > 0) return d + ' d ' + h + ' h';
    if (h > 0) return h + ' h ' + m + ' min';
    return m + ' min';
  }

  function level(p, warn, bad){ return p >= bad ? 'bad' : p >= warn ? 'warn' : ''; }

  // The old library's info answer, reshaped as stats.
  function adapt(info){
    var t = info.temp || {};
    var c = info.cpu || {};
    var disks = [];
    (info.disks || []).forEach(function(d){
      if (!d || !d.Filesystem || !d.Mounted) return;
      var total = num(d['1K-blocks']);
      if (total <= 0 || /tmpfs|^overlay$|^efivarfs$/.test(d.Filesystem)) return;
      disks.push({ fs: String(d.Filesystem), type: '', mount: String(d.Mounted), total_kb: total, used_kb: num(d.Used), avail_kb: num(d.Available) });
    });
    var sys = info.system && info.system != 'UNKNOWN DEVICE' ? String(info.system).replace(/\u0000/g, '') : '';
    return {
      legacy: true, model: sys, is_pi: sys.indexOf('Raspberry Pi') != -1, arch: info.arch || '', os: info.os || {},
      cpu: { count: num(c.count), usage: num(c.usage), cores: [], load: [] },
      memory: info.memory || {},
      temp: typeof t.temp_c == 'number' ? { c: t.temp_c, f: t.temp_f } : {},
      disks: disks
    };
  }

  function errText(r){
    var m = r && r.msg ? String(r.msg) : '';
    if (!m && r && r.data && r.data.msg) m = String(r.data.msg);
    if (m.indexOf('UNAUTHORIZED') == 0) return 'Not allowed';
    if (m.indexOf('Unknown command') == 0) return 'Not installed there';
    return m ? m : 'No reply';
  }

  function poll(f){
    f.timer = null;
    f.subs = f.subs.filter(function(s){ return s.el.isConnected; });
    if (f.subs.length == 0) { delete feeds[f.key]; return; }
    function again(ms){ if (f.timer) clearTimeout(f.timer); f.timer = setTimeout(function(){ poll(f); }, ms); }
    if (document.hidden) { again(PERIOD); return; }
    if (f.busy && Date.now() - f.busy < STALL) { again(1000); return; }
    var gen = ++f.gen;
    f.busy = Date.now();
    var base = f.peer ? '../peer/remote/' + f.peer + '/raspberry/' : '../raspberry/';
    json(base + f.mode, null, function(r){
      if (gen != f.gen) return;   // a reply that arrived after its poll was given up on
      f.busy = 0;
      var d = r && r.status == 'ok' && r.data && typeof r.data == 'object' && r.data.status != 'err' ? r.data : null;
      if (d && f.mode == 'info') d = adapt(d);
      if (!d) {
        // never answered stats: this may be a machine on the old library
        if (f.mode == 'stats' && !f.ok) { f.mode = 'info'; again(0); return; }
        if (f.mode == 'info') f.mode = 'stats';
        f.last = null;
        f.err = errText(r);
      }
      else { f.ok = true; f.last = d; f.err = null; }
      f.subs.forEach(function(s){
        if (!s.el.isConnected) return;
        try { s.fn(f.last, f.err); } catch (x) { console.error(x); }
      });
      again(PERIOD);
    });
    // a peer that went away never answers: look again after the stall window
    again(STALL + 500);
  }

  function watch(el, peer, fn){
    var p = peer && peer != 'local' ? String(peer) : '';
    var key = p || 'local';
    var f = feeds[key];
    if (!f) f = feeds[key] = { key: key, peer: p, subs: [], last: null, err: null, timer: null, busy: 0, gen: 0, mode: 'stats', ok: false };
    f.subs.push({ el: el, fn: fn });
    if (f.last) fn(f.last, null);
    if (!f.timer && !f.busy) poll(f);
    return f;
  }

  // A 270-degree arc. set() takes {p: 0..1 or null, num, unit, sub, level}.
  function gauge(host, title){
    style();
    host.textContent = '';
    var box = document.createElement('div');
    box.className = 'raspi-gauge nodata';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    svg.setAttribute('aria-hidden', 'true');
    var R = 46, C = 2 * Math.PI * R, ARC = C * 0.75;
    function ring(cls, len){
      var c = document.createElementNS(NS, 'circle');
      c.setAttribute('class', cls);
      c.setAttribute('cx', '60'); c.setAttribute('cy', '60'); c.setAttribute('r', String(R));
      c.setAttribute('stroke-dasharray', len + ' ' + C);
      svg.appendChild(c);
      return c;
    }
    ring('raspi-g-track', ARC);
    var val = ring('raspi-g-val', 0);
    val.style.visibility = 'hidden';
    var mid = document.createElement('div');
    mid.className = 'raspi-g-mid';
    var n = document.createElement('span'); n.className = 'raspi-g-num'; n.textContent = '--';
    var u = document.createElement('span'); u.className = 'raspi-g-unit';
    var sub = document.createElement('div'); sub.className = 'raspi-g-sub';
    mid.appendChild(n); mid.appendChild(u); mid.appendChild(sub);
    var t = document.createElement('div'); t.className = 'raspi-g-title'; t.textContent = title || '';
    box.appendChild(svg); box.appendChild(mid); box.appendChild(t);
    host.appendChild(box);
    box.setAttribute('role', 'img');
    return {
      el: box,
      set: function(m){
        m = m || {};
        var has = typeof m.p == 'number' && isFinite(m.p);
        var p = has ? Math.min(1, Math.max(0, m.p)) : 0;
        // a round line cap paints a dot even at zero length: hide the arc then
        val.style.visibility = p > 0.004 ? 'visible' : 'hidden';
        val.setAttribute('stroke-dasharray', (ARC * p) + ' ' + C);
        box.className = 'raspi-gauge' + (has ? '' : ' nodata') + (m.level ? ' ' + m.level : '');
        n.textContent = m.num != null && m.num !== '' ? String(m.num) : '--';
        u.textContent = has && m.unit ? String(m.unit) : '';
        sub.textContent = m.sub ? String(m.sub) : '';
        sub.title = sub.textContent;
        box.setAttribute('aria-label', (title || '') + ': ' + n.textContent + u.textContent + (m.sub ? ', ' + m.sub : ''));
      }
    };
  }

  var fahrenheit = /^en-US/i.test(navigator.language || '');

  var metrics = {
    cpu: function(s){
      var c = s.cpu || {};
      if (typeof c.usage != 'number') return null;
      return { p: c.usage, num: (c.usage * 100).toFixed(0), unit: '%', sub: c.count ? c.count + ' cores' : '', level: level(c.usage, 0.75, 0.92) };
    },
    memory: function(s){
      var m = s.memory || {};
      var total = num(m.MemTotal);
      if (total <= 0) return null;
      var used = total - num(m.MemAvailable != null ? m.MemAvailable : m.MemFree);
      var p = used / total;
      return { p: p, num: (p * 100).toFixed(0), unit: '%', sub: fmtKb(used) + ' / ' + fmtKb(total), level: level(p, 0.8, 0.93) };
    },
    disk: function(s, o){
      var want = o && o.disk ? String(o.disk) : '/';
      var list = s.disks || [];
      var d = null;
      list.forEach(function(x){ if (x.mount == want) d = x; });
      if (!d) d = list[0];
      if (!d) return null;
      var room = num(d.used_kb) + num(d.avail_kb);
      if (room <= 0) return null;
      var p = num(d.used_kb) / room;
      return { p: p, num: (p * 100).toFixed(0), unit: '%', sub: fmtKb(d.avail_kb) + ' free', level: level(p, 0.85, 0.95) };
    },
    temperature: function(s, o){
      var t = s.temp || {};
      if (typeof t.c != 'number') return null;
      var f = o && o.units ? String(o.units).toLowerCase() == 'f' : fahrenheit;
      var other = f ? t.c.toFixed(1) + ' \u00b0C' : (t.c * 9 / 5 + 32).toFixed(0) + ' \u00b0F';
      // the arc runs 20-90 C; a Pi starts throttling at 80 C (soft limit 60 C on some models)
      return { p: (t.c - 20) / 70, num: f ? (t.c * 9 / 5 + 32).toFixed(0) : t.c.toFixed(1), unit: f ? '\u00b0F' : '\u00b0C', sub: other, level: t.c >= 80 ? 'bad' : t.c >= 70 ? 'warn' : '' };
    }
  };

  var titles = { cpu: 'CPU Used', memory: 'Memory Used', disk: 'Disk Used', temperature: 'CPU Temp' };

  function tile(el, metric, opts){
    opts = opts || {};
    var g = gauge(el, opts.title ? String(opts.title) : titles[metric]);
    watch(el, opts.peer, function(s, err){
      var m = s ? metrics[metric](s, opts) : null;
      if (m) g.set(m);
      else g.set({ p: null, num: s ? 'n/a' : '--', sub: s ? '' : (err || '') });
    });
    return g;
  }

  window.Raspi = { v: 1, watch: watch, gauge: gauge, tile: tile, metrics: metrics, fmtKb: fmtKb, fmtUptime: fmtUptime, feeds: feeds };
})();
