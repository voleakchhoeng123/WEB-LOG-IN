// Light / dark mode. Loaded in <head> (no "defer") so the right colours are set before the page paints.
// A saved choice wins; otherwise the device setting is followed. The CSP forbids inline scripts, hence this file.
(function () {
  'use strict';
  var KEY = 'theme';
  var root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function saved() {
    try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch (e) { return null; }
  }
  function show(theme) {
    root.setAttribute('data-theme', theme);
    var b = document.querySelector('.theme-toggle');
    if (b) b.setAttribute('aria-pressed', String(theme === 'dark'));
  }
  function current() { return saved() || (mq && mq.matches ? 'dark' : 'light'); }

  show(current());
  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (!saved()) show(current()); });

  document.addEventListener('DOMContentLoaded', function () {
    var b = document.querySelector('.theme-toggle');
    if (!b) return;
    show(current());
    b.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch (e) { /* private mode: the choice just isn't remembered */ }
      show(next);
    });
  });
})();
