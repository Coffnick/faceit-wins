'use strict';

/** Разбирает CHALLENGE_START / CHALLENGE_END в миллисекунды. */
function resolveInstant(value) {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number' || /^\d+$/.test(String(value).trim())) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return null;
    return number > 1e12 ? number : number * 1000; // секунды или миллисекунды
  }

  const parsed = Date.parse(String(value).trim());
  return Number.isNaN(parsed) ? null : parsed;
}

function startOfLocalDay(nowMs) {
  const date = new Date(nowMs);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Окно испытания. Если CHALLENGE_START не задан — считаем с полуночи текущего
 * дня, поэтому окно само «переезжает» на новый день без перезапуска сервера.
 */
function resolveWindow(config, nowMs = Date.now()) {
  const explicitStart = resolveInstant(config.CHALLENGE_START);
  const explicitEnd = resolveInstant(config.CHALLENGE_END);

  return {
    startMs: explicitStart ?? startOfLocalDay(nowMs),
    endMs: explicitEnd,
    daily: explicitStart === null,
  };
}

function matchesCompetitionFilter(match, filters) {
  if (!Array.isArray(filters) || filters.length === 0) return true;
  const name = String(match.competition ?? '').toLowerCase();
  return filters.some((filter) => name.includes(String(filter).toLowerCase()));
}

/** Считает счёт испытания по списку матчей. */
function summarize({ matches, config, window, player = null, nowMs = Date.now() }) {
  const goal = Math.max(1, Math.round(Number(config.GOAL_WINS) || 1));

  const counted = matches
    .filter((match) => match.finished && match.outcome !== 'unknown')
    .filter((match) => match.startedAt >= window.startMs)
    .filter((match) => (window.endMs ? match.startedAt <= window.endMs : true))
    .filter((match) => matchesCompetitionFilter(match, config.COUNT_ONLY_COMPETITIONS))
    .sort((a, b) => a.startedAt - b.startedAt);

  const wins = counted.filter((match) => match.outcome === 'win').length;
  const losses = counted.length - wins;

  let streak = 0;
  let streakOutcome = null;
  for (let i = counted.length - 1; i >= 0; i -= 1) {
    if (streakOutcome === null) streakOutcome = counted[i].outcome;
    if (counted[i].outcome !== streakOutcome) break;
    streak += 1;
  }

  const lastMatch = counted.length > 0 ? counted[counted.length - 1] : null;

  return {
    goal,
    wins,
    losses,
    played: counted.length,
    remaining: Math.max(0, goal - wins),
    completed: wins >= goal,
    winrate: counted.length > 0 ? Math.round((wins / counted.length) * 100) : null,
    streak,
    streakOutcome,
    series: counted.slice(-16).map((match) => match.outcome),
    lastMatch,
    player,
    window: {
      startMs: window.startMs,
      endMs: window.endMs,
      daily: window.daily,
    },
    updatedAt: nowMs,
  };
}

module.exports = { resolveInstant, resolveWindow, startOfLocalDay, summarize };
