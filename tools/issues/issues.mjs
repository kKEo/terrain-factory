// The work, as data: twelve phases and the issues in each. tools/issues/sync.mjs puts it on GitHub.
// An issue's id is its phase and its place in it ("4.11"); "deps" name ids that come before it.
// Labels are written short: a:core is area:core, p:rivers is process:rivers, t:test is type:test.

import p01 from './phases/p01.mjs';
import p02 from './phases/p02.mjs';
import p03 from './phases/p03.mjs';
import p04 from './phases/p04.mjs';
import p05 from './phases/p05.mjs';
import p06 from './phases/p06.mjs';
import p07 from './phases/p07.mjs';
import p08 from './phases/p08.mjs';
import p09 from './phases/p09.mjs';
import p10 from './phases/p10.mjs';
import p11 from './phases/p11.mjs';
import p12 from './phases/p12.mjs';

const AREA = '1d76db', TYPE = '5319e7', PROCESS = '0e8a16';

/** Every label the issues use: name -> [colour, description]. GitHub's own default labels are left alone. */
export const LABELS = {
  'area:infra': [AREA, 'The dev machine, CI and the tooling around the code'],
  'area:core': [AREA, 'The simulator library: grid, clock, scenarios, queries'],
  'area:strata': [AREA, 'The column stacks, units and lithologies'],
  'area:process': [AREA, 'A geological process model'],
  'area:server': [AREA, 'The native simulation server'],
  'area:web': [AREA, 'The browser side: WebAssembly backend, worker, client'],
  'area:view': [AREA, 'What is drawn: block diagram, sections, logs, overlays'],
  'area:ui': [AREA, 'Panels, tools and controls'],
  'area:export': [AREA, 'Refinement and files written for other programs'],
  'area:docs': [AREA, 'Documentation'],
  'type:feature': [TYPE, 'Something the simulator can newly do'],
  'type:test': [TYPE, 'A validation scenario or a test harness'],
  'type:tooling': [TYPE, 'Build, run and development tools'],
  'type:docs': [TYPE, 'Writing'],
  'type:tracking': [TYPE, 'A phase and the list of its issues'],
  'process:tectonics': [PROCESS, 'Uplift, subsidence and tilt'],
  'process:climate': [PROCESS, 'Temperature, precipitation, sea level, vegetation'],
  'process:hillslopes': [PROCESS, 'Weathering, creep, landslides'],
  'process:rivers': [PROCESS, 'Routing, incision, transport'],
  'process:sedimentation': [PROCESS, 'Deposition and the record it leaves'],
  'process:coast': [PROCESS, 'Sea, shelf, carbonate, waves'],
  'process:compaction': [PROCESS, 'Compaction and diagenesis'],
  'process:isostasy': [PROCESS, 'Flexure of the lithosphere'],
  'process:earthquakes': [PROCESS, 'Faults and earthquakes'],
  'process:magma': [PROCESS, 'Intrusions and their heat'],
  'process:volcanism': [PROCESS, 'Lava, cones, ash, calderas'],
  'process:glacial': [PROCESS, 'Ice and what it leaves'],
  'process:wind': [PROCESS, 'Loess and dunes'],
  'process:karst': [PROCESS, 'Dissolution, sinks, caves'],
};

const FAMILY = { a: 'area', p: 'process', t: 'type' };
const label = (short) => { const [f, name] = short.split(':'); return `${FAMILY[f] ?? f}:${name}`; };

/** The phases, each with its issues given an id, full label names and lists where the file left them out. */
export const PHASES = [p01, p02, p03, p04, p05, p06, p07, p08, p09, p10, p11, p12].map((p, i) => ({
  n: i + 1,
  title: p.title,
  about: p.about,
  issues: p.issues.map((x, j) => ({
    id: `${i + 1}.${j + 1}`,
    phase: i + 1,
    title: x.title,
    labels: x.labels.split(/\s+/).filter(Boolean).map(label),
    goal: x.goal,
    scope: x.scope ?? [],
    done: x.done ?? [],
    deps: x.deps ?? [],
    refs: x.refs ?? [],
  })),
}));

export const ISSUES = PHASES.flatMap((p) => p.issues);

/** The milestone a phase is kept under. */
export const milestoneTitle = (p) => `Phase ${p.n}: ${p.title}`;

/**
 * The id an issue or a tracking issue is known by on GitHub: a comment that is the last thing in its body.
 * One anywhere else does not count, so quoting an issue does not make a second one of it.
 */
export const marker = (id) => `<!-- tf:${id} -->`;
export const markerOf = (body) => /<!-- tf:([a-z0-9.-]+) -->\s*$/.exec(body ?? '')?.[1] ?? null;

/**
 * Who may have made an issue that the tool takes for its own. The repository is public, so anyone can open an issue
 * and write an id into it; one from a stranger is never taken for ours, changed, or linked to.
 */
export const MAINTAINERS = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/**
 * Sort the issues GitHub has into ours, by id. Returns `have` (id -> issue), `twice` (ids that two of ours claim,
 * with their numbers) and `strangers` (issues that carry an id but are not a maintainer's).
 */
export function ours(existing) {
  const have = new Map(), twice = new Map(), strangers = [];
  for (const x of existing) {
    const id = x.pull_request ? null : markerOf(x.body);
    if (!id) continue;
    if (!MAINTAINERS.includes(x.author_association)) { strangers.push({ id, number: x.number, by: x.user?.login ?? 'someone' }); continue; }
    if (have.has(id)) twice.set(id, [...(twice.get(id) ?? [have.get(id).number]), x.number]);
    else have.set(id, x);
  }
  return { have, twice, strangers };
}

/** What is wrong with the list, as sentences; empty when nothing is. */
export function problems() {
  const out = [], seen = new Map();
  for (const p of PHASES) {
    if (!p.title || !p.about) out.push(`Phase ${p.n} needs a title and a line about it.`);
    for (const x of p.issues) {
      if (!x.title || x.title.length > 110) out.push(`Issue ${x.id} needs a title of at most 110 characters.`);
      if (!x.goal) out.push(`Issue ${x.id} ("${x.title}") needs a goal.`);
      if (!x.done.length) out.push(`Issue ${x.id} ("${x.title}") needs at least one line under "done".`);
      for (const l of x.labels) if (!LABELS[l]) out.push(`Issue ${x.id} has the label "${l}", which is not in LABELS.`);
      if (!x.labels.some((l) => l.startsWith('area:')) || !x.labels.some((l) => l.startsWith('type:'))) out.push(`Issue ${x.id} needs one area and one type label.`);
      for (const d of x.deps) if (!seen.has(d)) out.push(`Issue ${x.id} depends on ${d}, which does not come before it.`);
      seen.set(x.id, x);
    }
  }
  return out;
}

const list = (items, mark = '-') => items.map((s) => `${mark} ${s}`).join('\n');

/**
 * The text of an issue. numbers: id -> issue number on GitHub, for the issues it depends on; one that has
 * no number yet is named by its id. repo: "owner/name", for the link to the design.
 */
export function issueBody(x, numbers, repo) {
  const byId = new Map(ISSUES.map((y) => [y.id, y]));
  const parts = [`## Goal\n${x.goal}`];
  if (x.scope.length) parts.push(`## Scope\n${list(x.scope)}`);
  parts.push(`## Done when\n${list(x.done, '- [ ]')}`);
  if (x.deps.length) parts.push(`## Depends on\n${list(x.deps.map((d) => (numbers.get(d) ? `#${numbers.get(d)}` : `${d} ${byId.get(d).title}`)))}`);
  if (x.refs.length) parts.push(`## References\n${list(x.refs)}`);
  parts.push(`Plan item ${x.id}. Design: [docs/design.md](https://github.com/${repo}/blob/master/docs/design.md)\n\n${marker(x.id)}`);
  return parts.join('\n\n');
}

/** The text of a phase's tracking issue: what the phase is for, and its issues as a task list. */
export function trackingBody(p, numbers) {
  const lines = p.issues.map((x) => (numbers.get(x.id) ? `- [ ] #${numbers.get(x.id)}` : `- [ ] ${x.id} ${x.title}`));
  return `${p.about}\n\n## Issues\n${lines.join('\n')}\n\n${marker(`phase-${p.n}`)}`;
}
