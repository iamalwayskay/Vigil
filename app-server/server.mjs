#!/usr/bin/env node
// Entry of vigil-app.service: serves the Vigil dashboard on 127.0.0.1:5610.
// Started by vigil-app.socket on the first connection (fd 3); exits after ten
// minutes with no request and no open event stream, back to 0 MB.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_PORT } from '../shared/app-channels.mjs';
import { createAppServer } from './http-server.mjs';
import { createHandlers, LIFECYCLE } from './handlers.mjs';
import { readOrCreateToken } from './token.mjs';

const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configHome = path.isAbsolute(process.env.XDG_CONFIG_HOME ?? '')
  ? process.env.XDG_CONFIG_HOME : path.join(process.env.HOME ?? '/', '.config');
const tokenFile = path.join(configHome, 'vigil', 'app-token');
const idleMs = Number(process.env.VIGIL_APP_IDLE_MS) > 0 ? Number(process.env.VIGIL_APP_IDLE_MS) : 600_000;

process.on('uncaughtException', error => console.error('[vigil-app] uncaught:', error?.stack ?? error));

let app = null;
const handlers = createHandlers({ emit: (event, data) => app?.emit(event, data) });
const life = handlers[LIFECYCLE];
app = createAppServer({
  handlers,
  token: readOrCreateToken(tokenFile),
  staticDir: path.join(APP_DIR, 'renderer', 'dist'),
  idleMs,
  checkMs: Math.min(30_000, Math.max(1000, Math.floor(idleMs / 4))),
  onIdle: () => process.exit(0),
  onStreams: count => (count > 0 ? life.watch() : life.unwatch()),
});

const activated = process.env.LISTEN_PID === String(process.pid) && Number(process.env.LISTEN_FDS) >= 1;
if (activated) app.server.listen({ fd: 3 });
else app.server.listen(Number(process.env.VIGIL_APP_PORT) || APP_PORT, '127.0.0.1');
app.server.on('listening', () => console.log(`[vigil-app] listening on ${activated ? 'socket fd 3' : 'a loopback port'}; token file at ${tokenFile}`));
