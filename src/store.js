'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const EMPTY_CREDENTIALS = { clientId: '', clientSecret: '', apiKey: '' };

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = {
      credentials: { ...EMPTY_CREDENTIALS },
      session: null,
      challenge: {},
      streamers: {},
      secret: crypto.randomBytes(32).toString('hex'),
      oauthStates: {},
    };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.data = {
        ...this.data,
        ...raw,
        credentials: { ...EMPTY_CREDENTIALS, ...(raw.credentials || {}) },
        streamers: raw.streamers && typeof raw.streamers === 'object' ? raw.streamers : {},
        oauthStates: raw.oauthStates && typeof raw.oauthStates === 'object' ? raw.oauthStates : {},
      };
      if (!this.data.secret) this.data.secret = crypto.randomBytes(32).toString('hex');
    } catch {
      this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      /* Windows не умеет chmod так же строго — не критично на localhost */
    }
  }

  credentials() {
    return this.data.credentials;
  }

  setCredentials(patch) {
    const next = { ...this.data.credentials };
    for (const key of Object.keys(EMPTY_CREDENTIALS)) {
      if (typeof patch[key] === 'string' && patch[key].trim()) next[key] = patch[key].trim();
    }
    this.data.credentials = next;
    this.save();
  }

  session() {
    return this.data.session;
  }

  setSession(session) {
    this.data.session = session;
    this.save();
  }

  clearSession() {
    this.data.session = null;
    this.save();
  }

  challenge() {
    return this.data.challenge || {};
  }

  setChallenge(patch) {
    this.data.challenge = { ...this.data.challenge, ...patch };
    this.save();
  }

  slugify(nickname) {
    const base = String(nickname || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    return base || 'player';
  }

  listStreamers() {
    return Object.values(this.data.streamers || {});
  }

  getStreamer(slug) {
    if (!slug) return null;
    return this.data.streamers[slug] || null;
  }

  findByNickname(nickname) {
    const needle = String(nickname || '').trim().toLowerCase();
    return this.listStreamers().find((row) => String(row.nickname).toLowerCase() === needle) || null;
  }

  saveStreamer(row) {
    if (!this.data.streamers) this.data.streamers = {};
    this.data.streamers[row.slug] = row;
    this.save();
    return row;
  }

  hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
  }

  tokenMatches(row, token) {
    if (!row || !token) return false;
    const hashed = this.hashToken(token);
    const expected = Buffer.from(String(row.manageTokenHash || ''), 'utf8');
    const got = Buffer.from(hashed, 'utf8');
    if (expected.length !== got.length) return false;
    return crypto.timingSafeEqual(expected, got);
  }

  publicStreamer(row) {
    if (!row) return null;
    return {
      slug: row.slug,
      nickname: row.nickname,
      playerId: row.playerId,
      avatar: row.avatar,
      game: row.game,
      goalWins: row.goalWins,
      title: row.title,
      challengeStart: row.challengeStart,
      accent: row.accent,
      loss: row.loss,
      scale: row.scale,
      showElo: row.showElo,
      showSeries: row.showSeries,
    };
  }

  putOauthState(state) {
    this.pruneOauthStates();
    this.data.oauthStates[state] = Date.now() + 10 * 60 * 1000;
    this.save();
  }

  consumeOauthState(state) {
    this.pruneOauthStates();
    const expires = this.data.oauthStates[state];
    if (!expires) return false;
    delete this.data.oauthStates[state];
    this.save();
    return expires > Date.now();
  }

  pruneOauthStates() {
    const now = Date.now();
    for (const [state, expires] of Object.entries(this.data.oauthStates)) {
      if (expires <= now) delete this.data.oauthStates[state];
    }
  }

  sign(value) {
    const hmac = crypto.createHmac('sha256', this.data.secret).update(String(value)).digest('hex');
    return `${value}.${hmac}`;
  }

  verify(cookie) {
    if (!cookie || !cookie.includes('.')) return null;
    const split = cookie.lastIndexOf('.');
    const value = cookie.slice(0, split);
    const hmac = cookie.slice(split + 1);
    const expected = crypto.createHmac('sha256', this.data.secret).update(value).digest('hex');
    const a = Buffer.from(hmac);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return value;
  }
}

module.exports = { Store };
