'use strict';

// Muse Room: a local table where several AI accounts take turns on one topic.
// Three room modes: "demo" (built-in simulated participants), "manual"
// (you paste each reply yourself), "muse" (paired browser extension answers).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes, randomUUID, createHash, timingSafeEqual } = require('node:crypto');

const LIMITS = Object.freeze({
  starterAccounts: 5,
  rooms: 50,
  messages: 500,
  text: 12000,
  body: 256 * 1024,
  turns: 200,
  pairingCodeTtlMs: 120000,
  onlineWindowMs: 15000
});

const MODES = Object.freeze(['demo', 'manual', 'muse']);

const secret = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const extensionOrigin = value =>
  typeof value === 'string' &&
  /^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-zA-Z0-9-]{16,64})$/.test(value);

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const fail = (status, code, message = code) => {
  throw Object.assign(new Error(message), { status, code });
};

function readText(value, name, max = LIMITS.text) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(400, 'invalid_input', `${name} must be 1..${max} characters`);
  }
  return value.trim();
}

function readInteger(value, fallback, min, max, name) {
  const n = value === undefined ? fallback : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(400, 'invalid_input', `${name} must be ${min}..${max}`);
  }
  return n;
}

// Demo participants answer from fixed templates. Every demo message carries
// demo: true so the interface can label it and nobody mistakes it for a real Muse reply.
const DEMO_LINES = [
  (name, topic) => `Aku lihat "${topic}" dari sisi praktis dulu: apa yang paling gampang dicoba hari ini?`,
  (name, topic) => `Bagian yang paling aku ragukan soal "${topic}" itu ukuran keberhasilannya. Kita pakai apa?`,
  (name) => `Setuju sebagian. Aku tambahkan satu hal yang belum disebut: biayanya waktu.`,
  (name, topic) => `Kalau dipersempit, "${topic}" cuma punya dua pilihan masuk akal. Aku pilih yang bisa dibatalkan.`,
  (name) => `Aku bawa sudut lain: siapa yang dirugikan kalau rencana ini jalan?`,
  (name, topic) => `Kesimpulanku sementara: "${topic}" belum mendesak, tapi layak dicoba kecil-kecilan dulu.`
];

function demoReply(room, account, turnNumber) {
  const template = DEMO_LINES[(turnNumber + room.accountIds.indexOf(account.id)) % DEMO_LINES.length];
  return template(account.name, room.topic);
}

function createApp(options = {}) {
  const dataDir = path.resolve(
    options.dataDir || process.env.MUSE_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'muse-room')
  );
  const publicDir = path.resolve(options.publicDir || path.join(__dirname, 'public'));
  const now = options.now || Date.now;
  const demoDelayMs = options.demoDelayMs === undefined ? 1200 : options.demoDelayMs;
  const csrfToken = secret();
  const pairings = new Map();
  const presence = new Map();
  const roomTimers = new Map();
  let pairAttempts = { until: 0, count: 0 };
  let state;
  let origin;
  let closed = false;

  const statePath = path.join(dataDir, 'state.json');
  const lockPath = path.join(dataDir, 'server.lock');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dataDir).isSymbolicLink()) throw new Error('Data directory must not be a symlink');
  fs.chmodSync(dataDir, 0o700);
  const lock = fs.openSync(lockPath, 'wx', 0o600);
  fs.writeFileSync(lock, String(process.pid));
  fs.closeSync(lock);

  function save() {
    const tmp = `${statePath}.${randomUUID()}.tmp`;
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, statePath);
  }

  try {
    if (fs.existsSync(statePath)) {
      if (fs.lstatSync(statePath).isSymbolicLink()) throw new Error('State file must not be a symlink');
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (!parsed || !Array.isArray(parsed.accounts) || !Array.isArray(parsed.rooms)) {
        throw new Error('Invalid state schema');
      }
      state = parsed;
      for (const room of state.rooms) {
        if (room.status === 'running') halt(room, 'failed', 'server_restarted');
      }
    } else {
      // A fresh install opens with five empty seats; more are added from the page.
      const seed = [];
      for (let i = 0; i < LIMITS.starterAccounts; i++) {
        seed.push({ id: randomUUID(), name: `Muse ${i + 1}`, createdAt: now() });
      }
      state = { version: 2, accounts: seed, rooms: [] };
    }
    save();
  } catch (error) {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
    throw error;
  }

  function halt(room, status, reason) {
    clearTimer(room.id);
    room.status = status;
    room.reason = reason;
    room.updatedAt = now();
    if (room.activeTurn) {
      room.lastTurn = { ...room.activeTurn, status: reason, finishedAt: now() };
      room.activeTurn = null;
    }
  }

  function clearTimer(roomId) {
    const timer = roomTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      roomTimers.delete(roomId);
    }
  }

  function expire() {
    let changed = false;
    for (const room of state.rooms) {
      if (room.status === 'running' && room.activeTurn && now() >= room.activeTurn.deadlineAt) {
        halt(room, 'failed', 'turn_timeout');
        changed = true;
      }
    }
    for (const [id, pairing] of pairings) if (now() >= pairing.expiresAt) pairings.delete(id);
    if (changed) save();
  }

  function accountById(id) {
    return state.accounts.find(a => a.id === id) || fail(404, 'account_not_found');
  }

  function roomById(id) {
    return state.rooms.find(r => r.id === id) || fail(404, 'room_not_found');
  }

  function accountView(account) {
    const lastSeenAt = presence.get(account.id) || null;
    return {
      id: account.id,
      name: account.name,
      paired: Boolean(account.tokenHash),
      extensionOrigin: account.extensionOrigin || null,
      createdAt: account.createdAt,
      lastSeenAt,
      online: lastSeenAt !== null && now() - lastSeenAt < LIMITS.onlineWindowMs
    };
  }

  function viewRoom(room) {
    return { ...room, preview: room.messages.slice(-3) };
  }

  function busy(accountId) {
    return state.rooms.some(r => r.status === 'running' && r.accountIds.includes(accountId));
  }

  function transcript(room, limit = 50) {
    const recent = room.messages.slice(-limit);
    const lines = recent.map(message => {
      const who = message.accountId
        ? state.accounts.find(a => a.id === message.accountId)?.name || 'Peserta'
        : 'Kamu';
      return `${who}: ${message.text}`;
    });
    return lines.join('\n\n');
  }

  function buildPrompt(room, account) {
    return [
      `Ruang: ${room.name}`,
      `Topik: ${room.topic}`,
      `Kamu ${account.name}. Balas sekali saja, sebagai bagian dari percakapan ini.`,
      '',
      transcript(room) || '(belum ada pesan)'
    ].join('\n');
  }

  function pushMessage(room, message) {
    if (room.messages.length >= LIMITS.messages) return false;
    room.messages.push(message);
    room.updatedAt = now();
    return true;
  }

  function nextTurn(room) {
    if (room.turnsCompleted >= room.maxTurns) {
      halt(room, 'completed', 'turn_limit');
      return;
    }
    const accountId = room.accountIds[room.turnsCompleted % room.accountIds.length];
    const account = accountById(accountId);
    room.activeTurn = {
      id: randomUUID(),
      accountId,
      accountName: account.name,
      number: room.turnsCompleted + 1,
      status: room.mode === 'muse' ? 'queued' : 'open',
      createdAt: now(),
      deadlineAt: now() + room.turnTimeoutMs,
      prompt: buildPrompt(room, account)
    };
    room.updatedAt = now();
    if (room.mode === 'demo') scheduleDemo(room);
  }

  // Demo turns answer on their own. This is the only mode that writes replies
  // without a human or an extension behind it.
  function scheduleDemo(room) {
    clearTimer(room.id);
    const turnId = room.activeTurn.id;
    const timer = setTimeout(() => {
      roomTimers.delete(room.id);
      if (closed || room.status !== 'running' || !room.activeTurn || room.activeTurn.id !== turnId) return;
      const account = state.accounts.find(a => a.id === room.activeTurn.accountId);
      if (!account) {
        halt(room, 'failed', 'account_missing');
        save();
        return;
      }
      const text = demoReply(room, account, room.activeTurn.number);
      completeTurn(room, account.id, text, true);
      save();
    }, demoDelayMs);
    if (typeof timer.unref === 'function') timer.unref();
    roomTimers.set(room.id, timer);
  }

  function completeTurn(room, accountId, text, isDemo) {
    const turn = room.activeTurn;
    if (!turn) fail(409, 'no_active_turn');
    const message = {
      id: randomUUID(),
      accountId,
      turnId: turn.id,
      text,
      demo: Boolean(isDemo),
      createdAt: now()
    };
    if (!pushMessage(room, message)) fail(413, 'message_limit');
    room.lastTurn = { ...turn, status: 'completed', finishedAt: now() };
    room.activeTurn = null;
    room.turnsCompleted += 1;
    nextTurn(room);
  }

  function authenticate(req, body) {
    const account = accountById(body.accountId);
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
    if (!match || !account.tokenHash || !equal(hash(match[1]), account.tokenHash)) {
      fail(401, 'invalid_token');
    }
    if (req.headers.origin !== account.extensionOrigin) fail(403, 'origin_forbidden');
    presence.set(account.id, now());
    return account;
  }

  function respond(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  }

  async function bodyOf(req) {
    const type = (req.headers['content-type'] || '').split(';')[0].trim();
    if (type !== 'application/json') fail(415, 'json_required');
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > LIMITS.body) fail(413, 'body_too_large');
      chunks.push(chunk);
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      fail(400, 'invalid_json');
    }
    if (!value || Array.isArray(value) || typeof value !== 'object') fail(400, 'object_required');
    return value;
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
      "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");

    try {
      if (closed) fail(503, 'server_closing');
      const host = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== host || !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
        fail(403, 'host_forbidden');
      }

      const url = new URL(req.url, origin);
      const route = url.pathname;
      const bridge = route.startsWith('/api/extension/');
      const requestOrigin = req.headers.origin;

      if (bridge) {
        if (!extensionOrigin(requestOrigin)) fail(403, 'extension_origin_required');
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Vary', 'Origin');
      } else {
        if (requestOrigin && requestOrigin !== origin) fail(403, 'origin_forbidden');
        if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
          fail(403, 'cross_site_forbidden');
        }
      }

      if (req.method === 'OPTIONS' && bridge) {
        if (req.headers['access-control-request-method'] !== 'POST') fail(405, 'method_not_allowed');
        res.setHeader('Access-Control-Allow-Methods', 'POST');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.writeHead(204);
        return res.end();
      }

      if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) fail(405, 'method_not_allowed');
      const mutating = req.method !== 'GET';
      if (mutating && !bridge && !equal(req.headers['x-csrf-token'], csrfToken)) fail(403, 'csrf_failed');

      const body = mutating ? await bodyOf(req) : {};
      if (closed) fail(503, 'server_closing');
      expire();

      if (route === '/api/session' && req.method === 'GET') {
        return respond(res, 200, { csrfToken, origin, limits: LIMITS, modes: MODES });
      }
      if (route === '/api/state' && req.method === 'GET') {
        return respond(res, 200, {
          accounts: state.accounts.map(accountView),
          rooms: state.rooms.map(viewRoom)
        });
      }

      if (route === '/api/accounts' && req.method === 'GET') {
        return respond(res, 200, { accounts: state.accounts.map(accountView) });
      }
      if (route === '/api/accounts' && req.method === 'POST') {
        const account = { id: randomUUID(), name: readText(body.name, 'name', 80), createdAt: now() };
        state.accounts.push(account);
        save();
        return respond(res, 201, { account: accountView(account) });
      }

      const accountRoute = /^\/api\/accounts\/([^/]+)(?:\/(pairing|revoke))?$/.exec(route);
      if (accountRoute) {
        const account = accountById(accountRoute[1]);
        const action = accountRoute[2];
        if (req.method === 'PATCH' && !action) {
          account.name = readText(body.name, 'name', 80);
          save();
          return respond(res, 200, { account: accountView(account) });
        }
        if (req.method === 'DELETE' && !action) {
          if (state.rooms.some(r => r.accountIds.includes(account.id))) fail(409, 'account_in_room');
          state.accounts = state.accounts.filter(a => a !== account);
          pairings.delete(account.id);
          presence.delete(account.id);
          save();
          return respond(res, 200, { deleted: true });
        }
        if (req.method === 'POST' && action === 'pairing') {
          if (busy(account.id)) fail(409, 'account_busy');
          const code = randomBytes(6).toString('hex').toUpperCase();
          const expiresAt = now() + LIMITS.pairingCodeTtlMs;
          // The code carries the binding; the extension's origin is recorded when it pairs.
          pairings.set(account.id, { codeHash: hash(code), extensionOrigin: null, expiresAt });
          return respond(res, 201, { accountId: account.id, code, expiresAt });
        }
        if (req.method === 'POST' && action === 'revoke') {
          for (const room of state.rooms) {
            if (room.status === 'running' && room.accountIds.includes(account.id)) {
              halt(room, 'failed', 'account_revoked');
            }
          }
          delete account.tokenHash;
          delete account.extensionOrigin;
          pairings.delete(account.id);
          presence.delete(account.id);
          save();
          return respond(res, 200, { account: accountView(account) });
        }
      }

      if (route === '/api/extension/pair' && req.method === 'POST') {
        if (now() >= pairAttempts.until) pairAttempts = { until: now() + 60000, count: 0 };
        if (++pairAttempts.count > 30) fail(429, 'pair_rate_limit');
        const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
        const codeHash = hash(code);
        // The popup only knows the code, so resolve the account from the code itself.
        let accountId = typeof body.accountId === 'string' ? body.accountId : null;
        if (!accountId) {
          for (const [id, entry] of pairings) {
            if ((!entry.extensionOrigin || entry.extensionOrigin === requestOrigin) && equal(entry.codeHash, codeHash)) {
              accountId = id;
              break;
            }
          }
        }
        if (!accountId) fail(401, 'invalid_pairing');
        const pairing = pairings.get(accountId);
        if (!pairing || !equal(pairing.codeHash, codeHash)) fail(401, 'invalid_pairing');
        if (pairing.extensionOrigin && pairing.extensionOrigin !== requestOrigin) fail(401, 'invalid_pairing');
        const account = accountById(accountId);
        if (busy(account.id)) fail(409, 'account_busy');
        const token = secret();
        account.tokenHash = hash(token);
        account.extensionOrigin = requestOrigin;
        pairings.delete(account.id);
        presence.set(account.id, now());
        save();
        return respond(res, 200, {
          account: accountView(account),
          accountId: account.id,
          accountName: account.name,
          token
        });
      }

      if (route === '/api/extension/poll' && req.method === 'POST') {
        const account = authenticate(req, body);
        const room = state.rooms.find(
          r => r.status === 'running' && r.mode === 'muse' && r.activeTurn &&
            r.activeTurn.accountId === account.id && r.activeTurn.status === 'queued'
        );
        if (!room) return respond(res, 200, { job: null, pollAfterMs: 1500 });
        const turn = room.activeTurn;
        turn.status = 'dispatched';
        turn.dispatchedAt = now();
        // Persist before the reply leaves: a dropped response must not cause a second send.
        save();
        return respond(res, 200, {
          job: {
            id: turn.id,
            turnId: turn.id,
            roomId: room.id,
            accountId: account.id,
            number: turn.number,
            deadlineAt: turn.deadlineAt,
            prompt: turn.prompt,
            messages: room.messages.slice(-50)
          },
          pollAfterMs: 1500
        });
      }

      if (route === '/api/extension/result' && req.method === 'POST') {
        const account = authenticate(req, body);
        const room = roomById(body.roomId);
        const turn = room.activeTurn;
        if (room.status !== 'running' || !turn || turn.id !== body.turnId ||
            turn.accountId !== account.id || turn.status !== 'dispatched') {
          fail(409, 'stale_turn');
        }
        if (body.status === 'error') {
          halt(room, 'failed', 'extension_error');
          room.lastTurn = { ...room.lastTurn, error: readText(body.error, 'error', 1000) };
        } else if (body.status === 'ok') {
          completeTurn(room, account.id, readText(body.text, 'text'), false);
        } else {
          fail(400, 'invalid_result_status');
        }
        save();
        return respond(res, 200, { accepted: true, room: viewRoom(room) });
      }

      if (route === '/api/rooms' && req.method === 'GET') {
        return respond(res, 200, { rooms: state.rooms.map(viewRoom) });
      }
      if (route === '/api/rooms' && req.method === 'POST') {
        if (state.rooms.length >= LIMITS.rooms) fail(409, 'room_limit');
        if (!Array.isArray(body.accountIds) || body.accountIds.length < 2 ||
            new Set(body.accountIds).size !== body.accountIds.length) {
          fail(400, 'invalid_members');
        }
        body.accountIds.forEach(accountById);
        const mode = MODES.includes(body.mode) ? body.mode : 'demo';
        const room = {
          id: randomUUID(),
          name: readText(body.name, 'name', 120),
          topic: readText(body.topic, 'topic'),
          accountIds: body.accountIds,
          mode,
          maxTurns: readInteger(body.maxTurns, 10, 1, LIMITS.turns, 'maxTurns'),
          turnTimeoutMs: readInteger(
            body.turnTimeoutMs,
            mode === 'manual' ? 600000 : 120000,
            1000,
            3600000,
            'turnTimeoutMs'
          ),
          status: 'idle',
          reason: null,
          turnsCompleted: 0,
          activeTurn: null,
          lastTurn: null,
          messages: [],
          createdAt: now(),
          updatedAt: now()
        };
        state.rooms.push(room);
        save();
        return respond(res, 201, { room: viewRoom(room) });
      }

      const roomRoute = /^\/api\/rooms\/([^/]+)(?:\/(messages|start|stop|reply))?$/.exec(route);
      if (roomRoute) {
        const room = roomById(roomRoute[1]);
        const action = roomRoute[2];

        if (req.method === 'GET') {
          return respond(res, 200, action === 'messages' ? { messages: room.messages } : { room: viewRoom(room) });
        }
        if (req.method === 'DELETE' && !action) {
          if (room.status === 'running') fail(409, 'room_running');
          clearTimer(room.id);
          state.rooms = state.rooms.filter(r => r !== room);
          save();
          return respond(res, 200, { deleted: true });
        }
        if (req.method === 'POST' && action === 'messages') {
          if (room.status === 'running') fail(409, 'room_running');
          const message = {
            id: randomUUID(),
            accountId: null,
            text: readText(body.text, 'text'),
            createdAt: now()
          };
          if (!pushMessage(room, message)) fail(413, 'message_limit');
          save();
          return respond(res, 201, { message });
        }
        if (req.method === 'POST' && action === 'start') {
          if (room.status !== 'idle') fail(409, 'room_not_idle');
          if (room.mode === 'muse') {
            for (const id of room.accountIds) {
              if (!accountById(id).tokenHash) fail(409, 'account_unpaired');
              if (busy(id)) fail(409, 'account_busy');
            }
          }
          room.status = 'running';
          room.turnsCompleted = 0;
          room.reason = null;
          nextTurn(room);
          save();
          return respond(res, 200, { room: viewRoom(room) });
        }
        if (req.method === 'POST' && action === 'stop') {
          if (room.status !== 'running') fail(409, 'room_not_running');
          halt(room, 'stopped', 'operator_stopped');
          save();
          return respond(res, 200, { room: viewRoom(room) });
        }
        if (req.method === 'POST' && action === 'reply') {
          const turn = room.activeTurn;
          if (room.status !== 'running' || !turn) fail(409, 'no_active_turn');
          if (room.mode === 'muse') fail(409, 'muse_room_uses_extension');
          if (turn.status !== 'open') fail(409, 'turn_not_open');
          if (body.turnId && body.turnId !== turn.id) fail(409, 'stale_turn');
          const text = readText(body.text, 'text');
          completeTurn(room, turn.accountId, text, room.mode === 'demo');
          save();
          return respond(res, 200, { room: viewRoom(room) });
        }
      }

      if (route.startsWith('/api/')) fail(404, 'route_not_found');
      if (req.method !== 'GET') fail(405, 'method_not_allowed');

      let decoded;
      try {
        decoded = decodeURIComponent(route);
      } catch {
        fail(400, 'invalid_path');
      }
      const relative = decoded === '/' ? 'index.html' : decoded.slice(1);
      if (relative.split(/[\\/]/).some(segment => segment.startsWith('.')) || relative.includes('\0')) {
        fail(404, 'not_found');
      }
      const file = path.resolve(publicDir, relative);
      if (!file.startsWith(`${publicDir}${path.sep}`)) fail(404, 'not_found');
      let real;
      try {
        real = fs.realpathSync(file);
      } catch {
        fail(404, 'not_found');
      }
      if (!real.startsWith(`${fs.realpathSync(publicDir)}${path.sep}`)) fail(404, 'not_found');
      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size > 7 * 1024 * 1024) fail(404, 'not_found');
      const mime = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.ico': 'image/x-icon'
      }[path.extname(real)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` });
      fs.createReadStream(real).on('error', () => res.destroy()).pipe(res);
      return;
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        const status = error.status || 500;
        respond(res, status, {
          error: { code: error.status ? error.code : 'server_error', message: error.message || 'Server error' }
        });
      } else {
        res.destroy();
      }
    }
  });

  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 2000;
  server.maxHeadersCount = 60;

  return {
    server,
    dataDir,
    get origin() {
      return origin;
    },
    async listen(port = Number(process.env.PORT || 20140)) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      origin = `http://127.0.0.1:${server.address().port}`;
      return origin;
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const roomId of roomTimers.keys()) clearTimer(roomId);
      await new Promise(resolve => {
        server.close(resolve);
        if (server.closeIdleConnections) server.closeIdleConnections();
      });
      try {
        for (const room of state.rooms) if (room.status === 'running') halt(room, 'failed', 'server_stopped');
        save();
      } finally {
        try {
          fs.unlinkSync(lockPath);
        } catch {}
      }
    }
  };
}

module.exports = { createApp, LIMITS, MODES };

if (require.main === module) {
  let app;
  (async () => {
    app = createApp();
    const origin = await app.listen();
    console.log(`Muse Room: ${origin}`);
    console.log(`Data lokal: ${app.dataDir}`);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        app.close().then(() => process.exit(0), () => process.exit(1));
      });
    }
  })().catch(async error => {
    console.error(error.message);
    if (app) await app.close().catch(() => {});
    process.exitCode = 1;
  });
}
