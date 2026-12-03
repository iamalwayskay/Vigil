#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  --package) shift; exec /usr/bin/node scripts/package-vigil.mjs build "$@" ;;
  --stage-package) shift; exec /usr/bin/node scripts/package-vigil.mjs stage "$@" ;;
  --uninstall-stage|--rollback-stage) shift; exec /usr/bin/node scripts/package-vigil.mjs rollback "$@" ;;
  --activate-package) shift; exec /usr/bin/node scripts/package-vigil.mjs activate "$@" ;;
  --uninstall-package|--rollback-package) shift; exec /usr/bin/node scripts/package-vigil.mjs uninstall "$@" ;;
esac

# Build a release without registering or starting services by default.
exec /usr/bin/node scripts/package-vigil.mjs build "$@"
