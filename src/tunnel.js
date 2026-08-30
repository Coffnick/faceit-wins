'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const CF_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const LHR_URL_RE = /https:\/\/[a-z0-9]+\.lhr\.life\b/i;
const NGROK_URL_RE = /https:\/\/[a-z0-9-]+\.ngrok(?:-free)?\.(?:app|dev|io)\b/i;
const BIN_DIR = path.join(__dirname, '..', 'bin');

function binPath(name) {
  return path.join(BIN_DIR, process.platform === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name);
}

function whichBin(names) {
  const dirs = [BIN_DIR, process.cwd(), path.join(__dirname, '..')];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function download(url, dest) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`Не скачался файл (${response.status}) ${url}`);
  }
  fs.writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
}

async function extractTgz(archive, destDir) {
  await execFileAsync('tar', ['-xzf', archive, '-C', destDir]);
}

function chmod755(file) {
  try {
    fs.chmodSync(file, 0o755);
  } catch {
    /* windows */
  }
}

async function ensureCloudflared({ onLog }) {
  const names = process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
  const existing = whichBin(names);
  if (existing) return existing;

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const arm = process.arch === 'arm64';
  const dest = binPath('cloudflared');
  const base = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
  onLog('[tunnel] cloudflared не найден — скачиваю…');

  if (process.platform === 'win32') {
    await download(`${base}/cloudflared-windows-amd64.exe`, dest);
  } else if (process.platform === 'darwin') {
    const tmp = path.join(os.tmpdir(), `cloudflared-${process.pid}.tgz`);
    try {
      await download(`${base}/cloudflared-darwin-${arm ? 'arm64' : 'amd64'}.tgz`, tmp);
      await extractTgz(tmp, BIN_DIR);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  } else {
    await download(`${base}/cloudflared-linux-${arm ? 'arm64' : 'amd64'}`, dest);
  }

  if (!fs.existsSync(dest) && !whichBin(names)) {
    throw new Error('Скачал cloudflared, но бинарь не нашёлся.');
  }
  const resolved = whichBin(names) || dest;
  chmod755(resolved);
  onLog('[tunnel] cloudflared скачан');
  return resolved;
}

async function ensureNgrok({ onLog }) {
  const names = process.platform === 'win32' ? ['ngrok.exe', 'ngrok'] : ['ngrok'];
  const existing = whichBin(names);
  if (existing) return existing;

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const arm = process.arch === 'arm64';
  const x86 = process.arch === 'ia32';
  const cpu = arm ? 'arm64' : x86 ? '386' : 'amd64';
  const base = 'https://bin.equinox.io/c/bNyj1mQVY4c';
  const dest = binPath('ngrok');
  const tmp = path.join(
    os.tmpdir(),
    `ngrok-${process.pid}.${process.platform === 'linux' ? 'tgz' : 'zip'}`,
  );
  onLog('[tunnel] ngrok не найден — скачиваю…');
  try {
    if (process.platform === 'linux') {
      await download(`${base}/ngrok-v3-stable-linux-${cpu}.tgz`, tmp);
      await extractTgz(tmp, BIN_DIR);
    } else if (process.platform === 'darwin') {
      await download(`${base}/ngrok-v3-stable-darwin-${cpu}.zip`, tmp);
      await execFileAsync('unzip', ['-o', tmp, '-d', BIN_DIR]);
    } else {
      await download(`${base}/ngrok-v3-stable-windows-${cpu}.zip`, tmp);
      await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Force -Path "${tmp.replace(/"/g, '')}" -DestinationPath "${BIN_DIR.replace(/"/g, '')}"`,
      ]);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }

  const resolved = whichBin(names) || dest;
  if (!fs.existsSync(resolved)) throw new Error('Скачал ngrok, но бинарь не нашёлся.');
  chmod755(resolved);
  onLog('[tunnel] ngrok скачан');
  return resolved;
}

function classifyNgrokError(text) {
  const blob = String(text || '').toLowerCase();
  if (
    /authtoken|err_ngrok_4018|err_ngrok_108|authentication failed|invalid authtoken|unauthenticated/.test(
      blob,
    )
  ) {
    return 'ngrok не принял authtoken. Проверь NGROK_AUTHTOKEN в config.local.js.';
  }
  if (/err_ngrok_334|simultaneous ngrok agent|already online/.test(blob)) {
    return 'На этом ngrok-аккаунте уже висит другой туннель. Закрой его в dashboard ngrok.';
  }
  return null;
}

function attachProcess({ child, urlRe, onUrl, onLog, onExit, redact, classify }) {
  let settled = false;
  let buffer = '';
  const token = redact || '';

  function ingest(chunk) {
    const text = chunk.toString();
    buffer += text;
    if (buffer.length > 16000) buffer = buffer.slice(-8000);
    const redacted = token ? text.split(token).join('***') : text;
    onLog(redacted.trim());
    const classified = classify ? classify(buffer) : null;
    if (classified && !settled) {
      settled = true;
      if (child && !child.killed) child.kill('SIGTERM');
      onExit(new Error(classified));
      return;
    }
    const match = buffer.match(urlRe);
    if (match && !settled) {
      settled = true;
      onUrl(match[0].replace(/\/$/, ''));
    }
  }

  child.stdout.on('data', (chunk) => ingest(chunk));
  child.stderr.on('data', (chunk) => ingest(chunk));
  child.on('error', (error) => {
    if (settled) return;
    settled = true;
    onExit(error);
  });
  child.on('exit', (code) => {
    if (settled) {
      if (code && code !== 0) onExit(new Error(`туннель завершился (код ${code})`));
      return;
    }
    settled = true;
    const classified = classify ? classify(buffer) : null;
    onExit(
      new Error(
        classified ||
          (code ? `туннель вышел с кодом ${code}` : 'туннель закрылся, публичный адрес не появился'),
      ),
    );
  });

  return {
    stop() {
      settled = true;
      if (child && !child.killed) child.kill('SIGTERM');
    },
  };
}

function waitForSpawn({ spawnBin, args, urlRe, onUrl, onLog, onExit, timeoutMs, label, redact, classify }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(spawnBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }

    onLog(`[tunnel] ${label}`);

    let live = false;
    let finished = false;
    const fail = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(error);
    };

    const timer = setTimeout(() => {
      if (child && !child.killed) child.kill('SIGTERM');
      fail(new Error(`${label}: нет URL за ${Math.round(timeoutMs / 1000)} с`));
    }, timeoutMs);

    const handle = attachProcess({
      child,
      urlRe,
      onLog,
      redact,
      classify,
      onUrl(url) {
        if (finished && !live) return;
        finished = true;
        live = true;
        clearTimeout(timer);
        onUrl(url);
        resolve(handle);
      },
      onExit(error) {
        if (live) {
          onExit(error);
          return;
        }
        fail(error.code === 'ENOENT' ? new Error(`${spawnBin} не найден`) : error);
      },
    });
  });
}

async function tryCloudflare({ port, onUrl, onLog, onExit }) {
  const bin = await ensureCloudflared({ onLog });
  return waitForSpawn({
    spawnBin: bin,
    args: ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`],
    urlRe: CF_URL_RE,
    onUrl,
    onLog,
    onExit,
    timeoutMs: 35000,
    label: 'Cloudflare Quick Tunnel',
  });
}

function trySshTunnel({ port, onUrl, onLog, onExit }) {
  const bin = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  return waitForSpawn({
    spawnBin: bin,
    args: [
      '-T',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'ExitOnForwardFailure=yes',
      '-R',
      `80:127.0.0.1:${port}`,
      'nokey@localhost.run',
    ],
    urlRe: LHR_URL_RE,
    onUrl,
    onLog,
    onExit,
    timeoutMs: 20000,
    label: 'запасной туннель ssh',
  });
}

async function startNgrokTunnel({ port, authtoken, onUrl, onLog, onExit }) {
  const token = String(authtoken || '').trim();
  if (!token) {
    throw new Error('Нет NGROK_AUTHTOKEN — ngrok пропускаю.');
  }
  const bin = await ensureNgrok({ onLog });
  return waitForSpawn({
    spawnBin: bin,
    args: ['http', String(port), '--log', 'stdout', '--log-format', 'term', '--authtoken', token],
    urlRe: NGROK_URL_RE,
    onUrl,
    onLog,
    onExit,
    timeoutMs: 25000,
    label: `ngrok http ${port}`,
    redact: token,
    classify: classifyNgrokError,
  });
}

async function startTunnel({ port, authtoken, onUrl, onLog, onExit }) {
  const attempts = [
    () => tryCloudflare({ port, onUrl, onLog, onExit }),
    () => trySshTunnel({ port, onUrl, onLog, onExit }),
    () => startNgrokTunnel({ port, authtoken, onUrl, onLog, onExit }),
  ];
  const errors = [];
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      onLog(`[tunnel] ${message}`);
      errors.push(message);
    }
  }
  onExit(new Error(errors.join(' | ')));
  return null;
}

module.exports = { startTunnel };
