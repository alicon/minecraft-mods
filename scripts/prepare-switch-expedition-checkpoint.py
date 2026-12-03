"""Prepare a disposable LAN Bedrock server at an earned Survival checkpoint for physical Switch QA."""

import argparse
import json
from pathlib import Path

from bedrock_smoke import SmokeWorld, install_addon, install_probe, prepare_server

MILESTONES = ("stone", "iron-pickaxe", "filled-bucket", "portal-site")
PORTAL_COURSES = ("crossing", "casting")
WORLD = SmokeWorld(
    "Mushroom Switch Expedition QA",
    "mushroom_the_yorkie",
    "9142c5e1-bd64-4f0e-a647-fd899b15cc91",
    "42fa343d-985a-487d-ae9e-9beb9be2ca42",
)


def prepare_switch_checkpoint(server_zip, addon, server_dir, *, account, port, phase="iron-pickaxe",
                              lan=False, peaceful=False, portal_course=None):
    if phase not in MILESTONES:
        raise ValueError(f"Unsupported Switch checkpoint phase: {phase}")
    if not 1024 <= port < 65535:
        raise ValueError("Use a QA server port from 1024 through 65534")
    if portal_course is not None and portal_course not in PORTAL_COURSES:
        raise ValueError(f"Unsupported Switch portal course: {portal_course}")
    server_dir.mkdir(parents=True, exist_ok=False)
    prepare_server(server_zip, server_dir, WORLD, transport="nethernet")
    filename, declaration = ("mushroom-bedrock-switch-expedition.js", "SWITCH_TARGET_MILESTONE")
    if portal_course:
        filename, declaration = ("mushroom-bedrock-client-iron-portal.js", "SWITCH_PORTAL_COURSE")
    fixture_source = Path(__file__).with_name("fixtures") / filename
    staged_probe = server_dir / "switch-expedition-probe.js"
    staged_probe.write_text(
        f'const {declaration} = {json.dumps(portal_course or phase)};\n' + fixture_source.read_text(encoding="utf-8"),
        encoding="utf-8",
    )
    install_probe(server_dir, WORLD, staged_probe)
    staged_probe.unlink()
    install_addon(addon, server_dir, WORLD)
    settings = server_dir / "server.properties"
    contents = settings.read_text(encoding="utf-8")
    if lan:
        contents = contents.replace("enable-lan-visibility=false", "enable-lan-visibility=true")
    difficulty = "peaceful" if peaceful else "normal"
    settings.write_text(
        contents
        + f"server-name={WORLD.name} ({portal_course or phase})\n"
        + f"server-port={port}\nserver-portv6={port + 1}\n"
        + f"online-mode=true\nmax-players=1\ndifficulty={difficulty}\n"
        + "tick-distance=4\nview-distance=6\n",
        encoding="utf-8",
    )
    (server_dir / "allowlist.json").write_text(json.dumps([{"name": account}]) + "\n", encoding="utf-8")
    return server_dir


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server_zip", type=Path)
    parser.add_argument("addon", type=Path)
    parser.add_argument("server_dir", type=Path)
    parser.add_argument("--account", required=True, help="Exact Bedrock gamertag of the Switch test player")
    parser.add_argument("--port", type=int, required=True, help="Dedicated QA server port")
    parser.add_argument("--phase", choices=MILESTONES, default="iron-pickaxe",
                        help="Starting campaign checkpoint milestone")
    parser.add_argument("--lan", action="store_true", help="Advertise this fixture on the test LAN")
    parser.add_argument("--peaceful", action="store_true", help="Disable hostile spawns for pure route drills")
    parser.add_argument("--portal-course", choices=PORTAL_COURSES,
                        help="Use the native portal crossing or single-bucket casting fixture")
    args = parser.parse_args()
    prepare_switch_checkpoint(
        args.server_zip, args.addon, args.server_dir,
        account=args.account, port=args.port, phase=args.phase, lan=args.lan, peaceful=args.peaceful,
        portal_course=args.portal_course,
    )


if __name__ == "__main__":
    main()
