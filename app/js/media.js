/*
 * Wabi for KaiOS: profile photos, media (view, play, open, save, send)
 * and the voice recorder.
 *
 * How media moves (daemon web bridge, same port as the socket):
 *   download  download_media {destination: <media dir>/oz-<id>} writes the
 *             file, then GET /media/oz-<id>?token=… serves it.
 *   upload    PUT /media/u-<name>?token=… stages bytes, then send_media /
 *             send_audio / set_profile_picture name that path.
 * Files picked from phone storage are sent from their own path instead, so a
 * document keeps its real file name.
 *
 * Memory: images are drawn at screen size and Gecko decodes them at that size
 * (image.downscale-during-decode). At most one full-size item (viewer or
 * player) is open, and its blob URL is revoked when it closes. Profile photos
 * are 32px, loaded only for rows near the selection, one request at a time.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var media = Z.media = {};
  var av = Z.avatar = {};

  // ================================================================ helpers
  function base() {
    return String(typeof OXZ_URL === 'undefined' ? 'ws://127.0.0.1:9527/ws' : OXZ_URL)
      .replace(/^ws/, 'http').replace(/\/ws(\?.*)?$/, '') + '/media';
  }

  media.url = function (key) {
    return base() + '/' + key + '?token=' + encodeURIComponent(typeof OXZ_TOKEN === 'undefined' ? '' : OXZ_TOKEN);
  };

  // The daemon reads the account from the start of a media key ("a2-…") and
  // takes the first account without one. After linking again the first is the
  // retired one, and every photo would be refused with a 404.
  function mine(key) { return net.account > 1 ? 'a' + net.account + '-' + key : key; }

  function safe(s) { return String(s || '').replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '').slice(0, 90); }

  var EXT = {
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
    'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/amr': '.amr', 'application/pdf': '.pdf',
    'text/plain': '.txt', 'text/vcard': '.vcf', 'text/x-vcard': '.vcf'
  };
  function extOf(mime) { return EXT[String(mime || '').split(';')[0].trim()] || ''; }

  function xhr(method, url, opts, cb) {
    var x;
    try { x = new XMLHttpRequest({ mozSystem: true }); } catch (e) { x = new XMLHttpRequest(); }
    x.open(method, url, true);
    if (opts.type) x.responseType = opts.type;
    x.timeout = opts.timeout || 60000;
    x.onload = function () { cb(x.status >= 200 && x.status < 300 ? null : { code: 'http', status: x.status, message: 'HTTP ' + x.status }, x); };
    x.onerror = function () { cb({ code: 'network', message: 'Could not reach the daemon' }, x); };
    if (opts.progress) x.onprogress = function (e) { if (e.lengthComputable && e.total) opts.progress(e.loaded / e.total); };
    x.ontimeout = function () { cb({ code: 'timeout', message: 'Timed out' }, x); };
    x.send(opts.body || null);
    return x;
  }

  media.dir = Z.load('mediaDir', '/data/local/oxidezap/run/oxidezap/media');
  var askedDir = false;
  Z.on('ready', function () {
    if (askedDir) return;
    askedDir = true;
    net.request('doctor_check', null, function (err, d) {
      if (!err && d && d.media_cache_dir) { media.dir = d.media_cache_dir; Z.save('mediaDir', media.dir); }
    }, 30000);
  });

  // ================================================================ profile photos
  var AV_MAX = 300;
  var avCache = Z.load('av', {});          // jid -> [url or 'key:' + media key, expiresMs]
  var avOrder = Object.keys(avCache);
  var avPause = 0;   // no photo lookups until then (WhatsApp said: too many)
  var avQueue = [], avBusy = false, avWait = {}, avSaveTimer = null;

  function avPut(jid, url, exp) {
    if (!(jid in avCache)) {
      avOrder.push(jid);
      while (avOrder.length > AV_MAX) delete avCache[avOrder.shift()];
    }
    avCache[jid] = [url, exp];
    clearTimeout(avSaveTimer);
    avSaveTimer = setTimeout(function () { Z.save('av', avCache); }, 2000);
  }

  // CDN links carry their own expiry (oe=<hex seconds>).
  function expiryOf(url) {
    var m = /[?&]oe=([0-9A-Fa-f]+)/.exec(url);
    return m ? parseInt(m[1], 16) * 1000 - 3600000 : Date.now() + 2 * 864e5;
  }

  function avAskable(jid) { return /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid || ''); }

  // Photos the daemon keeps are stored by key: the URL carries the token.
  function avUrl(v) { return v.indexOf('key:') === 0 ? media.url(v.slice(4)) : v; }

  // Cached URL or '' (no network).
  av.cached = function (jid) {
    var e = avCache[jid];
    return e && e[1] > Date.now() ? avUrl(e[0]) : '';
  };

  // cb(url) with '' when there is no photo (or photos are off).
  // v2.0 learned to look at communities: ask again about groups without a photo.
  if (Z.load('avRules', 0) < 2) {
    avOrder = avOrder.filter(function (j) {
      if (!Z.isGroupJid(j) || avCache[j][0]) return true;
      delete avCache[j];
      return false;
    });
    Z.save('av', avCache);
    Z.save('avRules', 2);
  }

  av.get = function (jid, cb) {
    if (!Z.settings.photos || !avAskable(jid)) return cb('');
    var e = avCache[jid];
    if (e && e[1] > Date.now()) return cb(avUrl(e[0]));
    if (Z.isGroupJid(jid)) return groupPhoto(jid, cb);
    if (avWait[jid]) { avWait[jid].push(cb); return; }
    if (Date.now() < avPause) return cb('');
    avWait[jid] = [cb];
    avQueue.push(jid);
    // Newest asks first (rows the user just scrolled to); drop stale asks.
    while (avQueue.length > 24) delete avWait[avQueue.shift()];
    avPump();
  };

  function avPump() {
    if (avBusy || !avQueue.length || !net.ready) return;
    avBusy = true;
    var jid = avQueue.pop();
    net.request('get_profile', { jid: jid }, function (err, p) {
      avBusy = false;
      var url = (!err && p && p.picture_url) || '';
      if (err && Z.rateLimited(err)) {
        // Asking on would keep the limit going: drop the queue for 15 minutes.
        avPause = Date.now() + 15 * 60000;
        avQueue = [];
        avWait = {};
        return;
      }
      // No photo: ask again in two days; an error: in six hours.
      avPut(jid, url, url ? expiryOf(url) : Date.now() + (err ? 6 * 3600000 : 2 * 864e5));
      var w = avWait[jid] || [];
      delete avWait[jid];
      w.forEach(function (f) { try { f(url); } catch (e) { /* view gone */ } });
      setTimeout(avPump, 150);
    }, 20000);
  }
  Z.on('ready', avPump);

  // Group photos. get_profile refuses groups, so they come the way the desktop
  // app gets them: ensure_avatars on the daemon's account protocol, answered by
  // avatar_ready events with the key of a small image in the media cache ('' =
  // no photo). Those events come with all the others, so the connection is
  // opened for a batch and closed soon after the last answer.
  // A community's announcement group has no photo of its own: WhatsApp shows the
  // community's. The hello on that connection says which group belongs where.
  var parents = {};
  function learnParents(text) {
    var m;
    try { m = JSON.parse(text); } catch (e) { return; }
    (m.snapshot && m.snapshot.chats || []).forEach(function (c) {
      var h = c.group_hierarchy;
      if (h && h.role === 'subgroup' && h.kind === 'announcement' && h.parent_jid) parents[c.jid] = h.parent_jid;
    });
  }
  function fromCommunity(jid) {
    var up = parents[jid];
    if (!up || up === jid) return gDone(jid, '', 2 * 864e5);
    av.get(up, function () {
      var e = avCache[up];
      if (e && e[1] > Date.now()) gDone(jid, e[0], e[1] - Date.now());
      else gDone(jid, '', 0);      // no answer yet: asked for again later
    });
  }

  var gWait = {}, gAsk = [], gSock = null, gOpen = false, gTimer = null, gIdle = null;

  function groupPhoto(jid, cb) {
    if (gWait[jid]) { gWait[jid].push(cb); return; }
    if (!net.ready || !net.account) return cb('');
    gWait[jid] = [cb];
    gAsk.push(jid);
    clearTimeout(gTimer);
    gTimer = setTimeout(gSend, 200);
  }

  function gDone(jid, value, ms) {
    var w = gWait[jid];
    if (!w) return;
    delete gWait[jid];
    if (ms) avPut(jid, value, Date.now() + ms);
    w.forEach(function (f) { try { f(avUrl(value)); } catch (e) { /* view gone */ } });
    if (!Object.keys(gWait).length) gCloseIn(5000);
  }

  function gCloseIn(ms) {
    clearTimeout(gIdle);
    gIdle = setTimeout(gClose, ms);
  }

  // Whatever is unanswered keeps its initials, and is asked for again later.
  function gClose() {
    clearTimeout(gIdle);
    var s = gSock;
    gSock = null;
    gOpen = false;
    gAsk = [];
    if (s) { s.onclose = null; try { s.close(); } catch (e) { /* ignore */ } }
    Object.keys(gWait).forEach(function (jid) { gDone(jid, '', 0); });
    clearTimeout(gIdle);
  }

  function gSend() {
    if (!gSock) return gConnect();
    if (!gOpen || !gAsk.length) return;
    var items = gAsk.map(function (jid) { return { jid: jid, need_bytes: true, cache_miss: true }; });
    gAsk = [];
    gSock.send(JSON.stringify({ id: 2, request: 'ensure_avatars', items: items }));
    gCloseIn(25000);
  }

  function gConnect() {
    var s;
    try { s = new WebSocket(OXZ_URL + '?token=' + encodeURIComponent(OXZ_TOKEN)); } catch (e) { return gClose(); }
    gSock = s;
    gCloseIn(25000);
    s.onopen = function () {
      s.send(JSON.stringify({ id: 1, request: 'hello', protocol: 47,
        scope: { scope: 'account', account: net.account },
        session_events: true, owns_window: false, call_video: false }));
    };
    s.onmessage = function (ev) {
      // Only the first bytes name the frame; the rest can be a whole history.
      var text = String(ev.data), head = text.slice(0, 80);
      if (head.indexOf('"type":"hello"') >= 0) { gOpen = true; learnParents(text); return gSend(); }
      if (head.indexOf('"type":"error"') >= 0) {
        Z.log('!!', 'group photos: ' + text.slice(0, 200));
        return gClose();
      }
      var ready = head.indexOf('avatar_ready') >= 0;
      if (!ready && head.indexOf('avatar_failed') < 0) return;
      var m;
      try { m = JSON.parse(text); } catch (e) { return; }
      var v = m.event && (m.event.avatar_ready || m.event.avatar_failed);
      if (!v) { if (m.jid) gDone(m.jid, '', 0); return; }   // WhatsApp is offline
      if (ready && !v.key) fromCommunity(v.jid);
      else if (ready) gDone(v.jid, 'key:' + v.key, 2 * 864e5);
      else gDone(v.jid, '', v.retryable ? 3600000 : 2 * 864e5);
    };
    s.onclose = function () { if (s === gSock) gClose(); };
    s.onerror = function () { /* onclose follows */ };
  }

  av.forget = function (jid) { if (avCache[jid]) avCache[jid][1] = 0; };

  var COLORS = ['#5b8266', '#5f8a9a', '#b8704a', '#83739c', '#a98a3d', '#a8606a', '#4f7f80', '#7f8a4c'];
  function colorOf(jid) {
    var h = 0, s = String(jid || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return COLORS[Math.abs(h) % COLORS.length];
  }

  av.color = colorOf;

  // keep = 1: the colour itself; 0: all of `to` (0 black, 255 white).
  function mix(hex, to, keep) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgb(' + [n >> 16, n >> 8 & 255, n & 255].map(function (c) {
      return Math.round(c * keep + to * (1 - keep));
    }).join(',') + ')';
  }

  // "Maya Chen" -> MC; a number or a single word -> one character.
  function initials(name) {
    var w = String(name || '').split(/\s+/).map(function (x) {
      return x.replace(/^[^A-Za-z0-9À-￿]+/, '');
    }).filter(Boolean);
    if (!w.length) return '#';
    return (w[0].charAt(0) + (w.length > 1 && !/^\d/.test(w[0]) ? w[w.length - 1].charAt(0) : '')).toUpperCase();
  }

  // A round placeholder, as in Signal: initials in a dark shade on a pale one
  // of the same colour. fill() puts the photo in.

  av.el = function (jid, name, cls) {
    var s = Z.el('span', cls || 'av', initials(name));
    s.style.background = mix(colorOf(jid), 255, 0.28);
    s.style.color = mix(colorOf(jid), 0, 0.55);
    s.dataset.jid = jid || '';
    return s;
  };

  av.fill = function (el) {
    if (!el || el.dataset.done || !Z.settings.photos) return;
    var jid = el.dataset.jid;
    if (!avAskable(jid)) return;
    el.dataset.done = '1';
    av.get(jid, function (url) {
      if (!url) return;
      var img = Z.el('img');
      // The initials stay until the whole photo is there.
      img.onload = function () { img.onload = null; el.appendChild(img); };
      img.onerror = function () { av.forget(jid); if (img.parentNode) img.parentNode.removeChild(img); };
      img.src = url;
    });
  };

  // ================================================================ media cache
  var have = Z.load('have', {});            // key -> size, bounded
  var haveOrder = Object.keys(have);
  var inflight = {};

  function markHave(key, size) {
    if (!(key in have)) { haveOrder.push(key); while (haveOrder.length > 300) delete have[haveOrder.shift()]; }
    have[key] = size;
    Z.save('have', have);
  }

  // Photo sizes, so a bubble has its final height before its photo is drawn.
  var dims = Z.load('dims', {}), dimsOrder = Object.keys(dims), dimsTimer = null;
  function keepDims(key, wh) {
    if (!dims[key]) { dimsOrder.push(key); while (dimsOrder.length > 300) delete dims[dimsOrder.shift()]; }
    dims[key] = wh;
    clearTimeout(dimsTimer);
    dimsTimer = setTimeout(function () { Z.save('dims', dims); }, 2000);
  }
  function fitPhoto(im, wh) {   // the limits .photo img has in style.css
    var k = Math.min(1, 181 / wh[0], 150 / wh[1]);
    im.style.width = Math.round(wh[0] * k) + 'px';
    im.style.height = Math.round(wh[1] * k) + 'px';
    im._sized = true;
  }
  function dropHave(key) { delete have[key]; Z.save('have', have); }
  media.forgetAll = function () { have = {}; haveOrder = []; Z.save('have', have); };

  // A forward's file is the original's (see chat.js).
  function srcOf(m) { return m._src || m; }
  media.keyOf = function (m) { return mine('oz-' + safe(srcOf(m).id)); };

  // The type to treat a message's media as. The daemon reports some videos
  // (and WhatsApp's GIFs, which are MP4s) with their thumbnail's type,
  // image/jpeg, so the message kind wins over it.
  media.mimeOf = function (m) {
    var mime = String(m && m.media && m.media.mime_type || '').split(';')[0].toLowerCase();
    var k = m && m.kind;
    if ((k === 'video' || k === 'gif') && !/^video\//.test(mime)) return 'video/mp4';
    if (k === 'image' && !/^image\//.test(mime)) return 'image/jpeg';
    return mime;
  };
  media.has = function (m) { return !!(m && m.media && have[media.keyOf(m)]); };
  media.thumbUrl = function (m) { return media.url(media.keyOf(m)); };
  media.isPhoto = function (m) {
    return m && m.media && /^image\/(jpeg|png|gif|bmp)/.test(media.mimeOf(m)) && m.kind !== 'sticker';
  };

  // Make sure the daemon has the file. cb(err, key)
  media.ensure = function (m, cb) {
    var key = media.keyOf(m);
    if (have[key]) return cb(null, key);
    if (inflight[key]) { inflight[key].push(cb); return; }
    inflight[key] = [cb];
    net.request('download_media', {
      chat_jid: srcOf(m).chat_jid, message_id: srcOf(m).id, destination: media.dir + '/' + key
    }, function (err, d) {
      if (!err) markHave(key, d.size_bytes || 1);
      var w = inflight[key];
      delete inflight[key];
      w.forEach(function (f) { f(err, key); });
    }, 300000);
  };

  // The file as a typed Blob. cb(err, blob)
  // progress(p): -1 while the daemon fetches from WhatsApp, then 0..1.
  media.blob = function (m, max, cb, progress) {
    var size = m.media && m.media.size_bytes || 0;
    if (max && size > max) return cb({ code: 'too_big', message: Z.bytes(size) + ' is too large to open on this phone' });
    var retried = false;
    function get() {
      if (progress && !have[media.keyOf(m)]) progress(-1);
      media.ensure(m, function (err, key) {
        if (err) return cb(err);
        xhr('GET', media.url(key), { type: 'blob', timeout: 120000, progress: progress }, function (e2, x) {
          if (e2 && x.status === 404 && !retried) { retried = true; dropHave(key); return get(); }
          if (e2) return cb(e2);
          var type = media.mimeOf(m);
          cb(null, type ? new Blob([x.response], { type: type }) : x.response);
        });
      });
    }
    get();
  };

  function fileName(m) {
    var f = m.media && m.media.filename;
    if (f) return f.replace(/[\/\\]/g, '_');
    return 'Wabi-' + safe(m.id).slice(0, 12) + extOf(media.mimeOf(m));
  }
  media.fileName = fileName;

  // What a media message is, for drawing and for Enter.
  media.typeOf = function (m) {
    if (!m || !m.media || m.kind === 'revoked') return '';
    var mime = media.mimeOf(m);
    if (m.kind === 'sticker' || /webp/.test(mime)) return 'sticker';
    if (/^image\//.test(mime) && m.kind !== 'document') return 'photo';
    if (/^video\//.test(mime) && m.kind !== 'document') return 'video';
    if (/^audio\//.test(mime)) return /ogg|opus|amr/.test(mime) && m.kind !== 'document' ? 'voice' : 'audio';
    return 'document';
  };

  // Download failures: offer to ask the sender's phone to upload it again.
  function downloadFailed(m, err, retry) {
    if (err && err.code === 'too_big') { ui.toast(err.message, 3500); return; }
    ui.menu('Download failed', [
      { label: 'Try again', run: retry || function () { media.open(m); } },
      { label: 'Ask sender to re-upload', hint: 'For old or expired media', run: function () {
        ui.req('retry_media', { chat_jid: srcOf(m).chat_jid, message_id: srcOf(m).id }, 'Re-upload', function () {
          ui.toast('Requested. Try again in a minute.', 3500);
        });
      } },
      { label: 'Details', hint: ui.friendly(err), run: function () { ui.page('Download failed', [['Error', err && err.message]]); } }
    ]);
  }

  var LIMIT = { photo: 15e6, video: 24e6, audio: 16e6, voice: 16e6, document: 30e6 };
  var busy = false;

  // Enter on a media message.
  media.open = function (m, opts) {
    opts = opts || {};
    var type = media.typeOf(m);
    if (!type) return;
    if (type === 'sticker') { ui.toast('Stickers (WebP) cannot be shown on this phone', 3000); return; }
    if (type === 'document') { ui.push(new Prompt(m, opts)); return; }
    if (type === 'voice') { voice.toggle(m, opts.update); return; }
    if (busy) { ui.toast('Still downloading…'); return; }
    var view = type === 'photo' ? new Viewer(m, null, opts) : new Player(m, type === 'video', opts);
    ui.push(view);
    busy = true;
    media.blob(m, LIMIT[type], function (err, blob) {
      busy = false;
      if (ui.top() !== view) return;          // closed while loading
      if (err) { ui.pop(); return downloadFailed(m, err); }
      if (opts.done) opts.done();
      view.load(blob);
    }, function (p) { view.progress(p); });
  };

  function who(m) { return m.from_me ? 'You' : Z.names.get(m.sender_jid); }
  function clock(s) {
    s = Math.max(0, Math.floor(s || 0));
    var mm = Math.floor(s / 60), r = s % 60;
    return mm + ':' + (r < 10 ? '0' : '') + r;
  }
  media.clock = clock;

  // Options shared by viewer, players and the download prompt.
  function fileActions(m, getBlob, opts) {
    return [
      { label: 'Save to phone', run: function () { getBlob(function (b) { media.save(b, fileName(m)); }); } },
      { label: 'Open with another app', run: function () { getBlob(function (b) { media.share(b, fileName(m)); }); } },
      opts && opts.forward ? { label: 'Forward…', run: function () { opts.forward(m); } } : null,
      { label: 'Details', run: function () {
        ui.page('Details', [
          ['From', who(m)], ['Sent', Z.full(m.timestamp_ms)], ['File', fileName(m)],
          ['Type', media.mimeOf(m)], ['Size', Z.bytes(m.media.size_bytes)], m.text ? ['Caption', m.text] : null
        ]);
      } }
    ];
  }
  media.fileActions = fileActions;

  // ---------------------------------------------------------------- bubble blocks
  var DOCX = { pdf: '', doc: 'x-doc', docx: 'x-doc', odt: 'x-doc', rtf: 'x-doc', xls: 'x-xls', xlsx: 'x-xls',
    csv: 'x-xls', ods: 'x-xls', zip: 'x-zip', rar: 'x-zip', '7z': 'x-zip', txt: 'x-txt', vcf: 'x-txt', apk: 'x-apk' };

  function hashOf(s) {
    var h = 0;
    s = String(s || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  // The media part of a bubble. update() redraws the message.
  media.block = function (m, update) {
    var type = media.typeOf(m), size = m.media.size_bytes ? Z.bytes(m.media.size_bytes) : '', el;
    if (type === 'photo') {
      if (media.has(m) && !m._tmp) {
        el = Z.el('div', 'photo');
        var im = Z.el('img');
        im.onerror = function () {      // the daemon cleared it: load it again
          im.onerror = null;
          dropHave(media.keyOf(m));
          update();
        };
        var key = media.keyOf(m);
        if (dims[key]) fitPhoto(im, dims[key]);
        else im.addEventListener('load', function () {
          if (im.naturalWidth) keepDims(key, [im.naturalWidth, im.naturalHeight]);
        });
        im.src = media.thumbUrl(m);
        el.appendChild(im);
        return el;
      }
      el = Z.el('div', 'photo empty');
      var loading = inflight[media.keyOf(m)] || m._tmp;
      if (!m._tmp) media.autoLoad(m, update);
      if (loading) el.appendChild(Z.el('div', 'busy', m._tmp ? 'Sending…' : 'Loading…'));
      else el.appendChild(Z.el('div', 'dl'));
      if (size) el.appendChild(Z.el('span', 'size', size));
      return el;
    }
    if (type === 'video') {
      el = Z.el('div', 'vtile');
      var play = Z.el('div', 'play');
      play.appendChild(Z.el('i', 'ic ic-play'));
      el.appendChild(play);
      var vs = Z.el('span', 'size');
      vs.appendChild(Z.icon('video'));
      vs.appendChild(document.createTextNode(size));
      el.appendChild(vs);
      return el;
    }
    if (type === 'voice') {
      var st = voice.state(m.id);
      el = Z.el('div', 'voice');
      if (st.playing || st.paused) el.appendChild(Z.el('span', 'speed', voice.speed + 'x'));
      else {
        var btn = Z.el('span', 'vbtn');
        btn.appendChild(Z.el('i', 'ic ic-play'));
        el.appendChild(btn);
      }
      var wave = Z.el('div', 'wave'), h = hashOf(m.id), N = 26, on = Math.round(st.progress * N);
      for (var i = 0; i < N; i++) {
        h = (h * 1103515245 + 12345) & 0x7fffffff;
        var bar = Z.el('i', i < on ? 'on' : '');
        bar.style.height = (3 + (h % 15)) + 'px';
        wave.appendChild(bar);
      }
      el.appendChild(wave);
      el.appendChild(Z.el('span', 'vtime', st.busy ? 'Loading…' : st.playing || st.paused ? clock(st.time) + ' / ' + clock(st.duration) :
        (durations[m.id] ? clock(durations[m.id]) : size)));
      return el;
    }
    if (type === 'audio') {
      el = Z.el('div', 'music');
      el.appendChild(Z.el('div', 'note', '♪'));
      var mb = Z.el('div', 'dbody');
      mb.appendChild(Z.el('div', 'dname', m.media.filename || 'Audio'));
      mb.appendChild(Z.el('div', 'dsize', size));
      el.appendChild(mb);
      return el;
    }
    if (type === 'sticker') return Z.el('div', 'file', '🎭 Sticker');
    // document
    var name = fileName(m), dot = name.lastIndexOf('.'), ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    el = Z.el('div', 'doc');
    el.appendChild(Z.el('div', 'ext ' + (DOCX[ext] || ''), (ext || 'file').slice(0, 4).toUpperCase()));
    var db = Z.el('div', 'dbody');
    db.appendChild(Z.el('div', 'dname', name));
    db.appendChild(Z.el('div', 'dsize', size + (ext ? ' · ' + ext.toUpperCase() : '') + (m._tmp && m.status === 'pending' ? ' · sending…' : '')));
    el.appendChild(db);
    return el;
  };

  // Centre soft-key label for a selected message.
  media.verb = function (m) {
    var t = media.typeOf(m);
    if (t === 'voice') return voice.state(m.id).playing ? 'ic:pause' : 'Play';
    return { photo: 'View', video: 'Play', audio: 'Play', document: 'Open', sticker: 'Info' }[t] || '';
  };

  // ---------------------------------------------------------------- voice (inline)
  // One voice message plays at a time, inside its bubble. Soft keys while it
  // plays: Rewind · Pause · speed (1x, 1.5x, 2x). Back stops it.
  var durations = {};
  var voice = Z.voice = { id: null, speed: 1 };
  var vEl = null, vUrl = null, vUpdate = null, vBusy = null, vLast = 0;

  voice.state = function (id) {
    if (vBusy === id) return { busy: true, progress: 0 };
    if (voice.id !== id || !vEl) return { progress: 0 };
    var d = isFinite(vEl.duration) ? vEl.duration : (durations[id] || 0);
    return { playing: !vEl.paused, paused: vEl.paused, time: vEl.currentTime, duration: d,
      progress: d ? Math.min(1, vEl.currentTime / d) : 0 };
  };
  voice.active = function (id) { return voice.id === id && !!vEl; };

  function vNotify() { if (vUpdate) vUpdate(); ui.refresh(); }

  voice.stop = function () {
    var id = voice.id;
    if (vEl) {
      vEl.ontimeupdate = vEl.onended = vEl.onerror = vEl.onloadedmetadata = null;
      try { vEl.pause(); vEl.removeAttribute('src'); vEl.load(); } catch (e) { /* ignore */ }
    }
    if (vUrl) URL.revokeObjectURL(vUrl);
    vEl = vUrl = null;
    voice.id = null;
    if (id) vNotify();
    vUpdate = null;
  };

  voice.toggle = function (m, update) {
    if (voice.id === m.id && vEl) {
      if (vEl.paused) vEl.play(); else vEl.pause();
      vNotify();
      return;
    }
    voice.stop();
    vUpdate = update;
    vBusy = m.id;
    vNotify();
    media.blob(m, LIMIT.voice, function (err, blob) {
      vBusy = null;
      if (err) { vNotify(); return downloadFailed(m, err); }
      voice.id = m.id;
      vUpdate = update;
      vUrl = URL.createObjectURL(blob);
      vEl = new Audio();
      try { vEl.mozAudioChannelType = 'content'; } catch (e) { /* not KaiOS */ }
      vEl.src = vUrl;
      vEl.playbackRate = voice.speed;
      vEl.onloadedmetadata = function () { if (isFinite(vEl.duration)) durations[m.id] = vEl.duration; };
      vEl.ontimeupdate = function () {
        var now = Date.now();
        if (now - vLast > 450) { vLast = now; vNotify(); }
      };
      vEl.onended = function () { voice.stop(); };
      vEl.onerror = function () { ui.toast('This phone cannot play this voice message', 3000); voice.stop(); };
      vEl.play();
      vNotify();
    });
  };

  voice.rewind = function () { if (vEl) { vEl.currentTime = Math.max(0, vEl.currentTime - 5); vNotify(); } };
  voice.cycleSpeed = function () {
    voice.speed = voice.speed >= 2 ? 1 : voice.speed + 0.5;
    if (vEl) vEl.playbackRate = voice.speed;
    vNotify();
  };

  // ---------------------------------------------------------------- photo viewer
  // Black, full screen. Fit -> 2x -> 4x (capped at 960px wide to bound the decode).
  var ZOOM = [0, 480, 960];

  function Viewer(m, src, opts) {
    this.m = m;
    this.src = src;
    this.opts = opts || {};
    this.title = m ? who(m) : (this.opts.title || 'Photo');
    this.header = 'none';
    this.black = true;
    this.z = 0;
  }
  media.Viewer = Viewer;

  Viewer.prototype.mount = function (root) {
    root.classList.add('viewer');
    this.box = root;
    this.wait = Z.el('div', 'pinfo', 'Loading…');
    root.appendChild(this.wait);
    if (this.src) this.load(this.src);
  };

  Viewer.prototype.progress = function (p) {
    if (this.wait) this.wait.textContent = p < 0 ? 'Downloading from WhatsApp…' : 'Loading ' + Math.round(p * 100) + '%';
  };

  Viewer.prototype.load = function (src) {
    var self = this, root = this.box;
    this.src = src;
    if (this.wait) { root.removeChild(this.wait); this.wait = null; }
    this.url = typeof src === 'string' ? src : URL.createObjectURL(src);
    this.img = Z.el('img', 'v-img');
    this.img.onerror = function () { ui.toast('This image could not be shown', 3000); };
    this.img.onload = function () { self.apply(); };
    this.img.src = this.url;
    root.appendChild(this.img);
    if (this.m && this.m.text) { this.cap = Z.el('div', 'v-cap', Z.line(this.m.text, 140)); root.appendChild(this.cap); }
    ui.refresh();
  };

  Viewer.prototype.apply = function () {
    var w = ZOOM[this.z], img = this.img, box = this.box;
    if (!img) return;
    if (!w) { img.style.width = ''; img.style.maxWidth = '100%'; img.style.maxHeight = '100%'; box.classList.remove('zoomed'); }
    else {
      var nat = img.naturalWidth || w;
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.width = Math.min(w, Math.max(nat, 240)) + 'px';
      box.classList.add('zoomed');
      box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
      box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
    }
    if (this.cap) this.cap.classList.toggle('hidden', !!w);
    ui.refresh();
  };

  Viewer.prototype.sk = function () {
    if (!this.img) return ['Cancel', '', ''];
    return [this.z < ZOOM.length - 1 ? 'Zoom' : 'Fit', '', this.m || this.opts.actions ? 'Options' : ''];
  };

  Viewer.prototype.key = function (k) {
    var box = this.box, step = 48, self = this;
    if (!this.img) { if (k === 'SoftLeft') { ui.pop(); return true; } return false; }
    switch (k) {
      case 'SoftLeft': case 'Enter': case '5':
        this.z = (this.z + 1) % ZOOM.length; this.apply(); return true;
      case 'ArrowUp': box.scrollTop -= step; return true;
      case 'ArrowDown': box.scrollTop += step; return true;
      case 'ArrowLeft': box.scrollLeft -= step; return true;
      case 'ArrowRight': box.scrollLeft += step; return true;
      case 'SoftRight':
        if (this.opts.actions) ui.menu('Options', this.opts.actions);
        else if (this.m) ui.menu('Options', fileActions(this.m, function (cb) { cb(self.src); }, this.opts));
        return true;
    }
    return false;
  };

  Viewer.prototype.destroy = function () {
    if (this.img) { this.img.onload = this.img.onerror = null; this.img.src = ''; }
    if (this.url && typeof this.src !== 'string') URL.revokeObjectURL(this.url);
    this.img = this.src = null;
  };

  // ---------------------------------------------------------------- video and music players
  // Video: black, full screen, timeline at the bottom. Music: cover, title,
  // sender, timeline. Enter play/pause, Left/Right seek 5 s.
  // play() returns a promise on newer engines; its rejection is reported by onerror.
  function playEl(el) {
    try { var p = el.play(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* Enter plays */ }
  }

  function Player(m, isVideo, opts) {
    this.m = m;
    this.isVideo = isVideo;
    this.opts = opts || {};
    this.title = who(m);
    this.header = 'none';
    this.black = true;
  }

  Player.prototype.mount = function (root) {
    root.classList.add('player');
    this.root = root;
    if (!this.isVideo) {
      var art = Z.el('div', 'music-art');
      art.appendChild(Z.icon('music'));
      root.appendChild(art);
    }
    this.wait = Z.el('div', 'busy', 'Loading…');
    root.appendChild(this.wait);
    var ctl = Z.el('div', 'ctl');
    if (!this.isVideo) {
      ctl.appendChild(Z.el('div', 'ptitle', this.m.media.filename || 'Audio'));
      ctl.appendChild(Z.el('div', 'partist', who(this.m)));
    } else if (this.m.text) ctl.appendChild(Z.el('div', 'partist', Z.line(this.m.text, 80)));
    var tl = Z.el('div', 'timeline');
    this.fill = Z.el('i');
    tl.appendChild(this.fill);
    ctl.appendChild(tl);
    var times = Z.el('div', 'times');
    this.t1 = Z.el('span', '', '0:00');
    this.t2 = Z.el('span', '', '');
    times.appendChild(this.t1);
    times.appendChild(this.t2);
    ctl.appendChild(times);
    root.appendChild(ctl);
  };

  Player.prototype.progress = function (p) {
    if (this.wait) this.wait.textContent = p < 0 ? 'Downloading from WhatsApp…' : 'Loading ' + Math.round(p * 100) + '%';
  };

  Player.prototype.load = function (blob) {
    var self = this;
    this.blob = blob;
    if (this.wait) { this.root.removeChild(this.wait); this.wait = null; }
    this.url = URL.createObjectURL(blob);
    var el = this.el = Z.el(this.isVideo ? 'video' : 'audio');
    try { el.mozAudioChannelType = 'content'; } catch (e) { /* not KaiOS */ }
    el.src = this.url;
    if (this.isVideo) this.root.insertBefore(el, this.root.firstChild);
    // A big state mark over the picture, so a paused or failed video never
    // looks like a still photo.
    this.state = Z.el('div', 'pstate');
    this.root.appendChild(this.state);
    el.ontimeupdate = el.onloadedmetadata = function () { self.tick(); };
    el.onended = el.onpause = el.onplay = el.onplaying = el.onwaiting = function () { self.tick(); self.mark(); ui.refresh(); };
    el.onerror = function () {
      var c = el.error && el.error.code;
      self.failed = c === 3 ? 'This phone could not decode this ' + (self.isVideo ? 'video' : 'file') + '.'
        : c === 4 ? 'This format is not supported on this phone.'
        : 'Playback failed' + (c ? ' (error ' + c + ')' : '') + '.';
      Z.log('!!', 'player error ' + c + ' ' + media.mimeOf(self.m));
      self.mark();
      ui.refresh();
    };
    playEl(el);
    // If nothing has moved after a few seconds, say so rather than sit on a frame.
    this.stuckTimer = setTimeout(function () {
      if (self.el && !self.failed && !self.el.paused && self.el.currentTime === 0) {
        self.stuck = true;
        Z.log('!!', 'player stuck: readyState ' + self.el.readyState + ' ' + self.el.videoWidth + 'x' + self.el.videoHeight);
        self.mark();
      }
    }, 5000);
    this.mark();
    ui.refresh();
  };

  Player.prototype.mark = function () {
    var el = this.el, st = this.state;
    if (!st || !el) return;
    var text = '', cls = 'pstate';
    if (this.failed) { text = this.failed + ' Options \u2192 Open with another app may still play it.'; cls += ' err'; }
    else if (el.ended) { text = '\u21bb'; cls += ' big'; }
    else if (el.paused) { text = '\u25b6'; cls += ' big'; }
    else if (this.stuck && el.currentTime === 0) { text = 'Not starting. Press 5 to retry, or Options \u2192 Open with another app.'; cls += ' err'; }
    else if (el.readyState < 3 && el.currentTime === 0) { text = 'Starting\u2026'; }
    st.className = cls + (text ? '' : ' hidden');
    st.textContent = text;
  };

  Player.prototype.tick = function () {
    var el = this.el;
    if (!el) return;
    var d = isFinite(el.duration) ? el.duration : 0;
    this.t1.textContent = clock(el.currentTime);
    this.t2.textContent = d ? (this.isVideo ? '-' + clock(d - el.currentTime) : clock(d)) : '';
    this.fill.style.width = (d ? Math.round(el.currentTime / d * 100) : 0) + '%';
  };

  Player.prototype.sk = function () {
    if (!this.el) return ['Back', '', ''];
    return [this.isVideo ? 'Rewind' : 'Back', this.el.paused ? 'ic:play' : 'ic:pause', 'Options'];
  };

  Player.prototype.key = function (k) {
    var el = this.el, self = this;
    if (k === 'SoftLeft' && (!el || !this.isVideo)) { ui.pop(); return true; }
    if (!el) return false;
    switch (k) {
      case 'Enter': case '5':
        if (this.failed) return true;
        if (this.stuck) { this.stuck = false; try { el.load(); } catch (e) { /* ignore */ } playEl(el); this.mark(); return true; }
        if (el.paused) playEl(el); else el.pause();
        return true;
      case 'SoftLeft': el.currentTime = Math.max(0, el.currentTime - 10); return true;
      case 'ArrowLeft': el.currentTime = Math.max(0, el.currentTime - 5); return true;
      case 'ArrowRight': if (isFinite(el.duration)) el.currentTime = Math.min(el.duration, el.currentTime + 5); return true;
      case 'SoftRight':
        ui.menu('Options', fileActions(this.m, function (cb) { cb(self.blob); }, this.opts));
        return true;
    }
    return false;
  };

  Player.prototype.destroy = function () {
    var el = this.el;
    if (el) {
      el.ontimeupdate = el.onended = el.onpause = el.onplay = el.onerror = el.onloadedmetadata = null;
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch (e) { /* ignore */ }
    }
    clearTimeout(this.stuckTimer);
    if (this.url) URL.revokeObjectURL(this.url);
    this.el = this.blob = null;
  };

  // ---------------------------------------------------------------- download prompt (documents)
  // Dark overlay: file name, size, Download; then a progress bar; then
  // Open (another app, or read here for text) and Save.
  var TEXTY = /^(text\/|application\/(json|xml|csv|x-vcard|vcard))/;

  function Prompt(m, opts) {
    this.m = m;
    this.opts = opts || {};
    this.modal = true;
    this.state = 'ask';           // ask | loading | done
  }

  Prompt.prototype.mount = function (root) {
    root.classList.add('full');
    var box = Z.el('div', 'dlprompt');
    box.appendChild(Z.el('div', 'fname', fileName(this.m)));
    box.appendChild(Z.el('div', 'fsize', Z.bytes(this.m.media.size_bytes) + ' · ' + (media.mimeOf(this.m) || 'file')));
    var bar = Z.el('div', 'pbar hidden');
    this.fill = Z.el('i');
    bar.appendChild(this.fill);
    box.appendChild(bar);
    this.bar = bar;
    this.info = Z.el('div', 'pinfo', media.has(this.m) ? 'Downloaded' : '');
    box.appendChild(this.info);
    root.appendChild(box);
    if (this.isPdf() && media.has(this.m)) {
      var self = this;
      setTimeout(function () { if (self.state === 'ask') self.start(); }, 0);
    }
  };

  Prompt.prototype.isPdf = function () { return Z.pdf.is(media.mimeOf(this.m), this.m.media.filename); };

  Prompt.prototype.start = function () {
    var self = this;
    if (busy) { ui.toast('Still downloading…'); return; }
    this.state = 'loading';
    this.bar.classList.remove('hidden');
    this.info.textContent = 'Downloading…';
    busy = true;
    ui.refresh();
    media.blob(this.m, LIMIT.document, function (err, b) {
      busy = false;
      if (self.state !== 'loading') return;        // cancelled
      if (err) { ui.pop(); return downloadFailed(self.m, err, function () { media.open(self.m, self.opts); }); }
      if (self.isPdf()) {          // straight to the viewer, which can also save it
        var name = fileName(self.m);
        ui.pop();
        return Z.pdf.open(b, name);
      }
      self.blob = b;
      self.state = 'done';
      self.fill.style.width = '100%';
      self.info.textContent = 'Downloaded · Open or Save';
      ui.refresh();
    }, function (p) {
      if (p < 0) { self.info.textContent = 'Downloading from WhatsApp…'; self.fill.style.width = '15%'; }
      else { self.info.textContent = Math.round(p * 100) + '%'; self.fill.style.width = Math.round(15 + p * 85) + '%'; }
    });
  };

  Prompt.prototype.openIt = function () {
    var b = this.blob, m = this.m;
    if (TEXTY.test(media.mimeOf(m))) {
      var r = new FileReader();
      r.onload = function () {
        ui.page(fileName(m), String(r.result || '') + (b.size > 65536 ? '\n\n… (first 64 KB)' : ''));
      };
      r.readAsText(b.slice(0, 65536));
      return;
    }
    media.share(b, fileName(m));
  };

  Prompt.prototype.sk = function () {
    if (this.state === 'ask') return ['Cancel', '', 'Download'];
    if (this.state === 'loading') return ['Cancel', '', ''];
    return ['Close', 'Open', 'Save'];
  };

  Prompt.prototype.key = function (k) {
    var self = this;
    if (k === 'SoftLeft' || k === 'Back') { this.state = 'gone'; ui.pop(); return true; }
    if (this.state === 'ask' && (k === 'SoftRight' || k === 'Enter')) { this.start(); return true; }
    if (this.state === 'done') {
      if (k === 'Enter') { this.openIt(); return true; }
      if (k === 'SoftRight') { media.save(this.blob, fileName(this.m)); return true; }
      if (k === '5') { ui.menu('Options', fileActions(this.m, function (cb) { cb(self.blob); }, this.opts)); return true; }
    }
    return true;
  };

  Prompt.prototype.destroy = function () { this.state = 'gone'; this.blob = null; };

  // ---------------------------------------------------------------- phone storage
  function storageFor(type) {
    var t = String(type || '');
    if (/^image\//.test(t)) return ['pictures', 'Wabi/'];
    if (/^video\//.test(t)) return ['videos', 'Wabi/'];
    if (/^audio\//.test(t)) return ['music', 'Wabi/'];
    return ['sdcard', 'downloads/Wabi/'];
  }

  media.save = function (blob, name, cb) {
    if (!navigator.getDeviceStorage) { ui.toast('Saving needs KaiOS'); return; }
    var where = storageFor(blob.type), store = navigator.getDeviceStorage(where[0]);
    if (!store) { ui.toast('No storage available'); return; }
    var dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    (function attempt(n) {
      var path = where[1] + stem + (n ? '-' + n : '') + ext;
      var req = store.addNamed(blob, path);
      req.onsuccess = function () {
        ui.toast('Saved: ' + path, 3500);
        if (cb) cb(null, req.result);
      };
      req.onerror = function () {
        var e = req.error && req.error.name;
        if (n < 20 && /Exists|NoModification/i.test(String(e))) return attempt(n + 1);
        ui.toast('Could not save: ' + (e || 'error'), 3500);
        if (cb) cb(req.error || { message: 'save failed' });
      };
    })(0);
  };

  media.share = function (blob, name) {
    if (typeof MozActivity === 'undefined') { ui.toast('Needs KaiOS'); return; }
    try {
      var a = new MozActivity({ name: 'open', data: { type: blob.type, blob: blob, filename: name } });
      a.onerror = function () {
        var e = a.error && a.error.name;
        if (e === 'NO_PROVIDER') ui.toast('No app on this phone opens ' + (blob.type || 'this file') + '. Use Save to phone.', 4000);
        else if (e && e !== 'ActivityCanceled') ui.toast('Open: ' + e, 3000);
      };
    } catch (e) { ui.toast('Open failed: ' + e.message, 3000); }
  };

  // ---------------------------------------------------------------- picking
  // System picker (Gallery / Camera / Music / Video). cb(blob, name)
  media.pickActivity = function (types, cb) {
    if (typeof MozActivity === 'undefined') { ui.toast('Needs KaiOS'); return; }
    try {
      var a = new MozActivity({ name: 'pick', data: { type: types } });
      a.onsuccess = function () {
        var r = a.result || {};
        var blob = r.blob || r.file;
        if (!blob) { ui.toast('Nothing picked'); return; }
        var name = r.name || blob.name || '';
        cb(blob, String(name).replace(/^.*\//, ''), /^\//.test(name) ? name : '');
      };
      a.onerror = function () {
        var e = a.error && a.error.name;
        if (e === 'NO_PROVIDER') ui.toast('No app can pick that here. Try "File from phone".', 3500);
        else if (e && e !== 'ActivityCanceled') ui.toast('Pick: ' + e, 3000);
      };
    } catch (e) { ui.toast('Pick failed: ' + e.message, 3000); }
  };

  var SKIP = /(^|\/)(\.|obb\/|diag_logs|wlan_logs|msc_internal|kaigram\/|LOST\.DIR)|\.(bak[^\/]*|sqlite|log|db|tmp)$/i;

  // Browse phone storage, newest first. cb(file, fullPath)
  media.browse = function (cb) {
    if (!navigator.getDeviceStorage) { ui.toast('Needs KaiOS'); return; }
    var store = navigator.getDeviceStorage('sdcard');
    if (!store) { ui.toast('No storage available'); return; }
    var files = [], cursor;
    ui.toast('Reading phone storage…', 20000);
    try { cursor = store.enumerate(); } catch (e) { ui.toast('Storage: ' + e.message); return; }
    function done() {
      ui.toast('Found ' + files.length + ' files', 800);
      files.sort(function (a, b) { return (b.lastModifiedDate || 0) - (a.lastModifiedDate || 0); });
      ui.pick('Send a file', files.map(function (f) {
        var path = String(f.name), slash = path.lastIndexOf('/');
        return { label: path.slice(slash + 1), hint: path.slice(0, slash).replace(/^\/sdcard\/?/, '/') + ' · ' + Z.bytes(f.size), value: f };
      }), { filter: true, empty: 'No files found.' }, function (p) {
        var f = p[0].value, n = String(f.name);
        cb(f, n.replace(/^.*\//, ''), n.charAt(0) === '/' ? n : '/sdcard/' + n);
      });
    }
    cursor.onsuccess = function () {
      var f = cursor.result;
      if (!f) return done();
      if (!SKIP.test(f.name) && f.size > 0) files.push(f);
      if (files.length >= 400) return done();
      cursor.continue();
    };
    cursor.onerror = function () { ui.toast('Storage: ' + (cursor.error && cursor.error.name), 3000); };
  };

  // ---------------------------------------------------------------- sending
  // Stage bytes with the daemon. cb(err, path, key)
  media.stage = function (blob, name, cb) {
    var key = mine('u-' + (name ? safe(name) : Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36) + extOf(blob.type)));
    if (blob.size > 64 * 1048576) return cb({ message: 'Files over 64 MB cannot be sent' });
    xhr('PUT', media.url(key), { body: blob, timeout: 300000 }, function (err) {
      if (err) return cb({ code: err.code, message: 'Upload failed (' + err.message + ')' });
      cb(null, media.dir + '/' + key, key);
    });
  };

  media.discard = function (key) {
    if (key) xhr('DELETE', media.url(key), { timeout: 10000 }, function () {});
  };

  function sendFrom(to, path, o, cb) {
    var action, p;
    if (o.ptt) { action = 'send_audio'; p = { to: to, file_path: path, ptt: true }; }
    else {
      action = 'send_media';
      p = { to: to, file_path: path, as_document: !!o.asDoc };
      if (o.caption) p.caption = o.caption;
      if (o.type) p.mime_type = o.type;
    }
    net.request(action, p, cb, 300000);
  }

  // Send a file. o: {name, path (on the phone), caption, asDoc, ptt, type}
  // cb(err, {id, timestamp_ms})
  media.send = function (to, blob, o, cb) {
    o.type = o.type || blob.type || '';
    function staged() {
      // Documents keep their name; photos, videos and voice notes need none.
      media.stage(blob, o.asDoc ? o.name : '', function (err, path, key) {
        if (err) return cb(err);
        sendFrom(to, path, o, function (e2, d) { media.discard(key); cb(e2, d); });
      });
    }
    if (!o.path || o.ptt) return staged();
    sendFrom(to, o.path, o, function (err, d) {
      if (err && /read|No such|ermission|empty/i.test(err.message || '')) return staged();
      cb(err, d);
    });
  };

  // Square 640px JPEG for a profile photo. cb(err, blob)
  media.square = function (blob, cb) {
    var url = URL.createObjectURL(blob), img = new Image();
    img.onload = function () {
      var s = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas');
      c.width = c.height = 640;
      c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 640, 640);
      img.src = '';
      URL.revokeObjectURL(url);
      c.toBlob(function (out) { c.width = c.height = 0; cb(out ? null : { message: 'this photo could not be prepared' }, out); }, 'image/jpeg', 0.85);
    };
    img.onerror = function () { URL.revokeObjectURL(url); cb({ message: 'Not an image this phone can read' }); };
    img.src = url;
  };

  // ---------------------------------------------------------------- voice recorder
  // MediaRecorder writes Ogg/Opus on Gecko, which WhatsApp plays as a voice
  // message. The chat draws the red bar; this only records.
  // rec = media.recorder(tick(seconds)); rec.start(cb(err)); rec.pause();
  // rec.resume(); rec.finish(cb(blob or null)); rec.cancel()
  media.recorder = function (tick) {
    var md = navigator.mediaDevices, stream = null, rec = null, chunks = [], timer = null;
    var elapsed = 0, since = 0, done = null, dead = false;
    function gum(c, ok, bad) {
      if (md && md.getUserMedia) md.getUserMedia(c).then(ok, bad);
      else if (navigator.mozGetUserMedia) navigator.mozGetUserMedia(c, ok, bad);
      else bad({ message: 'Recording is not available' });
    }
    function seconds() { return elapsed + (since ? (Date.now() - since) / 1000 : 0); }
    function release() {
      clearInterval(timer);
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null;
    }
    var r = {
      seconds: seconds,
      paused: function () { return !since; },
      start: function (cb) {
        if (typeof MediaRecorder === 'undefined') return cb({ message: 'Recording is not available' });
        gum({ audio: true }, function (s) {
          if (dead) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
          stream = s;
          try { rec = new MediaRecorder(s); } catch (e) { release(); return cb(e); }
          rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
          rec.onstop = function () {
            release();
            var blob = chunks.length && seconds() > 0.8 ? new Blob(chunks, { type: 'audio/ogg; codecs=opus' }) : null;
            chunks = [];
            if (done) done(blob);
          };
          rec.start();
          since = Date.now();
          timer = setInterval(function () {
            tick(seconds());
            if (seconds() >= 300) r.finish(r.onLimit || function () {});
          }, 500);
          cb(null);
        }, function (e) { cb({ message: /NotAllowed|Security|Permission/.test(e && e.name) ? 'allow the microphone in Settings' : e && !e.name && e.message || 'the microphone is not available' }); });
      },
      pause: function () {
        if (!rec || !since) return;
        try { rec.pause(); } catch (e) { return; }
        elapsed = seconds(); since = 0;
      },
      resume: function () {
        if (!rec || since) return;
        try { rec.resume(); } catch (e) { return; }
        since = Date.now();
      },
      finish: function (cb) {
        elapsed = seconds(); since = 0;
        done = cb;
        if (rec && rec.state !== 'inactive') rec.stop(); else { release(); cb(null); }
      },
      cancel: function () {
        dead = true;
        done = null;
        if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) { /* ignore */ } }
        release();
      }
    };
    return r;
  };

  // ---------------------------------------------------------------- auto-load
  // Small photos in view are fetched one at a time when the setting is on.
  var autoQ = [], autoBusy = false;
  media.autoLoad = function (m, done) {
    if (!Z.settings.autoPhotos || !media.isPhoto(m) || have[media.keyOf(m)]) return;
    if ((m.media.size_bytes || 0) > 1048576 || m._autoAsked) return;
    m._autoAsked = true;
    autoQ.push([m, done]);
    if (autoQ.length > 12) autoQ.shift();
    autoPump();
  };
  function autoPump() {
    if (autoBusy || !autoQ.length || !net.ready) return;
    autoBusy = true;
    var job = autoQ.pop();
    media.ensure(job[0], function (err) {
      autoBusy = false;
      if (!err) job[1]();
      autoPump();
    });
  }
})();
