#!/bin/sh
set -eu
if [ -x "$(dirname "$0")/node" ] && [ -f "$(dirname "$0")/installer.mjs" ]; then
    runtime=$(CDPATH='' cd -P -- "$(dirname "$0")" && pwd)
    exec "$runtime/node" "$runtime/installer.mjs" uninstall "$@"
fi
exec yoke uninstall "$@"
