/*
 * Wabi for KaiOS: start-up, connection banner, notifications,
 * background checks (mozAlarms) and online presence.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  Z.VERSION = '2.5.0';

  // ---------------------------------------------------------------- banner
  var linkProblem = '', waProblem = '', syncText = '', syncTimer = null;
  function banner() {
    ui.linkText = linkProblem || waProblem || syncText;
    ui.refresh();
  }

  Z.on('link', function (l) {
    // Connecting and reconnecting happen quietly. Only something the user has
    // to act on gets a banner; a link that stays down shows as a small dot.
    linkProblem = l.state === 'no_token' ? 'Setup is incomplete: install the app again' : '';
    if (l.state === 'open') quiet(true);
    else quiet(false);
    banner();
  });

  var DOWN_AFTER = 45000, downTimer = null;
  function quiet(up) {
    if (up) {
      clearTimeout(downTimer);
      downTimer = null;
      document.documentElement.classList.remove('offline');
    } else if (!downTimer) {
      downTimer = setTimeout(function () { document.documentElement.classList.add('offline'); }, DOWN_AFTER);
    }
  }

  Z.on('status', function (s) {
    var st = String(s.state || '').toLowerCase();
    waProblem = st === 'connected' ? '' : st === 'logged_out' ? 'Logged out · Settings → WhatsApp account' :
      Z.login && Z.login.kind() === 'unpaired' ? 'Not linked · Settings → WhatsApp account' : '';
    if (s.name) Z.names.put(Z.bareJid(s.jid), 'You');
    banner();
  });

  Z.on('ev:sync_progress', function (d) {
    syncText = d.percent >= 100 ? '' : 'Syncing ' + Math.round(d.percent) + '%';
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { syncText = ''; banner(); }, 15000);
    banner();
  });

  // A number was learned: the open chat's header may show it.
  Z.on('phone', function () { ui.refresh(); });

  // ---------------------------------------------------------------- look
  // Text size and theme. style.css sizes are in rem, so the layout scales too.
  var ROOT_PX = { small: 9, normal: 10, large: 11 };
  Z.applyLook = function () {
    var root = document.documentElement;
    root.style.fontSize = (ROOT_PX[Z.settings.font] || 10) + 'px';
    root.classList.toggle('dark', Z.settings.theme === 'dark');
    var bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.setAttribute('content', Z.settings.theme === 'dark' ? '#14130f' : '#f7f3ea');
  };
  Z.applyLook();   // now, not on load: no white flash in the dark theme

  // ---------------------------------------------------------------- presence
  Z.presence = function () {
    if (!net.ready) return;
    var online = Z.settings.online && !document.hidden;
    net.request('set_presence', { state: online ? 'available' : 'unavailable' });
  };

  // ---------------------------------------------------------------- notifications
  var notify = Z.notify = {};
  var notified = {}, notifiedOrder = [];

  notify.ask = function () {
    if (window.Notification && Notification.permission !== 'granted' && Notification.requestPermission) {
      try { Notification.requestPermission(function () {}); } catch (e) { /* ignore */ }
    }
  };

  function bringToFront(then) {
    try {
      var req = navigator.mozApps.getSelf();
      req.onsuccess = function () { if (req.result) req.result.launch(); if (then) then(); };
      req.onerror = function () { if (then) then(); };
    } catch (e) { if (then) then(); }
  }

  function openChatFromTag(tag) {
    if (!tag) return;
    var jid = String(tag);
    if (Z.chat.current === jid) return;
    ui.popTo(null);
    Z.chat.open({ jid: jid, name: Z.names.get(jid), is_group: Z.isGroupJid(jid) });
  }

  // One notification per chat (tag = chat jid); it is replaced as messages
  // arrive and shows the last few lines with a count.
  var stacked = {};   // jid -> {n, lines}

  notify.show = function (title, body, tag, icon) {
    if (!window.Notification) return;
    try {
      var n = new Notification(title, {
        body: body, tag: tag, icon: icon || '/icon56.png', data: { jid: tag },
        mozbehavior: { vibrationPattern: [200, 100, 200] }
      });
      n.onclick = function () {
        n.close();
        delete stacked[tag];
        bringToFront(function () { openChatFromTag(tag); });
      };
    } catch (e) { Z.log('!!', 'notification: ' + e); }
  };

  // Remove a chat's notification (opened or read elsewhere).
  notify.clear = function (jid) {
    if (!jid) return;
    delete stacked[jid];
    if (!window.Notification || !Notification.get) return;
    try {
      Notification.get({ tag: jid }).then(function (list) {
        (list || []).forEach(function (n) { n.close(); });
      }, function () {});
    } catch (e) { /* not supported */ }
  };

  function stack(m, chatName, text, group) {
    var jid = m.chat_jid, s = stacked[jid] || (stacked[jid] = { n: 0, lines: [] });
    s.n++;
    s.lines.push((group ? Z.names.get(m.sender_jid) + ': ' : '') + text);
    if (s.lines.length > 4) s.lines.shift();
    var icon = Z.avatar.cached(group ? jid : m.chat_jid) || Z.avatar.cached(m.sender_jid);
    notify.show(chatName + (s.n > 1 ? ' (' + s.n + ' messages)' : ''), s.lines.join('\n'), jid, icon);
  }

  Z.on('ev:message_received', function (m) {
    if (!m || m.from_me || m.kind === 'reaction' || m.kind === 'system') return;
    if (m.chat_jid === 'status@broadcast') return;
    if (Date.now() - m.timestamp_ms > 180000) return;      // history sync, not new
    if (notified[m.id]) return;
    notified[m.id] = true;
    notifiedOrder.push(m.id);
    if (notifiedOrder.length > 100) delete notified[notifiedOrder.shift()];
    if (Z.chats.muted[m.chat_jid]) return;
    var chatName = Z.names.get(m.chat_jid);
    var text = Z.line(Z.msgText(m), 120);
    var group = Z.isGroupJid(m.chat_jid);
    if (document.hidden) {
      if (!Z.settings.notify) return;
      stack(m, chatName, text, group);
      told(m.chat_jid);
    } else if (Z.chat.current !== m.chat_jid) {
      ui.toast(chatName + ': ' + Z.clip(text, 60), 3000);
      if (navigator.vibrate) navigator.vibrate(80);
    }
  });

  // Tapping a notification after the app was closed starts it with a message.
  if (navigator.mozSetMessageHandler) {
    try {
      navigator.mozSetMessageHandler('notification', function (msg) {
        if (!msg || !msg.clicked) return;
        bringToFront(function () {
          var tag = msg.tag || (msg.data && msg.data.jid);
          if (net.ready) openChatFromTag(tag);
          else Z.on('ready', function once() { Z.off('ready', once); openChatFromTag(tag); });
        });
      });
    } catch (e) { /* not available */ }
  }

  // ---------------------------------------------------------------- background check
  // Wake every N minutes (default 15), count unread chats, and raise one
  // notification per chat with new messages. While the app runs, messages
  // arrive live; this catches what came while it was closed (or killed by the
  // low-memory killer). An alarm-only start closes itself again to free RAM.
  var bg = Z.bg = {};
  var seen = Z.load('seen', {});   // jid -> unread count already notified

  var unread = {};                 // jid -> the daemon's latest unread count
  var checkTimer = null;

  // This chat's unread messages have been announced.
  function told(jid) {
    seen[jid] = Math.max(seen[jid] || 0, unread[jid] || 0);
    clearTimeout(told.timer);
    told.timer = setTimeout(function () { Z.save('seen', seen); }, 500);
  }

  // The daemon repeats every chat now and then, and sends what arrived while
  // it was offline as counts too. So while hidden a higher count is not "seen":
  // it is something to announce, unless the live message does so first.
  Z.on('ev:chat_updated', function (c) {
    if (!c || !c.jid) return;
    unread[c.jid] = c.unread_count;
    if (!document.hidden || c.unread_count < (seen[c.jid] || 0)) seen[c.jid] = c.unread_count;
    else if (c.unread_count > (seen[c.jid] || 0) && !c.is_muted && c.jid !== 'status@broadcast') {
      clearTimeout(checkTimer);
      checkTimer = setTimeout(function () { bg.check(null, true); }, 4000);
    }
    if (!c.unread_count && !c.manually_unread) notify.clear(c.jid);
  });

  // minutes: only for the next one (default: the setting).
  bg.schedule = function (minutes) {
    var alarms = navigator.mozAlarms;
    if (!alarms) return;
    try {
      var all = alarms.getAll();
      all.onsuccess = function () {
        (all.result || []).forEach(function (a) { if (a.data && a.data.oxz) alarms.remove(a.id); });
        if (Z.settings.bgCheck) {
          alarms.add(new Date(Date.now() + (minutes || Z.settings.bgCheck) * 60000), 'ignoreTimezone', { oxz: 1 });
        }
      };
    } catch (e) { Z.log('!!', 'alarms: ' + e); }
  };

  // quick: called for a change just received, not by the alarm.
  bg.check = function (done, quick) {
    function run() {
      net.request('list_chats', { limit: 25 }, function (err, d) {
        if (!err) {
          (d.chats || []).forEach(function (c) {
            var before = seen[c.jid] || 0;
            unread[c.jid] = c.unread_count;
            if (c.unread_count > before && !c.is_muted && c.jid !== 'status@broadcast' && Z.settings.notify &&
                document.hidden) {
              var n = c.unread_count;
              notify.show((c.name || Z.jidUser(c.jid)) + (n > 1 ? ' (' + n + ' messages)' : ''),
                c.last_message_preview ? Z.line(c.last_message_preview, 120) : 'New message', c.jid, Z.avatar.cached(c.jid));
            }
            seen[c.jid] = c.unread_count;
          });
          Z.save('seen', seen);
        }
        if (!quick) bg.schedule();
        if (done) done();
      }, 30000);
    }
    if (quick) { if (net.ready) run(); return; }
    // By alarm: the phone may have just woken with WhatsApp not connected yet,
    // and the daemon would only answer with what it had before. Stay awake and
    // give it up to 45 s, then look anyway.
    var locks = [], started = false, limit;
    ['cpu', 'wifi'].forEach(function (k) {
      try { locks.push(navigator.requestWakeLock(k)); } catch (e) { /* not available */ }
    });
    var after = done;
    done = function () {
      locks.forEach(function (l) { try { l.unlock(); } catch (e) { /* ignore */ } });
      if (after) after();
    };
    function go() {
      if (started) return;
      started = true;
      clearTimeout(limit);
      Z.off('status', look);
      if (net.ready) run();
      else { bg.schedule(); done(); }
    }
    function look(s) {
      // Queued messages follow the connection by a moment.
      if (String(s && s.state || '').toLowerCase() === 'connected') setTimeout(go, 3000);
    }
    limit = setTimeout(go, 45000);
    Z.on('status', look);
    if (net.ready) net.request('get_status', null, function (err, s) { if (!err) look(s); });
  };

  var wokenByAlarm = false;
  if (navigator.mozSetMessageHandler) {
    try {
      wokenByAlarm = !!(navigator.mozHasPendingMessage && navigator.mozHasPendingMessage('alarm'));
      navigator.mozSetMessageHandler('alarm', function () {
        bg.check(function () {
          // Started only for this check and still unseen: close to free RAM.
          if (wokenByAlarm && document.hidden && !Z.settings.keepAwake) setTimeout(function () { if (document.hidden) window.close(); }, 3000);
        });
      });
    } catch (e) { /* not available */ }
  }

  // ---------------------------------------------------------------- instant notifications
  // On: Wabi stays running, hidden, after a check, and is started again soon
  // after it was closed. Keeping the link up while the phone sleeps is
  // oxz-wake's job (wake/oxz-wake.c); it reads this setting from phone storage.
  Z.wake = function () {
    var ds, word = Z.settings.keepAwake ? 'on' : 'off', FILE = 'oxidezap/instant.txt';
    try { ds = navigator.getDeviceStorage && navigator.getDeviceStorage('sdcard'); } catch (e) { return; }
    if (!ds) return;
    function add() {
      try { ds.addNamed(new Blob([word], { type: 'text/plain' }), FILE); } catch (e) { Z.log('!!', 'instant: ' + e); }
    }
    // DeviceStorage cannot overwrite.
    try { var d = ds.delete(FILE); d.onsuccess = d.onerror = add; } catch (e) { add(); }
  };

  // ---------------------------------------------------------------- lifecycle
  document.addEventListener('visibilitychange', function () {
    Z.presence();
    if (document.hidden) {
      Z.save('seen', seen);
      // Closing the app looks like this too: the alarm then brings it back.
      if (Z.settings.keepAwake && Z.settings.bgCheck) bg.schedule(1);
    }
    else wokenByAlarm = false;
  });

  Z.on('ready', function () {
    Z.presence();
  });

  window.addEventListener('load', function () {
    window.addEventListener('keydown', ui.onKey);
    window.addEventListener('keyup', ui.onKeyUp);
    ui.push(Z.chats.list(false));
    net.connect();
    if (Z.settings.notify) notify.ask();
    if (Z.settings.bgCheck) bg.schedule();
    if (!Z.load('instantFile', 0)) { Z.save('instantFile', 1); Z.wake(); }
  });
})();
