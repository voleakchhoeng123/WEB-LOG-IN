// English / Khmer. The English text is the key: t('Log in') gives "ចូលគណនី" when the page is in Khmer
// and "Log in" otherwise, so a missing translation just falls back to English.
const { AsyncLocalStorage } = require('node:async_hooks');
const km = require('./km');

const LANGS = ['en', 'km'];
const store = new AsyncLocalStorage(); // remembers the language of the request being handled

const getLang = () => store.getStore()?.lang || 'en';

// t('Added {name}.', { name }) -> values are inserted as-is, so escape them first if they go into HTML.
function t(key, params) {
  let s = getLang() === 'km' ? (km[key] ?? key) : key;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  return s;
}

// Chosen language: the cookie, else the browser's preference, else English.
function detect(req) {
  const m = /(?:^|;\s*)lang=(en|km)(?:;|$)/.exec(req.headers.cookie || '');
  if (m) return m[1];
  return /^\s*km\b/i.test(req.headers['accept-language'] || '') ? 'km' : 'en';
}

const runWith = (lang, fn) => store.run({ lang }, fn);

// Name to show for a product: Khmer name first on Khmer pages, English name first otherwise.
function productNames(p) {
  const en = p.name;
  const kh = p.name_km || '';
  const n = getLang() === 'km' && kh
    ? { main: kh, other: en, otherLang: 'en' }
    : { main: en, other: kh, otherLang: 'km' };
  // The same name typed twice (e.g. "Gemini" and "Gemini"): show it once.
  if (n.other.trim().toLowerCase() === n.main.trim().toLowerCase()) n.other = '';
  return n;
}

// Name of a category (or anything with name / name_km): Khmer pages prefer the Khmer name when there is one.
const localName = (row) => (getLang() === 'km' && row.name_km ? row.name_km : row.name);

// A product's description: Khmer pages show the Khmer one when there is one.
const localDescription = (p) => (getLang() === 'km' && p.description_km && p.description_km.trim() ? p.description_km : p.description || '');

module.exports = { t, getLang, detect, runWith, productNames, localName, localDescription, LANGS };
