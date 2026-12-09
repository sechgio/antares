#!/usr/bin/env bash
set -euo pipefail

if command -v unzip >/dev/null 2>&1; then
  unzip -qo "$1" -d "$2"
else
  ANTARES_CI_ARCHIVE="$(cygpath -aw "$1")"
  ANTARES_CI_EXTRACT="$(cygpath -aw "$2")"
  export ANTARES_CI_ARCHIVE ANTARES_CI_EXTRACT
  pwsh -NoProfile -NonInteractive -Command '
    $ErrorActionPreference = "Stop"
    Expand-Archive -LiteralPath $env:ANTARES_CI_ARCHIVE -DestinationPath $env:ANTARES_CI_EXTRACT -Force
  '
fi
