#!/usr/bin/env bash
# usage: build.sh <betaflight checkout> <version> <target> "<options>" <key> <out dir>
# Official Betaflight source + the disarm hold, built the way the Betaflight cloud build does:
#   make CONFIG=<target> OPTIONS="CLOUD_BUILD <selected options>"
# The board config comes from the betaflight/config branch for this release (versions.json),
# since master moved the configs into manufacturer folders that older releases can't read.
# Set SKIP_SDK=1 when arm-none-eabi-gcc of the right version is already on PATH.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="$1" version="$2" target="$3" options="$4" key="$5" out="$6"
# the workflow passes these in the environment too; make would read TARGET/VERSION/OPTIONS as its own
unset TARGET VERSION OPTIONS OPTS KEY
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$src"

cfgbranch=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]]["config"])' "$here/versions.json" "$version")
rm -rf src/config
git clone -q --depth=1 -b "$cfgbranch" https://github.com/betaflight/config src/config
cfgrev=$(git -C src/config rev-parse --short=7 HEAD)
if [ ! -f "src/config/configs/$target/config.h" ]; then
  echo "::error::no board config named $target in betaflight/config"
  exit 2
fi

# commit the hold with fixed metadata so every build of this version shows the same revision
git apply "$here/patches/disarm_hold_$version.patch"
git add src/main
export GIT_AUTHOR_NAME="github-actions[bot]" GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export GIT_AUTHOR_DATE="2026-11-22T00:00:00Z" GIT_COMMITTER_DATE="2026-11-22T00:00:00Z"
git -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -q --no-verify \
  -m "MSP: optional disarm hold on the HD VTX port (osd_msp_disarm_hold), unofficial build of Betaflight $version"
rev=$(git rev-parse --short=8 HEAD)

[ "${SKIP_SDK:-0}" = 1 ] || make -s arm_sdk_install
# CLOUD_BUILD skips Betaflight's local-build defaults, and common_post.h then drops every
# USE_SERIALRX_* without USE_SERIALRX and every USE_TELEMETRY_* without USE_TELEMETRY.
# The Betaflight build server adds these itself; so must we (plus the telemetry that the
# radio protocols marked includesTelemetry bring along).
extra=""
for o in $options; do
  case "$o" in
    USE_SERIALRX_CRSF)      extra="$extra USE_TELEMETRY_CRSF" ;;
    USE_SERIALRX_GHST)      extra="$extra USE_TELEMETRY_GHST" ;;
    USE_SERIALRX_FPORT)     extra="$extra USE_TELEMETRY_SMARTPORT" ;;
    USE_SERIALRX_JETIEXBUS) extra="$extra USE_TELEMETRY_JETIEXBUS" ;;
  esac
done
case " $options " in *" USE_SERIALRX_"*) extra="$extra USE_SERIALRX" ;; esac
case " $options $extra " in *" USE_TELEMETRY_"*) extra="$extra USE_TELEMETRY" ;; esac
make -j"$(nproc)" CONFIG="$target" OPTIONS="CLOUD_BUILD $options$extra" EXTRA_FLAGS="-Werror"

shopt -s nullglob
hex=(obj/betaflight_"$version"_*_"$target".hex)
elf=(obj/main/betaflight_*_"$target".elf)
[ ${#hex[@]} -eq 1 ] || { echo "::error::expected one hex, found ${#hex[@]}"; exit 3; }
[ ${#elf[@]} -eq 1 ] || { echo "::error::expected one elf, found ${#elf[@]}"; exit 3; }
# the setting must be in the firmware, else the hold is not there
if ! grep -qa osd_msp_disarm_hold "${elf[0]}"; then
  echo "::error::osd_msp_disarm_hold is missing from the firmware"; exit 4
fi
name="betaflight_${version}_${target}_dsarmhold_${key}_UNOFFICIAL.hex"
cp "${hex[0]}" "$out/$name"
{
  echo "version=$version"; echo "target=$target"; echo "revision=$rev"; echo "config=$cfgbranch $cfgrev"
  echo "options=CLOUD_BUILD $options$extra"; echo "file=$name"
} > "$out/build-info.txt"
cat "$out/build-info.txt"
