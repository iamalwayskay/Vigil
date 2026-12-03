import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vigil-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
export function packageCandidate(root, name = 'candidate') {
  const target = path.join(root, name);
  const members = ['vigil', 'classify', 'LICENSE', 'app/package.json', 'app/renderer/dist/index.html',
    'app/daemon/timewatcherd.mjs', 'app/daemon/vigil.service', 'app/assets/icon.png',
    'app/app-server/server.mjs', 'app/app-server/handlers.mjs', 'app/app-server/http-server.mjs',
    'app/app-server/open.mjs', 'app/shared/app-channels.mjs', 'trackerd/trackerd', 'tray/vigil-tray',
    ...['vigil-tracker.service', 'vigil-classifier.service', 'vigil-classifier.timer',
      'vigil-app.socket', 'vigil-app.service', 'vigil-tray.service'].map(unit => `systemd/${unit}.in`)];
  for (const file of members) {
    const output = path.join(target, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    if (file.startsWith('systemd/')) fs.copyFileSync(path.join(repo, file), output);
    else if (file === 'app/daemon/vigil.service') fs.copyFileSync(path.join(repo, 'daemon/vigil.service'), output);
    else fs.writeFileSync(output, file, { mode: 0o700 });
  }
  return target;
}
