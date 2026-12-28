/*
 * Wabi for KaiOS: WhatsApp voice calls.
 *
 * The app's own protocol has no call control, so this keeps a second, quiet
 * connection on the daemon's account protocol (the one the desktop app uses):
 * it carries `calls_changed` (ringing, dialling, active, ended) and takes the
 * call commands (start, accept, decline, cancel, set_muted). owns_window is
 * false so closing it never looks like the last window going away. Chat and
 * other updates on it are read and dropped.
 *
 * Audio is the daemon's, through a helper on the phone: oxz-voip, which plays
 * and records through Android, or on a phone without it oxz-callaudio.sh,
 * which switches the sound card's paths. Either takes earpiece or speaker from
 * oxidezap/route.txt in phone storage, which this file writes.
 *
 * Calls ring only while Wabi is running (open or in the background).
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var calls = Z.calls = { state: null, speaker: false };
  var PROTOCOL = 47;
  var ws = null, nextId = 100, retryTimer = null, retryDelay = 2000, account = null, broken = '';
  var view = null;

  // ---------------------------------------------------------------- connection
  function open() {
    clearTimeout(retryTimer);
    if (broken || !net.ready || !net.account) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1) && account === net.account) return;
    close();
    account = net.account;
    try {
      ws = new WebSocket(OXZ_URL + '?token=' + encodeURIComponent(OXZ_TOKEN));
    } catch (e) {
      return later();
    }
    var sock = ws;
    sock.onopen = function () {
      sock.send(JSON.stringify({ id: 1, request: 'hello', protocol: PROTOCOL,
        scope: { scope: 'account', account: account },
        session_events: false, owns_window: false, call_video: false }));
    };
    sock.onmessage = function (ev) {
      var text = String(ev.data);
      // Most frames are chat updates this connection does not use: skip them
      // without parsing.
      if (text.indexOf('calls_changed') < 0 && text.indexOf('"hello"') < 0 && text.indexOf('"error"') < 0) return;
      var m;
      try { m = JSON.parse(text); } catch (e) { return; }
      if (m.type === 'hello') {
        retryDelay = 2000;
        set(m.snapshot && m.snapshot.calls);
      } else if (m.type === 'update' && m.event && m.event.event === 'calls_changed') {
        set(m.event);
      } else if (m.type === 'error') {
        var e = m.error || {};
        Z.log('!!', 'calls: ' + text.slice(0, 200));
        if (e.error === 'version_mismatch') { broken = 'This daemon speaks call protocol ' + e.daemon + ', the app ' + e.client; close(); }
        else if (view) ui.toast(e.detail || e.error || 'Call refused', 3500);
      }
    };
    sock.onclose = function () {
      if (sock !== ws) return;
      ws = null;
      later();
    };
    sock.onerror = function () { /* onclose follows */ };
  }

  function close() {
    if (ws) { ws.onclose = null; try { ws.close(); } catch (e) { /* ignore */ } }
    ws = null;
  }

  function later() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(open, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 60000);
  }

  Z.on('ready', function () { retryDelay = 2000; open(); });
  Z.on('link', function (l) { if (l.state === 'closed') { close(); clearTimeout(retryTimer); } });

  function send(call, fields) {
    if (broken) { ui.toast(broken, 4000); return false; }
    if (!ws || ws.readyState !== 1) { ui.toast('Calls are not connected yet', 3000); open(); return false; }
    var frame = { id: nextId++, request: 'call', call: call };
    Z.each(fields || {}, function (k, v) { frame[k] = v; });
    Z.log('>>', 'call ' + JSON.stringify(frame));
    ws.send(JSON.stringify(frame));
    return true;
  }

  // ---------------------------------------------------------------- state
  // CallState: { stage: {incoming|outgoing|active: {...}} | null, waiting, ending: [id, outcome] }
  function stageOf(s) {
    var st = s && s.stage;
    if (!st) return null;
    if (st.incoming) return { kind: 'incoming', c: st.incoming, jid: st.incoming.caller_jid, name: st.incoming.caller_name };
    if (st.outgoing) return { kind: 'outgoing', c: st.outgoing, jid: st.outgoing.recipient_jid, name: st.outgoing.recipient_name };
    if (st.active) return { kind: 'active', c: st.active, jid: st.active.peer_jid, name: st.active.peer_name };
    return null;
  }
  calls.stage = function () { return stageOf(calls.state); };

  // ---------------------------------------------------------------- names
  // The daemon names a call after the chat, and falls back to the peer's raw
  // address when it has none; the app's own name cache falls back to the
  // address's user part. Neither is fit to show, least of all an @lid id.
  function rawId(s) { return !s || /@|^pn#|^\d{6,}$/.test(String(s)); }
  var known = {};   // jid -> {name, phone} from get_contact
  function who(st, extra) {
    st = st || {};
    var k = known[st.jid] || {};
    var cands = [k.name, Z.names.has(st.jid) ? Z.names.get(st.jid) : '', st.name, extra];
    var name = '';
    for (var i = 0; i < cands.length && !name; i++) if (!rawId(cands[i])) name = String(cands[i]);
    var phone = k.phone ? '+' + String(k.phone).replace(/^\+/, '') : Z.phoneOf(st.jid);
    if (name === phone) phone = '';
    return { name: name || phone || 'WhatsApp contact', sub: name ? phone : '', named: !!name };
  }
  // Ask the daemon once per peer; cb() when something new was learned.
  function learn(jid, cb) {
    if (!jid || known[jid] || !net.ready) return;
    known[jid] = {};
    net.request('get_contact', { jid: jid }, function (err, c) {
      if (err || !c) return;
      known[jid] = { name: c.alias || c.name || c.push_name || c.verified_name || '', phone: c.phone || '' };
      if (cb) cb();
    }, 10000);
  }

  function set(s) {
    var before = stageOf(calls.state);
    calls.state = s || null;
    var now = stageOf(calls.state);
    if (now && now.kind === 'incoming' && (!before || before.c.call_id !== now.c.call_id)) ring(now);
    if (!now || now.kind !== 'incoming') stopRing();
    if (!now && before) writeRoute('off');
    if (now && !view) show();
    if (view) view.update(now, s && s.ending);
  }

  // ---------------------------------------------------------------- ringing
  var ringAudio = null, ringUrl = null, vibTimer = null, ringNote = null;

  // A two-tone ring, made once: 1.2 s of 440+480 Hz then silence.
  function ringBlob() {
    var rate = 8000, secs = 3, n = rate * secs, on = rate * 1.2, i;
    var buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function str(o, s) { for (var k = 0; k < s.length; k++) v.setUint8(o + k, s.charCodeAt(k)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    for (i = 0; i < n; i++) {
      var x = i < on ? (Math.sin(2 * Math.PI * 440 * i / rate) + Math.sin(2 * Math.PI * 480 * i / rate)) * 6000 : 0;
      v.setInt16(44 + i * 2, x, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function ring(st) {
    stopRing();
    var name = who(st).name;
    // Bring the app forward if it is in the background.
    if (document.hidden) {
      try {
        var req = navigator.mozApps && navigator.mozApps.getSelf();
        if (req) req.onsuccess = function () { if (req.result) req.result.launch(); };
      } catch (e) { /* not KaiOS */ }
      try {
        ringNote = new Notification('Incoming WhatsApp call', { body: name, tag: 'oxz-call', icon: Z.avatar.cached(st.jid) || undefined });
        ringNote.onclick = function () {
          try { navigator.mozApps.getSelf().onsuccess = function (e) { e.target.result.launch(); }; } catch (e2) { /* ignore */ }
        };
      } catch (e) { /* no notifications */ }
    }
    try {
      if (!ringUrl) ringUrl = URL.createObjectURL(ringBlob());
      ringAudio = new Audio();
      try { ringAudio.mozAudioChannelType = 'content'; } catch (e) { /* not KaiOS */ }
      ringAudio.src = ringUrl;
      ringAudio.loop = true;
      var p = ringAudio.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* silent ring */ }
    if (navigator.vibrate) {
      navigator.vibrate([800, 600, 800]);
      vibTimer = setInterval(function () { navigator.vibrate([800, 600, 800]); }, 3000);
    }
  }

  function stopRing() {
    if (ringAudio) { try { ringAudio.pause(); ringAudio.removeAttribute('src'); ringAudio.load(); } catch (e) { /* ignore */ } }
    ringAudio = null;
    clearInterval(vibTimer);
    vibTimer = null;
    if (navigator.vibrate) navigator.vibrate(0);
    if (ringNote) { try { ringNote.close(); } catch (e) { /* ignore */ } }
    ringNote = null;
  }

  // ---------------------------------------------------------------- audio route
  // With oxz-voip (OXZ_ANDROID_AUDIO) writing the route is all there is to do.
  // Otherwise: the phone's sound card cannot start the daemon's audio device until a
  // mixer path is in place, and the daemon opens it the moment a call is
  // placed or answered. The root helper (oxz-callaudio.sh) sets that path when
  // asked through oxidezap/route.txt ("<mode> <token>") and answers in
  // oxidezap/route.ack, so: arm, wait for the ack, then dial or answer.
  var ROUTE = 'oxidezap/route.txt', ACK = 'oxidezap/route.ack';
  function storage() {
    try { return navigator.getDeviceStorage && navigator.getDeviceStorage('sdcard'); } catch (e) { return null; }
  }

  // cb(token or null). DeviceStorage cannot overwrite, so delete then add.
  function writeRoute(mode, cb) {
    cb = cb || function () {};
    var ds = storage();
    if (!ds) return cb(null);
    var tok = Date.now().toString(36);
    function add() {
      try {
        var r = ds.addNamed(new Blob([mode + ' ' + tok], { type: 'text/plain' }), ROUTE);
        r.onsuccess = function () { cb(tok); };
        r.onerror = function () { Z.log('!!', 'route: ' + (r.error && r.error.name)); cb(null); };
      } catch (e) { Z.log('!!', 'route: ' + e); cb(null); }
    }
    try {
      var d = ds.delete(ROUTE);
      d.onsuccess = d.onerror = add;
    } catch (e) { add(); }
  }

  function readAck(cb) {
    var ds = storage();
    if (!ds) return cb('');
    try {
      var r = ds.get(ACK);
      r.onsuccess = function () {
        var fr = new FileReader();
        fr.onload = function () { cb(String(fr.result).replace(/\s+$/, '')); };
        fr.onerror = function () { cb(''); };
        fr.readAsText(r.result);
      };
      r.onerror = function () { cb(''); };
    } catch (e) { cb(''); }
  }

  // Arm the path and wait (up to 4 s) for the helper to confirm. cb(ok)
  function arm(mode, cb) {
    writeRoute(mode, function (tok) {
      if (!tok) return cb(false);
      if (typeof OXZ_ANDROID_AUDIO !== 'undefined' && OXZ_ANDROID_AUDIO) return cb(true);
      var t0 = Date.now();
      (function poll() {
        readAck(function (a) {
          if (a === mode + ' ' + tok) return cb(true);
          if (Date.now() - t0 > 4000) {
            Z.log('!!', 'call audio helper did not answer (ack "' + a + '")');
            return cb(false);
          }
          setTimeout(poll, 250);
        });
      })();
    });
  }
  calls.arm = arm;

  // ---------------------------------------------------------------- commands
  // An ordinary call over the mobile network, through the phone's own dialler.
  calls.phone = function (jid) {
    function dial(n) {
      if (typeof MozActivity === 'undefined') { ui.toast('Needs KaiOS'); return; }
      var a = new MozActivity({ name: 'dial', data: { type: 'webtelephony/number', number: '+' + n } });
      a.onerror = function () {
        var e = a.error && a.error.name;
        if (e && e !== 'ActivityCanceled') ui.toast('Phone call: ' + e, 3000);
      };
    }
    var n = Z.digits(Z.phoneOf(jid));
    if (n) return dial(n);
    ui.toast('Finding the number…', 20000);      // the profile answer teaches it (core.js)
    net.request('get_profile', { jid: jid }, function () {
      n = Z.digits(Z.phoneOf(jid));
      if (n) { ui.toast('Calling +' + n, 1500); dial(n); } else ui.toast('Their number is not known', 3000);
    }, 20000);
  };

  calls.start = function (jid, name) {
    if (!jid || Z.isGroupJid(jid)) { ui.toast('Group calls are not supported', 3000); return; }
    if (calls.stage()) { show(); return; }
    if (broken) { ui.toast(broken, 4000); return; }
    if (!ws || ws.readyState !== 1) { ui.toast('Calls are not connected yet', 3000); open(); return; }
    calls.speaker = false;
    show({ kind: 'outgoing', c: { state: 'Preparing' }, jid: jid, name: name || Z.names.get(jid) });
    var v = view;
    v.preparing = true;
    arm('earpiece', function (ok) {
      if (view !== v || v.cancelled) { writeRoute('off'); return; }
      if (!ok) Z.log('!!', 'placing the call without a confirmed audio path');
      v.preparing = false;
      if (send('start', { jid: jid, video: false, placeholder_id: 'kaios-' + Date.now().toString(36) })) {
        v.placing = Date.now();
      } else {
        writeRoute('off');
        v.update(null);
      }
    });
  };

  function accept() {
    var st = calls.stage();
    if (!st || st.kind !== 'incoming' || !view) return;
    var v = view;
    v.preparing = true;
    v.accepting = true;
    v.draw();
    ui.refresh();
    arm(calls.speaker ? 'speaker' : 'earpiece', function (ok) {
      v.preparing = false;
      if (!ok) Z.log('!!', 'answering without a confirmed audio path');
      var now = calls.stage();
      if (now && now.kind === 'incoming' && now.c.call_id === st.c.call_id) send('accept', { call_id: st.c.call_id });
      else writeRoute('off');
    });
  }

  function act(call) {
    var st = calls.stage();
    if (!st) { if (view) { view.cancelled = true; ui.pop(); } return; }
    if (call === 'mute') { send('set_muted', { call_id: st.c.call_id, muted: !st.c.muted }); return; }
    send(call, { call_id: st.c.call_id });
  }

  // ---------------------------------------------------------------- the screen
  function CallView(st) {
    this.title = '';
    this.header = 'none';
    this.st = st;
  }

  CallView.prototype.mount = function (root) {
    var st = this.st || {};
    root.classList.add('callview');
    this.root = root;
    this.dialled = st.name;   // the name the call was placed under, if any
    this.nameEl = Z.el('div', 'call-name', '');
    this.subEl = Z.el('div', 'call-sub', '');
    this.stateEl = Z.el('div', 'call-state', '');
    this.extraEl = Z.el('div', 'call-extra', '');
    root.appendChild(this.nameEl);
    root.appendChild(this.subEl);
    root.appendChild(this.stateEl);
    root.appendChild(this.extraEl);
    this.head();
    var self = this;
    learn(st.jid, function () { if (view === self) { self.head(); ui.refresh(); } });
    this.timer = setInterval(function () { self.draw(); }, 1000);
    this.draw();
  };

  // Avatar, name and number; the avatar is rebuilt when the name changes so
  // its initial matches.
  CallView.prototype.head = function () {
    var st = this.st || {}, w = who(st, this.dialled);
    if (this.av && this.avKey === st.jid + '|' + w.name && this.nameEl.textContent === w.name) return;
    var av = Z.avatar.el(st.jid, w.name);
    av.classList.add('call-av');
    if (!w.named) { av.textContent = ''; av.classList.add('anon'); }   // a silhouette, not a digit
    if (this.av && this.av.parentNode) this.root.replaceChild(av, this.av);
    else this.root.insertBefore(av, this.root.firstChild);
    Z.avatar.fill(av);
    this.av = av;
    this.avKey = st.jid + '|' + w.name;
    this.nameEl.textContent = w.name;
    this.subEl.textContent = w.sub;
  };

  CallView.prototype.update = function (st, ending) {
    // Still arming the audio path, or the daemon has not published the call
    // it was just asked for: a "no call" now is the state before, not an end.
    if (!st && (this.preparing || (this.placing && Date.now() - this.placing < 8000 && !this.seen))) return;
    if (st) { this.st = st; this.ended = null; this.seen = true; }
    else if (this.st && !this.ended) {
      var o = ending && ending[1];
      if (o && typeof o === 'object') { this.lasted = o[Object.keys(o)[0]]; o = Object.keys(o)[0]; }
      // Gone before it ever connected, with no outcome: the daemon could not
      // set the call up (its reason is in daemon.log).
      if (!o && (this.st.kind === 'outgoing' || this.accepting)) o = 'failed';
      this.ended = o ? String(o) : 'ended';
      var self = this;
      setTimeout(function () { if (view === self) ui.pop(); }, 1800);
    }
    if (st && this.nameEl) {
      this.head();
      var self2 = this;
      learn(st.jid, function () { if (view === self2) { self2.head(); ui.refresh(); } });
    }
    this.draw();
    ui.refresh();
  };

  var OUT = { Initiating: 'Calling…', Ringing: 'Ringing…', Connected: 'Connecting…', Declined: 'Declined', Timeout: 'No answer' };
  CallView.prototype.draw = function () {
    var st = this.st || {}, txt = '', extra = '';
    if (this.ended === 'failed') { txt = this.accepting ? "Couldn't connect the call" : "Couldn't start the call"; extra = 'See daemon.log on the phone'; }
    else if (this.ended) {
      var e = this.ended.toLowerCase();
      if (e === 'declined') txt = 'Call declined';
      else if (e === 'missed') txt = st.kind === 'outgoing' ? 'No answer' : 'Missed call';
      else txt = 'Call ended';
      if (e === 'completed' && typeof this.lasted === 'number') extra = Z.media.clock(this.lasted);
    }
    else if (this.preparing) txt = this.accepting ? 'Connecting…' : 'Calling…';
    else if (st.kind === 'incoming') txt = 'Incoming voice call';
    else if (st.kind === 'outgoing') txt = OUT[st.c.state] || 'Calling…';
    else if (st.kind === 'active') {
      // RFC 3339 with nanoseconds; old Gecko parses milliseconds at most.
      var t0 = Date.parse(String(st.c.started_at || '').replace(/(\.\d{3})\d+/, '$1'));
      if (!t0) t0 = this.t0 || (this.t0 = Date.now());
      var s = Math.max(0, Math.round((Date.now() - t0) / 1000));
      txt = Z.media.clock(s);
      extra = [st.c.muted ? 'Muted' : '', calls.speaker ? 'Speaker' : 'Earpiece'].filter(Boolean).join(' · ');
    }
    if (this.stateEl) this.stateEl.textContent = txt;
    if (this.extraEl) this.extraEl.textContent = extra;
  };

  CallView.prototype.sk = function () {
    var st = this.st || {};
    if (this.ended) return ['', '', ''];
    if (st.kind === 'incoming') return ['Decline', 'Answer', ''];
    if (st.kind === 'active') return [st.c.muted ? 'Unmute' : 'Mute', calls.speaker ? 'Earpiece' : 'Speaker', 'End'];
    return ['', '', 'End'];
  };

  CallView.prototype.key = function (k) {
    var st = this.st || {};
    if (this.ended) { if (k === 'Back' || k === 'SoftLeft') ui.pop(); return true; }
    if (k === 'EndCall' || k === 'SoftRight' && st.kind !== 'incoming') {
      act(st.kind === 'incoming' ? 'decline' : 'cancel');
      return true;
    }
    if (st.kind === 'incoming') {
      if (this.preparing) return true;
      if (k === 'Enter' || k === 'Call') { stopRing(); accept(); return true; }
      if (k === 'SoftLeft') { stopRing(); act('decline'); return true; }
      if (k === 'Back') { stopRing(); return true; }   // silence, keep ringing on screen
      return true;
    }
    if (st.kind === 'active') {
      if (k === 'SoftLeft') { act('mute'); return true; }
      if (k === 'Enter') {
        calls.speaker = !calls.speaker;
        writeRoute(calls.speaker ? 'speaker' : 'earpiece');
        this.draw(); ui.refresh();
        return true;
      }
    }
    return true;   // Back stays: the call screen is the only way to end it
  };

  CallView.prototype.resume = function () { this.draw(); };

  CallView.prototype.destroy = function () {
    clearInterval(this.timer);
    if (view === this) view = null;
  };

  function show(st) {
    if (view) { if (ui.top() !== view) ui.popTo(view); return; }
    view = new CallView(st || calls.stage());
    ui.push(view);
  }
  calls.show = show;
})();
