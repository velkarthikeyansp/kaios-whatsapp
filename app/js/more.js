/*
 * Wabi for KaiOS: secondary screens. Contact and group info, contacts,
 * new chat / group, search, starred, groups, calls, status, profile,
 * settings, polls, location, and the chat picker.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var more = Z.more = {};
  var info = Z.info = {};

  function openJid(jid, name, isGroup) {
    Z.chat.open({ jid: jid, name: name || Z.names.get(jid), is_group: !!isGroup || Z.isGroupJid(jid) });
  }

  // Resolve a typed phone number to a WhatsApp jid. cb(jid, contact-ish)
  function resolveNumber(raw, cb) {
    var phone = Z.digits(raw);
    if (phone.length < 7) { ui.toast('Enter the number with country code'); return; }
    ui.toast('Checking ' + phone + '…', 8000);
    ui.req('check_contact', { phone: phone }, 'Check number', function (d) {
      if (!d.is_registered || !d.jid) { ui.toast('+' + phone + ' is not on WhatsApp', 3500); return; }
      ui.toast('Found', 800);
      cb(d.jid, phone);
    }, 30000);
  }

  more.newByNumber = function () {
    ui.prompt('Chat with number', { type: 'tel', placeholder: 'Country code + number', ok: 'Open' }, function (v) {
      resolveNumber(v, function (jid) { openJid(jid); });
    });
  };

  // ---------------------------------------------------------------- contacts
  function contactRow(c) {
    return { t: Z.names.contactName(c), s: c.phone ? '+' + c.phone : Z.phoneOf(c.jid), r: c.is_business ? 'Business' : '', av: c.jid };
  }

  more.contacts = function () {
    ui.push(new ui.List({
      title: 'Contacts',
      filter: true,
      empty: 'No contacts found.',
      row: contactRow,
      fetch: function (q, cb) {
        var p = { limit: 100 };
        if (q) p.query = q;
        net.request('list_contacts', p, function (err, d) {
          if (err) return cb(err);
          var list = (d.contacts || []).filter(function (c) { return /@s\.whatsapp\.net$/.test(c.jid); });
          list.forEach(function (c) { Z.names.put(c.jid, Z.names.contactName(c)); });
          list.sort(function (a, b) { return Z.names.contactName(a).localeCompare(Z.names.contactName(b)); });
          cb(null, list, false);
        });
      },
      select: function (c) { openJid(c.jid, Z.names.contactName(c)); },
      center: 'Chat',
      left: { label: 'Number', run: more.newByNumber },
      right: { label: 'Info', run: function (c) { if (c) info.contact(c.jid); } }
    }));
  };

  // ---------------------------------------------------------------- chat picker
  // Laid out like the home screen: tabs, a search box and paging. A search
  // looks through every chat and contact; a typed number can be used as it is.
  more.pickChat = function (title, cb, ok) {
    var cursor = null, tab = 0;
    function chats(list) {
      return (list || []).filter(function (c) { return c.jid !== 'status@broadcast'; }).map(Z.chats.slim);
    }
    function contacts(q, done) {
      var p = { limit: 200 };
      if (q) p.query = q;
      net.request('list_contacts', p, function (err, d) {
        if (err) return done(err, []);
        done(null, (d.contacts || []).filter(function (c) { return /@s\.whatsapp\.net$/.test(c.jid); }).map(function (c) {
          return { jid: c.jid, name: Z.names.contactName(c), is_group: false, _contact: c };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); }));
      });
    }
    function number(q) {
      var n = /^[+\d\s().-]+$/.test(q) ? Z.digits(q) : '', own = Z.jidUser(net.ownJid());
      // Ten digits without a + are a local number: use our own country code.
      if (n.length === 10 && q.charAt(0) !== '+' && own.length > 10) n = own.slice(0, own.length - 10) + n;
      return n.length < 7 ? [] : [{ jid: 'tel:' + n, name: '+' + n, _number: n }];
    }
    ui.push(new ui.List({
      title: title,
      filter: true,
      placeholder: 'Name or number',
      tabs: { names: ['Chats', 'Groups', 'Contacts'], index: 0, change: function (i) {
        tab = i;
        this.all = this.items = [];
        this.hasMore = false;
        this.render();
        this.reload();
      } },
      empty: function () { return ['No chats.', 'No groups.', 'No contacts.'][tab]; },
      idOf: function (c) { return c.jid; },
      noWrap: true,
      row: function (c) {
        return c._number ? { t: c.name, s: 'Send to this number', av: c.jid } :
          c._contact ? contactRow(c._contact) : Z.chats.row(c);
      },
      fetch: function (q, done) {
        cursor = null;
        if (tab === 2) return contacts(q, function (err, list) { done(err, list.concat(number(q)), false); });
        if (!q && tab === 0) {
          return net.request('list_chats', { limit: 30 }, function (err, d) {
            if (err) return done(err);
            cursor = d.next_cursor || null;
            Z.chats.withForwarded(chats(d.chats), !!cursor, function (all) {
              all.sort(function (a, b) { return (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0) || (b.last_message_ts || 0) - (a.last_message_ts || 0); });
              done(null, all, !!cursor);
            });
          });
        }
        // The daemon filters within the page it loads, so ask for a large one.
        var p = { limit: 400 };
        if (q) p.query = q;
        net.request('list_chats', p, function (err, d) {
          if (err) return done(err);
          var list = chats(d.chats);
          if (tab === 1) return done(null, list.filter(function (c) { return c.is_group; }), false);
          contacts(q, function (e2, people) {
            var has = {};
            list = list.slice(0, 100);
            list.forEach(function (c) { has[c.jid] = has['+' + Z.phoneOf(c.jid)] = true; });
            done(null, list.concat(people.filter(function (c) { return !has[c.jid] && !has['+' + Z.phoneOf(c.jid)]; }), number(q)), false);
          });
        }, 30000);
      },
      more: function (done) {
        var seen = {};
        this.all.forEach(function (c) { seen[c.jid] = true; });
        net.request('list_chats', { limit: 30, offset: cursor }, function (err, d) {
          if (err) return done(err);
          cursor = d.next_cursor || null;
          done(null, chats(d.chats).filter(function (c) { return !seen[c.jid]; }), !!cursor);
        });
      },
      center: ok || 'Select',
      select: function (c) {
        ui.pop();
        if (c._number) resolveNumber(c._number, function (jid) { cb({ jid: jid, name: c.name, is_group: false }); });
        else cb({ jid: c.jid, name: c.name || Z.jidUser(c.jid), is_group: Z.isGroupJid(c.jid) });
      },
      left: { label: 'Cancel', run: function () { ui.pop(); } }
    }));
  };

  // ---------------------------------------------------------------- info
  info.open = function (chat) {
    if (chat.is_group || Z.isGroupJid(chat.jid)) info.group(chat.jid);
    else info.contact(chat.jid);
  };

  info.contact = function (jid) {
    var c = null, checked = '', about = 'Loading…', photo = Z.avatar.cached(jid);
    var view = ui.page(Z.names.get(jid), [['Loading', '…']], function () {
      return [
        { label: 'Send message', run: function () { openJid(jid, c && Z.names.contactName(c)); } },
        { label: 'Phone call', run: function () { Z.calls.phone(jid); } },
        { label: 'WhatsApp call', run: function () { Z.calls.start(jid, Z.names.get(jid)); } },
        { label: 'Share contact…', run: function () {
          var n = Z.digits(c && c.phone) || Z.digits(Z.phoneOf(jid));
          if (!n) { ui.toast('Their number is not known'); return; }
          Z.share.cards([{ name: c ? Z.names.contactName(c) : Z.names.get(jid), tels: ['+' + n], emails: [], org: '' }]);
        } },
        photo ? { label: 'View photo', run: function () {
          ui.push(new Z.media.Viewer(null, photo, { title: Z.names.get(jid) }));
        } } : null,
        { label: 'Set nickname', run: function () {
          ui.prompt('Nickname (empty clears)', { value: c && c.alias || '', allowEmpty: true }, function (v) {
            var p = { jid: jid };
            if (v) p.alias = v;
            ui.req('set_contact_alias', p, 'Nickname', function () {
              if (c) c.alias = v || null;
              if (v) Z.names.put(jid, v);
              draw();
              ui.toast('Saved');
            });
          });
        } },
        { label: 'Refresh from WhatsApp', run: function () {
          ui.req('refresh_contacts', { jid: jid }, 'Refresh', function () { ui.toast('Refreshing'); load(); });
        } }
      ];
    });
    function draw() {
      view.fill([
        photo && Z.settings.photos ? { img: photo } : null,
        ['Name', c ? Z.names.contactName(c) : Z.names.get(jid)],
        c && c.push_name ? ['WhatsApp name', c.push_name] : null,
        c && c.alias ? ['Nickname', c.alias] : null,
        ['Phone', c && c.phone ? '+' + c.phone : Z.phoneOf(jid) || checked || 'Checking…'],
        ['About', about],
        c && c.is_business ? ['Account', 'Business'] : null,
        ['ID', jid]
      ]);
    }
    function load() {
      var had = Z.phoneOf(jid);
      function contact() {
        net.request('get_contact', { jid: jid }, function (err, d) {
          if (!err) c = d;
          draw();
        });
      }
      contact();
      net.request('get_profile', { jid: jid }, function (err, p) {
        var busy = err && Z.rateLimited(err);
        about = busy ? 'WhatsApp is limiting requests, try again later' : err ? 'Not available' : (p.about || '');
        checked = err ? 'Could not check, try again later' : 'Not shared';
        if (!had && Z.phoneOf(jid)) contact();   // the number finds the saved name
        if (!err) photo = p.picture_url || '';
        if (!err && p.verified_name) about += (about ? '\n' : '') + 'Verified: ' + p.verified_name;
        draw();
      }, 20000);
    }
    load();
  };

  function amAdmin(g) {
    var own = net.ownJid(), lid = net.status && net.status.lid ? Z.bareJid(net.status.lid) : '';
    return (g.participants || []).some(function (p) {
      var j = Z.bareJid(p.jid);
      return (j === own || j === lid) && (p.is_admin || p.is_superadmin);
    });
  }

  info.group = function (gjid) {
    var g = null, photo = '';
    var view = ui.page(Z.names.get(gjid), [['Loading', '…']], function () {
      if (!g) return [];
      var admin = amAdmin(g);
      return [
        { label: 'Members (' + (g.participants || []).length + ')', run: function () { members(g, admin, load); } },
        admin ? { label: 'Add member', run: function () { addMember(g, load); } } : null,
        admin || !g.locked ? { label: 'Change subject', run: function () {
          ui.prompt('Group subject', { value: g.subject, max: 100 }, function (v) {
            ui.req('set_group_topic', { group_jid: gjid, topic: v }, 'Subject', function () { Z.names.put(gjid, v); load(); ui.toast('Saved'); });
          });
        } } : null,
        admin || !g.locked ? { label: 'Change description', run: function () {
          ui.prompt('Description', { value: g.description || '', allowEmpty: true, max: 2048 }, function (v) {
            ui.req('set_group_description', { group_jid: gjid, description: v }, 'Description', function () { load(); ui.toast('Saved'); });
          });
        } } : null,
        { label: 'Invite link', run: function () { invite(gjid, false); } },
        admin ? { label: 'Reset invite link', run: function () {
          ui.confirm('Reset the invite link? The old link stops working.', 'Reset', function () { invite(gjid, true); });
        } } : null,
        admin ? { label: 'Group settings', run: function () { groupSettings(g, load); } } : null,
        admin ? { label: 'Join requests', run: function () { joinRequests(gjid); } } : null,
        { label: 'Leave group', run: function () {
          ui.confirm('Leave "' + Z.clip(g.subject, 30) + '"?', 'Leave', function () {
            ui.req('leave_group', { group_jid: gjid }, 'Leave', function () { ui.toast('Left the group'); ui.popTo(null); });
          });
        } }
      ];
    });
    Z.avatar.get(gjid, function (url) { photo = url; if (g) draw(); });
    function load() {
      ui.req('get_group_info', { group_jid: gjid }, 'Group info', function (d) {
        g = d;
        Z.names.put(gjid, g.subject);
        view.title = g.subject;
        draw();
      }, 30000);
    }
    function draw() {
      var admins = (g.participants || []).filter(function (p) { return p.is_admin || p.is_superadmin; });
      var lines = [
        photo ? { img: photo } : null,
        ['Subject', g.subject],
        ['Description', g.description || ''],
        ['Members', g.participant_count || (g.participants || []).length],
        ['Admins', admins.map(function (p) { return Z.names.get(p.jid); }).join(', ')],
        ['Who can send', g.announce_only ? 'Only admins' : 'Everyone'],
        ['Who can edit info', g.locked ? 'Only admins' : 'Everyone'],
        g.owner_jid ? ['Created by', Z.names.get(g.owner_jid)] : null,
        ['You are', amAdmin(g) ? 'Admin' : 'Member'],
        'Press Options for members and actions'
      ];
      view.fill(lines);
      ui.refresh();
    }
    load();
  };

  function members(g, admin, reload) {
    var list = new ui.List({
      title: 'Members',
      filter: true,
      items: (g.participants || []).slice().sort(function (a, b) {
        return (b.is_superadmin ? 2 : b.is_admin ? 1 : 0) - (a.is_superadmin ? 2 : a.is_admin ? 1 : 0);
      }),
      row: function (p) {
        return { t: this.name(p.jid), s: Z.phoneOf(p.jid), r: p.is_superadmin ? 'Owner' : p.is_admin ? 'Admin' : '', av: p.jid };
      },
      select: function (p) {
        var me = Z.names.get(p.jid) === 'You';
        function manage(action, what) {
          ui.req('manage_group_participant', { group_jid: g.jid, participant_jid: p.jid, action: action }, what, function () {
            ui.toast(what + ' done');
            ui.pop();
            reload();
          });
        }
        ui.menu(Z.clip(Z.names.get(p.jid), 28), [
          !me ? { label: 'Message', run: function () { openJid(p.jid); } } : null,
          { label: 'Info', run: function () { info.contact(p.jid); } },
          admin && !me && !p.is_admin ? { label: 'Make admin', run: function () { manage('promote', 'Make admin'); } } : null,
          admin && !me && p.is_admin && !p.is_superadmin ? { label: 'Remove as admin', run: function () { manage('demote', 'Remove admin'); } } : null,
          admin && !me && !p.is_superadmin ? { label: 'Remove from group', run: function () {
            ui.confirm('Remove ' + Z.names.get(p.jid) + '?', 'Remove', function () { manage('remove', 'Remove'); });
          } } : null
        ]);
      },
      center: 'Options'
    });
    ui.push(list);
  }

  function addMember(g, reload) {
    ui.prompt('Add member', { type: 'tel', placeholder: 'Country code + number', ok: 'Add' }, function (v) {
      resolveNumber(v, function (jid) {
        ui.req('manage_group_participant', { group_jid: g.jid, participant_jid: jid, action: 'add' }, 'Add', function () {
          ui.toast('Added');
          reload();
        }, 30000);
      });
    });
  }

  function invite(gjid, reset) {
    ui.req('get_group_invite_link', { group_jid: gjid, reset: reset }, 'Invite link', function (d) {
      ui.page('Invite link', [['Link', d.link], 'Share it by text; anyone with it can join.']);
    }, 30000);
  }

  function groupSettings(g, reload) {
    function set(announce, locked) {
      ui.req('set_group_permissions', { group_jid: g.jid, announce_only: announce, locked: locked }, 'Settings', function () {
        ui.toast('Saved');
        reload();
      });
    }
    ui.menu('Group settings', [
      { label: 'Send: ' + (g.announce_only ? 'only admins' : 'everyone'), hint: 'Press to switch',
        run: function () { set(!g.announce_only, g.locked); } },
      { label: 'Edit info: ' + (g.locked ? 'only admins' : 'everyone'), hint: 'Press to switch',
        run: function () { set(g.announce_only, !g.locked); } }
    ]);
  }

  function joinRequests(gjid) {
    var list = new ui.List({
      title: 'Join requests',
      empty: 'No pending requests.',
      row: function (r) {
        return { t: Z.names.get(r.jid), s: r.request_time_secs ? Z.full(r.request_time_secs * 1000) : '' };
      },
      fetch: function (q, cb) {
        net.request('list_group_join_requests', { group_jid: gjid }, function (err, d) {
          cb(err, d && d.requests, false);
        }, 30000);
      },
      select: function (r) {
        function answer(approve) {
          ui.req('manage_group_join_request', { group_jid: gjid, participant_jid: r.jid, approve: approve },
            approve ? 'Approve' : 'Reject', function () { ui.toast(approve ? 'Approved' : 'Rejected'); list.reload(); });
        }
        ui.menu(Z.names.get(r.jid), [
          { label: 'Approve', run: function () { answer(true); } },
          { label: 'Reject', run: function () { answer(false); } }
        ]);
      },
      center: 'Answer'
    });
    ui.push(list);
  }

  // ---------------------------------------------------------------- groups
  more.groups = function () {
    ui.push(new ui.List({
      title: 'Groups',
      filter: true,
      empty: 'No groups.',
      row: function (g) { return { t: g.subject || Z.jidUser(g.jid), s: g.participant_count ? g.participant_count + ' members' : '', av: g.jid }; },
      fetch: function (q, cb) {
        net.request('list_groups', null, function (err, d) {
          if (err) return cb(err);
          var list = (d.groups || []).map(function (g) {
            Z.names.put(g.jid, g.subject);
            return { jid: g.jid, subject: g.subject, participant_count: g.participant_count };
          });
          list.sort(function (a, b) { return (a.subject || '').localeCompare(b.subject || ''); });
          cb(null, list, false);
        }, 60000);
      },
      select: function (g) { openJid(g.jid, g.subject, true); },
      center: 'Open',
      left: { label: 'New', run: more.newGroup },
      right: { label: 'Info', run: function (g) { if (g) info.group(g.jid); } }
    }));
  };

  more.newGroup = function () {
    ui.prompt('New group: subject', { max: 100, ok: 'Next' }, function (subject) {
      net.request('list_contacts', { limit: 500 }, function (err, d) {
        if (err) return ui.fail('Contacts', err);
        var opts = (d.contacts || []).filter(function (c) { return /@s\.whatsapp\.net$/.test(c.jid); })
          .map(function (c) { return { label: Z.names.contactName(c), hint: c.phone ? '+' + c.phone : '', value: c.jid }; })
          .sort(function (a, b) { return a.label.localeCompare(b.label); });
        ui.pick('Add members', opts, { multi: true, filter: true, ok: 'Create', empty: 'No contacts.' }, function (chosen) {
          ui.req('create_group', { subject: subject, participants: chosen.map(function (c) { return c.value; }) }, 'Create group', function (r) {
            ui.toast('Group created');
            openJid(r.jid, subject, true);
          }, 60000);
        });
      });
    });
  };

  more.joinGroup = function () {
    ui.prompt('Invite link or code', { placeholder: 'chat.whatsapp.com/…', ok: 'Join' }, function (v) {
      var code = v.replace(/^.*chat\.whatsapp\.com\//i, '').replace(/[^A-Za-z0-9]/g, '');
      if (!code) return;
      ui.req('join_group', { invite_code: code }, 'Join', function (r) {
        if (r.pending_approval) { ui.toast('Request sent; an admin must approve it', 4000); return; }
        ui.toast('Joined');
        openJid(r.jid, null, true);
      }, 60000);
    });
  };

  // ---------------------------------------------------------------- search & starred
  // Global search fills chat_jid with the sender (daemon behaviour), which is
  // only right for messages received in 1:1 chats.
  function known(m) { return /@/.test(m.chat_jid) && !(m.from_me && m.chat_jid === m.sender_jid); }

  function messageList(title, empty, fetch, showChat) {
    ui.push(new ui.List({
      title: title,
      empty: empty,
      row: function (m) {
        var who = m.from_me ? 'You' : this.name(m.sender_jid);
        var where = showChat && known(m) ? this.name(m.chat_jid) : who;
        return { t: where, s: (showChat && Z.isGroupJid(m.chat_jid) ? who + ': ' : '') + Z.line(Z.msgText(m), 90), r: Z.when(m.timestamp_ms) };
      },
      fetch: fetch,
      select: function (m) {
        if (!known(m)) { ui.toast('Could not tell which chat this is in; use Search in chat', 4000); return; }
        ui.pop();
        Z.chat.open({ jid: m.chat_jid, name: Z.names.get(m.chat_jid), is_group: Z.isGroupJid(m.chat_jid) }, { focusId: m.id });
      },
      center: 'Go to'
    }));
  }

  more.searchMessages = function (chatJid) {
    ui.prompt(chatJid ? 'Search in this chat' : 'Search all messages', { placeholder: 'Words to find' }, function (q) {
      messageList('“' + Z.clip(q, 14) + '”', 'No messages found.', function (x, cb) {
        var p = { query: q, limit: 50 };
        if (chatJid) p.chat_jid = chatJid;
        net.request('search_messages', p, function (err, d) {
          if (err) return cb(err);
          cb(null, (d.messages || []).sort(function (a, b) { return b.timestamp_ms - a.timestamp_ms; }), false);
        }, 30000);
      }, !chatJid);
    });
  };

  more.starred = function () {
    messageList('Starred', 'No starred messages.', function (x, cb) {
      net.request('list_starred_messages', { limit: 50 }, function (err, d) {
        cb(err, d && d.messages, false);
      });
    }, true);
  };

  // ---------------------------------------------------------------- calls
  more.calls = function () {
    var OUT = { connected: 'Answered', missed: 'Missed', declined: 'Declined', cancelled: 'Cancelled' };
    ui.push(new ui.List({
      title: 'Calls',
      empty: 'No calls yet.',
      row: function (c) {
        var mine = Z.bareJid(c.caller_jid) === net.ownJid();
        var dur = c.duration_seconds ? ' · ' + Math.floor(c.duration_seconds / 60) + ':' +
          ('0' + c.duration_seconds % 60).slice(-2) : '';
        return {
          t: this.name(c.chat_jid),
          s: (mine ? '↗ Outgoing ' : '↙ Incoming ') + (c.is_video ? 'video ' : 'voice ') +
            '· ' + (OUT[c.outcome] || c.outcome) + dur,
          r: Z.when(c.timestamp_ms),
          c: c.outcome === 'missed' ? 'missed' : ''
        };
      },
      fetch: function (q, cb) {
        net.request('list_calls', { limit: 60 }, function (err, d) { cb(err, d && d.calls, false); });
      },
      select: function (c) {
        if (Z.isGroupJid(c.chat_jid)) { openJid(c.chat_jid); return; }
        Z.calls.start(c.chat_jid, Z.names.get(c.chat_jid));
      },
      center: 'Call',
      left: { label: 'Message', run: function (c) { if (c) openJid(c.chat_jid); } }
    }));
  };

  // ---------------------------------------------------------------- status
  more.status = function () {
    var list = new ui.List({
      title: 'Status',
      empty: 'No status updates.',
      row: function (m) {
        return { t: m.from_me ? 'My status' : this.name(m.sender_jid), s: Z.line(Z.msgText(m), 90), r: Z.when(m.timestamp_ms) };
      },
      fetch: function (q, cb) {
        net.request('list_messages', { chat_jid: 'status@broadcast', limit: 50 }, function (err, d) {
          if (err) return cb(err);
          var day = Date.now() - 864e5;
          cb(null, (d.messages || []).filter(function (m) { return m.timestamp_ms > day; })
            .sort(function (a, b) { return b.timestamp_ms - a.timestamp_ms; }), false);
        });
      },
      select: function (m) {
        if (m.media) { Z.media.open(m); return; }
        ui.page(m.from_me ? 'My status' : Z.names.get(m.sender_jid), [
          ['Posted', Z.full(m.timestamp_ms)], ['Status', Z.msgText(m)]
        ], m.from_me ? [] : [{ label: 'Message ' + Z.clip(Z.names.get(m.sender_jid), 18), run: function () { openJid(m.sender_jid); } }]);
      },
      center: 'View',
      left: { label: 'Post', run: function () {
        ui.prompt('New text status', { max: 700, ok: 'Post' }, function (t) {
          ui.req('send_status', { text: t }, 'Post status', function () { ui.toast('Posted'); list.reload(); }, 30000);
        });
      } }
    });
    ui.push(list);
  };

  // ---------------------------------------------------------------- profile
  more.profile = function () {
    var s = net.status || {}, p = null;
    var view = ui.page('Profile', [['Loading', '…']], function () {
      return [
        { label: 'Change photo', run: function () {
          Z.media.pickActivity(['image/*'], function (blob) {
            ui.toast('Preparing photo…', 20000);
            Z.media.square(blob, function (err, sq) {
              if (err) return ui.fail('Photo', err);
              Z.media.stage(sq, '', function (e2, path, key) {
                if (e2) return ui.fail('Photo', e2);
                ui.req('set_profile_picture', { file_path: path }, 'Photo', function () {
                  Z.media.discard(key);
                  ui.toast('Profile photo updated');
                  Z.avatar.forget(Z.bareJid(s.jid));
                  load();
                }, 120000);
              });
            });
          });
        } },
        p && p.picture_url ? { label: 'View photo', run: function () {
          ui.push(new Z.media.Viewer(null, p.picture_url, { title: 'Your photo' }));
        } } : null,
        p && p.picture_url ? { label: 'Remove photo', run: function () {
          ui.confirm('Remove your profile photo?', 'Remove', function () {
            ui.req('remove_profile_picture', null, 'Remove photo', function () { p.picture_url = null; draw(); ui.toast('Removed'); });
          });
        } } : null,
        { label: 'Change name', run: function () {
          ui.prompt('Your name', { value: s.name || (p && p.name) || '', max: 25 }, function (v) {
            ui.req('set_profile_name', { name: v }, 'Name', function () { s.name = v; draw(); ui.toast('Saved'); });
          });
        } },
        { label: 'Change about', run: function () {
          ui.prompt('About', { value: (p && p.about) || '', max: 139 }, function (v) {
            ui.req('set_profile_about', { about: v }, 'About', function () { if (p) p.about = v; else p = { about: v }; draw(); ui.toast('Saved'); });
          });
        } }
      ];
    });
    function draw() {
      view.fill([
        p && p.picture_url && Z.settings.photos ? { img: p.picture_url } : null,
        ['Name', s.name || (p && p.name)],
        p && p.username ? ['Username', p.username] : null,
        ['Phone', s.phone ? '+' + String(s.phone).replace(/:.*$/, '') : ''],
        ['About', p ? p.about || '' : 'Loading…'],
        ['Connection', s.state]
      ]);
    }
    function load() {
      if (!s.jid) return;
      net.request('get_profile', { jid: Z.bareJid(s.jid) }, function (err, d) {
        p = err ? { about: 'Not available' } : d;
        draw();
        ui.refresh();
      }, 20000);
    }
    draw();
    load();
  };

  // ---------------------------------------------------------------- polls & location
  more.newPoll = function (jid) {
    ui.prompt('Poll question', { max: 255, ok: 'Next' }, function (question) {
      var options = [];
      (function ask() {
        var n = options.length + 1;
        ui.prompt('Option ' + n + (n > 2 ? ' (empty = done)' : ''), { max: 100, allowEmpty: n > 2, ok: n > 2 ? 'Add/Done' : 'Next' }, function (v) {
          if (v) options.push(v);
          if (v && options.length < 12) return ask();
          ui.menu('Answers allowed', [
            { label: 'One answer', run: function () { send(1); } },
            { label: 'Several answers', run: function () { send(0); } }
          ]);
        });
      })();
      function send(count) {
        ui.req('send_poll', { to: jid, question: question, options: options, selectable_count: count }, 'Poll', function () {
          ui.toast('Poll sent');
        }, 30000);
      }
    });
  };

  // voted() runs after a vote was accepted.
  more.poll = function (jid, m, voted) {
    ui.toast('Loading poll…', 1500);
    net.request('get_poll', { chat_jid: jid, poll_id: m.id }, function (err, p) {
      if (!p || !p.options) p = null;      // the daemon does not have this poll
      var question = p ? p.question : m.poll.question;
      var count = p ? p.selectable_count : m.poll.selectable_count;
      var opts = p ? p.options : m.poll.options.map(function (name, i) { return { index: i, name: name, vote_count: null, voters: [] }; });
      var own = net.ownJid();
      var choices = opts.map(function (o) {
        var mine = (o.voters || []).some(function (v) { return Z.bareJid(v) === own; });
        return {
          label: o.name, value: o.index, checked: mine,
          hint: o.vote_count == null ? '' : o.vote_count + ' vote' + (o.vote_count === 1 ? '' : 's') +
            (o.voters && o.voters.length ? ': ' + o.voters.slice(0, 4).map(Z.names.get).join(', ') : '')
        };
      });
      var multi = count !== 1;
      ui.pick(Z.clip(question, 40), choices, { multi: multi, max: count > 1 ? count : 0, ok: 'Vote', modal: false }, function (chosen) {
        ui.req('vote_poll', { chat_jid: jid, poll_id: m.id, selected_option_indices: chosen.map(function (c) { return c.value; }) }, 'Vote', function () {
          ui.toast('Vote sent');
          if (voted) voted();
        });
      });
      if (!p) ui.toast('Results unavailable; you can still vote', 2500);
    }, 15000);
  };

  more.sendLocation = function (jid) {
    function send(lat, lon, name) {
      var p = { to: jid, latitude: lat, longitude: lon };
      if (name) p.name = name;
      ui.req('send_location', p, 'Location', function () { ui.toast('Location sent'); }, 30000);
    }
    function askName(lat, lon) {
      ui.prompt('Place name (optional)', { allowEmpty: true, ok: 'Send' }, function (n) { send(lat, lon, n); });
    }
    ui.menu('Send location', [
      navigator.geolocation ? { label: 'My current location (GPS)', run: function () {
        ui.toast('Finding your location…', 30000);
        navigator.geolocation.getCurrentPosition(function (pos) {
          ui.toast('Found (±' + Math.round(pos.coords.accuracy) + ' m)', 1500);
          askName(pos.coords.latitude, pos.coords.longitude);
        }, function (e) {
          ui.toast('Location unavailable: ' + (e.message || e.code), 3500);
        }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 120000 });
      } } : null,
      { label: 'Enter coordinates', run: function () {
        ui.prompt('Latitude, longitude', { placeholder: '13.0827, 80.2707' }, function (v) {
          var parts = v.split(/[,\s]+/).map(parseFloat);
          if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1]) || Math.abs(parts[0]) > 90 || Math.abs(parts[1]) > 180) {
            ui.toast('Use "latitude, longitude"');
            return;
          }
          askName(parts[0], parts[1]);
        });
      } }
    ]);
  };

  // ---------------------------------------------------------------- settings
  var BG = [0, 15, 30, 60];
  more.settings = function () {
    var items = [
      { t: 'Notifications', sw: 'notify', s: function () { return 'While the app is in the background'; },
        run: function () { Z.setSetting('notify', !Z.settings.notify); if (Z.settings.notify) Z.notify.ask(); } },
      { t: 'Check while closed', s: function () {
          return (Z.settings.bgCheck ? 'Every ' + Z.settings.bgCheck + ' min' : 'Off') + ' · notifies when the app is not running';
        },
        run: function () {
          var i = (BG.indexOf(Z.settings.bgCheck) + 1) % BG.length;
          Z.setSetting('bgCheck', BG[i]);
          Z.bg.schedule();
        } },
      { t: 'Instant notifications', sw: 'keepAwake', s: function () { return 'Stays running in the background; uses some battery'; },
        run: function () { Z.setSetting('keepAwake', !Z.settings.keepAwake); Z.wake(); } },
      { t: 'Profile photos', sw: 'photos', s: function () { return 'In chat lists and info; uses data'; },
        run: function () { Z.setSetting('photos', !Z.settings.photos); } },
      { t: 'Load photos in chats', s: function () { return (Z.settings.autoPhotos ? 'Automatic' : 'When opened') + ' · photos under 1 MB'; },
        run: function () { Z.setSetting('autoPhotos', !Z.settings.autoPhotos); } },
      { t: 'Appear online', sw: 'online', s: function () { return 'While the app is open'; },
        run: function () { Z.setSetting('online', !Z.settings.online); Z.presence(); } },
      { t: 'Send typing', sw: 'typing',
        run: function () { Z.setSetting('typing', !Z.settings.typing); } },
      { t: 'Read receipts', sw: 'readReceipts', s: function () { return 'Mark chats read on open'; },
        run: function () { Z.setSetting('readReceipts', !Z.settings.readReceipts); } },
      { t: 'Text size', s: function () { return Z.settings.font; },
        run: function () {
          var f = ['small', 'normal', 'large'], i = (f.indexOf(Z.settings.font) + 1) % 3;
          Z.setSetting('font', f[i]);
          Z.applyLook();
        } },
      { t: 'Theme', s: function () { return Z.settings.theme === 'dark' ? 'Dark' : 'Light'; },
        run: function () { Z.setSetting('theme', Z.settings.theme === 'dark' ? 'light' : 'dark'); Z.applyLook(); } },
      { t: 'WhatsApp account', s: function () {
          var k = Z.login.kind(), s = net.status || {};
          return k === 'linked' ? (s.name || 'Linked') + (s.phone ? ' · +' + s.phone : '') + ' · log out'
            : k === 'out' ? 'Logged out · link again' : k === 'unpaired' ? 'Not linked · link now' : 'unknown';
        }, run: function () { Z.login.accountMenu(); } },
      { t: 'Connection', s: function () { return net.status ? net.status.state : 'unknown'; }, run: connection },
      { t: 'Storage', s: function () { return 'Database and media cache'; }, run: storage },
      { t: 'Protocol log', s: function () { return 'Last 60 frames'; }, run: function () { ui.page('Protocol log', Z.logText() || '(empty)'); } },
      { t: 'About', s: function () { return 'Wabi for KaiOS ' + Z.VERSION; }, run: about }
    ];
    var list = new ui.List({
      title: 'Settings',
      items: items,
      row: function (it) { return { t: it.t, s: it.s && it.s(), sw: it.sw && !!Z.settings[it.sw] }; },
      select: function (it, i) { it.run(); this.update(i); ui.refresh(); },
      center: 'Change',
      resume: function () { this.render(); }
    });
    ui.push(list);
  };

  function connection() {
    var s = net.status || {};
    var view = ui.page('Connection', [
      ['WhatsApp', s.state],
      ['Account', s.name],
      ['Phone', s.phone],
      ['Service', net.ready ? 'Connected' : 'Not connected'],
      ['Checking', '…']
    ]);
    net.request('doctor_check', null, function (err, d) {
      if (err) { view.fill([['WhatsApp', s.state], ['Service', net.ready ? 'Connected' : 'Not connected'], ['Health check', err.message]]); return; }
      view.fill([
        ['WhatsApp', d.connection_state],
        ['Account', s.name],
        ['Phone', s.phone],
        ['Background service', d.daemon_running ? 'Running' : 'Not running'],
        ['Database', (d.database_ok ? 'OK, ' : 'Problem, ') + Z.bytes(d.database_bytes)],
        ['Media cache', Z.bytes(d.media_cache_bytes)]
      ]);
    }, 30000);
  }

  function storage() {
    ui.req('get_storage_usage', null, 'Storage', function (d) {
      ui.page('Storage', [
        ['Database', Z.bytes(d.database_bytes)],
        ['Media cache', Z.bytes(d.media_bytes) + ' in ' + d.media_files + ' files'],
        'Photos, files and voice messages you open are kept on this phone. Clearing frees phone storage; they download again when opened.'
      ], [{ label: 'Clear media cache', run: function () {
        ui.confirm('Delete cached media files?', 'Clear', function () {
          ui.req('clear_media_cache', null, 'Clear cache', function () { Z.media.forgetAll(); ui.toast('Cleared'); });
        });
      } }]);
    });
  }

  function about() {
    ui.page('About', [
      ['App', 'Wabi for KaiOS ' + Z.VERSION],
      ['Back end', 'oxidezapd on this phone, ws://127.0.0.1:9527'],
      ['Scope', 'Chats, groups, photos, video, voice messages, documents, polls, reactions, status, contacts, profile photos and notifications. Calls are not handled.'],
      'Keys',
      ['Chat list', 'Left/Right tabs · 1 next unread · 0 top'],
      ['Dictate', 'Hold OK for 2 seconds in the message box to speak through Kaizen'],
      ['Chat', 'Up selects messages · Enter views, plays or opens · ⋮ message options · ↓ back to the composer'],
      ['Voice message', 'Rewind · Pause · speed 1x/1.5x/2x · Back stops'],
      ['Photo viewer', 'Enter/5 zoom · arrows pan · Options save, open, forward'],
      ['Desktop', 'F1/F2 soft keys, Esc back']
    ]);
  }
})();
