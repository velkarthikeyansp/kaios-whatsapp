/*
 * Wabi for KaiOS: the PDF viewer.
 *
 * One page at a time, made for a 240 pixel wide screen: white margins are cut
 * off, the page fits the width, and "Read as text" flows a page's words over
 * the screen. PDF.js (lib/, 1.10.100: the last that runs on Gecko 48) loads
 * when the first PDF opens; closing the viewer stops its worker.
 *
 * Memory: one canvas is kept, of at most MAX_PX pixels (4 bytes each).
 */
(function () {
  'use strict';

  var ui = Z.ui;
  var pdf = Z.pdf = {};
  var ZOOM = [1, 1.5, 2.2, 3.2], MAX_PX = 2.4e6, TRIM_MAX = 1.6, TEXT = [1.4, 1.7, 2, 2.4];

  pdf.is = function (mime, name) { return /^application\/(x-)?pdf/.test(mime || '') || /\.pdf$/i.test(name || ''); };

  // The phone's accelerated canvas silently drops what is drawn after some 1000
  // calls, so half of a page of text was missing. willReadFrequently asks for a
  // software canvas, which draws all of it, and faster. This also covers the
  // canvases PDF.js makes for itself.
  function plainCanvas() {
    var get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, opts) {
      return kind === '2d' && !opts ? get.call(this, kind, { willReadFrequently: true }) : get.apply(this, arguments);
    };
  }

  function engine(cb) {
    if (window.PDFJS && PDFJS.getDocument) return cb();
    var s = document.createElement('script');
    s.src = 'lib/pdf.min.js';
    s.onload = function () {
      plainCanvas();
      PDFJS.workerSrc = 'lib/pdf.worker.min.js';
      PDFJS.isEvalSupported = false;     // files come from other people: never build code from them
      PDFJS.verbosity = 0;
      cb();
    };
    s.onerror = function () { document.head.removeChild(s); cb({ message: 'the PDF reader did not load' }); };
    document.head.appendChild(s);
  }

  // Scans are far larger than the screen, and drawing one small in a single step
  // skips most of its pixels. Halve it until it is near its final size.
  function smooth(x) {
    var draw = x.drawImage;
    x.drawImage = function (im, sx, sy, sw, sh, dx, dy, dw, dh) {
      var m = x.mozCurrentTransform, steps = [], w, h, c;
      if (arguments.length !== 9 || im.tagName !== 'IMG' || !m) return draw.apply(x, arguments);
      var tw = Math.sqrt(m[0] * m[0] + m[1] * m[1]) * Math.abs(dw), th = Math.sqrt(m[2] * m[2] + m[3] * m[3]) * Math.abs(dh);
      while (sw > tw * 2 && sh > th * 2) {
        c = document.createElement('canvas');
        w = c.width = Math.ceil(sw / 2);
        h = c.height = Math.ceil(sh / 2);
        c.getContext('2d').drawImage(im, sx, sy, sw, sh, 0, 0, w, h);
        im = c; sx = sy = 0; sw = w; sh = h;
        steps.push(c);
      }
      draw.call(x, im, sx, sy, sw, sh, dx, dy, dw, dh);
      steps.forEach(function (s) { s.width = s.height = 0; });
    };
    return x;
  }

  // ---------------------------------------------------------------- places
  // The page each file was left at: 'size:name' -> page, the newest 40.
  function place(key, page) {
    var all = Z.load('pdf', []), i;
    for (i = 0; i < all.length; i++) if (all[i][0] === key) { if (!page) return all[i][1]; all.splice(i, 1); break; }
    if (!page) return 1;
    all.push([key, page]);
    Z.save('pdf', all.slice(-40));
  }

  // ---------------------------------------------------------------- view
  function PdfView(blob, name) {
    this.blob = blob;
    this.name = name;
    this.title = name;
    this.header = 'none';
    this.black = true;
    this.key_ = blob.size + ':' + name;
    this.page = place(this.key_);
    this.look = Z.load('pdfLook', { z: 0, night: false, trim: true, text: 1 });
    this.rot = 0;
    this.bounds = {};        // page:rotation -> what is not white, [x, y, w, h] as shares of the page
    this.turn = 0;           // counts drawings; an older one that ends late is dropped
  }

  pdf.open = function (blob, name) { ui.push(new PdfView(blob, name)); };

  PdfView.prototype.mount = function (root) {
    var self = this;
    root.classList.add('pdf');
    this.box = Z.el('div', 'pdf-box');
    this.tag = Z.el('div', 'pdf-tag hidden');
    this.note = Z.el('div', 'pdf-note', 'Opening…');
    root.appendChild(this.box);
    root.appendChild(this.tag);
    root.appendChild(this.note);
    engine(function (err) {
      if (!self.box) return;
      if (err) return self.fail(err);
      var r = new FileReader();
      r.onload = function () { if (self.box) self.load(new Uint8Array(r.result)); };
      r.onerror = function () { self.fail({ message: 'the file could not be read' }); };
      r.readAsArrayBuffer(self.blob);
    });
  };

  PdfView.prototype.load = function (data) {
    var self = this, tries = [];
    this.task = PDFJS.getDocument({ data: data });
    // Asked again until it fits or is cancelled. Capitals are slow to type on
    // this keypad, so a password is also tried in capitals and in small letters.
    this.task.onPassword = function (use, why) {
      if (!self.box) return;
      if (tries.length) return use(tries.shift());
      self.say('');
      ui.prompt(why === 2 ? 'Wrong password, try again' : 'This PDF needs a password', {
        placeholder: 'Password', ok: 'Open', max: 127, note: Z.clip(self.name, 34),
        cancel: function () { if (ui.top() === self) ui.pop(); }
      }, function (v) {
        self.say('Opening…');
        tries = [v.toUpperCase(), v.toLowerCase()].filter(function (t, i, all) { return t !== v && all.indexOf(t) === i; });
        use(v);
      });
    };
    this.task.promise.then(function (doc) {
      if (!self.box) return;
      self.doc = doc;
      self.page = Math.min(self.page, doc.numPages);
      ui.refresh();
      self.show();
    }, function (e) { self.fail(e); });
  };

  PdfView.prototype.fail = function (e) {
    if (!this.box) return;
    Z.log('!!', 'pdf: ' + (e && (e.name + ' ' + e.message)));
    this.say(e && /InvalidPDF|MissingPDF/.test(e.name) ? 'This PDF is damaged or not a PDF.' : 'This PDF could not be shown.');
  };

  PdfView.prototype.say = function (text) {
    this.note.textContent = text;
    this.note.classList.toggle('hidden', !text);
  };

  PdfView.prototype.flash = function () {
    var tag = this.tag;
    tag.textContent = this.page + ' / ' + this.doc.numPages;
    tag.classList.remove('hidden');
    clearTimeout(this.tagTimer);
    this.tagTimer = setTimeout(function () { tag.classList.add('hidden'); }, 1800);
  };

  // ---------------------------------------------------------------- drawing
  // Show the page. at: 'top' (default), 'end', or 'keep' (after a zoom).
  PdfView.prototype.show = function (at) {
    var self = this, turn = ++this.turn, n = this.page;
    if (this.drawing) { try { this.drawing.cancel(); } catch (e) { /* finished */ } this.drawing = null; }
    this.flash();
    place(this.key_, n);
    clearTimeout(this.slow);
    this.slow = setTimeout(function () { if (turn === self.turn && self.box) self.say('Page ' + n + '…'); }, 500);
    function bad(e) {
      if (turn !== self.turn || !self.box || e && e.name === 'RenderingCancelledException') return;
      clearTimeout(self.slow);
      self.fail(e);
    }
    this.doc.getPage(n).then(function (page) {
      if (turn !== self.turn || !self.box) return;
      if (self.last && self.last !== page) self.last.cleanup();
      self.last = page;
      if (self.reading) return self.words(page, turn, at).then(null, bad);
      var key = n + ':' + self.rot, known = self.bounds[key];
      if (!self.look.trim) return self.draw(page, turn, [0, 0, 1, 1], at).then(null, bad);
      if (known) return self.draw(page, turn, known, at).then(null, bad);
      // First the whole page, which also shows where its margins are.
      self.draw(page, turn, [0, 0, 1, 1], at, 1).then(function (c) {
        if (!c) return;
        var b = self.bounds[key] = margins(c);
        if (b[2] < 0.97 || self.look.z) return self.draw(page, turn, b, at);
      }).then(null, bad);
    }, bad);
  };

  // Draw part b of a page to fit the width, times the zoom. Resolves with the
  // canvas now on the screen, or nothing when something newer took over.
  PdfView.prototype.draw = function (page, turn, b, at, zoom) {
    var self = this, box = this.box, w = box.clientWidth || 240, z = zoom || ZOOM[this.look.z];
    var rot = (page.rotate + this.rot) % 360, one = page.getViewport(1, rot);
    var scale = w * z / (one.width * b[2]), cw = w * z, ch = one.height * b[3] * scale;
    var less = Math.min(1, Math.sqrt(MAX_PX / (cw * ch)));     // a very long page: fewer pixels, stretched
    var c = document.createElement('canvas'), vp = page.getViewport(scale * less, rot);
    c.width = Math.max(1, Math.round(cw * less));
    c.height = Math.max(1, Math.round(ch * less));
    c.style.width = Math.round(cw) + 'px';
    c.style.height = Math.round(ch) + 'px';
    var job = this.drawing = page.render({
      canvasContext: smooth(c.getContext('2d')), viewport: vp,
      transform: [1, 0, 0, 1, -b[0] * vp.width, -b[1] * vp.height]
    });
    return job.promise.then(function () {
      if (turn !== self.turn || !self.box) { c.width = c.height = 0; return null; }
      clearTimeout(self.slow);
      self.drawing = null;
      self.say('');
      var old = self.canvas, x = 0.5, y = 0;
      if (old && at === 'keep') {
        // At the left edge or the top, stay there: that is where lines start.
        x = box.scrollLeft < 3 ? 0 : (box.scrollLeft + box.clientWidth / 2) / box.scrollWidth;
        y = box.scrollTop < 3 ? 0 : (box.scrollTop + box.clientHeight / 2) / box.scrollHeight;
      }
      box.innerHTML = '';
      box.className = 'pdf-box' + (self.look.night ? ' night' : '');
      box.appendChild(c);
      if (old) old.width = old.height = 0;      // frees its pixels now
      self.canvas = c;
      if (at === 'keep') {
        box.scrollLeft = x * box.scrollWidth - box.clientWidth / 2;
        box.scrollTop = y * box.scrollHeight - box.clientHeight / 2;
      } else {
        box.scrollLeft = 0;
        box.scrollTop = at === 'end' ? box.scrollHeight : 0;
      }
      return c;
    });
  };

  // The part of a drawn page that is not white, with a little air around it.
  function margins(c) {
    var w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data;
    var x0 = w, x1 = -1, y0 = h, y1 = -1, x, y, i = 0;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++, i += 4) {
        if (d[i] < 238 || d[i + 1] < 238 || d[i + 2] < 238) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          y1 = y;
        }
      }
    }
    if (x1 < 0) return [0, 0, 1, 1];
    x0 = Math.max(0, x0 - 4); x1 = Math.min(w, x1 + 5);
    y0 = Math.max(0, y0 - 4); y1 = Math.min(h, y1 + 5);
    // A few words on an empty page must not become huge.
    var min = w / TRIM_MAX;
    if (x1 - x0 < min) {
      x0 = Math.max(0, Math.min(x0 - (min - (x1 - x0)) / 2, w - min));
      x1 = x0 + min;
    }
    return [x0 / w, y0 / h, (x1 - x0) / w, (y1 - y0) / h];
  }

  // ---------------------------------------------------------------- reading as text
  // Lines from the words' places; a gap, or a line that stops early, ends a paragraph.
  function paragraphs(items) {
    var lines = [], cur = null, wide = 0, out = [], text = '';
    items.forEach(function (it) {
      var t = it.transform, h = Math.abs(t[3]) || Math.abs(t[1]) || it.height || 10, x = t[4], y = t[5];
      if (!it.str) return;
      if (cur && Math.abs(cur.y - y) < h * 0.5) {
        if (x - cur.end > h * 0.2 && !/\s$/.test(cur.s) && !/^\s/.test(it.str)) cur.s += ' ';
        cur.s += it.str;
        cur.end = x + it.width;
      } else lines.push(cur = { s: it.str, y: y, x: x, h: h, end: x + it.width });
    });
    lines = lines.filter(function (l) { return l.s.trim(); });
    lines.forEach(function (l) { wide = Math.max(wide, l.end); });
    lines.forEach(function (l, i) {
      var n = lines[i + 1], s = l.s.trim();
      text += s;
      if (!n || l.y - n.y > l.h * 1.9 || n.y > l.y + l.h || l.end < wide * 0.75 || Math.abs(n.h - l.h) > l.h * 0.25) { out.push(text); text = ''; }
      else if (/[a-z]-$/.test(text) && /^[a-z]/.test(n.s.trim())) text = text.slice(0, -1);
      else text += ' ';
    });
    return out;
  }

  PdfView.prototype.words = function (page, turn, at) {
    var self = this;
    return page.getTextContent().then(function (tc) {
      if (turn !== self.turn || !self.box) return;
      clearTimeout(self.slow);
      self.say('');
      var box = self.box, ps = paragraphs(tc.items);
      if (self.canvas) { self.canvas.width = self.canvas.height = 0; self.canvas = null; }
      box.innerHTML = '';
      box.className = 'pdf-box words' + (self.look.night ? ' night' : '');
      box.style.fontSize = TEXT[self.look.text] + 'rem';
      if (!ps.length) ps = ['No text on this page. It may be a scan or a picture: use Options, Show pages.'];
      ps.forEach(function (p) { box.appendChild(Z.el('p', '', p)); });
      box.scrollLeft = 0;
      box.scrollTop = at === 'end' ? box.scrollHeight : 0;
    });
  };

  // ---------------------------------------------------------------- keys
  PdfView.prototype.go = function (n, at) {
    if (n < 1 || n > this.doc.numPages) { this.flash(); return; }
    this.page = n;
    this.show(at);
  };

  PdfView.prototype.setLook = function (k, v, at) {
    this.look[k] = v;
    Z.save('pdfLook', this.look);
    this.show(at || 'keep');
  };

  PdfView.prototype.zoom = function (d) {
    var list = this.reading ? TEXT : ZOOM, k = this.reading ? 'text' : 'z', to = this.look[k] + (d || 1);
    if (!d) to %= list.length;           // the centre key goes round
    if (to >= 0 && to < list.length) this.setLook(k, to);
  };

  PdfView.prototype.sk = function () {
    if (!this.doc) return ['Close', '', ''];
    return ['Page', this.reading ? 'Size' : this.look.z < ZOOM.length - 1 ? 'Zoom' : 'Fit', 'Options'];
  };

  PdfView.prototype.menu = function () {
    var self = this, look = this.look, blob = this.blob, name = this.name;
    ui.menu('Page ' + this.page + ' of ' + this.doc.numPages, [
      { label: this.reading ? 'Show pages' : 'Read as text', run: function () { self.reading = !self.reading; self.box.style.fontSize = ''; self.show(); ui.refresh(); } },
      { label: look.night ? 'Day colours' : 'Night colours', run: function () { self.setLook('night', !look.night); } },
      this.reading ? null : { label: 'Rotate', run: function () { self.rot = (self.rot + 90) % 360; self.show(); } },
      this.reading ? null : { label: look.trim ? 'Show margins' : 'Cut margins', run: function () { self.setLook('trim', !look.trim, 'top'); } },
      { label: 'Save to phone', run: function () { Z.media.save(blob, name); } }
    ]);
  };

  PdfView.prototype.key = function (k) {
    var self = this, box = this.box, step = Math.round(box.clientHeight * 0.45);
    if (!this.doc) { if (k === 'SoftLeft') { ui.pop(); return true; } return false; }
    switch (k) {
      case 'ArrowDown':
        if (box.scrollTop + box.clientHeight < box.scrollHeight - 2) box.scrollTop += step;
        else this.go(this.page + 1);
        return true;
      case 'ArrowUp':
        if (box.scrollTop > 2) box.scrollTop -= step;
        else if (this.page > 1) this.go(this.page - 1, 'end');
        return true;
      case 'ArrowLeft': case 'ArrowRight':
        var d = k === 'ArrowLeft' ? -1 : 1;
        if (box.scrollWidth > box.clientWidth + 2) box.scrollLeft += d * Math.round(box.clientWidth * 0.6);
        else this.go(this.page + d);
        return true;
      case 'Enter': case '5': this.zoom(); return true;
      case '1': this.zoom(-1); return true;
      case '3': this.zoom(1); return true;
      case '*': this.go(this.page - 1); return true;
      case '#': this.go(this.page + 1); return true;
      case 'SoftLeft':
        ui.prompt('Go to page (1-' + this.doc.numPages + ')', { type: 'tel', ok: 'Go' }, function (v) {
          var n = parseInt(v, 10);
          if (n >= 1 && n <= self.doc.numPages) self.go(n); else ui.toast('No such page');
        });
        return true;
      case 'SoftRight': this.menu(); return true;
    }
    return false;
  };

  PdfView.prototype.destroy = function () {
    this.turn++;
    clearTimeout(this.slow);
    clearTimeout(this.tagTimer);
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    if (this.task) { try { this.task.destroy(); } catch (e) { /* still opening */ } }
    this.box = this.canvas = this.doc = this.task = this.last = this.blob = null;
  };
})();
