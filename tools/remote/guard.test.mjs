import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Fix } from './core.mjs';
import { guard, gaps, missing, WORKFLOW, SECRET } from './guard.mjs';

/** A stand-in for gh: answers by the first words of the command. */
const fake = (answers) => (args) => {
  const key = Object.keys(answers).find((k) => args.join(' ').startsWith(k));
  const a = { code: 0, out: '', err: '', ...answers[key] };
  return { ...a, text: `${a.err}\n${a.out}` };
};

test('the guard is in place when its workflow is on the default branch and its token is a secret', () => {
  const state = guard(fake({ api: { out: 'active\n' }, 'secret list': { out: `OTHER\n${SECRET}\n` } }));
  assert.deepEqual(state, { workflow: 'active', secret: true });
  assert.equal(missing(state), null);
  assert.equal(missing({ workflow: 'disabled_manually', secret: true }), null, 'switched off is not missing: "make remote-up" switches it on');
});

test('a workflow that is not on the default branch: merge it, or go without, said plainly', () => {
  const state = guard(fake({ api: { code: 1, err: 'gh: Not Found (HTTP 404)' }, 'secret list': { out: `${SECRET}\n` } }));
  assert.deepEqual(state, { workflow: null, secret: true });
  const gap = missing(state);
  assert.ok(gap instanceof Fix);
  assert.match(gap.fix, new RegExp(`\\.github/workflows/${WORKFLOW}.*default branch.*merge.*GUARD=off`, 's'));
});

test('no token for the guard: how to make a narrow one and hand it over', () => {
  const state = guard(fake({ api: { out: 'active\n' }, 'secret list': { out: 'OTHER\nLINODE_REAPER_TOKEN_OLD\n' } }));
  assert.equal(state.secret, false);
  assert.match(missing(state).fix, /only "Linodes: read\/write".*gh secret set LINODE_REAPER_TOKEN\n.*GUARD=off/s);
});

test('when GitHub cannot be asked, that is said, and nothing is assumed', () => {
  assert.throws(() => guard(fake({ api: { code: 1, err: 'gh: Bad credentials (HTTP 401)' } })), (e) => e instanceof Fix && /gh auth status/.test(e.fix) && /401/.test(e.detail));
  assert.throws(() => guard(fake({ api: { out: 'active' }, 'secret list': { code: 1, err: 'HTTP 403' } })), (e) => e instanceof Fix && /rights of an owner/.test(e.fix));
});

test('the workflow runs by the clock or by hand only, uses no action from elsewhere, and names the secret', () => {
  const y = readFileSync(new URL(`../../.github/workflows/${WORKFLOW}`, import.meta.url), 'utf8');
  const on = y.slice(y.indexOf('\non:'), y.indexOf('\npermissions:'));
  assert.match(on, /schedule:/);
  assert.match(on, /workflow_dispatch:/);
  assert.ok(!/pull_request|push:|workflow_run|issue/.test(on), 'nothing a stranger can set off');
  assert.ok(!/^\s*-?\s*uses:/m.test(y), 'no action from elsewhere');
  assert.match(y, new RegExp(`secrets\\.${SECRET}`));
  assert.match(y, /contents: read\n\s+actions: write/);
});

test('when both the workflow and the token are missing, both are said at once', () => {
  const all = gaps({ workflow: null, secret: false });
  assert.equal(all.length, 2);
  assert.match(all[0].fix, /merge the pull request/);
  assert.match(all[1].fix, /gh secret set/);
  assert.deepEqual(gaps({ workflow: 'active', secret: true }), []);
});
