#!/usr/bin/env bash
set -euo pipefail

# Run from an immutable /opt/fidelity/releases/<git-SHA> directory, under sudo.
FIDELITY_RELEASE_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
FIDELITY_RELEASE_ID=$(basename -- "$FIDELITY_RELEASE_DIR")
if [[ -z ${APP_IMAGE:-} && ! $FIDELITY_RELEASE_ID =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Set a non-secret APP_IMAGE, or use a release directory named with its full Git commit SHA.' >&2
  exit 1
fi
export APP_IMAGE=${APP_IMAGE:-fidelity:$FIDELITY_RELEASE_ID}
exec docker compose \
  --project-name fidelity \
  --env-file "${FIDELITY_ENV_FILE:-/etc/fidelity/production.env}" \
  --project-directory "$FIDELITY_RELEASE_DIR" \
  -f "$FIDELITY_RELEASE_DIR/compose.production.yml" \
  -f "$FIDELITY_RELEASE_DIR/compose.apple-wallet.yml" \
  "$@"
