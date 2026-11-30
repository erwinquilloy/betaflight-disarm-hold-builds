#!/usr/bin/env python3
"""Read a build request from an issue body and check it against the allow lists.

usage: request.py <recipe dir>   (issue body in env ISSUE_BODY)
Prints key=value lines for $GITHUB_OUTPUT: ok, version, commit, target, options, key, why.

The request body is plain text written by the download page:
    Version: 4.5.5
    Target: MATEKF405TE
    Options: USE_SERIALRX_CRSF USE_DSHOT USE_OSD_HD ...
Nothing from the body reaches a shell or make unless it matched an allow list here.
"""
import hashlib
import json
import os
import re
import sys

here = sys.argv[1]
versions = json.load(open(os.path.join(here, "versions.json")))


def out(**kv):
    for k, v in kv.items():
        print(f"{k}={v}")


def refuse(why):
    out(ok="false", why=why)
    sys.exit(0)


def key_of(version, target, options):
    # the page computes the same key, so it can find a finished build without asking again
    text = "bf1|" + version + "|" + target + "|" + " ".join(sorted(set(options)))
    return hashlib.sha256(text.encode()).hexdigest()[:10]


fields = {}
for line in os.environ.get("ISSUE_BODY", "").replace("\r", "").split("\n"):
    m = re.match(r"^\s*(Version|Target|Options)\s*:\s*(.*?)\s*$", line)
    if m and m.group(1) not in fields:
        fields[m.group(1)] = m.group(2)

version = fields.get("Version", "")
if version not in versions:
    refuse("unknown version '%s', available: %s" % (version[:20], ", ".join(versions)))

target = fields.get("Target", "").upper()
if not re.fullmatch(r"[A-Z0-9][A-Z0-9_]{1,40}", target):
    refuse("target name is not valid")

groups = json.load(open(os.path.join(here, "options", version + ".json")))
allowed = {g: {o["value"] for o in groups[g] if o["value"]} for g in groups}
options = fields.get("Options", "").split()
if len(options) > 40:
    refuse("too many options")
unknown = [o for o in options if not any(o in s for s in allowed.values())]
if unknown:
    refuse("option not offered for %s: %s" % (version, " ".join(o[:40] for o in unknown[:3])))
options = sorted(set(options))


def count(group):
    return sum(o in allowed[group] for o in options)


if count("radioProtocols") != 1:
    refuse("pick exactly one radio protocol")
if count("telemetryProtocols") > 1:
    refuse("pick at most one telemetry protocol")
if count("motorProtocols") != 1:
    refuse("pick exactly one motor protocol")
if "USE_OSD_HD" not in options:
    refuse("USE_OSD_HD is required, the hold works on the HD (MSP DisplayPort) OSD")

out(ok="true", version=version, commit=versions[version]["commit"], target=target,
    options=" ".join(options), key=key_of(version, target, options), why="")
