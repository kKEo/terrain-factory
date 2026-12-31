// make remote-check: is everything in place on this computer to make a dev machine? Says what is missing.

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TF, Fix, fail, sh, linode } from './core.mjs';

export const TFVARS = join(TF, 'terraform.tfvars');
const home = (p) => p.replace(/^~(?=\/|$)/, homedir());

/** The SSH key named in terraform.tfvars: { pub, key }. Refuses, with what to do, when it is not usable. */
export function sshKey(file = TFVARS) {
  if (!existsSync(file)) throw fail(`The settings file is missing. Copy infra/dev/terraform.tfvars.example to infra/dev/terraform.tfvars and name your SSH public key in it. (Git leaves that file out.)`);
  const m = /^\s*ssh_public_key_file\s*=\s*"([^"]+)"/m.exec(readFileSync(file, 'utf8'));
  if (!m) throw fail('infra/dev/terraform.tfvars names no SSH key. Add a line like: ssh_public_key_file = "~/.ssh/id_ed25519.pub"');
  const pub = home(m[1]), key = pub.replace(/\.pub$/, '');
  if (!pub.endsWith('.pub') || !existsSync(pub)) throw fail(`The SSH public key ${m[1]} named in infra/dev/terraform.tfvars does not exist. Name one that does, or make a key with: ssh-keygen -t ed25519`);
  if (!existsSync(key)) throw fail(`The private half of the SSH key, ${key}, is missing, so nothing could log in to the machine. Name a key in infra/dev/terraform.tfvars whose two halves are both there.`);
  return { pub, key };
}

/** The checks, in order. Each returns a line to print, or throws a Fix. Later tasks add theirs (the cost guard). */
export const CHECKS = [
  ['Terraform', () => {
    const v = /v(\d+)\.(\d+)\.\d+/.exec(sh('terraform', ['version'], { capture: true }).out);
    if (!v || Number(v[1]) < 1 || (Number(v[1]) === 1 && Number(v[2]) < 5)) throw fail('Terraform is older than 1.5. Update it with "brew upgrade terraform" or from https://developer.hashicorp.com/terraform/install.');
    return `Terraform ${v[0].slice(1)}`;
  }],
  ['ssh and rsync', () => { sh('ssh', ['-V'], { capture: true }); sh('rsync', ['--version'], { capture: true }); return 'ssh and rsync'; }],
  ['SSH key', () => `SSH key ${sshKey().pub.replace(homedir(), '~')}`],
  ['Linode token', async () => { await linode('/linode/instances?page_size=25'); return 'Linode token, accepted by Linode'; }],
];

async function check() {
  const fixes = [];
  for (const [name, run] of CHECKS) {
    try { console.log(`  ok       ${await run()}`); }
    catch (e) {
      if (!(e instanceof Fix)) throw e;
      console.log(`  MISSING  ${name}`);
      fixes.push(e);
    }
  }
  if (!fixes.length) { console.log('\nEverything is in place. Make the dev machine with: make remote-up'); return 0; }
  console.log(`\n${fixes.length === 1 ? 'One thing is' : `${fixes.length} things are`} missing. What to do:`);
  fixes.forEach((e, i) => console.log(`\n${i + 1}. ${e.fix}${e.detail ? `\n   Detail: ${e.detail}` : ''}`));
  console.log('\nThen run this again: make remote-check');
  return 1;
}

export const commands = {
  check: { about: 'Say whether everything needed for a dev machine is in place', run: check },
};
