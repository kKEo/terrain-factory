#!/usr/bin/env node
// The cost guard of the dev machine. A dev machine carries its time limit in its name, "terrain-factory-dev-<seconds
// since 1970>"; this deletes the ones whose time is up. It is run every 15 minutes by
// .github/workflows/dev-machine-reaper.yml, so a machine that was forgotten does not go on costing money.
//
// It touches nothing but machines whose whole name is that prefix and a number. Its log is public, as the
// repository is: it names our machines only, and never an address or anything else of the account.
//
//   LINODE_TOKEN=... node tools/reaper.mjs [--dry-run]
//
// It needs no other file and no package, so the workflow can run it without installing anything.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PREFIX = 'terrain-factory-dev';

/** The time limit in a machine's name, in seconds since 1970, or null when the machine is not one of ours. */
export function expiryOf(label, prefix = PREFIX) {
  const m = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d{1,11})$`).exec(label ?? '');
  return m ? Number(m[1]) : null;
}

/** Our machines, sorted into those past their time and those within it. Machines that are not ours are left out. */
export function sort(instances, now, prefix = PREFIX) {
  const expired = [], waiting = [];
  for (const x of instances) {
    const expires = expiryOf(x.label, prefix);
    if (expires !== null) (expires <= now ? expired : waiting).push({ id: x.id, label: x.label, expires });
  }
  return { expired, waiting };
}

const span = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);

/**
 * Delete our machines whose time is up. `api(method, path)` asks Linode and returns the answer, or null for
 * something that is not there. Returns { deleted, failed, remaining }: `remaining` counts our machines still standing.
 */
export async function reap({ api, now, dry = false, log = console.log, prefix = PREFIX }) {
  const all = [];
  for (let page = 1, pages = 1; page <= pages; page++) {
    const r = await api('GET', `/linode/instances?page=${page}&page_size=500`);
    all.push(...r.data);
    pages = r.pages ?? 1;
  }
  const { expired, waiting } = sort(all, now, prefix);
  const deleted = [], failed = [];
  for (const x of expired) {
    // Its name may have changed since the list was read: "make remote-extend" renames a machine to give it more time.
    const fresh = await api('GET', `/linode/instances/${x.id}`);
    if (!fresh) continue;
    const expires = expiryOf(fresh.label, prefix);
    if (expires === null) continue;
    if (expires > now) { waiting.push({ ...x, label: fresh.label, expires }); continue; }
    if (dry) { log(`Would delete ${fresh.label}: its time was up ${span(now - expires)} ago.`); waiting.push(x); continue; }
    try {
      await api('DELETE', `/linode/instances/${x.id}`);
      log(`Deleted ${fresh.label}: its time was up ${span(now - expires)} ago.`);
      deleted.push(x);
    } catch (e) {
      log(`Could not delete ${fresh.label}: ${e.message}`);
      failed.push(x);
    }
  }
  for (const x of waiting) if (x.expires > now) log(`${x.label} has ${span(x.expires - now)} left.`);
  if (!expired.length && !waiting.length) log('There is no dev machine.');
  return { deleted, failed, remaining: waiting.length + failed.length };
}

function linode(token) {
  return async (method, path) => {
    const res = await fetch(`https://api.linode.com/v4${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 404) return null;
    const text = await res.text();
    // The answer of Linode is not repeated: this log is public. The status says enough.
    if (!res.ok) throw Object.assign(new Error(`Linode answered ${res.status}`), { status: res.status });
    return text ? JSON.parse(text) : {};
  };
}

const SECRET_HELP = `The cost guard has no Linode token, so it can delete nothing. Make a token at https://cloud.linode.com/profile/tokens with only "Linodes: read/write" and an expiry, and give it to GitHub with:
  gh secret set LINODE_REAPER_TOKEN --env dev-machine-guard
The command asks for the token. Until then, destroy the dev machine by hand when you are done: make remote-down`;

async function main() {
  const token = process.env.LINODE_TOKEN?.trim(), dry = process.argv.includes('--dry-run') || process.env.DRY_RUN === 'true';
  if (!token) { console.error(SECRET_HELP); return 1; }
  let result;
  try { result = await reap({ api: linode(token), now: Math.floor(Date.now() / 1000), dry }); }
  catch (e) {
    console.error(e.status === 401 || e.status === 403
      ? `Linode did not accept the cost guard's token: it is expired, revoked or lacks "Linodes: read/write". No machine was looked at, so a dev machine past its time is still standing. Destroy it with "make remote-down", then make a new token and store it with: gh secret set LINODE_REAPER_TOKEN --env dev-machine-guard\n\nDetail: ${e.message}`
      : `The cost guard could not ask Linode, so no machine was looked at. It tries again in 15 minutes; if a dev machine must go now, use "make remote-down".\n\nDetail: ${e.message}`);
    return 1;
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `remaining=${result.remaining}\n`);
  if (result.failed.length) { console.error('\nA dev machine past its time could not be deleted and still costs money. Destroy it with "make remote-down", or delete it at https://cloud.linode.com/linodes.'); return 1; }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
