#!/usr/bin/env python3
"""Install the Mushroom QA companion or build a drag-to-Applications disk image."""

import argparse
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
SOURCE = Path(__file__).resolve().parent


def call(*command, capture_output=False):
    return subprocess.run(command, capture_output=capture_output, timeout=90, check=not capture_output)


def bundle_menu_backend(resources):
    roots = (SOURCE, SOURCE.parent / "mushroom-multiverse", SOURCE.parent / "mushroom-bench")
    pending, bundled = ["menu.py"], set()
    while pending:
        name = pending.pop()
        if name in bundled:
            continue
        module = next((root / name for root in roots if (root / name).is_file()), None)
        if module is None:
            continue
        bundled.add(name)
        shutil.copyfile(module, resources / name)
        for line in module.read_text().splitlines():
            words = line.split()
            if len(words) >= 2 and words[0] in ("import", "from"):
                pending.extend(f"{part.strip(',')}.py" for part in words[1:2] + (words[2:] if words[0] == "import" else []))

    # Load the packaged backend without relying on the developer's PYTHONPATH.
    probe = call("/usr/bin/python3", "-E", "-B", str(resources / "menu.py"), "--help", capture_output=True)
    if probe.returncode:
        raise RuntimeError(probe.stderr.decode(errors="replace").strip())


def build_app(directory):
    bundle = directory / (APP + ".app")
    contents = bundle / "Contents"
    executable = contents / "MacOS" / BINARY
    resources = contents / "Resources"
    executable.parent.mkdir(parents=True)
    resources.mkdir()

    icon = SOURCE.parents[1] / "mods/mushroom-the-yorkie/src/main/resources/assets/mushroom_yorkie/icon.png"
    shutil.copyfile(icon, resources / "Mushroom.png")
    bundle_menu_backend(resources)

    with tempfile.TemporaryDirectory() as temporary:
        scratch = Path(temporary)
        iconset = scratch / "Mushroom.iconset"
        iconset.mkdir()
        for size in (16, 32, 128, 256, 512):
            for scale, suffix in ((1, ""), (2, "@2x")):
                pixels = str(size * scale)
                call("/usr/bin/sips", "-z", pixels, pixels, str(icon), "--out",
                     str(iconset / f"icon_{size}x{size}{suffix}.png"), capture_output=True).check_returncode()
        call("/usr/bin/iconutil", "-c", "icns", str(iconset), "-o", str(resources / "Mushroom.icns"))
        binaries = []
        for arch in ("arm64", "x86_64"):
            binary = scratch / arch
            call("/usr/bin/swiftc", "-O", "-parse-as-library", "-target", f"{arch}-apple-macos13.0",
                 str(SOURCE / "MenuBar.swift"), "-o", str(binary))
            binaries.append(str(binary))
        call("/usr/bin/lipo", "-create", *binaries, "-output", str(executable))
    (contents / "Info.plist").write_bytes(plistlib.dumps({
        "CFBundleIdentifier": LABEL, "CFBundleName": APP, "CFBundleDisplayName": APP,
        "CFBundleExecutable": BINARY, "CFBundlePackageType": "APPL", "CFBundleIconFile": "Mushroom",
        "CFBundleVersion": "2", "CFBundleShortVersionString": "1.1", "LSMinimumSystemVersion": "13.0",
        "LSUIElement": True,
    }))
    call("/usr/bin/codesign", "--force", "--sign", "-", str(bundle))
    return bundle


def disk_image(output):
    output = output.expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        scratch = Path(temporary)
        volume = scratch / "volume"
        volume.mkdir()
        build_app(volume)
        (volume / "Applications").symlink_to("/Applications")
        image = scratch / "Mushroom QA.dmg"
        call("/usr/bin/hdiutil", "create", "-srcfolder", str(volume), "-volname", APP,
             "-format", "UDZO", str(image))
        call("/usr/bin/hdiutil", "verify", str(image))
        os.replace(image, output)
    print(output)


def install():
    work = QA_HOME / "menu-bar"
    work.mkdir(mode=0o700, parents=True, exist_ok=True)
    user_apps = Path.home() / "Applications"
    system_apps = Path("/Applications")
    apps = system_apps if os.access(system_apps, os.W_OK) else user_apps
    apps.mkdir(exist_ok=True)
    target = apps / (APP + ".app")
    if target.exists() and plistlib.loads((target / "Contents/Info.plist").read_bytes()).get("CFBundleIdentifier") != LABEL:
        raise SystemExit(f"A different app already exists at {target}.")
    agents = Path.home() / "Library/LaunchAgents"
    agents.mkdir(exist_ok=True)
    plist = agents / (LABEL + ".plist")
    domain = f"gui/{os.getuid()}"
    job = f"{domain}/{LABEL}"
    definition = plistlib.dumps({
        "Label": LABEL, "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False},
        "ProgramArguments": [str(target / "Contents/MacOS" / BINARY), "--background"],
        "LimitLoadToSessionType": "Aqua",
        "StandardOutPath": str(work / "menu.log"), "StandardErrorPath": str(work / "menu.err"),
    })
    def loaded():
        return call("/bin/launchctl", "print", job, capture_output=True).returncode == 0

    previous = plist.read_bytes() if plist.exists() else None
    was_loaded = loaded()
    with tempfile.TemporaryDirectory(dir=apps) as temporary:
        scratch = Path(temporary)
        staged = build_app(scratch)
        if was_loaded and previous != definition:
            call("/bin/launchctl", "bootout", job)
            end = time.monotonic() + 8
            while loaded():
                if time.monotonic() >= end:
                    raise SystemExit("The old menu launch agent did not unload.")
                time.sleep(0.25)

        old = user_apps / target.name
        alternate = old if old != target and old.exists() else None
        if alternate and plistlib.loads((alternate / "Contents/Info.plist").read_bytes()).get("CFBundleIdentifier") != LABEL:
            alternate = None
        backups = {}
        try:
            for candidate in (target, alternate):
                if candidate and candidate.exists():
                    backup = scratch / f"previous-{len(backups)}"
                    candidate.rename(backup)
                    backups[candidate] = backup
            staged.rename(target)
            if previous != definition:
                install_file(plist, definition)
            if loaded():
                call("/bin/launchctl", "kickstart", "-k", job)
            else:
                call("/bin/launchctl", "bootstrap", domain, str(plist))
        except (OSError, subprocess.SubprocessError):
            if target.exists() and not staged.exists():
                target.rename(staged)
            for candidate, backup in backups.items():
                backup.rename(candidate)
            if previous is not None:
                install_file(plist, previous)
                if was_loaded and not loaded():
                    call("/bin/launchctl", "bootstrap", domain, str(plist), capture_output=True)
            elif plist.exists():
                plist.unlink()
            raise
    print(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dmg", type=Path, help="Build the installer image at this path and leave the installed app alone")
    args = parser.parse_args()
    if args.dmg:
        disk_image(args.dmg)
    else:
        install()


if __name__ == "__main__":
    main()
