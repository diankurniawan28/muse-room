'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server');
const {
  parseArgs,
  checkExtensionFiles,
  checkServer,
  runLocalLoopTest,
  runCheck,
  formatReport
} = require('../cek-jembatan');

const dirs = [];

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-cek-test-'));
  dirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('parseArgs membaca opsi url, uji-lokal, ketat, dan tanpa-internet', () => {
  const opts = parseArgs(['--url', 'http://127.0.0.1:29999/', '--uji-lokal', '--ketat', '--tanpa-internet', '--json']);
  assert.equal(opts.url, 'http://127.0.0.1:29999');
  assert.equal(opts.localTest, true);
  assert.equal(opts.strict, true);
  assert.equal(opts.skipNetwork, true);
  assert.equal(opts.json, true);
});

test('checkExtensionFiles memverifikasi berkas ekstensi dan selector muse.ai', () => {
  const res = checkExtensionFiles(path.join(__dirname, '..', 'extension'));
  assert.equal(res.ok, true);
  assert.equal(res.selectorsVerified, 5);

  const broken = tempDir();
  const bad = checkExtensionFiles(broken);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /hilang/);
});

test('runLocalLoopTest menyelesaikan simulasi dua giliran tanpa menyentuh data asli', async () => {
  const res = await runLocalLoopTest();
  assert.equal(res.ok, true);
  assert.equal(res.turns, 2);
});

test('runCheck melaporkan peserta terpasang, online, dan mode ketat', async () => {
  const dir = tempDir();
  const app = createApp({ dataDir: dir, demoDelayMs: 20 });
  await app.listen(0);
  try {
    const before = await runCheck({
      url: app.origin,
      localTest: false,
      strict: true,
      skipNetwork: true
    });
    assert.equal(before.server.ok, true);
    assert.equal(before.server.accounts.length, 5);
    assert.equal(before.server.onlineCount, 0);
    assert.equal(before.readyForLive, false);
    assert.equal(before.ok, false, 'mode ketat gagal saat belum ada 2 akun online');

    const session = await (await fetch(`${app.origin}/api/session`)).json();
    const state = await (await fetch(`${app.origin}/api/state`)).json();
    const extOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    for (const acc of state.accounts.slice(0, 2)) {
      const pairCodeRes = await fetch(`${app.origin}/api/accounts/${acc.id}/pairing`, {
        method: 'POST',
        headers: { Origin: app.origin, 'X-CSRF-Token': session.csrfToken, 'Content-Type': 'application/json' },
        body: '{}'
      });
      const { code } = await pairCodeRes.json();
      const pairRes = await fetch(`${app.origin}/api/extension/pair`, {
        method: 'POST',
        headers: { Origin: extOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, accountId: acc.id })
      });
      assert.equal(pairRes.status, 200);
    }

    const after = await runCheck({
      url: app.origin,
      localTest: true,
      strict: true,
      skipNetwork: true
    });
    assert.equal(after.server.pairedCount, 2);
    assert.equal(after.server.onlineCount, 2);
    assert.equal(after.readyForLive, true);
    assert.equal(after.ok, true);
    assert.equal(after.localTest.ok, true);

    const text = formatReport(after);
    assert.match(text, /Siap dipakai: 2 akun online/);
    assert.match(text, /Muse 1: terpasang, ONLINE/);
  } finally {
    await app.close();
  }
});

test('checkServer melaporkan jelas saat server tidak hidup', async () => {
  const res = await checkServer('http://127.0.0.1:1');
  assert.equal(res.ok, false);
  assert.equal(res.reachable, false);
});
