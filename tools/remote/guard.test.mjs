import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Fix } from './core.mjs';
import { guard, gaps, missing, setupCalls, WORKFLOW, SECRET, ENVIRONMENT } from './guard.mjs';

/** A stand-in for gh: answers by what the command contains. The first key that fits wins. */
const fake = (answers) => (args) => {
  const line = args.join(' '), key = Object.keys(answers).find((k) => line.includes(k));
  const a = { code: 0, out: '', err: '', ...(key ? answers[key] : {}) };
  return { ...a, text: `${a.err}\n${a.out}` };
};
const NOT_FOUND = { code: 1, err: 'gh: Not Found (HTTP 404)' };
const complete = {
  'actions/workflows': { out: 'active\n' },
  'deployment-branch-policies': { out: 'master\n' },
  [`environments/${ENVIRONMENT} `]: { out: 'true\n' },
  'secret list --env': { out: `${SECRET}\n` },
  'secret list --json': { out: 'OTHER\n' },
  '--jq .default_branch': { out: 'master\n' },
};
const GOOD = { workflow: 'active', branch: 'master', allowed: ['master'], secret: true, loose: false };

test('the guard is in place: workflow on the default branch, token in an environment for that branch alone', () => {
  const state = guard(fake(complete));
  assert.deepEqual(state, GOOD);
  assert.deepEqual(gaps(state), []);
  assert.equal(missing({ ...GOOD, workflow: 'disabled_manually' }), null, 'switched off is not missing: "make remote-up" switches it on');
});

test('a workflow that is not on the default branch: merge it, or go without, said plainly', () => {
  const state = guard(fake({ ...complete, 'actions/workflows': NOT_FOUND }));
  assert.equal(state.workflow, null);
  assert.match(missing(state).fix, new RegExp(`\\.github/workflows/${WORKFLOW}.*default branch.*merge.*GUARD=off`, 's'));
});

test('no environment yet: nothing of it is asked for, and the way to make it is said', () => {
  const asked = [];
  const run = (args) => { asked.push(args.join(' ')); return fake({ ...complete, [`environments/${ENVIRONMENT} `]: NOT_FOUND })(args); };
  const state = guard(run);
  assert.deepEqual([state.allowed, state.secret], [null, false]);
  assert.ok(!asked.some((a) => a.includes('deployment-branch-policies') || a.includes('--env')));
  const all = gaps(state);
  assert.match(all[0].fix, /does not exist yet.*make remote-guard/s);
  assert.match(all[1].fix, new RegExp(`gh secret set ${SECRET} --env ${ENVIRONMENT}\\nRun "make remote-guard" first`));
});

test('an environment that other branches may use does not count', () => {
  for (const [answers, why] of [
    [{ ...complete, [`environments/${ENVIRONMENT} `]: { out: 'false\n' } }, 'any branch'],
    [{ ...complete, 'deployment-branch-policies': { out: 'master\nfeature/*\n' } }, 'a second branch'],
    [{ ...complete, 'deployment-branch-policies': { out: '*\n' } }, 'a pattern'],
    [{ ...complete, 'deployment-branch-policies': { out: '' } }, 'no branch at all'],
  ]) assert.match(missing(guard(fake(answers)))?.fix ?? '', /other branches may use as it is now.*make remote-guard/s, why);
});

test('no token in the environment: how to make a narrow one and hand it over', () => {
  const state = guard(fake({ ...complete, 'secret list --env': { out: 'LINODE_REAPER_TOKEN_OLD\n' } }));
  assert.equal(state.secret, false);
  assert.match(missing(state).fix, new RegExp(`only "Linodes: read/write".*gh secret set ${SECRET} --env ${ENVIRONMENT}\\n.*GUARD=off`, 's'));
});

test('a copy of the token as a secret of the whole repository is a gap of its own', () => {
  const state = guard(fake({ ...complete, 'secret list --json': { out: `${SECRET}\n` } }));
  assert.equal(state.loose, true);
  assert.match(missing(state).fix, new RegExp(`any branch can reach it.*gh secret delete ${SECRET}$`, 's'));
  assert.equal(missing({ ...GOOD, secret: false, loose: true }).fix.includes('gh secret set'), true, 'a token only in the wrong place does not count as the guard\'s token');
});

test('when GitHub cannot be asked, that is said, and nothing is assumed', () => {
  assert.throws(() => guard(fake({ ...complete, 'actions/workflows': { code: 1, err: 'gh: Bad credentials (HTTP 401)' } })), (e) => e instanceof Fix && /gh auth status/.test(e.fix) && /401/.test(e.detail));
  assert.throws(() => guard(fake({ ...complete, 'secret list --env': { code: 1, err: 'HTTP 403' } })), (e) => e instanceof Fix && /owner of the repository/.test(e.fix));
});

test('setting up: make the environment for the default branch alone, and take away what else was let in', () => {
  const E = `repos/{owner}/{repo}/environments/${ENVIRONMENT}`, limit = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  assert.deepEqual(setupCalls({ allowed: null, branch: 'master' }), [['PUT', E, limit], ['POST', `${E}/deployment-branch-policies`, { name: 'master', type: 'branch' }]]);
  assert.deepEqual(setupCalls({ allowed: '*', branch: 'main' }), [['PUT', E, limit], ['POST', `${E}/deployment-branch-policies`, { name: 'main', type: 'branch' }]]);
  assert.deepEqual(setupCalls({ allowed: ['master', 'x/*'], branch: 'master' }, [{ id: 1, name: 'master' }, { id: 2, name: 'x/*' }]), [['DELETE', `${E}/deployment-branch-policies/2`]]);
  assert.deepEqual(setupCalls({ allowed: ['old'], branch: 'master' }, [{ id: 7, name: 'old' }]),
    [['DELETE', `${E}/deployment-branch-policies/7`], ['POST', `${E}/deployment-branch-policies`, { name: 'master', type: 'branch' }]]);
});

test('the workflow: by the clock or by hand only, from the default branch only, no action from elsewhere, the token from the environment', () => {
  const y = readFileSync(new URL(`../../.github/workflows/${WORKFLOW}`, import.meta.url), 'utf8');
  const on = y.slice(y.indexOf('\non:'), y.indexOf('\npermissions:'));
  assert.match(on, /schedule:/);
  assert.match(on, /workflow_dispatch:/);
  assert.ok(!/pull_request|push:|workflow_run|issue/.test(on), 'nothing a stranger can set off');
  assert.ok(!/^\s*-?\s*uses:/m.test(y), 'no action from elsewhere');
  assert.match(y, new RegExp(`\\n    environment: ${ENVIRONMENT}\\n`));
  assert.match(y, /\n    if: \$\{\{ github\.event_name == 'schedule' \|\| github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\) \}\}\n/);
  assert.match(y, new RegExp(`secrets\\.${SECRET}`));
  assert.match(y, /contents: read\n\s+actions: write/);
});
