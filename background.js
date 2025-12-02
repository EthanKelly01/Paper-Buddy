// background.js - service worker for OAuth and Google Docs API calls

const SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/drive.file'
];

// Helper to perform OAuth via launchWebAuthFlow and return an access token
async function getAccessTokenInteractive(clientId) {
  return new Promise((resolve, reject) => {
    if (!clientId) return reject(new Error('Missing clientId'));
    const redirectUri = chrome.identity.getRedirectURL();
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth' +
      '?response_type=token' +
      `&client_id=${encodeURIComponent(clientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&scope=${encodeURIComponent(SCOPES.join(' '))}` +
      '&prompt=consent&include_granted_scopes=true';

    chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (redirectUrl) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!redirectUrl) return reject(new Error('No redirect URL returned'));
      // redirectUrl contains #access_token=...&token_type=Bearer&expires_in=...
      const hash = redirectUrl.split('#')[1];
      if (!hash) return reject(new Error('No access token in redirect')); 
      const params = new URLSearchParams(hash);
      const token = params.get('access_token');
      if (!token) return reject(new Error('No access_token found in response'));
      resolve(token);
    });
  });
}

// Fetch document and return JSON
async function fetchDocument(docId, accessToken) {
  const resp = await fetch(`https://docs.googleapis.com/v1/documents/${docId}`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!resp.ok) throw new Error('Failed to fetch document: ' + resp.status);
  return await resp.json();
}

// Build batchUpdate requests from plan and document text mapping
function buildRequestsFromPlan(doc, plan) {
  // Build a flat text mapping: concatenated text and mapping of indices
  let fullText = '';
  const segments = []; // {start, end, text}
  const content = doc.body && doc.body.content || [];
  for (const el of content) {
    if (el.paragraph && el.paragraph.elements) {
      for (const pe of el.paragraph.elements) {
        const txt = (pe.textRun && pe.textRun.content) || '';
        const start = fullText.length;
        fullText += txt;
        const end = fullText.length;
        if (txt) segments.push({ start, end, text: txt });
      }
    }
    // ignore tables and other elements for now
  }

  const requests = [];
  for (const rule of plan) {
    let re;
    try { re = new RegExp(rule.pattern, 'g'); } catch (e) { continue; }
    let match;
    while ((match = re.exec(fullText)) !== null) {
      const s = match.index;
      const e = match.index + match[0].length;
      // Build request based on style
      if (rule.style === 'heading1' || rule.style === 'heading2' || rule.style === 'normal') {
        const named = rule.style === 'heading1' ? 'HEADING_1' : (rule.style === 'heading2' ? 'HEADING_2' : 'NORMAL_TEXT');
        requests.push({ updateParagraphStyle: { range: { startIndex: s, endIndex: e }, paragraphStyle: { namedStyleType: named }, fields: 'namedStyleType' } });
      } else if (rule.style === 'bold' || rule.style === 'italic') {
        const textStyle = {};
        if (rule.style === 'bold') textStyle.bold = true;
        if (rule.style === 'italic') textStyle.italic = true;
        requests.push({ updateTextStyle: { range: { startIndex: s, endIndex: e }, textStyle, fields: Object.keys(textStyle).join(',') } });
      } else if (rule.style === 'bullet') {
        requests.push({ createParagraphBullets: { range: { startIndex: s, endIndex: e }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } });
      }
    }
  }
  return requests;
}

// Perform batchUpdate
async function applyFormattingToDoc(docId, plan, clientId) {
  if (!docId) throw new Error('Missing docId');
  // Get access token
  const token = await getAccessTokenInteractive(clientId);
  const doc = await fetchDocument(docId, token);
  const requests = buildRequestsFromPlan(doc, plan);
  if (!requests.length) return { applied: 0 };
  const resp = await fetch(`https://docs.googleapis.com/v1/documents/${docId}:batchUpdate`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests })
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error('batchUpdate failed: ' + resp.status + ' ' + text);
  }
  return { applied: requests.length };
}

// Message listener
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.action !== 'applyToDocsApi') return;
  const { docId, plan } = msg;
  chrome.storage.local.get(['gclient_id'], async (items) => {
    const clientId = items.gclient_id;
    if (!clientId) return sendResponse({ status: 'error', error: 'Missing Google client ID. Save it in the popup.' });
    try {
      const res = await applyFormattingToDoc(docId, plan, clientId);
      sendResponse({ status: 'ok', result: res });
    } catch (err) {
      sendResponse({ status: 'error', error: err.message });
    }
  });
  return true; // keep channel open
});
