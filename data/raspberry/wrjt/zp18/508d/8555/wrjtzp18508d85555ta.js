var me = this;
var ME = document.getElementById(me.UUID);

// The page shows THIS machine, or a connected peer with ?peer=<uuid>. It is
// one more subscriber of the library's shared feed (raspberry/_ASSETS/raspi.js):
// the four gauges and the cards below all draw from the same 3-second sample.
// Everything a machine reports is written with textContent, never as markup.
var peer = new URLSearchParams(location.search).get('peer') || '';
var hist = [];        // CPU load, one point per sample
var HIST = 100;       // five minutes at 3 s

me.ready = function(){
  if (window.Raspi) return start();
  var s = document.getElementById('raspi-js');
  if (!s) {
    s = document.createElement('script');
    s.id = 'raspi-js';
    s.src = '../app/asset/raspberry/raspi.js?v=1';
    document.head.appendChild(s);
  }
  s.addEventListener('load', start);
};

function q(sel){ return ME.querySelector(sel); }

function el(tag, cls, text){
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function start(){
  var R = window.Raspi;
  ME.querySelectorAll('.rpi-dial').forEach(function(d){
    R.tile(d, d.dataset.metric, { peer: peer });
  });
  R.watch(q('.rpi'), peer, render);
}

// rows: [[label, value], ...]; a row with no value is left out
function kv(dl, rows){
  dl.textContent = '';
  rows.forEach(function(r){
    if (r[1] == null || r[1] === '') return;
    dl.appendChild(el('dt', '', r[0]));
    dl.appendChild(el('dd', '', String(r[1])));
  });
}

function bar(p, warn, bad){
  var b = el('div', 'rpi-bar' + (p >= bad ? ' bad' : p >= warn ? ' warn' : ''));
  var i = document.createElement('i');
  i.style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%';
  b.appendChild(i);
  return b;
}

function render(s, err){
  var R = window.Raspi;
  var state = q('.rpi-state');
  if (!s) {
    state.className = 'rpi-state down';
    state.textContent = 'No data: ' + (err || 'no reply');
    return;
  }
  state.className = 'rpi-state live';
  state.textContent = 'Live';

  var model = s.model || 'Not a Raspberry Pi';
  q('.rpi-model').textContent = model;
  q('.rpi-host').textContent = (s.hostname || '') + (peer ? (s.hostname ? ' · ' : '') + 'remote peer' : '');
  document.title = (s.hostname ? s.hostname + ' · ' : '') + model;

  var note = q('.rpi-note');
  var words = '';
  if (s.legacy) words = 'This peer runs an older Raspberry library, so per-core load, fan speed and the power flags are missing. Update the library there to see them.';
  else if (!s.is_pi) words = "This machine doesn't identify itself as a Raspberry Pi. The readings come from Linux itself, so they still work; the Pi's power flags don't apply.";
  note.textContent = words;
  note.hidden = !words;

  // --- System
  var os = s.os || {};
  var m = s.memory || {};
  var osname = os.PRETTY_NAME || [os.NAME, os.VERSION_ID].filter(Boolean).join(' ');
  kv(q('.rpi-system'), [
    ['OS', osname],
    ['Kernel', s.kernel],
    ['Architecture', s.arch],
    ['Memory', m.MemTotal ? R.fmtKb(m.MemTotal) : ''],
    ['Swap', m.SwapTotal > 0 ? R.fmtKb(m.SwapTotal - (m.SwapFree || 0)) + ' of ' + R.fmtKb(m.SwapTotal) + ' used' : (m.SwapTotal === 0 ? 'none' : '')],
    ['Uptime', s.uptime_s != null ? R.fmtUptime(s.uptime_s) : '']
  ]);

  // --- Processor
  var c = s.cpu || {};
  if (typeof c.usage == 'number') {
    hist.push(c.usage);
    if (hist.length > HIST) hist.shift();
    var pts = hist.map(function(v, i){
      var x = hist.length == 1 ? 300 : (300 - (hist.length - 1 - i) * (300 / (HIST - 1)));
      return x.toFixed(1) + ',' + (58 - Math.max(0, Math.min(1, v)) * 56).toFixed(1);
    });
    // one sample draws as a short flat line, not an invisible point
    if (pts.length == 1) pts.unshift('297.0,' + pts[0].split(',')[1]);
    q('.rpi-spark polyline').setAttribute('points', pts.join(' '));
  }
  var cores = q('.rpi-cores');
  cores.textContent = '';
  (c.cores || []).forEach(function(u, i){
    cores.appendChild(el('span', '', 'Core ' + i));
    cores.appendChild(bar(u, 0.75, 0.92));
    cores.appendChild(el('span', 'rpi-pct', (u * 100).toFixed(0) + '%'));
  });
  kv(q('.rpi-cpu'), [
    ['Cores', c.count || ''],
    ['Load average', (c.load || []).length ? c.load.map(function(x){ return Number(x).toFixed(2); }).join(' · ') : ''],
    ['Clock', c.freq_mhz ? c.freq_mhz + ' MHz' : '']
  ]);

  // --- Health: the firmware's flags (bit set now / set at some point since boot)
  var flags = q('.rpi-flags');
  flags.textContent = '';
  var t = s.throttled;
  if (t) {
    [['Under-voltage', 'under_voltage'], ['Clock capped', 'freq_capped'], ['Throttled', 'throttled'], ['Soft temperature limit', 'soft_temp_limit']].forEach(function(f){
      var row = el('div', 'rpi-flag');
      row.appendChild(el('span', '', f[0]));
      var now = t[f[1]] === true, past = t[f[1] + '_occurred'] === true;
      row.appendChild(el('span', 'rpi-pill' + (now ? ' now' : past ? ' past' : ''), now ? 'Now' : past ? 'Since boot' : 'OK'));
      flags.appendChild(row);
    });
  }
  else if (s.is_pi && !s.legacy) flags.appendChild(el('div', 'rpi-empty', "The power flags couldn't be read (vcgencmd isn't available to Newbound on this machine)."));
  var temp = s.temp || {};
  var fan = s.fan;
  kv(q('.rpi-health'), [
    ['Temperature', typeof temp.c == 'number' ? temp.c.toFixed(1) + ' °C / ' + (temp.c * 9 / 5 + 32).toFixed(1) + ' °F' : 'not reported'],
    ['Sensor', temp.source],
    ['Fan', fan ? fan.rpm + ' rpm' + (fan.pwm != null ? ' · ' + Math.round(fan.pwm / 255 * 100) + '% drive' : '') : '']
  ]);

  // --- Storage
  var disks = q('.rpi-disks');
  disks.textContent = '';
  (s.disks || []).forEach(function(d){
    var room = Number(d.used_kb) + Number(d.avail_kb);
    var p = room > 0 ? Number(d.used_kb) / room : 0;
    var box = el('div', 'rpi-disk');
    var top = el('div', 'rpi-disk-top');
    top.appendChild(el('span', 'rpi-mount', d.mount));
    top.appendChild(el('span', 'rpi-use', (p * 100).toFixed(0) + '% used'));
    box.appendChild(top);
    box.appendChild(bar(p, 0.85, 0.95));
    box.appendChild(el('div', 'rpi-disk-sub', R.fmtKb(d.avail_kb) + ' free of ' + R.fmtKb(d.total_kb) + ' · ' + d.fs + (d.type ? ' (' + d.type + ')' : '')));
    disks.appendChild(box);
  });
  if (!disks.firstChild) disks.appendChild(el('div', 'rpi-empty', 'No filesystems reported.'));
}
