const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'win32') {
  console.error('The Inno Setup installer can only be built on Windows.');
  process.exit(1);
}
const root = path.join(__dirname, '..');
const version = require(path.join(root, 'package.json')).version;
const exe = path.join(root, 'out', 'Autonomous-win32-x64', 'Autonomous.exe');
if (!fs.existsSync(exe)) {
  console.error('Packaged app not found. Run "yarn package" first.');
  process.exit(1);
}
const candidates = [
  process.env.ISCC,
  path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.ProgramFiles || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
].filter(Boolean);
const iscc = candidates.find((p) => fs.existsSync(p)) || 'iscc';
try {
  execFileSync(iscc, ['/DAppVersion=' + version, path.join(root, 'installer', 'autonomous.iss')], { stdio: 'inherit' });
  console.log('\nInstaller: out\\installer\\Autonomous-Setup-' + version + '.exe');
} catch (e) {
  if (e.code === 'ENOENT') console.error('Inno Setup 6 not found. Install it: winget install JRSoftware.InnoSetup');
  process.exit(1);
}