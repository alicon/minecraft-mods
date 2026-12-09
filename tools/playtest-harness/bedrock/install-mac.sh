#!/bin/sh
set -eu
cd "$(dirname "$0")"
dir="$HOME/Library/Application Support/MushroomQA/bin"
mkdir -p "$dir"
build=$(mktemp -d "$dir/.build.XXXXXXXX")
trap 'rm -rf "$build"' EXIT
go build -o "$build/visit-realm" .
codesign --force --sign "${PICKLES_SIGN_IDENTITY:-Apple Development:}" --identifier com.picklesbot.visit-realm "$build/visit-realm"
codesign --verify --strict "$build/visit-realm"
mv -f "$build/visit-realm" "$dir/bedrock-visit"
