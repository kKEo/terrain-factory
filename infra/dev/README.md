# The dev machine

Building, testing, benchmarking and long simulations of Terrain Factory run on a strong Linode that is made when work
starts and destroyed when it ends. Your own computer edits the files, runs git and shows the viewer. A time limit,
enforced from GitHub, deletes a machine that was forgotten.

- [Before the first time](#before-the-first-time)
- [A working day](#a-working-day)
- [The commands](#the-commands)
- [What it costs, and the guard](#what-it-costs-and-the-guard)
- [What runs where](#what-runs-where)
- [What keeps it safe](#what-keeps-it-safe)
- [When something goes wrong](#when-something-goes-wrong)
- [How it is built](#how-it-is-built)

## Before the first time

You need [Terraform](https://developer.hashicorp.com/terraform/install) 1.5 or newer, Node.js 20 or newer, the
[GitHub command line tool](https://cli.github.com) logged in as an owner of the repository, and a Linode account.
`ssh` and `rsync` come with macOS.

1. **Name your SSH key.** Copy `terraform.tfvars.example` to `terraform.tfvars` and put the path of your public key
   in it. Git leaves that file out.

2. **Give this computer a Linode token.** Make one at <https://cloud.linode.com/profile/tokens> with an expiry and
   these rights: *Linodes* read/write, *Firewalls* read/write, *Events* read only, *IPs* read only. Store it in the
   macOS Keychain. The command asks for the token, so it reaches no file and not the shell's history:

   ```sh
   security add-generic-password -U -a "$USER" -s terrain-factory-linode -w
   ```

   On a computer without a Keychain, set `LINODE_TOKEN` in the environment of the command instead.

3. **Give the cost guard a token of its own.** Make a second token with *Linodes* read/write and nothing else.
   Set up the place on GitHub where it is kept, then hand it over. The second command asks for the token:

   ```sh
   make remote-guard
   gh secret set LINODE_REAPER_TOKEN --env dev-machine-guard
   ```

   Know what this token can do: it can delete any Linode of the account, not only dev machines. That is why it is
   kept in a GitHub *environment*, `dev-machine-guard`, which only the default branch may use: a run of the
   workflow started from any other branch is refused the token by GitHub. The workflow itself deletes only machines
   whose whole name is `terrain-factory-dev-` and a number, runs by the clock or by hand and never for a pull
   request, and uses no code from outside this repository. Do not store the token as a secret of the whole
   repository as well; `make remote-check` says so if it finds one there.

4. **See that everything is in place:**

   ```sh
   make remote-check
   ```

   It lists what is there and says what to do about each thing that is missing.

## A working day

```sh
make remote-up            # make the machine: one minute, then three to four for its first start
make remote-test          # send this folder there and run the tests there
make remote-dev           # servers there, the viewer here: http://127.0.0.1:8477/
make remote-status        # how long it has stood, what it has cost, how long it has left
make remote-down          # fetch the results into out/ and destroy the machine
```

A machine lives for 8 hours unless told otherwise: `make remote-up H=3` gives it three, `make remote-extend H=2`
gives a standing machine two more. When this computer moves to another network, `make remote-up` lets its new
address in and changes nothing else.

Every command sends the folder as it stands, uncommitted changes included. Nothing has to be committed or pushed to
be tried on the machine.

## The commands

| Command | What it does |
| --- | --- |
| `make remote-check` | Says whether everything needed is in place, and what to do about what is not |
| `make remote-guard` | Sets up the cost guard's environment on GitHub, for the default branch alone, and says what is left to do |
| `make remote-up` | Makes the machine and waits until it is ready. On a standing machine: lets this computer's present address in. `H=8`: the time limit in hours. `SSH_FROM=203.0.113.7`: let another address in. `GUARD=off`: without the cost guard, this once |
| `make remote-status` | Address, plan, how long it has stood, the cost so far, the time left, the first start, the guard |
| `make remote-extend` | More time. `H=2`: how many hours |
| `make remote-ssh` | A shell on the machine, in the work folder |
| `make remote-sync` | Sends this folder to the machine |
| `make remote-run CMD="cargo test"` | Sends this folder, then runs the command there. Its exit code comes back |
| `make remote-<task>` | Sends this folder, then runs that task of the Makefile there: `make remote-test` |
| `make remote-pull` | Fetches `out/` (reports, screenshots, benchmarks) |
| `make remote-dev` | Runs `make dev` there and brings the viewer and the simulation server here. `WEB=`, `SIM=`: other ports on this computer |
| `make remote-down` | Fetches `out/`, destroys the machine, checks that Linode lists none, switches the guard off |

They are all `node tools/remote.mjs <command>`; `node tools/remote.mjs help` lists them.

## What it costs, and the guard

| Plan (`type` in `terraform.tfvars`) | Cores | Memory | An hour |
| --- | --- | --- | --- |
| `g6-dedicated-16` | 16 | 32 GB | $0.43 |
| `g6-dedicated-32` (the default) | 32 | 64 GB | $0.86 |
| `g6-dedicated-48` | 48 | 96 GB | $1.30 |

Prices are Linode's of December 2026; `make remote-status` shows the present one. Linode bills by the started hour,
and a machine costs the same switched off as running: only destroying it stops the bill. A working day of eight
hours on the default plan is about $7. The firewall costs nothing.

**The guard.** The machine's time limit is part of its name: `terrain-factory-dev-1798800000` is deleted after that
second. Every 15 minutes the workflow [dev-machine-reaper.yml](../../.github/workflows/dev-machine-reaper.yml) runs
[tools/reaper.mjs](../../tools/reaper.mjs) on GitHub, which deletes the dev machines whose time is up. It does not
depend on your computer being on.

- `make remote-up` refuses to make a machine while the guard is not in place, and switches the guard on.
  `make remote-down` switches it off; with no machine left it also switches itself off.
- GitHub may start a scheduled run late, by minutes and at busy times by more. A limit means "at least this long".
- When a run fails (its token has expired, Linode does not answer), GitHub sends you its usual e-mail about a failed
  workflow. Take it seriously: a machine may be standing.
- The guard deletes the machine, not the firewall, which costs nothing. `make remote-down` clears that too.
- To try the guard: `make remote-up H=0.25`, wait for two runs, and see with `make remote-status` that the machine is gone.

## What runs where

| On the dev machine | On your computer |
| --- | --- |
| `cargo` builds, native and WebAssembly | Editing |
| All tests and benchmarks | git and GitHub |
| Long validation runs | Terraform (calls to Linode only) |
| The simulation server | `rsync` and `ssh` |
| The web server for the viewer | The browser that draws the viewer |
| Headless browser checks | |

The machine holds nothing that is not also here: the folder is sent to it, and its results come back into `out/`.
So it can be destroyed at any time, and it has no backups.

On the machine the work is done by the user `dev` in `/work/terrain-factory`. Build results (`target/`, `web/pkg/`,
`node_modules/`, `out/`) stay there between commands and are not deleted by a sync.

## What keeps it safe

- **Nothing but SSH is open.** The firewall drops everything else, and lets SSH in only from the address `make
  remote-up` was run from. The servers of `make remote-dev` listen on the machine's own localhost; their ports reach
  your computer's localhost through SSH and nobody else's.
- **No SSH host key is taken on trust.** For every new machine a host key is made on your computer and given to the
  machine at its first start. Your computer therefore knows the key before it connects for the first time, and
  refuses a machine that shows another. The key is kept apart from your own known hosts, in `infra/dev/.known_hosts`.
- **The token is in the Keychain.** It is handed to Terraform in the environment, never as an argument, and is
  never printed.
- **The guard's token is out of reach of other branches.** It is a secret of a GitHub environment that only the
  default branch may use, so changing the workflow or the reaper on a branch does not get at it.
- **Some things are never sent to the machine:** `.git`, `terraform.tfvars`, Terraform's state, `.env` files, key
  files, `.claude/`. The list is `NEVER_SENT` in [tools/remote/work.mjs](../../tools/remote/work.mjs), and a test
  runs a real `rsync` against it.
- **Terraform's state stays here.** `infra/dev/terraform.tfstate` holds no token, but it does hold the machine's
  host key, inside the data for its first start. Git leaves it out, it is readable by you alone, and it is never sent.
- **The repository is public.** No address, token or name of another machine is written to a file that git keeps
  or to the log of the guard, which anyone can read.

## When something goes wrong

Every command says what to do when it fails, and shows the raw message after that. The most likely cases:

| What you see | What to do |
| --- | --- |
| "No Linode token was found" | Step 2 of [Before the first time](#before-the-first-time) |
| "Linode did not accept the token" | It expired or was revoked. Make a new one and store it with the same `security` command; `-U` replaces the old one |
| "The cost guard is not on GitHub yet" | The workflow must be on the default branch: merge the pull request that adds it |
| "The cost guard has no Linode token" | Step 3 of [Before the first time](#before-the-first-time) |
| "The cost guard's token must be kept where only the default branch can use it" | `make remote-guard` |
| "The dev machine did not answer" | `make remote-status`. If this computer changed networks: `make remote-up` |
| "The dev machine is gone" | Its time was up and the guard deleted it. `make remote-up` makes a new one; what was only on the machine is lost |
| "The first start of the machine failed" | `make remote-down`, then `make remote-up`. If it fails again, the message names the step of `setup.sh` |
| "Port 8477 is taken on this computer" | Close what holds it, or `make remote-dev WEB=8577` |
| "Linode does not let this account have a machine of this size" | Ask Linode support to raise the limit, or name a smaller plan in `terraform.tfvars` |
| "Linode still lists …" after `remote-down` | Delete that machine at <https://cloud.linode.com/linodes>. It costs money while it stands |
| "This computer has no record of the machine's SSH host key" | `make remote-down`, then `make remote-up`. A machine whose key is not on record is not connected to |

To look at the machine's first start yourself: `make remote-ssh`, then `cat /var/log/terrain-factory-setup.log`.
To look at the guard: `gh run list --workflow dev-machine-reaper.yml`.

## How it is built

| File | What it is |
| --- | --- |
| `main.tf`, `variables.tf`, `outputs.tf` | The Terraform configuration: one firewall and one machine. The time limit and the address let in are variables that `tools/remote.mjs` passes |
| `cloud-init.yaml.tftpl` | The machine's first start: the user `dev`, the host key, and `setup.sh` |
| `setup.sh` | Installs what builds, tests and runs the project: Rust with the WebAssembly target, a fast linker, Node.js, Chrome. Writes `/var/lib/terrain-factory/ready` when it is through |
| `terraform.tfvars.example` | The settings to copy |
| [`tools/remote.mjs`](../../tools/remote.mjs), [`tools/remote/`](../../tools/remote) | The commands. `core.mjs`: token, Linode, errors. `check.mjs`. `machine.mjs`: up, status, extend, ssh, down. `work.mjs`: sync, run, pull. `dev.mjs`: the tunnel. `guard.mjs`: the guard, seen from here, and its set-up on GitHub |
| [`tools/reaper.mjs`](../../tools/reaper.mjs) | The guard itself, run on GitHub |

Terraform can also be used by hand in this folder (`terraform plan`, with `LINODE_TOKEN` set). A machine made that
way has a time limit of 0, which is in the past: the guard deletes it at its next run unless `expires_at` is given.
