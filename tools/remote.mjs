#!/usr/bin/env node
// The dev machine: a strong Linode made when work starts and destroyed when it ends, so that this computer only
// edits files and shows the picture. Guide: infra/dev/README.md. The Makefile's remote-* tasks call this.
//
//   node tools/remote.mjs <command> [--option=value] [-- words passed on]
//   node tools/remote.mjs help

import { Fix, words } from './remote/core.mjs';
import * as check from './remote/check.mjs';
import * as machine from './remote/machine.mjs';
import * as work from './remote/work.mjs';
import * as dev from './remote/dev.mjs';
import * as guard from './remote/guard.mjs';   // it also hooks itself into up, down, status and check

const COMMANDS = { ...check.commands, ...machine.commands, ...work.commands, ...dev.commands, ...guard.commands };

function help() {
  console.log('The dev machine. Commands (each is also a task: make remote-<command>):\n');
  for (const [name, c] of Object.entries(COMMANDS)) console.log(`  ${name.padEnd(9)} ${c.about}`);
  return 0;
}

async function main() {
  const [name = 'help', ...rest] = process.argv.slice(2);
  if (name === 'help' || name === '--help' || name === '-h') return help();
  const c = COMMANDS[name];
  if (!c) throw new Fix(`There is no command "${name}". Use one of: ${Object.keys(COMMANDS).join(', ')}.`);
  return (await c.run(words(rest))) ?? 0;
}

main().then((code) => { process.exitCode = code; }, (e) => {
  if (e instanceof Fix) console.error(`\n${e.fix}${e.detail ? `\n\nDetail: ${String(e.detail).trim()}` : ''}`);
  else console.error(`\nSomething unexpected went wrong in tools/remote.mjs. Run the command again; if it stays that way, the detail below says where to look.\n\nDetail: ${e?.stack ?? e}`);
  process.exitCode = 1;
});
