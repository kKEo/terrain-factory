// The cost guard, seen from this computer: is it in place, switch it on when a machine is made, off when it is gone.
// The guard itself is tools/reaper.mjs, run every 15 minutes by .github/workflows/dev-machine-reaper.yml.
//
// Its Linode token is a secret of a GitHub environment that only the default branch may use. A run started from
// any other branch, whose files could say anything, is therefore refused the token by GitHub itself.

import { ROOT, Fix, fail, sh } from './core.mjs';
import { hooks } from './machine.mjs';
import { CHECKS } from './check.mjs';

export const WORKFLOW = 'dev-machine-reaper.yml';
export const SECRET = 'LINODE_REAPER_TOKEN';
export const ENVIRONMENT = 'dev-machine-guard';
const WITHOUT = 'To make a machine without the guard this once, and to remember "make remote-down" yourself: make remote-up GUARD=off';
const E = `repos/{owner}/{repo}/environments/${ENVIRONMENT}`;

const gh = (args, input) => {
  const r = sh('gh', args, { capture: true, cwd: ROOT, input });
  return { ...r, text: `${r.err}\n${r.out}` };
};
const absent = (r) => r.code !== 0 && /HTTP 404/.test(r.text);
const lines = (r) => r.out.split('\n').map((l) => l.trim()).filter(Boolean);

function ask(run, args, what) {
  const r = run(args);
  if (r.code && !absent(r)) throw fail(`GitHub could not be asked about ${what}. See that "gh auth status" shows you logged in as an owner of the repository and that this folder's "origin" is the repository on GitHub, then run this again.`, r.text.trim());
  return r;
}

/**
 * What stands between a forgotten machine and its bill:
 *   workflow    'active', 'disabled_manually', … or null when the file is not on the default branch, where alone
 *               GitHub runs it by the clock
 *   branch      the repository's default branch
 *   allowed     the branches that may use the environment: null when there is no environment, '*' when any may
 *   secret      whether the environment holds the token
 *   loose       whether the token is also a secret of the whole repository, where any branch can reach it
 */
export function guard(run = gh) {
  const workflow = ask(run, ['api', `repos/{owner}/{repo}/actions/workflows/${WORKFLOW}`, '--jq', '.state'], 'the cost guard');
  const branch = ask(run, ['api', 'repos/{owner}/{repo}', '--jq', '.default_branch'], 'the repository').out.trim();
  const env = ask(run, ['api', E, '--jq', '.deployment_branch_policy.custom_branch_policies // false'], 'the cost guard\'s environment');
  let allowed = null, secret = false;
  if (!absent(env)) {
    allowed = env.out.trim() === 'true' ? lines(ask(run, ['api', `${E}/deployment-branch-policies`, '--jq', '.branch_policies[].name'], 'the cost guard\'s environment')) : '*';
    secret = lines(ask(run, ['secret', 'list', '--env', ENVIRONMENT, '--json', 'name', '--jq', '.[].name'], 'the cost guard\'s secrets')).includes(SECRET);
  }
  const loose = lines(ask(run, ['secret', 'list', '--json', 'name', '--jq', '.[].name'], 'the repository\'s secrets')).includes(SECRET);
  return { workflow: absent(workflow) ? null : workflow.out.trim(), branch, allowed, secret, loose };
}

const limited = ({ allowed, branch }) => Array.isArray(allowed) && allowed.length === 1 && allowed[0] === branch;

/** Everything that is missing for the guard to work and to be safe, each as an error that says what to do. */
export function gaps(state) {
  return [
    state.workflow === null && fail(`The cost guard is not on GitHub yet, so nothing would delete a machine you forget. Its workflow, .github/workflows/${WORKFLOW}, must be on the default branch: merge the pull request that adds it. ${WITHOUT}`),
    !limited(state) && fail(`The cost guard's token must be kept where only the default branch can use it: in the GitHub environment "${ENVIRONMENT}", which ${state.allowed === null ? 'does not exist yet' : 'other branches may use as it is now'}. Set it up with: make remote-guard`),
    !state.secret && fail(`The cost guard has no Linode token, so it could delete nothing. Make a second token at https://cloud.linode.com/profile/tokens with only "Linodes: read/write" and an expiry, and give it to GitHub (the command asks for it):\n  gh secret set ${SECRET} --env ${ENVIRONMENT}\n${limited(state) ? '' : 'Run "make remote-guard" first: it makes the environment. '}${WITHOUT}`),
    state.loose && fail(`The cost guard's token is also stored as a secret of the whole repository, where a run started from any branch can reach it. Remove that copy; the one in the environment "${ENVIRONMENT}" is the one in use:\n  gh secret delete ${SECRET}`),
  ].filter(Boolean);
}

/** The first thing that is missing, or nothing when the guard is in place. */
export const missing = (state) => gaps(state)[0] ?? null;

/** The changes that make the environment usable by the default branch alone, as calls to GitHub's API. */
export function setupCalls({ allowed, branch }, policies = []) {
  const calls = [];
  if (allowed === null || allowed === '*') calls.push(['PUT', E, { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }]);
  for (const p of policies) if (p.name !== branch) calls.push(['DELETE', `${E}/deployment-branch-policies/${p.id}`]);
  if (!policies.some((p) => p.name === branch)) calls.push(['POST', `${E}/deployment-branch-policies`, { name: branch, type: 'branch' }]);
  return calls;
}

function setup() {
  let state = guard();
  if (!limited(state)) {
    const policies = Array.isArray(state.allowed) ? JSON.parse(ask(gh, ['api', `${E}/deployment-branch-policies`, '--jq', '[.branch_policies[] | {id, name}]'], 'the cost guard\'s environment').out || '[]') : [];
    for (const [method, path, body] of setupCalls(state, policies)) {
      const r = gh(['api', '-X', method, path, ...(body ? ['--input', '-'] : [])], body ? JSON.stringify(body) : undefined);
      if (r.code) throw fail('GitHub did not let the cost guard\'s environment be set up; that takes the rights of an owner of the repository. See "gh auth status", then run this again.', r.text.trim());
    }
    state = guard();
    console.log(`The environment "${ENVIRONMENT}" is set up: only the branch "${state.branch}" may use what it holds.`);
  } else console.log(`The environment "${ENVIRONMENT}" is in place: only the branch "${state.branch}" may use what it holds.`);
  const left = gaps(state);
  if (!left.length) { console.log('The cost guard is complete.'); return 0; }
  console.log(`\nLeft to do for the cost guard:`);
  left.forEach((e, i) => console.log(`\n${i + 1}. ${e.fix}`));
  return 0;
}

function switchTo(on, run = gh) {
  const r = run(['workflow', on ? 'enable' : 'disable', WORKFLOW]);
  return r.code === 0 || /already (enabled|disabled)|not disabled|is not enabled/i.test(r.text);
}

const OFF = `The cost guard could not be switched on, so nothing will delete this machine when its time is up. Switch it on with "gh workflow enable ${WORKFLOW}", or destroy the machine yourself when you are done: make remote-down`;

hooks.beforeUp.push((opts) => {
  if (opts.guard === 'off') { console.log('Without the cost guard, as asked: nothing deletes this machine if it is forgotten. Destroy it with "make remote-down".'); return; }
  const gap = missing(guard());
  if (gap) throw gap;
  if (!switchTo(true)) throw fail(`The cost guard could not be switched on. Switch it on with "gh workflow enable ${WORKFLOW}", then run this again. ${WITHOUT}`);
});

// Looked at again once the machine is ready: a run of the guard that began before the machine existed may have
// switched the guard off in the meantime.
hooks.afterUp.push(() => {
  let state;
  try { state = guard(); } catch { state = null; }
  if (state && !missing(state) && (state.workflow === 'active' || switchTo(true))) return;
  console.log(`\nMind: ${OFF}`);
});

hooks.afterDown.push(() => { try { switchTo(false); } catch { /* it switches itself off at its next run */ } });

hooks.statusLines.push(() => {
  let state;
  try { state = guard(); } catch (e) { return `Cost guard   unknown: ${e instanceof Fix ? e.fix : e.message}`; }
  const gap = missing(state);
  if (gap) return `Cost guard   NOT IN PLACE: nothing deletes this machine when its time is up, so destroy it yourself with "make remote-down". ${gap.fix.split('\n')[0]}`;
  if (state.workflow === 'active') return 'Cost guard   on: GitHub looks every 15 minutes';
  return switchTo(true) ? 'Cost guard   was off, and is switched on again: GitHub looks every 15 minutes' : `Cost guard   OFF. ${OFF}`;
});

let seen;
const once = () => (seen ??= guard());
const part = (name, pick, ok) => [name, () => {
  const gap = pick(once());
  if (gap) throw gap;
  return ok;
}];
CHECKS.push(
  part('Cost guard: its workflow on GitHub', (s) => (s.workflow === null ? gaps({ ...s, allowed: [s.branch], secret: true, loose: false })[0] : null), 'Cost guard: its workflow is on GitHub'),
  part('Cost guard: an environment for the default branch alone', (s) => (limited(s) ? null : gaps({ ...s, workflow: 'active' })[0]), `Cost guard: the environment "${ENVIRONMENT}" is for the default branch alone`),
  part('Cost guard: its Linode token', (s) => (s.secret ? null : gaps({ ...s, workflow: 'active', allowed: [s.branch] })[0]), 'Cost guard: its Linode token is a secret of that environment'),
  part('Cost guard: no copy of its token where any branch can reach it', (s) => (s.loose ? gaps({ ...s, workflow: 'active', allowed: [s.branch], secret: true })[0] : null), 'Cost guard: its token is nowhere else in the repository'),
);

export const commands = {
  guard: { about: 'Set up the cost guard on GitHub (its environment, for the default branch alone) and say what is left to do', run: setup },
};
