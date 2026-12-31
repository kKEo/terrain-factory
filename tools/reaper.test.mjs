// The reaper holds a token that can delete machines, so what it may and may not delete is pinned down here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PREFIX, expiryOf, sort, reap } from './reaper.mjs';

const NOW = 1_800_000_000;
const ours = (id, expires) => ({ id, label: `${PREFIX}-${expires}`, ipv4: ['203.0.113.9'] });

test('only a name that is exactly our prefix and a number is ours', () => {
  assert.equal(expiryOf(`${PREFIX}-${NOW}`), NOW);
  assert.equal(expiryOf(`${PREFIX}-0`), 0);
  for (const other of ['low-range', 'low-range-server', PREFIX, `${PREFIX}-`, `${PREFIX}-soon`, `${PREFIX}-12x`, `${PREFIX}-1-2`, `x${PREFIX}-5`,
    `${PREFIX}-5 `, `${PREFIX}2-5`, 'terrain-factory-prod-5', `${PREFIX}-123456789012`, '', null, undefined]) assert.equal(expiryOf(other), null, String(other));
  assert.equal(expiryOf('a.b-5', 'a.b'), 5);
  assert.equal(expiryOf('aXb-5', 'a.b'), null, 'a dot in the prefix is a dot');
});

test('machines are sorted by their time; those of others are left out', () => {
  const { expired, waiting } = sort([ours(1, NOW - 60), ours(2, NOW), ours(3, NOW + 60), { id: 4, label: 'low-range' }, { id: 5, label: 'db-1800000000' }], NOW);
  assert.deepEqual(expired.map((x) => x.id), [1, 2]);
  assert.deepEqual(waiting.map((x) => x.id), [3]);
});

/** A stand-in for Linode that keeps a list of machines and notes what was asked of it. */
function account(machines, { pageSize = 500, failDelete = [] } = {}) {
  const calls = [], log = [];
  const api = async (method, path) => {
    calls.push(`${method} ${path}`);
    const list = /^\/linode\/instances\?page=(\d+)/.exec(path), one = /^\/linode\/instances\/(\d+)$/.exec(path);
    if (method === 'GET' && list) {
      const page = Number(list[1]);
      return { data: machines.slice((page - 1) * pageSize, page * pageSize), pages: Math.max(1, Math.ceil(machines.length / pageSize)) };
    }
    const at = machines.findIndex((x) => String(x.id) === one?.[1]);
    if (method === 'GET' && one) return at < 0 ? null : machines[at];
    if (method === 'DELETE' && one) {
      if (failDelete.includes(machines[at]?.id)) throw new Error('Linode answered 500');
      machines.splice(at, 1);
      return {};
    }
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, calls, log, machines, say: (line) => log.push(line) };
}

test('it deletes our machines past their time and nothing else', async () => {
  const a = account([ours(1, NOW - 900), ours(2, NOW + 3600), { id: 3, label: 'low-range' }, { id: 4, label: 'low-range-1700000000' }]);
  const r = await reap({ api: a.api, now: NOW, log: a.say });
  assert.deepEqual(r.deleted.map((x) => x.id), [1]);
  assert.equal(r.remaining, 1);
  assert.deepEqual(a.machines.map((x) => x.id), [2, 3, 4]);
  assert.deepEqual(a.calls.filter((c) => c.startsWith('DELETE')), ['DELETE /linode/instances/1']);
  assert.deepEqual(a.log, [`Deleted ${PREFIX}-${NOW - 900}: its time was up 15 min ago.`, `${PREFIX}-${NOW + 3600} has 1 h 0 min left.`]);
});

test('its log names our machines only: no address, nothing of the rest of the account', async () => {
  const a = account([ours(1, NOW - 900), { id: 3, label: 'low-range', ipv4: ['198.51.100.7'] }]);
  await reap({ api: a.api, now: NOW, log: a.say });
  const text = a.log.join('\n');
  assert.ok(!/low-range|198\.51\.100\.7|203\.0\.113\.9/.test(text), text);
});

test('a machine that was given more time while the list was read is left standing', async () => {
  const a = account([ours(1, NOW - 60)]);
  const api = async (method, path) => {
    const r = await a.api(method, path);
    if (path.includes('?page=')) a.machines[0] = ours(1, NOW + 7200);   // "make remote-extend" renames it now
    return r;
  };
  const r = await reap({ api, now: NOW, log: a.say });
  assert.deepEqual(r.deleted, []);
  assert.equal(r.remaining, 1);
  assert.equal(a.machines.length, 1);
});

test('a machine renamed to something else, or already gone, is not deleted', async () => {
  for (const becomes of [{ id: 1, label: 'kept-by-hand' }, null]) {
    const a = account([ours(1, NOW - 60)]);
    const api = async (method, path) => {
      const r = await a.api(method, path);
      if (path.includes('?page=')) { if (becomes) a.machines[0] = becomes; else a.machines.length = 0; }
      return r;
    };
    const r = await reap({ api, now: NOW, log: a.say });
    assert.deepEqual(r.deleted, []);
    assert.ok(!a.calls.some((c) => c.startsWith('DELETE')));
  }
});

test('a dry run deletes nothing and says what it would delete', async () => {
  const a = account([ours(1, NOW - 7260)]);
  const r = await reap({ api: a.api, now: NOW, dry: true, log: a.say });
  assert.equal(a.machines.length, 1);
  assert.equal(r.remaining, 1);
  assert.deepEqual(a.log, [`Would delete ${PREFIX}-${NOW - 7260}: its time was up 2 h 1 min ago.`]);
});

test('a machine that could not be deleted counts as still standing, so the guard stays on', async () => {
  const a = account([ours(1, NOW - 60), ours(2, NOW - 60)], { failDelete: [1] });
  const r = await reap({ api: a.api, now: NOW, log: a.say });
  assert.deepEqual(r.failed.map((x) => x.id), [1]);
  assert.deepEqual(r.deleted.map((x) => x.id), [2]);
  assert.equal(r.remaining, 1);
});

test('with no machine of ours nothing remains, and every page of a large account is read', async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ id: 100 + i, label: `other-${i}` }));
  const a = account([...many, ours(1, NOW - 60)], { pageSize: 2 });
  const r = await reap({ api: a.api, now: NOW, log: a.say });
  assert.equal(a.calls.filter((c) => c.includes('?page=')).length, 3);
  assert.deepEqual(r.deleted.map((x) => x.id), [1]);
  assert.equal(r.remaining, 0);
  const none = account([{ id: 9, label: 'low-range' }]);
  assert.equal((await reap({ api: none.api, now: NOW, log: none.say })).remaining, 0);
  assert.deepEqual(none.log, ['There is no dev machine.']);
});

test('without a token it says how to give it one, and fails', () => {
  const file = fileURLToPath(new URL('./reaper.mjs', import.meta.url));
  assert.throws(() => execFileSync('node', [file], { env: { PATH: process.env.PATH }, stdio: 'pipe' }),
    (e) => e.status === 1 && /gh secret set LINODE_REAPER_TOKEN --env dev-machine-guard/.test(String(e.stderr)));
});
