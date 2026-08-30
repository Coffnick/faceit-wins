'use strict';

const crypto = require('crypto');

const AUTHORIZE_URL = 'https://accounts.faceit.com/accounts';
const TOKEN_URL = 'https://api.faceit.com/auth/v1/oauth/token';
const USERINFO_URL = 'https://api.faceit.com/auth/v1/resources/userinfo';
const SCOPES = 'openid email profile';

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

function buildAuthorizeUrl({ clientId, redirectUri, state }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('redirect_popup', 'true');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('state', state);
  return url.toString();
}

function basicAuth(clientId, clientSecret) {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`;
}

async function exchangeCode({ clientId, clientSecret, code, redirectUri }) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(clientId, clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });

  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(data.error_description || data.error || `FACEIT token HTTP ${response.status}`);
  }
  return data;
}

async function refreshAccessToken({ clientId, clientSecret, refreshToken }) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(clientId, clientSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });

  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(data.error_description || data.error || `FACEIT refresh HTTP ${response.status}`);
  }
  return data;
}

async function fetchUserinfo(accessToken) {
  const response = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(data.error_description || data.error || `FACEIT userinfo HTTP ${response.status}`);
  }
  return parseUser(data);
}

function parseUser(profile) {
  const playerId = profile.guid || profile.sub || profile.player_id || null;
  const nickname = profile.nickname || profile.name || profile.preferred_username || null;
  return {
    playerId,
    nickname,
    avatar: profile.picture || profile.avatar || null,
    email: profile.email || null,
  };
}

function tokensFromResponse(data, nowMs = Date.now()) {
  const expiresIn = Number(data.expires_in) || 3600;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    tokenExpiresAt: nowMs + Math.max(60, expiresIn - 60) * 1000,
  };
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 180) };
  }
}

module.exports = {
  AUTHORIZE_URL,
  TOKEN_URL,
  USERINFO_URL,
  buildAuthorizeUrl,
  exchangeCode,
  refreshAccessToken,
  fetchUserinfo,
  parseUser,
  randomToken,
  tokensFromResponse,
};
