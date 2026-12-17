/*
 * OxideZap for KaiOS: start-up, connection banner, notifications,
 * background checks (mozAlarms) and online presence.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  Z.VERSION = '1.7.3';

  // ---------------------------------------------------------------- banner
  var linkProblem = '', waProblem = '', syncText = '', syncTimer = null;
  function banner() {
    ui.linkText = linkProblem || waProblem || syncText;
    ui.refresh();
  }

  Z.on('link', function (l) {
    linkProblem = {
      connecting: 'Connecting to daemon…',
      closed: l.refused ? 'Daemon refused: ' + l.refused : 'Daemon offline · retrying',
      no_token: 'No daemon token: reinstall the app'
    }[l.state] || '';
    banner();
  });

  Z.on('status', function (s) {
    var st = String(s.state || '').toLowerCase();
    waProblem = st === 'connected' ? '' : st === 'logged_out' ? 'Logged out · Settings → WhatsApp account' :
      Z.login && Z.login.kind() === 'unpaired' ? 'Not linked · Settings → WhatsApp account' :
      'WhatsApp: ' + st;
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
    root.className = Z.settings.theme === 'dark' ? 'dark' : '';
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

  Z.on('ev:chat_updated', function (c) {
    if (!c || !c.jid) return;
    seen[c.jid] = c.unread_count;
    if (!c.unread_count && !c.manually_unread && stacked[c.jid]) notify.clear(c.jid);
  });

  bg.schedule = function () {
    var alarms = navigator.mozAlarms;
    if (!alarms) return;
    try {
      var all = alarms.getAll();
      all.onsuccess = function () {
        (all.result || []).forEach(function (a) { if (a.data && a.data.oxz) alarms.remove(a.id); });
        if (Z.settings.bgCheck) {
          alarms.add(new Date(Date.now() + Z.settings.bgCheck * 60000), 'ignoreTimezone', { oxz: 1 });
        }
      };
    } catch (e) { Z.log('!!', 'alarms: ' + e); }
  };

  bg.check = function (done) {
    function run() {
      net.request('list_chats', { limit: 25 }, function (err, d) {
        if (!err) {
          (d.chats || []).forEach(function (c) {
            var before = seen[c.jid] || 0;
            if (c.unread_count > before && !c.is_muted && c.jid !== 'status@broadcast' && Z.settings.notify &&
                Z.chat.current !== c.jid) {
              var n = c.unread_count;
              notify.show((c.name || Z.jidUser(c.jid)) + (n > 1 ? ' (' + n + ' messages)' : ''),
                c.last_message_preview ? Z.line(c.last_message_preview, 120) : 'New message', c.jid, Z.avatar.cached(c.jid));
            }
            seen[c.jid] = c.unread_count;
          });
          Z.save('seen', seen);
        }
        bg.schedule();
        if (done) done();
      }, 30000);
    }
    if (net.ready) run();
    else Z.on('ready', function once() { Z.off('ready', once); run(); });
  };

  var wokenByAlarm = false;
  if (navigator.mozSetMessageHandler) {
    try {
      wokenByAlarm = !!(navigator.mozHasPendingMessage && navigator.mozHasPendingMessage('alarm'));
      navigator.mozSetMessageHandler('alarm', function () {
        bg.check(function () {
          // Started only for this check and still unseen: close to free RAM.
          if (wokenByAlarm && document.hidden) setTimeout(function () { if (document.hidden) window.close(); }, 3000);
        });
      });
    } catch (e) { /* not available */ }
  }

  // ---------------------------------------------------------------- wake lock
  // "Instant notifications": hold a CPU wake lock while in the background so
  // the socket keeps delivering with the screen off. Costs battery.
  var lock = null;
  Z.wake = function () {
    var want = Z.settings.keepAwake && document.hidden;
    if (want && !lock && navigator.requestWakeLock) {
      try { lock = navigator.requestWakeLock('cpu'); } catch (e) { Z.log('!!', 'wakelock: ' + e); }
    } else if (!want && lock) {
      try { lock.unlock(); } catch (e) { /* ignore */ }
      lock = null;
    }
  };

  // ---------------------------------------------------------------- lifecycle
  document.addEventListener('visibilitychange', function () {
    Z.wake();
    Z.presence();
    if (document.hidden) Z.save('seen', seen);
    else wokenByAlarm = false;
  });

  Z.on('ready', function () {
    Z.presence();
  });

  window.addEventListener('load', function () {
    window.addEventListener('keydown', ui.onKey);
    ui.push(Z.chats.list(false));
    net.connect();
    if (Z.settings.notify) notify.ask();
    if (Z.settings.bgCheck) bg.schedule();
  });
})();
