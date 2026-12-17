/*
 * OxideZap for KaiOS: chat list (home), archived list, chat search, and
 * the per-chat actions (pin, mute, archive, mark read/unread).
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var PAGE = 30;
  var HIDDEN = { 'status@broadcast': true };

  Z.chats = { muted: {} };

  function sortChats(list) {
    list.sort(function (a, b) {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
      return (b.last_message_ts || 0) - (a.last_message_ts || 0);
    });
    return list;
  }

  function slim(c) {
    // What the list keeps per chat: the DTO with a clipped preview.
    c.last_message_preview = Z.line(c.last_message_preview, 80);
    Z.names.put(c.jid, c.name);
    Z.chats.muted[c.jid] = c.is_muted;
    return c;
  }

  function visible(c) { return !HIDDEN[c.jid]; }

  function chatRow(c) {
    var unread = c.unread_count > 0 || c.manually_unread;
    return {
      t: c.name || Z.jidUser(c.jid),
      s: c.last_message_preview || '',
      icons: c.is_muted ? ['mute'] : null,
      pin: c.is_pinned,
      r: Z.when(c.last_message_ts),
      b: c.unread_count > 0 ? String(c.unread_count) : (c.manually_unread ? '•' : ''),
      c: (unread ? 'unread' : '') + (c.is_muted ? ' muted' : ''),
      av: c.jid
    };
  }
  Z.chats.row = chatRow;

  function fetchPage(archived, offset, cb) {
    var p = { limit: PAGE, archived: !!archived };
    if (offset) p.offset = offset;
    net.request('list_chats', p, function (err, d) {
      if (err) return cb(err);
      cb(null, (d.chats || []).filter(visible).map(slim), d.next_cursor || null);
    });
  }

  // The daemon's archived flag means "archived too", not "archived only", so
  // read every page and keep the archived ones (usually a handful).
  function fetchArchived(q, cb) {
    var out = [], pages = 0;
    function page(offset) {
      var p = { limit: 100, archived: true };
      if (offset) p.offset = offset;
      if (q) p.query = q;
      net.request('list_chats', p, function (err, d) {
        if (err) return cb(err);
        (d.chats || []).forEach(function (c) { if (c.is_archived && visible(c)) out.push(slim(c)); });
        pages++;
        if (d.next_cursor && (d.chats || []).length && pages < 40) page(d.next_cursor);
        else cb(null, out);
      }, 30000);
    }
    page(null);
  }

  // ---------------------------------------------------------------- chat actions
  function patch(list, jid, fields) {
    var items = list.all;
    for (var i = 0; i < items.length; i++) {
      if (items[i].jid === jid) { Z.each(fields, function (k, v) { items[i][k] = v; }); }
    }
  }

  // Mark a chat read. The daemon only accepts a read that names a message from
  // the chat's newest second (so it never swallows something unseen), so
  // without one (or when ours is stale) ask for the newest message first.
  // cb(err)
  Z.chats.markRead = function (jid, throughId, cb) {
    cb = cb || function () {};
    function send(id, retry) {
      var p = { chat_jid: jid };
      if (id) p.through_message_id = id;
      net.request('mark_read', p, function (err) {
        if (err && retry && err.code !== 'offline' && err.code !== 'not_connected') return latest(false);
        cb(err);
      }, 15000);
    }
    function latest(retry) {
      net.request('list_messages', { chat_jid: jid, limit: 3 }, function (err, d) {
        if (err) return cb(err);
        var ms = (d.messages || []).slice().sort(function (a, b) { return a.timestamp_ms - b.timestamp_ms; });
        send(ms.length ? ms[ms.length - 1].id : null, retry);
      }, 15000);
    }
    if (throughId) send(throughId, true); else latest(true);
  };

  // Menu entries acting on one chat. after(fields) updates the caller's copy.
  Z.chats.actions = function (c, after) {
    if (!c) return [];
    function act(action, params, what, fields) {
      ui.req(action, params, what, function () {
        ui.toast(what);
        if (after) after(fields);
      });
    }
    var unread = c.unread_count > 0 || c.manually_unread;
    return [
      { label: c.is_pinned ? 'Unpin' : 'Pin to top',
        run: function () { act('pin_chat', { chat_jid: c.jid, pin: !c.is_pinned }, c.is_pinned ? 'Unpinned' : 'Pinned', { is_pinned: !c.is_pinned }); } },
      c.is_muted
        ? { label: 'Unmute', run: function () { act('mute_chat', { chat_jid: c.jid, mute_duration_seconds: 0 }, 'Unmuted', { is_muted: false }); } }
        : { label: 'Mute…', run: function () {
            ui.menu('Mute for', [
              { label: '8 hours', run: function () { act('mute_chat', { chat_jid: c.jid, mute_duration_seconds: 8 * 3600 }, 'Muted', { is_muted: true }); } },
              { label: '1 week', run: function () { act('mute_chat', { chat_jid: c.jid, mute_duration_seconds: 7 * 86400 }, 'Muted', { is_muted: true }); } },
              { label: 'Always', run: function () { act('mute_chat', { chat_jid: c.jid }, 'Muted', { is_muted: true }); } }
            ]);
          } },
      { label: c.is_archived ? 'Unarchive' : 'Archive',
        run: function () { act('archive_chat', { chat_jid: c.jid, archive: !c.is_archived }, c.is_archived ? 'Unarchived' : 'Archived', { is_archived: !c.is_archived, _gone: true }); } },
      unread
        ? { label: 'Mark as read', run: function () {
            Z.chats.markRead(c.jid, null, function (err) {
              if (err) return ui.fail('Mark as read', err);
              ui.toast('Marked read');
              Z.notify.clear(c.jid);
              if (after) after({ unread_count: 0, manually_unread: false });
            });
          } }
        : { label: 'Mark as unread', run: function () { act('mark_unread', { chat_jid: c.jid }, 'Marked unread', { manually_unread: true }); } },
      { label: c.is_group ? 'Group info' : 'Contact info', run: function () { Z.info.open(c); } }
    ];
  };

  // ---------------------------------------------------------------- list views
  // Home: tabs (Chats, Unread, Groups, Archived) over one list, a search box
  // on top (searches all chats through the daemon), no header bar.
  var TABS = ['Chats', 'Unread', 'Groups', 'Archived'];

  function chatList(archived) {
    var cursor = null;
    var paged = false;     // list.all is pages of chats (not a search or the archive)
    var cacheKey = 'chats';
    var home = !archived;
    var list = new ui.List({
      title: archived ? 'Archived' : 'OxideZap',
      header: home ? 'none' : 'plain',
      filter: home,
      tabs: home ? { names: TABS, index: 0, change: function (i) {
        var arch = i === 3;
        if (arch !== archived) { archived = arch; this.all = this.items = []; this.render(); this.reload(); }
        else this.setItems(this.all);
      } } : null,
      view: function (items) {
        var t = home ? this.o.tabs.index : 3;
        if (t === 1) return items.filter(function (c) { return c.unread_count > 0 || c.manually_unread; });
        if (t === 2) return items.filter(function (c) { return c.is_group; });
        return items;
      },
      empty: function () {
        return ['No chats yet.', 'No unread chats.', 'No groups.', 'No archived chats.'][home ? this.o.tabs.index : 3];
      },
      idOf: function (c) { return c.jid; },
      row: chatRow,
      noWrap: true,
      fetch: function (q, cb) {
        if (!net.ready) return cb({ message: 'Connecting…' });
        if (archived) {
          fetchArchived(q, function (err, items) {
            if (err) return cb(err);
            cursor = null;
            paged = false;
            cb(null, sortChats(items), false);
          });
          return;
        }
        if (q) {
          // The daemon filters within the page it loads, so ask for a large one.
          net.request('list_chats', { limit: 400, query: q }, function (err, d) {
            if (err) return cb(err);
            paged = false;
            cb(null, (d.chats || []).filter(visible).slice(0, 100).map(slim), false);
          }, 30000);
          return;
        }
        fetchPage(archived, null, function (err, items, next) {
          if (err) return cb(err);
          if (!archived) Z.save(cacheKey, items.slice(0, PAGE));
          // Keep the pages below this one, so coming back from a chat far down
          // the list does not lose the place.
          var tail = [];
          if (paged && next && list.all.length > items.length) {
            var seen = {}, last = Infinity;
            items.forEach(function (c) { seen[c.jid] = true; if (!c.is_pinned) last = Math.min(last, c.last_message_ts || 0); });
            tail = list.all.filter(function (c) { return !seen[c.jid] && !c.is_pinned && (c.last_message_ts || 0) <= last; });
          }
          if (!tail.length) cursor = next;
          paged = true;
          cb(null, sortChats(items.concat(tail)), !!cursor);
        });
      },
      more: function (cb) {
        fetchPage(archived, cursor, function (err, items, next) {
          if (err) return cb(err);
          cursor = next;
          // Skip any already shown (the list can shift while paging).
          var seen = {};
          list.all.forEach(function (c) { seen[c.jid] = true; });
          cb(null, items.filter(function (c) { return !seen[c.jid]; }), !!next);
        });
      },
      select: function (c) { Z.chat.open(c); },
      rest: function (c) { Z.chat.prefetch(c); },
      center: 'Open',
      left: home ? { label: 'New chat', run: newMenu } : null,
      right: { label: 'ic:more', run: function (c) {
        var items = Z.chats.actions(c, function (fields) {
          if (!c) return;
          if (fields._gone) { list.all = list.all.filter(function (x) { return x.jid !== c.jid; }); }
          else patch(list, c.jid, fields);
          list.setItems(sortChats(list.all), true);
        });
        if (home) {
          items = items.concat([
            { label: 'Calls', run: Z.more.calls },
            { label: 'Status', run: Z.more.status },
            { label: 'More…', run: function () {
                ui.menu('More', [
                  { label: 'Search messages', run: function () { Z.more.searchMessages(null); } },
                  { label: 'Starred messages', run: Z.more.starred },
                  { label: 'Groups', run: Z.more.groups },
                  { label: 'Profile', run: Z.more.profile }
                ]);
              } },
            { label: 'Settings', run: Z.more.settings },
            { label: 'Exit', run: function () { window.close(); } }
          ]);
        }
        ui.menu(c ? Z.clip(c.name || Z.jidUser(c.jid), 28) : 'Options', items);
      } },
      key: function (k) {
        if (this.sel < 0 || this.query) return false;   // typing a number to search
        if (k === '1') { jumpUnread(this); return true; }
        if (k === '0' && this.items.length) { this.sel = 0; this.render(); return true; }
        return false;
      }
    });

    // Show the cached list at once; the fetch replaces it.
    if (!archived) {
      var cached = Z.load(cacheKey, []);
      if (cached.length) { list.all = list.items = cached; }
    }

    // Live updates from the daemon.
    var renderTimer = null;
    function onChat(d) {
      if (!d || !d.jid || HIDDEN[d.jid] || list.query) return;
      slim(d);
      var found = false;
      for (var i = 0; i < list.all.length; i++) {
        if (list.all[i].jid === d.jid) {
          d.is_archived = list.all[i].is_archived;   // the event does not carry it
          list.all[i] = d;
          found = true;
          break;
        }
      }
      if (!found) {
        if (archived) return;
        d.is_archived = false;
        list.all.unshift(d);
        // History sync can announce hundreds of chats: keep the newest 150.
        if (list.all.length > 150) { sortChats(list.all).length = 150; list.hasMore = true; }
      }
      clearTimeout(renderTimer);
      renderTimer = setTimeout(function () {
        if (!list.ul) return;
        list.setItems(sortChats(list.all), true);
      }, 250);
    }
    function onReady() { list.reload(true); }
    Z.on('ev:chat_updated', onChat);
    Z.on('ready', onReady);
    list.destroy = function () {
      Z.off('ev:chat_updated', onChat);
      Z.off('ready', onReady);
    };
    list.o.resume = function () { if (net.ready) list.reload(true); };
    return list;
  }
  Z.chats.list = chatList;

  function jumpUnread(list) {
    var n = list.items.length;
    for (var step = 1; step <= n; step++) {
      var i = (list.sel + step) % n, c = list.items[i];
      if (c.unread_count > 0 || c.manually_unread) { list.sel = i; list.render(); return; }
    }
    ui.toast('No unread chats');
  }

  function searchChats() {
    ui.prompt('Search chats', { placeholder: 'Name or number' }, function (q) {
      ui.push(new ui.List({
        title: 'Search: ' + Z.clip(q, 16),
        empty: 'No chats match.',
        row: chatRow,
        fetch: function (query, cb) {
          // The daemon filters within the page it loads, so ask for a large one.
          net.request('list_chats', { limit: 400, query: q }, function (err, d) {
            if (err) return cb(err);
            cb(null, (d.chats || []).filter(visible).slice(0, 100).map(slim), false);
          }, 30000);
        },
        select: function (c) { Z.chat.open(c); },
        center: 'Open'
      }));
    });
  }

  function newMenu() {
    ui.menu('New', [
      { label: 'Chat by phone number', run: Z.more.newByNumber },
      { label: 'Contacts', run: Z.more.contacts },
      { label: 'New group', run: Z.more.newGroup },
      { label: 'Join group by link', run: Z.more.joinGroup }
    ]);
  }
})();
