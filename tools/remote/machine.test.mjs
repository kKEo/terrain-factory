import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Fix } from './core.mjs';
import { machine, errorOf, whyNotMade, cidr, sshArgs, costSoFar, report } from './machine.mjs';

const M = { id: 42, host: '203.0.113.9', key: '/home/me/.ssh/id', expires_at: 1_800_030_000, type: 'g6-dedicated-32', label: 'terrain-factory-dev' };
const TYPE = { label: 'Dedicated 64GB', vcpus: 32, memory: 65536, price: { hourly: 0.864 } };

test('the machine is read from Terraform\'s record; none made, none there', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-machine-')), file = join(dir, 'terraform.tfstate');
  assert.equal(machine(file), null);
  writeFileSync(file, JSON.stringify({ version: 4, outputs: {} }));
  assert.equal(machine(file), null);
  writeFileSync(file, JSON.stringify({ outputs: { id: { value: 42 }, host: { value: '203.0.113.9' }, expires_at: { value: 5 } } }));
  assert.deepEqual(machine(file), { id: 42, host: '203.0.113.9', expires_at: 5 });
  writeFileSync(file, '{ cut off');
  assert.throws(() => machine(file), (e) => e instanceof Fix && /cannot be read/.test(e.fix));
});

test('Terraform\'s error is shown without its frame and from its first line on', () => {
  const err = 'Plan: 2 to add\n╷\n│ Error: failed to create linode instance\n│ \n│   with linode_instance.dev,\n│ [400] Account Limit reached.\n╵\n';
  assert.equal(errorOf({ err }), 'Error: failed to create linode instance\n  with linode_instance.dev,\n[400] Account Limit reached.');
  assert.equal(errorOf({ out: 'no error word here' }), 'no error word here');
});

test('a machine that could not be made: what to do follows from what Linode objected to', () => {
  for (const [detail, expect] of [
    ['[401] Invalid Token', /did not accept the token/],
    ['[403] Unauthorized', /may not make machines/],
    ['[429] Too Many Requests', /slow down/],
    ['[400] Account Limit reached. Please open a support ticket.', /smaller plan/],
    ['[400] [label] Label must be unique among your linodes', /does not know about/],
    ['[400] g6-dedicated-32 is not available in eu-central', /another plan or region/],
    ['Error: something new', /make remote-status.*make remote-down/],
  ]) assert.match(whyNotMade(detail), expect, detail);
});

test('addresses become networks, and nonsense is refused with an example', () => {
  assert.equal(cidr(' 203.0.113.7 '), '203.0.113.7/32');
  assert.equal(cidr('203.0.113.0/24'), '203.0.113.0/24');
  assert.equal(cidr('2001:db8::1'), '2001:db8::1/128');
  assert.throws(() => cidr('home'), (e) => e instanceof Fix && /SSH_FROM=203\.0\.113\.7/.test(e.fix));
});

test('ssh: our own known-hosts file, the key from the settings, one shared connection', () => {
  const a = sshArgs(M, { mux: true });
  assert.equal(a.at(-1), 'dev@203.0.113.9');
  assert.deepEqual(a.slice(0, 2), ['-i', '/home/me/.ssh/id']);
  assert.ok(a.some((x) => /^UserKnownHostsFile=.*infra\/dev\/\.known_hosts$/.test(x)));
  assert.ok(a.includes('StrictHostKeyChecking=accept-new') && a.includes('ControlMaster=auto'));
  assert.ok(sshArgs(M, { mux: false }).includes('ControlPath=none'));
});

test('ssh: forwarded ports stay on localhost at both ends and never ride on the shared connection', () => {
  const a = sshArgs(M, { mux: true, tty: true, forward: [{ here: 8477, there: 8477 }, { here: 9000, there: 8478 }] });
  assert.ok(a.includes('127.0.0.1:8477:127.0.0.1:8477') && a.includes('127.0.0.1:9000:127.0.0.1:8478'));
  assert.ok(a.includes('ExitOnForwardFailure=yes') && a.includes('ControlPath=none') && a.includes('-t'));
  assert.ok(!a.includes('ControlMaster=auto'));
});

test('cost: every started hour counts', () => {
  assert.equal(costSoFar(0, 60, 0.864), 0.864);
  assert.equal(costSoFar(0, 3600, 0.864), 0.864);
  assert.equal(costSoFar(0, 3601, 0.864), 1.728);
});

test('the status report', () => {
  const now = 1_800_000_000 + 8040, inst = { created: new Date(1_800_000_000_000).toISOString().slice(0, 19), status: 'running', region: 'eu-central' };
  const lines = report({ m: M, inst, type: TYPE, start: { state: 'READY', lines: [] }, now });
  assert.match(lines[0], /^Dev machine {2}203\.0\.113\.9 in eu-central \(Dedicated 64GB: 32 cores, 64 GB\), running$/);
  assert.match(lines[1], /^Up for {7}2 h 14 min: about \$2\.59 so far, at \$0\.86 for each started hour$/);
  assert.match(lines[2], /^Time limit {3}.*, in 6 h 6 min; then the cost guard deletes it\. More time: make remote-extend H=2$/);
  assert.match(lines[3], /^First start {2}finished/);

  const late = report({ m: { ...M, expires_at: now - 720 }, inst, type: null, start: { state: 'WAIT', lines: ['== 10:00:00 Build tools =='] }, now });
  assert.match(late[0], /plan unknown/);
  assert.equal(late[1], 'Up for       2 h 14 min');
  assert.match(late[2], /passed 12 min ago.*make remote-extend H=2/);
  assert.equal(late[3], 'First start  still running: Build tools');
  assert.match(report({ m: M, inst, type: TYPE, start: { state: 'UNREACHABLE', lines: ['timeout'] }, now })[3], /does not answer.*make remote-up/);
  assert.match(report({ m: M, inst, type: TYPE, start: { state: 'FAILED', lines: ['line 30: apt install'] }, now })[3], /failed at line 30: apt install.*make remote-down/);
});
