'use strict';

const BASE_URL = 'https://open.faceit.com/data/v4';
const HISTORY_PAGE_SIZE = 100; // максимум, который отдаёт API
const MAX_HISTORY_PAGES = 10;

class FaceitError extends Error {
  constructor(message, { status = null, hint = null } = {}) {
    super(message);
    this.name = 'FaceitError';
    this.status = status;
    this.hint = hint;
  }
}

class FaceitClient {
  constructor({ apiKey, baseUrl = BASE_URL, timeoutMs = 10000, retries = 2 }) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
  }

  async request(path, params = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }

    let lastError = null;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      if (attempt > 0) await sleep(500 * 2 ** (attempt - 1));

      let response;
      try {
        response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (cause) {
        lastError = new FaceitError(`Сеть недоступна: ${cause.message}`, {
          hint: 'Проверь интернет и что open.faceit.com не заблокирован.',
        });
        continue;
      }

      if (response.ok) return response.json();

      const body = await response.text().catch(() => '');
      const error = new FaceitError(describeStatus(response.status, body), {
        status: response.status,
        hint: hintForStatus(response.status),
      });

      // 4xx (кроме 429) не лечатся повтором — ключ или ник просто неверные.
      if (response.status < 500 && response.status !== 429) throw error;
      lastError = error;
    }

    throw lastError ?? new FaceitError('Неизвестная ошибка запроса к FACEIT');
  }

  async getPlayerByNickname(nickname, game) {
    try {
      return mapPlayer(await this.request('/players', { nickname, game }), game);
    } catch (error) {
      if (error.status === 404 && game) {
        return mapPlayer(await this.request('/players', { nickname }), game);
      }
      throw error;
    }
  }

  async getPlayerById(playerId, game) {
    return mapPlayer(await this.request(`/players/${playerId}`), game);
  }

  /** Матчи игрока, начатые в [fromSec, toSec]. Возвращает нормализованные записи. */
  async getMatchHistory(playerId, game, fromSec, toSec) {
    const items = [];

    for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
      const chunk = await this.request(`/players/${playerId}/history`, {
        game,
        from: fromSec,
        to: toSec,
        offset: page * HISTORY_PAGE_SIZE,
        limit: HISTORY_PAGE_SIZE,
      });

      const batch = Array.isArray(chunk.items) ? chunk.items : [];
      items.push(...batch);
      if (batch.length < HISTORY_PAGE_SIZE) break;
    }

    return items.map((item) => normalizeMatch(item, playerId)).filter(Boolean);
  }

  /** Карта и счёт по матчу — в истории их нет, приходится добирать отдельно. */
  async getMatchDetails(matchId) {
    const stats = await this.request(`/matches/${matchId}/stats`);
    const round = Array.isArray(stats.rounds) ? stats.rounds[stats.rounds.length - 1] : null;
    if (!round) return null;
    return {
      map: round.round_stats?.Map ?? null,
      score: round.round_stats?.Score ?? null,
    };
  }

  /** Lifetime-стата для кадра «STATS»: K/D, WR, ADR, HS. */
  async getPlayerStats(playerId, game) {
    const raw = await this.request(`/players/${playerId}/stats/${game}`);
    return mapLifetime(raw?.lifetime || {});
  }
}

function normalizeMatch(item, playerId) {
  if (!item?.match_id) return null;

  const faction = factionOf(item, playerId);
  const results = Array.isArray(item.results) ? item.results[item.results.length - 1] : item.results;
  const winner = results?.winner ?? null;

  let outcome = 'unknown';
  if (faction && winner) outcome = winner === faction ? 'win' : 'loss';

  const startedAt = toMillis(item.started_at);
  const finishedAt = toMillis(item.finished_at);
  const opponent = faction === 'faction2' ? 'faction1' : 'faction2';

  return {
    matchId: item.match_id,
    startedAt,
    finishedAt: finishedAt || startedAt,
    status: item.status || null,
    finished: String(item.status || '').toLowerCase() === 'finished',
    competition: item.competition_name || item.competition_type || null,
    gameMode: item.game_mode || null,
    faction,
    outcome,
    score: results?.score && faction ? `${results.score[faction]}:${results.score[opponent]}` : null,
    url: item.faceit_url ? item.faceit_url.replace('{lang}', 'en') : null,
  };
}

function factionOf(item, playerId) {
  for (const [name, team] of Object.entries(item.teams ?? {})) {
    const roster = team?.players ?? team?.roster ?? [];
    if (roster.some((player) => player?.player_id === playerId)) return name;
  }
  return null;
}

function toMillis(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return seconds > 1e12 ? seconds : seconds * 1000; // API иногда отдаёт мс
}

function asNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(String(value).replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

/** FACEIT путает «K/D Ratio» (сумма) и «Average K/D Ratio» — берём среднее. */
function mapLifetime(lifetime) {
  const avgKd = asNumber(lifetime['Average K/D Ratio']);
  const rawKd = asNumber(lifetime['K/D Ratio']);
  const kd = avgKd ?? (rawKd != null && rawKd < 20 ? rawKd : null);
  const kr = asNumber(lifetime['Average K/R Ratio'] ?? lifetime['K/R Ratio']);

  return {
    kd,
    kr,
    winrate: asNumber(lifetime['Win Rate %'] ?? lifetime['Win Rate']),
    adr: asNumber(lifetime['ADR'] ?? lifetime['Average Damage']),
    hs: asNumber(lifetime['Average Headshots %'] ?? lifetime['Average Headshots']),
    matches: asNumber(lifetime.Matches ?? lifetime['Total Matches']),
    wins: asNumber(lifetime.Wins),
    streak: asNumber(lifetime['Current Win Streak']),
  };
}

function mapPlayer(player, game) {
  const gameStats = player.games?.[game] ?? null;
  return {
    id: player.player_id,
    nickname: player.nickname,
    avatar: player.avatar || null,
    country: player.country || null,
    elo: gameStats?.faceit_elo ?? null,
    level: gameStats?.skill_level ?? null,
  };
}

function describeStatus(status, body) {
  const snippet = body ? ` ${body.slice(0, 160)}` : '';
  if (status === 401 || status === 403) return `FACEIT отклонил ключ (HTTP ${status}).${snippet}`;
  if (status === 404) return `FACEIT: не найдено (HTTP 404).${snippet}`;
  if (status === 429) return 'FACEIT: слишком много запросов (HTTP 429).';
  return `FACEIT ответил HTTP ${status}.${snippet}`;
}

function hintForStatus(status) {
  if (status === 401 || status === 403) {
    return 'Нужен именно Server-side ключ из App Studio, скопированный без пробелов.';
  }
  if (status === 404) return 'Проверь, что аккаунт FACEIT существует и выбрана правильная игра.';
  if (status === 429) return 'Увеличь REFRESH_SECONDS в config.js.';
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { FaceitClient, FaceitError, normalizeMatch, mapLifetime };
