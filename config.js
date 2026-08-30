/**
 * Настройки оверлея. Единственный файл, который нужно править руками.
 *
 * Любое значение можно переопределить переменной окружения (см. ниже) или
 * файлом `config.local.js` — он в .gitignore, так что ключ не уедет в репозиторий.
 */

const config = {
  // --- FACEIT ---------------------------------------------------------------

  /**
   * Server-side ключ из https://developers.faceit.com
   * (App Studio → твоё приложение → API Keys → Server side).
   * Если оставить пустым, сервер запустится в демо-режиме с выдуманными матчами —
   * удобно, чтобы поверстать оверлей, не дожидаясь ключа.
   */
  FACEIT_API_KEY: process.env.FACEIT_API_KEY || '',

  /**
   * OAuth-приложение из того же App Studio (Client ID / Client Secret).
   * Нужны, чтобы стример мог нажать «Войти через FACEIT», а не вписывать ник.
   * Можно оставить пустыми и вставить позже на пульте — сохранится в data/store.json.
   */
  FACEIT_CLIENT_ID: process.env.FACEIT_CLIENT_ID || '',
  FACEIT_CLIENT_SECRET: process.env.FACEIT_CLIENT_SECRET || '',

  /**
   * Redirect URI, который зарегистрирован в приложении FACEIT.
   * Пусто = http://127.0.0.1:<PORT>/auth/callback
   */
  OAUTH_REDIRECT_URI: process.env.OAUTH_REDIRECT_URI || '',

  /** Ник на FACEIT (регистр не важен). */
  NICKNAME: process.env.FACEIT_NICKNAME || 'YOUR_NICKNAME',

  /** Игра: 'cs2', 'csgo', 'dota2', 'valorant', 'lol_euw' и т.д. */
  GAME: process.env.FACEIT_GAME || 'cs2',

  // --- Испытание ------------------------------------------------------------

  /** Цель: сколько побед нужно набрать. */
  GOAL_WINS: numberFromEnv('GOAL_WINS', 10),

  /**
   * Начало отсчёта.
   *   null                       — с полуночи текущего дня (по времени этой машины);
   *   '2026-08-30T12:00:00'      — конкретный момент в локальном времени;
   *   '2026-08-30T09:00:00Z'     — конкретный момент в UTC;
   *   1756540800                 — unix-время в секундах.
   */
  CHALLENGE_START: process.env.CHALLENGE_START || null,

  /**
   * Учитывать только матчи, начатые до этого момента (тот же формат, что и
   * CHALLENGE_START). null — считать до «сейчас».
   */
  CHALLENGE_END: process.env.CHALLENGE_END || null,

  /**
   * Какие матчи считать. Подстроки сравниваются с competition_name
   * (без учёта регистра). Пустой массив — считать все матчи.
   * Пример: ['5v5'] — только обычные матчмейкинг-игры, без хабов и турниров.
   */
  COUNT_ONLY_COMPETITIONS: [],

  // --- Сервер ---------------------------------------------------------------

  /**
   * На каком интерфейсе слушать.
   *   0.0.0.0  — доступен с других машин в сети (OBS на втором ПК);
   *   127.0.0.1 — только этот компьютер.
   */
  HOST: process.env.HOST || '0.0.0.0',

  /** Порт. Оверлей: http://<ip этой машины>:PORT/overlay.html */
  PORT: numberFromEnv('PORT', 3535),

  /**
   * Authtoken ngrok (https://dashboard.ngrok.com/get-started/your-authtoken).
   * Нужен, чтобы `npm run start:public` сам выставил сервер в интернет.
   * Сервер сам скачает ngrok, отдельно ставить не обязательно.
   */
  NGROK_AUTHTOKEN: process.env.NGROK_AUTHTOKEN || '',

  /** Как часто сервер опрашивает FACEIT, в секундах (минимум 10). */
  REFRESH_SECONDS: numberFromEnv('REFRESH_SECONDS', 30),

  // --- Внешний вид ----------------------------------------------------------

  /** Заголовок над счётчиком. */
  TITLE: process.env.TITLE || 'CHALLENGE',

  /** Основной цвет: пипсы побед, прогресс, акценты. */
  ACCENT_COLOR: process.env.ACCENT_COLOR || '#ff5500',

  /** Цвет пипсов поражений (когда SHOW_LOSS_PIPS = true). */
  LOSS_COLOR: process.env.LOSS_COLOR || '#ff2d55',

  /** Показывать серию последних матчей отдельными пипсами W/L. */
  SHOW_LOSS_PIPS: boolFromEnv('SHOW_LOSS_PIPS', true),

  /** Показывать текущий эло и его изменение за испытание. */
  SHOW_ELO: boolFromEnv('SHOW_ELO', true),

  /** Масштаб виджета: 1 = базовый размер. */
  SCALE: numberFromEnv('SCALE', 1),
};

function numberFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function boolFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

module.exports = config;
