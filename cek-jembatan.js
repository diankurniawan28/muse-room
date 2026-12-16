'use strict';

// Pemeriksa mandiri untuk Muse Room dan jembatan ekstensi muse.ai.
// Tidak membaca password, cookie, atau token asli pengguna.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('./server');

const REQUIRED_EXTENSION_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'popup.html',
  'popup.js'
];

const VERIFIED_SELECTORS = [
  'textarea[aria-label="Message"]',
  'button[aria-label="Send"]',
  'button[aria-label="Stop"]',
  '[data-hatch-assistant-message-body="true"]',
  'https://muse.ai/thread/new'
];

function parseArgs(argv) {
  const defaultPort = Number(process.env.PORT || 20140);
  const options = {
    url: `http://127.0.0.1:${Number.isInteger(defaultPort) && defaultPort > 0 ? defaultPort : 20140}`,
    localTest: false,
    strict: false,
    skipNetwork: false,
    json: false,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--uji-lokal') options.localTest = true;
    else if (arg === '--ketat') options.strict = true;
    else if (arg === '--tanpa-internet') options.skipNetwork = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--bantuan' || arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--url' && argv[i + 1]) {
      options.url = argv[i + 1].replace(/\/+$/, '');
      i += 1;
    } else if (arg.startsWith('--url=')) {
      options.url = arg.slice('--url='.length).replace(/\/+$/, '');
    } else {
      throw new Error(`Opsi tidak dikenal: ${arg}`);
    }
  }
  return options;
}

function checkExtensionFiles(extDir = path.join(__dirname, 'extension')) {
  const missing = [];
  for (const file of REQUIRED_EXTENSION_FILES) {
    const full = path.join(extDir, file);
    if (!fs.existsSync(full) || fs.statSync(full).size === 0) missing.push(file);
  }
  if (missing.length) {
    return { ok: false, error: `Berkas ekstensi hilang atau kosong: ${missing.join(', ')}` };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  } catch (error) {
    return { ok: false, error: `manifest.json tidak valid: ${error.message}` };
  }

  const hosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  const hasMuseHost = hosts.some(h => h.includes('muse.ai'));
  const hasLocalHost = hosts.some(h => h.includes('127.0.0.1'));
  const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  const injectsContent = scripts.some(
    s => Array.isArray(s.matches) && s.matches.some(m => m.includes('muse.ai')) &&
      Array.isArray(s.js) && s.js.includes('content.js')
  );

  if (manifest.manifest_version !== 3 || !hasMuseHost || !hasLocalHost || !injectsContent) {
    return {
      ok: false,
      error: 'manifest.json belum lengkap (butuh MV3, izin host 127.0.0.1 & muse.ai, dan content.js).'
    };
  }

  const content = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');
  const missingSelectors = VERIFIED_SELECTORS.filter(sel => !content.includes(sel));
  if (missingSelectors.length) {
    return {
      ok: false,
      error: `Selector muse.ai di content.js tidak lengkap: ${missingSelectors.join(', ')}`
    };
  }

  return {
    ok: true,
    version: manifest.version || '0.0.0',
    selectorsVerified: VERIFIED_SELECTORS.length
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkServer(baseUrl) {
  let sessionRes;
  try {
    sessionRes = await fetchWithTimeout(`${baseUrl}/api/session`, {}, 3000);
  } catch (error) {
    const reason = error.name === 'AbortError' ? 'timeout' : (error.cause?.code || error.message);
    return { ok: false, reachable: false, error: `Server tidak merespons (${reason}).` };
  }

  if (!sessionRes.ok) {
    return { ok: false, reachable: true, error: `/api/session mengembalikan HTTP ${sessionRes.status}.` };
  }
  const session = await sessionRes.json().catch(() => null);
  if (!session || !session.csrfToken) {
    return { ok: false, reachable: true, error: 'Respons /api/session bukan dari Muse Room.' };
  }

  const stateRes = await fetchWithTimeout(`${baseUrl}/api/state`, {}, 3000);
  if (!stateRes.ok) {
    return { ok: false, reachable: true, error: `/api/state mengembalikan HTTP ${stateRes.status}.` };
  }
  const state = await stateRes.json();
  const now = Date.now();
  const accounts = (state.accounts || []).map(a => ({
    id: a.id,
    name: a.name,
    paired: Boolean(a.paired),
    online: Boolean(a.online),
    lastSeenSec: a.lastSeenAt ? Math.max(0, Math.round((now - a.lastSeenAt) / 1000)) : null,
    extensionId: a.extensionOrigin ? a.extensionOrigin.replace(/^chrome-extension:\/\//, '').slice(0, 8) : null
  }));

  const rooms = (state.rooms || []).map(r => ({
    id: r.id,
    name: r.name,
    mode: r.mode,
    status: r.status,
    reason: r.reason || null,
    turnsCompleted: r.turnsCompleted,
    maxTurns: r.maxTurns,
    lastError: r.lastTurn && r.lastTurn.error ? r.lastTurn.error : null
  }));

  return {
    ok: true,
    reachable: true,
    url: baseUrl,
    accounts,
    pairedCount: accounts.filter(a => a.paired).length,
    onlineCount: accounts.filter(a => a.paired && a.online).length,
    rooms
  };
}

async function checkMuseReachable(targetUrl = 'https://muse.ai/') {
  try {
    const res = await fetchWithTimeout(targetUrl, { method: 'HEAD', redirect: 'manual' }, 5000);
    return { ok: res.status > 0 && res.status < 500, status: res.status };
  } catch (error) {
    const reason = error.name === 'AbortError' ? 'timeout' : (error.cause?.code || error.message);
    return { ok: false, error: reason };
  }
}

async function runLocalLoopTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-cek-'));
  const app = createApp({ dataDir: dir, demoDelayMs: 20 });
  const extOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  try {
    await app.listen(0);
    const session = await (await fetch(`${app.origin}/api/session`)).json();
    const api = async (route, method = 'GET', body) => {
      const res = await fetch(`${app.origin}${route}`, {
        method,
        headers: {
          Origin: app.origin,
          'X-CSRF-Token': session.csrfToken,
          ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' })
        },
        body: method === 'GET' ? undefined : JSON.stringify(body || {})
      });
      const data = await res.json();
      if (!res.ok) throw new Error(`${route} ${res.status} ${JSON.stringify(data)}`);
      return data;
    };

    const state = await api('/api/state');
    const pairTwo = state.accounts.slice(0, 2);
    const tokens = [];
    for (const acc of pairTwo) {
      const { code } = await api(`/api/accounts/${acc.id}/pairing`, 'POST', {});
      const pairRes = await fetch(`${app.origin}/api/extension/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: extOrigin },
        body: JSON.stringify({ code, accountId: acc.id })
      });
      const pairData = await pairRes.json();
      if (!pairRes.ok) throw new Error(`pair ${pairRes.status}`);
      tokens.push({ accountId: acc.id, name: acc.name, token: pairData.token });
    }

    const { room } = await api('/api/rooms', 'POST', {
      name: 'Uji mandiri',
      topic: 'Tes putaran lokal',
      accountIds: tokens.map(t => t.accountId),
      mode: 'muse',
      maxTurns: 2,
      turnTimeoutMs: 10000
    });
    await api(`/api/rooms/${room.id}/start`, 'POST', {});

    const poll = async t => {
      const res = await fetch(`${app.origin}/api/extension/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: extOrigin, Authorization: `Bearer ${t.token}` },
        body: JSON.stringify({ accountId: t.accountId })
      });
      return (await res.json()).job;
    };
    const sendResult = async (t, job, text) => {
      const res = await fetch(`${app.origin}/api/extension/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: extOrigin, Authorization: `Bearer ${t.token}` },
        body: JSON.stringify({ accountId: t.accountId, roomId: room.id, turnId: job.turnId, status: 'ok', text })
      });
      if (!res.ok) throw new Error(`result ${res.status}`);
    };

    const job1 = await poll(tokens[0]);
    if (!job1 || job1.number !== 1) throw new Error('Giliran 1 tidak keluar');
    await sendResult(tokens[0], job1, 'Balasan uji satu');

    const job2 = await poll(tokens[1]);
    if (!job2 || job2.number !== 2 || !job2.prompt.includes('Balasan uji satu')) {
      throw new Error('Giliran 2 tidak membawa konteks giliran 1');
    }
    await sendResult(tokens[1], job2, 'Balasan uji dua');

    const finalState = await api('/api/state');
    const done = finalState.rooms.find(r => r.id === room.id);
    if (!done || done.status !== 'completed' || done.turnsCompleted !== 2) {
      throw new Error(`Status akhir ruang tidak sesuai: ${done && done.status}`);
    }
    return { ok: true, turns: done.turnsCompleted };
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function formatReport(report) {
  const lines = [];
  lines.push('=== Pemeriksaan Jembatan Muse Room ===');
  lines.push('');

  if (report.extension.ok) {
    lines.push(`[OK] Berkas ekstensi lengkap (v${report.extension.version}, ${report.extension.selectorsVerified} selector muse.ai ada)`);
  } else {
    lines.push(`[GAGAL] Berkas ekstensi: ${report.extension.error}`);
  }

  if (report.network) {
    if (report.network.ok) {
      lines.push(`[OK] Situs muse.ai terjangkau (HTTP ${report.network.status})`);
    } else {
      lines.push(`[PERINGATAN] Situs muse.ai belum terjangkau (${report.network.error})`);
    }
  }

  if (report.server.ok) {
    lines.push(`[OK] Server Muse Room hidup di ${report.server.url}`);
    lines.push(`     Peserta: ${report.server.accounts.length} total, ${report.server.pairedCount} terpasang, ${report.server.onlineCount} online sekarang`);
    lines.push('');
    lines.push('Daftar peserta:');
    for (const acc of report.server.accounts) {
      const pairLabel = acc.paired ? 'terpasang' : 'belum dipasang';
      let connLabel = 'belum pernah terhubung';
      if (acc.online) connLabel = 'ONLINE';
      else if (acc.lastSeenSec !== null) connLabel = `offline (${acc.lastSeenSec} dtk lalu)`;
      const extTag = acc.extensionId ? ` [ext:${acc.extensionId}]` : '';
      lines.push(`  - ${acc.name}: ${pairLabel}, ${connLabel}${extTag}`);
    }

    const activeOrFailed = report.server.rooms.filter(r => r.status === 'running' || r.status === 'failed');
    if (activeOrFailed.length) {
      lines.push('');
      lines.push('Ruang berjalan / gagal:');
      for (const r of activeOrFailed) {
        const detail = [r.status, r.reason, r.lastError].filter(Boolean).join(' - ');
        lines.push(`  - ${r.name} (${r.mode}, ${r.turnsCompleted}/${r.maxTurns}): ${detail}`);
      }
    }
  } else {
    lines.push(`[GAGAL] Server Muse Room: ${report.server.error}`);
    lines.push('        Jalankan dulu di terminal lain: node server.js');
  }

  if (report.localTest) {
    if (report.localTest.ok) {
      lines.push('');
      lines.push(`[OK] Uji putaran lokal terisolasi lolos (${report.localTest.turns} giliran selesai)`);
    } else {
      lines.push('');
      lines.push(`[GAGAL] Uji putaran lokal: ${report.localTest.error}`);
    }
  }

  lines.push('');
  lines.push('Kesimpulan:');
  if (!report.extension.ok) {
    lines.push('  Perbaiki berkas di folder extension/ terlebih dahulu.');
  } else if (!report.server.ok) {
    lines.push('  Nyalakan server dengan "node server.js", lalu jalankan ulang "node cek-jembatan.js".');
  } else if (report.server.onlineCount >= 2) {
    lines.push(`  Siap dipakai: ${report.server.onlineCount} akun online dan siap bergiliran di mode "Ekstensi muse.ai".`);
  } else if (report.server.pairedCount >= 2) {
    lines.push('  Sudah ada >=2 akun terpasang, tapi belum cukup yang online. Buka profil Chrome masing-masing dan pastikan tab muse.ai terbuka.');
  } else {
    lines.push('  Server dan ekstensi siap, tinggal pasangkan minimal 2 profil Chrome lewat tombol "Kode" di halaman Muse Room.');
  }

  return lines.join('\n');
}

async function runCheck(options) {
  const extension = checkExtensionFiles();
  const server = await checkServer(options.url);
  const network = options.skipNetwork ? null : await checkMuseReachable();
  let localTest = null;
  if (options.localTest) {
    try {
      localTest = await runLocalLoopTest();
    } catch (error) {
      localTest = { ok: false, error: error.message };
    }
  }

  const readyForLive = extension.ok && server.ok && server.onlineCount >= 2;
  const ok = extension.ok && server.ok && (!localTest || localTest.ok) && (!options.strict || readyForLive);

  return {
    ok,
    readyForLive,
    extension,
    server,
    network,
    localTest
  };
}

function helpText() {
  return [
    'Pemakaian: node cek-jembatan.js [opsi]',
    '',
    'Opsi:',
    '  --url <alamat>     Alamat server Muse Room (default http://127.0.0.1:20140)',
    '  --uji-lokal        Jalankan simulasi 2 giliran di server sementara (aman, tidak ubah data)',
    '  --ketat            Keluar dengan kode 1 jika belum ada minimal 2 akun online',
    '  --tanpa-internet   Lewati pemeriksaan koneksi ke https://muse.ai/',
    '  --json             Tampilkan hasil dalam format JSON',
    '  -h, --bantuan      Tampilkan bantuan ini'
  ].join('\n');
}

module.exports = {
  parseArgs,
  checkExtensionFiles,
  checkServer,
  checkMuseReachable,
  runLocalLoopTest,
  runCheck,
  formatReport
};

if (require.main === module) {
  (async () => {
    let options;
    try {
      options = parseArgs(process.argv.slice(2));
    } catch (error) {
      console.error(error.message);
      console.error(helpText());
      process.exit(2);
    }
    if (options.help) {
      console.log(helpText());
      return;
    }
    const report = await runCheck(options);
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatReport(report));
    if (!report.ok) process.exitCode = 1;
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
