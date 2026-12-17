/*
 * OxideZap for KaiOS: linking this phone to WhatsApp, and linking it again
 * after a logout.
 *
 * Follows the desktop app: when WhatsApp unlinks the phone, the old account is
 * kept as read-only history and the daemon starts a fresh one to pair
 * (relink_account on the control plane). Pairing uses the phone-number code,
 * which suits a keypad: type your number here, then enter the 8-letter code on
 * the main phone under Linked devices → Link with phone number instead.
 */
(function () {
  'use strict';

  var ui = Z.ui, net = Z.net;
  var login = Z.login = {};
  var view = null;          // the open LoginView, if any
  var dismissed = '';       // state the user said "Later" to

  // What the daemon's connection state means here.
  function kind(st) {
    st = String(st || '').toLowerCase();
    if (st === 'logged_out') return 'out';
    if (st === 'pairing' || st === 'qr_code' || st === 'pair_code') return 'unpaired';
    if (st === 'connected' || st === 'syncing') return 'linked';
    return '';
  }
  login.kind = function () { return kind(net.status && net.status.state); };

  function fmtCode(c) {
    c = String(c || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
    return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c;
  }

  // ---------------------------------------------------------------- the screen
  function LoginView() {
    this.title = 'Link WhatsApp';
    this.header = 'plain';
    this.hideBanner = /^(Not linked|Logged out)/;   // this screen already says so
    this.state = 'start';
    this.phone = Z.load('pairPhone', '');
  }

  LoginView.prototype.mount = function (root) {
    root.classList.add('page');
    root.classList.add('login');
    this.box = root;
    this.draw();
  };

  LoginView.prototype.draw = function () {
    var r = this.box, st = this.state, self = this;
    if (!r) return;
    r.innerHTML = '';
    r.classList.toggle('code', st === 'code');
    function p(text, cls) { r.appendChild(Z.el('p', cls || '', text)); }
    if (st === 'start') {
      if (login.kind() === 'out') {
        p('This phone was unlinked from WhatsApp.', 'lead');
        p('Your chats on this phone are kept. Link again to send and receive messages.');
      } else {
        p('This phone is not linked to WhatsApp.', 'lead');
        p('Link it with a code from your main phone.');
      }
      p('Press OK and type your phone number.', 'hint');
    } else if (st === 'working') {
      p(this.note || 'Preparing…', 'lead');
      p('This can take up to a minute.', 'hint');
    } else if (st === 'code') {
      p('On your main phone, open WhatsApp:', 'lead');
      var ol = Z.el('ol', 'steps');
      ['Settings → Linked devices', 'Link a device', 'Link with phone number instead', 'Enter this code:'].forEach(function (t) {
        ol.appendChild(Z.el('li', '', t));
      });
      r.appendChild(ol);
      r.appendChild(Z.el('div', 'paircode', fmtCode(this.code)));
      this.timerEl = Z.el('p', 'hint', '');
      r.appendChild(this.timerEl);
      this.tick();
    } else if (st === 'expired') {
      p('The code expired.', 'lead');
      p('Press OK for a new one.', 'hint');
    } else if (st === 'done') {
      p('Linked.', 'lead');
      p('Loading your chats…');
    } else if (st === 'error') {
      p('Linking did not start.', 'lead');
      p(this.error || '', 'err');
      p('Press OK to try again.', 'hint');
    }
    clearTimeout(this.timer);
    if (st === 'code') this.timer = setInterval(function () { self.tick(); }, 1000);
  };

  LoginView.prototype.tick = function () {
    if (this.state !== 'code' || !this.timerEl) return;
    var left = Math.round((this.expires - Date.now()) / 1000);
    if (left <= 0) { clearInterval(this.timer); this.set('expired'); return; }
    this.timerEl.textContent = 'Expires in ' + Z.media.clock(left);
  };

  LoginView.prototype.set = function (st, extra) {
    var self = this;
    this.state = st;
    if (extra) Z.each(extra, function (k, v) { self[k] = v; });
    this.draw();
    ui.refresh();
  };

  LoginView.prototype.sk = function () {
    var st = this.state;
    if (st === 'working' || st === 'done') return ['', '', ''];
    if (st === 'code') return ['Later', '', 'New code'];
    return ['Later', 'OK', ''];
  };

  LoginView.prototype.key = function (k) {
    var st = this.state;
    if (k === 'SoftLeft' || k === 'Back') {
      if (st === 'working') return true;
      dismissed = net.status && net.status.state;
      ui.pop();
      return true;
    }
    if (st === 'working' || st === 'done') return true;
    if ((k === 'Enter' && st !== 'code') || (k === 'SoftRight' && st === 'code')) {
      if (st === 'expired' || st === 'code' || (st === 'error' && this.phone)) begin(this.phone);
      else askNumber();
      return true;
    }
    return false;
  };

  LoginView.prototype.destroy = function () {
    clearInterval(this.timer);
    view = null;
  };

  // ---------------------------------------------------------------- the flow
  function askNumber() {
    ui.prompt('Your WhatsApp number', {
      type: 'tel', value: view.phone, ok: 'Next',
      note: 'With country code, no + or leading 0. Example: 919876543210'
    }, function (v) {
      var digits = String(v).replace(/[^0-9]/g, '').replace(/^00/, '');
      if (digits.length < 8 || digits.length > 15) { ui.toast('Enter the full number with country code', 3000); return; }
      view.phone = digits;
      Z.save('pairPhone', digits);
      begin(digits);
    });
  }

  // A logged-out account cannot pair again: ask for a fresh one first, the way
  // the desktop app's "Pair again" does, then reconnect to it.
  function begin(phone) {
    if (!view) return;
    if (login.kind() === 'out') {
      view.set('working', { note: 'Starting a new link…' });
      if (!net.account) return fail('The daemon did not say which account this is. Reopen the app.');
      net.control({ request: 'relink_account', account: net.account }, function (err, m) {
        if (err) return fail(err.message);
        Z.log('--', 'relinked: account ' + m.account);
        net.status = null;
        net.useAccount(m.account);   // the old account is still there too
        net.reconnect();
        waitThen(function () { requestCode(phone, 0); });
      });
      return;
    }
    view.set('working', { note: 'Asking WhatsApp for a code…' });
    requestCode(phone, 0);
  }

  // Wait for the daemon link to be back (after a reconnect).
  function waitThen(fn) {
    var tries = 0;
    (function check() {
      if (!view) return;
      if (net.ready) return fn();
      if (++tries > 40) return fail('The daemon did not come back. Reopen the app.');
      setTimeout(check, 500);
    })();
  }

  // The new account needs a few seconds to reach WhatsApp; retry while it does.
  function requestCode(phone, attempt) {
    if (!view) return;
    view.set('working', { note: 'Asking WhatsApp for a code…' });
    net.request('request_pair_code', { phone: phone }, function (err, d) {
      if (!view) return;
      if (err) {
        // One code at a time: the last one still works, so show it again.
        if (/already outstanding/i.test(err.message)) return showCurrent(err);
        var transient = /no session|offline|not connected|disconnected|closed|timeout|busy|shutting/i.test(err.message + ' ' + err.code);
        if (transient && attempt < 12) {
          setTimeout(function () { waitThen(function () { requestCode(phone, attempt + 1); }); }, 3000);
          return;
        }
        return fail(err.message);
      }
      view.set('code', { code: d.code, expires: d.expires_at_ms || (Date.now() + 160000) });
    }, 45000);
  }

  function showCurrent(err) {
    net.request('get_status', null, function (e, s) {
      if (!view) return;
      if (e || !s.pair_code) return fail(e ? e.message : err.message);
      view.set('code', { code: s.pair_code, expires: s.pair_expires_at_ms || (Date.now() + 60000) });
      ui.toast('This code still works. You can get a new one when it expires.', 3500);
    });
  }

  function fail(msg) {
    if (view) view.set('error', { error: msg });
  }

  // ---------------------------------------------------------------- triggers
  login.open = function () {
    if (view) {
      if (ui.top() !== view) { ui.popTo(view); }
      return;
    }
    view = new LoginView();
    ui.push(view);
  };

  Z.on('status', function (s) {
    var k = kind(s.state);
    if (k === 'linked') {
      dismissed = '';
      if (view && view.state !== 'done') {
        view.set('done');
        setTimeout(function () {
          if (!view) return;
          ui.popTo(view);
          ui.pop();
          ui.popTo(null);
          var home = ui.top();
          if (home && home.reload) home.reload();
        }, 1500);
      }
      return;
    }
    // Open by itself when the phone needs linking, unless the user put it off
    // for this same state; pairing states cycle (QR codes), so compare kinds.
    if ((k === 'out' || k === 'unpaired') && !view && kind(dismissed) !== k) login.open();
    else if (view && view.state === 'start') view.draw();
  });

  // ---------------------------------------------------------------- log out
  login.accountMenu = function () {
    var k = login.kind();
    if (k !== 'linked') { login.open(); return; }
    ui.menu('WhatsApp account', [
      { label: 'How to log out', run: function () {
        ui.page('Log out', [
          'To log this phone out of WhatsApp, use your main phone:',
          ['1', 'WhatsApp → Settings → Linked devices'],
          ['2', 'Select this phone (OxideZap) → Log out'],
          'OxideZap then shows "Link WhatsApp". Your chats on this phone are kept.'
        ]);
      } },
      { label: 'Clear data and link again…', run: function () {
        ui.confirm('Delete all chats, contacts and media stored on this phone, then link again? ' +
          'Remove the old entry from Linked devices on your main phone afterwards.', 'Delete', function () {
          net.request('forget_session', null, function (err) {
            if (err) return ui.fail('Clear data', err);
            ui.toast('Cleared. Reconnecting…', 3000);
            Z.media.forgetAll();
            Z.save('chats', []);
            dismissed = '';
            net.status = null;
            setTimeout(net.reconnect, 1500);
          }, 30000);
        });
      } }
    ]);
  };
})();
