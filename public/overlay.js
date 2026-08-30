'use strict';

// Оверлей ничего не знает про API-ключ: он только слушает локальный сервер.
// Внешний вид можно править прямо в URL Browser Source, без перезапуска сервера:
//   /overlay.html?scale=1.2&accent=%2300e5ff&title=DAILY%20GRIND&compact=1&elo=0&rotate=15
//   rotate=0 — только кадр испытания; по умолчанию 15 сек чередуется со статой FACEIT.

const params = new URLSearchParams(location.search);
const deskSlug = params.get('u') || params.get('slug') || '';

function apiUrl(path) {
  const url = new URL(path, location.origin);
  if (deskSlug) url.searchParams.set('u', deskSlug);
  return url.toString();
}

const el = {
  widget: document.getElementById('widget'),
  dot: document.getElementById('dot'),
  title: document.getElementById('title'),
  goalLabel: document.getElementById('goalLabel'),
  elo: document.getElementById('elo'),
  wins: document.getElementById('wins'),
  goal: document.getElementById('goal'),
  winCount: document.getElementById('winCount'),
  lossCount: document.getElementById('lossCount'),
  winrate: document.getElementById('winrate'),
  note: document.getElementById('note'),
  pips: document.getElementById('pips'),
  series: document.getElementById('series'),
  browserNote: document.getElementById('browserNote'),
  careerGrid: document.getElementById('careerGrid'),
  careerNick: document.getElementById('careerNick'),
  careerElo: document.getElementById('careerElo'),
  pager: document.getElementById('pager'),
  tick: document.getElementById('tick'),
};

let previousWins = null;
let lastPayloadAt = 0;
let userScale = 1;

const BASE_W = 520;
const BASE_H = 160;
const CAREER_FIELDS = [
  { key: 'kd', label: 'K/D', digits: 2 },
  { key: 'winrate', label: 'WR', suffix: '%' },
  { key: 'adr', label: 'ADR' },
  { key: 'hs', label: 'HS', suffix: '%' },
  { key: 'matches', label: 'матчи' },
];

const rotateSec = params.has('rotate') ? Number(params.get('rotate')) : 15;
const rotateMs = Number.isFinite(rotateSec) && rotateSec > 0 ? rotateSec * 1000 : 0;
let rotateTimer = null;

function overrideFlag(name, fallback) {
  if (!params.has(name)) return fallback;
  return !/^(0|false|no|off)$/i.test(params.get(name));
}

function inBrowserTab() {
  return document.documentElement.classList.contains('browser-tab');
}

/** Шрифты в реальных пикселях окна OBS, без transform: scale — иначе мыло. */
function fitToSource() {
  const tab = inBrowserTab();
  const width = tab
    ? el.widget?.clientWidth || Math.min(window.innerWidth - 32, 960)
    : document.documentElement.clientWidth || window.innerWidth || BASE_W;
  const height = tab
    ? el.widget?.clientHeight || 280
    : document.documentElement.clientHeight || window.innerHeight || BASE_H;
  const unit = Math.min(width / BASE_W, height / BASE_H) * userScale;
  document.documentElement.style.setProperty('--u', String(Math.max(0.35, unit)));

  if (el.browserNote) el.browserNote.hidden = !tab;

  if (!params.has('compact') && el.widget) {
    el.widget.dataset.compact = String(height < 132 || width < 340);
  }
}

function applyTheme(theme) {
  const accent = params.get('accent') || theme.accent;
  const loss = params.get('loss') || theme.loss;
  userScale = Number(params.get('scale')) || Number(theme.scale) || 1;

  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--loss', loss);
  fitToSource();

  if (params.has('compact')) {
    el.widget.dataset.compact = String(overrideFlag('compact', false));
  }
  el.title.textContent = params.get('title') ?? theme.title ?? 'CHALLENGE';
}

function render(payload) {
  lastPayloadAt = Date.now();
  applyTheme(payload.theme ?? {});

  const progress = payload.progress;
  const showElo = overrideFlag('elo', payload.theme?.showElo !== false);
  const showSeries = overrideFlag('series', payload.theme?.showLossPips !== false);

  if (!progress) {
    el.widget.dataset.state = payload.status === 'error' ? 'error' : 'loading';
    el.note.textContent = payload.error ? shorten(payload.error.message) : 'подключаюсь…';
    return;
  }

  el.widget.dataset.state = payload.status === 'error' ? 'stale' : 'ok';
  el.widget.dataset.done = String(progress.completed);
  el.dot.title = payload.error ? `${payload.error.message}` : '';

  el.wins.textContent = String(progress.wins);
  el.goal.textContent = String(progress.goal);
  el.goalLabel.textContent = progress.completed
    ? '· выполнено'
    : `· осталось ${progress.remaining}`;
  el.winCount.textContent = String(progress.wins);
  el.lossCount.textContent = String(progress.losses);
  el.winrate.textContent = progress.winrate === null ? 'нет матчей' : `${progress.winrate}% WR`;

  renderElo(progress, showElo);
  renderPips(progress);
  renderSeries(progress, showSeries);
  renderCareer(progress);
  ensureRotate(progress);
  el.note.textContent = noteFor(payload, progress);

  previousWins = progress.wins;
}

function renderElo(progress, showElo) {
  const elo = progress.player?.elo ?? null;
  if (!showElo || elo === null) {
    el.elo.hidden = true;
    return;
  }

  const delta = progress.eloDelta;
  el.elo.hidden = false;
  el.elo.innerHTML = `elo <b>${elo}</b>`;
  if (typeof delta === 'number' && delta !== 0) {
    const sign = delta > 0 ? '+' : '−';
    el.elo.innerHTML += `<span class="delta delta--${delta > 0 ? 'up' : 'down'}">${sign}${Math.abs(delta)}</span>`;
  }
}

function renderPips(progress) {
  const total = progress.goal;
  while (el.pips.children.length > total) el.pips.lastElementChild.remove();
  while (el.pips.children.length < total) {
    const pip = document.createElement('span');
    pip.className = 'pip';
    el.pips.append(pip);
  }

  Array.from(el.pips.children).forEach((pip, index) => {
    const filled = index < Math.min(progress.wins, total);
    const wasFilled = pip.classList.contains('pip--filled');
    pip.classList.toggle('pip--filled', filled);
    if (filled && !wasFilled && previousWins !== null) {
      pip.classList.remove('pip--fresh');
      void pip.offsetWidth; // перезапуск анимации
      pip.classList.add('pip--fresh');
    }
  });
}

function renderSeries(progress, showSeries) {
  const series = progress.series ?? [];
  if (!showSeries || series.length === 0) {
    el.series.hidden = true;
    return;
  }

  el.series.hidden = false;
  const streakNote =
    progress.streak > 1
      ? `${progress.streakOutcome === 'win' ? 'winstreak' : 'losestreak'} ${progress.streak}`
      : 'серия';

  el.series.innerHTML =
    `<span class="series__label">${streakNote}</span>` +
    series
      .slice(-12)
      .map(
        (outcome) =>
          `<span class="series__item series__item--${outcome === 'win' ? 'win' : 'loss'}">${
            outcome === 'win' ? 'W' : 'L'
          }</span>`,
      )
      .join('');
}

function renderCareer(progress) {
  const career = progress.career;
  const nick = progress.player?.nickname || '';
  const level = progress.player?.level;
  if (el.careerNick) {
    el.careerNick.textContent = nick ? `· ${nick}` : '· FACEIT';
  }
  if (el.careerElo) {
    const elo = progress.player?.elo;
    const bits = [];
    if (level) bits.push(`lvl ${level}`);
    if (elo != null) bits.push(`elo ${elo}`);
    el.careerElo.textContent = bits.join(' · ');
    el.careerElo.hidden = bits.length === 0;
  }
  if (!el.careerGrid) return;
  el.careerGrid.innerHTML = CAREER_FIELDS.map((field) => {
    const raw = career ? career[field.key] : null;
    return `<div class="career__cell"><b>${formatStat(raw, field)}</b><span>${field.label}</span></div>`;
  }).join('');
}

function formatStat(value, field) {
  if (value == null || value === '' || Number.isNaN(Number(value))) return '—';
  const number = Number(value);
  const shown = field.digits ? number.toFixed(field.digits) : String(Math.round(number));
  return `${shown}${field.suffix || ''}`;
}

function hasCareer(progress) {
  const career = progress?.career;
  if (!career) return false;
  return CAREER_FIELDS.some((field) => career[field.key] != null);
}

function restartTick() {
  if (!el.tick) return;
  el.tick.hidden = !rotateMs;
  el.widget.style.setProperty('--tick', `${Math.max(rotateMs, 1000)}ms`);
  const bar = el.tick.querySelector('i');
  if (!bar) return;
  bar.style.animation = 'none';
  void bar.offsetWidth;
  bar.style.animation = '';
}

function ensureRotate(progress) {
  const can = Boolean(rotateMs && hasCareer(progress));
  if (el.pager) el.pager.hidden = !can;
  if (el.tick) el.tick.hidden = !can;
  if (!can) {
    if (rotateTimer) {
      clearInterval(rotateTimer);
      rotateTimer = null;
    }
    el.widget.dataset.screen = 'challenge';
    return;
  }
  if (rotateTimer) return;
  restartTick();
  rotateTimer = setInterval(() => {
    const next = el.widget.dataset.screen === 'career' ? 'challenge' : 'career';
    el.widget.dataset.screen = next;
    restartTick();
  }, rotateMs);
}

function noteFor(payload, progress) {
  if (payload.status === 'error' && payload.error) return shorten(payload.error.message);
  if (payload.mode === 'demo') {
    return deskSlug
      ? 'сервер не видит этот ник — открой пульт и подключись'
      : 'открой пульт, введи ник FACEIT';
  }

  const last = progress.lastMatch;
  if (!last) {
    return progress.window.daily ? 'сегодня матчей пока нет' : 'матчей в окне испытания нет';
  }

  const parts = [last.outcome === 'win' ? 'победа' : 'поражение'];
  if (last.map) parts.push(prettyMap(last.map));
  if (last.score) parts.push(last.score);
  parts.push(timeAgo(last.finishedAt || last.startedAt));
  return parts.join(' · ');
}

function prettyMap(map) {
  return String(map).replace(/^de_/, '').replace(/^cs_/, '');
}

function timeAgo(timestampMs) {
  const minutes = Math.max(0, Math.round((Date.now() - timestampMs) / 60000));
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  return `${Math.floor(hours / 24)} дн назад`;
}

function shorten(text, limit = 64) {
  const value = String(text ?? '');
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

// --- Транспорт: SSE, а polling — страховка, если поток оборвался ------------

function connect() {
  const stream = new EventSource(apiUrl('/api/stream'));
  stream.addEventListener('message', (event) => {
    try {
      render(JSON.parse(event.data));
    } catch {
      /* битый кадр игнорируем, придёт следующий */
    }
  });
  stream.addEventListener('error', () => {
    // Через туннель SSE часто рвётся — тогда живём на поллинге.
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

connect();
poll({ force: true });
setInterval(() => poll(), 5000);
fitToSource();
window.addEventListener('resize', fitToSource);
if (window.ResizeObserver) {
  new ResizeObserver(fitToSource).observe(el.widget || document.documentElement);
}
