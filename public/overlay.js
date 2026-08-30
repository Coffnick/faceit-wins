'use strict';

// Плашка в духе FACEITSync: ник, ELO, W/L за окно стрима, цель по победам.
//   /overlay.html?u=ник&goal=0&elo=0&scale=1.1&alpha=90

const params = new URLSearchParams(location.search);
const deskSlug = params.get('u') || params.get('slug') || '';

function apiUrl(path) {
  const url = new URL(path, location.origin);
  if (deskSlug) url.searchParams.set('u', deskSlug);
  return url.toString();
}

const el = {
  widget: document.getElementById('widget'),
  winPill: document.getElementById('winPill'),
  lossPill: document.getElementById('lossPill'),
  flag: document.getElementById('flag'),
  lvl: document.getElementById('lvl'),
  nick: document.getElementById('nick'),
  seal: document.getElementById('seal'),
  eloNum: document.getElementById('eloNum'),
  eloToday: document.getElementById('eloToday'),
  sheet: document.getElementById('sheet'),
  browserNote: document.getElementById('browserNote'),
};

let lastPayloadAt = 0;
let userScale = 1;
const BASE_W = 540;
const BASE_H = 168;
const LEVEL_COLOR = {
  1: '#dedede',
  2: '#1ce400',
  3: '#1ce400',
  4: '#ffc800',
  5: '#ffc800',
  6: '#ffc800',
  7: '#ffc800',
  8: '#ff6309',
  9: '#ff6309',
  10: '#fe1f00',
};

function overrideFlag(name, fallback) {
  if (!params.has(name)) return fallback;
  return !/^(0|false|no|off)$/i.test(params.get(name));
}

function inBrowserTab() {
  return document.documentElement.classList.contains('browser-tab');
}

function fitToSource() {
  const tab = inBrowserTab();
  const width = tab
    ? el.widget?.clientWidth || Math.min(window.innerWidth - 32, 540)
    : document.documentElement.clientWidth || window.innerWidth || BASE_W;
  const height = tab
    ? Math.max(el.widget?.clientHeight || BASE_H, BASE_H)
    : document.documentElement.clientHeight || window.innerHeight || BASE_H;
  const unit = Math.min(width / BASE_W, height / BASE_H) * userScale;
  document.documentElement.style.setProperty('--u', String(Math.max(0.45, Math.min(2.2, unit))));
  if (el.browserNote) el.browserNote.hidden = !tab;
}

function applyTheme(theme) {
  const accent = params.get('accent') || theme.accent;
  const loss = params.get('loss') || theme.loss;
  userScale = Number(params.get('scale')) || Number(theme.scale) || 1;
  const alphaRaw = params.has('alpha') ? Number(params.get('alpha')) : 90;
  const alpha = Number.isFinite(alphaRaw) ? Math.min(100, Math.max(0, alphaRaw)) / 100 : 0.9;
  if (accent) document.documentElement.style.setProperty('--accent', accent);
  if (loss) document.documentElement.style.setProperty('--loss-deep', loss);
  document.documentElement.style.setProperty('--panel-a', String(alpha));
  fitToSource();
}

function flagEmoji(country) {
  const code = String(country || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...[...code].map((ch) => 127397 + ch.charCodeAt(0)));
}

function formatElo(value) {
  if (value == null) return '—';
  return String(Math.round(Number(value))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function sealSvg(level) {
  const n = Math.max(1, Math.min(10, Math.round(Number(level) || 1)));
  const c = LEVEL_COLOR[n] || LEVEL_COLOR[1];
  return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
    <circle cx="32" cy="32" r="30" fill="#101214" stroke="${c}" stroke-width="2.4"/>
    <path d="M14 40c2-10 8-18 18-22 10 4 16 12 18 22" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round" opacity="0.85"/>
    <path d="M18 44c3-8 7-13 14-16 7 3 11 8 14 16" fill="none" stroke="${c}" stroke-width="1.6" opacity="0.55"/>
    <text x="32" y="38" text-anchor="middle" fill="${c}" font-size="18" font-weight="800"
      font-family="Segoe UI, Inter, sans-serif">${n}</text>
  </svg>`;
}

function renderSheet(progress, showGoal) {
  const cells = [];
  if (showGoal) cells.push({ label: 'GOAL', value: `${progress.wins}/${progress.goal}` });
  cells.push({ label: 'WINS', value: String(progress.wins) });
  cells.push({ label: 'LOSS', value: String(progress.losses) });
  if (progress.winrate != null) cells.push({ label: 'WR', value: `${progress.winrate}%` });
  el.sheet.innerHTML = cells
    .map((cell) => `<div class="cell"><span>${cell.label}</span><b>${cell.value}</b></div>`)
    .join('');
}

function render(payload) {
  lastPayloadAt = Date.now();
  applyTheme(payload.theme ?? {});

  const progress = payload.progress;
  const showElo = overrideFlag('elo', payload.theme?.showElo !== false);
  const showGoal = overrideFlag('goal', true);
  el.widget.dataset.elo = String(showElo);
  el.widget.dataset.goal = String(showGoal);

  if (!progress) {
    el.widget.dataset.state = payload.status === 'error' ? 'error' : 'loading';
    el.nick.textContent = payload.error ? shorten(payload.error.message) : 'подключаюсь…';
    el.seal.innerHTML = sealSvg(1);
    el.sheet.innerHTML = '';
    return;
  }

  el.widget.dataset.state = payload.status === 'error' ? 'stale' : 'ok';
  const nick = params.get('title') || progress.player?.nickname || payload.streamer?.nickname || 'FACEIT';
  el.nick.textContent = nick;
  el.flag.textContent = flagEmoji(progress.player?.country);
  const level = progress.player?.level;
  el.lvl.textContent = level ? `#${level}` : '';
  el.seal.innerHTML = sealSvg(level || 1);

  el.winPill.innerHTML = `<b>${progress.wins}</b>`;
  el.lossPill.innerHTML = `<b>${progress.losses}</b>`;

  if (showElo) {
    el.eloNum.textContent = formatElo(progress.player?.elo);
    const delta = progress.eloDelta;
    el.eloToday.className = 'elo__today';
    if (typeof delta === 'number' && delta !== 0) {
      el.eloToday.classList.add(delta > 0 ? 'up' : 'down');
      el.eloToday.textContent = `${delta > 0 ? '+' : '−'}${Math.abs(delta)} Today`;
    } else {
      el.eloToday.textContent = '0 Today';
    }
  }

  renderSheet(progress, showGoal);
}

function shorten(text, limit = 28) {
  const value = String(text ?? '');
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function connect() {
  const stream = new EventSource(apiUrl('/api/stream'));
  stream.addEventListener('message', (event) => {
    try {
      render(JSON.parse(event.data));
    } catch {
      /* битый кадр */
    }
  });
  stream.addEventListener('error', () => {
    if (Date.now() - lastPayloadAt > 8000) el.widget.dataset.state = 'stale';
    poll({ force: true });
  });
}

async function poll({ force = false } = {}) {
  if (!force && Date.now() - lastPayloadAt < 4000) return;
  try {
    const response = await fetch(apiUrl('/api/progress'), { cache: 'no-store' });
    render(await response.json());
  } catch {
    el.widget.dataset.state = 'stale';
  }
}

applyTheme({});
el.seal.innerHTML = sealSvg(1);
connect();
poll({ force: true });
setInterval(() => poll(), 5000);
fitToSource();
window.addEventListener('resize', fitToSource);
if (window.ResizeObserver) {
  new ResizeObserver(fitToSource).observe(el.widget || document.documentElement);
}
