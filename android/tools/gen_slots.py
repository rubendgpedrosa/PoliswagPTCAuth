#!/usr/bin/env python3
"""Writes the per-slot classes and manifest entries for the Android worker.

Android only runs code in a separate process if that process is named in the
manifest ahead of time, with a class of its own. So "any number of logins at
once" still needs a fixed list. Change MAX in Parallel.kt, then run:

    python3 android/tools/gen_slots.py

ParallelTest fails if the list and Parallel.MAX disagree.
"""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent / "app/src/main"
PKG = ROOT / "java/com/poliswag/passport"
BEGIN = "        <!-- slots:begin (written by tools/gen_slots.py) -->\n"
END = "        <!-- slots:end -->\n"

max_slots = int(re.search(r"const val MAX = (\d+)", (PKG / "Parallel.kt").read_text()).group(1))
extra = range(1, max_slots)

kotlin = [
    "// Written by android/tools/gen_slots.py. Do not edit by hand.\n",
    "package com.poliswag.passport\n\n",
]
kotlin += [f"class SlotService{i} : SlotService()\n" for i in extra]
kotlin.append("\n")
kotlin += [f"class ChallengeActivity{i} : ChallengeActivity()\n" for i in extra]
(PKG / "SlotProcesses.kt").write_text("".join(kotlin))

entries = "".join(
    f'        <service android:name=".SlotService{i}" android:exported="false" android:process=":slot{i}" />\n'
    f'        <activity android:name=".ChallengeActivity{i}" android:exported="false" android:process=":slot{i}"\n'
    f'            android:launchMode="singleTop" android:configChanges="orientation|screenSize|keyboardHidden" />\n'
    for i in extra
)
manifest_path = ROOT / "AndroidManifest.xml"
manifest = manifest_path.read_text()
start, end = manifest.index(BEGIN), manifest.index(END)
manifest_path.write_text(manifest[: start + len(BEGIN)] + entries + manifest[end:])
print(f"wrote {max_slots - 1} extra slots")
