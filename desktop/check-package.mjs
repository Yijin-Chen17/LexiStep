import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url)));
const dist = fileURLToPath(new URL('dist/', import.meta.url));
const target = mkdtempSync(join(realpathSync(tmpdir()), 'lexistep-check-'));
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', timeout: 120000 });
if (process.platform === 'darwin') {
  const image = join(dist, 'LexiStep-' + version + '-macOS-' + process.arch + '.dmg');
  run('hdiutil', ['attach', image, '-readonly', '-nobrowse', '-mountpoint', target]);
  try {
    const app = join(target, 'LexiStep.app');
    run('codesign', ['--verify', '--deep', '--strict', app]);
    run(join(app, 'Contents/MacOS/LexiStep'), ['--lexistep-smoke']);
  } finally {
    run('hdiutil', ['detach', target]);
  }
} else if (process.platform === 'win32') {
  const setup = join(dist, 'LexiStep-' + version + '-Windows-x64-Setup.exe');
  run(setup, ['/S', '/D=' + target]);
  run(join(target, 'LexiStep.exe'), ['--lexistep-smoke']);
} else {
  throw new Error('Run this check on macOS or Windows.');
}
