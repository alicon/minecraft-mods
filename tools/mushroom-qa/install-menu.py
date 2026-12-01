#!/usr/bin/env python3
"""Build and install the Mushroom QA menu-bar app for the current Mac user."""

import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import time

from install import install_file
from supervisor import QA_HOME

LABEL = "com.alicon.mushroom-qa-menu"
APP = "Mushroom QA"
BINARY = "MushroomQA"


def call(*command, capture_output=False):
    return subprocess.run(command, capture_output=capture_output, timeout=90, check=not capture_output)


def main():
    source = Path(__file__).resolve().parent
    runtime = QA_HOME / "meta-supervisor"
    if not (runtime / "control.py").exists():
        raise SystemExit("Install the Mac QA supervisor before the menu-bar app.")
    install_file(runtime / "menu.py", (source / "menu.py").read_bytes())
    work = QA_HOME / "menu-bar"
    work.mkdir(mode=0o700, parents=True, exist_ok=True)
    apps = Path.home() / "Applications"
    apps.mkdir(exist_ok=True)
    target = apps / (APP + ".app")
    agents = Path.home() / "Library/LaunchAgents"
    plist = agents / (LABEL + ".plist")
    domain = f"gui/{os.getuid()}"
    job = f"{domain}/{LABEL}"
    definition = plistlib.dumps({
        "Label": LABEL, "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False},
        "ProgramArguments": [str(target / "Contents/MacOS" / BINARY)],
        "LimitLoadToSessionType": "Aqua",
        "StandardOutPath": str(work / "menu.log"), "StandardErrorPath": str(work / "menu.err"),
    })
    loaded = call("/bin/launchctl", "print", job, capture_output=True).returncode == 0
    same_definition = plist.exists() and plist.read_bytes() == definition

    with tempfile.TemporaryDirectory(dir=apps) as scratch:
        staging = Path(scratch) / target.name
        contents = staging / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "Resources").mkdir()
        repo = source.parents[1]
        icon = repo / "mods/mushroom-the-yorkie/src/main/resources/assets/mushroom_yorkie/icon.png"
        shutil.copyfile(icon, contents / "Resources/Mushroom.png")
        (contents / "Info.plist").write_bytes(plistlib.dumps({
            "CFBundleIdentifier": LABEL, "CFBundleName": APP, "CFBundleDisplayName": APP,
            "CFBundleExecutable": BINARY, "CFBundlePackageType": "APPL",
            "CFBundleVersion": "1", "LSUIElement": True,
        }))
        call("/usr/bin/swiftc", "-O", "-parse-as-library", str(source / "MenuBar.swift"),
             "-o", str(contents / "MacOS" / BINARY))
        call("/usr/bin/codesign", "--force", "--sign", "-", str(staging))
        if loaded and not same_definition:
            call("/bin/launchctl", "bootout", job)
            end = time.monotonic() + 6
            while call("/bin/launchctl", "print", job, capture_output=True).returncode == 0:
                if time.monotonic() >= end:
                    raise SystemExit("The old menu launch agent did not unload.")
                time.sleep(0.25)
        if target.exists():
            target.rename(Path(scratch) / "previous.app")
        staging.rename(target)

    if not same_definition:
        install_file(plist, definition)
    if loaded and same_definition:
        call("/bin/launchctl", "kickstart", "-k", job)
    else:
        call("/bin/launchctl", "bootstrap", domain, str(plist))
    print(target)


if __name__ == "__main__":
    main()
