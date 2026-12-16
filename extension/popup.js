const serverInput = document.getElementById('serverUrl');
const pairInput = document.getElementById('pairCode');
const pairBtn = document.getElementById('pairBtn');
const testBtn = document.getElementById('testBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const statusEl = document.getElementById('status');
const diagEl = document.getElementById('diag');

function show(text, tone) {
  statusEl.textContent = text;
  if (tone) statusEl.dataset.tone = tone;
  else delete statusEl.dataset.tone;
}

async function refresh() {
  const s = await chrome.storage.local.get([
    'server', 'accountId', 'accountName', 'accountToken', 'status', 'statusTone'
  ]);
  if (s.server) serverInput.value = s.server;
  if (s.accountToken) {
    pairBtn.textContent = 'Ganti pasangan';
    show(`Terpasang sebagai ${s.accountName || s.accountId}. ${s.status || ''}`.trim(), s.statusTone);
  } else {
    pairBtn.textContent = 'Pasangkan profil ini';
    show('Belum terpasang. Tempel kode dari halaman Muse Room.');
  }
}

async function pair() {
  const server = (serverInput.value.trim() || 'http://127.0.0.1:20140').replace(/\/$/, '');
  const code = pairInput.value.trim().toUpperCase();
  if (!code) {
    show('Kode masih kosong.', 'warn');
    return;
  }
  pairBtn.disabled = true;
  try {
    const response = await fetch(`${server}/api/extension/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const code2 = data && data.error ? data.error.code : `http_${response.status}`;
      throw new Error(code2 === 'invalid_pairing' ? 'Kode salah atau sudah kedaluwarsa.' : code2);
    }
    await chrome.storage.local.set({
      server,
      accountToken: data.token,
      accountId: data.accountId,
      accountName: data.accountName,
      status: 'Terpasang, menunggu giliran.'
    });
    pairInput.value = '';
    await refresh();
  } catch (error) {
    show(`Gagal memasangkan: ${error.message}`, 'warn');
  } finally {
    pairBtn.disabled = false;
  }
}

async function testTab() {
  testBtn.disabled = true;
  try {
    const tabs = await chrome.tabs.query({ url: 'https://muse.ai/*' });
    diagEl.textContent = `${tabs.length} tab muse.ai di profil ini.`;
    if (!tabs.length) return;
    const reply = await chrome.tabs.sendMessage(tabs[0].id, { type: 'muse-room-ping' }).catch(() => null);
    if (!reply) {
      diagEl.textContent += ' Halaman belum siap, muat ulang tab muse.ai.';
      return;
    }
    const d = reply.diagnostics || {};
    diagEl.textContent +=
      ` Kolom tulis: ${d.composer ? 'ada' : 'tidak ada'}, ` +
      `tombol kirim: ${d.send ? 'ada' : 'tidak ada'}, ` +
      `thread baru: ${d.newSideChat ? 'ada' : 'tidak ada'}, ` +
      `balasan terbaca: ${d.replies} blok.`;
  } finally {
    testBtn.disabled = false;
  }
}

async function disconnect() {
  await chrome.storage.local.remove(['accountToken', 'accountId', 'accountName', 'status', 'statusTone']);
  diagEl.textContent = '';
  await refresh();
}

pairBtn.addEventListener('click', pair);
testBtn.addEventListener('click', testTab);
disconnectBtn.addEventListener('click', disconnect);
refresh();
