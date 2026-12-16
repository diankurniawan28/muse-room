'use strict';

// Muse Room front end. Talks only to the local server on the same origin.

const el = id => document.getElementById(id);
const state = {
  csrf: null,
  accounts: [],
  rooms: [],
  selectedRoomId: null,
  theme: 'paper',
  polling: null
};

let toastTimer = null;

function showError(node, message) {
  if (!node) return;
  if (message) {
    node.textContent = message;
    node.hidden = false;
  } else {
    node.textContent = '';
    node.hidden = true;
  }
}

async function api(path, options = {}) {
  const method = options.method || 'GET';
  const headers = {};
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = state.csrf;
  }
  const response = await fetch(path, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(options.body || {})
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const code = payload && payload.error ? payload.error.code : `http_${response.status}`;
    const error = new Error(code);
    error.code = code;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function timeOf(iso) {
  try {
    return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function initials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function setConn(text, tone) {
  const node = el('conn');
  node.textContent = text;
  if (tone) node.dataset.state = tone;
  else delete node.dataset.state;
}

/* Theme */

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const button = el('themeBtn');
  button.textContent = theme === 'ink' ? 'Terang' : 'Gelap';
  button.setAttribute('aria-label', theme === 'ink' ? 'Ganti ke tema terang' : 'Ganti ke tema gelap');
  try {
    localStorage.setItem('muse-room-theme', theme);
  } catch {}
}

/* Accounts */

function renderAccounts() {
  const list = el('accountList');
  const empty = el('accountEmpty');
  list.textContent = '';
  el('accountCount').textContent = `${state.accounts.length} peserta`;
  empty.hidden = state.accounts.length > 0;
  const nameInput = el('accountName');
  nameInput.placeholder = `Nama akun, misal Muse ${state.accounts.length + 1}`;

  for (const account of state.accounts) {
    const item = document.createElement('li');
    item.className = 'account';

    const name = document.createElement('span');
    name.className = 'account-name';
    name.textContent = account.name;

    const meta = document.createElement('span');
    meta.className = 'account-meta';

    const status = document.createElement('span');
    status.className = 'tag';
    if (account.paired) {
      status.dataset.tone = account.online ? 'ok' : 'warn';
      status.append(makeDot(), document.createTextNode(account.online ? 'ekstensi aktif' : 'terpasang, diam'));
    } else {
      status.append(makeDot(), document.createTextNode('belum terpasang'));
    }
    meta.append(status);

    const actions = document.createElement('span');
    actions.className = 'account-actions';

    if (!account.paired) {
      const codeBtn = document.createElement('button');
      codeBtn.type = 'button';
      codeBtn.className = 'ghost mini';
      codeBtn.textContent = 'Kode';
      codeBtn.addEventListener('click', () => showPairingCode(account, codeBtn));
      actions.append(codeBtn);
    }

    const revoke = document.createElement('button');
    revoke.type = 'button';
    revoke.className = 'ghost mini';
    revoke.textContent = account.paired ? 'Lepas' : 'Hapus';
    revoke.addEventListener('click', () => {
      if (account.paired) removePairing(account);
      else removeAccount(account);
    });
    actions.append(revoke);

    item.append(name, meta, actions);

    if (account.pairingCode) {
      const codeLine = document.createElement('p');
      codeLine.className = 'pair-code';
      codeLine.textContent = `Kode: ${account.pairingCode.code} (berlaku ${account.pairingCode.minutes} menit)`;
      item.append(codeLine);
    }

    list.append(item);
  }

  renderMemberPicker();
}

function makeDot() {
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.setAttribute('aria-hidden', 'true');
  return dot;
}

async function addAccount(name) {
  showError(el('accountError'), null);
  try {
    const result = await api('/api/accounts', { method: 'POST', body: { name } });
    state.accounts.push(result.account);
    renderAccounts();
    return true;
  } catch (error) {
    showError(el('accountError'), messageFor(error));
    return false;
  }
}

async function removeAccount(account) {
  showError(el('accountError'), null);
  try {
    await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
    state.accounts = state.accounts.filter(a => a.id !== account.id);
    renderAccounts();
  } catch (error) {
    showError(el('accountError'), messageFor(error));
  }
}

async function showPairingCode(account, button) {
  showError(el('accountError'), null);
  button.disabled = true;
  try {
    const result = await api(`/api/accounts/${account.id}/pairing`, { method: 'POST', body: {} });
    const minutes = Math.max(1, Math.round((result.expiresAt - Date.now()) / 60000));
    account.pairingCode = { code: result.code, minutes };
    renderAccounts();
    setTimeout(() => {
      const live = state.accounts.find(a => a.id === account.id);
      if (live && live.pairingCode && live.pairingCode.code === result.code) {
        delete live.pairingCode;
        renderAccounts();
      }
    }, Math.max(0, result.expiresAt - Date.now()));
  } catch (error) {
    showError(el('accountError'), messageFor(error));
  } finally {
    button.disabled = false;
  }
}

async function removePairing(account) {
  showError(el('accountError'), null);
  try {
    const result = await api(`/api/accounts/${account.id}/revoke`, { method: 'POST', body: {} });
    const index = state.accounts.findIndex(a => a.id === account.id);
    if (index >= 0) state.accounts[index] = { ...state.accounts[index], ...result.account };
    renderAccounts();
  } catch (error) {
    showError(el('accountError'), messageFor(error));
  }
}

/* Member picker */

function renderMemberPicker() {
  const picker = el('memberPicker');
  const previous = new Set(
    Array.from(picker.querySelectorAll('input:checked')).map(input => input.value)
  );
  picker.textContent = '';

  if (!state.accounts.length) {
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Tambahkan peserta dulu di panel Peserta.';
    picker.append(hint);
    return;
  }

  for (const account of state.accounts) {
    const label = document.createElement('label');
    label.className = 'member';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = account.id;
    box.checked = previous.has(account.id);
    box.addEventListener('change', updateMemberHint);
    const text = document.createElement('span');
    text.textContent = account.name;
    label.append(box, text);
    picker.append(label);
  }
  updateMemberHint();
}

function selectedMembers() {
  return Array.from(el('memberPicker').querySelectorAll('input:checked')).map(input => input.value);
}

function updateMemberHint() {
  const count = selectedMembers().length;
  const hint = el('memberHint');
  if (count < 2) hint.textContent = 'Pilih minimal dua peserta.';
  else hint.textContent = `${count} peserta dipilih.`;
}

/* Rooms */

function renderRooms() {
  const list = el('roomList');
  const empty = el('roomEmpty');
  list.textContent = '';
  empty.hidden = state.rooms.length > 0;

  const sorted = [...state.rooms].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  for (const room of sorted) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'room';
    button.setAttribute('aria-current', String(room.id === state.selectedRoomId));

    const top = document.createElement('span');
    top.className = 'room-top';
    const name = document.createElement('span');
    name.className = 'room-name';
    name.textContent = room.name;
    const status = document.createElement('span');
    status.className = 'tag';
    status.dataset.tone = toneForStatus(room.status);
    status.textContent = labelForStatus(room.status);
    top.append(name, status);

    const topic = document.createElement('span');
    topic.className = 'room-topic';
    topic.textContent = room.topic;

    const foot = document.createElement('span');
    foot.className = 'room-foot';
    const mode = document.createElement('span');
    mode.className = 'tag';
    mode.textContent = labelForMode(room.mode);
    const turns = document.createElement('span');
    turns.className = 'tag';
    turns.textContent = `${Math.min(room.turnsCompleted, room.maxTurns)}/${room.maxTurns} giliran`;
    foot.append(mode, turns);

    button.append(top, topic, foot);
    button.addEventListener('click', () => selectRoom(room.id));
    item.append(button);
    list.append(item);
  }
}

function toneForStatus(status) {
  if (status === 'running') return 'ok';
  if (status === 'failed') return 'warn';
  return '';
}

function labelForStatus(status) {
  return {
    idle: 'siap',
    running: 'berjalan',
    stopped: 'dihentikan',
    completed: 'selesai',
    failed: 'gagal'
  }[status] || status;
}

function labelForMode(mode) {
  return { demo: 'demo', manual: 'tempel manual', muse: 'ekstensi' }[mode] || mode;
}

/* Stage */

function selectedRoom() {
  return state.rooms.find(room => room.id === state.selectedRoomId) || null;
}

function selectRoom(id) {
  state.selectedRoomId = id;
  renderRooms();
  renderStage();
}

function renderStage() {
  const room = selectedRoom();
  const stage = el('stage');
  if (!room) {
    stage.hidden = true;
    stopPolling();
    return;
  }
  stage.hidden = false;

  el('stageHead').textContent = room.name;
  const names = room.accountIds
    .map(id => state.accounts.find(a => a.id === id))
    .filter(Boolean)
    .map(a => a.name);
  el('stageMeta').textContent = `${labelForMode(room.mode)} · ${names.join(', ')}`;

  const running = room.status === 'running';
  el('startBtn').hidden = room.status !== 'idle';
  el('startBtn').disabled = false;
  el('stopBtn').hidden = !running;

  const status = el('stageStatus');
  status.textContent = statusText(room);
  status.dataset.tone = toneForStage(room);

  renderTimeline(room);
  renderTurnBox(room);

  el('composer').hidden = room.status !== 'idle';
}

function statusText(room) {
  if (room.status === 'idle') {
    return room.messages.length
      ? 'Siap dimulai. Pesan yang sudah ada akan jadi konteks pembuka.'
      : 'Siap dimulai. Tekan Mulai untuk giliran pertama.';
  }
  if (room.status === 'running') {
    const turn = room.activeTurn;
    if (!turn) return 'Berjalan.';
    const who = turn.accountName || 'peserta';
    if (room.mode === 'muse') return `Menunggu balasan ${who} lewat ekstensi. Giliran ${turn.number}.`;
    if (room.mode === 'demo') return `Demo: ${who} sedang menjawab. Giliran ${turn.number}.`;
    return `Giliran ${who}. Tanya akun itu di tab Muse, lalu tempel balasannya. Giliran ${turn.number}.`;
  }
  if (room.status === 'stopped') return 'Dihentikan. Ruang tidak bisa dilanjutkan, buat ruang baru untuk putaran berikutnya.';
  if (room.status === 'completed') return `Selesai setelah ${room.turnsCompleted} giliran.`;
  if (room.status === 'failed') {
    const reason = {
      turn_timeout: 'waktu giliran habis tanpa balasan',
      server_restarted: 'server pernah dimulai ulang saat ruang berjalan',
      server_stopped: 'server dihentikan saat ruang berjalan',
      extension_error: 'ekstensi melaporkan kegagalan',
      account_revoked: 'akun dilepas saat ruang berjalan',
      account_missing: 'akun hilang saat ruang berjalan'
    }[room.reason] || room.reason || 'sebab tidak diketahui';
    return `Gagal: ${reason}.`;
  }
  return room.status;
}

function toneForStage(room) {
  if (room.status === 'running') return 'live';
  if (room.status === 'completed') return 'done';
  if (room.status === 'failed') return 'warn';
  return '';
}

function renderTimeline(room) {
  const list = el('timeline');
  list.textContent = '';
  el('timelineEmpty').hidden = room.messages.length > 0;

  for (const message of room.messages) {
    const account = message.accountId ? state.accounts.find(a => a.id === message.accountId) : null;
    const item = document.createElement('li');
    item.className = 'message';
    item.dataset.self = String(!account);

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = account ? initials(account.name) : 'KA';

    const body = document.createElement('div');
    const head = document.createElement('div');
    head.className = 'msg-head';

    const who = document.createElement('span');
    who.className = 'msg-who';
    who.textContent = account ? account.name : 'Kamu (pengarah)';

    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = timeOf(message.createdAt);

    head.append(who, time);

    if (message.demo) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.dataset.tone = 'warn';
      tag.textContent = 'contoh';
      head.append(tag);
    }

    const text = document.createElement('p');
    text.className = 'msg-text';
    text.textContent = message.text;

    body.append(head, text);
    item.append(avatar, body);
    list.append(item);
  }
}

function renderTurnBox(room) {
  const box = el('turnBox');
  const turn = room.activeTurn;
  const manual = room.status === 'running' && turn && room.mode === 'manual';
  const copyable = room.status === 'running' && turn && room.mode !== 'demo';

  if (!copyable) {
    box.hidden = true;
    showError(el('replyError'), null);
    return;
  }

  box.hidden = false;
  el('turnWho').textContent = `Giliran ${turn.number}: ${turn.accountName || 'peserta'}`;
  el('turnPrompt').textContent = turn.prompt || '';
  el('promptWrap').hidden = false;

  el('replyText').hidden = !manual;
  el('replyBtn').hidden = !manual;
  el('copyBtn').hidden = false;

  if (!manual) {
    el('turnWho').append(
      document.createTextNode(`. Kirim teks di atas ke akun itu, lalu tunggu ekstensinya menjawab.`)
    );
  }
}

/* Actions */

async function refresh() {
  try {
    const snapshot = await api('/api/state');
    const codes = new Map(state.accounts.filter(a => a.pairingCode).map(a => [a.id, a.pairingCode]));
    state.accounts = snapshot.accounts.map(a => (!a.paired && codes.has(a.id) ? { ...a, pairingCode: codes.get(a.id) } : a));
    state.rooms = snapshot.rooms;
    if (state.selectedRoomId && !state.rooms.some(r => r.id === state.selectedRoomId)) {
      state.selectedRoomId = state.rooms.length ? state.rooms[0].id : null;
    }
    renderAccounts();
    renderRooms();
    renderStage();
    setConn('tersambung');
    return true;
  } catch (error) {
    setConn('server tidak terjangkau', 'error');
    return false;
  }
}

function startPolling() {
  stopPolling();
  state.polling = setInterval(async () => {
    const room = selectedRoom();
    if (!room || room.status !== 'running') return;
    await refresh();
  }, 1500);
}

function stopPolling() {
  if (state.polling) {
    clearInterval(state.polling);
    state.polling = null;
  }
}

async function startRoom() {
  const room = selectedRoom();
  if (!room) return;
  const button = el('startBtn');
  button.disabled = true;
  try {
    await api(`/api/rooms/${room.id}/start`, { method: 'POST', body: {} });
    await refresh();
    startPolling();
  } catch (error) {
    showError(el('replyError'), messageFor(error));
  } finally {
    button.disabled = false;
  }
}

async function stopRoom() {
  const room = selectedRoom();
  if (!room) return;
  try {
    await api(`/api/rooms/${room.id}/stop`, { method: 'POST', body: {} });
    stopPolling();
    await refresh();
  } catch (error) {
    showError(el('replyError'), messageFor(error));
  }
}

async function sendReply() {
  const room = selectedRoom();
  if (!room) return;
  const text = el('replyText').value.trim();
  showError(el('replyError'), null);
  if (!text) {
    showError(el('replyError'), 'Balasan masih kosong.');
    return;
  }
  const turnId = room.activeTurn.id;
  el('replyBtn').disabled = true;
  try {
    await api(`/api/rooms/${room.id}/reply`, { method: 'POST', body: { turnId, text } });
    el('replyText').value = '';
    await refresh();
  } catch (error) {
    showError(el('replyError'), messageFor(error));
  } finally {
    el('replyBtn').disabled = false;
  }
}

async function sendHuman() {
  const room = selectedRoom();
  if (!room) return;
  const text = el('humanText').value.trim();
  if (!text) return;
  const button = el('humanBtn');
  button.disabled = true;
  try {
    await api(`/api/rooms/${room.id}/messages`, { method: 'POST', body: { text } });
    el('humanText').value = '';
    await refresh();
  } catch (error) {
    showError(el('replyError'), messageFor(error));
  } finally {
    button.disabled = false;
  }
}

async function copyPrompt() {
  const text = el('turnPrompt').textContent || '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    el('copyBtn').textContent = 'Tersalin';
    setTimeout(() => {
      el('copyBtn').textContent = 'Salin teks';
    }, 1600);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el('turnPrompt'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    el('copyBtn').textContent = 'Teks disorot, tekan Ctrl+C';
  }
}

function messageFor(error) {
  return {
    account_in_room: 'Peserta ini masih dipakai di sebuah ruang, jadi belum bisa dihapus.',
    account_already_paired: 'Peserta ini sudah terpasang ke ekstensi. Lepas dulu kalau mau pasangkan ulang.',
    account_unpaired: 'Ruang ekstensi butuh semua peserta sudah terpasang ke browser.',
    invalid_members: 'Pilih minimal dua peserta yang berbeda.',
    room_running: 'Hentikan ruang dulu sebelum mengubah isinya.',
    no_active_turn: 'Tidak ada giliran aktif saat ini.',
    turn_not_open: 'Giliran ini sudah dijawab atau sudah lewat.',
    room_not_running: 'Ruang ini sedang tidak berjalan.',
    room_not_idle: 'Ruang ini sudah pernah dimulai, buat ruang baru untuk putaran lain.',
    message_limit: 'Pesan di ruang ini sudah penuh.',
    storage_unavailable: 'Data lokal tidak bisa ditulis. Cek folder data server.',
    server_closing: 'Server sedang berhenti.',
    muse_room_uses_extension: 'Ruang mode ekstensi hanya menerima balasan dari ekstensi.',
    stale_turn: 'Balasan ditolak karena giliran sudah berganti atau ruang sudah berhenti.'
  }[error.code] || `Gagal: ${error.code || 'tidak diketahui'}.`;
}

/* Wiring */

function bind() {
  el('accountForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = el('accountName');
    const name = input.value.trim();
    if (!name) return;
    const added = await addAccount(name);
    if (added) input.value = '';
  });

  el('roomForm').addEventListener('submit', async event => {
    event.preventDefault();
    showError(el('roomError'), null);
    const members = selectedMembers();
    if (members.length < 2) {
      showError(el('roomError'), 'Pilih minimal dua peserta.');
      return;
    }
    const modeInput = el('roomForm').querySelector('input[name="mode"]:checked');
    const payload = {
      name: el('roomName').value.trim(),
      topic: el('roomTopic').value.trim(),
      accountIds: members,
      mode: modeInput ? modeInput.value : 'demo',
      maxTurns: Number(el('maxTurns').value) || 10
    };
    if (!payload.name || !payload.topic) {
      showError(el('roomError'), 'Nama ruang dan topik harus diisi.');
      return;
    }
    try {
      const result = await api('/api/rooms', { method: 'POST', body: payload });
      await refresh();
      selectRoom(result.room.id);
      el('roomName').value = '';
      el('roomTopic').value = '';
      el('roomForm').reset();
      renderMemberPicker();
    } catch (error) {
      showError(el('roomError'), messageFor(error));
    }
  });

  el('startBtn').addEventListener('click', startRoom);
  el('stopBtn').addEventListener('click', stopRoom);
  el('replyBtn').addEventListener('click', sendReply);
  el('copyBtn').addEventListener('click', copyPrompt);
  el('humanBtn').addEventListener('click', sendHuman);

  el('themeBtn').addEventListener('click', () => {
    applyTheme(state.theme === 'paper' ? 'ink' : 'paper');
  });

  el('humanText').addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      sendHuman();
    }
  });
}

async function init() {
  let saved = 'paper';
  try {
    saved = localStorage.getItem('muse-room-theme') || 'paper';
  } catch {}
  applyTheme(saved === 'ink' ? 'ink' : 'paper');
  bind();

  try {
    const session = await api('/api/session');
    state.csrf = session.csrfToken;
  } catch (error) {
    setConn('server tidak menjawab', 'error');
    return;
  }

  const ok = await refresh();
  if (ok) {
    if (!state.selectedRoomId && state.rooms.length) {
      const latest = [...state.rooms].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
      selectRoom(latest.id);
    }
    startPolling();
  }
}

init();
