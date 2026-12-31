# Terrain Factory. Run `make` to list the tasks.

.DEFAULT_GOAL := help
.PHONY: help node

help: ## List the tasks
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  make %-16s %s\n", $$1, $$2}'

node:
	@command -v node >/dev/null 2>&1 || { echo "Node.js was not found. Install version 20 or newer from https://nodejs.org, then run this again." >&2; exit 1; }
