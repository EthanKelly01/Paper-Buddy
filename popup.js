// Popup logic: read file, store API key, send text to OpenAI chat completion

const apiKeyInput = document.getElementById('apiKey');
const saveKeyBtn = document.getElementById('saveKey');
const uploadInput = document.getElementById('uploadInput');
const fileInfo = document.getElementById('fileInfo');
const analyzeBtn = document.getElementById('analyzeBtn') || { disabled: false };
const styleStatusIcon = document.getElementById('styleStatusIcon');
const styleStatusText = document.getElementById('styleStatusText');
const citationSelect = document.getElementById('citationStyleSelect');

// Known citation styles and keywords for auto-detection
const CITATION_STYLES = [
	{ id: 'apa', label: 'APA', keywords: ['apa', 'american psychological association'] },
	{ id: 'mla', label: 'MLA', keywords: ['mla', 'modern language association'] },
	{ id: 'chicago', label: 'Chicago', keywords: ['chicago', 'turabian', 'chicago manual'] },
	{ id: 'harvard', label: 'Harvard', keywords: ['harvard'] },
	{ id: 'vancouver', label: 'Vancouver', keywords: ['vancouver'] },
	{ id: 'ieee', label: 'IEEE', keywords: ['ieee'] },
	{ id: 'acs', label: 'ACS', keywords: ['acs', 'american chemical society'] }
];

function populateCitationSelect() {
	try {
		if (!citationSelect) return;
		// preserve first option (empty)
		citationSelect.innerHTML = '<option value="">(not set)</option>';
		CITATION_STYLES.forEach(s => {
			const opt = document.createElement('option');
			opt.value = s.id;
			opt.textContent = s.label;
			citationSelect.appendChild(opt);
		});
	} catch (e) { console.warn('populateCitationSelect failed', e); }
}

function saveCitationStyle(styleId) {
	try {
		chrome.storage.local.set({ citation_style: styleId });
	} catch (e) { console.warn('saveCitationStyle failed', e); }
}

function loadSavedCitationStyle() {
	try {
		if (!citationSelect) return;
		chrome.storage.local.get(['citation_style'], (items) => {
			try {
				const v = items && items.citation_style;
				if (v) citationSelect.value = v;
			} catch (e) {}
		});
	} catch (e) { console.warn('loadSavedCitationStyle failed', e); }
}

function detectCitationStyleFromJson(j) {
	try {
		if (!citationSelect) return null;
		const text = (typeof j === 'string') ? j : JSON.stringify(j || {}).toLowerCase();
		for (const s of CITATION_STYLES) {
			for (const kw of s.keywords) {
				if (text.indexOf(kw.toLowerCase()) !== -1) {
					citationSelect.value = s.id;
					saveCitationStyle(s.id);
					return s.id;
				}
			}
		}
		return null;
	} catch (e) { console.warn('detectCitationStyleFromJson failed', e); return null; }
}

// Initialize citation UI
populateCitationSelect();
loadSavedCitationStyle();
if (citationSelect) {
	citationSelect.addEventListener('change', (e) => {
		try { saveCitationStyle(citationSelect.value); } catch (err) { console.warn(err); }
	});
}
const resultDiv = document.getElementById('result');
const loading = document.getElementById('loading');
const applyBtn = document.getElementById('applyBtn');
const downloadBtn = document.getElementById('downloadBtn');
const detectTopicBtn = document.getElementById('detectTopicBtn');
const topicOutput = document.getElementById('topicOutput');
// debug UI removed: topicSummary, showExtractedBtn, extractedText are no longer present
const findSourcesBtn = document.getElementById('findSourcesBtn');
const sourcesResult = document.getElementById('sourcesResult');

let currentFile = null;
let currentText = '';
let currentStyleJson = null;

// Helper: send a message to a tab; if there's no content script present, try to
// inject `content.js` via `chrome.scripting.executeScript` and retry once.
function sendMessageToTab(tabId, message, timeout = 3000) {
	return new Promise((resolve, reject) => {
		try {
			chrome.tabs.sendMessage(tabId, message, function(response) {
				if (chrome.runtime.lastError) {
					const errMsg = chrome.runtime.lastError.message || '';
					// Try to inject the page extractor and content script, then retry.
					try {
						// Inject page_extractor first and content script after.
						chrome.scripting.executeScript({ target: { tabId }, files: ['page_extractor.js', 'content.js'] }, function() {
							// Poll a DOM attribute set by the content script/page extractor
							// to know when the extractor is ready. Poll up to ~2s.
							const interval = 200;
							const maxAttempts = 10; // ~2s
							let attempts = 0;
							function checkReady() {
								attempts++;
								chrome.scripting.executeScript({ target: { tabId }, func: () => {
									try { return document.documentElement.getAttribute('data-ext-extractor-ready'); } catch (e) { return null; }
								} }, (res) => {
									try {
										const val = res && res[0] && res[0].result;
										if (val === '1') {
											// extractor ready, send message
											chrome.tabs.sendMessage(tabId, message, function(resp2) {
												if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message || errMsg || 'Unknown runtime error'));
												resolve(resp2);
											});
											return;
										}
									} catch (e) {}
									if (attempts < maxAttempts) {
										setTimeout(checkReady, interval);
									} else {
										// give up waiting, send message anyway (best-effort)
										chrome.tabs.sendMessage(tabId, message, function(resp2) {
											if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message || errMsg || 'Unknown runtime error'));
											resolve(resp2);
										});
									}
								});
							}
							checkReady();
						});
					} catch (e) {
						return reject(new Error(errMsg || e.message || 'Failed to inject content/page extractor scripts'));
					}
				} else {
					resolve(response);
				}
			});
			// safety timeout
			const to = setTimeout(() => reject(new Error('Message timed out after ' + timeout + 'ms')), timeout);
			// clear timeout on resolve/reject by wrapping resolve/reject
			const origResolve = resolve;
			const origReject = reject;
			resolve = (v) => { clearTimeout(to); origResolve(v); };
			reject = (e) => { clearTimeout(to); origReject(e); };
		} catch (e) {
			reject(e);
		}
	});
}

// Load saved API key from chrome.storage
chrome.storage.local.get(['openai_api_key'], (items) => {
	if (items.openai_api_key) apiKeyInput.value = items.openai_api_key;
});

// Load any saved styling JSON at startup to persist across sessions
chrome.storage.local.get(['style_json'], (items) => {
	if (items && items.style_json) {
		currentStyleJson = items.style_json;
		downloadBtn.disabled = false;
		applyBtn.disabled = false;
		if (resultDiv) resultDiv.textContent = 'Loaded saved styling JSON.';
		updateStyleStatus(true);
		// attempt to auto-detect citation style from stored JSON
		try { detectCitationStyleFromJson(currentStyleJson); } catch (e) {}
	} else {
		updateStyleStatus(false);
	}
});

function updateStyleStatus(has) {
    try {
        if (styleStatusIcon) styleStatusIcon.textContent = has ? '✅' : '❌';
        if (styleStatusText) {
            styleStatusText.textContent = has ? 'Present' : 'Not present';
            styleStatusText.style.color = has ? 'green' : 'red';
        }
    } catch (e) { }
}

// Load last detected topic (if any) and show it until user runs detection again
chrome.storage.local.get(['detected_topic'], (items) => {
    try {
        const dt = items && items.detected_topic;
        if (dt && dt.topic) {
            topicOutput.value = dt.topic;
        }
    } catch (e) {}
});

// Load last persisted recommendations and show them if the topic matches
chrome.storage.local.get(['last_recommendations'], (items) => {
	try {
		const rec = items && items.last_recommendations;
		if (rec && rec.topic && topicOutput && topicOutput.value && rec.topic === topicOutput.value) {
			renderRecommendations(rec);
		}
	} catch (e) {}
});

function normalizeForCompare(s) {
	if (!s) return '';
	return String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function verifyPaperWithCrossRef(paper) {
	try {
		const title = paper.title || '';
		const authors = paper.authors || '';
		const q = encodeURIComponent(title + ' ' + authors);
		const url = `https://api.crossref.org/works?query.bibliographic=${q}&rows=5`;
		const resp = await fetch(url);
		if (!resp.ok) return { verified: false };
		const j = await resp.json();
		const items = j && j.message && j.message.items;
		if (!items || !items.length) return { verified: false };
		const target = normalizeForCompare(title);
		for (const it of items) {
			const candTitle = (it.title && it.title[0]) || '';
			const norm = normalizeForCompare(candTitle);
			if (!norm || !target) continue;
			if (norm.includes(target) || target.includes(norm)) {
				const doi = it.DOI;
				return { verified: true, doi: doi, doi_url: doi ? `https://doi.org/${doi}` : null, matched_title: candTitle };
			}
		}
		return { verified: false };
	} catch (e) {
		return { verified: false };
	}
}

// Fetch papers from CrossRef for a given topic. Returns array of mapped paper objects.
async function fetchPapersFromCrossRef(topic, max = 3) {
	try {
		const q = encodeURIComponent(topic);
		const url = `https://api.crossref.org/works?query=${q}&rows=10&sort=score`;
		const resp = await fetch(url);
		if (!resp.ok) return [];
		const j = await resp.json();
		const items = j && j.message && j.message.items;
		if (!items || !items.length) return [];
		const papers = [];
		for (const it of items) {
			const title = (it.title && it.title[0]) || '';
			const authors = (it.author && Array.isArray(it.author)) ? it.author.map(a => `${a.given || ''} ${a.family || ''}`.trim()).filter(Boolean).join(', ') : '';
			const year = (it.issued && it.issued['date-parts'] && it.issued['date-parts'][0] && it.issued['date-parts'][0][0]) || '';
			const noteParts = [];
			if (it['container-title'] && it['container-title'][0]) noteParts.push(it['container-title'][0]);
			if (it.publisher) noteParts.push(it.publisher);
			const doi = it.DOI || null;
			const note = noteParts.join(', ');
			papers.push({ title, authors, year, note, doi });
			if (papers.length >= max) break;
		}
		return papers;
	} catch (e) {
		return [];
	}
}

// Fetch papers from arXiv as fallback. Returns mapped paper objects.
async function fetchPapersFromArxiv(topic, max = 3) {
	try {
		const q = encodeURIComponent(topic);
		const url = `https://export.arxiv.org/api/query?search_query=all:${q}&start=0&max_results=${max}`;
		const resp = await fetch(url);
		if (!resp.ok) return [];
		const text = await resp.text();
		const parser = new DOMParser();
		const doc = parser.parseFromString(text, 'application/xml');
		const entries = Array.from(doc.getElementsByTagName('entry')) || [];
		const papers = entries.slice(0, max).map((entry) => {
			const title = (entry.getElementsByTagName('title')[0] && entry.getElementsByTagName('title')[0].textContent) || '';
			const authorNodes = Array.from(entry.getElementsByTagName('author')) || [];
			const authors = authorNodes.map(a => (a.getElementsByTagName('name')[0] && a.getElementsByTagName('name')[0].textContent) || '').filter(Boolean).join(', ');
			const published = (entry.getElementsByTagName('published')[0] && entry.getElementsByTagName('published')[0].textContent) || '';
			const yearMatch = published.match(/^(\d{4})/);
			const year = yearMatch ? yearMatch[1] : '';
			const summary = (entry.getElementsByTagName('summary')[0] && entry.getElementsByTagName('summary')[0].textContent) || '';
			const idUrl = (entry.getElementsByTagName('id')[0] && entry.getElementsByTagName('id')[0].textContent) || '';
			const note = `arXiv: ${idUrl}` + (summary ? ` — ${summary.slice(0, 200)}` : '');
			return { title, authors, year, note, doi: null };
		});
		return papers;
	} catch (e) {
		return [];
	}
}

// Centralized: fetch papers (CrossRef then arXiv), verify, persist and render
async function fetchAndPersistSources(topic) {
	if (!topic) throw new Error('No topic provided');
	try {
		if (findSourcesBtn) {
			findSourcesBtn.disabled = true;
			findSourcesBtn.textContent = 'Finding...';
		}
		sourcesResult.textContent = 'Searching CrossRef and arXiv for real publications...';

		let papers = await fetchPapersFromCrossRef(topic, 3);
		if (papers.length < 3) {
			const need = 3 - papers.length;
			const arx = await fetchPapersFromArxiv(topic, need);
			papers = papers.concat(arx.slice(0, need));
		}

		if (!papers || !papers.length) {
			sourcesResult.textContent = 'No publications found for this topic via CrossRef or arXiv.';
			return;
		}

		const verifiedPapers = await Promise.all(papers.slice(0, 3).map(async (p) => {
			try {
				const ver = await verifyPaperWithCrossRef(p);
				if (!ver.verified && p.doi) {
					return Object.assign(p, { verification: { verified: true, doi: p.doi, doi_url: `https://doi.org/${p.doi}` } });
				}
				return Object.assign(p, { verification: ver });
			} catch (e) {
				if (p.doi) return Object.assign(p, { verification: { verified: true, doi: p.doi, doi_url: `https://doi.org/${p.doi}` } });
				return Object.assign(p, { verification: { verified: false } });
			}
		}));

		const rec = { topic, papers: verifiedPapers, ts: Date.now() };
		try {
			chrome.storage.local.set({ last_recommendations: rec }, () => {
				renderRecommendations(rec);
			});
		} catch (e) {
			renderRecommendations(rec);
		}
	} finally {
		if (findSourcesBtn) {
			findSourcesBtn.disabled = false;
			findSourcesBtn.textContent = 'Find Academic Sources';
		}
	}
}

function renderRecommendations(rec) {
	try {
		if (!rec || !rec.papers) return;
		const topic = rec.topic || '';
		const papers = rec.papers;
		const html = [];
		html.push(`<div><strong>Topic:</strong> ${escapeHtml(topic)}</div><hr/>`);
		papers.slice(0,3).forEach((p) => {
			const title = p.title || 'Untitled';
			const authors = p.authors || '';
			const year = p.year ? ` (${p.year})` : '';
			const note = p.note ? ` — ${escapeHtml(p.note)}` : '';
			const query = `${title} ${authors}`.trim();
			const links = buildSearchLinks(query);
			html.push(`<div style="margin-bottom:10px">`);
			html.push(`<div style="font-weight:600">${escapeHtml(title)}${escapeHtml(year)}</div>`);
			if (authors) html.push(`<div style="font-size:12px;color:#555">${escapeHtml(authors)}</div>`);
			if (p.verification && p.verification.verified) {
				const doiUrl = p.verification.doi_url ? p.verification.doi_url : '';
				html.push(`<div style="font-size:12px;color:green;margin-top:4px">Verified ✓ ${doiUrl ? `<a href=\"${doiUrl}\" target=\"_blank\">DOI</a>` : ''}</div>`);
			} else {
				html.push(`<div style="font-size:12px;color:#888;margin-top:4px">Not verified</div>`);
			}
			// keep source links on a single line and slightly smaller
			html.push(`<div style="margin-top:4px;white-space:nowrap;font-size:12px">`);
			html.push(`<a href="${links.google_scholar}" target="_blank">Google Scholar</a> &nbsp;|&nbsp; `);
			html.push(`<a href="${links.semanticscholar}" target="_blank">Semantic Scholar</a> &nbsp;|&nbsp; `);
			html.push(`<a href="${links.arxiv}" target="_blank">arXiv</a>`);
			html.push(`</div>`);

			// If a citation style is selected, generate a simple citation string
			try {
				const styleId = (typeof citationSelect !== 'undefined' && citationSelect && citationSelect.value) ? citationSelect.value : '';
				if (styleId) {
					const citation = formatCitation({ title, authors, year: p.year, note: p.note, doi: (p.verification && p.verification.doi) ? p.verification.doi : (p.doi || null) }, styleId);
					if (citation) html.push(`<div style="font-size:12px;color:#333;margin-top:6px">${escapeHtml(citation)}</div>`);
				} else {
					if (note) html.push(`<div style="font-size:12px;color:#333;margin-top:6px">${note}</div>`);
				}
			} catch (e) {
				if (note) html.push(`<div style="font-size:12px;color:#333;margin-top:6px">${note}</div>`);
			}
			html.push(`</div>`);
		});
		html.push('<hr/><div style="font-size:11px;color:#666">Note: Verification is best-effort via CrossRef; always confirm papers before citing.</div>');
		sourcesResult.innerHTML = html.join('\n');
	} catch (e) {
		sourcesResult.textContent = 'Error rendering recommendations';
	}
}

// Utility: build search links for a query
function buildSearchLinks(q) {
	const enc = encodeURIComponent(q);
	return {
		google_scholar: `https://scholar.google.com/scholar?q=${enc}`,
		semanticscholar: `https://www.semanticscholar.org/search?q=${enc}`,
		arxiv: `https://arxiv.org/search/?query=${enc}&searchtype=all&source=header`
	};
}

// Helpers to format simple citations from minimal metadata
function formatAuthorsForStyle(authorsStr, styleId) {
	if (!authorsStr) return '';
	// authorsStr expected like: "Given Family, Given Family" or comma-separated
	// Normalize into array of author objects {given, family}
	const parts = authorsStr.split(',').map(s => s.trim()).filter(Boolean);
	const authors = [];
	// Heuristic: if original string contains ' and ' or commas, try splitting by comma groups
	for (let i = 0; i < parts.length; i += 2) {
		const a = parts[i];
		const b = parts[i+1];
		if (b) {
			// assume "Given" then "Family"
			authors.push({ given: a, family: b });
		} else {
			// single segment, try split by space
			const seg = a.split(' ').filter(Boolean);
			if (seg.length === 1) authors.push({ given: '', family: seg[0] });
			else {
				const family = seg.pop();
				const given = seg.join(' ');
				authors.push({ given, family });
			}
		}
	}
	// Format based on style
	if (styleId === 'apa') {
		// Family, F.
		return authors.map(a => `${a.family}${a.given ? ', ' + a.given.split(' ').map(n=>n[0]).join('.') + '.' : ''}`).join(', ').replace(/, ([^,]*)$/, ' & $1');
	}
	if (styleId === 'mla') {
		// Family, Given
		return authors.map((a, idx) => idx===0 ? `${a.family}, ${a.given}` : `${a.given} ${a.family}`).join(', ');
	}
	if (styleId === 'ieee') {
		// F. Last, F. Last
		return authors.map(a => `${a.given ? a.given.split(' ').map(n=>n[0]).join('.') + '. ' : ''}${a.family}`).join(', ');
	}
	// default: return original string
	return authorsStr;
}

function formatCitation(paper, styleId) {
	const title = paper.title || '';
	const year = paper.year || '';
	const authors = paper.authors || '';
	const doi = paper.doi || '';
	const note = paper.note || '';

	try {
		if (styleId === 'apa') {
			const a = formatAuthorsForStyle(authors, 'apa');
			return `${a}${a? ' ' : ''}(${year || 'n.d.'}). ${title}.${doi? ' https://doi.org/' + doi : ''}`.trim();
		}
		if (styleId === 'mla') {
			const a = formatAuthorsForStyle(authors, 'mla');
			return `${a}. "${title}." ${note || ''} ${year || ''}`.trim();
		}
		if (styleId === 'chicago') {
			const a = formatAuthorsForStyle(authors, 'mla');
			return `${a}. "${title}." ${note || ''} ${year || ''}`.trim();
		}
		if (styleId === 'vancouver') {
			// Vancouver: Last FM, Last FM. Title. Journal. Year; use note as journal
			const a = (authors || '').split(',').map(s=>s.trim()).map((s)=>{
				const seg = s.split(' '); const family = seg.pop(); const given = seg.join(' '); return `${family} ${given ? given.split(' ').map(n=>n[0]).join('') : ''}`;
			}).join(', ');
			return `${a}. ${title}. ${note || ''} ${year || ''}`.trim();
		}
		if (styleId === 'ieee') {
			const a = formatAuthorsForStyle(authors, 'ieee');
			return `${a}, "${title}," ${note || ''} ${year || ''}`.trim();
		}
		if (styleId === 'harvard') {
			const a = formatAuthorsForStyle(authors, 'mla');
			return `${a} (${year || 'n.d.'}) ${title}. ${note || ''}`.trim();
		}
		if (styleId === 'acs') {
			const a = formatAuthorsForStyle(authors, 'ieee');
			return `${a}. ${title}. ${note || ''} ${year || ''}`.trim();
		}
		// fallback simple citation
		return `${authors ? authors + '. ' : ''}${title}. ${year || ''}`.trim();
	} catch (e) {
		return `${authors ? authors + '. ' : ''}${title}. ${year || ''}`.trim();
	}
}

// Simple HTML escaper for user/model content inserted into popup innerHTML
function escapeHtml(str) {
	if (!str && str !== 0) return '';
	return String(str)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

saveKeyBtn.addEventListener('click', () => {
	const key = apiKeyInput.value.trim();
	if (!key) return alert('Enter an API key to save.');
	chrome.storage.local.set({ openai_api_key: key }, () => {
		alert('API key saved locally.');
	});
});

uploadInput.addEventListener('change', async (e) => {
	const f = e.target.files && e.target.files[0];
	currentFile = f || null;
	currentText = '';
	if (resultDiv) resultDiv.textContent = 'No analysis yet.';

	if (!f) {
		fileInfo.textContent = '';
		// analyzeBtn.disabled = true;
		downloadBtn.disabled = true;
		applyBtn.disabled = true;
		return;
	}

	fileInfo.textContent = `${f.name} — ${f.type || 'unknown'} — ${f.size} bytes`;

	// Detect JSON styling upload first (by MIME or extension)
	const isJson = f.type === 'application/json' || f.name.match(/\.json$/i);
	if (isJson) {
		try {
			const txt = await f.text();
			const parsed = JSON.parse(txt);
			if (!parsed || !parsed.rules || !Array.isArray(parsed.rules)) {
				// analyzeBtn.disabled = true;
				fileInfo.textContent = 'Uploaded JSON does not match styling schema.';
				return alert('Uploaded JSON does not match styling schema (missing top-level rules array).');
			}
			// Save styling JSON and enable apply/download
				currentStyleJson = parsed;
				chrome.storage.local.set({ style_json: parsed }, () => {
					downloadBtn.disabled = false;
					applyBtn.disabled = false;
					// analyzeBtn.disabled = true;
					fileInfo.textContent = 'Styling JSON uploaded and saved locally.';
					if (resultDiv) resultDiv.textContent = 'Styling JSON uploaded and saved locally.';
					updateStyleStatus(true);
					try { detectCitationStyleFromJson(parsed); } catch (e) { console.warn(e); }
				});
		} catch (err) {
			analyzeBtn.disabled = true;
			fileInfo.textContent = 'Failed to parse uploaded JSON.';
			updateStyleStatus(false);
			return alert('Failed to parse uploaded JSON: ' + err.message);
		}
		return;
	}

	// Handle several non-JSON file types: text, CSV, PDF, image
	if (f.type.startsWith('text') || f.name.match(/\.csv$/i)) {
		try {
			let txt = '';
			if (typeof f.text === 'function') {
				try {
					txt = await f.text();
				} catch (e) {
					// some environments may fail; fall back to FileReader
					console.warn('File.text() failed, falling back to FileReader', e);
					txt = await new Promise((res, rej) => {
						const r = new FileReader();
						r.onload = () => res(r.result);
						r.onerror = () => rej(r.error || new Error('FileReader error'));
						r.readAsText(f);
					});
				}
			} else {
				txt = await new Promise((res, rej) => {
					const r = new FileReader();
					r.onload = () => res(r.result);
					r.onerror = () => rej(r.error || new Error('FileReader error'));
					r.readAsText(f);
				});
			}
			currentText = txt;
			analyzeBtn.disabled = false;
			// Auto-run analysis to produce styling JSON
			try { analyzeCurrentText(); } catch (e) { console.warn('Auto-analysis invocation failed', e); }
		} catch (err) {
			console.error('Error reading uploaded text file', err);
			// analyzeBtn.disabled = true;
			fileInfo.textContent += ' — Error reading file: ' + (err && err.message ? err.message : String(err));
		}
	} else if (f.type === 'application/pdf' || f.name.match(/\.pdf$/i)) {
		try {
			const extracted = await extractTextFromPDF(f);
			currentText = extracted;
			analyzeBtn.disabled = false;
			try { analyzeCurrentText(); } catch (e) { console.warn('Auto-analysis invocation failed', e); }
		} catch (err) {
			console.error('PDF extraction failed', err);
			// analyzeBtn.disabled = true;
			fileInfo.textContent += ' — PDF extraction failed: ' + (err && err.message ? err.message : String(err));
		}
	} else if (f.type.startsWith('image/') || f.name.match(/\.(png|jpe?g|bmp|tiff)$/i)) {
		try {
			const extracted = await extractTextFromImage(f);
			currentText = extracted;
			analyzeBtn.disabled = false;
			try { analyzeCurrentText(); } catch (e) { console.warn('Auto-analysis invocation failed', e); }
		} catch (err) {
			console.error('OCR failed', err);
			// analyzeBtn.disabled = true;
			fileInfo.textContent += ' — OCR failed: ' + (err && err.message ? err.message : String(err));
		}
	} else {
		fileInfo.textContent = 'Unsupported file type for analysis. Supported: text, CSV, PDF, PNG, JPEG, BMP, TIFF, or styling JSON.';
		analyzeBtn.disabled = true;
	}
});

// (Merged upload handler above handles JSON uploads now)

// Load a local script by path and wait for it to be ready
function loadScriptOnce(path) {
	// If path ends with .mjs, use dynamic import from extension URL.
	return new Promise(async (resolve, reject) => {
		try {
			const url = chrome.runtime.getURL(path);
			if (path.endsWith('.mjs')) {
				const mod = await import(url);
				// Expose common default/namespace to window for downstream code
				if (mod && Object.keys(mod).length) {
					window.pdfjsModule = mod;
					if (mod.default) window.pdfjsLib = mod.default;
					else window.pdfjsLib = mod;
				}
						// analyzeBtn.disabled = true;
			}

			// Non-module script: check if already added
				// Auto-analysis: send `currentText` to OpenAI to generate a `style_json` object
			if (document.querySelector(`script[src="${url}"]`)) return resolve();
			const s = document.createElement('script');
			s.src = url;
			s.onload = () => resolve();
			s.onerror = (e) => reject(new Error('Failed to load ' + url));
			document.head.appendChild(s);
		} catch (err) {
			reject(err);
		}
	});
}

// Auto-analysis: send `currentText` to OpenAI to generate a `style_json` object
async function analyzeCurrentText() {
	try {
		if (!currentText || !currentText.trim()) {
			fileInfo.textContent = 'No content to analyze.';
			return;
		}
		if (loading) loading.style.display = 'inline';
		if (resultDiv) resultDiv.textContent = 'Analyzing document to infer styling...';

		const key = await new Promise((res) => chrome.storage.local.get(['openai_api_key'], (it) => res(it.openai_api_key || apiKeyInput.value.trim())));
		if (!key) {
			if (loading) loading.style.display = 'none';
			return alert('Set your OpenAI API key first.');
		}

		const system = `You are an assistant that inspects document text and returns a JSON object with a top-level key 'rules' (an array). Each rule must be an object {"pattern":"<JS regex>","style":"heading1|heading2|bold|italic|bullet|normal"}. Only return valid JSON. Do not include any explanatory text.`;
		const user = `Document text (may be truncated):\n\n${currentText.slice(0, 25000)}`;

		const resp = await fetch('https://api.openai.com/v1/chat/completions', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
			body: JSON.stringify({ model: 'gpt-3.5-turbo', messages: [ { role: 'system', content: system }, { role: 'user', content: user } ], max_tokens: 800 })
		});
		if (!resp.ok) {
			const t = await resp.text();
			throw new Error('OpenAI error: ' + resp.status + ' ' + t);
		}
		const j = await resp.json();
		const txt = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
		let parsed = null;
		try {
			const m = txt && txt.match(/\{[\s\S]*\}/);
			if (m) parsed = JSON.parse(m[0]);
		} catch (e) {
			console.warn('Auto-analysis parse failed', e, txt);
		}

		if (!parsed || !parsed.rules || !Array.isArray(parsed.rules)) {
			if (resultDiv) resultDiv.textContent = 'AI did not return a valid styling JSON.';
			fileInfo.textContent = 'AI analysis failed to produce styling JSON.';
			if (loading) loading.style.display = 'none';
			updateStyleStatus(false);
			return;
		}

		currentStyleJson = parsed;
		try {
			chrome.storage.local.set({ style_json: parsed }, () => {
				downloadBtn.disabled = false;
				applyBtn.disabled = false;
				if (resultDiv) resultDiv.textContent = 'Styling JSON generated and saved locally.';
				fileInfo.textContent = 'Auto-analysis complete.';
				updateStyleStatus(true);
				try { detectCitationStyleFromJson(parsed); } catch (e) { console.warn(e); }
			});
		} catch (e) {
			downloadBtn.disabled = false;
			applyBtn.disabled = false;
			if (resultDiv) resultDiv.textContent = 'Styling JSON generated.';
			fileInfo.textContent = 'Auto-analysis complete.';
			updateStyleStatus(true);
		}
	} catch (err) {
		console.warn('Analysis failed', err);
		if (resultDiv) resultDiv.textContent = 'Analysis failed: ' + (err && err.message);
		fileInfo.textContent = 'Analysis failed.';
		updateStyleStatus(false);
	} finally {
		if (loading) loading.style.display = 'none';
	}
}

async function extractTextFromPDF(file) {
	// Try to load pdfjs from installed node_modules first, else fallback to libs/
	const nodePdfPath = 'node_modules/pdfjs-dist/build/pdf.min.mjs';
	const nodePdfWorker = 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs';
	const fallbackPdf = 'libs/pdf.min.mjs';
	const fallbackWorker = 'libs/pdf.worker.min.mjs';

	let loaded = false;
	try {
		await loadScriptOnce(nodePdfPath);
		// window.pdfjsLib should be set by loadScriptOnce when importing .mjs
		if (window.pdfjsLib) {
			pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(nodePdfWorker);
			loaded = true;
		}
	} catch (err) {
		// ignore and try fallback
	}

	if (!loaded) {
		await loadScriptOnce(fallbackPdf);
		if (!window.pdfjsLib) throw new Error('pdfjsLib not found after loading. Place pdf.min.js in libs/ or install pdfjs-dist.');
		if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
			pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(fallbackWorker);
		}
	}

	const arrayBuffer = await file.arrayBuffer();
	const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
	let fullText = '';
	for (let i = 1; i <= pdf.numPages; i++) {
		const page = await pdf.getPage(i);
		const content = await page.getTextContent();
		const strings = content.items.map((s) => s.str);
		fullText += strings.join(' ') + '\n\n';
	}
	return fullText;
}

async function extractTextFromImage(file) {
	// Try to load tesseract from node_modules then fallback to libs/
	const nodeTess = 'node_modules/tesseract.js/dist/tesseract.min.js';
	const fallbackTess = 'libs/tesseract.min.js';
	try {
		await loadScriptOnce(nodeTess);
	} catch (err) {
		await loadScriptOnce(fallbackTess);
	}
	if (!window.Tesseract) throw new Error('Tesseract not found after loading. Place tesseract.min.js in libs/ or install tesseract.js.');

	// Convert file to blob URL
	const blobURL = URL.createObjectURL(file);
	try {
		// Use a dedicated worker instance so we can point to the bundled worker file inside the extension
		const worker = Tesseract.createWorker({
			workerPath: chrome.runtime.getURL('libs/tesseract.worker.min.js'),
			corePath: chrome.runtime.getURL('libs/tesseract.min.js'),
			langPath: chrome.runtime.getURL('libs/'),
			gzip: false
		});
		await worker.load();
		await worker.loadLanguage('eng');
		await worker.initialize('eng');
		const { data: { text } } = await worker.recognize(blobURL);
		await worker.terminate();
		URL.revokeObjectURL(blobURL);
		return text;
	} catch (err) {
		URL.revokeObjectURL(blobURL);
		throw err;
	}
}

// Manual Find Sources button removed; sources are auto-fetched after topic detection.

console.log('Popup initialized');

// Detect topic from the currently active Google Doc tab
detectTopicBtn && detectTopicBtn.addEventListener('click', async () => {
	// Do not clear displayed topic before detection completes
	// topicOutput.value = '';
	detectTopicBtn.disabled = true;
	detectTopicBtn.textContent = 'Detecting...';
 	try {
 		// Ask content script for doc text
 		const tabs = await new Promise((res) => chrome.tabs.query({ active: true, currentWindow: true }, res));
 		if (!tabs || !tabs[0]) throw new Error('Open the Google Doc in the active tab before detecting topic.');
 		const tabId = tabs[0].id;
		const resp = await sendMessageToTab(tabId, { action: 'getDocText' });
 		if (!resp || resp.status !== 'ok') throw new Error((resp && resp.error) || 'No response from page');
 		const docText = (resp.text || '').slice(0, 30000);
 		if (!docText) throw new Error('No text extracted from the document.');

 		// Call OpenAI to detect topic
 		chrome.storage.local.get(['openai_api_key'], async (items) => {
 			const key = items.openai_api_key || apiKeyInput.value.trim();
 			if (!key) {
 				return alert('Set your OpenAI API key first.');
 			}

 			const promptSystem = `You are a concise assistant that identifies the single best topic label for a document and provides a one-sentence summary. Always reply with only valid JSON with these keys: {"topic":"<short label>","summary":"<one-sentence summary>","confidence":<number 0.0-1.0>}. Do not include any other text.`;
 			const promptUser = `Document text:\n\n${docText}`;
 			try {
 				const aiResp = await fetch('https://api.openai.com/v1/chat/completions', {
 					method: 'POST',
 					headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` },
 					body: JSON.stringify({ model: 'gpt-3.5-turbo', messages: [ { role: 'system', content: promptSystem }, { role: 'user', content: promptUser } ], max_tokens: 200 })
 				});
 				if (!aiResp.ok) {
 					const t = await aiResp.text();
 					throw new Error('OpenAI error: ' + aiResp.status + ' ' + t);
 				}
 				const j = await aiResp.json();
 				const txt = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
 				let obj = null;
 				try {
 					// extract first JSON block
 					const m = txt && txt.match(/\{[\s\S]*\}/);
 					if (m) obj = JSON.parse(m[0]);
 				} catch (e) {
 					console.warn('Failed to parse topic JSON', e, txt);
 				}
				if (obj && obj.topic) {
					topicOutput.value = obj.topic;
					// Persist detected topic (keep until next detection) and auto-run source finding
					try {
						chrome.storage.local.set({ detected_topic: { topic: obj.topic, summary: obj.summary || '', confidence: typeof obj.confidence === 'number' ? obj.confidence : null, ts: Date.now() } }, async () => {
							try {
								await fetchAndPersistSources(obj.topic);
							} catch (err) {
								console.warn('Auto-find sources failed', err);
							}
						});
					} catch (e) {}
				} else {
 					// fallback to best-effort short label and summary if model didn't follow JSON
 					if (txt) {
 						// show first line as topic, remainder as summary
 						const lines = txt.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
						topicOutput.value = lines[0] ? lines[0].slice(0,200) : 'Unable to detect topic';
						try {
							chrome.storage.local.set({ detected_topic: { topic: topicOutput.value, summary: lines.slice(1).join(' ').slice(0,500) || '', confidence: null, ts: Date.now() } }, async () => {
								try {
									await fetchAndPersistSources(topicOutput.value);
								} catch (err) {
									console.warn('Auto-find sources failed', err);
								}
							});
						} catch (e) {}
 					} else {
 						topicOutput.value = 'Unable to detect topic';
 					}
 				}
 			} catch (err) {
 				alert('Failed to detect topic: ' + err.message);
 			}
 		});
 	} catch (err) {
 		alert(err.message || 'Failed to extract doc text');
 	} finally {
 		detectTopicBtn.disabled = false;
 		detectTopicBtn.textContent = 'Detect Topic';
 	}
});

// (Removed older AI-driven source generator: replaced by CrossRef/arXiv fetch earlier.)

// Apply to Google Docs flow
applyBtn && applyBtn.addEventListener('click', async () => {
	// read plan
	chrome.storage.local.get(['format_plan'], async (items) => {
		// Read the saved styling JSON and current file content to ask the AI to produce an actionable plan
		const styleJson = await new Promise((res) => chrome.storage.local.get(['style_json'], (it) => res(it.style_json)));
		if (!styleJson) return alert('No styling JSON available. Run analysis first.');

		chrome.storage.local.get(['openai_api_key'], async (items) => {
			const key = items.openai_api_key || apiKeyInput.value.trim();
			if (!key) return alert('Set your OpenAI API key first.');

			// Ask the model to convert styling JSON into an array of rules: {pattern, style}
			const convertSystem = `You are an assistant that converts a styling specification (JSON) and an example document text into an array of formatting rules suitable for applying to a Google Doc. Each rule must be {"pattern": "<JS regex>", "style": "heading1|heading2|bold|italic|bullet|normal"}. Only return valid JSON array.`;
			const convertUser = `Styling JSON:\n${JSON.stringify(currentStyleJson || styleJson)}\n\nDocument text (for matching):\n${currentText.slice(0,15000)}`;
			try {
				const resp = await fetch('https://api.openai.com/v1/chat/completions', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'Authorization': `Bearer ${key}`
					},
					body: JSON.stringify({ model: 'gpt-3.5-turbo', messages: [ { role: 'system', content: convertSystem }, { role: 'user', content: convertUser } ], max_tokens: 800 })
				});
				if (!resp.ok) {
					const t = await resp.text();
					throw new Error('API error: ' + resp.status + ' ' + t);
				}
				const d = await resp.json();
				const text = d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
				let plan = [];
				try {
					const m = text && text.match(/\[[\s\S]*\]/);
					if (m) plan = JSON.parse(m[0]);
				} catch (e) {
					console.warn('Failed to parse plan JSON', e, text);
				}
				if (!plan || !plan.length) return alert('Could not generate a formatting plan from the styling JSON. See AI output.');

				// store for content script and send message to active tab
				chrome.storage.local.set({ format_plan: plan }, async () => {
					try {
						const tabs = await new Promise((res) => chrome.tabs.query({ active: true, currentWindow: true }, res));
						if (!tabs || !tabs[0]) return alert('Open your Google Doc in the active tab before applying.');
						const tabId = tabs[0].id;
						(async () => {
							try {
								await sendMessageToTab(tabId, { action: 'applyFormat', plan });
								alert('Formatting request sent. Check the document — changes may be applied heuristically.');
							} catch (e) {
								alert('Error sending message to the page: ' + (e && e.message) + '\nMake sure you have a Google Doc open and have reloaded it since installing the extension.');
							}
						})();
					} catch (e) {
						alert('Failed to send formatting message: ' + e.message);
					}
				});
			} catch (err) {
				alert('Failed to convert styling JSON to plan: ' + err.message);
			}
		});
	});
});

// Download styling JSON
downloadBtn && downloadBtn.addEventListener('click', async () => {
	chrome.storage.local.get(['style_json'], (items) => {
		const st = items.style_json;
		if (!st) return alert('No styling JSON found. Run analysis first.');
		const contents = JSON.stringify(st, null, 2);
		const blob = new Blob([contents], { type: 'application/json' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = (currentFile && currentFile.name ? currentFile.name.replace(/\.[^/.]+$/, '') : 'styling') + '_style.json';
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
	});
});

// Debug extracted-text UI and handler removed