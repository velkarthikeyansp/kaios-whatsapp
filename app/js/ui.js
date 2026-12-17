/*
 * OxideZap for KaiOS: screen stack, soft keys, and the shared widgets
 * (list, menu, prompt, confirm, text page, multi-picker, toast).
 *
 * A view is an object with:
 *   mount(root)          build its DOM into root (called once)
 *   key(k, e) -> bool    handle a normalised key; true if handled
 *   sk() -> [l, c, r]    soft-key labels
 *   title / sub          header text (strings or functions)
 *   resume()             optional, when it becomes the top view again
 *   destroy()            optional, when it is popped
 *   modal                true for overlays (menu, prompt, confirm)
 *   header               'full' (default: title, status, avatar), 'plain' or 'none'
 *   avatar               jid for the header photo (string or function)
 *   black                true: black soft-key bar (viewer, players)
 * Soft-key labels may be icons: 'ic:add', 'ic:more', 'ic:down', 'ic:play', 'ic:pause'.
 * Keys: ArrowUp/Down/Left/Right, Enter, SoftLeft, SoftRight, Back, 0-9, *, #.
 */
(function () {
  'use strict';

  var ui = Z.ui = {};
  var stack = [];
  var $ = function (id) { return document.getElementById(id); };
  var MAX_ROWS = 40;   // rendered rows per list: the main memory guard

  // ---------------------------------------------------------------- stack
  ui.top = function () { return stack[stack.length - 1] || null; };
  ui.depth = function () { return stack.length; };

  ui.push = function (view) {
    var prev = ui.top();
    var root = Z.el('div', view.modal ? 'modal' : 'view');
    view.root = root;
    if (view.modal) {
      $('overlay').appendChild(root);
      $('overlay').classList.remove('hidden');
    } else {
      if (prev && prev.root && !prev.modal) prev.root.classList.add('hidden');
      $('main').appendChild(root);
    }
    stack.push(view);
    view.mount(root);
    ui.refresh();
  };

  ui.pop = function () {
    var view = stack.pop();
    if (!view) return;
    if (view.destroy) view.destroy();
    if (view.root && view.root.parentNode) view.root.parentNode.removeChild(view.root);
    if (!$('overlay').firstChild) $('overlay').classList.add('hidden');
    var top = ui.top();
    if (top) {
      if (top.root) top.root.classList.remove('hidden');
      if (top.resume) top.resume();
    }
    ui.refresh();
  };

  // Pop everything above `view` (or down to the root when view is null).
  ui.popTo = function (view) {
    while (stack.length > 1 && ui.top() !== view) ui.pop();
  };

  ui.replace = function (view) { ui.pop(); ui.push(view); };

  function val(v, self) { return typeof v === 'function' ? v.call(self) : (v || ''); }

  function skLabel(el, label) {
    label = label || '';
    if (el.dataset.label === label) return;
    el.dataset.label = label;
    el.innerHTML = '';
    if (label.indexOf('ic:') === 0) el.appendChild(Z.el('i', 'ic ic-' + label.slice(3)));
    else el.textContent = label;
  }

  var hdrAvJid = '';

  // Repaint the header and soft keys from the top view.
  ui.refresh = function () {
    var top = ui.top();
    if (!top) return;
    var base = top;
    for (var i = stack.length - 1; i >= 0; i--) {
      if (!stack[i].modal) { base = stack[i]; break; }
    }
    // A view with a status line gets the tall header (photo, name, status).
    var mode = base.header || (base.sub ? 'full' : 'plain');
    var hdr = $('hdr');
    hdr.className = mode === 'full' ? '' : mode;
    var title = val(base.title, base), titleEl = $('hdr-title');
    if (titleEl.textContent !== title) {
      titleEl.textContent = title;
      hdrMarquee(mode === 'none' ? null : titleEl);
    }
    $('hdr-sub').textContent = mode === 'full' ? val(base.sub, base) : '';
    var jid = mode === 'full' ? val(base.avatar, base) : '';
    if (jid !== hdrAvJid) {
      hdrAvJid = jid;
      var box = $('hdr-av');
      box.innerHTML = '';
      box.classList.toggle('hidden', !jid);
      if (jid) {
        var a = Z.avatar.el(jid, title);
        box.appendChild(a);
        Z.avatar.fill(a);
      }
    }
    var link = ui.linkText;
    if (base.hideBanner && base.hideBanner.test(link)) link = '';
    $('warn').textContent = link || '';
    $('warn').classList.toggle('hidden', !link || base.black);
    var sk = top.sk ? top.sk() : ['', '', ''];
    $('sk').className = top.black || base.black ? 'black' : '';
    skLabel($('sk-l'), sk[0]);
    skLabel($('sk-c'), sk[1]);
    skLabel($('sk-r'), sk[2]);
  };

  ui.linkText = '';

  // ---------------------------------------------------------------- keys
  ui.keyOf = function (e) {
    var k = e.key;
    if (k === 'F1') return 'SoftLeft';          // desktop stand-ins
    if (k === 'F2') return 'SoftRight';
    if (k === 'Escape') return 'Back';
    if (k === 'Backspace') {
      var t = e.target;
      var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
      if (typing && t.value) return null;     // let the field delete
      return 'Back';
    }
    if (k === 'MicrophoneToggle' || k === 'Call') return k;
    return k;
  };

  ui.onKey = function (e) {
    var k = ui.keyOf(e);
    if (!k) return;
    var top = ui.top();
    var handled = top && top.key ? top.key(k, e) : false;
    if (!handled && k === 'Back' && stack.length > 1) {
      ui.pop();
      handled = true;
    }
    if (handled) e.preventDefault();
    // Unhandled Back on the root view: let KaiOS close the app.
  };

  // ---------------------------------------------------------------- toast
  var toastTimer = null;
  ui.toast = function (text, ms) {
    var t = $('toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, ms || 2500);
  };

  // Plain wording for an error. Coded errors come from the daemon or the link
  // to it and are technical; errors without a code are the app's own wording.
  var WORDING = {
    offline: 'not connected, try again in a moment',
    network: 'not connected, try again in a moment',
    not_connected: 'WhatsApp is not connected right now',
    timeout: 'no answer, try again',
    too_busy: 'the phone is busy, try again in a moment',
    not_found: 'not found',
    permission_denied: 'you are not allowed to do this',
    unsupported: 'not supported here',
    invalid_argument: 'that was not accepted, check what you entered'
  };
  ui.friendly = function (err) {
    if (!err) return 'something went wrong';
    if (err.code === 'too_big' || (!err.code && err.message)) return err.message;
    return WORDING[err.code] || 'something went wrong, try again';
  };

  // Standard error reporting for a request callback. The detail goes to the
  // log (Settings, Protocol log).
  ui.fail = function (what, err) {
    Z.log('!!', what + ': ' + (err && ((err.code || '') + ' ' + (err.message || ''))));
    ui.toast(what + ': ' + ui.friendly(err), 3500);
  };

  // Wrap a request: toast on error, cb(data) on success.
  ui.req = function (action, params, what, cb, timeout) {
    Z.net.request(action, params, function (err, data, type) {
      if (err) return ui.fail(what, err);
      if (cb) cb(data, type);
    }, timeout);
  };

  // ---------------------------------------------------------------- scrolling
  function ensureVisible(box, item) {
    if (!item) return;
    var top = item.offsetTop, bottom = top + item.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }
  ui.ensureVisible = ensureVisible;

  // ---------------------------------------------------------------- marquee
  // Scroll a name that does not fit to its end and back, twice, then rest (a
  // timer that never stops would keep the CPU awake). Returns run(el): each
  // call stops the previous element; null just stops.
  function marquee() {
    var timer = null, cur = null;
    function stop() {
      clearTimeout(timer);
      if (cur) { cur.scrollLeft = 0; cur.classList.remove('mq'); }
      cur = null;
    }
    return function (el) {
      stop();
      if (!el) return;
      cur = el;
      var pos = 0, dir = 1, trips = 0;
      function step() {
        if (!document.body.contains(el) || document.hidden) return stop();
        var over = el.scrollWidth - el.clientWidth;
        if (over <= 2) return stop();
        el.classList.add('mq');
        pos += dir * 2;
        var end = pos >= over || pos <= 0;
        if (end) {
          pos = dir > 0 ? over : 0;
          if (dir < 0 && ++trips >= 2) return stop();
          dir = -dir;
        }
        el.scrollLeft = pos;
        timer = setTimeout(step, end ? 1000 : 60);
      }
      timer = setTimeout(step, 1000);
    };
  }
  var hdrMarquee = marquee(), rowMarquee = marquee();

  // ---------------------------------------------------------------- list
  /*
   * opts:
   *   title, sub         header (strings or functions)
   *   items              array, or
   *   fetch(query, cb)   cb(err, items, hasMore); query is '' without a filter
   *   more(cb)           load the next page: cb(err, items, hasMore)
   *   row(item, i)       -> {t, s, b (badge), r (right text), c (class),
   *                         icons (Z.icon names before r), check (true/false: a checkbox),
   *                         sw (true/false: a switch),
   *                         pin (a pin where the badge goes, when there is none)}
   *   select(item, i)    Enter
   *   left/right         {label, run(item, i)} soft keys
   *   center             Enter label (default 'Select')
   *   filter             true: show a search box (local filter, or fetch(query))
   *   key(k, item, i)    extra keys -> true if handled
   *   empty              text when empty
   *   modal              overlay panel (menus)
   */
  function List(opts) {
    this.o = opts;
    this.modal = !!opts.modal;
    this.title = opts.title;
    this.sub = opts.sub;
    this.header = opts.header;
    this.avatar = opts.avatar;
    this.all = opts.items || [];
    this.items = this.all;
    this.sel = 0;
    this.start = 0;
    this.hasMore = false;
    this.loading = false;
    this.query = '';
  }
  ui.List = List;

  List.prototype.mount = function (root) {
    var self = this;
    root.classList.add('list-view');
    if (this.o.modal && this.o.title) root.appendChild(Z.el('div', 'modal-title', val(this.o.title, this)));
    if (this.o.tabs) {
      this.tabBar = Z.el('div', 'tabs');
      root.appendChild(this.tabBar);
      this.drawTabs();
    }
    this.ul = Z.el('ul', 'list');
    if (this.o.filter) {
      // The first stop of the list: Up from the first row selects it (sel -1),
      // and it scrolls away with the rows. It keeps the keyboard focus
      // throughout, so typing on any row starts a search.
      var wrap = this.wrap = Z.el('li', 'search');
      this.input = Z.el('input', 'filter');
      this.input.type = 'text';
      this.input.placeholder = 'Search';
      this.input.addEventListener('input', function () { self.onQuery(); });
      wrap.appendChild(this.input);
      this.ul.appendChild(wrap);
    }
    this.emptyEl = Z.el('p', 'hint hidden', '');
    root.appendChild(this.ul);
    root.appendChild(this.emptyEl);
    this.render();
    if (this.o.fetch) this.reload(true);
    this.focus();
  };

  List.prototype.focus = function () {
    if (this.input) this.input.focus();
  };

  // Tabs: o.tabs = {names: [...], index, change(i)}; Left/Right switch.
  List.prototype.drawTabs = function () {
    var t = this.o.tabs, bar = this.tabBar;
    bar.innerHTML = '';
    t.names.forEach(function (n, i) { bar.appendChild(Z.el('span', 'tab' + (i === t.index ? ' on' : ''), n)); });
  };

  List.prototype.switchTab = function (d) {
    var t = this.o.tabs, n = t.names.length;
    t.index = (t.index + d + n) % n;
    this.drawTabs();
    this.sel = 0;
    t.change.call(this, t.index);
  };

  List.prototype.resume = function () { this.focus(); if (this.o.resume) this.o.resume.call(this); };

  List.prototype.reload = function (keepSel) {
    var self = this;
    if (!this.o.fetch) { this.setItems(this.o.items || this.all, keepSel); return; }
    this.loading = true;
    if (!this.items.length) {
      this.emptyEl.textContent = 'Loading…';
      this.emptyEl.classList.remove('hidden');
    }
    var q = this.query;
    // Only the newest load may fill the list: switching tabs or typing
    // starts a new one while a slow one (Archived reads every page) runs.
    var gen = this.gen = (this.gen || 0) + 1;
    this.loadingMore = false;
    this.o.fetch.call(this, q, function (err, items, more) {
      if (gen !== self.gen || q !== self.query) return;
      self.loading = false;
      if (err) {
        var why = ui.friendly(err);
        self.emptyEl.textContent = why.charAt(0).toUpperCase() + why.slice(1);
        self.emptyEl.classList.remove('hidden');
        return;
      }
      self.hasMore = !!more;
      self.all = items || [];
      self.setItems(self.all, keepSel);
    });
  };

  List.prototype.setItems = function (items, keepSel) {
    var id = keepSel && this.o.idOf && this.items[this.sel] ? this.o.idOf(this.items[this.sel]) : null;
    this.all = items;
    this.items = this.localFilter(items);
    if (id != null) {
      for (var i = 0; i < this.items.length; i++) if (this.o.idOf(this.items[i]) === id) { this.sel = i; break; }
    }
    if (!keepSel && !id) this.sel = 0;
    if (this.sel >= this.items.length) this.sel = Math.max(0, this.items.length - 1);
    this.render();
  };

  List.prototype.localFilter = function (items) {
    if (this.o.view) items = this.o.view.call(this, items);
    if (!this.o.filter || this.o.fetch || !this.query) return items;
    var q = this.query.toLowerCase(), self = this;
    return items.filter(function (it, i) {
      var r = self.o.row.call(self, it, i);
      return (r.t + ' ' + (r.s || '')).toLowerCase().indexOf(q) >= 0;
    });
  };

  List.prototype.onQuery = function () {
    var self = this;
    this.query = this.input.value.trim();
    this.sel = -1;
    if (!this.o.fetch) { this.items = this.localFilter(this.all); this.render(); return; }
    this.highlight();
    ui.refresh();
    clearTimeout(this.qTimer);
    this.qTimer = setTimeout(function () { self.reload(true); }, 450);
  };

  List.prototype.render = function () {
    var ul = this.ul, n = this.items.length;
    if (!this.loading) this.emptyEl.textContent = this.query ? 'No matches.' : val(this.o.empty, this) || 'Nothing here.';
    this.emptyEl.classList.toggle('hidden', n > 0);
    ul.classList.toggle('bare', !n);
    // Render a window of MAX_ROWS around the selection.
    var start = Math.max(0, Math.min(this.sel - (MAX_ROWS >> 1), n - MAX_ROWS));
    this.start = start;
    while (ul.lastChild && ul.lastChild !== this.wrap) ul.removeChild(ul.lastChild);
    if (start > 0) ul.appendChild(Z.el('li', 'more', '↑ ' + start + ' more'));
    var end = Math.min(n, start + MAX_ROWS);
    for (var i = start; i < end; i++) ul.appendChild(this.rowEl(this.items[i], i));
    if (end < n) ul.appendChild(Z.el('li', 'more', '↓ ' + (n - end) + ' more'));
    else if (this.hasMore) ul.appendChild(Z.el('li', 'more', this.loadingMore ? 'Loading…' : '↓ more'));
    this.highlight();
    if (this.o.rendered) this.o.rendered.call(this);
    ui.refresh();
  };

  // Row: [avatar] name ........ time
  //               preview ..... badge
  List.prototype.rowEl = function (item, i) {
    var r = this.o.row.call(this, item, i);
    var li = Z.el('li', 'row' + (r.c ? ' ' + r.c : '') + (r.av ? ' has-av' : '') + (r.chev ? ' chev' : ''));
    li.dataset.i = i;
    if (r.av) li.appendChild(Z.avatar.el(r.av, r.t));
    if (r.check != null) li.appendChild(Z.el('span', 'mark many' + (r.check ? ' yes' : '')));
    var body = Z.el('div', 'body'), top = Z.el('div', 'top');
    top.appendChild(Z.el('span', 't', r.t));
    if (r.r || r.icons) {
      var right = Z.el('span', 'right');
      (r.icons || []).forEach(function (n) { right.appendChild(Z.icon(n)); });
      right.appendChild(document.createTextNode(r.r || ''));
      top.appendChild(right);
    }
    body.appendChild(top);
    if (r.s || r.b || r.pin) {
      var bottom = Z.el('div', 'bottom');
      bottom.appendChild(Z.el('span', 's', r.s || ''));
      if (r.pin && !r.b) { var pin = bottom.appendChild(Z.el('span', 'right')); pin.appendChild(Z.icon('pin')); }
      if (r.b) bottom.appendChild(Z.el('span', 'badge', r.b));
      body.appendChild(bottom);
    }
    li.appendChild(body);
    if (r.sw != null) li.appendChild(Z.el('span', 'switch' + (r.sw ? ' on' : '')));
    return li;
  };

  // Redraw one item in place (after an update).
  List.prototype.update = function (i) {
    var old = this.ul.querySelector('li[data-i="' + i + '"]');
    if (!old) return;
    var li = this.rowEl(this.items[i], i);
    if (i === this.sel) li.classList.add('sel');
    this.ul.replaceChild(li, old);
    if (i === this.sel) rowMarquee(li.querySelector('.t'));
  };

  List.prototype.highlight = function () {
    var cur = this.ul.querySelector('li.sel');
    if (cur) cur.classList.remove('sel');
    var li = this.ul.querySelector('li[data-i="' + this.sel + '"]');
    if (li) { li.classList.add('sel'); ensureVisible(this.ul, li); }
    if (this.wrap) {
      this.wrap.classList.toggle('focused', this.sel < 0);
      if (this.sel <= 0) this.ul.scrollTop = 0;
    }
    rowMarquee(li && li.querySelector('.t'));
    this.fillAvatars();
  };

  // Profile photos only for rows on (or next to) the screen.
  List.prototype.fillAvatars = function () {
    var self = this;
    clearTimeout(this.avTimer);
    this.avTimer = setTimeout(function () {
      if (!self.ul) return;
      var spans = self.ul.querySelectorAll('.av:not([data-done])');
      for (var k = 0; k < spans.length; k++) {
        var i = +spans[k].parentNode.dataset.i;
        if (i >= self.sel - 6 && i <= self.sel + 6) Z.avatar.fill(spans[k]);
      }
    }, 250);
  };

  List.prototype.move = function (d) {
    var n = this.items.length;
    if (!n) return;
    var next = this.sel + d;
    if (next >= n) {
      if (this.hasMore && this.o.more) return this.loadMore();
      next = this.modal || !this.o.noWrap ? 0 : n - 1;
    }
    if (next < 0) next = this.wrap ? -1 : this.hasMore ? 0 : n - 1;
    this.sel = next;
    if (this.sel < this.start || this.sel >= this.start + MAX_ROWS) this.render();
    else { this.highlight(); ui.refresh(); }
  };

  List.prototype.loadMore = function () {
    var self = this;
    if (this.loadingMore) return;
    this.loadingMore = true;
    this.render();
    var gen = this.gen;
    this.o.more.call(this, function (err, items, more) {
      if (gen !== self.gen) return;   // the list was reloaded meanwhile
      self.loadingMore = false;
      if (err) { ui.fail('Load more', err); self.render(); return; }
      self.hasMore = !!more;
      self.all = self.all.concat(items || []);
      self.items = self.localFilter(self.all);
      if (items && items.length) self.sel++;
      self.render();
    });
  };

  // Look a sender up; redraw once names arrive.
  List.prototype.name = function (jid) {
    var self = this;
    if (jid && !Z.names.has(jid)) {
      Z.names.lookup(jid, function () {
        clearTimeout(self.nameTimer);
        self.nameTimer = setTimeout(function () { if (self.ul) self.render(); }, 400);
      });
    }
    return Z.names.get(jid);
  };

  List.prototype.current = function () { return this.items[this.sel]; };

  List.prototype.sk = function () {
    var o = this.o, item = this.current();
    var l = o.left ? val(o.left.label, this) : '';
    var r = o.right ? val(o.right.label, this) : '';
    var c = item || o.centerAlways || (this.query && this.items.length) ? val(o.center || 'Select', this) : '';
    return [l, c, r];
  };

  List.prototype.key = function (k, e) {
    var o = this.o, item = this.current();
    if (o.key && o.key.call(this, k, item, this.sel, e)) return true;
    if (o.tabs && (k === 'ArrowLeft' || k === 'ArrowRight') && !(this.input && this.input.value)) {
      this.switchTab(k === 'ArrowLeft' ? -1 : 1);
      return true;
    }
    switch (k) {
      case 'ArrowDown': this.move(1); return true;
      case 'ArrowUp': this.move(-1); return true;
      case 'Enter':
        // In the search box: open the first result, or step into the list.
        if (this.sel < 0 && !this.query) { this.move(1); return true; }
        if (this.sel < 0) { this.sel = 0; this.highlight(); item = this.current(); }
        if (item && o.select) o.select.call(this, item, this.sel);
        return true;
      case 'SoftLeft':
        if (o.left) o.left.run.call(this, item, this.sel);
        return true;
      case 'Back':
        if (this.sel < 0 && this.items.length) { this.move(1); return true; }
        return false;
      case 'SoftRight':
        if (o.right) o.right.run.call(this, item, this.sel);
        return true;
    }
    return false;
  };

  // ---------------------------------------------------------------- menu
  // items: [{label, run, hint}] (falsy entries are skipped)
  // items: [{label, run, hint, sub}] (sub: opens another menu, drawn with >)
  ui.menu = function (title, items) {
    items = items.filter(Boolean);
    var m = new List({
      title: title, modal: true, items: items,
      row: function (it) { return { t: it.label, s: it.hint, chev: it.sub || /…$/.test(it.label) }; },
      select: function (it) { ui.pop(); it.run(); },
      left: { label: 'Cancel', run: function () { ui.pop(); } }
    });
    ui.push(m);
    return m;
  };

  // ---------------------------------------------------------------- prompt
  // opts: {value, type ('text'|'tel'|'number'), placeholder, ok, allowEmpty, max}
  ui.prompt = function (title, opts, cb) {
    opts = opts || {};
    var view = {
      modal: true,
      mount: function (root) {
        root.appendChild(Z.el('div', 'modal-title', title));
        if (opts.note) root.appendChild(Z.el('p', 'note', opts.note));
        var input = this.input = Z.el('input', 'prompt-input');
        input.type = opts.type || 'text';
        if (opts.max) input.maxLength = opts.max;
        input.placeholder = opts.placeholder || '';
        input.value = opts.value || '';
        root.appendChild(input);
        setTimeout(function () {
          input.focus();
          try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* tel */ }
        }, 0);
      },
      resume: function () { this.input.focus(); },
      sk: function () { return ['Cancel', '', opts.ok || 'OK']; },
      key: function (k) {
        if (k === 'SoftLeft' || k === 'Back') { ui.pop(); return true; }
        if (k === 'Enter' || k === 'SoftRight') {
          var v = this.input.value.trim();
          if (!v && !opts.allowEmpty) return true;
          ui.pop();
          cb(v);
          return true;
        }
        return false;
      }
    };
    ui.push(view);
  };

  // ---------------------------------------------------------------- confirm
  // Enter does nothing here (its label is blank), so a habitual OK cannot
  // delete anything: only the labelled right soft key confirms.
  ui.confirm = function (text, ok, cb) {
    ui.push({
      modal: true,
      mount: function (root) { root.appendChild(Z.el('p', 'confirm', text)); },
      sk: function () { return ['Cancel', '', ok || 'OK']; },
      key: function (k) {
        if (k === 'SoftLeft' || k === 'Back') { ui.pop(); return true; }
        if (k === 'SoftRight') { ui.pop(); cb(); }
        return true;
      }
    });
  };

  // ---------------------------------------------------------------- text page
  // lines: [[label, value], ...] or a string. actions: menu items for Options.
  ui.page = function (title, lines, actions) {
    var view = {
      title: title,
      sub: '',
      mount: function (root) {
        root.classList.add('page');
        this.box = root;
        this.fill(lines);
      },
      fill: function (ls) {
        var root = this.box;
        var old = root.querySelectorAll('img');
        for (var j = 0; j < old.length; j++) old[j].src = '';
        root.innerHTML = '';
        if (typeof ls === 'string') { root.appendChild(Z.el('pre', 'pre', ls)); return; }
        ls.forEach(function (l) {
          if (!l) return;
          if (typeof l === 'string') { root.appendChild(Z.el('h2', 'section', l)); return; }
          if (l.img) {
            var im = Z.el('img', 'big-av');
            im.onerror = function () { if (im.parentNode) im.parentNode.removeChild(im); };
            im.src = l.img;
            root.appendChild(im);
            return;
          }
          var d = Z.el('div', 'kv');
          d.appendChild(Z.el('div', 'k', l[0]));
          d.appendChild(Z.el('div', 'v', l[1] == null || l[1] === '' ? '—' : String(l[1])));
          root.appendChild(d);
        });
      },
      acts: function () { return (typeof actions === 'function' ? actions() : actions || []).filter(Boolean); },
      sk: function () { return ['', '', this.acts().length ? 'Options' : '']; },
      key: function (k) {
        if (k === 'ArrowDown') { this.box.scrollTop += 48; return true; }
        if (k === 'ArrowUp') { this.box.scrollTop -= 48; return true; }
        if (k === 'SoftRight') {
          var a = this.acts();
          if (a.length) ui.menu('Options', a);
          return true;
        }
        return false;
      }
    };
    ui.push(view);
    return view;
  };

  // ---------------------------------------------------------------- grid
  // A 3-column grid sheet (insert menu, emoji).
  // cells: [{label, color, icon (text) or svg (a Z.icon name)}]
  // opts: {emoji: true (number-key labels, pages), title}. cb(cell)
  ui.grid = function (title, cells, opts, cb) {
    opts = opts || {};
    var PER = opts.emoji ? 12 : 9, KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
    var view = {
      modal: true,
      sel: 0, page: 0,
      mount: function (root) {
        this.root = root;
        this.draw();
      },
      pages: function () { return Math.ceil(cells.length / PER); },
      draw: function () {
        var root = this.root, self = this;
        root.innerHTML = '';
        root.appendChild(Z.el('div', 'modal-title', title + (this.pages() > 1 ? '  ' + (this.page + 1) + '/' + this.pages() : '')));
        var g = Z.el('div', 'grid' + (opts.emoji ? ' emoji-grid' : ''));
        cells.slice(this.page * PER, this.page * PER + PER).forEach(function (c, i) {
          var cell = Z.el('div', 'cell' + (i === self.sel ? ' sel' : ''));
          var circle = Z.el('div', 'circle', c.icon);
          if (c.svg) circle.appendChild(Z.icon(c.svg));
          if (c.color) circle.style.background = c.color;
          cell.appendChild(circle);
          if (c.label && !opts.emoji) cell.appendChild(Z.el('div', 'label', c.label));
          if (opts.emoji) cell.appendChild(Z.el('span', 'num', KEYS[i]));
          g.appendChild(cell);
        });
        root.appendChild(g);
        ensureVisible(g, g.querySelector('.sel'));
        ui.refresh();
      },
      count: function () { return Math.min(PER, cells.length - this.page * PER); },
      cur: function () { return cells[this.page * PER + this.sel]; },
      sk: function () {
        var c = this.cur();
        return ['Cancel', opts.emoji ? 'Select' : (c ? c.label : ''), this.pages() > 1 ? 'Next' : ''];
      },
      choose: function (c) { if (!c) return; ui.pop(); cb(c); },
      key: function (k) {
        var n = this.count();
        switch (k) {
          case 'ArrowRight': this.sel = (this.sel + 1) % n; break;
          case 'ArrowLeft': this.sel = (this.sel + n - 1) % n; break;
          case 'ArrowDown': this.sel = this.sel + 3 < n ? this.sel + 3 : this.sel % 3; break;
          case 'ArrowUp': this.sel = this.sel - 3 >= 0 ? this.sel - 3 : Math.min(n - 1, this.sel + 3 * Math.floor((n - 1) / 3)); break;
          case 'Enter': this.choose(this.cur()); return true;
          case 'SoftLeft': case 'Back': ui.pop(); return true;
          case 'SoftRight':
            if (this.pages() > 1) { this.page = (this.page + 1) % this.pages(); this.sel = 0; }
            break;
          default:
            var i = KEYS.indexOf(k);
            if (i >= 0 && i < n) { this.choose(cells[this.page * PER + i]); return true; }
            return true;
        }
        this.draw();
        return true;
      }
    };
    ui.push(view);
  };

  // ---------------------------------------------------------------- reactions
  // One row of emoji above the soft keys, ending in "more". mine: your current
  // reaction or ''; choosing it again removes it. cb(emoji, '' to remove);
  // more() opens the full set. Keys 1-7 pick directly.
  ui.reactions = function (emoji, mine, cb, more) {
    function same(a, b) { return a.replace(/\uFE0F/g, '') === b.replace(/\uFE0F/g, ''); }
    var list = emoji.slice(), own = -1, i;
    for (i = 0; i < list.length; i++) if (mine && same(list[i], mine)) own = i;
    if (mine && own < 0) { own = list.length - 1; list[own] = mine; }
    var view = {
      modal: true,
      sel: Math.max(0, own),
      mount: function (root) {
        root.classList.add('react');
        this.bar = Z.el('div', 'rbar');
        root.appendChild(this.bar);
        this.draw();
      },
      draw: function () {
        var self = this;
        this.bar.innerHTML = '';
        list.concat('…').forEach(function (e, n) {
          self.bar.appendChild(Z.el('span', (n === own ? 'mine' : '') + (n === self.sel ? ' sel' : ''), e));
        });
        ui.refresh();
      },
      sk: function () { return ['Cancel', this.sel === list.length ? 'More' : this.sel === own ? 'Remove' : 'React', '']; },
      choose: function (n) {
        ui.pop();
        if (n === list.length) more(); else cb(n === own ? '' : list[n]);
      },
      key: function (k) {
        var n = list.length + 1;
        if (k === 'SoftLeft' || k === 'Back') ui.pop();
        else if (k === 'Enter') this.choose(this.sel);
        else if (k === 'ArrowRight' || k === 'ArrowLeft') {
          this.sel = (this.sel + (k === 'ArrowRight' ? 1 : n - 1)) % n;
          this.draw();
        } else if (/^[1-9]$/.test(k) && +k <= n) this.choose(k - 1);
        return true;
      }
    };
    ui.push(view);
  };

  // ---------------------------------------------------------------- picker
  // Pick one or several of `options` ([{label, value, checked}]).
  // opts: {multi, max, min, ok}
  ui.pick = function (title, options, opts, cb) {
    opts = opts || {};
    var picked = options.filter(function (o) { return o.checked; }).length;
    var list = new List({
      title: title,
      modal: !!opts.modal,
      filter: !!opts.filter,
      items: options,
      empty: opts.empty,
      row: function (o) {
        return { t: o.label, s: o.hint, check: opts.multi ? !!o.checked : null };
      },
      center: opts.multi ? 'Toggle' : 'Select',
      select: function (o, i) {
        if (!opts.multi) { ui.pop(); cb([o]); return; }
        if (!o.checked && opts.max && picked >= opts.max) { ui.toast('At most ' + opts.max); return; }
        o.checked = !o.checked;
        picked += o.checked ? 1 : -1;
        this.update(i);
        ui.refresh();
      },
      left: { label: 'Cancel', run: function () { ui.pop(); } },
      right: opts.multi ? {
        label: function () { return (opts.ok || 'Done') + (picked ? ' (' + picked + ')' : ''); },
        run: function () {
          var chosen = options.filter(function (o) { return o.checked; });
          if (chosen.length < (opts.min || 1)) { ui.toast('Pick at least ' + (opts.min || 1)); return; }
          ui.pop();
          cb(chosen);
        }
      } : null
    });
    ui.push(list);
    return list;
  };
})();
