// content.js
// Heuristic formatter for Google Docs. Listens for messages with a format plan
// Plan is an array of rules: {pattern: string (regex), style: 'heading1'|'heading2'|'bold'|'italic'|'bullet'|'normal'}

(function() {
  console.log('Content script loaded: Google Docs formatter');

  // Mark content script ready on the DOM so the extension popup can detect it
  try {
    document.documentElement.setAttribute('data-ext-content-ready', '1');
  } catch (e) {}

  // Find the main editor container heuristically
  function findEditor() {
    // Common Google Docs editor class
    const candidates = [
      document.querySelector('.kix-appview-editor'),
      document.querySelector('.kix-zoomdocumentplugin'),
      document.querySelector('[role="main"]'),
      document.querySelector('[contenteditable="true"]')
    ];
    for (const c of candidates) if (c) return c;
    return document.body;
  }

  function walkTextNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue && n.nodeValue.trim()) nodes.push(n);
    }
    return nodes;
  }

  function focusEditor(editor) {
    try {
      editor.focus();
      // If there is an editable child, focus it
      const editable = editor.querySelector('[contenteditable="true"]');
      if (editable) editable.focus();
    } catch (e) {
      console.warn('Could not focus editor', e);
    }
  }

  // Inject a small page-script (exposed via web_accessible_resources) into the
  // page's main world so we can access Google Docs internals. The page script
  // listens for 'extension_get_doc_text' events and responds with
  // 'extension_doc_text' events containing { token, text }.
  function injectPageExtractor() {
    try {
      if (document.documentElement.getAttribute('data-ext-extractor')) return;
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('page_extractor.js');
      s.onload = () => { try { s.remove(); } catch (e) {} };
      document.documentElement.appendChild(s);
      document.documentElement.setAttribute('data-ext-extractor', '1');
      // Start waiting for the page extractor's own initialization flag
      try { waitForPageExtractorReady(2500); } catch (e) {}
    } catch (e) {
      console.warn('Failed to inject page extractor', e);
    }
  }

  // After injecting the page extractor, wait for it to set its own installation flag
  // in the page context (window.__ext_page_extractor_installed). When detected,
  // set a DOM attribute so other extension code knows the extractor is ready.
  function waitForPageExtractorReady(timeout = 2000) {
    try {
      const start = Date.now();
      const iv = setInterval(() => {
        try {
          // page_extractor sets window.__ext_page_extractor_installed in page context
          const installed = !!(window.__ext_page_extractor_installed);
          if (installed) {
            clearInterval(iv);
            try {
              document.documentElement.setAttribute('data-ext-extractor-ready', '1');
            } catch (e) {}
            return;
          }
          if (Date.now() - start > timeout) {
            clearInterval(iv);
            // still set attribute to indicate we've waited; the extractor may still
            // respond later via its own handlers, but we avoid blocking forever.
            try { document.documentElement.setAttribute('data-ext-extractor-ready', '0'); } catch (e) {}
          }
        } catch (e) {}
      }, 200);
    } catch (e) {}
  }

  function fetchDocTextViaPage(timeout = 1800) {
    return new Promise((resolve) => {
      try {
        injectPageExtractor();
        const token = Math.random().toString(36).slice(2) + Date.now();
        function onResp(e) {
          try {
            const d = e && e.detail;
            if (!d) return;
            if (d.token === token) {
              window.removeEventListener('extension_doc_text', onResp, false);
              return resolve(d.text || '');
            }
          } catch (err) {}
        }
        window.addEventListener('extension_doc_text', onResp, false);
        // Ask the page script to extract internals and respond
        window.dispatchEvent(new CustomEvent('extension_get_doc_text', { detail: { token } }));
        // Timeout fallback
        setTimeout(() => {
          try { window.removeEventListener('extension_doc_text', onResp, false); } catch (e) {}
          resolve('');
        }, timeout);
      } catch (err) {
        resolve('');
      }
    });
  }

  function applyKeyboardShortcut(shortcut) {
    // shortcut: array of {key, ctrlKey, altKey, shiftKey}
    for (const ev of shortcut) {
      const eventInit = {
        bubbles: true,
        cancelable: true,
        composed: true,
        key: ev.key,
        code: ev.key,
        ctrlKey: !!ev.ctrlKey,
        altKey: !!ev.altKey,
        shiftKey: !!ev.shiftKey,
        metaKey: !!ev.metaKey
      };
      const down = new KeyboardEvent('keydown', eventInit);
      document.dispatchEvent(down);
      const up = new KeyboardEvent('keyup', eventInit);
      document.dispatchEvent(up);
    }
  }

  // Mapping styles to keyboard shortcuts (these are Google Docs shortcuts on Windows)
  const styleShortcuts = {
    heading1: [{ key: '1', ctrlKey: true, altKey: true }],
    heading2: [{ key: '2', ctrlKey: true, altKey: true }],
    bold: [{ key: 'b', ctrlKey: true }],
    italic: [{ key: 'i', ctrlKey: true }],
    bullet: [{ key: '8', ctrlKey: true, shiftKey: true }],
    normal: []
  };

  // Try to create a Range that covers the matched text node substring
  function createRangeForMatch(textNode, matchStart, matchLength) {
    const range = document.createRange();
    try {
      range.setStart(textNode, matchStart);
      range.setEnd(textNode, matchStart + matchLength);
      return range;
    } catch (e) {
      console.warn('Failed to create range', e);
      return null;
    }
  }

  async function applyPlan(plan) {
    const editor = findEditor();
    focusEditor(editor);
    const textNodes = walkTextNodes(editor);
    if (!textNodes.length) {
      console.warn('No text nodes found in editor');
      return { applied: 0, reason: 'no_text' };
    }

    let appliedCount = 0;

    for (const rule of plan) {
      let re;
      try {
        re = new RegExp(rule.pattern, 'g');
      } catch (e) {
        console.warn('Invalid regex in rule', rule.pattern, e);
        continue;
      }

      for (const tn of textNodes) {
        let match;
        while ((match = re.exec(tn.nodeValue)) !== null) {
          const range = createRangeForMatch(tn, match.index, match[0].length);
          if (!range) continue;

          // Select the range in window
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);

          // Attempt to apply the style via shortcuts
          const shortcut = styleShortcuts[rule.style];
          if (!shortcut) continue;
          if (shortcut.length) {
            applyKeyboardShortcut(shortcut);
          } else {
            // For 'normal' we try to remove heading: Ctrl+Alt+0 (Docs shortcut to Normal text)
            applyKeyboardShortcut([{ key: '0', ctrlKey: true, altKey: true }]);
          }

          appliedCount++;

          // small delay to let Docs apply formatting
          await new Promise((r) => setTimeout(r, 120));
        }
      }
    }

    // clear selection
    const sel = window.getSelection();
    sel.removeAllRanges();

    return { applied: appliedCount };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.action) return;

    if (msg.action === 'applyFormat' && Array.isArray(msg.plan)) {
      console.log('Received applyFormat plan', msg.plan);
      applyPlan(msg.plan).then((res) => {
        sendResponse({ status: 'ok', result: res });
      }).catch((err) => {
        sendResponse({ status: 'error', error: err && err.message });
      });
      // keep channel open
      return true;
    }

    if (msg.action === 'getDocText') {
      // Prefer to fetch the document internals from the page context (more reliable)
      // If that fails or times out, fall back to the existing DOM heuristics.
      (async () => {
        try {
          const pageText = await fetchDocTextViaPage(2000);
          if (pageText && pageText.trim().length > 10) {
            return sendResponse({ status: 'ok', text: pageText.trim() });
          }

          // Fallback to DOM heuristics (previous logic)
          const editor = document.querySelector('.kix-appview-editor') || document.querySelector('.kix-zoomdocumentplugin') || findEditor();
          const candidates = [];
          if (editor) {
            try {
              const paras = editor.querySelectorAll('.kix-page .kix-paragraphrenderer, .kix-page-content .kix-paragraphrenderer, .kix-paragraphrenderer');
              if (paras && paras.length) {
                const texts = Array.from(paras).map(p => (p.innerText || p.textContent || '').trim()).filter(Boolean);
                candidates.push(texts.join('\n\n').trim());
              }
            } catch (e) {}
            try {
              const editables = editor.querySelectorAll('[contenteditable="true"]');
              if (editables && editables.length) {
                const texts = Array.from(editables).map(e => (e.innerText || e.textContent || '').trim()).filter(Boolean);
                candidates.push(texts.join('\n').trim());
              }
            } catch (e) {}
            try {
              const nodes = walkTextNodes(editor);
              if (nodes && nodes.length) {
                const parts = nodes.map(n => n.nodeValue.trim()).filter(Boolean);
                candidates.push(parts.join('\n').trim());
              }
            } catch (e) {}
            try {
              const whole = (editor.innerText || editor.textContent || '').trim();
              if (whole) candidates.push(whole);
            } catch (e) {}
          }
          try {
            const parasGlobal = document.querySelectorAll('.kix-page .kix-paragraphrenderer, .kix-paragraphrenderer');
            if (parasGlobal && parasGlobal.length) {
              const texts = Array.from(parasGlobal).map(p => (p.innerText || p.textContent || '').trim()).filter(Boolean);
              candidates.push(texts.join('\n\n').trim());
            }
          } catch (e) {}

          let best = '';
          for (const c of candidates) {
            if (!c) continue;
            if (c.length > best.length) best = c;
          }
          if (best) {
            const lines = best.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            const filtered = lines.filter(l => !/^(?:Gemini|Drag image|created these notes|can contain errors|double-?checked)/i.test(l));
            const out = filtered.join('\n').trim();
            return sendResponse({ status: 'ok', text: out || best });
          }
          return sendResponse({ status: 'ok', text: '' });
        } catch (err) {
          return sendResponse({ status: 'error', error: err && err.message });
        }
      })();
      // keep channel open for async response
      return true;
    }
  });

})();
