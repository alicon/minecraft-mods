"""Install a pinned background Bedrock job on the Mac and Dad's Beast WSL."""

import argparse
import base64
import fcntl
import hashlib
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from runner import LABEL, read_json, write_json

JOB = "com.alicon.mushroom-background-bedrock"
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]


def make_bundle(path, addon):
    scripts = REPO / "scripts"
    fixtures = scripts / "fixtures"
    with ZipFile(path, "w", ZIP_DEFLATED) as archive:
        for file in (scripts / "smoke-mushroom-bedrock.py", scripts / "bedrock_smoke.py",
                     *sorted(fixtures.glob("mushroom*.js")), *sorted(fixtures.glob("mushroom*.json"))):
            archive.write(file, file.relative_to(REPO))
        archive.write(addon, "mushroom.mcaddon")


def ship(home, digest, archive):
    files = {f"bundle-{digest}.zip": archive, "worker.sh": HERE / "worker.sh"}
    entries = "\n".join(f"'{name}' = '{base64.b64encode(path.read_bytes()).decode()}'" for name, path in files.items())
    script = rf"""
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE 'MushroomQA\background-bedrock'
$null = New-Item -ItemType Directory -Force -Path $root
$files = @{{
{entries}
}}
foreach ($file in $files.GetEnumerator()) {{
  $destination = Join-Path $root $file.Key
  [IO.File]::WriteAllBytes($destination + '.next', [Convert]::FromBase64String($file.Value))
  Move-Item -Force ($destination + '.next') $destination
}}
$remote = (wsl.exe --exec wslpath -a $root).Trim()
wsl.exe --exec bash -n "$remote/worker.sh"
exit $LASTEXITCODE
"""
    subprocess.run([sys.executable, str(home.parent / "dads-beast/windows-qa-ssh.py")],
                   input=script, text=True, timeout=40, check=True)


def install(addon):
    qa = Path.home() / "Library/Application Support/MushroomQA"
    home = qa / "background-bedrock"
    home.mkdir(mode=0o700, exist_ok=True)
    with (home / "runner.lock").open("a") as lock, tempfile.TemporaryDirectory() as scratch:
        fcntl.flock(lock, fcntl.LOCK_EX)
        archive = Path(scratch) / "bundle.zip"
        make_bundle(archive, addon)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        ship(home, digest, archive)
        shutil.copyfile(HERE / "runner.py", home / "runner.py")
        write_json(home / "config.json", {"bundle_sha256": digest})
        config = qa / "meta-supervisor/config.json"
        settings = read_json(config)
        settings.setdefault("adapters", {})[LABEL] = {
            "control_id": "background-bedrock", "job": JOB,
            "status_file": "background-bedrock/status.json", "pause_file": "background-bedrock/paused",
            "stale_seconds": 360,
        }
        write_json(config, settings)
        plist = Path.home() / "Library/LaunchAgents" / f"{JOB}.plist"
        plist.write_bytes(plistlib.dumps({
            "Label": JOB, "RunAtLoad": True, "StartInterval": 15,
            "ProgramArguments": ["/usr/bin/python3", str(home / "runner.py")],
            "StandardOutPath": str(home / "runner.log"), "StandardErrorPath": str(home / "runner.err"),
        }))
    domain = f"gui/{os.getuid()}"
    label = f"{domain}/{JOB}"
    existing = subprocess.run(["/bin/launchctl", "print", label], capture_output=True, timeout=8)
    command = ["kickstart", label] if existing.returncode == 0 else ["bootstrap", domain, str(plist)]
    subprocess.run(["/bin/launchctl", *command], check=True, timeout=10)
    print(home)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("addon", type=Path)
    install(parser.parse_args().addon.resolve(strict=True))
