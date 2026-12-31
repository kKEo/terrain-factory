import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fix, token, linode, shq, span, money, clock, words, hours, TOKEN_HELP, SERVICE } from './core.mjs';
import { sshKey } from './check.mjs';

test('the token comes from the environment first, then from the Keychain', () => {
  assert.equal(token({ LINODE_TOKEN: ' abc ' }, () => 'kept'), 'abc');
  assert.equal(token({}, () => 'kept'), 'kept');
  assert.equal(token({ LINODE_TOKEN: '  ' }, () => 'kept'), 'kept');
});

test('without a token the message says how to make and store one', () => {
  assert.throws(() => token({}, () => null), (e) => e instanceof Fix && e.fix === TOKEN_HELP);
  assert.match(TOKEN_HELP, /cloud\.linode\.com\/profile\/tokens/);
  assert.match(TOKEN_HELP, new RegExp(`security add-generic-password .*-s ${SERVICE} -w`));
  assert.match(TOKEN_HELP, /Linodes: read\/write +Firewalls: read\/write +Events: read only +IPs: read only/);
});

const answer = (status, body) => async (url, init) => ({ status, ok: status >= 200 && status < 300, text: async () => (body === undefined ? '' : JSON.stringify(body)), url, init });

test('the Linode API: the token goes in a header, public lists go without', async () => {
  let seen;
  const fetchFn = async (url, init) => { seen = { url, init }; return answer(200, { id: 7 })(url, init); };
  assert.deepEqual(await linode('/linode/instances/7', { fetchFn, tokenFn: () => 'secret' }), { id: 7 });
  assert.equal(seen.url, 'https://api.linode.com/v4/linode/instances/7');
  assert.equal(seen.init.headers.authorization, 'Bearer secret');
  await linode('/linode/types/x', { auth: false, fetchFn, tokenFn: () => { throw new Error('not asked for'); } });
  assert.equal(seen.init.headers.authorization, undefined);
});

test('the Linode API: what is not there is null; refusals say what to do and never show the token', async () => {
  const tokenFn = () => 'secret-token';
  assert.equal(await linode('/x', { fetchFn: answer(404, { errors: [] }), tokenFn }), null);
  assert.deepEqual(await linode('/x', { method: 'DELETE', fetchFn: answer(200), tokenFn }), {});
  for (const [status, expect] of [[401, /did not accept the token/], [403, /may not do this/], [500, /refused the request/]]) {
    await assert.rejects(linode('/x', { fetchFn: answer(status, { errors: [{ reason: 'no' }] }), tokenFn }),
      (e) => e instanceof Fix && expect.test(e.fix) && !`${e.fix}${e.detail}`.includes('secret-token'));
  }
  await assert.rejects(linode('/x', { fetchFn: async () => { throw new TypeError('fetch failed', { cause: new Error('ENOTFOUND') }); }, tokenFn }),
    (e) => e instanceof Fix && /could not be reached/.test(e.fix) && e.detail === 'ENOTFOUND');
});

test('shell quoting keeps a text one word', () => {
  assert.equal(shq('cargo test'), `'cargo test'`);
  assert.equal(shq(`it's; rm -rf "$HOME"`), `'it'\\''s; rm -rf "$HOME"'`);
});

test('spans, money and times read naturally', () => {
  assert.equal(span(20), 'under a minute');
  assert.equal(span(45 * 60), '45 min');
  assert.equal(span(2 * 3600 + 14 * 60 + 59), '2 h 14 min');
  assert.equal(span(8 * 3600), '8 h');
  assert.equal(span(26 * 3600 + 30 * 60), '1 d 2 h');
  assert.equal(span(-5), 'under a minute');
  assert.equal(money(1.928), '$1.93');
  const noon = new Date(2026, 11, 31, 12, 0).getTime() / 1000;
  assert.equal(clock(noon + 6.5 * 3600, noon), '18:30');
  assert.equal(clock(noon + 24 * 3600, noon), '1 Jan 12:00');
});

test('options, plain words and what is passed on are told apart', () => {
  assert.deepEqual(words(['--hours=4', 'x', '--force', '--', 'cargo', 'test', '--release']),
    { opts: { hours: '4', force: true }, plain: ['x'], rest: ['cargo', 'test', '--release'] });
  assert.deepEqual(words([]), { opts: {}, plain: [], rest: [] });
});

test('hours: a sensible number or a message that says what to give', () => {
  assert.equal(hours(undefined, 8), 8);
  assert.equal(hours('', 8), 8);
  assert.equal(hours('4', 8), 4);
  assert.equal(hours('0.25', 8), 0.25);
  for (const bad of ['0', '-1', 'soon', '100']) assert.throws(() => hours(bad, 8), (e) => e instanceof Fix && /between 0\.25 and 72/.test(e.fix));
});

test('the SSH key is read from the settings file, and each way it can be wrong says what to do', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-remote-')), vars = join(dir, 'terraform.tfvars');
  const refuses = (pattern) => assert.throws(() => sshKey(vars), (e) => e instanceof Fix && pattern.test(e.fix));
  refuses(/Copy infra\/dev\/terraform\.tfvars\.example/);
  writeFileSync(vars, '# nothing\n');
  refuses(/names no SSH key/);
  writeFileSync(vars, `ssh_public_key_file = "${dir}/id.pub"\n`);
  refuses(/does not exist/);
  writeFileSync(join(dir, 'id.pub'), 'ssh-ed25519 AAAA test\n');
  refuses(/private half/);
  writeFileSync(join(dir, 'id'), 'private\n');
  assert.deepEqual(sshKey(vars), { pub: `${dir}/id.pub`, key: `${dir}/id` });
});
