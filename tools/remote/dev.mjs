// make remote-dev: the simulation server and the web server run on the dev machine, on its own localhost, and their
// ports come to this computer's localhost through SSH. Nothing but SSH is open on the machine.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { ROOT, fail } from './core.mjs';
import { need, sshArgs, pin, LOST } from './machine.mjs';
import { send, line, there } from './work.mjs';

/** The ports on the machine's localhost: the web server with the viewer, and the simulation server (WebSocket). */
export const PORTS = { web: 8477, sim: 8478 };

/** A port number from an option, or the default; anything else is refused with what to give. */
export function port(value, fallback, name) {
  if (value === undefined || value === true || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw fail(`Give the port as a whole number between 1024 and 65535, for example ${name.toUpperCase()}=${fallback + 100}. "${value}" is not one.`);
  return n;
}

/** Whether a port of this computer's localhost is free. */
export const free = (p) => new Promise((resolve) => {
  const s = createServer();
  s.once('error', () => resolve(false));
  s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)));
});

const hasTask = (name) => new RegExp(`^${name}:`, 'm').test(readFileSync(join(ROOT, 'Makefile'), 'utf8'));

async function dev({ opts, rest }) {
  const m = need(), here = { web: port(opts.web, PORTS.web, 'web'), sim: port(opts.sim, PORTS.sim, 'sim') };
  if (here.web === here.sim) throw fail('The viewer and the simulation server need two different ports. Give two: make remote-dev WEB=8577 SIM=8578');
  for (const [name, p] of Object.entries(here)) {
    if (!(await free(p))) throw fail(`Port ${p} is taken on this computer, so the ${name === 'web' ? 'viewer' : 'simulation server'} cannot be brought here. Close the program that holds it (find it with: lsof -nP -iTCP:${p} -sTCP:LISTEN), or use another port: make remote-dev ${name.toUpperCase()}=${p + 100}`);
  }
  if (!rest.length && !hasTask('dev')) throw fail('There is nothing to serve yet: the task "dev", which starts the simulation server and the viewer, comes with Phase 2 of the plan. The tunnel can be tried with any server, for example: node tools/remote.mjs dev -- python3 -m http.server 8477 --bind 127.0.0.1');
  const command = rest.length ? line(rest) : 'make dev';
  send(m);
  pin(m);
  console.log(`The viewer is at http://127.0.0.1:${here.web}/ once the servers are up (simulation server: port ${here.sim}). Both run on the dev machine. Stop with Ctrl-C.\n`);
  // A terminal is asked for on the machine even when there is none here: the servers then stop when the connection does.
  const forward = [{ here: here.web, there: PORTS.web }, { here: here.sim, there: PORTS.sim }];
  const child = spawn('ssh', [...sshArgs(m, { forward }).slice(0, -1), '-tt', sshArgs(m).at(-1), there(command)], { stdio: 'inherit' });
  const stop = () => child.kill('SIGTERM');
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, stop);
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (c, signal) => resolve(signal ? 130 : c ?? 1)); });
  if (code === 255) throw fail(`${LOST} (If it says "Address already in use" above, a port is taken: see "lsof -nP -iTCP:${here.web} -sTCP:LISTEN".)`);
  return code === 130 ? 0 : code;
}

export const commands = {
  dev: { about: 'Run the servers on the dev machine and bring the viewer here: http://127.0.0.1:8477/ (--web=, --sim=: other ports here)', run: dev },
};
