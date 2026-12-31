import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fix } from './core.mjs';
import { sendArgs, fetchArgs, line, there, NEVER_SENT, MADE_THERE } from './work.mjs';

const M = { id: 42, host: '203.0.113.9', key: '/home/me/.ssh/id' };

test('a sync copies this folder to the work folder, with deletion, over our ssh', () => {
  const a = sendArgs(M, '/here/project');
  assert.deepEqual(a.slice(-2), ['/here/project/', 'dev@203.0.113.9:/work/terrain-factory/']);
  assert.ok(a.includes('--delete'));
  const e = a[a.indexOf('-e') + 1];
  assert.match(e, /^ssh '-i' '\/home\/me\/\.ssh\/id' /);
  assert.match(e, /'StrictHostKeyChecking=yes'/);
  assert.ok(!e.includes('dev@'), 'rsync adds the address itself');
});

test('fetching results deletes nothing here', () => {
  const a = fetchArgs(M, '/here/project');
  assert.deepEqual(a.slice(-2), ['dev@203.0.113.9:/work/terrain-factory/out/', '/here/project/out/']);
  assert.ok(!a.some((x) => x.startsWith('--delete')));
});

// The list of what is never sent is what keeps secrets on this computer, so it is tried with a real rsync.
test('secrets, Terraform\'s record and git\'s history are not sent; what is made there is not deleted', () => {
  const src = mkdtempSync(join(tmpdir(), 'tf-send-src-')), dst = mkdtempSync(join(tmpdir(), 'tf-send-dst-'));
  const put = (root, path, text = 'x') => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
  const secret = ['.git/config', 'infra/dev/terraform.tfvars', 'infra/dev/terraform.tfstate', 'infra/dev/terraform.tfstate.backup', 'infra/dev/.terraform/x',
    'infra/dev/.known_hosts', 'infra/dev/.host_key.pub', '.env', '.env.local', '.claude/settings.local.json', 'keys/server.pem', 'keys/id_ed25519', 'plan.tfplan'];
  const sent = ['Makefile', 'infra/dev/main.tf', 'infra/dev/terraform.tfvars.example', 'crates/geosim/src/lib.rs', 'tools/remote.mjs'];
  for (const f of [...secret, ...sent, 'target/debug/big', 'out/old.json']) put(src, f);
  for (const f of ['target/release/geosim', 'out/bench.json', 'web/pkg/geosim.wasm', 'node_modules/x/index.js', 'stale.txt']) put(dst, f);

  const excludes = sendArgs(M, src).filter((x) => x.startsWith('--exclude='));
  assert.equal(excludes.length >= NEVER_SENT.length + MADE_THERE.length, true);
  execFileSync('rsync', ['-a', '--delete', ...excludes, `${src}/`, `${dst}/`]);

  for (const f of secret) assert.ok(!existsSync(join(dst, f)), `${f} must not be sent`);
  for (const f of sent) assert.ok(existsSync(join(dst, f)), `${f} must be sent`);
  for (const f of ['target/release/geosim', 'out/bench.json', 'web/pkg/geosim.wasm', 'node_modules/x/index.js']) assert.ok(existsSync(join(dst, f)), `${f} must survive`);
  assert.ok(!existsSync(join(dst, 'target/debug/big')) && !existsSync(join(dst, 'out/old.json')), 'what is made there is not sent from here');
  assert.ok(!existsSync(join(dst, 'stale.txt')), 'a file deleted here is deleted there');
  assert.deepEqual(readdirSync(join(dst, 'infra/dev')).sort(), ['main.tf', 'terraform.tfvars.example']);
});

test('one word is a line for the shell; several are a program and its arguments', () => {
  assert.equal(line(['cargo test -p geosim && make bench']), 'cargo test -p geosim && make bench');
  assert.equal(line(['cargo', 'test', '-p', 'geosim']), 'cargo test -p geosim');
  assert.equal(line(['cargo', 'test', '--', 'my test', "it's"]), `cargo test -- 'my test' 'it'\\''s'`);
  assert.equal(line(['', 'make test', '']), 'make test');
  for (const none of [[], [''], ['', '']]) assert.throws(() => line(none), (e) => e instanceof Fix && /make remote-run CMD="cargo test"/.test(e.fix));
});

test('a command runs in the work folder in a login shell, whatever it contains', () => {
  assert.equal(there('make test'), `cd /work/terrain-factory && exec bash -lc 'make test'`);
  const tricky = `echo "$HOME" 'x'; ls`;
  assert.equal(execFileSync('sh', ['-c', there(tricky).replace('cd /work/terrain-factory && exec bash -lc', 'printf %s')]).toString(), tricky);
});
