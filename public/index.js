'use strict';

const STORAGE = 'faceit-wins-desk';

const el = {
  status: document.getElementById('status'),
  statusText: document.querySelector('.status__text'),
  preview: document.getElementById('preview'),
  overlayUrl: document.getElementById('overlayUrl'),
  copyBtn: document.getElementById('copyBtn'),
  exposeBtn: document.getElementById('exposeBtn'),
  tunnelStatus: document.getElementById('tunnelStatus'),
  refreshBtn: document.getElementById('refreshBtn'),
  facts: document.getElementById('facts'),
  errorHint: document.getElementById('errorHint'),
  accent: document.getElementById('accent'),
  loss: document.getElementById('loss'),
  scale: document.getElementById('scale'),
  scaleValue: document.getElementById('scaleValue'),
  compact: document.getElementById('compact'),
  showElo: document.getElementById('showElo'),
  showGoal: document.getElementById('showGoal'),
  alpha: document.getElementById('alpha'),
  alphaVal: document.getElementById('alphaVal'),
  titleText: document.getElementById('titleText'),
  loggedIn: document.getElementById('loggedIn'),
  loggedOut: document.getElementById('loggedOut'),
  avatar: document.getElementById('avatar'),
  accountNick: document.getElementById('accountNick'),
  accountVia: document.getElementById('accountVia'),
  logoutBtn: document.getElementById('logoutBtn'),
  claimForm: document.getElementById('claimForm'),
  claimNick: document.getElementById('claimNick'),
  claimGame: document.getElementById('claimGame'),
  claimGoal: document.getElementById('claimGoal'),
  claimStatus: document.getElementById('claimStatus'),
  challengeForm: document.getElementById('challengeForm'),
  challengeGame: document.getElementById('challengeGame'),
  challengeGoal: document.getElementById('challengeGoal'),
  challengeStart: document.getElementById('challengeStart'),
};

let defaults = null;
let settings = null;
let lastPayload = null;
let desk = loadDesk();
let stream = null;

function loadDesk() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE) || 'null');
  } catch {
    return null;
  }
}

function saveDesk(next) {
  desk = next;
  if (next) localStorage.setItem(STORAGE, JSON.stringify(next));
  else localStorage.removeItem(STORAGE);
}

function overlayOrigin() {
  const host = location.hostname;
  const onPublicPage = location.protocol === 'https:' && host !== 'localhost' && host !== '127.0.0.1';
  if (onPublicPage) return location.origin;
  return settings?.publicOrigin || settings?.obsOrigin || location.origin;
}

function applyAppearance(url) {
  if (!defaults) return url;
  if (el.accent.value !== defaults.accent) url.searchParams.set('accent', el.accent.value);
  if (el.loss.value !== defaults.loss) url.searchParams.set('loss', el.loss.value);
  if (Number(el.scale.value) !== Number(defaults.scale)) url.searchParams.set('scale', el.scale.value);
  if (el.compact?.checked) url.searchParams.set('compact', '1');
  if (!el.showElo.checked) url.searchParams.set('elo', '0');
  if (el.showGoal && !el.showGoal.checked) url.searchParams.set('goal', '0');
  const alpha = Number(el.alpha?.value ?? 90);
  if (Number.isFinite(alpha) && alpha !== 90) {
    url.searchParams.set('alpha', String(Math.max(0, Math.min(100, Math.round(alpha)))));
  }
  const title = el.titleText.value.trim();
  if (title && title !== defaults.title) url.searchParams.set('title', title);
  if (desk?.slug) url.searchParams.set('u', desk.slug);
  return url;
}

function buildOverlayUrl() {
  return applyAppearance(new URL('/overlay.html', overlayOrigin()));
}

function previewUrl() {
  return applyAppearance(new URL('/overlay.html', location.origin));
}

function progressUrl() {
  const url = new URL('/api/progress', location.origin);
  if (desk?.slug) url.searchParams.set('u', desk.slug);
  return url.toString();
}

function streamUrl() {
  const url = new URL('/api/stream', location.origin);
  if (desk?.slug) url.searchParams.set('u', desk.slug);
  return url.toString();
}

let previewReload = null;

function syncPreview() {
  const obs = buildOverlayUrl();
  const preview = previewUrl().toString();
  el.overlayUrl.textContent = obs.toString();
  if (el.scaleValue) el.scaleValue.textContent = Number(el.scale.value).toFixed(2).replace(/0$/, '');
  if (el.alphaVal) el.alphaVal.textContent = `${Math.round(Number(el.alpha?.value ?? 90))}%`;
  if (el.preview.dataset.src !== preview) {
    el.preview.dataset.src = preview;
    clearTimeout(previewReload);
    previewReload = setTimeout(() => {
      try {
        el.preview.contentWindow.location.replace(preview);
      } catch {
        el.preview.src = preview;
      }
    }, 200);
  }
  renderTunnel(settings || {});
}

function renderTunnel(info) {
  if (!el.exposeBtn) return;
  el.exposeBtn.hidden = !info.admin;
  if (!info.admin) {
    if (el.tunnelStatus) el.tunnelStatus.hidden = true;
    return;
  }
  el.exposeBtn.hidden = false;
  if (info.publicOrigin) {
    el.tunnelStatus.hidden = false;
    el.tunnelStatus.textContent = `Туннель: ${info.publicOrigin}`;
    el.exposeBtn.disabled = true;
    el.exposeBtn.textContent = 'Интернет открыт';
  } else if (info.tunnelBusy) {
    el.tunnelStatus.hidden = false;
    el.tunnelStatus.textContent = 'Поднимаю туннель…';
    el.exposeBtn.disabled = true;
  } else if (info.tunnelError) {
    el.tunnelStatus.hidden = false;
    el.tunnelStatus.textContent = info.tunnelError;
    el.exposeBtn.disabled = false;
    el.exposeBtn.textContent = 'Открыть для интернета';
  } else {
    el.tunnelStatus.hidden = true;
    el.exposeBtn.disabled = false;
    el.exposeBtn.textContent = 'Открыть для интернета';
  }
}

function renderStatus(payload) {
  const connected = Boolean(desk?.slug);
  const state = payload.status === 'error' ? 'error' : payload.mode === 'demo' && connected ? 'demo' : payload.status;
  el.status.dataset.state = connected && payload.status === 'ok' ? 'ok' : payload.mode === 'demo' ? 'demo' : state;
  el.statusText.textContent = connected
    ? payload.status === 'error'
      ? 'ошибка FACEIT'
      : payload.mode === 'live'
        ? desk.nickname || desk.slug
        : 'ник подключён, ждём матчи'
    : 'введи ник FACEIT';

  const hasError = Boolean(payload.error);
  el.errorHint.hidden = !hasError;
  if (hasError) {
    el.errorHint.textContent = payload.error.hint
      ? `${payload.error.message} ${payload.error.hint}`
      : payload.error.message;
  }
}

function renderAuth() {
  const on = Boolean(desk?.slug);
  el.loggedIn.hidden = !on;
  el.loggedOut.hidden = on;
  if (!on) return;
  el.accountNick.textContent = desk.nickname || desk.slug;
  el.accountVia.textContent = `${desk.game || 'cs2'} · цель ${desk.goalWins || 10}`;
  if (desk.avatar) {
    el.avatar.hidden = false;
    el.avatar.src = desk.avatar;
  } else {
    el.avatar.hidden = true;
    el.avatar.removeAttribute('src');
  }
}

function renderFacts(payload) {
  const progress = payload.progress;
  const streamer = payload.streamer || desk;
  const rows = [
    ['Ник', streamer ? `${streamer.nickname || '—'} · ${streamer.game || ''}` : '—'],
    ['Цель', progress ? `${progress.wins} из ${progress.goal} побед` : `${streamer?.goalWins ?? '—'} побед`],
    ['Счёт', progress ? `${progress.wins}W – ${progress.losses}L` : '—'],
    ['Винрейт', progress?.winrate == null ? 'нет матчей' : `${progress.winrate}%`],
    ['Эло', progress?.player?.elo ? String(progress.player.elo) : '—'],
    ['Последний матч', progress?.lastMatch ? formatMatch(progress.lastMatch) : 'матчей нет'],
  ];
  el.facts.innerHTML = rows
    .map(([label, value]) => `<div class="fact"><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join('');
}

function formatMatch(match) {
  const parts = [match.outcome === 'win' ? 'победа' : 'поражение'];
  if (match.map) parts.push(String(match.map).replace(/^de_/, ''));
  if (match.score) parts.push(match.score);
  return parts.join(' · ');
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
}

function applyDefaults(theme) {
  if (defaults) return;
  defaults = {
    accent: normalizeColor(theme.accent) || '#ff5500',
    loss: normalizeColor(theme.loss) || '#ff2d55',
    scale: theme.scale || 1,
    title: theme.title || 'CHALLENGE',
  };
  el.accent.value = defaults.accent;
  el.loss.value = defaults.loss;
  el.scale.value = String(defaults.scale);
  el.titleText.value = defaults.title;
  el.showElo.checked = theme.showElo !== false;
  if (el.showGoal) el.showGoal.checked = true;
  syncPreview();
}

function normalizeColor(value) {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim());
  if (!match) return null;
  const hex = match[1];
  return `#${hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex}`.toLowerCase();
}

function render(payload) {
  lastPayload = payload;
  if (payload.network) {
    settings = { ...(settings || {}), ...payload.network, admin: settings?.admin };
  }
  if (payload.streamer && desk?.slug === payload.streamer.slug) {
    desk = { ...desk, ...payload.streamer };
  }
  applyDefaults(payload.theme ?? {});
  renderStatus(payload);
  renderFacts(payload);
  renderAuth();
  el.overlayUrl.textContent = buildOverlayUrl().toString();
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1200));
    try {
      await Promise.race([navigator.clipboard.writeText(text), timeout]);
      return true;
    } catch {
      /* fallback */
    }
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

function connectStream() {
  if (stream) {
    stream.close();
    stream = null;
  }
  stream = new EventSource(streamUrl());
  stream.addEventListener('message', (event) => {
    try {
      render(JSON.parse(event.data));
    } catch {
      /* следующий кадр */
    }
  });
}

el.copyBtn.addEventListener('click', async () => {
  el.copyBtn.textContent = '…';
  const copied = await copyToClipboard(buildOverlayUrl().toString());
  el.copyBtn.textContent = copied ? 'Скопировано' : 'Скопируй вручную ↑';
  setTimeout(() => {
    el.copyBtn.textContent = 'Скопировать URL';
  }, 1800);
});

el.exposeBtn.addEventListener('click', async () => {
  el.exposeBtn.disabled = true;
  try {
    const data = await postJson('/api/expose', {});
    settings = { ...(settings || {}), ...data, admin: true };
    renderTunnel(settings);
    syncPreview();
  } catch (error) {
    el.exposeBtn.disabled = false;
    el.tunnelStatus.hidden = false;
    el.tunnelStatus.textContent = error.message;
  }
});

el.refreshBtn.addEventListener('click', async () => {
  el.refreshBtn.disabled = true;
  const url = new URL('/api/refresh', location.origin);
  if (desk?.slug) url.searchParams.set('u', desk.slug);
  await fetch(url, { method: 'POST' }).catch(() => {});
  setTimeout(() => {
    el.refreshBtn.disabled = false;
  }, 800);
});

el.claimForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  el.claimStatus.textContent = 'ищу аккаунт на FACEIT…';
  try {
    const data = await postJson('/api/claim', {
      nickname: el.claimNick.value,
      game: el.claimGame.value,
      goalWins: Number(el.claimGoal.value),
    });
    saveDesk({
      slug: data.streamer.slug,
      nickname: data.streamer.nickname,
      game: data.streamer.game,
      goalWins: data.streamer.goalWins,
      avatar: data.streamer.avatar,
      manageToken: data.manageToken,
    });
    el.challengeGame.value = data.streamer.game;
    el.challengeGoal.value = String(data.streamer.goalWins);
    el.claimStatus.textContent = '';
    renderAuth();
    syncPreview();
    connectStream();
  } catch (error) {
    el.claimStatus.textContent = error.message;
  }
});

el.logoutBtn.addEventListener('click', () => {
  saveDesk(null);
  renderAuth();
  syncPreview();
  connectStream();
});

el.challengeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!desk?.manageToken) {
    el.errorHint.hidden = false;
    el.errorHint.textContent = 'Сначала подключи ник.';
    return;
  }
  try {
    await postJson('/api/desk', {
      slug: desk.slug,
      manageToken: desk.manageToken,
      game: el.challengeGame.value,
      goalWins: Number(el.challengeGoal.value),
      challengeStart: el.challengeStart.value ? new Date(el.challengeStart.value).toISOString() : null,
      title: el.titleText.value.trim(),
    });
    desk.game = el.challengeGame.value;
    desk.goalWins = Number(el.challengeGoal.value);
    saveDesk(desk);
    renderAuth();
  } catch (error) {
    el.errorHint.hidden = false;
    el.errorHint.textContent = error.message;
  }
});

for (const input of [el.accent, el.loss, el.scale, el.alpha, el.compact, el.showElo, el.showGoal, el.titleText]) {
  input?.addEventListener('input', syncPreview);
}

fetch('/api/settings')
  .then((response) => response.json())
  .then((data) => {
    settings = data;
    renderTunnel(data);
    if (data.game && el.claimGame) el.claimGame.value = data.game;
    syncPreview();
  })
  .catch(() => {});

connectStream();
setInterval(async () => {
  try {
    render(await (await fetch(progressUrl(), { cache: 'no-store' })).json());
  } catch {
    /* SSE жив */
  }
}, 8000);
syncPreview();
renderAuth();
