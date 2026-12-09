#!/bin/sh
set -eu
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
classes=$(mktemp -d)
trap 'rm -rf "$classes"' EXIT
printf 'Premain-Class: dev.alicon.mushroomqa.BackgroundWindows\n' > "$classes/manifest"
"${JAVA_HOME:?Set JAVA_HOME to JDK 21}/bin/javac" \
  --add-exports java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED \
  -d "$classes" "$source_dir/BackgroundWindows.java"
"$JAVA_HOME/bin/jar" --create --file "${1:?Supply the destination JAR path}" \
  --manifest "$classes/manifest" -C "$classes" dev
