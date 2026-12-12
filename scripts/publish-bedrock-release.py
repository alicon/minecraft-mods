#!/usr/bin/env python3
"""Build, verify, and publish a Bedrock .mcaddon GitHub Release."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
REPO = "alicon/minecraft-mods"

MODS = {
    "mushroom-the-yorkie": {
        "title": "Mushroom the Yorkie",
        "smoke": "smoke-mushroom-bedrock.py",
        "smoke_args": (
            "--verify-care-persistence",
            "--verify-fetch",
            "--verify-adoption",
            "--verify-stay-walk",
            "--verify-flight",
            "--verify-expedition-travel",
            "--verify-expedition-vest",
            "--verify-expedition-camp",
            "--verify-expedition-trail",
            "--verify-expedition-dragon",
            "--verify-expedition-victory",
            "--verify-boat",
            "--verify-woodland",
            "--play-seconds",
            "30",
            "--play-seed",
            "119",
        ),
    },
    "cops-and-robbers": {
        "title": "Cops and Robbers",
        "smoke": "smoke-cops-bedrock.py",
        "smoke_args": ("--verify-vehicles", "--verify-patrol", "--verify-fire", "--verify-jail"),
    },
    "narwhal-together": {
        "title": "NARwhal Together",
        "smoke": "smoke-narwhal-bedrock.py",
        "smoke_args": (),
    },
}


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_builder(repo_root=ROOT):
    path = repo_root / "scripts/build-bedrock-addon.py"
    spec = importlib.util.spec_from_file_location("build_bedrock_addon", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read_pack_version(mod_dir):
    manifest = json.loads((mod_dir / "bedrock/behavior_pack/manifest.json").read_text(encoding="utf-8"))
    return ".".join(map(str, manifest["header"]["version"]))


def git_revision(repo_root=ROOT):
    return subprocess.check_output(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"], text=True, timeout=15
    ).strip()


def find_gh():
    found = shutil.which("gh")
    if found:
        return found
    fallback = Path.home() / "Library/Application Support/MushroomQA/hourly-review/gh"
    if fallback.is_file():
        return str(fallback)
    raise FileNotFoundError("GitHub CLI (gh) was not found on PATH or in MushroomQA")


def build_and_verify(
    mod,
    output_dir,
    *,
    repo_root=ROOT,
    server_zip=None,
    server_sha256=None,
    creator_tools=False,
    run=subprocess.run,
):
    if mod not in MODS:
        raise ValueError(f"Unsupported Bedrock mod: {mod}")
    builder = load_builder(repo_root)
    mod_dir = repo_root / "mods" / mod
    addon = builder.build(mod_dir, output_dir)
    addon_sha = sha256_file(addon)
    checksum_file = output_dir / f"{addon.name}.sha256"
    checksum_file.write_text(f"{addon_sha}  {addon.name}\n", encoding="utf-8")

    checks = ["manifest-validation"]
    if creator_tools:
        reports = output_dir / "creator-reports"
        run(
            [
                sys.executable,
                str(repo_root / "scripts/check-bedrock-creator-tools.py"),
                str(addon),
                "--output",
                str(reports),
            ],
            cwd=repo_root,
            check=True,
        )
        checks.append("creator-tools")

    bds_info = None
    if server_zip is not None:
        server_zip = Path(server_zip)
        actual_sha = sha256_file(server_zip)
        if server_sha256 and actual_sha != server_sha256:
            raise ValueError(f"BDS archive SHA-256 mismatch: expected {server_sha256}, got {actual_sha}")
        companions = []
        for other in MODS:
            if other != mod:
                companions.extend(["--with-addon", str(builder.build(repo_root / "mods" / other, output_dir))])
        spec = MODS[mod]
        run(
            [
                sys.executable,
                "-u",
                str(repo_root / "scripts" / spec["smoke"]),
                str(server_zip),
                str(addon),
                *companions,
                *spec["smoke_args"],
            ],
            cwd=repo_root,
            check=True,
        )
        bds_info = {"archive": server_zip.name, "sha256": actual_sha}
        checks.append(spec["smoke"])

    return {
        "mod": mod,
        "title": MODS[mod]["title"],
        "version": read_pack_version(mod_dir),
        "addon": addon,
        "checksum_file": checksum_file,
        "addon_sha256": addon_sha,
        "bds": bds_info,
        "checks": checks,
    }


def render_notes(metadata, revision, channel):
    lines = [
        f"## {metadata['title']} for Bedrock {metadata['version']}",
        "",
        "Import the `.mcaddon` into Minecraft Bedrock Edition and activate the behavior pack in your world settings. "
        "The matching resource pack activates with it. Back up an existing world before updating its packs.",
        "",
        "### Verification & Provenance",
        f"- **Channel:** `{channel}`",
        f"- **Source commit:** `{revision}`",
        f"- **Asset:** `{metadata['addon'].name}`",
        f"- **SHA-256:** `{metadata['addon_sha256']}`",
        f"- **Checks passed:** {', '.join(f'`{name}`' for name in metadata['checks'])}",
    ]
    if metadata["bds"]:
        lines.append(
            f"- **Bedrock Dedicated Server:** `{metadata['bds']['archive']}` "
            f"(`{metadata['bds']['sha256'][:12]}...`)"
        )
    return "\n".join(lines) + "\n"


def publish_release(
    metadata,
    *,
    revision,
    channel="prerelease",
    tag=None,
    repo=REPO,
    dry_run=False,
    gh=None,
    run=subprocess.run,
):
    if channel not in ("prerelease", "release"):
        raise ValueError(f"Unsupported channel: {channel}")
    release_tag = tag or f"{metadata['mod']}-bedrock-v{metadata['version']}"
    title = f"{metadata['title']} for Bedrock {metadata['version']}"
    notes = render_notes(metadata, revision, channel)
    assets = [str(metadata["addon"]), str(metadata["checksum_file"])]

    if dry_run:
        return {"tag": release_tag, "title": title, "channel": channel, "notes": notes, "assets": assets, "dry_run": True}

    gh_bin = gh or find_gh()
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".md", delete=False) as handle:
        handle.write(notes)
        notes_path = Path(handle.name)
    try:
        exists = run(
            [gh_bin, "release", "view", release_tag, "--repo", repo],
            capture_output=True,
            text=True,
            check=False,
        ).returncode == 0
        if exists:
            edit_cmd = [
                gh_bin, "release", "edit", release_tag, "--repo", repo,
                "--title", title, "--notes-file", str(notes_path),
                "--prerelease=" + ("true" if channel == "prerelease" else "false"),
            ]
            run(edit_cmd, check=True)
            run([gh_bin, "release", "upload", release_tag, *assets, "--repo", repo, "--clobber"], check=True)
        else:
            create_cmd = [
                gh_bin, "release", "create", release_tag, *assets, "--repo", repo,
                "--target", revision, "--title", title, "--notes-file", str(notes_path),
            ]
            if channel == "prerelease":
                create_cmd.append("--prerelease")
            run(create_cmd, check=True)
    finally:
        notes_path.unlink(missing_ok=True)
    return {"tag": release_tag, "title": title, "channel": channel, "notes": notes, "assets": assets, "dry_run": False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mod", required=True, choices=sorted(MODS))
    parser.add_argument("--channel", choices=("prerelease", "release"), default="prerelease")
    parser.add_argument("--tag", help="Override release tag (defaults to <mod>-bedrock-v<manifest-version>)")
    parser.add_argument("--server-zip", type=Path, help="Bedrock Dedicated Server zip to run smoke checks against")
    parser.add_argument("--server-sha256", help="Expected SHA-256 of --server-zip")
    parser.add_argument("--creator-tools", action="store_true", help="Run Minecraft Creator Tools validation")
    parser.add_argument("--output-dir", type=Path, help="Directory for built .mcaddon and .sha256 artifacts")
    parser.add_argument("--repo", default=REPO)
    parser.add_argument("--dry-run", action="store_true", help="Build and verify without calling GitHub Releases")
    args = parser.parse_args(argv)

    revision = git_revision(ROOT)
    if args.output_dir:
        args.output_dir.mkdir(parents=True, exist_ok=True)
        metadata = build_and_verify(
            args.mod, args.output_dir, server_zip=args.server_zip,
            server_sha256=args.server_sha256, creator_tools=args.creator_tools,
        )
        result = publish_release(
            metadata, revision=revision, channel=args.channel, tag=args.tag,
            repo=args.repo, dry_run=args.dry_run,
        )
    else:
        with tempfile.TemporaryDirectory(prefix="bedrock-release-") as scratch:
            metadata = build_and_verify(
                args.mod, Path(scratch), server_zip=args.server_zip,
                server_sha256=args.server_sha256, creator_tools=args.creator_tools,
            )
            result = publish_release(
                metadata, revision=revision, channel=args.channel, tag=args.tag,
                repo=args.repo, dry_run=args.dry_run,
            )
    print(json.dumps({k: v for k, v in result.items() if k != "notes"}, indent=2))
    if args.dry_run:
        print("\n" + result["notes"])


if __name__ == "__main__":
    main()
