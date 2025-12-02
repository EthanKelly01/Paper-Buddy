const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const copyScript = path.join(projectRoot, 'scripts', 'copy-libs.js');

function run(cmd) {
  console.log('> ', cmd);
  execSync(cmd, { stdio: 'inherit', cwd: projectRoot });
}

// 1) Copy libs into ./libs
if (fs.existsSync(copyScript)) {
  console.log('Copying libs...');
  run(`node "${copyScript}"`);
} else {
  console.warn('copy-libs.js not found; skipping copy step');
}

// 2) Remove node_modules to create a clean package
const nm = path.join(projectRoot, 'node_modules');
if (fs.existsSync(nm)) {
  console.log('Removing node_modules...');
  // Use rimraf-like removal without adding dependency
  try {
    if (process.platform === 'win32') {
      // Use powershell Remove-Item for robust removal on Windows
      run(`powershell -Command "Remove-Item -Recurse -Force -LiteralPath '${nm}'"`);
    } else {
      run(`rm -rf "${nm}"`);
    }
    console.log('node_modules removed.');
  } catch (err) {
    console.error('Failed to remove node_modules:', err.message);
    process.exit(1);
  }
} else {
  console.log('node_modules not present; nothing to remove.');
}

console.log('Packaging helper finished. You can now zip the folder for distribution.');
