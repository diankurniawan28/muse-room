// Content script for muse.ai tabs. Verified against the live site on 2026-12-16.
// It opens a fresh side chat for each turn, types the prompt, waits for the
// reply to finish, and returns the reply text. Every selector lives in ADAPTER
// so a site change can be repaired in one place.

(() => {
  const ADAPTER = {
    composer: [
      'textarea[aria-label="Message"]',
      'textarea[placeholder="Message"]',
      'textarea'
    ],
    send: [
      'button[aria-label="Send"]',
      'button[aria-label*="Send" i]',
      'button[type="submit"]'
    ],
    // Present only while the site is still generating. Its absence, plus a
    // steady reply, is how a turn is known to be finished.
    stop: [
      'button[aria-label="Stop"]',
      'button[aria-label*="Stop" i]'
    ],
    replies: [
      '[data-hatch-assistant-message-body="true"]'
    ],
    newSideChat: [
      'button[aria-label="New side chat"]'
    ],
    freshThreadUrl: 'https://muse.ai/thread/new',
    pollMs: 500,
    settleMs: 1400,
    startGraceMs: 20000,
    hardCapMs: 180000
  };

  let busy = false;

  function first(selectors, root = document) {
    for (const selector of selectors) {
      let node;
      try {
        node = root.querySelector(selector);
      } catch {
        continue;
      }
      if (node) return node;
    }
    return null;
  }

  function replyNodes() {
    for (const selector of ADAPTER.replies) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch {
        continue;
      }
      if (nodes.length) return nodes;
    }
    return [];
  }

  function lastReplyText() {
    const nodes = replyNodes();
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const text = (nodes[i].innerText || '').trim();
      if (text) return text;
    }
    return '';
  }

  function isStreaming() {
    return Boolean(first(ADAPTER.stop));
  }

  function diagnostics() {
    const composer = first(ADAPTER.composer);
    return {
      url: location.href,
      composer: Boolean(composer),
      composerLabel: composer ? (composer.getAttribute('aria-label') || composer.placeholder || '') : '',
      send: Boolean(first(ADAPTER.send)),
      stopButton: isStreaming(),
      newSideChat: Boolean(first(ADAPTER.newSideChat)),
      replies: replyNodes().length,
      lastReplyChars: lastReplyText().length
    };
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function setComposerValue(node, text) {
    if (node.tagName === 'TEXTAREA' || node.tagName === 'INPUT') {
      const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(node, text);
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      node.textContent = text;
      node.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }
  }

  async function waitFor(predicate, timeoutMs, stepMs = ADAPTER.pollMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await sleep(stepMs);
    }
    return predicate();
  }

  // Each turn starts from an empty conversation so one account cannot answer
  // with leftovers from an earlier turn.
  async function openFreshTurn() {
    if (location.pathname !== '/thread/new') {
      const button = first(ADAPTER.newSideChat);
      if (button && !button.disabled) {
        button.click();
      } else {
        location.assign(ADAPTER.freshThreadUrl);
      }
      await waitFor(
        () => location.pathname === '/thread/new' || replyNodes().length === 0,
        8000
      );
    }
    const ready = await waitFor(
      () => Boolean(first(ADAPTER.composer)) && replyNodes().length === 0,
      15000
    );
    // A brand new thread can carry over the previous body for a moment.
    if (!ready) await waitFor(() => !isStreaming(), 5000);
    await sleep(300);
  }

  async function waitForReply(knowledgeOfBefore, deadlineAt) {
    const started = Date.now();
    const hardStop = Math.min(
      deadlineAt && deadlineAt > started ? deadlineAt : started + ADAPTER.hardCapMs,
      started + ADAPTER.hardCapMs
    );

    // Wait until something new appears, or generation has visibly started.
    const appeared = await waitFor(
      () => replyNodes().length > knowledgeOfBefore || lastReplyText() !== '' || isStreaming(),
      ADAPTER.startGraceMs
    );
    if (!appeared) return { ok: false, error: 'muse.ai belum mulai menjawab. Mungkin kolom tulis tidak mengirim.' };

    let candidate = '';
    let stableSince = 0;

    while (Date.now() < hardStop) {
      await sleep(ADAPTER.pollMs);
      const text = lastReplyText();
      const streaming = isStreaming();

      if (text !== candidate) {
        candidate = text;
        stableSince = Date.now();
        continue;
      }
      if (!text) continue;
      if (streaming) {
        stableSince = Date.now();
        continue;
      }
      if (Date.now() - stableSince >= ADAPTER.settleMs) return { ok: true, reply: text };
    }
    if (candidate) return { ok: true, reply: candidate };
    return { ok: false, error: 'Balasan muse.ai tidak selesai sebelum waktu habis.' };
  }

  async function runTurn(task) {
    if (busy) return { ok: false, error: 'Giliran sebelumnya di tab ini belum selesai.' };
    busy = true;
    try {
      await openFreshTurn();

      const composer = first(ADAPTER.composer);
      if (!composer) return { ok: false, error: 'Kolom tulis muse.ai tidak ada di halaman ini.' };

      const before = replyNodes().length;
      composer.focus();
      setComposerValue(composer, task.prompt || '');

      // The send button exists only once the app registers text, so wait for it.
      await waitFor(() => {
        const button = first(ADAPTER.send);
        return Boolean(button && !button.disabled);
      }, 4000);

      const send = first(ADAPTER.send);
      if (send && !send.disabled) {
        send.click();
      } else {
        composer.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
        }));
      }

      return await waitForReply(before, task.deadlineAt);
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    } finally {
      busy = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendReply) => {
    if (!message || typeof message !== 'object') return false;
    if (message.type === 'muse-room-turn') {
      runTurn(message).then(sendReply, error =>
        sendReply({ ok: false, error: String(error && error.message ? error.message : error) })
      );
      return true;
    }
    if (message.type === 'muse-room-ping') {
      sendReply({ ok: true, diagnostics: diagnostics() });
      return true;
    }
    return false;
  });
})();
