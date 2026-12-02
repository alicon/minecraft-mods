"""Prepare a fresh Normal Survival LAN test with a read-only Switch observer."""

import argparse
import json
from pathlib import Path

from bedrock_smoke import SmokeWorld, install_addon, install_probe, prepare_server


WORLD = SmokeWorld(
    "Mushroom Switch Survival QA", "mushroom_the_yorkie",
    "1fb2b729-53c3-4a5c-84cf-210bc0fba973", "be9089cf-31cd-42a0-aaa5-fe77b1031112",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server_zip", type=Path, help="Official Bedrock Dedicated Server archive")
    parser.add_argument("addon", type=Path, help="Mushroom .mcaddon build to test")
    parser.add_argument("server_dir", type=Path, help="A new directory for the disposable world")
    parser.add_argument("--account", required=True, help="Exact gamertag of the QA player")
    parser.add_argument("--port", required=True, type=int, help="Dedicated QA port")
    parser.add_argument("--seed", type=int, help="World seed for a reproducible fresh test")
    args = parser.parse_args()
    if not 1024 <= args.port < 65535:
        parser.error("Use a QA port from 1024 through 65534")
    if not args.account.strip() or any(char in args.account for char in "\r\n"):
        parser.error("Use one nonempty gamertag")
    if args.seed is not None and not -(2 ** 63) <= args.seed < 2 ** 63:
        parser.error("Use a signed 64-bit Minecraft seed")

    args.server_dir.mkdir(parents=True, exist_ok=False)
    prepare_server(args.server_zip, args.server_dir, WORLD, transport="nethernet")
    source = Path(__file__).with_name("fixtures") / "mushroom-bedrock-switch-survival.js"
    install_probe(args.server_dir, WORLD, source)
    install_addon(args.addon, args.server_dir, WORLD)
    properties = args.server_dir / "server.properties"
    settings = properties.read_text(encoding="utf-8").replace(
        "enable-lan-visibility=false", "enable-lan-visibility=true"
    )
    settings += (
        f"server-name={WORLD.name}\nserver-port={args.port}\nserver-portv6={args.port + 1}\n"
        "difficulty=normal\nlevel-type=DEFAULT\nallow-cheats=false\nonline-mode=true\n"
        "max-players=1\ntick-distance=4\nview-distance=8\ntexturepack-required=true\n"
    )
    if args.seed is not None:
        settings += f"level-seed={args.seed}\n"
    properties.write_text(settings, encoding="utf-8")
    allowlist = json.dumps([{"name": args.account}])
    (args.server_dir / "allowlist.json").write_text(allowlist + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
