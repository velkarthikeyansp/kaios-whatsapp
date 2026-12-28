/*
 * Wabi for KaiOS: sharing contacts, as a vCard (.vcf) document with the name
 * and numbers as its caption. The daemon cannot send WhatsApp's own contact
 * cards. Three ways in: Insert > Contact in a chat, Share contact on an info
 * page, and Share in the phone's Contacts app ('wabi-share', which only Wabi
 * answers: tools/contacts-share.py; other apps can use the usual 'share').
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var share = Z.share = {};

  // A card is {name, tels: [string], emails: [string], org, vcf (its text, if it came with one)}.

  // ---------------------------------------------------------------- vCard
  function esc(s) { return String(s).replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n'); }
  function unesc(s) { return s.replace(/\\n/gi, ' ').replace(/\\(.)/g, '$1').trim(); }

  share.vcf = function (c) {
    var out = ['BEGIN:VCARD', 'VERSION:3.0', 'N:;' + esc(c.name) + ';;;', 'FN:' + esc(c.name)];
    if (c.org) out.push('ORG:' + esc(c.org));
    c.tels.forEach(function (t) { out.push('TEL;TYPE=CELL:' + t); });
    (c.emails || []).forEach(function (e) { out.push('EMAIL:' + e); });
    return out.concat('END:VCARD', '').join('\r\n');
  };

  // The cards in a .vcf file.
  share.parse = function (text) {
    var cards = [], c = null, family = '';
    String(text).replace(/\r?\n[ \t]/g, '').split(/\r?\n/).forEach(function (line) {
      var at = line.indexOf(':');
      if (at < 0) return;
      var key = line.slice(0, at).split(';')[0].replace(/^.*\./, '').toUpperCase(), v = line.slice(at + 1);
      if (key === 'BEGIN') { c = { name: '', tels: [], emails: [], org: '', lines: [] }; family = ''; }
      if (!c) return;
      c.lines.push(line);
      if (key === 'FN') c.name = unesc(v);
      else if (key === 'N') { v = v.split(';'); family = unesc([v[1] || '', v[0] || ''].join(' ')); }
      else if (key === 'TEL' && v.trim()) c.tels.push(unesc(v).replace(/^tel:/i, ''));
      else if (key === 'ORG') c.org = unesc(v);
      else if (key === 'END') {
        c.name = c.name || family || c.org || c.tels[0] || 'Contact';
        c.vcf = c.lines.concat('').join('\r\n');
        delete c.lines;
        cards.push(c);
        c = null;
      }
    });
    return cards;
  };

  // The daemon stores a file under an ASCII name, so a name in another script
  // would become a row of underscores: use the number then.
  function fileName(c) {
    var n = c.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    return (/[^\x00-\x7f]/.test(c.name) || !n ? 'contact_' + (Z.digits(c.tels[0]) || 'card') : n).slice(0, 60) + '.vcf';
  }

  // ---------------------------------------------------------------- sending
  function send(chat, cards) {
    var view = ui.top();
    if (!view || !view.isChat || view.jid !== chat.jid) { Z.chat.open(chat); view = ui.top(); }
    cards.forEach(function (c) {
      view.sendFile(new Blob([c.vcf || share.vcf(c)], { type: 'text/vcard' }), {
        name: fileName(c), asDoc: true, kind: 'document', caption: [c.name].concat(c.tels).join('\n')
      });
    });
  }

  function ask(chat, cards) {
    var c = cards[0], n = cards.length;
    ui.confirm('Send ' + (n > 1 ? n + ' contacts' : c.name + (c.tels.length ? ' (' + c.tels.join(', ') + ')' : '')) +
      ' to ' + (chat.name || Z.names.get(chat.jid)) + '?', 'Send', function () { send(chat, cards); });
  }

  // Share these cards: choose the chat, then confirm.
  share.cards = function (cards) {
    Z.more.pickChat('Send contact to', function (chat) { ask(chat, cards); });
  };

  // ---------------------------------------------------------------- choosing a contact
  // The phone's own address book. cb(cards); empty without permission.
  function phoneBook(cb) {
    var req;
    try { req = navigator.mozContacts.find({ sortBy: 'givenName', sortOrder: 'ascending' }); }
    catch (e) { return cb([]); }
    req.onerror = function () { Z.log('!!', 'contacts: ' + (req.error && req.error.name)); cb([]); };
    req.onsuccess = function () {
      function values(list) { return (list || []).map(function (x) { return x.value; }).filter(Boolean); }
      cb((req.result || []).map(function (c) {
        var tels = values(c.tel), name = c.name && c.name[0] ||
          [c.givenName && c.givenName[0], c.familyName && c.familyName[0]].filter(Boolean).join(' ');
        var org = c.org && c.org[0] || '';
        return { name: name || org || tels[0] || '', tels: tels, emails: values(c.email), org: org };
      }).filter(function (c) { return c.tels.length || c.emails.length; }));
    };
  }

  // The same person in both books: the last 9 digits agree, whether or not
  // the number was saved with its country code.
  function tail(n) { return Z.digits(n).slice(-9); }

  // Insert > Contact: the phone's contacts and WhatsApp's in one list.
  share.pickFor = function (chat) {
    var book = null;
    function ready(cb) {
      if (book) return cb();
      phoneBook(function (list) { book = list; cb(); });
    }
    ui.push(new ui.List({
      title: 'Send contact',
      filter: true,
      empty: 'No contacts found.',
      row: function (c) { return { t: c.name, s: c.tels.join(', ') || c.emails[0], av: c.jid || 'tel:' + c.tels[0] }; },
      fetch: function (q, cb) {
        var p = { limit: 200 }, low = q.toLowerCase(), num = Z.digits(q);
        if (q) p.query = q;
        ready(function () {
          net.request('list_contacts', p, function (err, d) {
            var known = {}, jids = {};
            var wa = err ? [] : (d.contacts || []).filter(function (c) { return /@s\.whatsapp\.net$/.test(c.jid); });
            wa.forEach(function (c) { jids[tail(c.phone || Z.phoneOf(c.jid))] = c.jid; });
            var list = book.filter(function (c) {
              c.tels.forEach(function (t) { known[tail(t)] = true; c.jid = c.jid || jids[tail(t)]; });
              return !q || c.name.toLowerCase().indexOf(low) >= 0 ||
                num && c.tels.some(function (t) { return Z.digits(t).indexOf(num) >= 0; });
            });
            wa.forEach(function (c) {
              var n = c.phone || Z.phoneOf(c.jid);
              if (!known[tail(n)]) list.push({ name: Z.names.contactName(c), tels: ['+' + n], emails: [], org: '', jid: c.jid });
            });
            list.sort(function (a, b) { return a.name.localeCompare(b.name); });
            if (err && !list.length) return cb(err);
            cb(null, list, false);
          });
        });
      },
      select: function (c) { ui.pop(); ask(chat, [c]); },
      center: 'Send',
      left: { label: 'Cancel', run: function () { ui.pop(); } }
    }));
  };

  // ---------------------------------------------------------------- from other apps
  function received(blobs) {
    var cards = [], left = blobs.length;
    function next() {
      if (--left > 0) return;
      if (!cards.length) { ui.toast('No contact in that file', 3000); return; }
      function go() { ui.popTo(null); share.cards(cards); }
      if (net.ready) go();
      else Z.on('ready', function once() { Z.off('ready', once); go(); });
    }
    if (!left) { left = 1; return next(); }
    blobs.forEach(function (b) {
      var r = new FileReader();
      r.onload = function () { cards = cards.concat(share.parse(r.result)); next(); };
      r.onerror = next;
      r.readAsText(b);
    });
  }

  if (navigator.mozSetMessageHandler) {
    try {
      navigator.mozSetMessageHandler('activity', function (req) {
        if (!/^(wabi-)?share$/.test(req.source.name)) return;
        var blobs = [].slice.call(req.source.data.blobs || []);
        if (document.readyState === 'complete') received(blobs);
        else window.addEventListener('load', function () { setTimeout(function () { received(blobs); }, 0); });
      });
    } catch (e) { /* not available */ }
  }
})();
