'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');

const dirs = [];

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-test-'));
  dirs.push(dir);
  return dir;
}

async function boot(extra = {}) {
  const dir = tempDir();
  const app = createApp({
    dataDir: dir,
    publicDir: path.join(dir, 'missing-public'),
    demoDelayMs: 20,
    ...extra
  });
  await app.listen(0);
  return app;
}

test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function call(app, route, { method = 'GET', body, origin, headers = {}, accountId } = {}) {
  const session = await (await fetch(`${app.origin}/api/session`)).json();
  const ext = route.startsWith('/api/extension/');
  const payload = accountId ? { ...body, accountId } : body;
  return fetch(`${app.origin}${route}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      ...(ext
        ? { Origin: origin || 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
        : { Origin: app.origin, 'X-CSRF-Token': session.csrfToken }),
      ...headers
    },
    body: method === 'GET' ? undefined : JSON.stringify(payload || {})
  });
}

const json = async response => ({ status: response.status, body: await response.json() });

async function ok(app, route, options) {
  const result = await json(await call(app, route, options));
  assert.ok(result.status >= 200 && result.status < 300, `${route} ${JSON.stringify(result.body)}`);
  return result.body;
}

async function addAccounts(app, count, prefix = 'Muse') {
  const accounts = [];
  for (let i = 0; i < count; i++) {
    accounts.push((await ok(app, '/api/accounts', { method: 'POST', body: { name: `${prefix} ${i + 1}` } })).account);
  }
  return accounts;
}

async function createRoom(app, count, extra = {}) {
  const accounts = await addAccounts(app, count);
  return {
    accounts,
    room: (await ok(app, '/api/rooms', {
      method: 'POST',
      body: {
        name: 'Debat',
        topic: 'Topik ruang',
        accountIds: accounts.map(a => a.id),
        mode: 'demo',
        maxTurns: 4,
        turnTimeoutMs: 1000,
        ...extra
      }
    })).room
  };
}

async function pair(app, accountId, origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') {
  const { code } = await ok(app, `/api/accounts/${accountId}/pairing`, {
    method: 'POST',
    body: { extensionOrigin: origin }
  });
  return (await ok(app, '/api/extension/pair', { method: 'POST', body: { accountId, code }, origin })).token;
}

const bearer = token => ({ Authorization: `Bearer ${token}` });

test('menolak Host yang bukan loopback', async () => {
  const app = await boot();
  try {
    const session = await (await fetch(`${app.origin}/api/session`)).json();
    const port = Number(new URL(app.origin).port);
    const status = await new Promise((resolve, reject) => {
      const req = require('node:http').request({
        host: '127.0.0.1',
        port,
        path: '/api/state',
        method: 'GET',
        headers: { Host: 'evil.example', Origin: app.origin, 'X-CSRF-Token': session.csrfToken }
      }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await app.close();
  }
});

test('menolak mutasi tanpa CSRF dan origin asing', async () => {
  const app = await boot();
  try {
    const noToken = await fetch(`${app.origin}/api/accounts`, {
      method: 'POST',
      headers: { Origin: app.origin, 'Content-Type': 'application/json' },
      body: '{"name":"X"}'
    });
    assert.equal(noToken.status, 403);
    const crossOrigin = await call(app, '/api/accounts', {
      method: 'POST',
      body: { name: 'X' },
      headers: { Origin: 'http://evil.example' }
    });
    assert.equal(crossOrigin.status, 403);
  } finally {
    await app.close();
  }
});

test('instalasi baru punya lima peserta dan bisa menambah serta memakai lebih dari 50', async () => {
  const app = await boot();
  try {
    const initial = await ok(app, '/api/state');
    assert.deepEqual(initial.accounts.map(a => a.name), ['Muse 1', 'Muse 2', 'Muse 3', 'Muse 4', 'Muse 5']);
    assert.ok(initial.accounts.every(a => !a.paired));
    const added = await addAccounts(app, 50, 'Tambahan');
    const accounts = [...initial.accounts, ...added];
    const state = await ok(app, '/api/state');
    assert.equal(state.accounts.length, 55);
    const { room } = await ok(app, '/api/rooms', {
      method: 'POST',
      body: { name: 'Banyak peserta', topic: 'Topik', accountIds: accounts.map(a => a.id), mode: 'demo', maxTurns: 55 }
    });
    assert.equal(room.accountIds.length, 55);
  } finally {
    await app.close();
  }
});

test('data yang sudah ada tidak diisi ulang saat server dimulai kembali', async () => {
  const dir = tempDir();
  const first = createApp({ dataDir: dir });
  await first.listen(0);
  const initial = await ok(first, '/api/state');
  for (const account of initial.accounts) {
    await ok(first, `/api/accounts/${account.id}`, { method: 'DELETE' });
  }
  await first.close();
  const second = createApp({ dataDir: dir });
  await second.listen(0);
  try {
    assert.equal((await ok(second, '/api/state')).accounts.length, 0);
  } finally {
    await second.close();
  }
});

test('pairing lewat kode saja, token tidak tersimpan mentah, origin terikat saat dipakai', async () => {
  const app = await boot();
  try {
    const { account } = await ok(app, '/api/accounts', { method: 'POST', body: { name: 'Muse' } });
    const origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const { code } = await ok(app, `/api/accounts/${account.id}/pairing`, { method: 'POST', body: {} });
    assert.match(code, /^[0-9A-F]{12}$/);

    const wrongCode = await call(app, '/api/extension/pair', {
      method: 'POST',
      body: { code: 'X'.repeat(12) },
      origin
    });
    assert.equal(wrongCode.status, 401);

    const paired = await ok(app, '/api/extension/pair', { method: 'POST', body: { code }, origin });
    assert.match(paired.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(paired.accountName, 'Muse');

    const stored = fs.readFileSync(path.join(app.dataDir, 'state.json'), 'utf8');
    assert.ok(!stored.includes(paired.token), 'token hanya disimpan sebagai hash');

    const reuse = await call(app, '/api/extension/pair', { method: 'POST', body: { code }, origin });
    assert.equal(reuse.status, 401, 'kode sekali pakai');

    const newCode = (await ok(app, `/api/accounts/${account.id}/pairing`, { method: 'POST', body: {} })).code;
    const otherOrigin = 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const fromOther = await ok(app, '/api/extension/pair', {
      method: 'POST',
      body: { code: newCode },
      origin: otherOrigin
    });
    const seen = await call(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: account.id },
      origin,
      headers: bearer(fromOther.token)
    });
    assert.equal(seen.status, 403, 'token hanya berlaku dari origin yang memasangnya');
  } finally {
    await app.close();
  }
});

test('mode demo menyelesaikan giliran otomatis sampai batas', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 3, { maxTurns: 4, turnTimeoutMs: 5000 });
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    await new Promise(resolve => setTimeout(resolve, 160));
    const detail = await ok(app, `/api/rooms/${room.id}`);
    assert.equal(detail.room.status, 'completed');
    assert.equal(detail.room.messages.length, 4);
    for (const message of detail.room.messages) assert.equal(message.demo, true);
  } finally {
    await app.close();
  }
});

test('mode manual: giliran berurutan mengikuti balasan yang dikirim', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 3, { mode: 'manual', maxTurns: 3, turnTimeoutMs: 5000 });
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    for (let i = 0; i < 3; i++) {
      const detail = await ok(app, `/api/rooms/${room.id}`);
      const turn = detail.room.activeTurn;
      assert.ok(turn, `giliran ${i + 1} harus ada`);
      assert.equal(turn.accountId, room.accountIds[i]);
      assert.ok(turn.prompt.includes('Topik ruang'));
      await ok(app, `/api/rooms/${room.id}/reply`, {
        method: 'POST',
        body: { text: `Balasan peserta ${i + 1}` }
      });
    }
    const done = await ok(app, `/api/rooms/${room.id}`);
    assert.equal(done.room.status, 'completed');
    assert.equal(done.room.messages.length, 3);
  } finally {
    await app.close();
  }
});

test('mode manual: giliran ganda ditolak', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'manual', maxTurns: 2, turnTimeoutMs: 5000 });
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    const firstTurn = (await ok(app, `/api/rooms/${room.id}`)).room.activeTurn.id;
    await ok(app, `/api/rooms/${room.id}/reply`, {
      method: 'POST',
      body: { turnId: firstTurn, text: 'pertama' }
    });
    const stale = await call(app, `/api/rooms/${room.id}/reply`, {
      method: 'POST',
      body: { turnId: firstTurn, text: 'balasan ganda' }
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, 'stale_turn');
  } finally {
    await app.close();
  }
});

test('mode manual: timeout menggagalkan ruang tanpa mengulang giliran', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'manual', maxTurns: 2, turnTimeoutMs: 1200 });
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    await new Promise(resolve => setTimeout(resolve, 1500));
    const detail = await ok(app, `/api/rooms/${room.id}`);
    assert.equal(detail.room.status, 'failed');
    assert.equal(detail.room.reason, 'turn_timeout');
  } finally {
    await app.close();
  }
});

test('stop menghentikan ruang dan menolak balasan terlambat', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'manual', maxTurns: 3, turnTimeoutMs: 5000 });
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    await ok(app, `/api/rooms/${room.id}/stop`, { method: 'POST', body: {} });
    const late = await call(app, `/api/rooms/${room.id}/reply`, { method: 'POST', body: { text: 'telat' } });
    assert.equal(late.status, 409);
    const detail = await ok(app, `/api/rooms/${room.id}`);
    assert.equal(detail.room.status, 'stopped');
    assert.equal(detail.room.reason, 'operator_stopped');
  } finally {
    await app.close();
  }
});

test('mode ekstensi: tugas hanya sekali, hasil lanjut ke giliran berikutnya', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'muse', maxTurns: 2, turnTimeoutMs: 5000 });
    const tokens = [await pair(app, room.accountIds[0]), await pair(app, room.accountIds[1])];
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });

    const noToken = await call(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: room.accountIds[0] }
    });
    assert.equal(noToken.status, 401);

    const job = (await ok(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: room.accountIds[0] },
      headers: bearer(tokens[0])
    })).job;
    assert.equal(job.accountId, room.accountIds[0]);
    assert.equal(job.number, 1);

    const again = await ok(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: room.accountIds[0] },
      headers: bearer(tokens[0])
    });
    assert.equal(again.job, null, 'pekerjaan yang sudah diambil tidak dikirim ulang');

    await ok(app, '/api/extension/result', {
      method: 'POST',
      body: { roomId: room.id, turnId: job.turnId, status: 'ok', text: 'Halo dari akun pertama' },
      accountId: room.accountIds[0],
      headers: bearer(tokens[0])
    });

    const next = (await ok(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: room.accountIds[1] },
      headers: bearer(tokens[1])
    })).job;
    assert.equal(next.accountId, room.accountIds[1]);
    assert.match(next.prompt, /Halo dari akun pertama/);

    const manual = await call(app, `/api/rooms/${room.id}/reply`, {
      method: 'POST',
      body: { text: 'harusnya ditolak' }
    });
    assert.equal(manual.status, 409);
  } finally {
    await app.close();
  }
});

test('mode ekstensi: hasil error menghentikan ruang', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'muse', maxTurns: 2, turnTimeoutMs: 5000 });
    const token = await pair(app, room.accountIds[0]);
    await pair(app, room.accountIds[1]);
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    const job = (await ok(app, '/api/extension/poll', {
      method: 'POST',
      body: { accountId: room.accountIds[0] },
      headers: bearer(token)
    })).job;
    await ok(app, '/api/extension/result', {
      method: 'POST',
      body: { roomId: room.id, turnId: job.turnId, status: 'error', error: 'tab muse tertutup' },
      accountId: room.accountIds[0],
      headers: bearer(token)
    });
    const detail = await ok(app, `/api/rooms/${room.id}`);
    assert.equal(detail.room.status, 'failed');
    assert.equal(detail.room.reason, 'extension_error');
    assert.equal(detail.room.lastTurn.error, 'tab muse tertutup');
  } finally {
    await app.close();
  }
});

test('mode ekstensi: ruang tidak bisa dimulai sebelum semua akun terpasang', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'muse' });
    const response = await call(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'account_unpaired');
  } finally {
    await app.close();
  }
});

test('pesan manusia hanya diterima saat ruang tidak berjalan', async () => {
  const app = await boot();
  try {
    const { room } = await createRoom(app, 2, { mode: 'manual', maxTurns: 1, turnTimeoutMs: 5000 });
    const before = await ok(app, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      body: { text: 'Tolong bahas sisi biaya dulu' }
    });
    assert.equal(before.message.accountId, null);
    await ok(app, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    const running = await call(app, `/api/rooms/${room.id}/messages`, {
      method: 'POST',
      body: { text: 'harusnya ditolak' }
    });
    assert.equal(running.status, 409);
  } finally {
    await app.close();
  }
});

test('restart menandai ruang berjalan sebagai gagal', async () => {
  const dir = tempDir();
  const first = createApp({ dataDir: dir, publicDir: path.join(dir, 'none'), demoDelayMs: 20 });
  await first.listen(0);
  const { room, accounts } = await createRoom(first, 2, { mode: 'manual', maxTurns: 2, turnTimeoutMs: 5000 });
  await ok(first, `/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
  await first.close();

  // Copy the saved state and force the room back to running, as a killed process would leave it.
  const statePath = path.join(dir, 'state.json');
  const crashed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const stuck = crashed.rooms.find(r => r.id === room.id);
  stuck.status = 'running';
  stuck.activeTurn = {
    id: 'turn-crash',
    accountId: accounts[0].id,
    accountName: accounts[0].name,
    number: 1,
    status: 'open',
    createdAt: Date.now(),
    deadlineAt: Date.now() + 60000,
    prompt: 'x'
  };
  fs.writeFileSync(statePath, JSON.stringify(crashed));

  const second = createApp({ dataDir: dir, publicDir: path.join(dir, 'none'), demoDelayMs: 20 });
  await second.listen(0);
  try {
    const detail = await ok(second, `/api/rooms/${room.id}`);
    assert.equal(detail.room.status, 'failed');
    assert.equal(detail.room.reason, 'server_restarted');
    assert.equal(detail.room.activeTurn, null);
  } finally {
    await second.close();
  }
});

test('halaman web dilayani dan API tidak diketahui ditolak', async () => {
  const app = await boot({ publicDir: path.join(__dirname, '..', 'public') });
  try {
    const home = await fetch(`${app.origin}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    const html = await home.text();
    assert.match(html, /Muse Room/);
    const traversal = await fetch(`${app.origin}/../server.js`);
    assert.equal(traversal.status, 404);
    const unknown = await call(app, '/api/nope');
    assert.equal(unknown.status, 404);
  } finally {
    await app.close();
  }
});
