# Terrain Factory. Run `make` to list the tasks.

.DEFAULT_GOAL := help
.PHONY: help node test issues

help: ## List the tasks
	@grep -hE '^[a-z%-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-16s %s\n", $$1, $$2}'

node:
	@command -v node >/dev/null 2>&1 || { echo "Node.js was not found. Install version 20 or newer from https://nodejs.org, then run this again." >&2; exit 1; }

test: node ## Run the tests
	@node --test $$(find tools -name '*.test.mjs' | sort)

issues: node ## Say what the issue list would make on GitHub (make it: APPLY=1; also change issues that differ: UPDATE=1)
	@node tools/issues/sync.mjs $(if $(APPLY),--apply) $(if $(UPDATE),--update)

# The dev machine on Linode. Guide: infra/dev/README.md
.PHONY: remote-check remote-guard remote-up remote-status remote-extend remote-ssh remote-down remote-sync remote-run remote-pull remote-dev

remote-check: node ## Say whether everything needed for a dev machine is in place
	@node tools/remote.mjs check

remote-guard: node ## Set up the cost guard on GitHub and say what is left to do
	@node tools/remote.mjs guard

remote-up: node ## Make the dev machine, or let this computer in again (time limit: H=8 hours)
	@node tools/remote.mjs up $(if $(H),--hours=$(H)) $(if $(GUARD),--guard=$(GUARD))

remote-status: node ## Say what the dev machine is doing, how long it has stood and what it has cost
	@node tools/remote.mjs status

remote-extend: node ## Give the dev machine more time (H=2 hours)
	@node tools/remote.mjs extend $(if $(H),--hours=$(H))

remote-ssh: node ## Open a shell on the dev machine
	@node tools/remote.mjs ssh

remote-down: node ## Destroy the dev machine
	@node tools/remote.mjs down

remote-sync: node ## Send this folder to the dev machine
	@node tools/remote.mjs sync

remote-run: node ## Send this folder, then run a command there: make remote-run CMD="cargo test"
	@node tools/remote.mjs run -- '$(subst ','\'',$(CMD))'

remote-pull: node ## Fetch out/ (reports, screenshots, benchmarks) from the dev machine
	@node tools/remote.mjs pull

remote-dev: node ## Run the servers on the dev machine and bring the viewer here: http://127.0.0.1:8477/ (other ports here: WEB=, SIM=)
	@node tools/remote.mjs dev $(if $(WEB),--web=$(WEB)) $(if $(SIM),--sim=$(SIM))

remote-%: node ## Send this folder, then run any task above there: make remote-test
	@node tools/remote.mjs task $*
