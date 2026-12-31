// The life of the dev machine: make it, look at it, give it more time, log in, destroy it.
// Terraform (infra/dev) makes and destroys; the time limit is part of the machine's name, where the cost guard reads it.

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TF, REMOTE, fail, sh, token, linode, span, money, clock, hours } from './core.mjs';
import { sshKey } from './check.mjs';

export const DEFAULT_HOURS = 8;
const RECORD = join(TF, 'terraform.tfstate');                         // what Terraform has made; it holds no token
const KNOWN = join(TF, '.known_hosts');                               // the machine's host key, kept apart from yours
const HOSTKEY = join(TF, '.host_key.pub');                            // its public half, from when the machine was made
const MUX = join(homedir(), '.ssh', 'terrain-factory-%C');            // one connection shared by the commands that follow
const LINODES = 'https://cloud.linode.com/linodes';

/** Other parts of the tool add what must happen around making and destroying: the cost guard, fetching results. */
export const hooks = { beforeUp: [], afterUp: [], beforeDown: [], afterDown: [], statusLines: [] };

export const NONE = 'There is no dev machine. Make one with: make remote-up';
export const LOST = 'The dev machine did not answer. See whether it is still there with "make remote-status". If this computer has changed networks since the machine was made, "make remote-up" lets its new address in.';
export const STRANGER = 'This computer has no record of the machine\'s SSH host key (infra/dev/.host_key.pub is missing), so it cannot be sure whom it would be talking to, and will not connect. Destroy the machine with "make remote-down" and make a new one with "make remote-up".';
export const GONE = 'The dev machine is gone: the cost guard deleted it when its time was up, or it was deleted in Cloud Manager. Clear what is left of it with "make remote-down", or make a new one with "make remote-up".';

// ------------------------------------------------------------------------------------------------------ Terraform

function tf(args, { secret = true, env = {} } = {}) {
  const run = (a, env) => sh('terraform', [`-chdir=${TF}`, ...a], { capture: true, env: { TF_IN_AUTOMATION: '1', ...env } });
  if (!existsSync(join(TF, '.terraform'))) {
    const r = run(['init', '-input=false', '-no-color']);
    if (r.code) throw fail('Terraform could not fetch what it needs for Linode. Check the internet connection, then run this again.', errorOf(r));
  }
  return run(args, secret ? { ...env, LINODE_TOKEN: token() } : env);
}

/** What Terraform said went wrong: from its first "Error:" on, without the frame. */
export function errorOf({ out = '', err = '' }) {
  const text = `${err}\n${out}`.replace(/\u001b\[[0-9;]*m/g, '').replace(/^[│╷╵] ?/gm, '');
  const at = text.indexOf('Error:');
  return (at < 0 ? text : text.slice(at)).split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 14).join('\n');
}

/** What to do about a failed `terraform apply`, from what Linode objected to. */
export function whyNotMade(detail) {
  if (/\[401\]|Invalid Token/i.test(detail)) return 'Linode did not accept the token: it is mistyped, expired or revoked. See "make remote-check" for how to store a new one.';
  if (/\[403\]|not authorized|Unauthorized/i.test(detail)) return 'The Linode token may not make machines or firewalls. See "make remote-check" for the rights it needs.';
  if (/\[429\]|Too Many Requests/i.test(detail)) return 'Linode asks to slow down. Wait a minute, then run this again.';
  if (/account limit|limit reached|exceed/i.test(detail)) return 'Linode does not let this account have a machine of this size (an account limit). Ask Linode support to raise the limit, or name a smaller plan in infra/dev/terraform.tfvars, for example: type = "g6-dedicated-16"';
  if (/must be unique|already exists/i.test(detail)) return `Linode already has a machine or a firewall named "terrain-factory-dev…" that this folder does not know about. Delete it at ${LINODES} (and under Firewalls), then run this again.`;
  if (/not available|capacity|unavailable|out of stock/i.test(detail)) return 'Linode has no machine of this plan free in this region right now. Try again later, or name another plan or region in infra/dev/terraform.tfvars (see terraform.tfvars.example).';
  return 'Terraform stopped before the machine was ready. See with "make remote-status" whether one was made, and remove what was made with "make remote-down". The detail says what went wrong.';
}

/**
 * What Terraform knows of the machine: { id, host, key, expires_at, type, region, label }, or null when it has made
 * none. A machine deleted behind Terraform's back (by the cost guard) is still returned: only Linode knows.
 */
export function machine(file = RECORD) {
  if (!existsSync(file)) return null;
  let o;
  try { o = JSON.parse(readFileSync(file, 'utf8')).outputs ?? {}; }
  catch (e) { throw fail('Terraform\'s record of the machine, infra/dev/terraform.tfstate, cannot be read. If "terraform -chdir=infra/dev show" fails too, put back the copy beside it: terraform.tfstate.backup.', e.message); }
  return o.host?.value ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.value])) : null;
}

export function need() {
  const m = machine();
  if (!m) throw fail(NONE);
  return m;
}

/** The number of the machine Terraform has made, whether or not it got as far as noting its address. */
export function madeId(file = RECORD) {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')).resources?.find((r) => r.type === 'linode_instance' && r.name === 'dev')?.instances?.[0]?.attributes?.id ?? null; }
  catch { return null; }
}

function apply(from, expires, hostKey) {
  const env = hostKey ? { TF_VAR_host_key_private: hostKey.private, TF_VAR_host_key_public: hostKey.public } : {};
  const r = tf(['apply', '-auto-approve', '-input=false', '-no-color', `-var=ssh_from=${JSON.stringify(from)}`, `-var=expires_at=${expires}`], { env });
  // The record holds the first-start data, and with it the machine's host key: for the owner's eyes only.
  for (const f of [RECORD, `${RECORD}.backup`]) if (existsSync(f)) chmodSync(f, 0o600);
  if (r.code) { const detail = errorOf(r); throw fail(whyNotMade(detail), detail); }
}

// ----------------------------------------------------------------------------------------------- the host key
// A new machine is given an SSH host key that is made here. This computer so knows the key before it connects for
// the first time, checks it at every connection, and never has to take a key on trust.

/** Make a host key for a new machine: { private, public }. The public half is kept; the private half is not. */
export function newHostKey(keep = HOSTKEY) {
  const dir = mkdtempSync(join(tmpdir(), 'terrain-factory-'));
  try {
    const r = sh('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'terrain-factory-dev', '-f', join(dir, 'host')], { capture: true });
    if (r.code) throw fail('A host key for the machine could not be made. "ssh-keygen" is part of OpenSSH: see that it runs, then run this again.', r.err.trim());
    const pair = { private: readFileSync(join(dir, 'host'), 'utf8'), public: readFileSync(join(dir, 'host.pub'), 'utf8').trim() };
    writeFileSync(keep, `${pair.public}\n`);
    return pair;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The line of a known-hosts file that ties an address to a host key. */
export const knownLine = (host, publicKey) => `${host} ${publicKey.trim().split(/\s+/).slice(0, 2).join(' ')}\n`;

/** Write down which host key belongs to the machine's address. Refuses when the key is not on record. */
export function pin(m, from = HOSTKEY, to = KNOWN) {
  if (!existsSync(from)) throw fail(STRANGER);
  writeFileSync(to, knownLine(m.host, readFileSync(from, 'utf8')));
}

// ------------------------------------------------------------------------------------------------------------ SSH

/** An address as a network: "203.0.113.7" becomes "203.0.113.7/32". */
export function cidr(a) {
  const s = a.trim();
  const ok = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(s) || /^[0-9a-f:]+:[0-9a-f:]*(\/\d{1,3})?$/i.test(s);
  if (!ok) throw fail(`"${a}" is not a network address. Give one like 203.0.113.7, or several with commas between them: make remote-up SSH_FROM=203.0.113.7`);
  return s.includes('/') ? s : `${s}/${s.includes(':') ? 128 : 32}`;
}

/** Who may reach SSH on the machine: SSH_FROM when given, else the address this computer is seen under. */
async function whoMayLogIn(env = process.env) {
  if (env.SSH_FROM?.trim()) return env.SSH_FROM.split(',').map(cidr);
  for (const url of ['https://checkip.amazonaws.com', 'https://api.ipify.org']) {
    try {
      const a = (await (await fetch(url, { signal: AbortSignal.timeout(8000) })).text()).trim();
      if (/^(\d{1,3}\.){3}\d{1,3}$/.test(a)) return [cidr(a)];
    } catch { /* the next one */ }
  }
  throw fail('The public address of this computer could not be found out, and the machine\'s firewall must be told whom to let in. Check the internet connection, or give the address yourself: make remote-up SSH_FROM=203.0.113.7');
}

/**
 * The arguments of ssh for the machine. `mux` shares one connection between commands, which makes each of them
 * start at once; `forward` brings ports of the machine's localhost to this computer's.
 */
export function sshArgs(m, { mux = process.env.REMOTE_MUX !== 'off', tty = false, forward = [] } = {}) {
  return [
    '-i', m.key, '-o', 'IdentitiesOnly=yes',
    '-o', `UserKnownHostsFile=${KNOWN}`, '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlgorithms=ssh-ed25519',
    '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', '-o', 'LogLevel=ERROR',
    ...(mux && !forward.length ? ['-o', 'ControlMaster=auto', '-o', `ControlPath=${MUX}`, '-o', 'ControlPersist=10m'] : ['-o', 'ControlPath=none']),
    ...forward.flatMap(({ here, there }) => ['-L', `127.0.0.1:${here}:127.0.0.1:${there}`]),
    ...(forward.length ? ['-o', 'ExitOnForwardFailure=yes'] : []),
    ...(tty ? ['-t'] : []),
    `${REMOTE.user}@${m.host}`,
  ];
}

/** Run a command on the machine (or open a shell, without one). Returns { code, out, err }; code 255 is a lost connection. */
export function ssh(m, command, { capture = false, timeout, ...how } = {}) {
  if (!existsSync(KNOWN)) pin(m);
  return sh('ssh', [...sshArgs(m, how), ...(command ? [command] : [])], { capture, timeout });
}

/** The arguments that close the shared connection. Options go before the address: after it they would be a command. */
export function closeArgs(m) {
  const a = sshArgs(m, { mux: true });
  return [...a.slice(0, -1), '-O', 'exit', a.at(-1)];
}
const closeShared = (m) => { if (m) sh('ssh', closeArgs(m), { capture: true, timeout: 5000 }); };

const PROBE = `S=${REMOTE.state}; L=/var/log/terrain-factory-setup.log
if [ -e $S/ready ]; then echo READY; cat $S/ready
elif [ -e $S/failed ]; then echo FAILED; cat $S/failed; tail -n 12 $L 2>/dev/null
else echo WAIT; grep '^== ' $L 2>/dev/null | tail -n 1; fi`;

/** How far the machine's first start is: { state: 'READY' | 'FAILED' | 'WAIT' | 'UNREACHABLE', lines }. */
export function firstStart(m) {
  const r = ssh(m, PROBE, { capture: true, mux: false, timeout: 25_000 });
  const [state, ...lines] = r.out.trim().split('\n');
  return r.code === 0 && ['READY', 'FAILED', 'WAIT'].includes(state) ? { state, lines } : { state: 'UNREACHABLE', lines: [r.err.trim()] };
}

async function waitUntilReady(m, isNew) {
  const until = Date.now() + 12 * 60_000;
  let shown = '', said = false;
  while (Date.now() < until) {
    const { state, lines } = firstStart(m);
    if (state === 'READY') return lines;
    if (state === 'FAILED') throw fail('The first start of the machine failed, so it cannot be used. Destroy it with "make remote-down" and make a new one with "make remote-up". If it fails again, the detail names the step to mend in infra/dev/setup.sh.', lines.join('\n'));
    // Until the first start has put our host key in place the machine shows another one and is refused: that, too,
    // is waited out. A key that is not ours is never accepted.
    if (!isNew && state === 'UNREACHABLE') throw fail(LOST, lines[0]);
    if (!said) { console.log('Waiting for its first start to finish: three to four minutes.'); said = true; }
    const step = state === 'WAIT' ? (lines[0] ?? '').replace(/^== \S+ | ==$/g, '') : 'Starting up';
    if (step && step !== shown) { console.log(`  ${step} ...`); shown = step; }
    await sleep(5000);
  }
  throw fail('The machine did not finish its first start within 12 minutes. Look at what it is doing with "make remote-ssh" (then: tail /var/log/terrain-factory-setup.log), or destroy it with "make remote-down" and try again.');
}

// ------------------------------------------------------------------------------------------------------- commands

const seconds = () => Math.floor(Date.now() / 1000);
const plan = (type) => (type ? `${type.label}: ${type.vcpus} cores, ${Math.round(type.memory / 1024)} GB` : 'plan unknown');
/** Linode bills by the started hour. */
export const costSoFar = (bornAt, now, rate) => Math.max(1, Math.ceil((now - bornAt) / 3600)) * rate;
const bornAt = (inst) => Date.parse(`${inst.created}Z`) / 1000;

async function up({ opts }) {
  sshKey();
  token();
  for (const h of hooks.beforeUp) await h(opts);
  const before = machine(), now = seconds(), asked = hours(opts.hours, null), id = madeId();
  const isNew = !(id && await linode(`/linode/instances/${id}`));   // none yet, or deleted behind Terraform's back
  const keep = !isNew && before && before.expires_at > now && asked === null;
  const expires = keep ? before.expires_at : now + Math.round((asked ?? DEFAULT_HOURS) * 3600);
  const from = await whoMayLogIn();
  if (isNew) { closeShared(before); rmSync(KNOWN, { force: true }); }
  console.log(isNew ? 'Making the dev machine: about a minute ...' : 'Looking after the dev machine and letting this computer in ...');
  apply(from, expires, isNew ? newHostKey() : null);
  const m = need();
  pin(m);
  const versions = await waitUntilReady(m, isNew);
  for (const h of hooks.afterUp) await h(m);
  const type = await linode(`/linode/types/${m.type}`, { auth: false });
  console.log(`\nThe dev machine is ready at ${m.host} (${plan(type)}${type ? `, ${money(type.price.hourly)} an hour` : ''}).`);
  if (isNew) console.log(versions.map((l) => `  ${l}`).join('\n'));
  console.log(`It is deleted after ${clock(expires, now)}, in ${span(expires - now)}. More time: make remote-extend H=2. Done for now: make remote-down`);
  return 0;
}

/** The lines of `make remote-status`, from what Terraform, Linode and the machine itself say. */
export function report({ m, inst, type, start, now }) {
  const rate = type?.price?.hourly, age = now - bornAt(inst), left = m.expires_at - now;
  return [
    `Dev machine  ${m.host} in ${inst.region} (${plan(type)}), ${inst.status}`,
    `Up for       ${span(age)}${rate ? `: about ${money(costSoFar(bornAt(inst), now, rate))} so far, at ${money(rate)} for each started hour` : ''}`,
    left > 0
      ? `Time limit   ${clock(m.expires_at, now)}, in ${span(left)}; then the cost guard deletes it. More time: make remote-extend H=2`
      : `Time limit   passed ${span(-left)} ago: the cost guard deletes the machine at its next run. To keep it: make remote-extend H=2`,
    `First start  ${{
      READY: 'finished; the machine is ready',
      WAIT: `still running${start.lines[0] ? `: ${start.lines[0].replace(/^== \S+ | ==$/g, '')}` : ''}`,
      FAILED: `failed at ${start.lines[0] ?? 'an unknown step'}. Destroy the machine with "make remote-down" and make a new one`,
      UNREACHABLE: 'unknown: the machine does not answer this computer. "make remote-up" lets its present address in',
    }[start.state]}`,
  ];
}

/** Machines at Linode that carry our name. Normally one, the one Terraform knows. */
async function atLinode(label = 'terrain-factory-dev') {
  const all = await linode('/linode/instances?page_size=500');
  return (all?.data ?? []).filter((x) => x.label.startsWith(`${label}-`));
}

async function status() {
  const m = machine();
  if (!m) {
    try { token(); } catch { console.log(NONE); return 0; }   // without a token there is nothing more to look up
    const strays = await atLinode();
    if (!strays.length) { console.log(NONE); return 0; }
    throw fail(`Linode has a machine named "${strays[0].label}" that this folder does not know about (its Terraform record is gone), and it costs money while it stands. Delete it at ${LINODES}.`);
  }
  const [inst, type] = await Promise.all([linode(`/linode/instances/${m.id}`), linode(`/linode/types/${m.type}`, { auth: false })]);
  if (!inst) throw fail(GONE);
  const start = inst.status === 'running' ? firstStart(m) : { state: 'WAIT', lines: [] };
  console.log([...report({ m, inst, type, start, now: seconds() }), ...hooks.statusLines.map((line) => line(m))].join('\n'));
  return 0;
}

async function extend({ opts }) {
  const m = need(), more = hours(opts.hours, 2), now = seconds();
  if (!(await linode(`/linode/instances/${m.id}`))) throw fail(GONE);   // or Terraform would quietly make a new one
  const expires = Math.max(now, m.expires_at) + Math.round(more * 3600);
  apply(await whoMayLogIn(), expires);
  for (const h of hooks.afterUp) await h(m);
  console.log(`The dev machine now stays until ${clock(expires, now)}: ${span(expires - now)} from now.`);
  return 0;
}

async function down(args) {
  if (!existsSync(RECORD)) { console.log('There is no dev machine to destroy.'); return 0; }
  sshKey();
  const m = machine();
  const [inst, type] = m ? await Promise.all([linode(`/linode/instances/${m.id}`), linode(`/linode/types/${m.type}`, { auth: false })]) : [];
  if (inst) for (const h of hooks.beforeDown) await h(m, args);
  closeShared(m);
  console.log('Destroying the dev machine ...');
  const r = tf(['destroy', '-auto-approve', '-input=false', '-no-color']);
  if (r.code) throw fail(`The machine could not be destroyed, so it may still be standing and costing money. Run "make remote-down" again; if that fails too, delete "terrain-factory-dev-…" yourself at ${LINODES}.`, errorOf(r));
  for (const f of [KNOWN, HOSTKEY]) rmSync(f, { force: true });
  let strays = await atLinode(m?.label);
  for (let i = 0; strays.length && i < 4; i++) { await sleep(4000); strays = await atLinode(m?.label); }   // Linode takes a moment to drop it from its list
  if (strays.length) throw fail(`Terraform is done, but Linode still lists "${strays[0].label}". It costs money while it stands: delete it at ${LINODES}.`);
  for (const h of hooks.afterDown) await h();
  const now = seconds(), rate = type?.price?.hourly;
  console.log(inst
    ? `The dev machine is destroyed. It stood for ${span(now - bornAt(inst))}${rate ? `: about ${money(costSoFar(bornAt(inst), now, rate))}` : ''}.`
    : 'Nothing is left of the dev machine.');
  return 0;
}

function login({ rest }) {
  const m = need(), r = ssh(m, rest.length ? rest.join(' ') : null, { tty: true });
  if (r.code === 255) throw fail(LOST);
  return r.code;
}

export const commands = {
  up: { about: 'Make the dev machine, or let this computer in again (--hours=8: the time limit)', run: up },
  status: { about: 'Say what the dev machine is doing, how long it has stood and what it has cost', run: status },
  extend: { about: 'Give the dev machine more time (--hours=2)', run: extend },
  ssh: { about: 'Open a shell on the dev machine', run: login },
  down: { about: 'Destroy the dev machine', run: down },
};
