// The cost guard, seen from this computer: is it in place, switch it on when a machine is made, off when it is gone.
// The guard itself is tools/reaper.mjs, run every 15 minutes by .github/workflows/dev-machine-reaper.yml.

import { ROOT, Fix, fail, sh } from './core.mjs';
import { hooks, machine } from './machine.mjs';
import { CHECKS } from './check.mjs';

export const WORKFLOW = 'dev-machine-reaper.yml';
export const SECRET = 'LINODE_REAPER_TOKEN';
const WITHOUT = 'To make a machine without the guard this once, and to remember "make remote-down" yourself: make remote-up GUARD=off';

const gh = (args) => {
  const r = sh('gh', args, { capture: true, cwd: ROOT });
  return { ...r, text: `${r.err}\n${r.out}` };
};

/**
 * What stands between a forgotten machine and its bill: { workflow: 'active' | 'disabled…' | null, secret: true | false }.
 * `workflow` is null when the file is not on the repository's default branch, where alone GitHub runs it by the clock.
 */
export function guard(run = gh) {
  const w = run(['api', `repos/{owner}/{repo}/actions/workflows/${WORKFLOW}`, '--jq', '.state']);
  if (w.code && !/HTTP 404/.test(w.text)) throw fail('GitHub could not be asked about the cost guard. See that "gh auth status" shows you logged in and that this folder\'s "origin" is the repository on GitHub, then run this again.', w.text.trim());
  const s = run(['secret', 'list', '--json', 'name', '--jq', '.[].name']);
  if (s.code) throw fail('GitHub did not say which secrets the repository has; that needs the rights of an owner. See "gh auth status", then run this again.', s.text.trim());
  return { workflow: w.code ? null : w.out.trim(), secret: s.out.split('\n').includes(SECRET) };
}

/** Everything that is missing for the guard to work, each as an error that says what to do. */
export function gaps({ workflow, secret }) {
  return [
    workflow === null && fail(`The cost guard is not on GitHub yet, so nothing would delete a machine you forget. Its workflow, .github/workflows/${WORKFLOW}, must be on the default branch: merge the pull request that adds it. ${WITHOUT}`),
    !secret && fail(`The cost guard has no Linode token, so it could delete nothing. Make a second token at https://cloud.linode.com/profile/tokens with only "Linodes: read/write" and an expiry, and give it to GitHub (the command asks for it):\n  gh secret set ${SECRET}\n${WITHOUT}`),
  ].filter(Boolean);
}

/** The first thing that is missing, or nothing when the guard is in place. */
export const missing = (state) => gaps(state)[0] ?? null;

function switchTo(on, run = gh) {
  const r = run(['workflow', on ? 'enable' : 'disable', WORKFLOW]);
  return r.code === 0 || /already (enabled|disabled)|not disabled|is not enabled/i.test(r.text);
}

const OFF = `The cost guard could not be switched on, so nothing will delete this machine when its time is up. Switch it on with "gh workflow enable ${WORKFLOW}", or destroy the machine yourself when you are done: make remote-down`;

hooks.beforeUp.push((opts) => {
  if (opts.guard === 'off') { console.log('Without the cost guard, as asked: nothing deletes this machine if it is forgotten. Destroy it with "make remote-down".'); return; }
  const gap = missing(guard());
  if (gap) throw gap;
  if (!switchTo(true)) throw fail(`${OFF.replace('this machine', 'a machine').replace(', or destroy the machine yourself when you are done: make remote-down', '')}, then run this again. ${WITHOUT}`);
});

// Looked at again once the machine is ready: a run of the guard that began before the machine existed may have
// switched the guard off in the meantime.
hooks.afterUp.push(() => {
  let state;
  try { state = guard(); } catch { state = null; }
  if (state?.workflow === 'active' && state.secret) return;
  if (state && !missing(state) && switchTo(true)) return;
  console.log(`\nMind: ${OFF}`);
});

hooks.afterDown.push(() => { try { switchTo(false); } catch { /* it switches itself off at its next run */ } });

hooks.statusLines.push(() => {
  let state;
  try { state = guard(); } catch (e) { return `Cost guard   unknown: ${e instanceof Fix ? e.fix : e.message}`; }
  const gap = missing(state);
  if (gap) return `Cost guard   NOT IN PLACE: nothing deletes this machine when its time is up. Destroy it yourself with "make remote-down". ${gap.fix.split('\n')[0]}`;
  if (state.workflow === 'active') return 'Cost guard   on: GitHub looks every 15 minutes';
  return switchTo(true) ? 'Cost guard   was off, and is switched on again: GitHub looks every 15 minutes' : `Cost guard   OFF. ${OFF}`;
});

CHECKS.push(
  ['Cost guard: its workflow on GitHub', () => {
    if (guard().workflow === null) throw gaps({ workflow: null, secret: true })[0];
    return `Cost guard: its workflow is on GitHub${machine() ? '' : ' (it is switched on when a machine is made)'}`;
  }],
  ['Cost guard: its Linode token', () => {
    if (!guard().secret) throw gaps({ workflow: 'active', secret: false })[0];
    return 'Cost guard: its Linode token is a secret of the repository';
  }],
);
