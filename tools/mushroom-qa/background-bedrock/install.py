"""Install a pinned background Bedrock job on the Mac and a Dad's Beast worker."""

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

import rejoin
from runner import LABEL, read_json, write_json

JOB = "com.alicon.mushroom-background-bedrock"
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
RUNNER_FILES = ("gameplay.py", "rejoin.py", "runner.py")
REJOIN_FILES = ("scripts/bedrock_smoke.py", "scripts/smoke-bedrock-headless.py",
                "scripts/fixtures/pickles-bedrock-walk.js",
                "scripts/fixtures/mushroom-bedrock-guest-rejoin.js",
                "scripts/fixtures/mushroom-bedrock-carry-rejoin.js",
                "scripts/fixtures/mushroom-bedrock-owner-portal-rejoin.js",
                "tools/playtest-harness/src", "tools/playtest-harness/bedrock")
GAMEPLAY_TOOLS = ("tools/mushroom-bench", "tools/mushroom-pool")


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


def ship_rejoin(home, archive, revision):
    worker = rejoin.linux_worker(home)
    root = worker.root / rejoin.CASE
    server = root / rejoin.ARCHIVE
    checksum = f"{rejoin.ARCHIVE_SHA256}  {server}\n".encode()
    worker.command("mkdir", "-p", root)
    try:
        worker.command("sha256sum", "--check", "--status", payload=checksum)
    except subprocess.CalledProcessError:
        with archive.open("rb") as source:
            worker.command("bash", "-ceu", """
                stage=$(mktemp "$1.XXXXXXXX")
                trap 'rm -f -- "$stage"' EXIT
                cat > "$stage"
                printf '%s  %s\n' "$2" "$stage" | sha256sum --check --status
                mv -f -- "$stage" "$1"
            """, rejoin.CASE, server, rejoin.ARCHIVE_SHA256, stdin=source, timeout=180)
    with tempfile.TemporaryDirectory() as scratch:
        source = Path(scratch)
        contents = subprocess.check_output(["git", "archive", revision, *REJOIN_FILES], cwd=REPO)
        subprocess.run(["tar", "-xf", "-", "-C", source], input=contents, check=True)
        subprocess.run(["go", "build", "-o", source / "bedrock-visit", "."], check=True,
                       cwd=source / "tools/playtest-harness/bedrock",
                       env={**os.environ, "GOOS": "linux", "GOARCH": "amd64", "CGO_ENABLED": "0"})
        with tempfile.TemporaryFile() as bundle:
            subprocess.run(["tar", "-czf", "-", "-C", source, "."], stdout=bundle, check=True)
            bundle.seek(0)
            worker.command("bash", "-ceu", """
                stage=$(mktemp -d "$1/.source.XXXXXXXX")
                trap 'rm -rf -- "$stage"' EXIT
                tar -xzf - -C "$stage"
                if [ ! -d "$1/$2" ]; then mv -T -- "$stage" "$1/$2"; fi
            """, rejoin.CASE, root, revision, stdin=bundle, timeout=90)


def install_rejoin(archive, *, with_portal=False):
    qa = Path.home() / "Library/Application Support/MushroomQA"
    home = qa / "background-bedrock"
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    if not (home / "config.json").is_file():
        raise ValueError("Install the existing background Bedrock rotation first")
    if with_portal:
        config = read_json(home / "config.json")
        rejoin.pinned_companion_addon(home, config.get("bundle_sha256"),
                                     (config.get("linux_gameplay") or {}).get("addon_sha256"))
    ship_rejoin(home, archive, revision)
    with (home / "runner.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for name in RUNNER_FILES:
            stage = home / (name + ".next")
            path = (HERE / name).relative_to(REPO)
            stage.write_bytes(subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=REPO))
            stage.replace(home / name)
        config = read_json(home / "config.json")
        write_json(home / "config.json", dict(config, rejoin_revision=revision, rejoin_portal=with_portal))
    print(home)


def stage_gameplay_tools(home, revision):
    """Give launchd a pinned helper tree it can read from Application Support."""
    root = home / "source"
    root.mkdir(mode=0o700, exist_ok=True)
    ready = root / revision
    if ready.is_symlink():
        raise ValueError("The installed Linux gameplay source must be a local directory")
    if not ready.is_dir():
        with tempfile.TemporaryDirectory(dir=root, prefix=".gameplay-") as directory:
            contents = subprocess.check_output(["git", "archive", revision, *GAMEPLAY_TOOLS], cwd=REPO)
            subprocess.run(["tar", "-xf", "-", "-C", directory], input=contents, check=True)
            Path(directory).replace(ready)
    return ready


def install(addon, *, linux_gameplay=False):
    qa = Path.home() / "Library/Application Support/MushroomQA"
    home = qa / "background-bedrock"
    home.mkdir(mode=0o700, exist_ok=True)
    with (home / "runner.lock").open("a") as lock, tempfile.TemporaryDirectory(dir=home) as scratch:
        fcntl.flock(lock, fcntl.LOCK_EX)
        archive = Path(scratch) / "bundle.zip"
        staged_addon = Path(scratch) / "mushroom.mcaddon"
        shutil.copyfile(addon, staged_addon)
        make_bundle(archive, staged_addon)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        config_path = home / "config.json"
        config = read_json(config_path)
        config.pop("canary", None)
        if linux_gameplay:
            worker = rejoin.linux_worker(home)
            server = worker.root / rejoin.CASE / rejoin.ARCHIVE
            checksum = f"{rejoin.ARCHIVE_SHA256}  {server}\n".encode()
            worker.command("sha256sum", "--check", "--status", payload=checksum)
            revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
            source = stage_gameplay_tools(home, revision)
            config["linux_gameplay"] = dict(revision=revision, source_root=str(source),
                                            addon_sha256=hashlib.sha256(staged_addon.read_bytes()).hexdigest())
            archive.replace(home / f"bundle-{digest}.zip")
        else:
            ship(home, digest, archive)
            config.pop("linux_gameplay", None)
            config.pop("rejoin_portal", None)
        for name in RUNNER_FILES:
            stage = home / (name + ".next")
            shutil.copyfile(HERE / name, stage)
            stage.replace(home / name)
        write_json(config_path, dict(config, bundle_sha256=digest))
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
            "Label": JOB,
            "ProgramArguments": ["/usr/bin/python3", str(home / "runner.py")],
            "StandardOutPath": str(home / "runner.log"), "StandardErrorPath": str(home / "runner.err"),
        }))
    domain = f"gui/{os.getuid()}"
    label = f"{domain}/{JOB}"
    existing = subprocess.run(["/bin/launchctl", "print", label], capture_output=True, timeout=8)
    if existing.returncode != 0:
        subprocess.run(["/bin/launchctl", "bootstrap", domain, str(plist)], check=True, timeout=10)
    print(home)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("addon", type=Path, nargs="?")
    parser.add_argument("--rejoin-archive", type=Path, help="Install the headless case using the pinned Linux BDS zip")
    parser.add_argument("--with-portal", action="store_true", help="Add the disposable companion portal case to rejoin QA")
    parser.add_argument("--linux-gameplay", action="store_true", help="Use a Linux QA seat for the companion circuit")
    args = parser.parse_args()
    if bool(args.addon) == bool(args.rejoin_archive):
        parser.error("provide the add-on or --rejoin-archive")
    if args.with_portal and not args.rejoin_archive:
        parser.error("--with-portal requires --rejoin-archive")
    if args.rejoin_archive:
        if args.linux_gameplay:
            parser.error("--linux-gameplay requires the add-on argument")
        install_rejoin(args.rejoin_archive.resolve(strict=True), with_portal=args.with_portal)
    else:
        install(args.addon.resolve(strict=True), linux_gameplay=args.linux_gameplay)
