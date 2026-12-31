import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { Fix } from './core.mjs';
import { PORTS, port, free } from './dev.mjs';

test('the ports are not those of Low Range\'s dev server, so both can run side by side', () => {
  assert.deepEqual(PORTS, { web: 8477, sim: 8478 });
});

test('a port is a number above the reserved ones, or a message that says what to give', () => {
  assert.equal(port(undefined, 8477, 'web'), 8477);
  assert.equal(port('', 8477, 'web'), 8477);
  assert.equal(port('9001', 8477, 'web'), 9001);
  for (const bad of ['80', '70000', 'x', '8477.5']) assert.throws(() => port(bad, 8477, 'web'), (e) => e instanceof Fix && /WEB=8577/.test(e.fix));
});

test('a taken port is seen as taken, a free one as free', async () => {
  const s = createServer();
  const taken = await new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s.address().port)));
  assert.equal(await free(taken), false);
  await new Promise((resolve) => s.close(resolve));
  assert.equal(await free(taken), true);
});
