# File AI Analyzer Extension

This is a minimal Chrome extension popup that lets you upload a text/CSV/JSON file and analyze it with OpenAI.

Usage
- Load the extension (Developer mode) and open the popup.
- Enter your OpenAI API key in the popup and click Save.
- Upload a text, CSV, or JSON file and click "Analyze with AI".

Notes & Security
- Your API key is stored locally in the extension storage (`chrome.storage.local`). Keep it secret.
- This demo sends your file content to OpenAI; do not upload sensitive data.
- For large files the content is truncated before sending.

Requirements
- Manifest v3; `host_permissions` allow access to `https://api.openai.com/*`.

Extending
	- To support PDF or images, add client-side parsing or send to a backend for OCR.
	- You can change the model or the prompt inside `popup.js`.

PDF & Image support
	- This update adds client-side extraction for PDFs and images. The popup will first try to use local npm-installed bundles (if you ran `npm install`) and fall back to `libs/` bundles if present.
	- You can either:
	  - Run `npm install pdfjs-dist tesseract.js` in the project and the popup will load the bundles from `node_modules` (preferred for development), or
	  - Manually download and place these files in a `libs/` folder inside the extension directory (same level as `popup.js`):
	    - `libs/pdf.min.js` and `libs/pdf.worker.min.js` (pdf.js bundle). Recommended source: https://mozilla.github.io/pdf.js/getting_started/
	    - `libs/tesseract.min.js` (Tesseract.js bundle). Recommended source: https://github.com/naptha/tesseract.js/

	- If neither `node_modules` nor `libs/` bundles are available, the popup will show an error and ask you to add the required files.

Notes about extracted formatting
	- PDF text extraction tries to recover visible text and basic order but may lose exact font/style metadata. The AI prompt now asks the model to infer document formatting (headings, tables, lists, columns) from the extracted text and to mention OCR limitations when images are used.

Limitations & Next steps
	- The libraries are moderately large; keeping them local avoids remote code execution restrictions for Chrome extensions (manifest v3 forbids executing code fetched from remote at runtime).
	- If you'd like, I can add a small script to automatically download and place these files into `libs/` (for development only), or I can vendor-minify and include a minimal PDF/OCR pipeline directly.
		- I added `scripts/copy-libs.js` to copy the built bundles from `node_modules` into `libs/`, and `scripts/package-extension.js` to copy libs and then remove `node_modules` so you can zip the extension without large dependencies.
		- Run `npm run copy-libs` to copy bundles into `libs/`.
		- Run `npm run package-extension` to copy bundles and remove `node_modules` (convenient before packaging the extension). Remember this deletes `node_modules` — run `npm install` again if you need to continue development.
