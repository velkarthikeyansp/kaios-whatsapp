/*
 * Wabi for KaiOS: core helpers, daemon connection, name cache, settings.
 *
 * Strict ES5 (Gecko 48): no arrow functions, classes, template strings,
 * let/const, async/await or modules. tools/check.sh enforces this.
 *
 * Wire protocol over the daemon's web bridge (config.js gives OXZ_URL/OXZ_TOKEN):
 *   request  {"id":N,"action":"<snake_case>","params":{...}}
 *   reply    {"id":N,"status":"ok","type":"<kind>","data":{...}}
 *            {"id":N,"status":"error","code":"...","message":"..."}
 *   event    {"event":"<kind>","data":{...}}   (hello with session_events)
 */
var Z = window.Z = {};

(function () {
  'use strict';

  // ---------------------------------------------------------------- helpers
  Z.el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // Line icons on a 24x24 grid, drawn in the text colour (.svg in style.css).
  var ICONS = {
    pin: 'M8 3h8M10 3v6l-4 5h12l-4-5V3M12 14v7',
    mute: 'M3 9v6h4l6 5V4L7 9zM17 9l5 6M22 9l-5 6',
    mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v4',
    smile: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM8 9v1M16 9v1M7 14c2 4 8 4 10 0',
    photo: 'M3 7h4l2-3h6l2 3h4v13H3zM12 9.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z',
    video: 'M2 6h13v12H2zM15 11l7-4v10l-7-4',
    file: 'M5 2h9l5 5v15H5zM14 2v5h5M8 13h8M8 17h8',
    music: 'M9 18V5l11-2v13M6 15.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM17 13.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    place: 'M12 22c-5-6-7-9-7-13a7 7 0 0 1 14 0c0 4-2 7-7 13zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
    person: 'M12 3a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM3 21c1-8 17-8 18 0',
    poll: 'M5 21V11M12 21V3M19 21v-7'
  };
  Z.icon = function (name) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
    s.setAttribute('class', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    p.setAttribute('d', ICONS[name]);
    s.appendChild(p);
    return s;
  };

  // Delivery ticks, drawn the way Signal does: one ring with a check (sent), two
  // rings (delivered), two filled rings (read), a dashed ring (sending).
  // 16 units are one ring; the second one covers part of the first.
  var ONE = 'M8 1a7 7 0 1 0 0 14A7 7 0 1 0 8 1z', CHECK = 'M4.9 8.3l2.1 2.1 4-4.6';
  var LEFT = 'M11.75 2.1A7 7 0 1 0 11.75 13.9', TWO = 'M18 1a7 7 0 1 0 0 14A7 7 0 1 0 18 1z';
  var CHECKS = 'M3.9 8.3l2 2 3.2-3.9M14.9 8.3l2.1 2.1 4-4.6';
  var TICKS = {
    pending: [16, ['ring dash', ONE]],
    failed: [16, ['ring', ONE], ['ring', 'M8 4.5v4M8 11v.3']],
    sent: [16, ['ring', ONE], ['ring', CHECK]],
    delivered: [26, ['ring', LEFT], ['ring', TWO], ['ring', CHECKS]],
    read: [26, ['disc', LEFT + 'A8.6 8.6 0 0 1 11.75 2.1z'], ['disc', TWO], ['cut', CHECKS]]
  };
  TICKS.played = TICKS.read;
  Z.tick = function (status) {
    var d = TICKS[status], ns = 'http://www.w3.org/2000/svg';
    if (!d) return document.createTextNode('');
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('class', 'tick ' + status + (d[0] > 16 ? ' two' : ''));
    s.setAttribute('viewBox', '0 0 ' + d[0] + ' 16');
    d.slice(1).forEach(function (x) {
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('class', x[0]);
      p.setAttribute('d', x[1]);
      s.appendChild(p);
    });
    return s;
  };

  Z.clip = function (s, n) {
    s = s == null ? '' : String(s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  };

  // One line, for previews.
  Z.line = function (s, n) {
    return Z.clip(String(s == null ? '' : s).replace(/\s+/g, ' '), n || 90);
  };

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  Z.hm = function (ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  };

  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function dayStart(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }

  // Short "when" for lists: 14:05, Yesterday, Mon, 3 Feb.
  Z.when = function (ms) {
    if (!ms) return '';
    var today = dayStart(Date.now()), day = dayStart(ms);
    if (day === today) return Z.hm(ms);
    if (day === today - 864e5) return 'Yesterday';
    if (today - day < 6 * 864e5) return DAYS[new Date(ms).getDay()];
    var d = new Date(ms);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] +
      (d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '');
  };

  // Day label for separators inside a chat.
  Z.day = function (ms) {
    var today = dayStart(Date.now()), day = dayStart(ms);
    if (day === today) return 'Today';
    if (day === today - 864e5) return 'Yesterday';
    var d = new Date(ms);
    return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  };
  Z.dayStart = dayStart;

  Z.full = function (ms) { return ms ? Z.day(ms) + ' ' + Z.hm(ms) : ''; };

  // "919876543210@s.whatsapp.net" -> "+919876543210"; an @lid id -> its number
  // when known (phones, below), else the user part, like others.
  Z.jidUser = function (jid) {
    jid = String(jid || '');
    var at = jid.indexOf('@'), user = at < 0 ? jid : jid.slice(0, at);
    var colon = user.indexOf(':');
    if (colon >= 0) user = user.slice(0, colon);
    return /@s\.whatsapp\.net$/.test(jid) ? '+' + user : isLid(jid) && phones[user + '@lid'] || user;
  };

  // "+91…", or '' when not known. The digits of an @lid id are not a number.
  Z.phoneOf = function (jid) {
    jid = Z.bareJid(jid);
    return /@s\.whatsapp\.net$/.test(jid) ? Z.jidUser(jid) : isLid(jid) ? phones[jid] || '' : '';
  };

  function isLid(jid) { return /@lid$/.test(jid || ''); }

  Z.isGroupJid = function (jid) { return /@g\.us$/.test(jid || ''); };

  // Strip the device part (":52") so own-jid comparisons work.
  Z.bareJid = function (jid) {
    return String(jid || '').replace(/:\d+@/, '@');
  };

  Z.digits = function (s) { return String(s || '').replace(/[^0-9]/g, ''); };

  Z.bytes = function (n) {
    if (n == null) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  };

  Z.each = function (obj, fn) { for (var k in obj) if (obj.hasOwnProperty(k)) fn(k, obj[k]); };

  // ---------------------------------------------------------------- storage
  Z.load = function (key, fallback) {
    try {
      var v = localStorage.getItem('oxz.' + key);
      return v == null ? fallback : JSON.parse(v);
    } catch (e) { return fallback; }
  };
  Z.save = function (key, value) {
    try { localStorage.setItem('oxz.' + key, JSON.stringify(value)); } catch (e) { /* full */ }
  };

  // Most chats go by an @lid id. The daemon's contact lookup does not follow it
  // to the number, but every get_profile answer carries both: remember them.
  var phones = Z.load('phones', {}), phoneOrder = Object.keys(phones), PHONES_MAX = 600;
  function learnPhone(lid, pn) {
    lid = Z.bareJid(lid);
    if (!isLid(lid) || !/^\d+(:\d+)?@s\.whatsapp\.net$/.test(pn || '')) return;
    var n = Z.jidUser(pn);
    if (phones[lid] === n) return;
    if (!phones[lid]) phoneOrder.push(lid);
    while (phoneOrder.length > PHONES_MAX) delete phones[phoneOrder.shift()];
    phones[lid] = n;
    Z.save('phones', phones);
    Z.emit('phone', lid);
  }

  // WhatsApp refuses for a while after too many lookups (429).
  Z.rateLimited = function (err) { return /rate-overlimit|code=429/.test(err && err.message || ''); };

  var DEFAULTS = {
    notify: true,        // notifications while the app is in the background
    bgCheck: 15,         // minutes between checks while closed; 0 = off
    online: true,        // appear online while the app is open
    typing: true,        // send "typing…" to the other side
    readReceipts: true,  // mark chats read when opened
    font: 'normal',      // small | normal | large
    theme: 'light',      // light | dark
    photos: true,        // profile photos in lists and info pages
    autoPhotos: true,    // fetch photos under 1 MB in chats without asking
    keepAwake: true      // instant notifications: stay running, hidden (oxz-wake keeps the link up)
  };
  Z.settings = Z.load('settings', {});
  Z.each(DEFAULTS, function (k, v) { if (!(k in Z.settings)) Z.settings[k] = v; });
  // v2: background checks became on by default (15 min) for notifications.
  if (!Z.settings.v || Z.settings.v < 2) {
    if (!Z.settings.bgCheck) Z.settings.bgCheck = 15;
  }
  // v3: photos in chats load by themselves (as in the redesign).
  if (!Z.settings.v || Z.settings.v < 3) {
    Z.settings.autoPhotos = true;
    Z.settings.v = 3;
    Z.save('settings', Z.settings);
  }
  // v4: instant notifications became the default; oxz-wake made them cheap.
  if (Z.settings.v < 4) {
    Z.settings.keepAwake = true;
    Z.settings.v = 4;
    Z.save('settings', Z.settings);
  }
  Z.setSetting = function (k, v) { Z.settings[k] = v; Z.save('settings', Z.settings); };

  // ---------------------------------------------------------------- log ring
  var logLines = [];
  Z.log = function (dir, text) {
    logLines.push(Z.hm(Date.now()) + ' ' + dir + ' ' + Z.clip(text, 220));
    if (logLines.length > 60) logLines.shift();
  };
  Z.logText = function () { return logLines.join('\n'); };

  // ---------------------------------------------------------------- events
  var handlers = {};
  Z.on = function (kind, fn) { (handlers[kind] = handlers[kind] || []).push(fn); };
  Z.off = function (kind, fn) {
    var list = handlers[kind] || [];
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
  Z.emit = function (kind, data) {
    var list = (handlers[kind] || []).slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { Z.log('!!', kind + ': ' + e); }
    }
  };

  // ---------------------------------------------------------------- daemon link
  var net = Z.net = { ready: false, status: null };
  var ws = null, nextId = 1, pending = {}, retryTimer = null, retryDelay = 1000;

  // The daemon's account this app uses, when it has to be named. Linking again
  // after a logout makes a second account beside the old one, and until it is
  // linked the daemon refuses a connection that does not say which it wants.
  // Saved, so closing the app halfway through linking does not lose it.
  var wanted = Z.load('account', 0), misses = 0;
  net.useAccount = function (id) {
    wanted = id || 0;
    misses = 0;
    Z.save('account', wanted);
  };

  // The daemon refused the hello. Pick the right account for the next try.
  function refused(err, sock) {
    var msg = String(err.message || '');
    function again() { try { sock.close(); } catch (e) { /* onclose retries */ } }
    if (wanted && /unavailable/.test(msg)) {
      // Gone, or only restarting: give it a few tries before letting go.
      if (++misses >= 3) net.useAccount(0);
      return again();
    }
    if (!/multiple local accounts/.test(msg)) return again();
    net.control({ request: 'list_accounts' }, function (e, m) {
      // The newest account (highest id) is the one being linked.
      var ids = (!e && m.snapshot && m.snapshot.accounts || []).map(function (a) { return a.id; });
      if (ids.length) net.useAccount(Math.max.apply(null, ids));
      again();
    });
  }

  net.connect = function () {
    clearTimeout(retryTimer);
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (typeof OXZ_TOKEN === 'undefined' || !OXZ_TOKEN) {
      Z.emit('link', { state: 'no_token' });
      return;
    }
    Z.emit('link', { state: 'connecting' });
    var why = '', sock;
    try {
      sock = ws = new WebSocket(OXZ_URL + '?token=' + encodeURIComponent(OXZ_TOKEN));
    } catch (e) {
      Z.log('--', 'socket: ' + e);
      return retry();
    }
    ws.onopen = function () {
      Z.log('--', 'open');
      retryDelay = 1000;
      var hello = {
        // account_selection: attach to whichever account is current, so after
        // a re-link the app follows the new one instead of the retired one.
        protocol: 1, client_name: 'oxidezap-kaios', read_only: false, session_events: true,
        account_selection: true
      };
      if (wanted) hello.local_account = wanted;
      send({ action: 'hello', params: hello }, function (err, d) {
        if (sock !== ws) return;
        if (err) {
          if (err.code !== 'offline') { why = err.message; refused(err, sock); }
          return;
        }
        misses = 0;
        if (d && d.local_account) net.account = d.local_account;
        net.ready = true;
        Z.emit('link', { state: 'open' });
        net.request('get_status', null, function (e2, s) {
          if (!e2) setStatus(s);
        });
        Z.emit('ready');
      }, 15000);
    };
    ws.onmessage = function (ev) {
      var text = String(ev.data), msg;
      Z.log('<<', text);
      try { msg = JSON.parse(text); } catch (e) { return; }
      if (msg.event) {
        if (msg.event === 'connection_changed') setStatus(msg.data);
        Z.emit('ev:' + msg.event, msg.data || {});
        return;
      }
      var p = msg.id != null && pending[msg.id];
      if (!p) return;
      delete pending[msg.id];
      clearTimeout(p.timer);
      if (msg.status === 'ok') p.cb(null, msg.data || {}, msg.type);
      else p.cb({ code: msg.code || 'error', message: msg.message || msg.code || 'error' });
    };
    ws.onclose = function (ev) {
      Z.log('--', 'closed ' + ev.code);
      net.ready = false;
      failAll('disconnected');
      Z.emit('link', { state: 'closed', code: ev.code, refused: why });
      retry();
    };
    ws.onerror = function () { Z.log('--', 'socket error'); };
  };

  function retry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(net.connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }

  function failAll(why) {
    var old = pending;
    pending = {};
    Z.each(old, function (id, p) {
      clearTimeout(p.timer);
      p.cb({ code: 'offline', message: why });
    });
  }

  function setStatus(s) {
    if (!s) return;
    net.status = s;
    Z.emit('status', s);
  }

  function send(frame, cb, timeout) {
    if (!ws || ws.readyState !== 1) {
      if (cb) setTimeout(function () { cb({ code: 'offline', message: 'Not connected to the daemon' }); }, 0);
      return;
    }
    var id = nextId++;
    frame.id = id;
    if (cb) {
      pending[id] = {
        cb: cb,
        timer: setTimeout(function () {
          if (!pending[id]) return;
          delete pending[id];
          cb({ code: 'timeout', message: 'No answer from the daemon' });
        }, timeout || 20000)
      };
    }
    var text = JSON.stringify(frame);
    Z.log('>>', text);
    ws.send(text);
  }

  // cb(err, data, type); err = {code, message}
  net.request = function (action, params, cb, timeout) {
    var jid = params && params.jid, done = cb;
    if (isLid(jid) && action === 'get_profile') {
      cb = function (err, p, type) {
        if (!err && p) learnPhone(jid, p.pn_jid);
        if (done) done(err, p, type);
      };
    }
    if (isLid(jid) && action === 'get_contact' && done) {
      // The address book is kept by number. And for an @lid id the daemon
      // gives the id's own digits as the phone: never show those.
      cb = function (err, c, type) {
        var pn = Z.phoneOf(jid);
        if (err && err.code === 'not_found' && pn) {
          return net.request('get_contact', { jid: Z.digits(pn) + '@s.whatsapp.net' }, done, timeout);
        }
        if (c) c.phone = Z.digits(pn) || null;
        done(err, c, type);
      };
    }
    var frame = { action: action };
    if (params) frame.params = params;
    send(frame, cb || null, timeout);
  };

  net.close = function () {
    clearTimeout(retryTimer);
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) { /* ignore */ } }
    ws = null;
    net.ready = false;
    failAll('closed');
  };

  // Drop the connection and attach again (picks the current account).
  net.reconnect = function () {
    net.close();
    retryDelay = 1000;
    net.connect();
  };

  // One request on the daemon's control plane, the same one the desktop app
  // uses for account lifecycle (relink_account). A separate short-lived
  // socket; owns_window false so closing it never counts as the last window.
  // cb(err, frame)
  var CONTROL_PROTOCOL = 47;
  net.control = function (req, cb) {
    var s, done = false;
    var timer = setTimeout(function () { finish({ message: 'No answer from the daemon' }); }, 30000);
    function finish(err, msg) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (s) { s.onclose = s.onmessage = s.onerror = null; try { s.close(); } catch (e) { /* ignore */ } }
      cb(err, msg);
    }
    try {
      s = new WebSocket(OXZ_URL + '?token=' + encodeURIComponent(OXZ_TOKEN));
    } catch (e) {
      return finish({ message: String(e) });
    }
    s.onopen = function () {
      s.send(JSON.stringify({ id: 1, request: 'hello', protocol: CONTROL_PROTOCOL, scope: { scope: 'control' },
        session_events: false, owns_window: false }));
    };
    s.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(String(ev.data)); } catch (e) { return; }
      Z.log('<<', 'control ' + String(ev.data).slice(0, 200));
      if (m.type === 'control_hello') {
        req.id = 2;
        s.send(JSON.stringify(req));
        return;
      }
      if (m.type === 'error') {
        var e = m.error || {};
        return finish({ code: e.error, message: e.detail || (e.error === 'version_mismatch'
          ? 'The daemon speaks control protocol ' + e.daemon + ', this app ' + e.client : e.error) || 'Refused' });
      }
      if (m.id === 2) finish(null, m);
    };
    s.onerror = function () { finish({ message: 'Could not reach the daemon' }); };
    s.onclose = function () { finish({ message: 'The daemon closed the connection' }); };
  };

  net.ownJid = function () {
    var s = net.status;
    return s && s.jid ? Z.bareJid(s.jid) : '';
  };

  // ---------------------------------------------------------------- names
  // Bounded jid -> display name cache. Chats seed it for free; unknown
  // senders are looked up one at a time with get_contact.
  var names = Z.names = {};
  var cache = {}, order = [], asked = {}, MAX_NAMES = 300;

  names.put = function (jid, name) {
    if (!jid || !name) return;
    if (!(jid in cache)) {
      order.push(jid);
      if (order.length > MAX_NAMES) delete cache[order.shift()];
    }
    cache[jid] = name;
  };

  names.has = function (jid) { return jid in cache; };

  names.get = function (jid) {
    if (!jid) return '';
    if (cache[jid]) return cache[jid];
    var bare = Z.bareJid(jid);
    if (bare === net.ownJid()) return 'You';
    return cache[bare] || Z.jidUser(jid);
  };

  names.contactName = function (c) {
    return (c && (c.alias || c.name || c.push_name)) || Z.jidUser(c && c.jid);
  };

  // Look a jid up once; cb() when a new name was learned.
  names.lookup = function (jid, cb) {
    if (!jid || cache[jid] || asked[jid] || !net.ready) return;
    asked[jid] = true;
    net.request('get_contact', { jid: jid }, function (err, c) {
      if (err || !c) return;
      var n = c.alias || c.name || c.push_name;
      if (n) { names.put(jid, n); if (cb) cb(); }
    }, 10000);
  };

  // ---------------------------------------------------------------- previews
  var KIND_LABEL = {
    image: '📷 Photo', video: '🎥 Video', audio: '🎵 Audio', ptt: '🎤 Voice message',
    document: '📄 Document', sticker: '🎭 Sticker', poll: '📊 Poll', revoked: 'Deleted',
    call: '📞 Call', location: '📍 Location', contact: '👤 Contact', gif: 'GIF'
  };

  // The label line for a media message: "📄 report.pdf · 120 KB".
  Z.mediaLabel = function (m) {
    var label = KIND_LABEL[m.kind] || '📎 File';
    if (m.kind === 'audio' && m.media && /ogg|opus/.test(m.media.mime_type || '')) label = KIND_LABEL.ptt;
    var name = m.media && m.media.filename && m.kind === 'document' ? m.media.filename : label;
    if (name !== label) label = '📄 ' + name;
    var size = m.media && m.media.size_bytes ? ' · ' + Z.bytes(m.media.size_bytes) : '';
    return label + size;
  };

  // One-line text for a message (previews, quotes, notifications).
  Z.msgText = function (m) {
    if (!m) return '';
    if (m.kind === 'revoked') return m.from_me ? 'You deleted this message' : 'This message was deleted';
    if (m.kind === 'poll' && m.poll) return '📊 ' + m.poll.question;
    var text = m.text || '';
    if (KIND_LABEL[m.kind] && m.kind !== 'text') return Z.mediaLabel(m) + (text ? ' ' + text : '');
    return text || '[' + (m.kind || 'message') + ']';
  };
})();
