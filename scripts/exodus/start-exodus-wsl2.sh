#!/bin/bash
set -euo pipefail

script_dir=${BASH_SOURCE[0]%/*}
if [[ $script_dir == "${BASH_SOURCE[0]}" ]]; then
  script_dir=.
fi
exec node "$script_dir/launcherConfig.ts" "$@"
