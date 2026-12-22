#!/bin/sh
set -eu

if [ "$#" -lt 3 ] || [ "$(id -u)" -ne 0 ] || ! [ "$1" -gt 0 ] 2>/dev/null || ! [ "$2" -gt 0 ] 2>/dev/null; then
    printf '%s\n' 'Start this private job with a non-root owner UID and GID.' >&2
    exit 2
fi
interfaces=$(ip -o link show | awk -F ': ' '{print $2}')
if [ "$(readlink /proc/self/ns/net)" = "$(readlink /proc/1/ns/net)" ] || [ "$interfaces" != lo ]; then
    printf '%s\n' 'The transient job must start in its own loopback-only network.' >&2
    exit 2
fi

uid=$1
gid=$2
shift 2

# Bedrock needs an advertised interface for ICE. The dummy address routes back through lo.
ip link add qaice type dummy
ip address add 198.18.0.44/32 dev qaice
ip link set qaice up

exec setpriv --reuid "$uid" --regid "$gid" --init-groups --no-new-privs \
    /usr/bin/python3 "$(dirname "$0")/run-bedrock-teammate.py" "$@"
