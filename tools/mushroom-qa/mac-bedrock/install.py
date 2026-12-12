#!/usr/bin/env python3
"""Register the Mac retail Bedrock fixture runner with launchd and Multiverse."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile
from xml.etree import ElementTree

from runner import FOLDER, read_json, stage_world, write_json

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bedrock_source import HELPER, MANIFEST, git_bytes, write_manifest

LABEL = "com.alicon.mushroom-mac-bedrock"
APP = "Mushroom Mac QA"
RUNNER_FILES = ('runner.py', 'ocr.py', 'retail_scenarios.py', 'companion-trail.js')


def run(*args):
    subprocess.run(args, check=True, timeout=90)


def install_app(source, home, *, signing_identity=None):
    destination = home / (APP + ".app")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    stamp = home / "window-source-sha256"
    # Background releases must keep using the same local signer as setup.
    signer = home / "window-signing-identity"
    previous = signer.read_text().strip() if signer.exists() else "-"
    identity = previous if signing_identity is None else signing_identity.strip()
    if not identity:
        raise ValueError("Choose a signing identity or use '-' for ad hoc signing.")
    if destination.exists() and stamp.exists() and stamp.read_text() == digest and identity == previous:
        return
    with tempfile.TemporaryDirectory(dir=home) as directory:
        app = Path(directory) / destination.name
        binary = app / "Contents/MacOS/MushroomMacQA"
        binary.parent.mkdir(parents=True)
        (app / "Contents/Info.plist").write_bytes(plistlib.dumps({
            "CFBundleExecutable": binary.name, "CFBundleIdentifier": LABEL,
            "CFBundleName": APP, "CFBundleDisplayName": APP, "CFBundlePackageType": "APPL",
            "CFBundleVersion": "1", "LSUIElement": True,
            "NSScreenCaptureUsageDescription": "Read the rendered Minecraft window during local QA.",
        }))
        run("/usr/bin/swiftc", "-O", "-parse-as-library", source, "-o", binary)
        run("/usr/bin/codesign", "--force", "--sign", identity, "--identifier", LABEL, app)
        run("/usr/bin/codesign", "--verify", "--strict", app)
        if destination.exists():
            shutil.rmtree(destination)
        app.rename(destination)
        signer.write_text(identity)
        stamp.write_text(digest)


def install_ocr(home):
    wheels = (
        ("tesserocr", "2.10.0", "d18df246d9421aa472d3d45057a7533f860b5e8af81db842a518b52c24b92c85"),
        ("cysignals", "1.12.5", "ea8988f1b6b9eaff7a30e47593e9856b1888fe881b1e10c9c3158ba3ea3c23d3"),
        ("Pillow", "11.3.0", "7aee118e30a4cf54fdd873bd3a29de51e29105ab11f9aad8c32123f58c8f8081"),
    )
    stamp = home / "ocr-dependencies"
    versions = "\n".join(f"{name}=={version}" for name, version, _ in wheels)
    if stamp.is_file() and stamp.read_text() == versions:
        return
    with tempfile.TemporaryDirectory(dir=home) as scratch:
        staging = Path(scratch)
        for name, version, expected in wheels:
            with urlopen(f"https://pypi.org/pypi/{name}/{version}/json", timeout=15) as response:
                files = json.load(response)["urls"]
            artifact = next(item for item in files if item["digests"]["sha256"] == expected)
            with urlopen(artifact["url"], timeout=30) as response:
                payload = response.read()
            if hashlib.sha256(payload).hexdigest() != expected:
                raise ValueError(f"{name} did not match its pinned wheel digest.")
            with ZipFile(io.BytesIO(payload)) as archive:
                archive.extractall(staging / "ocr-vendor")
        with urlopen("https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata",
                     timeout=20) as response:
            model = response.read()
        if hashlib.sha256(model).hexdigest() != "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2":
            raise ValueError("The English model did not match its pinned digest.")
        (staging / "tessdata").mkdir()
        (staging / "tessdata/eng.traineddata").write_bytes(model)
        for name in ("ocr-vendor", "tessdata"):
            shutil.copytree(staging / name, home / name, dirs_exist_ok=True)
    stamp.write_text(versions)


def install_input(source, home, zig):
    destination = home / "mushroom-input.exe"
    stamp = home / "input-source-sha256"
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if destination.is_file() and stamp.is_file() and stamp.read_text() == digest:
        return
    if not zig:
        raise SystemExit("Pass --zig /path/to/zig to build the Windows keyboard helper (Zig 0.15.2 tested).")
    with tempfile.TemporaryDirectory(dir=home) as directory:
        executable = Path(directory) / destination.name
        run(zig, "cc", "-target", "x86_64-windows-gnu", "-O2", source, "-o", executable, "-luser32", "-lkernel32")
        os.replace(executable, destination)
    stamp.write_text(digest)


def install_runner(source, home):
    for name in RUNNER_FILES:
        shutil.copyfile(source / name, home / name)
    repo = source.parents[2]
    helper = source.parent / 'bedrock_source.py'
    shutil.copyfile(helper, home / helper.name)
    (home / MANIFEST).unlink(missing_ok=True)
    try:
        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repo, text=True, timeout=10).strip()
        relative = source.relative_to(repo)
        for name in (*RUNNER_FILES, 'Window.swift', 'input.c'):
            if (source / name).read_bytes() != git_bytes(repo, revision, relative / name):
                return
        if helper.read_bytes() != git_bytes(repo, revision, HELPER):
            return
    except (OSError, subprocess.SubprocessError):
        return
    files = {name: hashlib.sha256((home / name).read_bytes()).hexdigest()
             for name in (*RUNNER_FILES, helper.name)}
    write_manifest(home, revision, files)


def install():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worlds", required=True, type=Path, help="Minecraft Worlds directory for the intended Blockintosh profile")
    parser.add_argument("--fixture", required=True, type=Path, help="Known disposable .mcworld fixture")
    parser.add_argument("--game", required=True, type=Path, help="Pinned installed Blockintosh retail build")
    parser.add_argument("--profile-name", required=True, help="Profile label displayed in Blockintosh")
    parser.add_argument("--build-label", required=True, help="Build version displayed in Blockintosh")
    parser.add_argument("--signing-identity", help="Local codesign identity for this and future window helper builds")
    parser.add_argument("--zig", default=shutil.which("zig"), help="Zig compiler for the Windows keyboard helper")
    parser.add_argument("--inventory-key", choices=("c", "e"), default="c", help="Inventory binding for the QA keyboard layout")
    parser.add_argument("--replace-fixture", action="store_true", help="Atomically replace an existing registered fixture.mcworld")
    args = parser.parse_args()
    qa = Path.home() / "Library/Application Support/MushroomQA"
    profiles = qa.parent / "BedrockOnMacOS/profiles"
    worlds = args.worlds.resolve(strict=True)
    relative = worlds.relative_to(profiles.resolve(strict=True))
    if worlds.name != "minecraftWorlds" or relative.parts[1] != "shared-content":
        parser.error("--worlds must point into the selected Blockintosh profile's shared content")
    profile = relative.parts[0]
    home = qa / "mac-bedrock"
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    fixture = home / "fixture.mcworld"
    digest = hashlib.sha256(args.fixture.read_bytes()).hexdigest()
    if fixture.exists() and hashlib.sha256(fixture.read_bytes()).hexdigest() != digest and not args.replace_fixture:
        parser.error("a different fixture is already registered (pass --replace-fixture to update)")
    staged_fixture = home / ".fixture.mcworld.next"
    shutil.copyfile(args.fixture, staged_fixture)
    os.replace(staged_fixture, fixture)
    if (worlds / FOLDER).exists() and args.replace_fixture:
        from runner import reset_world
        reset_world(fixture, worlds / FOLDER)
    else:
        stage_world(fixture, worlds / FOLDER)

    game = args.game.resolve(strict=True)
    manifest = ElementTree.parse(game / "appxmanifest.xml")
    version = manifest.getroot().find("{*}Identity").get("Version")
    write_json(home / "config.json", {"worlds": str(worlds), "profile_directory": str(profiles / profile),
               "game_directory": str(game),
               "fixture": str(fixture), "fixture_sha256": digest, "client": f"Minecraft for Windows {version} via Blockintosh",
               "profile_name": args.profile_name, "build_label": args.build_label, "inventory_key": args.inventory_key})
    source = Path(__file__).resolve().parent
    install_input(source / "input.c", home, args.zig)
    install_ocr(home)
    install_app(source / "Window.swift", home, signing_identity=args.signing_identity)
    install_runner(source, home)
    agents = Path.home() / "Library/LaunchAgents"
    plist = agents / (LABEL + ".plist")
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    installed = subprocess.run(["/bin/launchctl", "print", service], capture_output=True, timeout=8)
    if installed.returncode:
        plist.write_bytes(plistlib.dumps({
            "Label": LABEL, "WorkingDirectory": str(home),
            "ProgramArguments": ["/usr/bin/python3", str(home / "runner.py")],
            "EnvironmentVariables": {"DEVELOPER_DIR": "/Library/Developer/CommandLineTools"},
            "StandardOutPath": str(home / "runner.log"), "StandardErrorPath": str(home / "runner.err"),
        }))
        run("/bin/launchctl", "bootstrap", domain, plist)

    control = qa / "meta-supervisor/config.json"
    config = read_json(control)
    config.setdefault("adapters", {})["Mac · Bedrock"] = {
        "control_id": "mac-bedrock", "job": LABEL, "status_file": "mac-bedrock/status.json",
        "pause_file": "mac-bedrock/paused", "stale_seconds": 150,
    }
    write_json(control, config)
    run("/bin/launchctl", "kickstart", f"{domain}/com.alicon.mushroom-qa-supervisor")
    print(home)


if __name__ == "__main__":
    install()
