// Entry point for the SOLO Panel web server. Must listen on 0.0.0.0:$PORT (Railway requirement).
'use strict';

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
const { buildAllClientEntries, buildLinksForInbound, toUri, buildUsageInfoLink, labelForInbound } = require('./xray/links');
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

const { formatBytes, formatGbOrMb, formatUsagePair, QR_ICON_SVG, currentRegion, MS_PER_DAY } = require('./utils');
const { MODE_DIMENSIONS, getModeState, setModeState, isRowEnabled, emptyDimensions, labelForMode, getEnabledAlpnValues, getEnabledFingerprints } = require('./modes');
const { getLimits, setLimits, getUsageSummary, buildUserinfoHeader } = require('./subscriptionLimits');
const { getSimpleRemarks, setSimpleRemarks } = require('./advancedOptions');
const limitEnforcer = require('./limitEnforcer');
const decoy = require('./decoy');
const tgSettings = require('./telproxy/settings');
const tgStats = require('./telproxy/stats');
const tgRuntime = require('./telproxy/runtime');
const tgRelay = require('./telproxy/web/relay');
const { isBridge, sendBridge } = require('./telproxy/web/bridge');
const { HTTP_PORT, TCP_EXTRA_PORT, PATH: TG_PATH, MODES: TG_MODES, MODE_LABELS: TG_MODE_LABELS, MODE_HINTS: TG_MODE_HINTS } = require('./telproxy/config');
const mux = require('./telproxy/mux');
const { describeActive: describeTgProxy } = require('./telproxy/links');

// True for a WebSocket upgrade addressed to the Telegram proxy relay. Never throws:
// a malformed request URL must not crash the process from inside an event handler.
function isTgRelayUpgrade(req) {
  try {
    return tgRelay.isRelayPath(req);
  } catch {
    return false;
  }
}

// Subscription title shown in client apps (Profile-Title): "Solo Panel - <version>".
const SUBSCRIPTION_NAME = `Solo Panel - ${APP_VERSION}`;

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

// Public subscription endpoint. No auth, single URL for everyone: a
// browser (see isBrowserRequest()) gets the HTML panel, every other
// client (v2rayNG, v2rayN, Hiddify, ...) gets the raw base64 URI list.
// `/sub/:subId/raw` below is an explicit-raw alias.
function sendRawSubscription(req, res) {
  // A client app refreshing its subscription is exactly the moment a
  // stuck-protocol restart (see docs/problem.md) is most useful and
  // least disruptive -- rate-limited internally so frequent client
  // polling can't restart cores too often.
  maybeRestartOnSubscriptionFetch();

  // Rows whose mode is currently disabled are left out entirely.
  const enabledRows = inbounds.listInbounds().filter((row) => isRowEnabled(row));
  const entries = buildAllClientEntries(orderInbounds(enabledRows), externalHostFor(req), getEnabledAlpnValues(), getEnabledFingerprints(), getSimpleRemarks());

  // Native time/traffic limits for clients that read it (Hiddify,
  // Happ, NekoBox, v2rayN, etc. all show this in their own UI) --
  // additive to the fake info/warning entries below, which cover
  // clients that don't read response headers.
  const { upload, download } = inbounds.getTrafficBreakdown();
  res.set('Subscription-Userinfo', buildUserinfoHeader({ uploadBytes: upload, downloadBytes: download }));

  // Name shown for the subscription in clients that read this header
  // (Hiddify, Happ, v2rayN, etc.), so it imports as "Solo Panel - <version>".
  res.set('Profile-Title', SUBSCRIPTION_NAME);

  const links = entries.map(toUri);

  // Leading informational entry (non-functional, 127.0.0.1:443) so a
  // client app's server list shows days-left/usage-left directly.
  const usageSummary = getUsageSummary(inbounds.getTotalTrafficBytes());
  const usageInfoLink = buildUsageInfoLink(
    `\ud83d\udcc5 ${usageSummary.unlimitedDays ? 'Unlimited' : `${usageSummary.daysLeft} Days`} | \ud83d\udcca ${usageSummary.unlimitedUsage ? `${formatBytes(usageSummary.usageUsedBytes)} / Unlimited` : formatUsagePair(usageSummary.usageUsedBytes, usageSummary.usageTotalGB)} | Version: ${APP_VERSION}`
  );

  // Extra warning entries, only shown once the limit is actually close:
  // <=10% of the usage cap left, or fewer than 5 days left. Each is its
  // own dummy config entry (same non-functional pattern as usageInfoLink)
  // so it's impossible to miss in a client app's server list.
  const warningLinks = [];
  if (!usageSummary.unlimitedUsage && usageSummary.usagePercentLeft <= 0.1) {
    warningLinks.push(buildUsageInfoLink(`\ud83d\udd34\ud83d\udd34 ${formatGbOrMb(usageSummary.usageLeftBytes)} remaining`));
  }
  if (!usageSummary.unlimitedDays && usageSummary.daysLeft < 5) {
    const dayWord = usageSummary.daysLeft === 1 ? 'day' : 'days';
    warningLinks.push(buildUsageInfoLink(`\ud83d\udd34\ud83d\udd34 ${usageSummary.daysLeft} ${dayWord} left`));
  }

  res.type('text/plain').send(Buffer.from([usageInfoLink, ...warningLinks, ...links].join('\n')).toString('base64'));
}

function sendSubscriptionPanel(req, res, subId) {
  const externalHost = externalHostFor(req);
  const health = getAllHealth();
  // Same mode filtering as the raw feed above.
  const enabledRows = inbounds.listInbounds().filter((row) => isRowEnabled(row));
  const orderedRows = orderInbounds(enabledRows);
  const alpnValues = getEnabledAlpnValues();
  const fingerprints = getEnabledFingerprints();
  const endpoints = orderedRows.map((row) => {
    const links = buildLinksForInbound({ inbound: row, externalHost, alpnValues, fingerprints });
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
    daysLeftText: usageSummary.unlimitedDays ? 'Unlimited' : `${usageSummary.daysLeft} Days`,
    usageLeftText: usageSummary.unlimitedUsage ? `${formatBytes(usageSummary.usageUsedBytes)} / Unlimited` : formatUsagePair(usageSummary.usageUsedBytes, usageSummary.usageTotalGB),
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
    return res.render('login', { error: 'Invalid password.', csrfToken: getOrCreateCsrfToken(req) });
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
    simpleRemarks: getSimpleRemarks(),
    daysLeftText: usageSummary.unlimitedDays ? 'Unlimited' : `${usageSummary.daysLeft} Days`,
    usageLeftText: usageSummary.unlimitedUsage ? `${formatBytes(usageSummary.usageUsedBytes)} / Unlimited` : formatBytes(usageSummary.usageLeftBytes),
    dataDirWarning,
  });
});

// Combined mode toggles + time/usage limits, saved together. Cores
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
  setSimpleRemarks(req.body.simple_remarks === 'on');

  if (modesChanged) {
    await inbounds.reloadCores(); // only restart cores when a mode actually changed
  }

  // New limits may have just been reached or lifted: stop/start cores now.
  await limitEnforcer.enforceNow();

  res.redirect('/panel');
});

// Zeroes out the tracked usage total (up_bytes/down_bytes across every
// inbound) -- the dashboard's Usage limit (GB) reset icon. Leaves the
// admin's usage-limit-GB setting and the days-left countdown untouched.
app.post('/panel/settings/usage/reset', requireAuth, requireCsrf, async (req, res) => {
  inbounds.resetUsage();
  await limitEnforcer.enforceNow(); // a usage-exhausted subscription starts serving again
  res.redirect('/panel');
});

// Replaces every endpoint's path and credentials (the dashboard's Rotate
// links button). Old links stop working; clients must refresh the
// subscription. Cores are reloaded BEFORE responding so the redirect
// lands on an up-to-date dashboard.
app.post('/panel/settings/rotate', requireAuth, requireCsrf, async (req, res) => {
  inbounds.rotateCredentials();
  await inbounds.reloadCores();
  res.redirect('/panel');
});

// ----- Telegram proxy admin page (merged SOLO Proxy) -----

// Stores a one-time message shown on the next render of the page.
function tgFlash(req, type, message) {
  req.session.tgFlash = { type, message };
}

app.get('/panel/telproxy', requireAuth, (req, res) => {
  const flash = req.session.tgFlash || null;
  delete req.session.tgFlash;
  res.render('telproxy', {
    csrfToken: getOrCreateCsrfToken(req),
    flash,
    settings: tgSettings.getSettings(),
    modes: TG_MODES,
    labels: TG_MODE_LABELS,
    hints: TG_MODE_HINTS,
    active: describeTgProxy(req.hostname),
    usage: tgStats.snapshot(),
    formatBytes,
    qrIconSvg: QR_ICON_SVG,
  });
});

// Active protocol. Applying a protocol always turns the proxy on.
app.post('/panel/telproxy/mode', requireAuth, requireCsrf, (req, res) => {
  if (!TG_MODES.includes(req.body.mode)) {
    tgFlash(req, 'error', 'Unknown protocol.');
    return res.redirect('/panel/telproxy');
  }
  tgSettings.setMode(req.body.mode);
  tgSettings.setEnabled(true);
  tgRuntime.restart();
  tgFlash(req, 'success', 'Proxy settings applied.');
  res.redirect('/panel/telproxy');
});

// The restart drops every live connection, so none made with the old value lingers.
app.post('/panel/telproxy/secret', requireAuth, requireCsrf, (req, res) => {
  try {
    if (req.body.action === 'regenerate') tgSettings.regenerateSecret();
    else tgSettings.setSecret(req.body.secret);
  } catch {
    tgFlash(req, 'error', 'The secret must be exactly 32 hexadecimal characters (0-9, a-f).');
    return res.redirect('/panel/telproxy');
  }
  tgRuntime.restart();
  tgFlash(req, 'success', 'Secret updated. Old links no longer work.');
  res.redirect('/panel/telproxy');
});

app.post('/panel/telproxy/credentials', requireAuth, requireCsrf, (req, res) => {
  try {
    if (req.body.action === 'regenerate') tgSettings.regenerateCredentials();
    else tgSettings.setCredentials(String(req.body.user || ''), String(req.body.pass || ''));
  } catch {
    tgFlash(req, 'error', 'Username and password: 1-64 characters from A-Z a-z 0-9 . _ ~ -');
    return res.redirect('/panel/telproxy');
  }
  tgRuntime.restart();
  tgFlash(req, 'success', 'Username and password updated.');
  res.redirect('/panel/telproxy');
});

server.listen(PORT, HOST, () => {
  console.log(`SOLO Panel listening on http://${HOST}:${PORT}`);
  // Boot diagnostic: the raw port variables, so a port mismatch is visible in the deploy log.
  const rawEnv = (name) => (process.env[name] === undefined ? 'unset' : JSON.stringify(process.env[name]));
  console.log(`Port diagnostic: PORT=${rawEnv('PORT')} RAILWAY_TCP_APPLICATION_PORT=${rawEnv('RAILWAY_TCP_APPLICATION_PORT')} PROXY_PORT=${rawEnv('PROXY_PORT')} HTTP_PORT=${HTTP_PORT} TCP_EXTRA_PORT=${TCP_EXTRA_PORT === null ? 'none' : TCP_EXTRA_PORT}`);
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
