/*
 * Wabi for KaiOS: the conversation screen.
 *
 * The composer has focus by default. Up from the composer selects the newest
 * message; Up/Down then walk messages (long ones scroll first); Down past the
 * newest returns to the composer. Enter on a message opens its actions.
 *
 * Drawing: the messages on screen first, then more around them between frames.
 * A message's element is kept until something in it changes.
 *
 * Memory: one chat is open, with at most WIN messages in the DOM. The newest
 * page of a few recent chats is kept (RECENT), so those open at once.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var PAGE = 30, WIN = 40, RECENT = 5;
  var QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  var EMOJI = QUICK.concat(['😀', '😊', '😉', '😍', '😘', '🤣',
    '🤔', '😎', '😭', '😡', '😴', '😅', '🥰', '😇', '🙄', '😬', '🤗', '😱',
    '👏', '👌', '✌️', '🙌', '💪', '🔥', '💯', '👀', '🤝', '👎', '🙈', '💔',
    '🎉', '✅', '❌', '👋', '🌹', '☀️', '☕', '🍰', '🎂', '🎁', '⭐', '💐']);

  Z.chat = {};
  var tmpId = 1;

  // Open a chat. opts.focusId: select that message if it is in recent history.
  Z.chat.open = function (chat, opts) {
    opts = opts || {};
    // Never stack two conversations: replace any open one.
    var top = ui.top();
    if (top && top.isChat) ui.pop();
    ui.push(new ChatView(chat, opts));
  };

  Z.chat.current = null;

  // ---------------------------------------------------------------- recent chats
  // The newest page per chat, for an instant first picture; opening a chat
  // always asks the daemon again.
  var recent = {}, recentOrder = [], asking = {};

  function keepRecent(jid, msgs) {
    forgetRecent(jid);
    recent[jid] = msgs;
    recentOrder.push(jid);
    while (recentOrder.length > RECENT) delete recent[recentOrder.shift()];
  }
  function forgetRecent(jid) {
    var i = recentOrder.indexOf(jid);
    if (i >= 0) recentOrder.splice(i, 1);
    delete recent[jid];
  }

  // The newest page. Opening a chat while its prefetch runs shares the answer.
  function newest(jid, cb) {
    if (asking[jid]) { asking[jid].push(cb); return; }
    asking[jid] = [cb];
    net.request('list_messages', { chat_jid: jid, limit: PAGE }, function (err, d) {
      var w = asking[jid];
      delete asking[jid];
      if (!err) { d.messages = withForwards(jid, d); keepRecent(jid, d.messages.slice()); }
      w.forEach(function (f) { f(err, d); });
    });
  }

  // ---------------------------------------------------------------- forwarded copies
  // The daemon sends a forward but does not store our copy, so it would never
  // show in the chat. The app keeps the newest of its own forwards and adds them
  // to what the daemon lists. _src names the original, which has the media.
  var fwds = Z.load('fwd', []), FWDS = 100;

  function sameChat(a, b) {
    return a === b || !Z.isGroupJid(a) && !!Z.phoneOf(a) && Z.phoneOf(a) === Z.phoneOf(b);
  }

  function keepForward(m, jid, d) {
    var copy = {
      id: d.id, chat_jid: jid, sender_jid: net.ownJid(), from_me: true, timestamp_ms: d.timestamp_ms || Date.now(),
      text: m.text || null, kind: m.kind, status: 'sent', reply_to_id: null, reactions: [], _fwd: true,
      _src: m._src || { chat_jid: m.chat_jid, id: m.id }
    };
    if (m.media) copy.media = { mime_type: m.media.mime_type, filename: m.media.filename, size_bytes: m.media.size_bytes };
    if (m.poll) copy.poll = m.poll;
    fwds.push(copy);
    if (fwds.length > FWDS) fwds.shift();
    Z.save('fwd', fwds);
    forgetRecent(jid);
    return copy;
  }
  function dropForward(id) {
    fwds = fwds.filter(function (f) { return f.id !== id; });
    Z.save('fwd', fwds);
  }

  // The newest forward to each chat, for the chat list: it does not know them.
  Z.chat.forwards = function () {
    var by = {};
    fwds.forEach(function (f) { if (!by[f.chat_jid] || by[f.chat_jid].timestamp_ms <= f.timestamp_ms) by[f.chat_jid] = f; });
    return Object.keys(by).map(function (jid) { return by[jid]; });
  };
  Z.chat.lastForward = function (jid) {
    var best = null;
    fwds.forEach(function (f) { if (sameChat(f.chat_jid, jid) && (!best || f.timestamp_ms >= best.timestamp_ms)) best = f; });
    return best;
  };

  // A page of messages plus our forwards from the same stretch of time.
  function withForwards(jid, d) {
    var list = d.messages || [], ids = {}, oldest = d.next_cursor ? Infinity : 0;
    list.forEach(function (m) { ids[m.id] = true; if (d.next_cursor) oldest = Math.min(oldest, m.timestamp_ms); });
    return list.concat(fwds.filter(function (f) {
      return !ids[f.id] && f.timestamp_ms >= oldest && sameChat(f.chat_jid, jid);
    }).map(function (f) { return JSON.parse(JSON.stringify(f)); }));
  }

  // The selection rests on this chat: it is likely the next one to open.
  Z.chat.prefetch = function (c) {
    if (net.ready && c && !recent[c.jid] && !asking[c.jid]) newest(c.jid, function () {});
  };

  Z.on('ev:message_received', function (m) {
    var list = m && recent[m.chat_jid];
    if (!list || m.kind === 'reaction') return;
    for (var i = 0; i < list.length; i++) if (list[i].id === m.id) { list[i] = m; return; }
    if (list.length < WIN) list.push(m); else forgetRecent(m.chat_jid);
  });
  Z.on('ev:message_revoked', function (d) { if (d) forgetRecent(d.chat_jid); });
  Z.on('link', function (l) { if (l.state === 'closed') { recent = {}; recentOrder = []; } });

  function ChatView(chat, opts) {
    this.isChat = true;
    this.chat = chat;
    this.jid = chat.jid;
    this.group = chat.is_group || Z.isGroupJid(chat.jid);
    this.opts = opts;
    this.msgs = [];
    this.byId = {};
    this.cursor = null;
    this.hasOlder = false;
    this.sel = -1;
    this.ws = 0;
    this.we = 0;
    this.els = {};                // message id -> {el, sig, text}: what is in the DOM
    this.days = {};
    this.mode = null;            // {type: 'reply'|'edit', msg}
    this.presence = '';
    this.title = chat.name || Z.names.get(chat.jid);
    this.avatar = chat.jid;
    this.rec = null;              // voice recorder while recording
  }

  ChatView.prototype.sub = function () {
    if (this.rec) return 'recording audio…';
    if (this.presence) return this.presence;
    if (this.group) return this.members ? this.members + ' members' : 'Group';
    return Z.phoneOf(this.jid);
  };

  ChatView.prototype.mount = function (root) {
    var self = this;
    root.classList.add('chat-view');
    this.box = Z.el('div', 'msgs');
    this.bar = Z.el('div', 'bar hidden');
    this.recbar = Z.el('div', 'recbar hidden');
    this.tbox = Z.el('div', 'textbox');
    this.input = Z.el('textarea', 'composer');
    this.input.rows = 1;
    this.input.maxLength = 4096;
    this.input.placeholder = 'Message';
    this.input.addEventListener('input', function () { self.fit(); self.typing(); self.centre(); });
    this.tbox.appendChild(this.input);
    root.appendChild(this.box);
    root.appendChild(this.bar);
    root.appendChild(this.tbox);
    root.appendChild(this.recbar);
    if (this.group) {
      net.request('get_group_info', { group_jid: this.jid }, function (err, g) {
        if (!err && g && g.participants && self.msgs) { self.members = g.participants.length; ui.refresh(); }
      }, 20000);
    }

    var draft = Z.load('draft.' + this.jid, '');
    if (draft) this.input.value = draft;

    this.onMsg = function (m) { self.incoming(m); };
    this.onRevoke = function (d) { self.revoked(d); };
    this.onPresence = function (d) { self.presenceChanged(d); };
    this.onReady = function () { self.load(); };
    this.onVis = function () { if (!document.hidden) { self.markRead(); Z.notify.clear(self.jid); } };
    Z.on('ev:message_received', this.onMsg);
    Z.on('ev:message_revoked', this.onRevoke);
    Z.on('ev:presence_changed', this.onPresence);
    Z.on('ready', this.onReady);
    document.addEventListener('visibilitychange', this.onVis);
    Z.chat.current = this.jid;
    Z.notify.clear(this.jid);

    // A photo of unknown size pushes the rest down when it arrives.
    this.box.addEventListener('load', function (e) { self.photoIn(e.target); }, true);

    if (recent[this.jid] && !this.opts.focusId) {
      this.add(recent[this.jid]);
      this.render();
    } else {
      setTimeout(function () {
        if (self.msgs && !self.loaded && !self.box.firstChild) self.box.appendChild(Z.el('p', 'hint', 'Loading…'));
      }, 300);
    }
    this.load();
    this.focusComposer();
  };

  ChatView.prototype.destroy = function () {
    Z.off('ev:message_received', this.onMsg);
    Z.off('ev:message_revoked', this.onRevoke);
    Z.off('ev:presence_changed', this.onPresence);
    Z.off('ready', this.onReady);
    document.removeEventListener('visibilitychange', this.onVis);
    this.letGo();
    clearTimeout(this.typingTimer);
    clearTimeout(this.presenceTimer);
    clearTimeout(this.readTimer);
    clearTimeout(this.fillTimer);
    clearTimeout(this.renderTimer);
    if (this.rec) { this.rec.cancel(); this.rec = null; }
    Z.voice.stop();
    if (this.composing) this.sendPresence('paused');
    var v = this.input.value;
    if (v && (!this.mode || this.mode.type !== 'edit')) Z.save('draft.' + this.jid, v);
    else { try { localStorage.removeItem('oxz.draft.' + this.jid); } catch (e) { /* ignore */ } }
    if (Z.chat.current === this.jid) Z.chat.current = null;
    if (this.loaded) keepRecent(this.jid, this.msgs.filter(function (m) { return !m._tmp; }).slice(-PAGE));
    this.msgs = this.byId = null;
    this.els = this.days = {};
  };

  ChatView.prototype.resume = function () {
    Z.chat.current = this.jid;
    Z.notify.clear(this.jid);
    if (this.sel < 0) this.focusComposer();
    this.render('keep');
  };

  // ---------------------------------------------------------------- loading
  ChatView.prototype.load = function () {
    var self = this;
    if (!net.ready) return;
    newest(this.jid, function (err, d) {
      if (!self.msgs) return;
      if (err) { if (err.code !== 'offline') ui.fail('Messages', err); return; }   // offline: 'ready' loads again
      var old = self.msgs, oldById = self.byId, selId = self.selId(), fresh = d.messages || [], last = 0;
      self.loaded = true;
      self.msgs = [];
      self.byId = {};
      fresh.forEach(function (m) {
        last = Math.max(last, m.timestamp_ms);
        // Keep what the app itself knows about a message (votes, "edited").
        if (oldById[m.id]) Z.each(oldById[m.id], function (k, v) { if (k.charAt(0) === '_' && !(k in m)) m[k] = v; });
      });
      self.add(fresh);
      // Still being sent, or arrived while the answer was on its way.
      self.add(old.filter(function (m) { return !self.byId[m.id] && (m._tmp || (m._live && m.timestamp_ms >= last)); }));
      if (selId != null && self.indexOf(selId) >= 0) self.sel = self.indexOf(selId);
      self.cursor = d.next_cursor || null;
      self.hasOlder = !!self.cursor;
      if (self.opts.focusId) self.seek(self.opts.focusId, 8);
      else self.render();
      self.markRead();
    });
  };

  // Keep `msgs` sorted, ids unique; reaction rows never become bubbles.
  ChatView.prototype.add = function (list) {
    var added = 0;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || m.kind === 'reaction') continue;
      if (this.byId[m.id]) { this.merge(this.byId[m.id], m); continue; }
      this.byId[m.id] = m;
      this.msgs.push(m);
      added++;
    }
    this.msgs.sort(function (a, b) { return a.timestamp_ms - b.timestamp_ms; });
    return added;
  };

  ChatView.prototype.merge = function (old, m) {
    Z.each(m, function (k, v) { old[k] = v; });
  };

  // step: the user is waiting at the top, so select the first new message.
  ChatView.prototype.loadOlder = function (step) {
    var self = this;
    if (!this.hasOlder) return;
    if (step) this.stepUp = true;
    if (this.loadingOlder) return;
    this.loadingOlder = true;
    if (step) this.render('keep');
    var firstId = this.msgs.length ? this.msgs[0].id : null;
    net.request('list_messages', { chat_jid: this.jid, limit: PAGE, before: this.cursor }, function (err, d) {
      if (!self.msgs) return;
      var go = self.stepUp, selId = self.selId();
      self.loadingOlder = self.stepUp = false;
      if (err) { if (go) ui.fail('Older messages', err); self.render('keep'); return; }
      self.cursor = d.next_cursor || null;
      self.hasOlder = !!self.cursor && (d.messages || []).length > 0;
      self.add(withForwards(self.jid, d).filter(function (m) { return !m._fwd || !self.byId[m.id]; }));
      // Select the message just above the one that was first.
      var idx = self.indexOf(firstId);
      go = go && (self.sel <= 0 || selId === firstId);
      if (go) self.sel = idx > 0 ? idx - 1 : 0;
      else if (selId != null) self.sel = self.indexOf(selId);
      self.render(go ? 'up' : 'keep');
    });
  };

  // Page back up to `pages` times looking for a message id.
  ChatView.prototype.seek = function (id, pages) {
    var idx = this.indexOf(id);
    if (idx >= 0) { this.sel = idx; this.blurComposer(); this.render('down'); return; }
    if (!this.hasOlder || pages <= 0) {
      ui.toast('That message is further back than loaded history');
      this.render();
      return;
    }
    var self = this;
    net.request('list_messages', { chat_jid: this.jid, limit: 50, before: this.cursor }, function (err, d) {
      if (!self.msgs) return;
      if (err) { ui.fail('Messages', err); self.render(); return; }
      self.cursor = d.next_cursor || null;
      self.hasOlder = !!self.cursor && (d.messages || []).length > 0;
      self.add(withForwards(self.jid, d).filter(function (m) { return !m._fwd || !self.byId[m.id]; }));
      self.seek(id, pages - 1);
    });
  };

  ChatView.prototype.selId = function () { return this.sel >= 0 && this.msgs[this.sel] ? this.msgs[this.sel].id : null; };

  ChatView.prototype.indexOf = function (id) {
    if (id == null) return -1;
    for (var i = 0; i < this.msgs.length; i++) if (this.msgs[i].id === id) return i;
    return -1;
  };

  // ---------------------------------------------------------------- events
  ChatView.prototype.incoming = function (m) {
    if (!m || m.chat_jid !== this.jid || !this.msgs) return;
    if (m.kind === 'reaction') return;
    var known = !!this.byId[m.id];
    if (!known && m.from_me) {
      // Our own send coming back: drop the optimistic copy.
      for (var i = this.msgs.length - 1; i >= 0; i--) {
        var t = this.msgs[i];
        if (t._tmp && (t.text || null) === (m.text || null) && (t.kind === m.kind || (t._file && m.media))) {
          this.msgs.splice(i, 1); delete this.byId[t.id]; break;
        }
      }
    }
    var selId = this.selId();
    if (!known) m._live = true;
    this.add([m]);
    if (selId != null) this.sel = this.indexOf(selId);
    if (known) this.updateOne(m.id);
    else this.render(selId == null ? 'glide' : 'keep');
    if (!m.from_me && !known) {
      if (this.group && this.presence) this.presence = '';
      this.markRead();
    }
  };

  ChatView.prototype.revoked = function (d) {
    if (!d || d.chat_jid !== this.jid || !this.byId) return;
    var m = this.byId[d.message_id];
    if (!m) return;
    m.kind = 'revoked';
    m.text = null;
    m.reactions = [];
    this.updateOne(m.id);
  };

  ChatView.prototype.presenceChanged = function (d) {
    if (!d || d.chat_jid !== this.jid) return;
    var self = this, who = this.group ? Z.names.get(d.sender_jid) + ' ' : '';
    var text = {
      composing: who + 'typing…',
      recording: who + 'recording…',
      available: this.group ? '' : 'online'
    }[d.state] || '';
    this.presence = text;
    clearTimeout(this.presenceTimer);
    if (d.state === 'composing' || d.state === 'recording') {
      this.presenceTimer = setTimeout(function () { self.presence = ''; ui.refresh(); }, 15000);
    }
    if (ui.top() === this) ui.refresh();
  };

  // Read receipts for what is on screen: through the newest message we hold
  // (the daemon wants an id from the chat's newest second).
  ChatView.prototype.markRead = function () {
    var self = this;
    if (!Z.settings.readReceipts || document.hidden || !this.msgs || !net.ready) return;
    var newest = null, unseen = false, last = this.msgs.length ? this.msgs[this.msgs.length - 1].timestamp_ms : 0;
    for (var i = this.msgs.length - 1; i >= 0; i--) {
      var m = this.msgs[i];
      if (!Z.chats.readable(m)) continue;
      if (!newest) newest = m;
      if (!m.from_me) { unseen = m.id !== this.readThrough; break; }
    }
    if (!newest || (!unseen && !this.chat.unread_count && !this.chat.manually_unread)) return;
    clearTimeout(this.readTimer);
    this.readTimer = setTimeout(function () {
      if (!self.msgs || document.hidden) return;
      Z.chats.markRead(self.jid, newest.id, function (err) {
        if (err) { Z.log('!!', 'mark_read: ' + err.message); return; }
        for (var j = self.msgs ? self.msgs.length - 1 : -1; j >= 0; j--) {
          if (!self.msgs[j].from_me) { self.readThrough = self.msgs[j].id; break; }
        }
        self.chat.unread_count = 0;
        self.chat.manually_unread = false;
      }, last);
    }, 600);
  };

  // ---------------------------------------------------------------- rendering
  // how: null (follow the end / selection), 'up' / 'down' (align the
  // selection for that direction), 'keep' (keep the scroll position),
  // 'glide' (scroll smoothly to the end).
  // Draws what the screen needs; fill() adds the rest around it.
  ChatView.prototype.render = function (how) {
    if (!this.box || !this.msgs) return;
    var n = this.msgs.length;
    if (this.sel >= n) this.sel = n - 1;
    var at = this.sel < 0 ? n - 1 : this.sel;
    var lo = Math.max(0, at), hi = Math.min(n, lo + 1), px, room = this.box.clientHeight || 240;
    for (px = 0; lo > 0 && px < room; lo--) px += this.guess(lo - 1);
    for (px = 0; hi < n && px < room; hi++) px += this.guess(hi);
    while (lo > 0 && at - lo < WIN >> 1 && this.els[this.msgs[lo - 1].id]) lo--;
    while (hi < n && hi - at < WIN >> 1 && this.els[this.msgs[hi].id]) hi++;
    this.draw(lo, hi, how === 'glide');
    this.highlight(how || 'down', false, how === 'keep');
    ui.refresh();
  };

  // Rough height of a message, to decide how many to draw at once.
  ChatView.prototype.guess = function (i) {
    var m = this.msgs[i];
    return 26 + 20 * Math.ceil((m.text || '').length / 30) + (m.media ? 60 : 0);
  };

  // Everything a bubble shows, except its text (compared on its own).
  ChatView.prototype.sigOf = function (m, i) {
    var q = m.reply_to_id && this.byId[m.reply_to_id];
    return JSON.stringify([m.kind, m.status, m.timestamp_ms, m._edited, m._tmp, m.reactions, m.poll, m._votes, m.media,
      m.media ? Z.media.has(m) : 0, this.tailed(i), this.group && !m.from_me ? Z.names.get(m.sender_jid) : 0,
      q ? [q.from_me, q.kind, Z.names.get(q.sender_jid), (q.text || '').slice(0, 60)] : m.reply_to_id]);
  };

  // A redrawn bubble takes over the photo already on the screen.
  function keepPhoto(el, old) {
    var a = old && old.el.querySelector('.photo:not(.empty)'), b = a && el.querySelector('.photo:not(.empty)');
    if (b && a.querySelector('img')) b.parentNode.replaceChild(a, b);
    return el;
  }

  // Put messages lo..hi-1 in the DOM. The end (or the selected message) stays
  // where it is on the screen.
  ChatView.prototype.draw = function (lo, hi, glide) {
    var box = this.box, msgs = this.msgs, n = msgs.length, old = this.els, els = {}, days = {}, nodes = [];
    if (lo === 0 && (this.hasOlder || this.loadingOlder)) {
      if (!this.olderEl) this.olderEl = Z.el('div', 'older');
      var label = this.loadingOlder ? 'Loading…' : '↑ Older messages';
      if (this.olderEl.textContent !== label) this.olderEl.textContent = label;
      nodes.push(this.olderEl);
    }
    if (!n) nodes.push(Z.el('p', 'hint', this.hasOlder ? '' : 'No messages yet. Say hi!'));
    var prevDay = lo > 0 ? Z.dayStart(msgs[lo - 1].timestamp_ms) : null, ref = null;
    for (var i = lo; i < hi; i++) {
      var m = msgs[i], day = Z.dayStart(m.timestamp_ms);
      if (day !== prevDay) {
        var text = Z.day(m.timestamp_ms), d = this.days[day];
        if (!d || d.textContent !== text) { d = Z.el('div', 'day'); d.appendChild(Z.el('span', '', text)); }
        days[day] = d;
        nodes.push(d);
        prevDay = day;
      }
      var sig = this.sigOf(m, i), e = old[m.id];
      if (!e || e.sig !== sig || e.text !== m.text) {
        e = { el: keepPhoto(this.msgEl(m, i), e), sig: sig, text: m.text };
        if (i === this.sel) e.el.classList.add('sel');
      } else if (e.el.parentNode === box && (!ref || i === this.sel)) ref = e.el;
      if (e.el.dataset.i !== String(i)) e.el.dataset.i = i;
      els[m.id] = e;
      nodes.push(e.el);
    }
    var at = ui.at(box), was = ref ? ref.offsetTop : 0, near = this.we > this.ws && box.scrollHeight - at < box.clientHeight * 2;
    this.els = els;
    this.days = days;
    this.ws = lo;
    this.we = hi;
    ui.sync(box, nodes);
    if (ref && ref.offsetTop !== was) { box._glideTo = null; at += ref.offsetTop - was; box.scrollTop = at; }
    if (this.sel < 0) ui.scrollTo(box, box.scrollHeight, glide && near);
    this.fillSoon();
  };

  // Keep messages ready on both sides, so moving never waits for layout.
  ChatView.prototype.fillSoon = function () {
    var self = this;
    clearTimeout(this.fillTimer);
    this.fillTimer = setTimeout(function () { self.fill(); }, 30);
  };
  ChatView.prototype.fill = function () {
    if (!this.msgs || this.root.classList.contains('hidden')) return;
    var n = this.msgs.length, at = this.sel < 0 ? n - 1 : this.sel, lo = this.ws, hi = this.we, px;
    var half = (WIN >> 1) - 4, near = half >> 1;   // 4: the most one step adds
    var up = lo > 0 && at - lo < half, down = hi < n && hi - at < half;
    if (!this.filling && !(up && at - lo < near) && !(down && hi - at < near)) return;
    this.filling = up || down;
    if (!this.filling) return;
    if (ui.busy(this.box)) return this.fillSoon();
    if (up && (!down || at - lo <= hi - at)) {
      for (px = 0, up = 0; lo > 0 && up < 4 && px < 400; up++) px += this.guess(--lo);
      if (hi - lo > WIN) hi = lo + WIN;
    } else {
      for (px = 0, down = 0; hi < n && down < 4 && px < 400; down++) px += this.guess(hi++);
      if (hi - lo > WIN) lo = hi - WIN;
    }
    this.draw(lo, hi);
  };

  ChatView.prototype.photoIn = function (im) {
    if (!this.msgs || !im || im.tagName !== 'IMG' || im._sized) return;
    im._sized = true;
    var box = this.box, sel = this.selEl();
    if (this.sel < 0) ui.scrollTo(box, box.scrollHeight);
    else if (sel && im.parentNode.parentNode.parentNode.offsetTop < sel.offsetTop) ui.scrollTo(box, ui.at(box) + im.offsetHeight);
  };

  // First of a run from one sender (or of a day): gets a tail and a name.
  ChatView.prototype.tailed = function (i) {
    var m = this.msgs[i], p = this.msgs[i - 1];
    return !p || p.from_me !== m.from_me || p.sender_jid !== m.sender_jid || p.kind === 'system' ||
      Z.dayStart(p.timestamp_ms) !== Z.dayStart(m.timestamp_ms);
  };

  ChatView.prototype.msgEl = function (m, i) {
    var self = this, tail = this.tailed(i), type = Z.media.typeOf(m);
    var row = Z.el('div', 'msg' + (m.from_me ? ' me' : '') + (m.kind === 'revoked' ? ' gone' : '') +
      (m.kind === 'system' ? ' system' : '') + (tail && m.kind !== 'system' ? ' tailed' : ''));
    row.dataset.i = i;
    var b = Z.el('div', 'bubble');
    if (this.group && !m.from_me && m.kind !== 'system' && tail) {
      if (!Z.names.has(m.sender_jid)) Z.names.lookup(m.sender_jid, function () { self.scheduleRender(); });
      var who = Z.el('div', 'who', Z.names.get(m.sender_jid));
      who.style.color = Z.avatar.color(m.sender_jid);
      b.appendChild(who);
    }
    if (m.reply_to_id) {
      var q = this.byId[m.reply_to_id], quote = Z.el('div', 'quote'), qb = Z.el('div', 'qbody');
      qb.appendChild(Z.el('div', 'qwho', q ? (q.from_me ? 'You' : Z.names.get(q.sender_jid)) : 'Reply'));
      qb.appendChild(Z.el('div', 'qtext', q ? Z.line(Z.msgText(q), 60) : 'An earlier message'));
      quote.appendChild(qb);
      b.appendChild(quote);
    }
    var text = m.text || '';
    if (type) {
      b.appendChild(Z.media.block(m, function () { self.updateOne(m.id); }));
    } else {
      text = Z.msgText(m);
    }
    if (m.kind === 'poll' && m.poll) text = '';
    var textEl = text ? b.appendChild(Z.el('div', 'text', text)) : null;
    if (m.kind === 'poll' && m.poll) {
      b.appendChild(this.pollEl(m));
    }
    var metaEl = Z.el('span', 'meta' + (textEl ? '' : ' below'), (m._edited ? 'edited ' : '') + Z.hm(m.timestamp_ms));
    if (m.from_me && m.kind !== 'revoked' && m.kind !== 'system') {
      metaEl.appendChild(Z.tick(m.status));
    }
    // Floated after the text: on its last line when it fits, else below it.
    if (m.kind !== 'system') (textEl || b).appendChild(metaEl);   // notices stay one quiet line
    row.appendChild(b);
    if (m.reactions && m.reactions.length) {
      var counts = {}, order = [];
      m.reactions.forEach(function (r) {
        if (!r.emoji) return;
        if (!counts[r.emoji]) { counts[r.emoji] = 0; order.push(r.emoji); }
        counts[r.emoji]++;
      });
      if (order.length) {
        row.appendChild(Z.el('div', 'reacts', order.map(function (e) {
          return e + (counts[e] > 1 ? counts[e] : '');
        }).join(' ')));
      }
    }
    return row;
  };

  // A poll's question and choices. Votes come from get_poll (a local lookup in
  // the daemon): once when first drawn, again when selected and after voting.
  ChatView.prototype.pollEl = function (m) {
    var el = Z.el('div', 'poll'), votes = m._votes, many = m.poll.selectable_count !== 1;
    if (!m._votesAt) this.loadVotes(m);
    el.appendChild(Z.el('div', 'q', m.poll.question));
    m.poll.options.forEach(function (name, k) {
      var v = votes && votes[k], opt = Z.el('div', 'opt');
      opt.appendChild(Z.el('span', 'mark' + (many ? ' many' : '') + (v && v.mine ? ' yes' : '')));
      opt.appendChild(Z.el('span', 'on', name));
      if (v) opt.appendChild(Z.el('span', 'n', String(v.n)));
      el.appendChild(opt);
    });
    el.appendChild(Z.el('div', 'how', many ? 'Choose one or more' : 'Choose one'));
    return el;
  };

  ChatView.prototype.loadVotes = function (m) {
    var self = this, own = net.ownJid();
    if (m._tmp || !net.ready) return;
    m._votesAt = Date.now();
    net.request('get_poll', { chat_jid: this.jid, poll_id: m.id }, function (err, p) {
      if (err || !p || !p.options || !self.msgs) return;
      var votes = [];
      p.options.forEach(function (o) {
        votes[o.index] = { n: o.vote_count || 0,
          mine: (o.voters || []).some(function (v) { return v === 'me' || Z.bareJid(v) === own; }) };
      });
      if (JSON.stringify(votes) === JSON.stringify(m._votes)) return;
      m._votes = votes;
      self.updateOne(m.id);
    }, 15000);
  };

  ChatView.prototype.scheduleRender = function () {
    var self = this;
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(function () { if (self.msgs) self.render('keep'); }, 300);
  };

  // Redraw one message (also for what its signature does not cover, such as a
  // voice message's progress).
  ChatView.prototype.updateOne = function (id) {
    var i = this.msgs ? this.indexOf(id) : -1, e = this.els[id];
    if (i < 0 || !e || !e.el.parentNode) return;
    var m = this.msgs[i], box = this.box, el = keepPhoto(this.msgEl(m, i), e), sel = this.selEl(), was = sel ? sel.offsetTop : 0;
    if (i === this.sel) el.classList.add('sel');
    box.replaceChild(el, e.el);
    this.els[id] = { el: el, sig: this.sigOf(m, i), text: m.text };
    if (this.sel < 0) { if (!ui.gliding(box)) ui.scrollTo(box, box.scrollHeight); }
    else if (i !== this.sel && sel && sel.offsetTop !== was) ui.scrollTo(box, ui.at(box) + sel.offsetTop - was);
  };

  ChatView.prototype.selEl = function () {
    var e = this.sel >= 0 && this.msgs[this.sel] && this.els[this.msgs[this.sel].id];
    return e ? e.el : null;
  };

  ChatView.prototype.highlight = function (dir, smooth, still) {
    var el = this.selEl();
    ui.unmark(this.box, el);
    if (!el) return;
    el.classList.add('sel');
    var m = this.msgs[this.sel];
    if (m.kind === 'poll' && m.poll && Date.now() - (m._votesAt || 0) > 5000) this.loadVotes(m);
    if (still) return;
    var box = this.box, top = el.offsetTop, bottom = top + el.offsetHeight, h = box.clientHeight, at = ui.at(box);
    if (top >= at && bottom <= at + h) return;
    // Moving up shows a message's end first; moving down shows its start.
    ui.scrollTo(box, dir === 'up' ? Math.max(top - 4, bottom - h + 4) : top - 4, smooth);
  };

  // ---------------------------------------------------------------- navigation
  // Grow the composer with its text, up to three lines. Call after every
  // change to input.value.
  ChatView.prototype.fit = function () {
    var input = this.input, rem = parseFloat(document.documentElement.style.fontSize) || 10;
    var line = 2.2 * rem, lines = 1;
    if (input.value) {       // measuring costs a layout of the whole screen
      input.style.height = 'auto';
      lines = Math.max(1, Math.round((input.scrollHeight - rem) / line));
    }
    var grew = lines !== this.lines;
    this.lines = lines;
    input.style.height = 3.4 * rem + (Math.min(lines, 3) - 1) * line + 'px';
    input.style.overflowY = lines > 3 ? 'auto' : 'hidden';
    if (this.sel < 0 && grew) ui.scrollTo(this.box, this.box.scrollHeight);
  };

  // Up inside wrapped text moves the cursor; from the first line (the cursor
  // did not move) it goes to the messages.
  ChatView.prototype.upInText = function () {
    var self = this, input = this.input, at = input.selectionStart;
    if (this.sel >= 0 || this.lines < 2 || !at) return false;
    setTimeout(function () {
      if (self.msgs && self.sel < 0 && ui.top() === self && input.selectionStart === at) self.up();
    }, 60);
    return true;
  };

  // The centre key is SEND with text and the microphone without.
  ChatView.prototype.centre = function () {
    var has = !!this.input.value.trim();
    if (has !== this.hasText) { this.hasText = has; ui.refresh(); }
  };

  // OK in the composer: let go and it sends, hold it and Kaizen listens. So the
  // send waits for the key to come up. A repeat without a press of our own is
  // the key that opened this chat, still down.
  var HOLD = 2000;
  ChatView.prototype.press = function (e) {
    var self = this;
    if (e && e.repeat || this.holding) return;
    this.holding = setTimeout(function () {
      self.holding = null;
      if (self.msgs && ui.top() === self && self.sel < 0 && !self.rec) self.dictate();
    }, HOLD);
  };
  ChatView.prototype.keyup = function (k) {
    if (k !== 'Enter' || !this.holding) return;
    this.letGo();
    if (this.sel >= 0 || this.rec) return;
    if (this.input.value.trim()) this.submit(); else ui.toast('Hold OK to speak', 1500);
  };
  ChatView.prototype.letGo = function () { clearTimeout(this.holding); this.holding = null; };

  // Speak instead of typing: Kaizen listens and its words land at the cursor.
  ChatView.prototype.dictate = function () {
    var self = this, input = this.input;
    if (input.value) Z.save('draft.' + this.jid, input.value);   // the phone may close us meanwhile
    ui.dictate(function (text) {
      if (!self.msgs) return Z.save('draft.' + self.jid, (Z.load('draft.' + self.jid, '') + ' ' + text).trim());
      self.sel = -1;
      self.insertText(ui.spaced(input, text));
      self.render();
    }, function () { if (self.msgs && ui.top() === self && self.sel < 0) self.focusComposer(); });
  };

  ChatView.prototype.focusComposer = function () {
    var input = this.input;
    this.fit();
    this.tbox.classList.add('focused');
    setTimeout(function () { input.focus(); }, 0);
  };

  ChatView.prototype.blurComposer = function () {
    this.input.blur();
    this.tbox.classList.remove('focused');
  };

  ChatView.prototype.up = function () {
    var n = this.msgs.length;
    if (this.sel < 0) {
      if (!n) { this.loadOlder(true); return; }
      this.blurComposer();
      this.sel = n - 1;
      this.highlight('up', true);
      ui.refresh();
      return;
    }
    var el = this.selEl(), box = this.box;
    var at = ui.at(box);
    if (el && el.offsetTop < at - 2) { ui.scrollTo(box, at - box.clientHeight * 0.6, true); return; }
    if (this.sel === 0) { this.loadOlder(true); return; }
    this.sel--;
    if (this.sel < this.ws) this.render('up');
    else { this.highlight('up', true); ui.refresh(); this.fillSoon(); }
    // Fetch the next page before the top comes into view.
    if (this.sel < 10) this.loadOlder(false);
  };

  ChatView.prototype.down = function () {
    if (this.sel < 0) return;
    var el = this.selEl(), box = this.box;
    var at = ui.at(box);
    if (el && el.offsetTop + el.offsetHeight > at + box.clientHeight + 2) {
      ui.scrollTo(box, at + box.clientHeight * 0.6, true);
      return;
    }
    if (this.sel >= this.msgs.length - 1) { this.toComposer(); return; }
    this.sel++;
    if (this.sel >= this.we) this.render('down');
    else { this.highlight('down', true); ui.refresh(); this.fillSoon(); }
  };

  ChatView.prototype.toComposer = function () {
    this.sel = -1;
    this.render('glide');
    this.focusComposer();
  };

  // Soft keys (as in solid-telekram):
  //   composer          +  ·  SEND (held: dictation; empty: microphone)  ·  ⋮
  //   message selected  ↓  ·  INFO / VIEW / PLAY / OPEN  ·  ⋮
  //   voice playing     Rewind  ·  PAUSE  ·  1.5x
  //   recording         Send  ·  PAUSE / RESUME  ·  Cancel
  ChatView.prototype.sk = function () {
    if (this.rec) return ['Send', this.rec.paused() ? 'Resume' : 'Pause', 'Cancel'];
    var m = this.sel >= 0 ? this.msgs[this.sel] : null;
    if (m) {
      if (Z.voice.active(m.id)) {
        var st = Z.voice.state(m.id);
        return ['Rewind', st.playing ? 'ic:pause' : 'ic:play', (Z.voice.speed >= 2 ? 1 : Z.voice.speed + 0.5) + 'x'];
      }
      return ['ic:down', Z.media.verb(m) || (m.kind === 'poll' ? 'Vote' : 'Info'), 'ic:more'];
    }
    var say = !this.input.value.trim();
    if (this.mode) return ['Cancel', say ? 'svg:mic' : this.mode.type === 'edit' ? 'Save' : 'Send', 'ic:more'];
    return ['ic:add', say ? 'svg:mic' : 'Send', 'ic:more'];
  };

  ChatView.prototype.key = function (k, e) {
    var self = this, m = this.sel >= 0 ? this.msgs[this.sel] : null;
    if (this.rec) return this.recKey(k);
    if (m && Z.voice.active(m.id)) {
      switch (k) {
        case 'SoftLeft': Z.voice.rewind(); return true;
        case 'SoftRight': Z.voice.cycleSpeed(); return true;
        case 'Enter': Z.voice.toggle(m); return true;
        case 'Back': Z.voice.stop(); return true;
      }
    }
    switch (k) {
      case 'ArrowUp':
        if (this.upInText()) return false;
        this.up();
        return true;
      case 'ArrowDown':
        if (this.sel < 0 && this.lines > 1) return false;   // the text field moves its cursor
        this.down();
        return true;
      case 'Enter':
        if (m) this.enter(m); else this.press(e);
        return true;
      case 'SoftLeft':
        if (m) this.toComposer();
        else if (this.mode) this.setMode(null);
        else this.insertMenu();
        return true;
      case 'SoftRight':
        if (m) this.actions(m); else this.options();
        return true;
      case '5':
        if (m && Z.media.typeOf(m)) { this.openMedia(m); return true; }
        return false;
      case 'Back':
        if (this.sel < 0 && this.mode) { this.setMode(null); return true; }
        return false;   // leave the chat
    }
    // Typing while a message is selected: go back to the composer.
    if (m && e && e.key && e.key.length === 1) {
      this.toComposer();
      this.input.focus();   // now, so this first character is not lost
      return false;
    }
    return false;
  };

  // Enter on a message: media opens; polls vote; anything else shows info.
  ChatView.prototype.enter = function (m) {
    if (m.kind === 'revoked') return this.info(m);
    if (Z.media.typeOf(m)) return this.openMedia(m);
    if (m.kind === 'poll' && !m._tmp) return this.vote(m);
    this.info(m);
  };

  ChatView.prototype.vote = function (m) {
    var self = this;
    Z.more.poll(this.jid, m, function () {
      // The daemon stores our vote a moment after accepting it.
      setTimeout(function () { if (self.msgs) self.loadVotes(m); }, 1000);
    });
  };

  // ---------------------------------------------------------------- voice recording
  ChatView.prototype.record = function () {
    var self = this;
    if (this.rec) return;
    this.blurComposer();
    var rec = Z.media.recorder(function (sec) { self.recShow(sec); });
    rec.onLimit = function (blob) { self.recDone(blob); };
    rec.start(function (err) {
      if (err) { ui.fail('Voice message', err); return; }
      if (!self.msgs) { rec.cancel(); return; }
      self.rec = rec;
      self.recbar.classList.remove('hidden');
      self.tbox.classList.add('hidden');
      self.recShow(0);
      ui.refresh();
    });
  };

  ChatView.prototype.recShow = function (sec) {
    var bar = this.recbar;
    bar.innerHTML = '';
    bar.className = 'recbar' + (this.rec && this.rec.paused() ? ' paused' : '');
    bar.appendChild(Z.el('span', 'dot'));
    bar.appendChild(Z.icon('mic'));
    bar.appendChild(document.createTextNode(Z.media.clock(sec)));
  };

  ChatView.prototype.recEnd = function () {
    this.rec = null;
    this.recbar.classList.add('hidden');
    this.tbox.classList.remove('hidden');
    this.toComposer();
  };

  ChatView.prototype.recDone = function (blob) {
    this.recEnd();
    if (blob) this.sendFile(blob, { ptt: true, kind: 'audio', name: 'voice.ogg' });
    else ui.toast('Too short');
  };

  ChatView.prototype.recKey = function (k) {
    var self = this, rec = this.rec;
    switch (k) {
      case 'SoftLeft': rec.finish(function (blob) { self.recDone(blob); }); return true;
      case 'Enter':
        if (rec.paused()) rec.resume(); else rec.pause();
        this.recShow(rec.seconds());
        ui.refresh();
        return true;
      case 'SoftRight': case 'Back':
        rec.cancel();
        this.recEnd();
        ui.toast('Voice message discarded');
        return true;
    }
    return true;
  };

  // ---------------------------------------------------------------- composing
  ChatView.prototype.setMode = function (type, msg) {
    if (this.mode && this.mode.type === 'edit' && type !== 'edit') this.input.value = '';
    this.mode = type ? { type: type, msg: msg } : null;
    if (!type) {
      this.bar.classList.add('hidden');
    } else {
      var who = msg.from_me ? 'You' : Z.names.get(msg.sender_jid), qb = Z.el('div', 'qbody');
      qb.appendChild(Z.el('div', 'qwho', type === 'edit' ? 'Edit message' : who));
      qb.appendChild(Z.el('div', 'qtext', Z.line(Z.msgText(msg), 50)));
      this.bar.innerHTML = '';
      this.bar.appendChild(qb);
      this.bar.classList.remove('hidden');
      if (type === 'edit') this.input.value = msg.text || '';
    }
    this.fit();
    ui.refresh();
  };

  ChatView.prototype.sendPresence = function (state) {
    if (!Z.settings.typing) return;
    net.request('set_presence', { chat_jid: this.jid, state: state });
  };

  ChatView.prototype.typing = function () {
    var self = this, now = Date.now();
    if (!this.input.value) return;
    if (!this.composing || now - this.composing > 8000) {
      this.composing = now;
      this.sendPresence('composing');
    }
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(function () {
      self.composing = 0;
      self.sendPresence('paused');
    }, 5000);
  };

  ChatView.prototype.submit = function () {
    var self = this, text = this.input.value.trim();
    if (!text) return;
    if (this.mode && this.mode.type === 'edit') {
      var target = this.mode.msg;
      ui.req('edit_message', { chat_jid: this.jid, message_id: target.id, new_text: text }, 'Edit', function () {
        target.text = text;
        target._edited = true;
        self.updateOne(target.id);
        ui.toast('Edited');
      });
      this.input.value = '';
      this.setMode(null);
      return;
    }
    var params = { to: this.jid, message: text };
    var reply = this.mode && this.mode.type === 'reply' ? this.mode.msg : null;
    if (reply) params.reply_to = reply.id;
    var own = net.ownJid();
    var temp = {
      id: 'tmp-' + (tmpId++), _tmp: true, chat_jid: this.jid, sender_jid: own, from_me: true,
      timestamp_ms: Date.now(), text: text, kind: 'text', status: 'pending',
      reply_to_id: reply ? reply.id : null, reactions: []
    };
    this.input.value = '';
    clearTimeout(this.typingTimer);
    this.composing = 0;
    this.setMode(null);
    this.add([temp]);
    this.sel = -1;
    this.render('glide');
    net.request('send_text', params, function (err, d) { self.settle(temp, err, d); }, 30000);
  };

  ChatView.prototype.openMedia = function (m) {
    var self = this;
    Z.media.open(m, {
      forward: function (x) { self.forward(x); },
      update: function () { if (self.msgs) self.updateOne(m.id); },
      done: function () { if (Z.media.typeOf(m) === 'photo') self.scheduleRender(); }
    });
  };

  // Ask for a caption (and photo vs. document), then send.
  ChatView.prototype.attach = function (blob, name, path, fromFiles) {
    var self = this, type = blob.type || '';
    var visual = /^(image\/(jpeg|png|gif)|video\/(mp4|3gpp))/.test(type);
    if (/^audio\//.test(type)) fromFiles = false;
    var kind = !visual ? 'document' : /^image/.test(type) ? 'image' : 'video';
    function go(asDoc) {
      ui.prompt(asDoc ? 'Send ' + Z.clip(name || 'file', 20) : 'Caption (optional)', {
        allowEmpty: true, max: 1024, ok: 'Send', placeholder: asDoc ? 'Caption (optional)' : 'Add a caption',
        note: (name ? Z.clip(name, 34) + ' · ' : '') + Z.bytes(blob.size)
      }, function (caption) {
        self.sendFile(blob, { name: name, path: path, caption: caption, asDoc: asDoc, kind: asDoc ? 'document' : kind });
      });
    }
    if (visual && fromFiles) {
      ui.menu('Send as', [
        { label: kind === 'image' ? 'Photo' : 'Video', run: function () { go(false); } },
        { label: 'Document (original quality)', run: function () { go(true); } }
      ]);
    } else go(!visual);
  };

  // Optimistic bubble, then upload. o: {name, path, caption, asDoc, ptt, kind}
  ChatView.prototype.sendFile = function (blob, o) {
    var self = this;
    var temp = {
      id: 'tmp-' + (tmpId++), _tmp: true, _file: true, chat_jid: this.jid, sender_jid: net.ownJid(), from_me: true,
      timestamp_ms: Date.now(), text: o.caption || null, kind: o.kind || 'document', status: 'pending',
      reply_to_id: null, reactions: [],
      media: { mime_type: blob.type || '', filename: o.asDoc ? o.name : null, size_bytes: blob.size }
    };
    this.add([temp]);
    this.sel = -1;
    this.render();
    this.focusComposer();
    Z.media.send(this.jid, blob, o, function (err, d) {
      self.settle(temp, err, d);
    });
  };

  // An optimistic message got its answer.
  ChatView.prototype.settle = function (temp, err, d) {
    if (!this.msgs) return;
    var i = this.indexOf(temp.id);
    if (err) {
      if (i >= 0) { temp.status = 'failed'; this.updateOne(temp.id); }
      ui.fail('Not sent', err);
      return;
    }
    if (this.byId[d.id]) {          // the event beat the reply
      if (i >= 0) this.msgs.splice(i, 1);
      delete this.byId[temp.id];
      this.render(this.sel < 0 ? null : 'keep');
      return;
    }
    delete this.byId[temp.id];
    this.els[d.id] = this.els[temp.id];
    delete this.els[temp.id];
    temp.id = d.id;
    temp._tmp = false;
    temp.timestamp_ms = d.timestamp_ms || temp.timestamp_ms;
    temp.status = d.enqueued ? 'pending' : 'sent';
    this.byId[d.id] = temp;
    this.updateOne(d.id);
  };

  ChatView.prototype.insertText = function (s) {
    var input = this.input, v = input.value, pos = input.selectionStart;
    if (pos == null) pos = v.length;
    input.value = v.slice(0, pos) + s + v.slice(pos);
    this.focusComposer();
    this.centre();
    try { input.setSelectionRange(pos + s.length, pos + s.length); } catch (e) { /* ignore */ }
  };

  // Insert: a grid of round icons (Contact, Emoji, Photo, Video, File,
  // Audio, Voice, Location, Poll). Number keys pick directly.
  ChatView.prototype.insertMenu = function () {
    var self = this;
    ui.grid('Insert', [
      { label: 'Contact', svg: 'person', color: '#6f7f93', run: function () { Z.share.pickFor(self.chat); } },
      { label: 'Emoji', svg: 'smile', color: '#b08d3c', run: function () { self.emoji(); } },
      { label: 'Photo', svg: 'photo', color: '#a8606a', run: function () {
        Z.media.pickActivity(['image/*'], function (blob, name) { self.attach(blob, name, '', false); });
      } },
      { label: 'Video', svg: 'video', color: '#7d6f93', run: function () {
        Z.media.pickActivity(['video/*'], function (blob, name) { self.attach(blob, name, '', false); });
      } },
      { label: 'File', svg: 'file', color: '#b8704a', run: function () {
        Z.media.browse(function (file, name, path) { self.attach(file, name, path, true); });
      } },
      { label: 'Audio', svg: 'music', color: '#94677f', run: function () {
        Z.media.pickActivity(['audio/*'], function (blob, name, path) { self.attach(blob, name, path, true); });
      } },
      { label: 'Voice', svg: 'mic', color: '#5d7d86', run: function () { self.record(); } },
      { label: 'Location', svg: 'place', color: '#5d7f5f', run: function () { Z.more.sendLocation(self.jid); } },
      { label: 'Poll', svg: 'poll', color: '#8a7a55', run: function () { Z.more.newPoll(self.jid); } }
    ], {}, function (c) { c.run(); });
  };

  ChatView.prototype.emoji = function () {
    var self = this;
    ui.grid('Emoji', EMOJI.map(function (e) { return { icon: e }; }), { emoji: true }, function (c) {
      self.toComposer();
      self.insertText(c.icon);
    });
  };

  // ---------------------------------------------------------------- menus
  ChatView.prototype.options = function () {
    var self = this;
    var chat = this.chat;
    var items = [
      this.group ? null : { label: 'Phone call', run: function () { Z.calls.phone(self.jid); } },
      { label: this.group ? 'Group info' : 'Contact info', run: function () { Z.info.open(chat); } },
      { label: 'Search in chat', run: function () { Z.more.searchMessages(self.jid); } },
      this.group ? null : { label: 'WhatsApp call', run: function () { Z.calls.start(self.jid, chat.name); } },
      { label: 'Voice message', run: function () { self.record(); } },
      this.sel >= 0 ? { label: 'Jump to latest', run: function () { self.toComposer(); } } : null,
      this.hasOlder ? { label: 'Load older messages', run: function () {
        self.sel = self.msgs.length ? 0 : -1;
        self.loadOlder(true);
      } } : null,
      this.mode ? { label: 'Cancel ' + this.mode.type, run: function () { self.setMode(null); } } : null
    ].concat(Z.chats.actions(chat, function (fields) {
      Z.each(fields, function (k, v) { chat[k] = v; });
    }).filter(function (a) { return a && !/info$|^Phone call$/.test(a.label); }));
    ui.menu('Options', items);
  };

  ChatView.prototype.actions = function (m) {
    var self = this;
    var canEdit = m.from_me && m.kind === 'text' && !m._tmp && !m._fwd && Date.now() - m.timestamp_ms < 15 * 60000;
    var live = m.kind !== 'revoked' && !m._tmp, known = live && !m._fwd;   // the daemon does not have our forwards
    var mediaLabel = !m.media || !live ? null :
      /^image\//.test(Z.media.mimeOf(m)) && m.kind !== 'sticker' ? 'View photo' :
      /^(video|audio)\//.test(Z.media.mimeOf(m)) ? 'Play' : 'Open file';
    var items = [
      { label: 'Message info', run: function () { self.info(m); } },
      known ? { label: 'Reply', run: function () { self.setMode('reply', m); self.toComposer(); } } : null,
      mediaLabel ? { label: 'Save to phone', run: function () {
        Z.media.blob(m, 30e6, function (err, blob) {
          if (err) return ui.fail('Download', err);
          Z.media.save(blob, Z.media.fileName(m));
        });
      } } : null,
      known ? { label: 'React…', run: function () { self.react(m); } } : null,
      m.kind === 'poll' && live ? { label: 'Poll results / vote', run: function () { self.vote(m); } } : null,
      m.text ? { label: 'Copy text', run: function () { self.toComposer(); self.insertText(m.text); } } : null,
      live ? { label: 'Forward…', run: function () { self.forward(m); } } : null,
      canEdit ? { label: 'Edit', run: function () { self.setMode('edit', m); self.toComposer(); } } : null,
      m.reply_to_id && this.byId[m.reply_to_id] ? { label: 'Go to replied message', run: function () {
        self.sel = self.indexOf(m.reply_to_id);
        self.render('down');
      } } : null,
      this.group && !m.from_me && m.sender_jid ? { label: 'Message ' + Z.clip(Z.names.get(m.sender_jid), 18), run: function () {
        Z.chat.open({ jid: m.sender_jid, name: Z.names.get(m.sender_jid), is_group: false });
      } } : null,
      m.status === 'failed' && m.from_me && !m._file ? { label: 'Retry', run: function () {
        self.msgs.splice(self.indexOf(m.id), 1);
        delete self.byId[m.id];
        self.input.value = m.text || '';
        self.toComposer();
        self.submit();
      } } : null,
      m._fwd ? { label: 'Remove from this phone', run: function () {
        dropForward(m.id);
        self.msgs.splice(self.indexOf(m.id), 1);
        delete self.byId[m.id];
        if (self.sel >= self.msgs.length) self.sel = self.msgs.length - 1;
        self.render('keep');
      } } : null,
      !m._tmp && !m._fwd ? { label: 'Delete…', run: function () { self.remove(m); } } : null,
      m._tmp && m.status === 'failed' ? { label: 'Remove', run: function () {
        self.msgs.splice(self.indexOf(m.id), 1);
        delete self.byId[m.id];
        self.render('keep');
      } } : null,
    ];
    ui.menu('Options', items);
  };

  ChatView.prototype.react = function (m) {
    var self = this, own = net.ownJid();
    var mine = (m.reactions || []).filter(function (r) { return Z.bareJid(r.sender_jid) === own || r.sender_jid === 'me'; })[0];
    function set(emoji) {
      ui.req('send_reaction', { chat_jid: self.jid, message_id: m.id, emoji: emoji }, 'React', function () {
        m.reactions = (m.reactions || []).filter(function (r) { return r !== mine; });
        if (emoji) m.reactions.push({ sender_jid: own, emoji: emoji, timestamp_ms: Date.now() });
        self.updateOne(m.id);
      });
    }
    ui.reactions(QUICK, mine ? mine.emoji : '', set, function () {
      ui.grid('React', EMOJI.map(function (e) { return { icon: e }; }), { emoji: true }, function (c) { set(c.icon); });
    });
  };

  ChatView.prototype.forward = function (m) {
    var src = m._src || { chat_jid: this.jid, id: m.id };
    Z.more.pickChat('Forward to', function (target) {
      ui.toast('Forwarding…', 60000);
      ui.req('forward_message', { source_chat_jid: src.chat_jid, message_id: src.id, target_chat_jid: target.jid }, 'Forward', function (d) {
        keepForward(m, target.jid, d);
        ui.toast('Forwarded to ' + Z.clip(target.name || Z.jidUser(target.jid), 20));
        ui.popTo(null);          // the photo or player it came from may be open
        Z.chat.open(target);
      }, 60000);
    }, 'Forward');
  };

  ChatView.prototype.remove = function (m) {
    var self = this;
    var mineRecent = m.from_me && m.kind !== 'revoked' && Date.now() - m.timestamp_ms < 2 * 86400000;
    function go(everyone) {
      ui.req('revoke_message', { chat_jid: self.jid, message_id: m.id, for_everyone: everyone }, 'Delete', function () {
        if (everyone) { m.kind = 'revoked'; m.text = null; m.reactions = []; self.updateOne(m.id); }
        else {
          var i = self.indexOf(m.id);
          if (i >= 0) { self.msgs.splice(i, 1); delete self.byId[m.id]; }
          if (self.sel >= self.msgs.length) self.sel = self.msgs.length - 1;
          self.render('keep');
        }
        ui.toast('Deleted');
      });
    }
    ui.menu('Delete message', [
      mineRecent ? { label: 'Delete for everyone', run: function () { go(true); } } : null,
      { label: 'Delete for me', run: function () { go(false); } }
    ]);
  };

  ChatView.prototype.info = function (m) {
    var lines = [
      ['From', m.from_me ? 'You' : Z.names.get(m.sender_jid) + ' (' + Z.jidUser(m.sender_jid) + ')'],
      ['Sent', Z.full(m.timestamp_ms)],
      m.from_me ? ['Status', m.status] : null,
      ['Type', m.kind],
      m.media ? ['Attachment', (m.media.filename || Z.media.mimeOf(m)) + ', ' + Z.bytes(m.media.size_bytes)] : null,
      m.media ? ['Downloaded', Z.media.has(m) ? 'Yes (kept on this phone)' : 'No'] : null
    ];
    (m.reactions || []).forEach(function (r) {
      lines.push(['Reaction', r.emoji + '  ' + Z.names.get(r.sender_jid)]);
    });
    lines.push(['Text', Z.msgText(m)]);
    lines.push(['ID', m.id]);
    ui.page('Message info', lines);
  };
})();
