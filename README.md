# Betaflight + MSP disarm hold (unofficial builds on request)

Build recipe for Betaflight 4.5.5 and 2025.12.5 with `osd_msp_disarm_hold` (and an optional HD canvas lock).
Not made or supported by the Betaflight team.

The hold keeps telling the HD air unit "armed" for 0-7 seconds after a disarm, so goggles that
record only while armed also record the stats screen. The flight controller disarms at once and
every other MSP user sees the real state. Default 0 = off.

Optional build option `USE_OSD_CANVAS_CLI` ("Visor_UHD_fonts" on the page): the OSD canvas is locked
to 60x22 (the WTFOS size the Visor UHD fonts use) by default, so no CLI lines are needed. The size
the VTX announces (MSP_SET_OSD_CANVAS) or the configurator's HD/SD switch no longer replaces it.
`set osd_visor_uhd_fonts = OFF` gives the stock behaviour (`get visor` shows it); `osd_canvas_width` / `osd_canvas_height` set
another size.

Betaflight users pick their build options in the Betaflight App, so there is no single file per
board. Builds are made on request instead:

1. The [download page](https://erwinquilloy.github.io/firmware-tools/betaflight/) opens an issue
   titled `Build request: ...` with the version, target and options.
2. `.github/workflows/build.yml` checks the request against `versions.json` and `options/`
   (the Betaflight build server's option lists), builds it with `build.sh`, publishes the hex as
   release `b-<key>`, answers on the issue and closes it.
3. The same version, target and options give the same key, so a repeated request reuses the release.

- `patches/`: the complete change, per version
- `build.sh`: official source + patch, then `make CONFIG=<target> OPTIONS="CLOUD_BUILD <options>"`
  like the Betaflight cloud build, with the board config from the release's `betaflight/config` branch
- `request.py`: reads and checks a request

Reproduce: check out the Betaflight tag and run
`build.sh <checkout> <version> <TARGET> "<options>" <any key> <out dir>`.

License: GPL-3.0, like Betaflight (see `COPYING`).
