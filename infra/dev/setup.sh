#!/usr/bin/env bash
# The first start of the dev machine: everything that builds, tests and runs the simulator. Run once, as root, by
# cloud-init (cloud-init.yaml.tftpl), which has made the user "dev" before. Takes three to four minutes.
#
# What it said:        /var/log/terrain-factory-setup.log
# When it is through:  /var/lib/terrain-factory/ready   (the versions it installed)
# When it gave up:     /var/lib/terrain-factory/failed  (the command that failed)
# `make remote-up` waits for one of the two.
set -euo pipefail

NODE_MAJOR=24          # the Node.js line, from NodeSource
STATE=/var/lib/terrain-factory
WORK=/work/terrain-factory
export DEBIAN_FRONTEND=noninteractive

mkdir -p "$STATE"
rm -f "$STATE/ready" "$STATE/failed"
trap 'echo "line $LINENO: $BASH_COMMAND" > "$STATE/failed"' ERR
step() { echo; echo "== $(date -u +%H:%M:%S) $* =="; }
# Another program may hold the package lock in the first minutes of a machine; wait for it instead of failing.
apt() { apt-get -o DPkg::Lock::Timeout=600 -y --no-install-recommends "$@"; }

step "No background upgrades: the machine lives for hours, and they would disturb the benchmarks"
systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service 2>/dev/null || true

step "Build tools"
apt update
apt install build-essential clang lld mold pkg-config git curl ca-certificates gnupg rsync tmux jq unzip xz-utils htop

step "Node.js $NODE_MAJOR"
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
apt update
apt install nodejs

step "Chrome, for the headless checks of the viewer"
curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
apt install /tmp/chrome.deb
rm -f /tmp/chrome.deb

step "The work folder"
install -d -o dev -g dev /work "$WORK"

step "Rust, for the user dev"
# The repository's rust-toolchain.toml names the version the project builds with; rustup fetches it at the first build.
sudo -u dev -H bash -euo pipefail -c '
  curl --proto "=https" --tlsv1.2 -fsS https://sh.rustup.rs -o /tmp/rustup-init.sh
  sh /tmp/rustup-init.sh -y --profile minimal --default-toolchain stable --component rustfmt --component clippy --target wasm32-unknown-unknown
  rm -f /tmp/rustup-init.sh
  mkdir -p ~/.cargo
  # mold links a large Rust program several times faster than the default linker.
  cat > ~/.cargo/config.toml <<EOF
[target.x86_64-unknown-linux-gnu]
linker = "clang"
rustflags = ["-C", "link-arg=-fuse-ld=mold"]
EOF
  # A login lands in the work folder. (Commands sent over SSH are run with "bash -lc", which reads ~/.profile and
  # with it the path to cargo; see tools/remote.mjs.)
  grep -q "^cd $1\$" ~/.bashrc || echo "cd $1" >> ~/.bashrc
' setup "$WORK"

step "Done"
{
  echo "finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "cores: $(nproc), memory: $(awk '/MemTotal/ {printf "%.0f GB", $2 / 1048576}' /proc/meminfo)"
  sudo -u dev -H bash -lc 'rustc --version; cargo --version; rustup target list --installed | tr "\n" " "; echo'
  echo "node $(node --version)"
  google-chrome --version
  mold --version
} > "$STATE/ready.tmp"
mv "$STATE/ready.tmp" "$STATE/ready"
cat "$STATE/ready"
