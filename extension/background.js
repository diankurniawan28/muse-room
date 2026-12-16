// Muse Room Bridge background worker, one Chrome profile per Muse account.
// It holds the account token locally, asks the local server for a turn, drives
// the logged-in muse.ai tab through the content script, and posts the reply back.

const DEFAULT_SERVER = 'http://127.0.0.1:20140';
const LOOP_ALARM = 'muse-room-loop';
const POLL_MS = 2500;

async function settings() {
  return chrome.storage.local.get(['server', 'accountId', 'accountName', 'accountToken']);
}

async function setStatus(text, tone) {
  await chrome.storage.local.set({ status: text, statusTone: tone || 'plain', statusAt: Date.now() });
}

async function findMuseTab() {
  const tabs = await chrome.tabs.query({ url: 'https://muse.ai/*' });
  return tabs.find(tab => tab.active && !tab.discarded) || tabs.find(tab => !tab.discarded) || null;
}

function sendToTab(tabId, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, payload, reply => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(reply);
    });
  });
}

async function postJson(server, path, token, body) {
  const response = await fetch(`${server}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const code = data && data.error ? data.error.code : `http_${response.status}`;
    throw new Error(code);
  }
  return data;
}

async function reportJob(s, job, status, text, error) {
  await postJson(s.server, '/api/extension/result', s.accountToken, {
    accountId: s.accountId,
    roomId: job.roomId,
    turnId: job.turnId,
    status,
    ...(status === 'ok' ? { text } : { error })
  });
}

async function takeTurn(s) {
  const data = await postJson(s.server, '/api/extension/poll', s.accountToken, { accountId: s.accountId });
  const job = data && data.job;
  if (!job) return false;

  const tab = await findMuseTab();
  if (!tab) {
    await reportJob(s, job, 'error', null, 'Tab muse.ai tidak terbuka di profil ini.');
    await setStatus('Gagal: tab muse.ai tidak terbuka.', 'warn');
    return false;
  }

  await chrome.tabs.update(tab.id, { active: true });
  let reply;
  try {
    reply = await sendToTab(tab.id, {
      type: 'muse-room-turn',
      prompt: job.prompt,
      deadlineAt: job.deadlineAt
    });
  } catch (error) {
    reply = { ok: false, error: `content: ${error.message}` };
  }

  if (reply && reply.ok && reply.reply) {
    await reportJob(s, job, 'ok', reply.reply);
    await setStatus(`Menjawab giliran ${job.number}.`, 'ok');
  } else {
    const reason = (reply && reply.error) || 'Balasan tidak terbaca.';
    await reportJob(s, job, 'error', null, reason);
    await setStatus(`Gagal: ${reason}`, 'warn');
  }
  return true;
}

let busy = false;

async function loop() {
  if (busy) return;
  const s = await settings();
  if (!s.server || !s.accountToken || !s.accountId) return;
  busy = true;
  try {
    const worked = await takeTurn(s);
    if (!worked) await setStatus(`Menunggu giliran. ${new Date().toLocaleTimeString('id-ID')}`);
  } catch (error) {
    await setStatus(`Server: ${error.message}`, 'warn');
  } finally {
    busy = false;
  }
}

chrome.alarms.create(LOOP_ALARM, { periodInMinutes: 0.25 });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === LOOP_ALARM) loop();
});
chrome.runtime.onInstalled.addListener(() => loop());
chrome.runtime.onStartup.addListener(() => loop());
setInterval(loop, POLL_MS);
