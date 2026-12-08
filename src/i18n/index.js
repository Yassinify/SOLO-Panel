// Translation core: text lookup, the language cookie, the EN/FA switch route and Persian digits.
// English is the default. The language is chosen per browser by the `lang` cookie; the panel switch
// also saves it as `language` in app_config (for texts built by the server, such as output remarks).
'use strict';

const { getConfigValue, setConfigValue } = require('../db');
const en = require('./en');
const fa = require('./fa');

const DICTIONARIES = { en, fa };
const SUPPORTED = Object.keys(DICTIONARIES);
const DEFAULT_LANG = 'en';
const RTL_LANGS = ['fa'];
const COOKIE_NAME = 'lang';
const COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// Text for `key` in `lang`, filling {name} placeholders from `params`.
// A key missing in that language falls back to English, then to the key itself.
function translate(lang, key, params) {
  const dictionary = DICTIONARIES[lang] || en;
  const text = dictionary[key] !== undefined ? dictionary[key] : en[key] !== undefined ? en[key] : key;
  return text.replace(/\{(\w+)\}/g, (match, name) => (params && Object.hasOwn(params, name) ? String(params[name]) : match));
}

// The language the admin last chose in the panel (`language` in app_config), for texts built outside a
// request, such as the output remarks. English when none is saved or the saved value is unknown.
function savedLanguage() {
  const value = getConfigValue('language');
  return SUPPORTED.includes(value) ? value : DEFAULT_LANG;
}

// Western digits become Persian digits in Persian mode; a decimal point between digits becomes
// the Persian decimal separator. Only for numbers shown to people, never for links or codes.
function localizeDigits(lang, value) {
  const text = String(value);
  if (lang !== 'fa') return text;
  return text.replace(/\d/g, (digit) => PERSIAN_DIGITS[digit]).replace(/(?<=[۰-۹])\.(?=[۰-۹])/g, '٫');
}

// Value of one cookie from the request, or null. The panel has no cookie parser.
function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index !== -1 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

// JSON that is safe inside a <script> block ("<" cannot close the block).
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

// Sets the language helpers for every request and view: t(key, params), d(number), tJson(keys),
// lang, dir and currentPath (the page to return to after a language switch).
function middleware(req, res, next) {
  const requested = readCookie(req, COOKIE_NAME);
  const lang = SUPPORTED.includes(requested) ? requested : DEFAULT_LANG;
  const t = (key, params) => translate(lang, key, params);
  const d = (value) => localizeDigits(lang, value);

  req.lang = lang;
  req.t = t;
  req.d = d;
  res.locals.lang = lang;
  res.locals.dir = RTL_LANGS.includes(lang) ? 'rtl' : 'ltr';
  res.locals.currentPath = req.originalUrl;
  res.locals.t = t;
  res.locals.d = d;
  res.locals.tJson = (keys) => scriptJson(Object.fromEntries(keys.map((key) => [key, t(key)])));
  next();
}

// A same-site path only: one leading slash, no backslash, no control characters. Anything else
// would let the switch link redirect to another site.
function safeNext(value) {
  if (typeof value !== 'string' || value.length > 2000) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return '/';
  return value;
}

// GET /lang/:code?next=/path - the EN/FA switch. Sets the cookie, saves the choice for the panel
// when the admin is logged in, and goes back to the page the switch was on.
function languageRoute(req, res) {
  const code = req.params.code;
  if (!SUPPORTED.includes(code)) return res.status(404).send('Not found');
  res.cookie(COOKIE_NAME, code, {
    maxAge: COOKIE_MAX_AGE_MS,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  });
  if (req.session && req.session.adminId) setConfigValue('language', code);
  res.set('Cache-Control', 'no-store');
  res.redirect(safeNext(req.query.next));
}

module.exports = { middleware, languageRoute, translate, savedLanguage };
