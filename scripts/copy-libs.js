const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const libsDir = path.join(projectRoot, 'libs');
if (!fs.existsSync(libsDir)) fs.mkdirSync(libsDir);

const copies = [
  {
    src: path.join(projectRoot, 'node_modules', 'pdfjs-dist', 'build', 'pdf.min.mjs'),
    dest: path.join(libsDir, 'pdf.min.mjs')
  },
  {
    src: path.join(projectRoot, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs'),
    dest: path.join(libsDir, 'pdf.worker.min.mjs')
  },
  {
    src: path.join(projectRoot, 'node_modules', 'tesseract.js', 'dist', 'tesseract.min.js'),
    dest: path.join(libsDir, 'tesseract.min.js')
  },
  {
    src: path.join(projectRoot, 'node_modules', 'tesseract.js', 'dist', 'worker.min.js'),
    dest: path.join(libsDir, 'tesseract.worker.min.js')
  }
];

copies.forEach(({ src, dest }) => {
  try {
    if (!fs.existsSync(src)) {
      console.warn('Source not found, skipping:', src);
      return;
    }
    fs.copyFileSync(src, dest);
    console.log('Copied', src, '->', dest);
  } catch (err) {
    console.error('Failed to copy', src, err.message);
  }
});

console.log('Done.');
