// Entry point for the SOLO Panel web server. Must listen on 0.0.0.0:$PORT (Railway requirement).
'use strict';

// Starts keeping the server log lines shown on the Telegram Proxy page. It must run before the other modules are
// loaded, so their startup lines are kept too.
const logs = require('./logs');
logs.capture();

const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const { getOrCreateSessionSecret } = require('./db'); // also initializes SQLite DB and tables on startup
const { version: APP_VERSION } = require('../package.json');
const { seedAdminFromEnv, verifyLogin, updatePassword, requireAuth, getOrCreateCsrfToken, requireCsrf } = require('./auth');
const SqliteSessionStore = require('./sessionStore');
const inbounds = require('./inbounds');
const { listCores } = require('./cores');
const { orderInbounds } = require('./priority');
const { labelForInbound } = require('./xray/links');
const { internalPortForRow } = require('./cores/ports');
const { attachProxy } = require('./xray/proxy');
const statsPoller = require('./xray/statsPoller');
const healthMonitor = require('./healthMonitor');
const { maybeRestartOnSubscriptionFetch } = require('./subRestartLimiter');
const { getAllHealth } = require('./health');
// Today's date as YYYY-MM-DD (local server time), for the end-date
// picker's `min` attribute -- can't pick a date before today.
function todayDateString() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Adds `days` whole days to today and returns YYYY-MM-DD, for
// pre-filling the end-date picker with the current countdown's actual
// end date. Returns '' for null/unlimited.
function endDateStringFromDaysLeft(daysLeft) {
  if (daysLeft === null) return '';
  const d = new Date();
  d.setDate(d.getDate() + daysLeft);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Converts a submitted YYYY-MM-DD end date into a day count from
// today (date-only, ignoring time-of-day) for `setLimits({days})`.
// Empty/missing = unlimited (null). A past-or-today date clamps to 1
// day rather than 0, since `setLimits` treats <=0 as "unlimited" and
// picking today shouldn't silently remove the limit entirely.
function daysFromEndDate(endDateStr) {
  if (!endDateStr) return null;
  const today = new Date(todayDateString());
  const end = new Date(endDateStr);
  const diffDays = Math.round((end.getTime() - today.getTime()) / MS_PER_DAY);
  return Math.max(1, diffDays);
}

const { formatBytes, formatUsagePair, QR_ICON_SVG, currentRegion, regionFlag, MS_PER_DAY } = require('./utils');
const { MODE_DIMENSIONS, getModeState, setModeState, isRowEnabled, emptyDimensions, labelForMode } = require('./modes');
const { getLimits, setLimits, getUsageSummary, buildUserinfoHeader } = require('./subscriptionLimits');
const { getConfigNameTemplate, setConfigNameTemplate, getSubscriptionNameTemplate, setSubscriptionNameTemplate, getInfoTemplate, setInfoTemplate, getShowInfo, setShowInfo, getWarnUsage, setWarnUsage, getWarnDays, setWarnDays, setExcludedConfigKeys, DEFAULT_CONFIG_NAME_TEMPLATE, DEFAULT_SUBSCRIPTION_NAME_TEMPLATE, DEFAULT_INFO_TEMPLATE } = require('./outputSettings');
const { fillTemplate } = require('./remarkTemplates');
const { getSpeedLimits, setSpeedLimits } = require('./speedLimits');
const { getOutputSelection, buildSubscriptionOutput, listSelectableConfigs, listSelectablePanelEntries } = require('./subscriptionOutput');
const chainStore = require('./chain/store');
const { ChainLinkError } = require('./chain/parse');
const { buildPlainConfig, buildChainedConfig, buildDummyConfig } = require('./chain/xrayJson');
const { buildEnvelope } = require('./backup/format');
const { BACKUP_SECTIONS } = require('./backup/registry');
const { restoreBackup, MAX_BACKUP_CHARS } = require('./backup/restore');
const limitEnforcer = require('./limitEnforcer');
const decoy = require('./decoy');
const tgSettings = require('./telproxy/settings');
const tgStats = require('./telproxy/stats');
const { prefetchFlag, flagDataUri } = require('./telproxy/flags');
const tgRuntime = require('./telproxy/runtime');
const tgRelay = require('./telproxy/web/relay');
const { isBridge, sendBridge } = require('./telproxy/web/bridge');
const { HTTP_PORT, TCP_EXTRA_PORT, PATH: TG_PATH, MODES: TG_MODES, MODE_LABELS: TG_MODE_LABELS, MODE_HINTS: TG_MODE_HINTS } = require('./telproxy/config');
const mux = require('./telproxy/mux');
const { describeActive: describeTgProxy } = require('./telproxy/links');
const i18n = require('./i18n');

// True for a WebSocket upgrade addressed to the Telegram proxy relay. Never throws:
// a malformed request URL must not crash the process from inside an event handler.
function isTgRelayUpgrade(req) {
  try {
    return tgRelay.isRelayPath(req);
  } catch {
    return false;
  }
}

// Subscription title shown in client apps (Profile-Title), from the admin's subscription name template
// (default "Solo Panel - <version>").
function subscriptionTitle() {
  return fillTemplate(getSubscriptionNameTemplate(), { version: APP_VERSION, flag: regionFlag(), region: currentRegion().name });
}

// A header value must be Latin-1 or Node rejects it. A title with other characters (Persian text, a flag emoji)
// is sent as "base64:<text>", the form client apps read for Profile-Title.
function profileTitleHeader(title) {
  return /^[\x20-\x7e\xa0-\xff]*$/.test(title) ? title : `base64:${Buffer.from(title, 'utf8').toString('base64')}`;
}

// One item of the subscription output as a full Xray client config (the JSON output, used while an enabled
// Chain Config exists): the info and warning items become dummy configs that only carry their text.
function jsonConfigFor(item) {
  if (item.kind === 'config') return buildPlainConfig(item.entry);
  if (item.kind === 'chainedConfig') return buildChainedConfig(item.entry, item.chain.outbound, item.remark);
  return buildDummyConfig(item.remark);
}

// The public host clients connect to. Uses whichever domain the
// request actually came in on (Railway's or a custom PUBLIC_DOMAIN),
// so generated links always match the domain that was visited. Falls
// back to PUBLIC_DOMAIN, then RAILWAY_PUBLIC_DOMAIN, only if the Host
// header is somehow missing.
function externalHostFor(req) {
  return req.get('host') || process.env.PUBLIC_DOMAIN || process.env.RAILWAY_PUBLIC_DOMAIN;
}

// Distinguishes a browser from a VPN client app, so one subscription
// URL can serve both. A browser asks for HTML (`Accept: text/html`); a
// VPN client app fetching a subscription does not. PasarGuard uses the
// same rule.
function isBrowserRequest(req) {
  return /text\/html/i.test(req.get('accept') || '');
}

// Single source of truth for the dashboard/subscription-panel overall
// status label, so the two pages can't disagree on the same health
// data. 'unavailable' if nothing is reachable (this also naturally
// covers totalCount === 0, since activeCount can never exceed
// totalCount), 'degraded' if some but not all endpoints are reachable,
// 'healthy' otherwise.
function systemStatusFor(activeCount, totalCount) {
  if (activeCount === 0) return 'unavailable';
  if (activeCount < totalCount) return 'degraded';
  return 'healthy';
}

seedAdminFromEnv();

const app = express();
const server = http.createServer(app);

// The PORT variable, else 8080 (see telproxy/config.js).
const PORT = HTTP_PORT;
const HOST = '0.0.0.0';

// The Telegram TCP modes (MTProto / SOCKS5) share this port: while one is active, connections that do not
// start like an HTTP request are handed to it (see telproxy/mux.js). With none active nothing changes.
const tgTcp = { activeMode: tgRuntime.activeMode, handle: tgRuntime.handleConnection };
const toHttp = mux.attach(server, tgTcp);

app.set('view engine', 'ejs');
app.set('views', `${__dirname}/views`);
// Available to every view without passing it explicitly.
app.locals.appVersion = APP_VERSION;
// Railway terminates TLS at its edge; trust the proxy so
// express-session marks cookies secure correctly in production.
app.set('trust proxy', 1);

// Telegram proxy relay upgrades are taken here, before the Xray proxy below, which destroys
// the socket of every upgrade path it does not know (so it is told to skip this one).
server.on('upgrade', (req, socket, head) => {
  if (isTgRelayUpgrade(req)) tgRelay.upgrade(req, socket, head);
});

// Must run before static/session/routes: forwards XHTTP requests to
// the matching inbound's internal core process, bypassing the rest
// of the middleware chain.
const { xhttpMiddleware } = attachProxy(server, inbounds.listInbounds, internalPortForRow, isTgRelayUpgrade);
app.use(xhttpMiddleware);

// Bridge page of the Telegram web proxy: answered only in web mode for the exact path with a
// valid capability; any other request to this path falls through to the normal routes.
app.get(TG_PATH.bridge, (req, res, next) => {
  if (tgSettings.isWebActive() && isBridge(req)) return sendBridge(req, res);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.urlencoded({ extended: false }));
// JSON bodies for the dashboard's fetch requests (the CSRF token travels in the `_csrf` field of the body).
// Only under /panel, so the public decoy API keeps its own, much smaller body limit (decoy.js).
// The backup restore route is left out: its body is far larger, so the route parses it itself after the login check.
const panelJson = express.json({ limit: '64kb' });
app.use('/panel', (req, res, next) => (req.path === '/backup/restore' ? next() : panelJson(req, res, next)));
// Language helpers (t, d, lang, dir) for every request and view; see i18n/index.js.
app.use(i18n.middleware);

// Prefer SESSION_SECRET from env; fall back to a persisted generated
// secret so sessions survive restarts without a shared hardcoded one.
const sessionSecret = process.env.SESSION_SECRET || getOrCreateSessionSecret();
app.use(session({
  store: new SqliteSessionStore(), // persists sessions in SQLite so a redeploy/restart doesn't log the admin out
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  },
}));

// Health check endpoint (used to verify the service is up on Railway).
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// EN/FA language switch (the link in the page header).
app.get('/lang/:code', i18n.languageRoute);

// Public subscription endpoint. No auth, single URL for everyone: a
// browser (see isBrowserRequest()) gets the HTML panel, every other
// client (v2rayNG, v2rayN, Hiddify, ...) gets the raw base64 URI list.
// `/sub/:subId/raw` below is an explicit-raw alias.
function sendRawSubscription(req, res) {
  // A client app refreshing its subscription is exactly the moment a
  // stuck-protocol restart (see docs/how-program-work.md, section 8) is most useful and
  // least disruptive -- rate-limited internally so frequent client
  // polling can't restart cores too often.
  maybeRestartOnSubscriptionFetch();

  // Native time/traffic limits for clients that read it (Hiddify,
  // Happ, NekoBox, v2rayN, etc. all show this in their own UI) --
  // additive to the fake info/warning entries below, which cover
  // clients that don't read response headers.
  const { upload, download } = inbounds.getTrafficBreakdown();
  res.set('Subscription-Userinfo', buildUserinfoHeader({ uploadBytes: upload, downloadBytes: download }));

  // Name shown for the subscription in clients that read this header
  // (Hiddify, Happ, v2rayN, etc.), from the admin's subscription name template.
  res.set('Profile-Title', profileTitleHeader(subscriptionTitle()));

  // The info entry, the warnings and the configs, in output order (see subscriptionOutput.js). While an enabled
  // Chain Config exists, the whole output is a JSON array of full client configs instead, chained copies included.
  if (chainStore.list().some((config) => config.enabled)) {
    const jsonOutput = buildSubscriptionOutput(externalHostFor(req), { includeChained: true });
    return res.type('application/json').send(JSON.stringify(jsonOutput.map(jsonConfigFor)));
  }
  const output = buildSubscriptionOutput(externalHostFor(req));
  res.type('text/plain').send(Buffer.from(output.map((item) => item.uri).join('\n')).toString('base64'));
}

function sendSubscriptionPanel(req, res, subId) {
  const externalHost = externalHostFor(req);
  const health = getAllHealth();
  // The same configs as the raw feed above (see subscriptionOutput.js), grouped by endpoint row: a row's
  // first config is shown and all of them are counted as its variants.
  const configsByRow = new Map();
  for (const item of buildSubscriptionOutput(externalHost)) {
    if (item.kind !== 'config') continue;
    const key = `${item.entry.core}|${item.entry.protocol}|${item.entry.transport}`;
    if (!configsByRow.has(key)) configsByRow.set(key, []);
    configsByRow.get(key).push(item.uri);
  }
  const { rows: orderedRows } = getOutputSelection();
  const endpoints = orderedRows.map((row) => {
    const links = configsByRow.get(`${row.core}|${row.protocol}|${row.transport}`) || [];
    return {
      id: row.id,
      label: labelForInbound(row),
      core: row.core,
      protocol: row.protocol,
      transport: row.transport,
      link: links[0] || null,
      variantCount: links.length,
      health: health[row.id] || { status: 'unknown' },
    };
  });
  const activeCount = endpoints.filter((e) => e.health.status === 'healthy' || e.health.status === 'degraded').length;
  const systemStatus = systemStatusFor(activeCount, endpoints.length);

  const usageSummary = getUsageSummary(inbounds.getTotalTrafficBytes());

  res.render('subscription', {
    loggedIn: false,
    subId,
    subLink: `${req.protocol}://${req.get('host')}/sub/${subId}`,
    location: currentRegion(),
    endpoints,
    activeCount,
    totalCount: endpoints.length,
    systemStatus,
    daysLeftText: usageSummary.unlimitedDays ? req.t('common.unlimited') : req.t('common.daysCount', { count: req.d(usageSummary.daysLeft) }),
    usageLeftText: usageSummary.unlimitedUsage ? `${req.d(formatBytes(usageSummary.usageUsedBytes))} / ${req.t('common.unlimited')}` : req.d(formatUsagePair(usageSummary.usageUsedBytes, usageSummary.usageTotalGB)),
    qrIconSvg: QR_ICON_SVG,
  });
}

app.get('/sub/:subId', (req, res) => {
  const subId = req.params.subId;
  if (subId !== inbounds.getOrCreateGlobalSubscriptionId()) {
    return res.status(404).send('Not found');
  }

  if (isBrowserRequest(req)) {
    return sendSubscriptionPanel(req, res, subId);
  }
  sendRawSubscription(req, res);
});

// Explicit-raw alias, kept for anyone who already saved this exact URL.
app.get('/sub/:subId/raw', (req, res) => {
  if (req.params.subId !== inbounds.getOrCreateGlobalSubscriptionId()) {
    return res.status(404).send('Not found');
  }
  sendRawSubscription(req, res);
});

app.get('/login', (req, res) => {
  if (req.session && req.session.adminId) {
    return res.redirect('/panel');
  }
  res.render('login', { error: null, csrfToken: getOrCreateCsrfToken(req) });
});

app.post('/login', requireCsrf, (req, res) => {
  const { password } = req.body;
  const user = verifyLogin(password);

  if (!user) {
    return res.render('login', { error: req.t('login.invalid'), csrfToken: getOrCreateCsrfToken(req) });
  }

  req.session.adminId = user.id;
  res.redirect('/panel');
});

app.post('/logout', requireCsrf, (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

// Change the single admin account's password. AJAX endpoint (called
// via fetch from the modal in dashboard.ejs, not a normal form POST):
// returns JSON so the modal can show an inline alert on failure
// without navigating away/closing itself. On success the session is
// destroyed immediately -- the admin must log back in with the new
// password, so there's no stale session using a since-changed
// password hash.
app.post('/panel/settings/password', requireAuth, requireCsrf, (req, res) => {
  const { current_password, new_password, confirm_password } = req.body;

  if (!verifyLogin(current_password)) {
    return res.status(400).json({ error: 'current' });
  }
  if (!new_password || new_password.length < 4) {
    return res.status(400).json({ error: 'short' });
  }
  if (new_password !== confirm_password) {
    return res.status(400).json({ error: 'mismatch' });
  }

  updatePassword(new_password);
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// The main domain serves a public decoy website (see decoy.js) instead of
// the panel or a login redirect. The admin opens /login directly.
app.use(decoy.router);

// The state of the output selection popup, as the output really is now: the panel entries (info, and a warning only
// while it exists) with their real text, and every config the current modes produce. Embedded in the dashboard page and
// returned by GET /panel/output/selection, which the page reads silently now and then.
function outputSelectionFor(externalHost) {
  return { entries: listSelectablePanelEntries(), configs: listSelectableConfigs(externalHost) };
}

// Admin dashboard. All panel pages and actions live under /panel.
app.get('/panel', requireAuth, (req, res) => {
  const externalHost = externalHostFor(req);
  const health = getAllHealth();
  const modeState = getModeState();
  const rows = orderInbounds(inbounds.listInbounds()).map((row) => ({
    ...row,
    label: labelForInbound(row),
    health: health[row.id] || { status: 'unknown' },
    enabled: isRowEnabled(row, modeState),
  }));
  const subLink = `${req.protocol}://${req.get('host')}/sub/${inbounds.getOrCreateGlobalSubscriptionId()}`;
  // Same active/total/status computation as GET /sub/:subId. Only
  // enabled rows count toward the summary.
  const enabledRows = rows.filter((r) => r.enabled);
  const activeCount = enabledRows.filter((r) => r.health.status === 'healthy' || r.health.status === 'degraded').length;
  const totalCount = enabledRows.length;
  const systemStatus = systemStatusFor(activeCount, totalCount);

  const limits = getLimits();
  const speedLimits = getSpeedLimits();
  const usageSummary = getUsageSummary(inbounds.getTotalTrafficBytes());

  // No persistent storage configured (no Volume attached) if neither
  // DATA_DIR nor Railway's own RAILWAY_VOLUME_MOUNT_PATH is set.
  const dataDirWarning = !process.env.DATA_DIR && !process.env.RAILWAY_VOLUME_MOUNT_PATH;

  res.render('dashboard', {
    loggedIn: true,
    csrfToken: getOrCreateCsrfToken(req),
    inbounds: rows,
    externalHost,
    subLink,
    location: currentRegion(),
    activeCount,
    totalCount,
    systemStatus,
    qrIconSvg: QR_ICON_SVG,
    formatBytes,
    modeDimensions: MODE_DIMENSIONS,
    modeState,
    labelForMode,
    modesError: req.query.modesError ? req.query.modesError.split(',') : null,
    limitEndDate: endDateStringFromDaysLeft(usageSummary.daysLeft),
    todayDate: todayDateString(),
    limitUsageGB: limits.usageGB === null ? '' : limits.usageGB,
    speedLimitUpKbs: speedLimits.upKbs === null ? '' : speedLimits.upKbs,
    speedLimitDownKbs: speedLimits.downKbs === null ? '' : speedLimits.downKbs,
    configNameTemplate: getConfigNameTemplate(),
    subscriptionNameTemplate: getSubscriptionNameTemplate(),
    infoTemplate: getInfoTemplate(),
    // The defaults of the three text fields, shown as placeholders while the field holds no custom text.
    defaultConfigNameTemplate: DEFAULT_CONFIG_NAME_TEMPLATE,
    defaultSubscriptionNameTemplate: DEFAULT_SUBSCRIPTION_NAME_TEMPLATE,
    defaultInfoTemplate: DEFAULT_INFO_TEMPLATE,
    showInfo: getShowInfo(),
    warnUsage: getWarnUsage(),
    warnDays: getWarnDays(),
    daysLeftText: usageSummary.unlimitedDays ? req.t('common.unlimited') : req.t('common.daysCount', { count: req.d(usageSummary.daysLeft) }),
    usageLeftText: usageSummary.unlimitedUsage ? `${req.d(formatBytes(usageSummary.usageUsedBytes))} / ${req.t('common.unlimited')}` : req.d(formatBytes(usageSummary.usageLeftBytes)),
    dataDirWarning,
    // The Chain Configs, drawn by the page at once (no request after the page is shown).
    chainConfigs: chainStore.list(),
    // The state of the output selection popup, so it opens at once without a request (same data as GET /panel/output/selection).
    outputSelection: outputSelectionFor(externalHost),
  });
});

// Combined mode toggles + time/usage and speed limits, saved together. Cores
// only restart if the mode selection actually changed. New state is
// persisted and cores reloaded BEFORE responding, so the redirect
// always lands on an up-to-date dashboard.
app.post('/panel/settings/advanced', requireAuth, requireCsrf, async (req, res) => {
  const newState = {};
  for (const [dimension, values] of Object.entries(MODE_DIMENSIONS)) {
    newState[dimension] = {};
    for (const value of values) {
      // Checkboxes only appear in req.body when checked.
      newState[dimension][value] = req.body[`${dimension}_${value}`] === 'on';
    }
  }

  // Reject a submission that would leave any dimension with zero
  // enabled options. Nothing is persisted and no core is restarted.
  const invalidDimensions = emptyDimensions(newState);
  if (invalidDimensions.length > 0) {
    return res.redirect(`/panel?modesError=${invalidDimensions.join(',')}`);
  }

  const modesChanged = JSON.stringify(getModeState()) !== JSON.stringify(newState);

  setModeState(newState);
  setLimits({ days: daysFromEndDate(req.body.end_date), usageGB: req.body.usage_gb });
  // Speed limits apply to running connections at once; no core restart is needed.
  setSpeedLimits({ upKbs: req.body.speed_up_kbs, downKbs: req.body.speed_down_kbs });
  // A page opened before a template field existed does not send it; that must not reset the saved template.
  if (typeof req.body.config_name_template === 'string') setConfigNameTemplate(req.body.config_name_template);
  if (typeof req.body.subscription_name === 'string') setSubscriptionNameTemplate(req.body.subscription_name);
  // The information section always posts its text field; its toggle is a checkbox, absent when off.
  if (typeof req.body.info_template === 'string') {
    setInfoTemplate(req.body.info_template);
    setShowInfo(req.body.show_info === 'on');
  }
  // The warnings section posts the hidden `warnings_form` marker; its toggles are checkboxes, absent when off.
  // Without the marker (a page opened before this section existed) the saved settings stay as they are.
  if (req.body.warnings_form === '1') {
    setWarnUsage(req.body.warn_usage === 'on');
    setWarnDays(req.body.warn_days === 'on');
  }

  if (modesChanged) {
    await inbounds.reloadCores(); // only restart cores when a mode actually changed
  }

  // New limits may have just been reached or lifted: stop/start cores now.
  await limitEnforcer.enforceNow();

  res.redirect('/panel');
});

// The manual output selection popup. GET returns what the popup lists: the panel entries that exist now and every
// config the current modes produce, each with whether it is kept. POST saves the entry toggles and the unticked configs
// together. No core restarts, because the selection only changes what the subscription output holds.
app.get('/panel/output/selection', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(outputSelectionFor(externalHostFor(req)));
});

// Upper bound of unticked configs accepted in one save (a whole output is far smaller).
const MAX_EXCLUDED_CONFIGS = 500;

// POST body: { showInfo?, warnUsage?, warnDays?, excluded: [...], _csrf }. A toggle is sent only for an entry the popup
// listed; a warning that does not exist at the moment is not listed, so its saved setting stays as it is.
app.post('/panel/output/selection', requireAuth, requireCsrf, (req, res) => {
  const body = req.body || {};
  const togglesValid = ['showInfo', 'warnUsage', 'warnDays'].every((name) => body[name] === undefined || typeof body[name] === 'boolean');
  const valid = togglesValid && Array.isArray(body.excluded) && body.excluded.length <= MAX_EXCLUDED_CONFIGS;
  if (!valid) return res.status(400).json({ error: 'invalid' });

  if (body.showInfo !== undefined) setShowInfo(body.showInfo);
  if (body.warnUsage !== undefined) setWarnUsage(body.warnUsage);
  if (body.warnDays !== undefined) setWarnDays(body.warnDays);
  setExcludedConfigKeys(body.excluded);
  res.json({ success: true });
});

// Chain Configs (share links the connection passes through after SOLO). GET returns every one, oldest first,
// with its link text, so the dashboard can list and edit them.
app.get('/panel/chain-configs', requireAuth, (req, res) => {
  res.json({ configs: chainStore.list() });
});

// Add a Chain Config. JSON body: { name, source, _csrf }. The link is validated by the parser inside
// chainStore.add(); a bad link or name gives 400 with { error: <code>, message: <English text> }, and nothing is saved.
app.post('/panel/chain-configs', requireAuth, requireCsrf, (req, res) => {
  const body = req.body || {};
  if (typeof body.source !== 'string' || (body.name !== undefined && typeof body.name !== 'string')) {
    return res.status(400).json({ error: 'invalid' });
  }
  try {
    res.json({ config: chainStore.add({ name: body.name, source: body.source }) });
  } catch (err) {
    if (err instanceof ChainLinkError) return res.status(400).json({ error: err.code, message: err.message });
    throw err;
  }
});

// Edit a Chain Config. JSON body: { name?, source?, _csrf }; a field that is left out keeps its value, and at least
// one of them is required. Answers { config }, 404 { error: 'not_found' } for an unknown id, or the same 400 errors as add.
app.post('/panel/chain-configs/:id/edit', requireAuth, requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  const body = req.body || {};
  const nameOk = body.name === undefined || typeof body.name === 'string';
  const sourceOk = body.source === undefined || typeof body.source === 'string';
  if (!Number.isInteger(id) || id < 1 || !nameOk || !sourceOk || (body.name === undefined && body.source === undefined)) {
    return res.status(400).json({ error: 'invalid' });
  }
  try {
    const config = chainStore.edit(id, { name: body.name, source: body.source });
    if (!config) return res.status(404).json({ error: 'not_found' });
    res.json({ config });
  } catch (err) {
    if (err instanceof ChainLinkError) return res.status(400).json({ error: err.code, message: err.message });
    throw err;
  }
});

// Delete a Chain Config. JSON body: { _csrf }. Answers { success: true }, 400 { error: 'invalid' } for a bad id,
// or 404 { error: 'not_found' } for an unknown id.
app.post('/panel/chain-configs/:id/delete', requireAuth, requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'invalid' });
  if (!chainStore.remove(id)) return res.status(404).json({ error: 'not_found' });
  res.json({ success: true });
});

// Turn a Chain Config on or off. JSON body: { enabled: true|false, _csrf }. Answers { config }, 400 { error: 'invalid' }
// for a bad id or a non-boolean `enabled`, or 404 { error: 'not_found' } for an unknown id.
app.post('/panel/chain-configs/:id/enabled', requireAuth, requireCsrf, (req, res) => {
  const id = Number(req.params.id);
  const body = req.body || {};
  if (!Number.isInteger(id) || id < 1 || typeof body.enabled !== 'boolean') return res.status(400).json({ error: 'invalid' });
  const config = chainStore.setEnabled(id, body.enabled);
  if (!config) return res.status(404).json({ error: 'not_found' });
  res.json({ config });
});

// Backup export: the sections of src/backup/registry.js in one JSON file, sent as a download. `?sections=a,b` picks
// a subset by section id (all sections without it); an empty list, a repeated parameter or an unknown id gives
// 400 { error: 'invalid_sections' } and no file. The file holds secrets (admin password hash, Telegram secret,
// endpoint credentials), so it is never cached.
app.get('/panel/backup/export', requireAuth, (req, res) => {
  let chosen = BACKUP_SECTIONS;
  if (req.query.sections !== undefined) {
    const ids = typeof req.query.sections === 'string' ? req.query.sections.split(',').map((id) => id.trim()) : [];
    chosen = BACKUP_SECTIONS.filter((section) => ids.includes(section.id));
    if (ids.length === 0 || !ids.every((id) => BACKUP_SECTIONS.some((section) => section.id === id))) {
      return res.status(400).json({ error: 'invalid_sections' });
    }
  }
  const sections = {};
  for (const section of chosen) sections[section.id] = section.export();
  const envelope = buildEnvelope(sections);
  const stamp = envelope.createdAtIso.slice(0, 19).replace(/:/g, '-');
  const scope = chosen.length === BACKUP_SECTIONS.length ? '' : `${chosen.map((section) => section.id).join('-')}-`;
  res.set('Cache-Control', 'no-store');
  res.set('Content-Disposition', `attachment; filename="solo-panel-backup-${scope}${stamp}.json"`);
  res.type('application/json').send(JSON.stringify(envelope, null, 2));
});

// Backup restore. JSON body: { backup: <text of the backup file>, sections: [<section id>, ...], _csrf }. `sections`
// picks what to restore and may be left out (every known section in the file). Everything chosen is validated before
// anything is written, and a failure changes nothing (src/backup/restore.js).
// Answers { success: true, restoredSectionIds, ignoredSectionIds, coresReloaded }, or an error body { error, sectionId? }:
// 400 for a bad body (invalid), a bad file or choice (invalid_backup, backup_too_large, invalid_format_version,
// unsupported_format_version, no_known_sections, invalid_sections) or a section that fails its checks (invalid_section,
// invalid_item, invalid_value, duplicate, with the sectionId); 500 restore_failed.
// The body holds the whole backup file as text, so it is parsed here with a larger limit (escaping makes the JSON
// text longer than the file), and only after the login check.
app.post('/panel/backup/restore', requireAuth, express.json({ limit: MAX_BACKUP_CHARS * 4 }), requireCsrf, async (req, res) => {
  const body = req.body || {};
  if (typeof body.backup !== 'string' || (body.sections !== undefined && !Array.isArray(body.sections))) {
    return res.status(400).json({ error: 'invalid' });
  }
  try {
    const { ok, ...result } = await restoreBackup(body.backup, body.sections);
    if (ok) return res.json({ success: true, ...result });
    res.status(result.error === 'restore_failed' ? 500 : 400).json(result);
  } catch (err) {
    console.error('[backup] restore crashed:', err);
    res.status(500).json({ error: 'restore_failed' });
  }
});

// Zeroes out the tracked usage total (up_bytes/down_bytes across every
// inbound) -- the dashboard's Usage limit (GB) reset icon. Leaves the
// admin's usage-limit-GB setting and the days-left countdown untouched.
app.post('/panel/settings/usage/reset', requireAuth, requireCsrf, async (req, res) => {
  inbounds.resetUsage();
  await limitEnforcer.enforceNow(); // a usage-exhausted subscription starts serving again
  res.redirect('/panel');
});

// Gives every endpoint a new path and new credentials, and a new subscription token (the dashboard's Regenerate UUID
// button). Old links, saved client configs and the old subscription URL stop working; clients must add the new
// subscription URL. Cores are reloaded BEFORE responding so the redirect lands on an up-to-date dashboard.
app.post('/panel/settings/regenerate', requireAuth, requireCsrf, async (req, res) => {
  inbounds.rotateCredentials();
  await inbounds.reloadCores();
  res.redirect('/panel');
});

// ----- Telegram proxy admin page (merged SOLO Proxy) -----

// Stores a one-time message shown on the next render of the page.
function tgFlash(req, type, message) {
  req.session.tgFlash = { type, message };
}

// The flag images of the clients' countries as data URIs, keyed by lower-case country code, so the page needs no image
// request. Codes in `have` (already on the page) are left out. A flag that is not in memory yet is loaded in the
// background (telproxy/flags.js) and comes with a later refresh; a client without a flag shows no image.
function flagsFor(clients, have) {
  const flags = {};
  for (const client of clients) {
    if (!client.country) continue;
    const code = String(client.country).toLowerCase();
    if (have.includes(code) || flags[code]) continue;
    const uri = flagDataUri(code);
    if (uri) flags[code] = uri;
  }
  return flags;
}

app.get('/panel/telproxy', requireAuth, (req, res) => {
  const flash = req.session.tgFlash || null;
  delete req.session.tgFlash;
  const usage = tgStats.snapshot();
  res.render('telproxy', {
    csrfToken: getOrCreateCsrfToken(req),
    flash,
    settings: tgSettings.getSettings(),
    modes: TG_MODES,
    labels: TG_MODE_LABELS,
    hints: TG_MODE_HINTS,
    active: describeTgProxy(req.hostname),
    usage,
    // Flags of the clients' countries and the current log text, so the page shows both at once.
    flags: flagsFor(usage.clients, []),
    logText: logs.getText(''),
    formatBytes,
    qrIconSvg: QR_ICON_SVG,
  });
});

// Live usage for the Telegram Proxy page (its script polls this every few seconds). The same numbers as the page,
// already formatted (bytes, digits of the page language, translated connection counts), so the script adds no
// formatting of its own. `country` is the two-letter code or null. `flags` holds the flag images (data URIs) of the
// countries the page does not have yet; the page names the ones it has in `?have=de,nl`.
app.get('/panel/telproxy/api/stats', requireAuth, (req, res) => {
  const usage = tgStats.snapshot();
  const have = typeof req.query.have === 'string' ? req.query.have.toLowerCase().split(',') : [];
  const view = (entry) => ({
    up: req.d(formatBytes(entry.up)),
    down: req.d(formatBytes(entry.down)),
    connections: req.t('telproxy.connections', { count: req.d(entry.connections) }),
  });
  const modes = {};
  for (const mode of TG_MODES) modes[mode] = view(usage.modes[mode]);
  res.set('Cache-Control', 'no-store');
  res.json({
    live: req.t('telproxy.connectedNow', { count: req.d(usage.live) }),
    modes,
    total: view(usage.total),
    clients: usage.clients.map((client) => ({ ip: client.ip, country: client.country, ...view(client) })),
    flags: flagsFor(usage.clients, have),
  });
});

// The server log shown on the Telegram Proxy page, as plain text, oldest first (UTC). `?source=telegram|xray|panel`
// keeps only the lines of that source; anything else gives every line.
app.get('/panel/telproxy/api/logs', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('text/plain').send(logs.getText(typeof req.query.source === 'string' ? req.query.source : ''));
});

// Active protocol. Applying a protocol always turns the proxy on.
app.post('/panel/telproxy/mode', requireAuth, requireCsrf, (req, res) => {
  if (!TG_MODES.includes(req.body.mode)) {
    tgFlash(req, 'error', req.t('telproxy.flash.unknownMode'));
    return res.redirect('/panel/telproxy');
  }
  tgSettings.setMode(req.body.mode);
  tgSettings.setEnabled(true);
  tgRuntime.restart();
  tgFlash(req, 'success', req.t('telproxy.flash.applied'));
  res.redirect('/panel/telproxy');
});

// The restart drops every live connection, so none made with the old value lingers.
app.post('/panel/telproxy/secret', requireAuth, requireCsrf, (req, res) => {
  try {
    if (req.body.action === 'regenerate') tgSettings.regenerateSecret();
    else tgSettings.setSecret(req.body.secret);
  } catch {
    tgFlash(req, 'error', req.t('telproxy.flash.secretInvalid'));
    return res.redirect('/panel/telproxy');
  }
  tgRuntime.restart();
  tgFlash(req, 'success', req.t('telproxy.flash.secretUpdated'));
  res.redirect('/panel/telproxy');
});

app.post('/panel/telproxy/credentials', requireAuth, requireCsrf, (req, res) => {
  try {
    if (req.body.action === 'regenerate') tgSettings.regenerateCredentials();
    else tgSettings.setCredentials(String(req.body.user || ''), String(req.body.pass || ''));
  } catch {
    tgFlash(req, 'error', req.t('telproxy.flash.credsInvalid'));
    return res.redirect('/panel/telproxy');
  }
  tgRuntime.restart();
  tgFlash(req, 'success', req.t('telproxy.flash.credsUpdated'));
  res.redirect('/panel/telproxy');
});

server.listen(PORT, HOST, () => {
  console.log(`SOLO Panel listening on http://${HOST}:${PORT}`);
  // Boot diagnostic: the raw port variables, so a port mismatch is visible in the deploy log.
  const rawEnv = (name) => (process.env[name] === undefined ? 'unset' : JSON.stringify(process.env[name]));
  console.log(`Port diagnostic: PORT=${rawEnv('PORT')} RAILWAY_TCP_APPLICATION_PORT=${rawEnv('RAILWAY_TCP_APPLICATION_PORT')} RAILWAY_TCP_PROXY_DOMAIN=${rawEnv('RAILWAY_TCP_PROXY_DOMAIN')} RAILWAY_TCP_PROXY_PORT=${rawEnv('RAILWAY_TCP_PROXY_PORT')} PROXY_PORT=${rawEnv('PROXY_PORT')} HTTP_PORT=${HTTP_PORT} TCP_EXTRA_PORT=${TCP_EXTRA_PORT === null ? 'none' : TCP_EXTRA_PORT}`);
  const tcpAppPort = Number(process.env.RAILWAY_TCP_APPLICATION_PORT);
  if (tcpAppPort && tcpAppPort !== PORT) {
    console.warn(`Warning: the TCP Proxy application port ${tcpAppPort} differs from the panel port ${PORT}. The panel listens on both; the domain's target port in Railway must be ${PORT}.`);
  }
});

// The Railway TCP Proxy application port, when it differs from PORT, accepts the same connections.
const tgExtraListener = TCP_EXTRA_PORT ? mux.listenExtra(TCP_EXTRA_PORT, HOST, tgTcp, toHttp) : null;

// Remove leftover inbound rows from a core that no longer exists,
// then seed the fixed set of auto-generated inbounds (no-op after
// first boot), then start every registered core.
inbounds.pruneOrphanedCoreRows();
inbounds.ensureGeneratedInbounds();
inbounds.reloadCores().catch((err) => {
  console.error('Failed to start cores on boot:', err.message);
});

// Periodically pull per-client traffic counters from every core's Stats API.
statsPoller.start();

// Periodically check every generated endpoint's reachability.
healthMonitor.start();

// Stops all cores when the usage/time limit is reached; restarts them when lifted.
limitEnforcer.start();

// Flushes the Telegram proxy usage counters to the database every 30s.
tgStats.start();
// Loads the flags of the stored clients' countries into memory now, so the Telegram Proxy page shows them at once.
for (const client of tgStats.snapshot().clients) {
  if (client.country) prefetchFlag(client.country);
}

// Switches on the Telegram TCP modes (MTProto / SOCKS5) if one is selected.
tgRuntime.apply();

async function shutdown() {
  console.log('Shutting down: stopping all cores...');
  statsPoller.stop();
  healthMonitor.stop();
  limitEnforcer.stop();
  tgStats.stop(); // final flush of the Telegram proxy usage counters
  tgRuntime.stop(); // drops every TCP-mode connection and relay session
  if (tgExtraListener) tgExtraListener.close();
  await Promise.all(listCores().map((core) => core.stop()));
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
