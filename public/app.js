// Progressive enhancements: show/hide password and a simple strength meter.
// Loaded with defer; the CSP forbids inline scripts, so all listeners live here.
(function () {
  'use strict';

  // Show / Hide toggle for every password input.
  document.querySelectorAll('input[type="password"]').forEach(function (input) {
    var wrap = input.parentElement && input.parentElement.classList.contains('pw') ? input.parentElement : null;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'pw';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    btn.textContent = 'Show';
    btn.setAttribute('aria-controls', input.id);
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', 'Show password');
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      input.focus();
    });
    wrap.appendChild(btn);
  });

  // Strength meter under new-password fields marked with data-strength.
  function score(pw) {
    if (!pw) return 0;
    if (pw.length < 8) return 1;
    var kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(function (r) { return r.test(pw); }).length;
    var pts = kinds + (pw.length >= 12 ? 1 : 0) + (pw.length >= 16 ? 1 : 0);
    if (/^(.)\1+$/.test(pw) || /^(password|12345678|qwerty)/i.test(pw)) pts = 0;
    return pts >= 4 ? 3 : pts >= 2 ? 2 : 1;
  }
  var labels = ['', 'Weak', 'Okay', 'Strong'];

  document.querySelectorAll('input[data-strength]').forEach(function (input) {
    var meter = document.createElement('div');
    meter.className = 'meter';
    meter.setAttribute('data-level', '0');
    meter.innerHTML = '<div class="meter-bar" aria-hidden="true"><span></span></div><div class="meter-label" aria-live="polite"></div>';
    var label = meter.querySelector('.meter-label');
    meter.id = input.id + '-strength';
    input.setAttribute('aria-describedby', meter.id);
    var host = input.closest('.field') || input.parentElement;
    host.appendChild(meter);
    function update() {
      var lvl = score(input.value);
      meter.setAttribute('data-level', String(lvl));
      label.textContent = lvl ? 'Strength: ' + labels[lvl] : '';
    }
    input.addEventListener('input', update);
    update();
  });

  // Product form: show only the stock field that fits the choices made.
  //  - Physical product: always a plain number, so the delivery question is hidden.
  //  - Digital, "I send it myself": a number.  Digital, "automatic": a box for the links / codes.
  // A new link / licence / gift-card product starts on "automatic", since each customer needs their own.
  (function () {
    var type = document.getElementById('type');
    var delivery = document.getElementById('delivery');
    if (!type || !delivery) return;
    var deliveryField = document.getElementById('delivery-field');
    var number = document.getElementById('stock-number'); // only on the "new product" form
    var list = document.getElementById('stock-list');
    var isNew = !!number;
    var touched = false;
    function update() {
      var physical = type.value === 'physical';
      if (physical) delivery.value = 'manual';
      var items = !physical && delivery.value === 'items';
      if (deliveryField) deliveryField.hidden = physical;
      if (number) number.hidden = items;
      if (list) list.hidden = !items;
    }
    delivery.addEventListener('change', function () { touched = true; update(); });
    type.addEventListener('change', function () {
      if (isNew && !touched && type.value !== 'physical') {
        delivery.value = ['link', 'giftcard', 'license'].indexOf(type.value) !== -1 ? 'items' : 'manual';
      }
      update();
    });
    update();
  })();

  // Search box above a list: <input data-filter="#some-list"> hides the <li> rows that do not match.
  document.querySelectorAll('input[data-filter]').forEach(function (input) {
    var list = document.querySelector(input.getAttribute('data-filter'));
    if (!list) return;
    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase();
      list.querySelectorAll('li').forEach(function (li) {
        li.hidden = q !== '' && li.textContent.toLowerCase().indexOf(q) === -1;
      });
    });
  });

  // Links, codes and logins are shown masked. A "Show" button next to one reveals it (and hides it again).
  document.querySelectorAll('[data-reveal]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var wrap = btn.closest('.secret');
      var masked = wrap.querySelector('.masked');
      var clear = wrap.querySelector('.clear');
      var show = clear.hidden;
      clear.hidden = !show;
      masked.hidden = show;
      btn.textContent = show ? btn.getAttribute('data-hide') : btn.getAttribute('data-show');
    });
  });

  // <input type="file" data-load-into="#box"> reads a small CSV / text file into that box (nothing is uploaded yet;
  // the admin checks the lines and presses Add to stock).
  document.querySelectorAll('input[type="file"][data-load-into]').forEach(function (input) {
    var box = document.querySelector(input.getAttribute('data-load-into'));
    var label = document.getElementById(input.id + '-name');
    if (!box) return;
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file) return;
      if (file.size > 1024 * 1024) { if (label) label.textContent = 'File is over 1 MB.'; input.value = ''; return; }
      var reader = new FileReader();
      reader.onload = function () {
        box.value = (box.value.trim() ? box.value.replace(/\s+$/, '') + '\n' : '') + String(reader.result).replace(/^\uFEFF/, '').trim();
        if (label) label.textContent = file.name;
        input.value = '';
      };
      reader.readAsText(file);
    });
  });

  // Quick amounts on the top-up form: a button fills the amount box, and the chosen one stays highlighted.
  document.querySelectorAll('.quick-amounts').forEach(function (group) {
    var box = document.getElementById('amount');
    if (!box) return;
    // The payment reference is filled in as soon as an amount is chosen, unless the customer typed their own.
    var ref = document.querySelector('input[data-auto-ref]');
    var typed = !!(ref && ref.value && ref.value !== ref.getAttribute('data-code'));
    if (ref) ref.addEventListener('input', function () { typed = ref.value !== '' && ref.value !== ref.getAttribute('data-code'); });
    function fillRef() {
      if (ref && !typed && parseFloat(box.value) > 0) ref.value = ref.getAttribute('data-code');
    }
    function mark() {
      group.querySelectorAll('[data-amount]').forEach(function (b) {
        b.classList.toggle('on', parseFloat(b.getAttribute('data-amount')) === parseFloat(box.value));
      });
      fillRef();
    }
    fillRef();
    group.querySelectorAll('[data-amount]').forEach(function (b) {
      b.addEventListener('click', function () { box.value = b.getAttribute('data-amount'); box.dispatchEvent(new Event('input', { bubbles: true })); mark(); box.focus(); });
    });
    box.addEventListener('input', mark);
  });

  // A "Copy" button (data-copy="the text") puts the code or link on the clipboard and says "Copied" for a moment.
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    var label = btn.textContent;
    btn.addEventListener('click', function () {
      var text = btn.getAttribute('data-copy');
      if (!text) return; // the invite link's button copies its text box instead (handled further down)
      function done() {
        btn.textContent = btn.getAttribute('data-done') || 'Copied';
        setTimeout(function () { btn.textContent = label; }, 1800);
      }
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else { fallback(); }
      function fallback() { // older browsers, or an address that is not https
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { if (document.execCommand('copy')) done(); } catch (e) { /* nothing more to try */ }
        document.body.removeChild(ta);
      }
    });
  });

  // Settings > Numbers: the example under the fields follows what is typed.
  (function () {
    var form = document.querySelector('form[data-numbering]');
    if (!form) return;
    var prefix = form.querySelector('#order_prefix'), digits = form.querySelector('#order_digits'), topup = form.querySelector('#topup_prefix');
    var exOrder = document.getElementById('ex-order'), exTopup = document.getElementById('ex-topup');
    function update() {
      var n = parseInt(digits.value, 10);
      if (!(n >= 1 && n <= 8)) n = 5;
      var num = '42';
      while (num.length < n) num = '0' + num;
      exOrder.textContent = prefix.value + num;
      exTopup.textContent = topup.value.toUpperCase() + '7K3QX2';
    }
    [prefix, digits, topup].forEach(function (el) { el.addEventListener('input', update); });
  })();

  // Staff form: choosing a role ticks that role's usual access; only "Custom" lets the boxes be changed by hand.
  (function () {
    var form = document.querySelector('form[data-staff]');
    var role = form && form.querySelector('#role');
    if (!role) return;
    var presets = JSON.parse(form.getAttribute('data-presets') || '{}');
    var boxes = form.querySelectorAll('input[type=checkbox][name^="perm_"]');
    function apply() {
      var custom = role.value === 'custom';
      boxes.forEach(function (b) {
        var key = b.name.slice(5);
        if (!custom) b.checked = (presets[role.value] || []).indexOf(key) !== -1;
        b.disabled = !custom;
      });
    }
    role.addEventListener('change', apply);
  })();

  // Top-up page: "You pay $10.00 and get $10.50 in your balance, including $0.50 bonus." follows the amount.
  (function () {
    var line = document.querySelector('.bonus-line');
    var box = document.getElementById('amount');
    if (!line || !box) return;
    var bp = parseInt(line.getAttribute('data-bonus-bp'), 10) || 0;
    function money(c) { return '$' + (c / 100).toFixed(2); }
    function update() {
      var cents = Math.round(parseFloat(String(box.value).replace(',', '.')) * 100);
      var bonus = Math.round(cents * bp / 10000);
      if (!(cents > 0) || bonus < 1) { line.hidden = true; return; }
      line.textContent = line.getAttribute('data-text').replace('{pay}', money(cents)).replace('{get}', money(cents + bonus)).replace('{bonus}', money(bonus));
      line.hidden = false;
    }
    box.addEventListener('input', update);
    update();
  })();

  // Promotions page: the example follows the percentage typed.
  (function () {
    var form = document.querySelector('form[data-promo]');
    if (!form) return;
    var pct = form.querySelector('#pct'), enabled = form.querySelector('input[name=enabled]'), ex = form.querySelector('[data-promo-example]');
    function update() {
      var p = parseFloat(String(pct.value).replace(',', '.'));
      if (!enabled.checked || !(p > 0 && p <= 50)) { ex.hidden = true; return; }
      var bonus = Math.round(1000 * p / 100);
      ex.textContent = ex.getAttribute('data-text').replace('{pay}', '$10.00').replace('{get}', '$' + ((1000 + bonus) / 100).toFixed(2));
      ex.hidden = false;
    }
    pct.addEventListener('input', update); enabled.addEventListener('change', update);
    update();
  })();

  // A form marked data-once can be sent only once: its buttons switch off after the first click (no double payments).
  document.querySelectorAll('form[data-once]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (form.getAttribute('data-sent')) { e.preventDefault(); return; }
      form.setAttribute('data-sent', '1');
      // disable after the browser has read which button was pressed
      setTimeout(function () { form.querySelectorAll('button').forEach(function (b) { b.disabled = true; }); }, 0);
    });
  });

  // A filter form marked data-autosubmit applies as soon as a menu is changed (the Filter button still works).
  document.querySelectorAll('form[data-autosubmit]').forEach(function (form) {
    // Leave empty fields out of the address, so a filtered list has a short, tidy link (?stock=out, not ?q=&type=&stock=out&...).
    form.addEventListener('submit', function () {
      form.querySelectorAll('input, select').forEach(function (el) { if (el.name && !el.value) el.disabled = true; });
    });
    form.querySelectorAll('select').forEach(function (select) {
      select.addEventListener('change', function () {
        if (form.requestSubmit) form.requestSubmit(); else form.submit();
      });
    });
  });
})();

// Payment screenshots and product photos: a large phone photo is made smaller before it is sent. If the browser cannot, the original goes.
(function () {
  if (!window.createImageBitmap || !window.DataTransfer) return;
  var MAX_SIDE = 1600, SMALL = 500 * 1024;
  document.querySelectorAll('input[type="file"][data-shrink]').forEach(function (input) {
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file || file.size <= SMALL || !/^image\//.test(file.type)) return;
      createImageBitmap(file).then(function (img) {
        var scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(function (blob) {
          if (!blob || blob.size >= file.size || input.files[0] !== file) return;
          var box = new DataTransfer();
          box.items.add(new File([blob], input.getAttribute('data-shrink-name') || 'payment.jpg', { type: 'image/jpeg' }));
          input.files = box.files;
        }, 'image/jpeg', 0.82);
      }).catch(function () { /* not a picture the browser can read: the server will say so */ });
    });
  });
}());

// KHQR: while the code is on screen, ask every 4 seconds whether it was paid, and reload once something changed.
(function () {
  var box = document.querySelector('[data-pay-poll]');
  if (!box || !window.fetch) return;
  var url = box.getAttribute('data-pay-poll');
  var stopAt = Date.now() + 20 * 60 * 1000;
  function ask() {
    if (Date.now() > stopAt || document.hidden) { if (Date.now() <= stopAt) setTimeout(ask, 4000); return; }
    fetch(url, { headers: { accept: 'application/json' }, credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) {
        if (s && s.next && /^\/[a-z]/.test(s.next)) { window.location.href = s.next; return; } // e.g. back to checkout after a top-up for the cart
        if (s && (s.status !== 'pending' || s.expired)) { window.location.reload(); return; }
        setTimeout(ask, 4000);
      }).catch(function () { setTimeout(ask, 8000); });
  }
  setTimeout(ask, 4000);
}());

// Product page: the − / + buttons next to the quantity box (the box still works on its own without this script).
document.querySelectorAll('[data-qty-step]').forEach(function (box) {
  var input = box.querySelector('input');
  box.querySelectorAll('[data-step]').forEach(function (b) {
    b.addEventListener('click', function () {
      var min = Number(input.min) || 1; var max = Number(input.max) || 99;
      var v = (parseInt(input.value, 10) || min) + Number(b.getAttribute('data-step'));
      input.value = String(Math.min(max, Math.max(min, v)));
    });
  });
});

// A <select data-autosubmit> sends its form as soon as a choice is made (the Shop's "Sort by").
document.querySelectorAll('select[data-autosubmit]').forEach(function (s) {
  s.addEventListener('change', function () { if (s.form) s.form.submit(); });
});

// Saved player IDs at checkout: one tap fills the field.
document.querySelectorAll('[data-fill]').forEach(function (b) {
  b.addEventListener('click', function () {
    var box = document.getElementById(b.getAttribute('data-fill'));
    if (box) { box.value = b.getAttribute('data-value'); box.focus(); }
  });
});

// Flash sale countdown: "Ends in 2h 05m 09s". When it reaches zero the page reloads to show the normal price.
(function () {
  var boxes = document.querySelectorAll('.countdown[data-ends]');
  if (!boxes.length) return;
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  function tick() {
    var now = Date.now(); var over = false;
    boxes.forEach(function (b) {
      var left = Math.max(0, Number(b.getAttribute('data-ends')) - now);
      if (left === 0) { over = true; return; }
      var s = Math.floor(left / 1000); var d = Math.floor(s / 86400); var h = Math.floor((s % 86400) / 3600);
      var m = Math.floor((s % 3600) / 60); var sec = s % 60;
      b.textContent = b.getAttribute('data-label') + ' ' + (d ? d + 'd ' : '') + h + 'h ' + pad(m) + 'm ' + pad(sec) + 's';
    });
    if (over) { clearInterval(timer); setTimeout(function () { location.reload(); }, 1500); }
  }
  var timer = setInterval(tick, 1000); tick();
})();

// "Copy" next to the invite link.
document.querySelectorAll('[data-copy]').forEach(function (b) {
  b.addEventListener('click', function () {
    var box = b.parentNode.querySelector('[data-copy-src]');
    if (!box) return;
    var done = function () { var old = b.textContent; b.textContent = b.getAttribute('data-done'); setTimeout(function () { b.textContent = old; }, 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(box.value).then(done, function () { box.select(); });
    else { box.select(); try { document.execCommand('copy'); done(); } catch (e) { /* the text is selected: they can copy it */ } }
  });
});

// Quick edit (admin): profit updates as you type; a chosen photo shows "✓ New photo".
document.querySelectorAll('tr[data-qe]').forEach(function (row) {
  var price = row.querySelector('[data-qe-price]'); var cost = row.querySelector('[data-qe-cost]');
  var out = row.querySelector('[data-qe-profit]');
  function update() {
    var p = Number(price.value); var c = Number(cost.value);
    if (!price.value.trim() || !cost.value.trim() || !isFinite(p) || !isFinite(c)) { out.textContent = '—'; return; }
    var cents = Math.round(p * 100) - Math.round(c * 100);
    out.textContent = (cents < 0 ? '-$' : '$') + (Math.abs(cents) / 100).toFixed(2) + (p > 0 ? ' · ' + Math.round(cents / Math.round(p * 100) * 100) + '%' : '');
    out.className = cents < 0 ? 'zero-txt' : '';
  }
  if (price && cost && out) { price.addEventListener('input', update); cost.addEventListener('input', update); }
  var file = row.querySelector('input[type=file]'); var pick = row.querySelector('[data-qe-pick]');
  if (file && pick) file.addEventListener('change', function () {
    if (file.files && file.files.length) { pick.textContent = pick.getAttribute('data-done'); pick.className = 'qe-picked'; }
  });
});

// "Get the app" card on the account page: shown only when this phone or browser can add the shop as an app.
(function () {
  var card = document.querySelector('[data-install-card]');
  if (!card) return;
  if ((window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone) return; // already opened as the app
  var btn = card.querySelector('[data-install]'); var waiting = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); waiting = e;
    card.hidden = false; btn.hidden = false; card.querySelector('[data-install-any]').hidden = false;
  });
  btn.addEventListener('click', function () {
    if (!waiting) return;
    waiting.prompt();
    waiting.userChoice.then(function () { waiting = null; card.hidden = true; });
  });
  window.addEventListener('appinstalled', function () { card.hidden = true; });
  if (/iphone|ipad|ipod/i.test(navigator.userAgent)) { card.hidden = false; card.querySelector('[data-install-ios]').hidden = false; }
})();
