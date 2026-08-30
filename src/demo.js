'use strict';

// Демо-режим: включается сам, когда FACEIT_API_KEY пустой. Ничего не запрашивает
// по сети — просто разыгрывает правдоподобную серию матчей, чтобы можно было
// поставить оверлей в OBS и покрутить внешний вид до получения ключа.

const SCRIPTED_OUTCOMES = ['win', 'win', 'loss', 'win', 'loss', 'win', 'win', 'loss', 'win', 'win'];
const MAPS = ['de_mirage', 'de_inferno', 'de_ancient', 'de_dust2', 'de_nuke', 'de_anubis'];
const REVEAL_INTERVAL_MS = 20000; // раз в 20 секунд «доигрывается» ещё один матч
const FIRST_REVEALED = 3;
const BASE_ELO = 2050;

const startedAtMs = Date.now();

/**
 * Сколько матчей уже «сыграно». Серия набирается и, дойдя до конца, начинается
 * заново: демо должно выглядеть живым и через час после запуска, а не замирать
 * на финальном счёте.
 */
function revealedCount(nowMs) {
  const steps = SCRIPTED_OUTCOMES.length - FIRST_REVEALED + 1;
  const elapsedSteps = Math.floor((nowMs - startedAtMs) / REVEAL_INTERVAL_MS);
  return FIRST_REVEALED + (((elapsedSteps % steps) + steps) % steps);
}

function demoMatches(window, nowMs = Date.now()) {
  const revealed = revealedCount(nowMs);
  const spanMs = Math.max(nowMs - window.startMs, 60 * 60 * 1000);
  const stepMs = spanMs / (SCRIPTED_OUTCOMES.length + 1);

  return SCRIPTED_OUTCOMES.slice(0, revealed).map((outcome, index) => {
    const startedAt = window.startMs + stepMs * (index + 1);
    const roundsWon = outcome === 'win' ? 13 : 4 + (index % 6);
    const roundsLost = outcome === 'win' ? 3 + (index % 8) : 13;

    return {
      matchId: `demo-${index + 1}`,
      startedAt,
      finishedAt: startedAt + 35 * 60 * 1000,
      status: 'FINISHED',
      finished: true,
      competition: 'CS2 5v5 PREMIUM',
      gameMode: '5v5',
      faction: 'faction1',
      outcome,
      score: `${roundsWon}:${roundsLost}`,
      map: MAPS[index % MAPS.length],
      url: null,
    };
  });
}

function demoPlayer(config, matches = []) {
  const wins = matches.filter((match) => match.outcome === 'win').length;
  const losses = matches.length - wins;

  return {
    id: 'demo-player',
    nickname: config.NICKNAME && config.NICKNAME !== 'YOUR_NICKNAME' ? config.NICKNAME : 'demo_player',
    avatar: null,
    country: 'ru',
    elo: BASE_ELO + wins * 25 - losses * 22,
    level: 9,
  };
}

function demoCareer() {
  return {
    kd: 1.18,
    kr: 0.79,
    winrate: 61,
    adr: 81,
    hs: 47,
    matches: 842,
    wins: 514,
    streak: 2,
  };
}

function demoData(config, window, nowMs = Date.now()) {
  const matches = demoMatches(window, nowMs);
  return { player: demoPlayer(config, matches), matches, career: demoCareer() };
}

module.exports = { demoData, demoMatches, demoPlayer, demoCareer };
