#!/bin/sh
set -eu

if [ "$#" -eq 0 ]; then
    printf 'The launch wrapper needs the Java executable and its arguments.\n' >&2
    exit 64
fi

log_file=$(
    umask 077
    mkdir -p logs/qa-console
    mktemp logs/qa-console/launch.XXXXXXXX
)
exec "$@" > "$log_file" 2>&1
