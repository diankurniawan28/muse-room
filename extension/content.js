// Content script for muse.ai tabs. It types the promised prompt into the page
// composer and reads the app's next reply. Selectors live in ADAPTER so a DOM
// change can be fixed in one place. Nothing here leaves the page except the
// reply text, which goes back through the background worker.

(() => {
  const ADAPTER = {
    composer: [
      'textarea[placeholder]',
      'textarea',
      'div[contenteditable="true"]',
      'form textarea'
    ],
    send: [
      'button[type="submit"]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Kirim" i]',
      'button[data-testid*="send" i]'
    ],
    replies: [
      '[data-message-author-role="assistant"]',
      '[data-message-author-role="model"]',
      '[data-message-role="assistant"]',
      '[data-role="assistant"]',
      '[class*="assistant"] [dir="auto"]',
      'article [dir="auto"]'
    ],
    // How long the newest reply must stay unchanged before it counts as finished.
    settleMs: 2500,
    pollMs: 700
  };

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

  function diagnostics() {
    return {
      url: location.href,
      composer: Boolean(first(ADAPTER.composer)),
      send: Boolean(first(ADAPTER.send)),
      replies: replyNodes().length,
      lastReplyChars: lastReplyText().length
    };
  }

  function typeInto(node, text) {
    node.focus();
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

  function submit(node) {
    const form = node.closest('form');
    const button = first(ADAPTER.send, form || document);
    if (button && !button.disabled) {
      button.click();
      return true;
    }
    if (form) {
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
        return true;
      }
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return true;
    }
    // Last resort: Enter key, which most chat composers accept.
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    return true;
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitForReply(previous, deadlineAt) {
    let candidate = '';
    let changedAt = 0;
    const start = Date.now();
    const hardStop = Math.min(deadlineAt || start + 90000, start + 90000);

    while (Date.now() < hardStop) {
      await sleep(ADAPTER.pollMs);
      const current = lastReplyText();
      if (!current || current === previous) continue;
      if (current !== candidate) {
        candidate = current;
        changedAt = Date.now();
        continue;
      }
      if (Date.now() - changedAt >= ADAPTER.settleMs) return candidate;
    }
    if (candidate) return candidate;
    return '';
  }

  async function runTurn(task) {
    const composer = first(ADAPTER.composer);
    if (!composer) return { ok: false, error: 'Kolom tulis muse.ai tidak ditemukan di halaman ini.' };

    const before = lastReplyText();
    typeInto(composer, task.prompt);
    await sleep(150);
    if (!submit(composer)) return { ok: false, error: 'Tombol kirim muse.ai tidak ditemukan.' };

    const reply = await waitForReply(before, task.deadlineAt);
    if (!reply) return { ok: false, error: 'Balasan muse.ai belum terlihat sebelum waktu habis.' };
    return { ok: true, reply };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendReply) => {
    if (!message || typeof message !== 'object') return false;
    if (message.type === 'muse-room-turn') {
      runTurn(message).then(sendReply, error => sendReply({ ok: false, error: String(error && error.message ? error.message : error) }));
      return true;
    }
    if (message.type === 'muse-room-ping') {
      sendReply({ ok: true, diagnostics: diagnostics() });
      return true;
    }
    return false;
  });
})();
