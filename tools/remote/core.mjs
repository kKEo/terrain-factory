// What every command of tools/remote.mjs needs: where things are, errors that say what to do, running programs,
// the Linode token and the Linode API.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
export const TF = join(ROOT, 'infra', 'dev');                 // the Terraform configuration and its local state
export const SERVICE = 'terrain-factory-linode';              // the name of the token in the Keychain
export const REMOTE = { user: 'dev', dir: '/work/terrain-factory', state: '/var/lib/terrain-factory' };

/** An error that leads with what to do. `detail` is the raw message, shown after it. */
export class Fix extends Error {
  constructor(fix, detail) { super(fix); this.fix = fix; this.detail = detail; }
}
export const fail = (fix, detail) => new Fix(fix, detail);

const INSTALL = {
  terraform: 'Terraform was not found. Install it with "brew install terraform" or from https://developer.hashicorp.com/terraform/install, then run this again.',
  gh: 'The GitHub command line tool "gh" was not found. Install it from https://cli.github.com, log in with "gh auth login", then run this again.',
  ssh: 'The program "ssh" was not found. It is part of macOS and of every Linux; install OpenSSH, then run this again.',
  rsync: 'The program "rsync" was not found. It is part of macOS; on Linux install the package "rsync", then run this again.',
};

/**
 * Run a program and wait for it. By default it writes straight to the terminal; with `capture` its output is
 * returned. `env` is added to the environment: secrets go there and never among the arguments, which other
 * programs can read. Returns { code, out, err }; code 124 means it was stopped after `timeout` milliseconds.
 */
export function sh(cmd, args, { capture = false, env, input, timeout, cwd } = {}) {
  const r = spawnSync(cmd, args, {
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8', input, timeout, cwd,
    env: env ? { ...process.env, ...env } : process.env, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error?.code === 'ENOENT') throw fail(INSTALL[cmd] ?? `The program "${cmd}" was not found. Install it, then run this again.`);
  if (r.error?.code === 'ETIMEDOUT') return { code: 124, out: r.stdout ?? '', err: r.stderr ?? '' };
  if (r.error) throw r.error;
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

// ---------------------------------------------------------------------------------------------------- the token

export const TOKEN_RIGHTS = 'Linodes: read/write   Firewalls: read/write   Events: read only   IPs: read only';
export const TOKEN_STORE = `security add-generic-password -U -a "$USER" -s ${SERVICE} -w`;
export const TOKEN_HELP = `No Linode token was found. Make one at https://cloud.linode.com/profile/tokens with an expiry and these rights:
  ${TOKEN_RIGHTS}
Then store it in the Keychain. The command asks for the token, so it reaches no file and not the shell's history:
  ${TOKEN_STORE}
and run this again. (LINODE_TOKEN in the environment is used instead, when it is set.)`;

function keychain() {
  if (process.platform !== 'darwin') return null;
  const r = spawnSync('security', ['find-generic-password', '-s', SERVICE, '-w'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

let kept;
/** The Linode token: LINODE_TOKEN when set, else the Keychain's. It is never printed and never passed as an argument. */
export function token(env = process.env, lookup) {
  if (env.LINODE_TOKEN?.trim()) return env.LINODE_TOKEN.trim();
  const found = lookup ? lookup() : (kept ??= keychain());
  if (!found) throw fail(TOKEN_HELP);
  return found;
}

// ------------------------------------------------------------------------------------------------ the Linode API

/**
 * Ask the Linode API. Returns the answer, or null when the thing does not exist. `auth: false` is for the public
 * lists (plans, regions), which need no token.
 */
export async function linode(path, { method = 'GET', body, auth = true, fetchFn = fetch, tokenFn = token } = {}) {
  const headers = { accept: 'application/json' };
  if (auth) headers.authorization = `Bearer ${tokenFn()}`;
  if (body) headers['content-type'] = 'application/json';
  let res, text;
  try {
    res = await fetchFn(`https://api.linode.com/v4${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    text = await res.text();
  } catch (e) {
    throw fail('Linode could not be reached. Check the internet connection, then run this again.', e.cause?.message ?? e.message);
  }
  if (res.status === 404) return null;
  if (res.status === 401) throw fail(`Linode did not accept the token: it is mistyped, expired or revoked. Make a new one at https://cloud.linode.com/profile/tokens and store it over the old one with:\n  ${TOKEN_STORE}`, text.slice(0, 300));
  if (res.status === 403) throw fail(`The Linode token may not do this. Make one with these rights and store it over the old one with the command below.\n  ${TOKEN_RIGHTS}\n  ${TOKEN_STORE}`, text.slice(0, 300));
  if (!res.ok) throw fail('Linode refused the request. Try again in a minute; if it stays that way, look at https://status.linode.com.', `${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// ------------------------------------------------------------------------------------------------ small helpers

/** Quote a text so that a shell takes it as one word. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** "2 h 14 min" for a number of seconds. */
export function span(seconds) {
  const m = Math.floor(Math.max(0, seconds) / 60);
  if (m < 1) return 'under a minute';
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  return [d && `${d} d`, h && `${h} h`, (!d && min) && `${min} min`].filter(Boolean).join(' ');
}

export const money = (x) => `$${x.toFixed(2)}`;

/** A time of day here, with the date when it is not today: "18:30" or "2 Jan 18:30". */
export function clock(epoch, now = Date.now() / 1000) {
  const d = new Date(epoch * 1000), time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date(now * 1000).toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`;
}

/**
 * Split what was typed after the command: "--hours=4" and "--force" become options, everything after "--" is kept
 * as it is, the rest are plain words.
 */
export function words(argv) {
  const cut = argv.indexOf('--'), head = cut < 0 ? argv : argv.slice(0, cut), rest = cut < 0 ? [] : argv.slice(cut + 1);
  const opts = {}, plain = [];
  for (const a of head) {
    const m = /^--([a-z][a-z-]*)(?:=(.*))?$/.exec(a);
    if (m) opts[m[1]] = m[2] ?? true; else plain.push(a);
  }
  return { opts, plain, rest };
}

/** A whole number of hours from an option, or the default; anything else is refused with what to give. */
export function hours(value, fallback) {
  if (value === undefined || value === true || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 72) throw fail(`Give the hours as a number between 0.25 and 72, for example H=4. "${value}" is not one.`);
  return n;
}
