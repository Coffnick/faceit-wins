'use strict';

const os = require('os');
const fs = require('fs');
const http = require('http');
const path = require('path');

const { FaceitClient, FaceitError } = require('./src/faceit');
const { resolveWindow, summarize } = require('./src/challenge');
const { demoData } = require('./src/demo');
const { Store } = require('./src/store');
const { startTunnel } = require('./src/tunnel');
const auth = require('./src/auth');

const config = loadConfig();
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const HOST = process.env.HOST || config.HOST || '0.0.0.0';
const WANT_EXPOSE = process.argv.includes('--expose') || process.env.EXPOSE === '1';
const COOKIE_NAME = 'fc';
const LIVE_REFRESH_MS = Math.max(10, Number(config.REFRESH_SECONDS) || 30) * 1000;
const DEMO_REFRESH_MS = 5000;

const store = new Store(path.join(DATA_DIR, 'store.json'));
if (config.FACEIT_API_KEY && store.credentials().apiKey !== config.FACEIT_API_KEY) {
  store.setCredentials({ apiKey: config.FACEIT_API_KEY });
}

const desks = new Map();
const playerCache = new Map();
const matchDetailsCache = new Map();
const statsCache = new Map();
const STATS_TTL_MS = 90_000;
const eloAtWindowStart = new Map();
const sseClients = new Set();
let refreshTimer = null;
let publicOrigin = null;
let tunnelHandle = null;
let tunnelError = null;
let tunnelBusy = false;

function apiKey() {
  return (store.credentials().apiKey || config.FACEIT_API_KEY || '').trim();
}

function dataClient() {
  const key = apiKey();
  return key ? new FaceitClient({ apiKey: key }) : null;
}

function deskOf(slug) {
  const id = slug || '_demo';
  if (!desks.has(id)) {
    desks.set(id, {
      slug: id,
      status: 'loading',
      mode: 'demo',
      progress: null,
      error: null,
      lastSuccessAt: null,
    });
  }
  return desks.get(id);
}

function runtime() {
  const savedCreds = store.credentials();
  const savedChallenge = store.challenge();
  const session = store.session();
  const apiKey = (savedCreds.apiKey || config.FACEIT_API_KEY || '').trim();
  const clientId = (savedCreds.clientId || config.FACEIT_CLIENT_ID || '').trim();
  const clientSecret = (savedCreds.clientSecret || config.FACEIT_CLIENT_SECRET || '').trim();

  return {
    ...config,
    ...savedChallenge,
    FACEIT_API_KEY: apiKey,
    FACEIT_CLIENT_ID: clientId,
    FACEIT_CLIENT_SECRET: clientSecret,
    NICKNAME: session?.nickname || savedChallenge.NICKNAME || config.NICKNAME,
    GAME: savedChallenge.GAME || config.GAME,
    GOAL_WINS: savedChallenge.GOAL_WINS ?? config.GOAL_WINS,
    TITLE: savedChallenge.TITLE || config.TITLE,
    CHALLENGE_START:
      savedChallenge.CHALLENGE_START !== undefined ? savedChallenge.CHALLENGE_START : config.CHALLENGE_START,
    session,
    apiKey,
    clientId,
    clientSecret,
  };
}

function lanIPv4() {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      const v4 = net.family === 'IPv4' || net.family === 4;
      if (v4 && !net.internal) addresses.push(net.address);
    }
  }
  return addresses;
}

function obsOrigin() {
  const ip = lanIPv4()[0];
  return ip ? `http://${ip}:${config.PORT}` : `http://127.0.0.1:${config.PORT}`;
}

function oauthRedirectUri() {
  return (config.OAUTH_REDIRECT_URI || '').trim() || `http://127.0.0.1:${config.PORT}/auth/callback`;
}

function overlayPublicOrigin() {
  return publicOrigin || obsOrigin();
}

function isBrowserOnServer(req) {
  const host = String(req.headers.host || '').split(':')[0].toLowerCase();
  return host === '127.0.0.1' || host === 'localhost';
}

function beginTunnel() {
  if (tunnelHandle || tunnelBusy) return;
  tunnelBusy = true;
  tunnelError = null;
  Promise.resolve(
    startTunnel({
      port: config.PORT,
      authtoken: config.NGROK_AUTHTOKEN || process.env.NGROK_AUTHTOKEN || '',
      onUrl(url) {
        publicOrigin = url;
        tunnelBusy = false;
        console.log(`  Публичный пульт:    ${url}/`);
        console.log(`  Публичный OBS:      ${url}/overlay.html`);
        broadcast('_demo');
        for (const row of store.listStreamers()) broadcast(row.slug);
      },
      onLog(line) {
        if (!line) return;
        const clipped = line.length > 220 ? `${line.slice(0, 220)}…` : line;
        console.log(`  ${clipped}`);
      },
      onExit(error) {
        tunnelHandle = null;
        tunnelBusy = false;
        publicOrigin = null;
        tunnelError = error.message;
        console.error(`[tunnel] ${error.message}`);
        broadcast('_demo');
        for (const row of store.listStreamers()) broadcast(row.slug);
      },
    }),
  )
    .then((handle) => {
      if (handle) tunnelHandle = handle;
    })
    .catch((error) => {
      tunnelHandle = null;
      tunnelBusy = false;
      tunnelError = error.message;
      console.error(`[tunnel] ${error.message}`);
    });
}

function liveEnabled() {
  return Boolean(apiKey());
}

function refreshDelay() {
  return liveEnabled() && store.listStreamers().length > 0 ? LIVE_REFRESH_MS : DEMO_REFRESH_MS;
}

async function refresh() {
  const client = dataClient();
  const streamers = store.listStreamers();

  if (!client || streamers.length === 0) {
    await refreshDesk('_demo', null, null);
    return;
  }

  await refreshDesk('_demo', null, null);
  for (const row of streamers) {
    await refreshDesk(row.slug, row, client);
  }
}

async function refreshDesk(slug, row, client) {
  const nowMs = Date.now();
  const desk = deskOf(slug);
  const rt = rowToRuntime(row);

  try {
    const window = resolveWindow(rt, nowMs);
    const { player, matches, career: bundledCareer } =
      client && row ? await fetchLive(row, client, window) : demoData(rt, window, nowMs);

    const progress = summarize({ matches, config: rt, window, player, nowMs });
    progress.mode = client && row ? 'live' : 'demo';
    progress.title = rt.TITLE;
    progress.slug = slug;
    progress.eloDelta = trackElo(`${slug}:${window.startMs}`, player?.elo ?? null);
    progress.career =
      bundledCareer ||
      (client && player?.id ? await playerCareer(client, player.id, row.game) : null);

    desk.progress = progress;
    desk.mode = progress.mode;
    desk.status = 'ok';
    desk.error = null;
    desk.lastSuccessAt = nowMs;

    if (progress.lastMatch && client) {
      matchDetails(progress.lastMatch).then((details) => {
        if (!desk.progress?.lastMatch || desk.progress.lastMatch.matchId !== progress.lastMatch.matchId) return;
        desk.progress.lastMatch = { ...desk.progress.lastMatch, ...details };
        broadcast(slug);
      });
    }
  } catch (error) {
    desk.status = 'error';
    desk.error = {
      message: error instanceof FaceitError ? error.message : `Ошибка: ${error.message}`,
      hint: error instanceof FaceitError ? error.hint : 'Проверь ник и игру на пульте.',
      at: nowMs,
    };
    console.error(`[faceit ${slug}] ${desk.error.message}`);
  }

  broadcast(slug);
}

function rowToRuntime(row) {
  return {
    ...config,
    NICKNAME: row?.nickname || config.NICKNAME,
    GAME: row?.game || config.GAME,
    GOAL_WINS: row?.goalWins ?? config.GOAL_WINS,
    TITLE: row?.title || config.TITLE,
    CHALLENGE_START: row?.challengeStart !== undefined ? row.challengeStart : config.CHALLENGE_START,
    ACCENT_COLOR: row?.accent || config.ACCENT_COLOR,
    LOSS_COLOR: row?.loss || config.LOSS_COLOR,
    SCALE: row?.scale ?? config.SCALE,
    SHOW_ELO: row?.showElo !== false,
    SHOW_LOSS_PIPS: row?.showSeries !== false,
  };
}

async function fetchLive(row, client, window) {
  const cacheKey = `${row.playerId || row.nickname}::${row.game}`;
  let player = playerCache.get(cacheKey);
  try {
    player = row.playerId
      ? await client.getPlayerById(row.playerId, row.game)
      : await client.getPlayerByNickname(row.nickname, row.game);
    playerCache.set(cacheKey, player);
  } catch (error) {
    if (!player) throw error;
  }

  const fromSec = Math.floor(window.startMs / 1000);
  const toSec = Math.floor((window.endMs ?? Date.now()) / 1000) + 60;
  const matches = await client.getMatchHistory(player.id, row.game, fromSec, toSec);
  const career = await playerCareer(client, player.id, row.game);
  return { player, matches, career };
}

async function playerCareer(client, playerId, game) {
  const key = `${playerId}::${game}`;
  const hit = statsCache.get(key);
  if (hit && Date.now() - hit.at < STATS_TTL_MS) return hit.value;
  try {
    const value = await client.getPlayerStats(playerId, game);
    statsCache.set(key, { at: Date.now(), value });
    if (statsCache.size > 80) statsCache.delete(statsCache.keys().next().value);
    return value;
  } catch (error) {
    console.error(`[faceit stats] ${error.message}`);
    return hit?.value ?? null;
  }
}

async function matchDetails(match) {
  if (match.map) return { map: match.map, score: match.score };
  const client = dataClient();
  if (!client) return {};
  if (matchDetailsCache.has(match.matchId)) return matchDetailsCache.get(match.matchId);
  try {
    const details = (await client.getMatchDetails(match.matchId)) ?? {};
    matchDetailsCache.set(match.matchId, details);
    if (matchDetailsCache.size > 200) matchDetailsCache.delete(matchDetailsCache.keys().next().value);
    return details;
  } catch {
    return {};
  }
}

function trackElo(key, elo) {
  if (elo === null) return null;
  if (!eloAtWindowStart.has(key)) {
    eloAtWindowStart.set(key, elo);
    if (eloAtWindowStart.size > 80) eloAtWindowStart.delete(eloAtWindowStart.keys().next().value);
  }
  return elo - eloAtWindowStart.get(key);
}

function armRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refresh().finally(armRefresh);
  }, refreshDelay());
  if (refreshTimer.unref) refreshTimer.unref();
}

function kickRefresh() {
  playerCache.clear();
  refresh();
  armRefresh();
}

// --- HTTP --------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  route(req, res, url).catch((error) => {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: error.message });
  });
});

async function route(req, res, url) {
  const slug = url.searchParams.get('u') || url.searchParams.get('slug') || '';

  if (url.pathname === '/api/progress') return sendJson(res, 200, publicPayload(slug));
  if (url.pathname === '/api/settings') return sendJson(res, 200, publicSettings(req));
  if (url.pathname === '/api/me') return sendJson(res, 200, publicMe(req));
  if (url.pathname === '/api/stream') return openStream(req, res, slug);

  if (url.pathname === '/api/claim' && req.method === 'POST') {
    if (!allowSameSite(req, res)) return;
    return handleClaim(req, res);
  }

  if (url.pathname === '/api/desk' && req.method === 'POST') {
    if (!allowSameSite(req, res)) return;
    return handleDesk(req, res);
  }

  if (url.pathname === '/api/refresh' && req.method === 'POST') {
    if (!allowSameSite(req, res)) return;
    const target = slug || (await readJsonBody(req).catch(() => ({}))).slug;
    if (target) {
      const row = store.getStreamer(target);
      refreshDesk(target, row, dataClient());
    } else {
      kickRefresh();
    }
    return sendJson(res, 202, { ok: true });
  }

  if (url.pathname === '/api/setup' && req.method === 'POST') {
    if (!allowAdmin(req, res)) return;
    return handleSetup(req, res);
  }

  if (url.pathname === '/api/expose' && req.method === 'POST') {
    if (!allowAdmin(req, res)) return;
    beginTunnel();
    return sendJson(res, 202, publicNetwork());
  }

  if (url.pathname === '/auth/login') {
    if (!isBrowserOnServer(req)) {
      res.writeHead(302, { Location: `http://127.0.0.1:${config.PORT}/?auth_error=local_only` });
      res.end();
      return;
    }
    return handleLogin(req, res);
  }
  if (url.pathname === '/auth/callback') return handleCallback(req, res, url);
  if (url.pathname === '/auth/logout' && (req.method === 'POST' || req.method === 'GET')) {
    if (!allowAdmin(req, res)) return;
    return handleLogout(req, res);
  }

  return sendStatic(url.pathname, res);
}

function allowAdmin(req, res) {
  if (!isBrowserOnServer(req)) {
    sendJson(res, 403, {
      error: `Настройки сервера только с машины хоста: http://127.0.0.1:${config.PORT}/`,
    });
    return false;
  }
  return true;
}

function allowSameSite(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const host = String(req.headers.host || '');
    if (url.host === host || url.hostname === host.split(':')[0]) return true;
  } catch {
    /* ниже 403 */
  }
  sendJson(res, 403, { error: 'Чужой origin' });
  return false;
}

function isLocalOrigin(origin) {
  try {
    const url = new URL(origin);
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (port !== String(config.PORT)) return false;
    const host = url.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return true;
    return lanIPv4().includes(host);
  } catch {
    return false;
  }
}

async function readJsonBody(req, limit = 32_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Слишком большое тело запроса');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function handleClaim(req, res) {
  const client = dataClient();
  if (!client) {
    sendJson(res, 503, { error: 'Сервер ещё без API-ключа — напиши тому, кто его поднимает.' });
    return;
  }

  const body = await readJsonBody(req);
  const nickname = String(body.nickname || '').trim();
  const game = String(body.game || 'cs2').trim() || 'cs2';
  const goalWins = Math.max(1, Math.round(Number(body.goalWins) || 10));
  if (!nickname) {
    sendJson(res, 400, { error: 'Введи ник FACEIT' });
    return;
  }

  let player;
  try {
    player = await client.getPlayerByNickname(nickname, game);
  } catch (error) {
    sendJson(res, 400, {
      error: error instanceof FaceitError ? error.message : error.message,
      hint: 'Проверь ник и игру (cs2, csgo, dota2…).',
    });
    return;
  }

  let slug = store.slugify(player.nickname);
  const existing = store.findByNickname(player.nickname) || store.getStreamer(slug);
  if (existing && existing.playerId && existing.playerId !== player.id) {
    slug = `${slug}-${String(player.id).slice(0, 8)}`;
  }

  const manageToken = auth.randomToken();
  const row = {
    slug,
    nickname: player.nickname,
    playerId: player.id,
    avatar: player.avatar,
    game,
    goalWins,
    title: String(body.title || config.TITLE || 'CHALLENGE').slice(0, 24),
    challengeStart: body.challengeStart === undefined || body.challengeStart === '' ? null : body.challengeStart,
    accent: config.ACCENT_COLOR,
    loss: config.LOSS_COLOR,
    scale: 1,
    showElo: true,
    showSeries: true,
    manageTokenHash: store.hashToken(manageToken),
    createdAt: existing?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  store.saveStreamer(row);
  await refreshDesk(slug, row, client);
  sendJson(res, 200, {
    ok: true,
    manageToken,
    streamer: store.publicStreamer(row),
    overlayPath: `/overlay.html?u=${encodeURIComponent(slug)}`,
  });
}

async function handleDesk(req, res) {
  const body = await readJsonBody(req);
  const slug = String(body.slug || '').trim();
  const token = String(body.manageToken || req.headers['x-manage-token'] || '').trim();
  const row = store.getStreamer(slug);
  if (!row || !store.tokenMatches(row, token)) {
    sendJson(res, 403, { error: 'Сессия пульта истекла. Подключи ник заново.' });
    return;
  }

  if (body.game) row.game = String(body.game).trim();
  if (body.title) row.title = String(body.title).trim().slice(0, 24);
  if (body.goalWins !== undefined) {
    const goal = Number(body.goalWins);
    if (Number.isFinite(goal) && goal >= 1) row.goalWins = Math.round(goal);
  }
  if (body.challengeStart !== undefined) {
    row.challengeStart = body.challengeStart === '' ? null : body.challengeStart;
  }
  if (body.accent) row.accent = String(body.accent);
  if (body.loss) row.loss = String(body.loss);
  if (body.scale !== undefined) {
    const scale = Number(body.scale);
    if (Number.isFinite(scale)) row.scale = Math.min(2, Math.max(0.6, scale));
  }
  if (body.showElo !== undefined) row.showElo = Boolean(body.showElo);
  if (body.showSeries !== undefined) row.showSeries = Boolean(body.showSeries);
  row.updatedAt = Date.now();
  store.saveStreamer(row);
  await refreshDesk(slug, row, dataClient());
  sendJson(res, 200, { ok: true, streamer: store.publicStreamer(row) });
}

async function handleSetup(req, res) {
  const body = await readJsonBody(req);
  store.setCredentials({
    clientId: body.clientId,
    clientSecret: body.clientSecret,
    apiKey: body.apiKey,
  });
  kickRefresh();
  sendJson(res, 200, { ok: true, ...publicMe(req) });
}

async function handleConnectKey(req, res) {
  const body = await readJsonBody(req);
  const nickname = String(body.nickname || '').trim();
  const apiKey = String(body.apiKey || '').trim();
  const game = String(body.game || runtime().GAME || 'cs2').trim();

  if (!nickname || !apiKey) {
    sendJson(res, 400, { error: 'Нужны ник и Server-side API-ключ' });
    return;
  }

  const client = new FaceitClient({ apiKey });
  let player;
  try {
    player = await client.getPlayerByNickname(nickname, game);
  } catch (error) {
    sendJson(res, 400, {
      error: error instanceof FaceitError ? error.message : error.message,
      hint: error instanceof FaceitError ? error.hint : null,
    });
    return;
  }

  store.setCredentials({ apiKey });
  store.setChallenge({ GAME: game, NICKNAME: player.nickname });
  store.setSession({
    token: auth.randomToken(),
    via: 'key',
    playerId: player.id,
    nickname: player.nickname,
    avatar: player.avatar,
    email: null,
    accessToken: null,
    refreshToken: null,
    tokenExpiresAt: null,
    loggedInAt: Date.now(),
  });

  const session = store.session();
  setSessionCookie(res, session.token);
  kickRefresh();
  sendJson(res, 200, { ok: true, ...publicMe(req) });
}

async function handleChallenge(req, res) {
  const body = await readJsonBody(req);
  const patch = {};
  if (body.game) patch.GAME = String(body.game).trim();
  if (body.title) patch.TITLE = String(body.title).trim();
  if (body.goalWins !== undefined) {
    const goal = Number(body.goalWins);
    if (Number.isFinite(goal) && goal >= 1) patch.GOAL_WINS = Math.round(goal);
  }
  if (body.challengeStart !== undefined) {
    patch.CHALLENGE_START = body.challengeStart === '' ? null : body.challengeStart;
  }
  store.setChallenge(patch);
  kickRefresh();
  sendJson(res, 200, { ok: true, ...publicSettings(req) });
}

function handleLogin(req, res) {
  const rt = runtime();
  if (!rt.clientId || !rt.clientSecret) {
    res.writeHead(302, { Location: '/?auth_error=no_oauth' });
    res.end();
    return;
  }

  const stateToken = auth.randomToken();
  store.putOauthState(stateToken);
  const location = auth.buildAuthorizeUrl({
    clientId: rt.clientId,
    redirectUri: oauthRedirectUri(),
    state: stateToken,
  });
  res.writeHead(302, { Location: location });
  res.end();
}

async function handleCallback(req, res, url) {
  const fail = (code) => {
    res.writeHead(302, { Location: `/?auth_error=${encodeURIComponent(code)}` });
    res.end();
  };

  if (url.searchParams.get('error')) return fail(url.searchParams.get('error'));

  const code = url.searchParams.get('code');
  const stateToken = url.searchParams.get('state');
  if (!code || !stateToken) return fail('missing_code');
  if (!store.consumeOauthState(stateToken)) return fail('bad_state');

  const rt = runtime();
  const uri = oauthRedirectUri();

  try {
    const tokenResponse = await auth.exchangeCode({
      clientId: rt.clientId,
      clientSecret: rt.clientSecret,
      code,
      redirectUri: uri,
    });
    const tokens = auth.tokensFromResponse(tokenResponse);
    const user = await auth.fetchUserinfo(tokens.accessToken);
    if (!user.playerId && !user.nickname) return fail('no_profile');

    const session = {
      token: auth.randomToken(),
      via: 'oauth',
      ...user,
      ...tokens,
      loggedInAt: Date.now(),
    };
    store.setSession(session);
    if (user.nickname) store.setChallenge({ NICKNAME: user.nickname });

    setSessionCookie(res, session.token);
    kickRefresh();
    sendHtml(
      res,
      `<!doctype html><meta charset="utf-8"><title>FACEIT</title>
       <p style="font:15px system-ui;padding:24px">Вход выполнен, можно закрыть окно.</p>
       <script>
         if (window.opener) { window.opener.location.replace('/'); window.close(); }
         else location.replace('/');
       </script>`,
    );
  } catch (error) {
    console.error(`[auth] callback: ${error.message}`);
    fail('token');
  }
}

function handleLogout(req, res) {
  store.clearSession();
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  cachedPlayer = null;
  kickRefresh();
  if (req.headers.accept?.includes('text/html') || req.method === 'GET') {
    res.writeHead(302, { Location: '/' });
    res.end();
    return;
  }
  sendJson(res, 200, { ok: true, ...publicMe(req) });
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${store.sign(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
  );
}

function sessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const signed = cookies[COOKIE_NAME];
  if (!signed) return null;
  const token = store.verify(signed);
  const session = store.session();
  if (!token || !session || session.token !== token) return null;
  return session;
}

function parseCookies(header) {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function sendStatic(pathname, res) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, relative);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено. Оверлей живёт по адресу /overlay.html');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

function openStream(req, res, slug) {
  const id = slug || '_demo';
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  sendEvent(res, publicPayload(id));

  const client = { res, slug: id };
  sseClients.add(client);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
}

function sendEvent(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function broadcast(slug) {
  const id = slug || '_demo';
  const payload = publicPayload(id);
  for (const client of sseClients) {
    if (client.slug !== id) continue;
    try {
      sendEvent(client.res, payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function publicPayload(slug) {
  const id = slug || '_demo';
  const row = store.getStreamer(id);
  const desk = deskOf(id);
  const rt = rowToRuntime(row);
  return {
    status: desk.status,
    mode: desk.mode,
    error: desk.error,
    lastSuccessAt: desk.lastSuccessAt,
    refreshSeconds: refreshDelay() / 1000,
    progress: desk.progress,
    slug: id === '_demo' ? null : id,
    streamer: store.publicStreamer(row),
    network: publicNetwork(),
    ready: Boolean(apiKey()),
    theme: {
      accent: rt.ACCENT_COLOR,
      loss: rt.LOSS_COLOR,
      scale: rt.SCALE,
      showLossPips: rt.SHOW_LOSS_PIPS,
      showElo: rt.SHOW_ELO,
      title: rt.TITLE,
    },
  };
}

function publicAuth() {
  const rt = runtime();
  const session = rt.session;
  return {
    loggedIn: Boolean(session?.nickname || session?.playerId),
    via: session?.via || null,
    nickname: session?.nickname || null,
    avatar: session?.avatar || null,
    playerId: session?.playerId || null,
    oauthReady: Boolean(rt.clientId && rt.clientSecret),
    hasApiKey: Boolean(rt.apiKey),
    apiKeyHint: maskSecret(rt.apiKey),
    clientIdHint: maskSecret(rt.clientId),
    redirectUri: oauthRedirectUri(),
    obsOrigin: overlayPublicOrigin(),
    publicOrigin,
    lanIps: lanIPv4(),
    tunnelBusy,
    tunnelError,
  };
}

function publicNetwork() {
  return {
    publicOrigin,
    obsOrigin: overlayPublicOrigin(),
    lanIps: lanIPv4(),
    tunnelBusy,
    tunnelError,
  };
}

function publicMe(req) {
  return {
    ...publicAuth(),
    cookieOk: Boolean(sessionFromRequest(req)),
  };
}

function publicSettings(req) {
  const rt = runtime();
  return {
    nickname: rt.NICKNAME,
    game: rt.GAME,
    goalWins: rt.GOAL_WINS,
    title: rt.TITLE,
    challengeStart: rt.CHALLENGE_START,
    challengeEnd: rt.CHALLENGE_END,
    competitionFilter: rt.COUNT_ONLY_COMPETITIONS,
    port: rt.PORT,
    refreshSeconds: refreshDelay() / 1000,
    hasApiKey: Boolean(apiKey()),
    auth: publicMe(req),
    obsOrigin: overlayPublicOrigin(),
    publicOrigin,
    lanIps: lanIPv4(),
    bind: HOST,
    tunnelBusy,
    tunnelError,
    ready: Boolean(apiKey()),
    admin: Boolean(req && isBrowserOnServer(req)),
  };
}

function maskSecret(value) {
  const text = String(value || '');
  if (text.length < 8) return text ? 'сохранён' : '';
  return `••••${text.slice(-4)}`;
}

function loadConfig() {
  const base = require('./config');
  const localPath = path.join(__dirname, 'config.local.js');
  if (!fs.existsSync(localPath)) return base;
  console.log('[config] применяю переопределения из config.local.js');
  return { ...base, ...require(localPath) };
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Порт ${config.PORT} занят. Поменяй PORT в config.js или закрой другой процесс.`);
    process.exit(1);
  }
  throw error;
});

server.listen(config.PORT, HOST, () => {
  const local = `http://127.0.0.1:${config.PORT}`;
  const lan = obsOrigin();
  const rt = runtime();
  console.log('');
  console.log('  FACEIT Wins Challenge — сервер оверлея');
  console.log(`  Пульт на этой машине:  ${local}/`);
  console.log(`  Для OBS здесь:         ${local}/overlay.html`);
  if (lan !== local) {
    console.log(`  Для OBS в той же сети: ${lan}/overlay.html`);
  }
  if (WANT_EXPOSE) {
    console.log('  Поднимаю публичный туннель (машины не в одной сети)…');
    beginTunnel();
  } else {
    console.log('  OBS не в локалке? Поставь ngrok и запусти:  npm run start:public');
  }
  console.log('');
  console.log(`  Ключ FACEIT: ${apiKey() ? 'на сервере, стримерам не нужен' : 'НЕ ЗАДАН'}`);
  console.log('  Стример открывает пульт, вводит ник — получает свою ссылку для OBS.');
  console.log('');

  kickRefresh();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (tunnelHandle) tunnelHandle.stop();
    for (const client of sseClients) client.res.end();
    server.close(() => process.exit(0));
  });
}
