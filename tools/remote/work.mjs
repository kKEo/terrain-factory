// Working on the dev machine: send this folder there, run a command there, fetch the results.

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, REMOTE, fail, sh, shq } from './core.mjs';
import { need, ssh, sshArgs, hooks, LOST } from './machine.mjs';

/** What never leaves this computer: secrets, Terraform's record of the machine, git's history, private settings. */
export const NEVER_SENT = ['.git/', '*.tfvars', '*.tfstate', '*.tfstate.*', '*.tfplan', '.terraform/', '.known_hosts', '.host_key.pub',
  '.env', '.env.*', '.claude/', '*.pem', '*.key', 'id_rsa*', 'id_ed25519*'];
/** What is made on the machine. It is not sent, and a sync does not delete it there. */
export const MADE_THERE = ['target/', 'node_modules/', 'out/', 'web/pkg/'];
const LITTER = ['.DS_Store', '.idea/', '.vscode/'];

const rsh = (m) => `ssh ${sshArgs(m).slice(0, -1).map(shq).join(' ')}`;
const at = (m, path = '') => `${REMOTE.user}@${m.host}:${REMOTE.dir}/${path}`;

/** The arguments of rsync that make the machine's folder a copy of this one. */
export function sendArgs(m, root = ROOT) {
  return ['-az', '--delete', '--timeout=30', ...[...NEVER_SENT, ...MADE_THERE, ...LITTER].map((x) => `--exclude=${x}`), '-e', rsh(m), `${root}/`, at(m)];
}

/** The arguments of rsync that bring the machine's out/ here. Nothing here is deleted. */
export function fetchArgs(m, root = ROOT) {
  return ['-az', '--timeout=30', '-e', rsh(m), at(m, 'out/'), `${root}/out/`];
}

function rsync(args, what) {
  const r = sh('rsync', args, { capture: true });
  if (r.code === 0 || r.code === 24) return;   // 24: a file went away while it was being read, which is harmless
  const detail = r.err.trim().split('\n').slice(-6).join('\n');
  if ([12, 30, 35, 255].includes(r.code) || /connection|timed out|unreachable|refused|closed/i.test(detail)) throw fail(LOST, detail);
  throw fail(`${what} If the disk of either computer is full, make room; otherwise the detail says which file was the trouble.`, detail);
}

export function send(m) { rsync(sendArgs(m), 'This folder could not be sent to the dev machine.'); }

export function fetchResults(m) {
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  const r = ssh(m, `mkdir -p ${REMOTE.dir}/out`, { capture: true, timeout: 30_000 });
  if (r.code) throw fail(LOST, r.err.trim());
  rsync(fetchArgs(m), 'The results could not be fetched from the dev machine.');
}

/**
 * What to run there, from what was typed after "--". One word is taken as a line for the shell, so that pipes and
 * "&&" work; several words are taken as a program and its arguments, each kept whole.
 */
export function line(rest) {
  const given = rest.filter((w) => w !== '');
  if (!given.length) throw fail('Say what to run on the dev machine: make remote-run CMD="cargo test"   (or: node tools/remote.mjs run -- cargo test)');
  return given.length === 1 ? given[0] : given.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : shq(w))).join(' ');
}

/** The command as the machine gets it: in the work folder, in a login shell, so that cargo and node are found. */
export const there = (command) => `cd ${REMOTE.dir} && exec bash -lc ${shq(command)}`;

function sync() {
  const t = Date.now();
  send(need());
  console.log(`This folder is on the dev machine (${((Date.now() - t) / 1000).toFixed(1)} s).`);
  return 0;
}

function run({ opts, rest }) {
  const command = line(rest), m = need();
  if (!opts['no-sync']) send(m);
  const r = ssh(m, there(command), { tty: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  if (r.code === 255) throw fail(LOST);
  return r.code;
}

function pull() {
  fetchResults(need());
  console.log('The results of the dev machine are in out/.');
  return 0;
}

/** make remote-<task>: run a task of the Makefile on the machine. */
function task({ plain, opts }) {
  const [name] = plain;
  const tasks = [...readFileSync(join(ROOT, 'Makefile'), 'utf8').matchAll(/^([a-z][a-z0-9-]*):/gm)].map((x) => x[1]).filter((t) => !t.startsWith('remote-') && t !== 'node');
  if (!name || !tasks.includes(name)) throw fail(`There is no task "${name ?? ''}" to run on the dev machine. Any task of the Makefile runs there as "make remote-<task>"; there are: ${tasks.join(', ')}.`);
  return run({ opts, rest: [`make ${name}`] });
}

// Before the machine is destroyed its results are fetched. A machine that does not answer is destroyed all the same.
hooks.beforeDown.push((m) => {
  try { fetchResults(m); console.log('Its results are in out/.'); }
  catch (e) { console.log(`Its results could not be fetched (${e.detail ? String(e.detail).split('\n')[0] : 'it does not answer'}); destroying it all the same.`); }
});

export const commands = {
  sync: { about: 'Send this folder to the dev machine', run: sync },
  run: { about: 'Send this folder, then run a command there: run -- cargo test   (--no-sync: do not send first)', run },
  pull: { about: 'Fetch out/ (reports, screenshots, benchmarks) from the dev machine', run: pull },
  task: { about: 'Send this folder, then run a task of the Makefile there: task test', run: task },
};
