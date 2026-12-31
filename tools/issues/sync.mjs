#!/usr/bin/env node
// Puts the list of tools/issues/issues.mjs on GitHub: labels, one milestone and one tracking issue per phase,
// one issue per piece of work, and each issue linked under its phase as a sub-issue.
//
//   node tools/issues/sync.mjs              say what would be done; change nothing
//   node tools/issues/sync.mjs --apply      do it
//   node tools/issues/sync.mjs --apply --update   also bring issues that differ from the list up to date
//   --repo=owner/name                       another repository than the one of this folder
//   --no-link                               leave the sub-issue links out
//
// It can be run again at any time: an issue it made carries its id at the end of its body, so nothing is made twice.
// Only issues opened by a maintainer are taken for its own, whatever id another one carries.
// GitHub allows about 80 new things a minute and 500 an hour, so it waits a little after each one.

import { spawn } from 'node:child_process';
import { LABELS, PHASES, ISSUES, milestoneTitle, ours, problems, issueBody, trackingBody } from './issues.mjs';

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply'), UPDATE = argv.includes('--update'), LINK = !argv.includes('--no-link');
const PACE = 1200;   // milliseconds between two things made

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** An error that says what to do, with the raw message as a detail. */
const fail = (fix, detail) => Object.assign(new Error(fix), { fix, detail });

function gh(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn('gh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(e.code === 'ENOENT' ? fail('The GitHub command line tool "gh" was not found. Install it from https://cli.github.com, log in with "gh auth login", then run this again.', e.message) : e));
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim() || out.trim() || `gh ended with code ${code}`))));
    p.stdin.end(input ?? '');
  });
}

/** Read a whole list from GitHub. Reading changes nothing, so a dropped connection is simply tried again. */
async function read(path) {
  for (let attempt = 1; ; attempt++) {
    try { return JSON.parse(await gh(['api', '--paginate', '--slurp', path])).flat(); }
    catch (e) {
      if (attempt >= 4 || !DROPPED.test(e.message)) throw e;
      await sleep(5000 * attempt);
    }
  }
}

const LIMITED = /secondary rate limit|rate limit exceeded|abuse detection|submitted too quickly|HTTP 429/i;
const DROPPED = /unexpected end of JSON|unexpected EOF|\bEOF\b|timeout|timed out|connection reset|connection refused|broken pipe|TLS handshake|no such host|network is unreachable|HTTP 50[0234]/i;

/**
 * Send a change to GitHub. It waits and tries again when GitHub asks to slow down or the connection drops.
 * A request whose answer was lost may still have been carried out, so `made`, when given, is asked first whether
 * the thing is there now: it returns it, or nothing. That is what keeps a retry from making an issue twice.
 */
async function write(method, path, body, made) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await gh(['api', '-X', method, path, '--input', '-'], JSON.stringify(body));
      await sleep(PACE);
      return out.trim() ? JSON.parse(out) : null;
    } catch (e) {
      const limited = LIMITED.test(e.message);
      if (attempt >= 6 || !(limited || DROPPED.test(e.message))) throw e;
      const wait = limited ? 60 * attempt : 5 * attempt;
      console.log(limited ? `  GitHub asks to slow down; waiting ${wait} s, then going on.` : `  The connection to GitHub dropped; looking again in ${wait} s.`);
      await sleep(wait * 1000);
      if (made) {
        const there = await made();   // if this fails too, the run stops; running it again goes on from here
        if (there) return there;
      }
    }
  }
}

const same = (a, b) => (a ?? '').replace(/\r\n/g, '\n').trim() === (b ?? '').replace(/\r\n/g, '\n').trim();
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

async function main() {
  const wrong = problems();
  if (wrong.length) throw fail(`The list of issues has ${wrong.length === 1 ? 'a mistake' : 'mistakes'}. Mend the files in tools/issues/phases/, then run this again.`, wrong.join('\n'));

  const repo = argv.find((a) => a.startsWith('--repo='))?.slice(7) || (await gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'])).trim();
  const R = `repos/${repo}`;
  console.log(`${APPLY ? 'Putting' : 'Checking'} ${PHASES.length} phases and ${ISSUES.length} issues ${APPLY ? 'on' : 'against'} ${repo}${APPLY ? '' : ' (nothing is changed without --apply)'}.`);

  const [labels, milestones, existing] = await Promise.all([read(`${R}/labels?per_page=100`), read(`${R}/milestones?state=all&per_page=100`), read(`${R}/issues?state=all&per_page=100`)]);
  // Only a maintainer's issue is taken for ours: anyone can open an issue here and write an id into it.
  const { have, twice, strangers } = ours(existing);   // have: id -> the issue on GitHub
  for (const s of strangers) console.log(`  #${s.number} by ${s.by} carries the id ${s.id} but is not a maintainer's, so it is left alone and not counted.`);
  if (twice.size) throw fail('Two issues claim the same id, so it is not clear which one is the list\'s. In the one that is not, take out the last line of its body (the comment that begins with "tf:"), or close and delete it; then run this again.', [...twice].map(([id, ns]) => `${id}: ${ns.map((n) => `#${n}`).join(', ')}`).join('\n'));
  const numbers = new Map([...have].map(([id, x]) => [id, x.number]));
  const done = { labels: 0, milestones: 0, issues: 0, tracking: 0, updated: 0, links: 0 };
  const todo = (text) => console.log(`  ${APPLY ? '' : 'would '}${text}`);

  // Labels
  for (const [name, [color, description]] of Object.entries(LABELS)) {
    const l = labels.find((y) => y.name === name);
    if (!l) { todo(`make the label ${name}`); done.labels++; if (APPLY) await write('POST', `${R}/labels`, { name, color, description }); }
    else if (UPDATE && (l.color !== color || !same(l.description, description))) { todo(`change the label ${name}`); done.updated++; if (APPLY) await write('PATCH', `${R}/labels/${encodeURIComponent(name)}`, { color, description }); }
  }

  // Milestones
  const stone = new Map();   // phase -> milestone number
  for (const p of PHASES) {
    const title = milestoneTitle(p), m = milestones.find((y) => y.title === title);
    if (m) { stone.set(p.n, m.number); continue; }
    todo(`make the milestone "${title}"`); done.milestones++;
    if (APPLY) stone.set(p.n, (await write('POST', `${R}/milestones`, { title, description: p.about },
      async () => (await read(`${R}/milestones?state=all&per_page=100`)).find((y) => y.title === title))).number);
  }

  // Issues, in the order of the list, so that an issue's "Depends on" can name numbers
  const put = async (id, title, body, labelNames, phase, kind) => {
    const x = have.get(id), milestone = stone.get(phase);
    if (!x) {
      todo(`make ${kind} ${id}: ${title}`); done[kind === 'issue' ? 'issues' : 'tracking']++;
      if (!APPLY) return;
      const made = await write('POST', `${R}/issues`, { title, body, labels: labelNames, milestone },
        async () => ours(JSON.parse(await gh(['api', `${R}/issues?state=all&per_page=30&sort=created&direction=desc`]))).have.get(id));
      have.set(id, made); numbers.set(id, made.number);
      console.log(`    #${made.number}`);
    } else if (UPDATE && (x.title !== title || !same(x.body, body) || !sameSet(x.labels.map((l) => l.name), labelNames) || (milestone && x.milestone?.number !== milestone))) {
      todo(`bring #${x.number} (${id}) up to date`); done.updated++;
      if (APPLY) await write('PATCH', `${R}/issues/${x.number}`, { title, body, labels: labelNames, ...(milestone ? { milestone } : {}) });
    }
  };
  for (const p of PHASES) {
    for (const x of p.issues) await put(x.id, x.title, issueBody(x, numbers, repo), x.labels, p.n, 'issue');
    await put(`phase-${p.n}`, milestoneTitle(p), trackingBody(p, numbers), ['type:tracking'], p.n, 'tracking issue');
  }

  // Sub-issue links: each issue under the tracking issue of its phase
  if (LINK) {
    let refused = false;
    for (const p of PHASES) {
      const parent = have.get(`phase-${p.n}`);
      let linked = new Set();
      if (parent && !refused) {
        try { linked = new Set((await read(`${R}/issues/${parent.number}/sub_issues?per_page=100`)).map((y) => y.number)); } catch { refused = true; }
      }
      for (const x of p.issues) {
        const child = have.get(x.id);
        if (child && linked.has(child.number)) continue;
        done.links++;
        if (!APPLY || !parent || !child || refused) continue;
        try { await write('POST', `${R}/issues/${parent.number}/sub_issues`, { sub_issue_id: child.id }); }
        catch (e) { if (/HTTP 404|HTTP 410/.test(e.message)) refused = true; else if (!/HTTP 422/.test(e.message)) throw e; }
      }
    }
    if (done.links) todo(`link ${done.links} ${done.links === 1 ? 'issue' : 'issues'} under ${done.links === 1 ? 'its' : 'their'} tracking issue`);
    if (refused) console.log('  GitHub did not take sub-issue links for this repository. The task lists in the tracking issues stand in for them.');
  }

  const total = Object.values(done).reduce((a, b) => a + b, 0);
  if (!total) console.log(`Nothing to do: ${repo} has everything in the list.${UPDATE ? '' : ' (Issues that differ from the list are left alone; --update changes them.)'}`);
  else console.log(`${APPLY ? 'Done' : 'To do'}: ${done.labels} labels, ${done.milestones} milestones, ${done.issues} issues, ${done.tracking} tracking issues, ${done.links} links${UPDATE ? `, ${done.updated} brought up to date` : ''}.${APPLY ? '' : ' Run it with --apply (make issues APPLY=1) to do it.'}`);
}

main().catch((e) => {
  const text = String(e.detail ?? e.message ?? e);
  const fix = e.fix
    ?? (/HTTP 401|gh auth login|not logged/i.test(text) ? 'GitHub does not know who you are. Log in with "gh auth login", then run this again.'
      : /HTTP 403|HTTP 404|Could not resolve|not a git repository/i.test(text) ? 'The repository was not found, or your login may not write to it. Run this in the project\'s folder, or name the repository with --repo=owner/name, and check "gh auth status".'
        : 'GitHub refused a request. What was made so far stays, and nothing is made twice: run the command again to go on from where it stopped.');
  console.error(`\n${fix}\n\nDetail: ${text}`);
  process.exit(1);
});
