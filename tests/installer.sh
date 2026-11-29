#!/usr/bin/env bash
set -euo pipefail
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
TEST_ROOT=$(mktemp -d)
trap 'rm -rf -- "$TEST_ROOT"' EXIT
SENTINEL="$TEST_ROOT/telegram/.agent/state.json"
mkdir -p "$(dirname "$SENTINEL")"
printf 'telegram-immutable\n' > "$SENTINEL"
BEFORE=$(sha256sum "$SENTINEL")
PREFIX="$TEST_ROOT/installed with spaces"
bash "$SOURCE/install.sh" --prefix "$PREFIX" --check
[[ ! -e "$PREFIX" ]]
bash "$SOURCE/install.sh" --prefix "$PREFIX"
[[ -f "$PREFIX/index.mjs" && -f "$PREFIX/package-lock.json" ]]
[[ ! -e "$PREFIX/.env" && ! -e "$PREFIX/state" ]]
if bash "$SOURCE/install.sh" --prefix "$PREFIX"; then
  echo 'ERROR: duplicate install was accepted' >&2;exit 1
fi
[[ "$BEFORE" == "$(sha256sum "$SENTINEL")" ]]
echo 'Installer smoke test passed; existing Telegram sentinel is unchanged.'
