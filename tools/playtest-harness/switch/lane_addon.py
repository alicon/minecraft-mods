"""Deliver exactly the selected Mushroom pack to a disposable Switch server."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys

MAX_BYTES = 16 * 1024 * 1024
MARKER = "MUSHROOM_SWITCH_ADDON_SHA256"


def pack_bytes(directory, digest):
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Missing the pinned Switch add-on digest")
    path = directory / f"mushroom-{digest}.mcaddon"
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= MAX_BYTES:
        raise ValueError("The pinned Switch add-on file is unavailable")
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError("The staged Switch add-on differs from the requested build")
    return data


def install_copy(root, stream, digest, size):
    # Keep the existing Bedrock fixture and its probe. Only the newly made
    # server copy receives the selected behavior and resource packs.
    import bedrock_smoke

    world = root / "worlds" / "Mushroom Switch Expedition QA"
    probe = root / "behavior_packs/bedrock_smoke_test/manifest.json"
    paths = [root / ".lane-copy", probe, world]
    for kind in ("behavior", "resource"):
        paths.extend((root / f"{kind}_packs/mushroom_the_yorkie/manifest.json", world / f"world_{kind}_packs.json"))
    if any(not path.exists() or path.resolve() != path for path in paths):
        raise ValueError("Expected a disposable copy of the Switch fixture")
    if not 0 < size <= MAX_BYTES:
        raise ValueError("Invalid Switch add-on length")
    data = stream.read(size)
    if len(data) != size or sha256(data).hexdigest() != digest:
        raise ValueError("The received Switch add-on does not match its pin")
    header = json.loads(probe.read_bytes())["header"]
    fixture = bedrock_smoke.SmokeWorld(world.name, "mushroom_the_yorkie", header["uuid"], "")
    bedrock_smoke.install_addon(BytesIO(data), root, fixture)
    print(MARKER, digest, flush=True)


if __name__ == "__main__":
    # In the guest the shared installer lives beside this script, outside
    # the world and all of its packs. Leave further stdin for BDS shutdown.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    install_copy(Path.cwd(), sys.stdin.buffer, sys.argv[1], int(sys.argv[2]))
