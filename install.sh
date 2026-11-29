#!/usr/bin/env bash
set -euo pipefail
# Run after cloning this repository at a reviewed tag. No curl|bash, no root,
# no Telegram actions, no modification of existing .agent or CLI credentials.
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/jarvis-max-extension"
ACTION=install
while (($#)); do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2;;
    --check) ACTION=check; shift;;
    *) echo "Usage: bash install.sh [--prefix ABSOLUTE_PATH] [--check]" >&2; exit 2;;
  esac
done
[[ "$PREFIX" == /* && "$PREFIX" != / && "$PREFIX" != "$HOME" ]] || { echo 'Choose a separate absolute installation path' >&2; exit 2; }
command -v node >/dev/null
command -v npm >/dev/null
node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)'
[[ -f "$SOURCE/package-lock.json" && -f "$SOURCE/index.mjs" ]] || { echo 'Incomplete package' >&2; exit 2; }
if [[ -e "$PREFIX" ]]; then
  echo 'Destination already exists. Use a new versioned directory; existing installation was not changed.' >&2
  exit 2
fi
if [[ "$ACTION" == check ]]; then
  echo 'Install check passed. No files, services, ports or credentials changed.'
  exit 0
fi
[[ "$EUID" != 0 ]] || { echo 'Run as the existing Jarvis user, not root.' >&2; exit 2; }
umask 077
mkdir -p -- "$(dirname -- "$PREFIX")"
STAGING=$(mktemp -d "$(dirname -- "$PREFIX")/.jarvis-max-install.XXXXXX")
trap 'if [[ -n "${STAGING:-}" && -d "$STAGING" ]]; then rm -rf -- "$STAGING"; fi' EXIT
FILES=(index.mjs package.json package-lock.json README.md INSTALL.md SKILL.md LICENSE NOTICE CHANGELOG.md .env.example lib scripts deploy)
for name in "${FILES[@]}"; do cp -R -- "$SOURCE/$name" "$STAGING/"; done
(cd -- "$STAGING" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && node --check index.mjs)
# Do not merge into an existing directory, even if it appeared during npm ci.
[[ ! -e "$PREFIX" ]] || { echo 'Destination appeared; refusing replacement' >&2; exit 2; }
mv -T -- "$STAGING" "$PREFIX"
STAGING=''
echo "Installed to $PREFIX. No service was started."
echo 'Next: cd into that directory, npm run configure, npm run doctor; follow INSTALL.md for systemd and webhook.'
