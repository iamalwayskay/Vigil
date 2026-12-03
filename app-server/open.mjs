#!/usr/bin/env node
// The release `vigil` launcher (desktop entry, ~/.local/bin/vigil): opens the
// Vigil dashboard at http://vigil.localhost:5610/ in the default browser. The page
// token rides only in the URL fragment and is never printed.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { APP_PORT } from '../shared/app-channels.mjs';
import { readOrCreateToken } from './token.mjs';

export function appUrl(token, intervention = false) {
  return `http://vigil.localhost:${APP_PORT}/#${intervention ? 'intervention&' : ''}token=${token}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const args = process.argv.slice(2);
  if (args.includes('--hidden')) process.exit(0); // the old login autostart starts nothing
  const configHome = path.isAbsolute(process.env.XDG_CONFIG_HOME ?? '')
    ? process.env.XDG_CONFIG_HOME : path.join(process.env.HOME ?? '/', '.config');
  const token = readOrCreateToken(path.join(configHome, 'vigil', 'app-token'));
  const child = spawn('/usr/bin/xdg-open', [appUrl(token, args.includes('--intervention'))], { detached: true, stdio: 'ignore' });
  child.on('error', error => { console.error(`vigil: could not open the browser: ${error.message}`); process.exitCode = 1; });
  child.unref();
}
