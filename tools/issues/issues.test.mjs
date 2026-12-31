// The list of issues is data that 180 GitHub issues are made from, so it is checked like code.

import test from 'node:test';
import assert from 'node:assert/strict';
import { LABELS, PHASES, ISSUES, problems, issueBody, trackingBody, marker, markerOf, milestoneTitle } from './issues.mjs';

test('the list has no mistakes', () => {
  assert.deepEqual(problems(), []);
});

test('twelve phases with the agreed number of issues each', () => {
  assert.deepEqual(PHASES.map((p) => p.issues.length), [12, 16, 23, 23, 11, 16, 19, 21, 9, 11, 15, 4]);
  assert.equal(ISSUES.length, 180);
});

test('ids and titles are unique', () => {
  assert.equal(new Set(ISSUES.map((x) => x.id)).size, ISSUES.length);
  const titles = ISSUES.map((x) => x.title), twice = titles.filter((t, i) => titles.indexOf(t) !== i);
  assert.deepEqual(twice, []);
  assert.equal(new Set(PHASES.map(milestoneTitle)).size, PHASES.length);
});

test('every label in use is defined, and every defined label is in use or is the tracking one', () => {
  const used = new Set(ISSUES.flatMap((x) => x.labels));
  for (const l of used) assert.ok(LABELS[l], `label ${l}`);
  for (const l of Object.keys(LABELS)) assert.ok(used.has(l) || l === 'type:tracking', `label ${l} is used by no issue`);
});

test('an issue depends only on issues that come before it', () => {
  const order = new Map(ISSUES.map((x, i) => [x.id, i]));
  for (const x of ISSUES) for (const d of x.deps) assert.ok(order.get(d) < order.get(x.id), `${x.id} depends on ${d}`);
});

test('a body ends with the id it is found again by', () => {
  const x = ISSUES.find((y) => y.deps.length), body = issueBody(x, new Map(), 'owner/name');
  assert.equal(markerOf(body), x.id);
  assert.ok(body.endsWith(marker(x.id)));
  assert.match(body, /## Goal\n/);
  assert.match(body, /## Done when\n- \[ \] /);
  assert.match(body, /github\.com\/owner\/name\/blob\/master\/docs\/design\.md/);
  assert.equal(markerOf('no id here'), null);
  assert.equal(markerOf(null), null);
});

test('"Depends on" names issue numbers once they are known, and ids with titles before', () => {
  const x = ISSUES.find((y) => y.id === '4.11');
  assert.match(issueBody(x, new Map(), 'o/n'), /## Depends on\n- 4\.9 Flow routing and discharge/);
  assert.match(issueBody(x, new Map([['4.9', 77], ['3.4', 41], ['4.1', 60]]), 'o/n'), /## Depends on\n- #77\n- #41\n- #60/);
});

test('a tracking issue lists every issue of its phase', () => {
  const p = PHASES[4], numbers = new Map(p.issues.map((x, i) => [x.id, 100 + i]));
  const body = trackingBody(p, numbers);
  assert.equal(markerOf(body), 'phase-5');
  assert.equal(body.match(/^- \[ \] #\d+$/gm).length, p.issues.length);
  assert.equal(trackingBody(p, new Map()).match(/^- \[ \] 5\.\d+ /gm).length, p.issues.length);
});
