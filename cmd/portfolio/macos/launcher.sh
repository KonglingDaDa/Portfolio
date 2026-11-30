#!/bin/sh
set -eu
# Finder can start the bundle with / as cwd. Keep data outside the bundle.
state_dir=${PORTFOLIO_STATE_DIR:-"$HOME/Library/Application Support/Portfolio"}
exec "$(dirname -- "$0")/portfolio-service" --desktop --state-dir "$state_dir" "$@"
