(function(){
  if (window.__ext_page_extractor_installed) return;
  window.__ext_page_extractor_installed = true;

  // Helper: deep-dig closure-like structures to find internal text
  function dig(src, seen) {
    if (!src || seen.has(src)) return null;
    seen.add(src);
    try {
      if (typeof src === 'string') {
        // heuristic: Docs internals sometimes store strings starting with char(3) and ending with newline
        if (src.charCodeAt && src.charCodeAt(0) === 3 && src.endsWith('\n')) return src;
        return null;
      }
      if (Array.isArray(src)) {
        for (let i = 0; i < src.length; i++) {
          try {
            const r = dig(src[i], seen);
            if (r) return r;
          } catch (e) {}
        }
        return null;
      }
      const vals = Object.values(src);
      for (let i = 0; i < vals.length; i++) {
        try {
          const r = dig(vals[i], seen);
          if (r) return r;
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }

  // Listen for requests from content script
  window.addEventListener('extension_get_doc_text', function(evt) {
    try {
      const token = evt && evt.detail && evt.detail.token;
      let result = '';

      try {
        const iframe = document.querySelector('.docs-texteventtarget-iframe');
        const doc = iframe && iframe.contentDocument;
        if (doc) {
          const key = Object.keys(doc).find(k => k && k.startsWith('closure_'));
          const target = key ? doc[key] : (doc.defaultView || doc);
          const r = dig(target, new Set());
          if (r) result = r;
        }
      } catch (e) {}

      // Fallback: try to join paragraph renderer texts in page context
      if (!result) {
        try {
          const paras = document.querySelectorAll('.kix-paragraphrenderer');
          if (paras && paras.length) {
            result = Array.from(paras).map(p => (p.innerText || p.textContent || '')).join('\n\n').trim();
          }
        } catch (e) {}
      }

      window.dispatchEvent(new CustomEvent('extension_doc_text', { detail: { token: token, text: result || '' } }));
    } catch (e) {}
  }, false);
})();
