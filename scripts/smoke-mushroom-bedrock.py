"""Boot the packaged Mushroom add-on in a fresh Bedrock Dedicated Server world."""

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import replace
from zipfile import ZIP_DEFLATED, ZipFile
from pathlib import Path

from bedrock_smoke import (
    FIXTURE_FOLDER, SmokeWorld, enable_beta_test_apis, exercise_world, install_addon, install_companion_addons,
    install_probe, prepare_server, with_client_lan_settings,
)

WORLD = SmokeWorld(
    "Mushroom Bedrock Smoke", "mushroom_the_yorkie",
    "836a477e-ab53-4084-8ff3-600c098fb836", "74c5afd1-2ba5-49cc-af25-b9f47a6e314e",
)
PROBE_SOURCE = Path(__file__).with_name("fixtures") / "mushroom-bedrock-smoke.js"
PLAYER_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-player-probe.js")
ADOPTION_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-adoption-probe.js")
CLIENT_ADOPTION_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-adoption.js")
EGG_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-egg-probe.js")
STAY_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-stay-probe.js")
EXPEDITION_TRAVEL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-travel.js")
EXPEDITION_PORTAL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-nether-portal.js")
EXPEDITION_BANK_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-bank.js")
EXPEDITION_IRON_PORTAL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-iron-portal.js")
CLIENT_IRON_PORTAL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-iron-portal.js")
CLIENT_SITTING_PORTAL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-sitting-portal.js")
CLIENT_MINECART_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-minecart.js")
EXPEDITION_VEST_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-vest.js")
EXPEDITION_CAMP_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-camp.js")
CLIENT_CAMP_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-camp.js")
EXPEDITION_TRAIL_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-trail.js")
EXPEDITION_EASTBOUND_EDGE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-trail-eastbound-edge.js")
EXPEDITION_SHOULDER_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-trail-shoulder.js")
EXPEDITION_DRAGON_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-dragon.js")
EXPEDITION_VICTORY_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-victory.js")
EXPEDITION_EXIT_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-client-exit.js")
EXPEDITION_LEAD_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-client-lead.js")
EXPEDITION_CONTROLS_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-expedition-client-controls.js")
SWITCH_GUIDE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-switch-field-guide.js")
WOODLAND_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-woodland-probe.js")
SQUIRREL_CLIENT_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-client-squirrel.js")
FLIGHT_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-flight-probe.js")
BOAT_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-boat-probe.js")
MINECART_PROBE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-minecart-probe.js")
AUTOPLAY_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-autoplay.js")
DAYCARE_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-daycare.js")
PARITY_SOURCE = PROBE_SOURCE.with_name("mushroom-bedrock-parity.js")
FOOD_CASES = PROBE_SOURCE.with_name("mushroom-food-cases.json")
TREAT_CASES = PROBE_SOURCE.with_name("mushroom-treat-cases.json")
AUTOPLAY_CASES = ("survival-feed", "creative-feed", "owner-walk", "guest-walk", "fetch", "sleep-flight", "daycare")


@contextmanager
def disposable_run(failure_evidence, world=WORLD):
    with tempfile.TemporaryDirectory(prefix="mushroom-bedrock-smoke-") as directory:
        server_dir = Path(directory)
        try:
            yield server_dir
        except (Exception, KeyboardInterrupt):
            if failure_evidence:
                try:
                    failure_evidence.parent.mkdir(parents=True, exist_ok=True)
                    with ZipFile(failure_evidence, "x", compression=ZIP_DEFLATED) as archive:
                        # Bundled vanilla content comes from the pinned server ZIP.
                        paths = [
                            server_dir / "server.properties",
                            server_dir / "worlds" / world.name,
                            server_dir / "behavior_packs" / FIXTURE_FOLDER,
                            *server_dir.glob(f"behavior_packs/{world.addon_folder}*"),
                            *server_dir.glob(f"resource_packs/{world.addon_folder}*"),
                        ]
                        for source in paths:
                            files = (source,) if source.is_file() else source.rglob("*")
                            for file in files:
                                if file.is_file():
                                    archive.write(file, file.relative_to(server_dir))
                    print(f"Bedrock failure world and packs saved to {failure_evidence}", file=sys.stderr, flush=True)
                except OSError as error:
                    print(f"Could not retain Bedrock failure evidence: {error}", file=sys.stderr, flush=True)
            raise


@contextmanager
def install_probe_in_behavior_pack(server_dir, separate_probe, source):
    # Script dynamic properties belong to the behavior pack. Attach the
    # probe only to the disposable installation so it can verify saved data.
    pack = server_dir / "behavior_packs" / WORLD.addon_folder
    manifest_path = pack / "manifest.json"
    original_manifest = manifest_path.read_bytes()
    manifest = json.loads(original_manifest)
    manifest["dependencies"].append({"module_name": "@minecraft/server-gametest", "version": "1.0.0-beta"})
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    entry = next(module["entry"] for module in manifest["modules"] if module["type"] == "script")
    main_script = pack / entry
    original_script = main_script.read_bytes()
    fixture = main_script.with_name(source.stem + ".fixture.js")
    shutil.copyfile(source, fixture)
    with main_script.open("a", encoding="utf-8") as output:
        output.write(f'\nimport "./{fixture.name}";\n')
    separate_probe.write_text("export {};\n", encoding="utf-8")
    yield fixture
    # Successful probes can share a test world. Failures retain their exact
    # installed files for the caller's failure archive.
    manifest_path.write_bytes(original_manifest)
    main_script.write_bytes(original_script)
    fixture.unlink()


def export_expedition_client_world(server_dir, world, path, *, local_multiplayer=False):
    world_dir = server_dir / "worlds" / world.name
    level_data = (world_dir / "level.dat").read_bytes()
    if local_multiplayer:
        level_data = with_client_lan_settings(level_data)
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "x", compression=ZIP_DEFLATED) as archive:
        archive.writestr("level.dat", level_data)
        for name in ("levelname.txt", "world_behavior_packs.json", "world_resource_packs.json"):
            archive.write(world_dir / name, name)
        for file in sorted((world_dir / "db").iterdir()):
            if file.is_file() and file.name != "LOCK":
                archive.write(file, file.relative_to(world_dir))
        for kind in ("behavior", "resource"):
            links = json.loads((world_dir / f"world_{kind}_packs.json").read_text(encoding="utf-8"))
            by_id = {}
            for manifest in (server_dir / f"{kind}_packs").glob("*/manifest.json"):
                header = json.loads(manifest.read_text(encoding="utf-8"))["header"]
                by_id[(header["uuid"], tuple(header["version"]))] = manifest.parent
            for link in links:
                pack = by_id[(link["pack_id"], tuple(link["version"]))]
                for file in sorted(pack.rglob("*")):
                    if file.is_file():
                        archive.write(file, file.relative_to(server_dir))
    print(f"MUSHROOM_EXPEDITION_CLIENT_WORLD {path}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server_zip", type=Path)
    parser.add_argument("addon", type=Path)
    parser.add_argument("--upgrade-from", type=Path)
    parser.add_argument("--with-addon", action="append", type=Path, default=[],
                        help="keep another .mcaddon active during this test; repeat to add more")
    parser.add_argument("--verify-care-persistence", action="store_true")
    parser.add_argument("--verify-parity", action="store_true", help="check grass fetch and ordinary food against Java")
    parser.add_argument("--verify-fetch", action="store_true", help="run an opt-in simulated-player fetch test")
    parser.add_argument(
        "--verify-adoption", action="store_true",
        help="verify simulated players' sleep adoption, reunion, and replacement after a confirmed death",
    )
    parser.add_argument("--export-client-adoption", type=Path,
                        help="write a disposable .mcworld for local retail-client sleep adoption, feeding and reopen")
    parser.add_argument("--verify-egg-adoption", action="store_true", help="check repeated Creative and Survival egg use")
    parser.add_argument("--verify-stay-walk", action="store_true", help="check open and closed daycare exits and tethering")
    parser.add_argument("--verify-expedition-travel", action="store_true", help="check same-dog dimension travel and sitting")
    parser.add_argument("--verify-expedition-vest", action="store_true", help="check vest ownership, protection and saved wear")
    parser.add_argument("--verify-expedition-camp", action="store_true", help="check marking a safe camp and saved ownership")
    parser.add_argument("--export-client-camp", type=Path,
                        help="write a local retail-client .mcworld for Camp Mat placement, cue, pressure and recall")
    parser.add_argument("--verify-expedition-iron-portal", action="store_true",
                        help="check quarry stair ascent, two-wide water causeway, and Nether portal staging with Mushroom")
    parser.add_argument("--export-client-iron-portal", type=Path,
                        help="write a local retail-client .mcworld starting with earned iron kit before the portal crossing")
    parser.add_argument("--export-client-sitting-portal", type=Path,
                        help="write a local retail-client .mcworld for sitting through a portal crossing and reopen")
    parser.add_argument("--export-client-minecart", type=Path,
                        help="write a local retail-client .mcworld for owner minecart dismount in Follow and Stay")
    parser.add_argument("--verify-expedition-trail", action="store_true", help="check narrow crossings and unsupported trails")
    parser.add_argument("--verify-expedition-dragon", action="store_true", help="check escape from a vanilla dragon's breath")
    parser.add_argument("--verify-expedition-victory", action="store_true",
                        help="stage the final hit and check the native exit opens with the original dog alive")
    parser.add_argument("--export-expedition-client-exit", type=Path,
                        help="also stage victory and write a disposable .mcworld for the native client exit check")
    parser.add_argument("--export-expedition-client-lead", type=Path,
                        help="write a disposable .mcworld that verifies lead handoff and reopen with two real clients")
    parser.add_argument("--export-expedition-client-controls", type=Path,
                        help="write a disposable .mcworld for independent Survival input and observations")
    parser.add_argument("--export-switch-field-guide", type=Path,
                        help="write a disposable .mcworld to test Field Guide use on a rendered Switch")
    parser.add_argument("--export-client-squirrel", type=Path,
                        help="write a disposable .mcworld for a rendered squirrel ascent and descent")
    parser.add_argument("--verify-woodland", action="store_true", help="check squirrel chase, safety and native follow")
    parser.add_argument("--verify-flight", action="store_true", help="run an opt-in simulated-player Creative flight test")
    parser.add_argument("--verify-boat", action="store_true", help="check boarding, dry sitting, and return to a dock")
    parser.add_argument("--play-seconds", type=int, help="run seeded simulated-player gameplay for at least this many seconds")
    parser.add_argument("--play-seed", type=int, default=119, help="seed for the gameplay action order and variants")
    parser.add_argument("--play-case", choices=AUTOPLAY_CASES, help="replay one gameplay case")
    parser.add_argument("--failure-evidence", type=Path,
                        help="write a ZIP of the temporary world and active packs if the run fails")
    args = parser.parse_args()
    if args.failure_evidence and args.failure_evidence.exists():
        parser.error("--failure-evidence must name a new path")
    if args.export_expedition_client_exit and (
        args.export_expedition_client_exit.suffix != ".mcworld" or args.export_expedition_client_exit.exists()
    ):
        parser.error("--export-expedition-client-exit must name a new .mcworld path")
    if args.play_seconds is not None and args.play_seconds <= 0:
        parser.error("--play-seconds must be positive")
    if args.play_case and args.play_seconds is None:
        parser.error("--play-case requires --play-seconds")
    if args.export_expedition_client_lead and args.export_switch_field_guide:
        parser.error("Export one client fixture per run")
    client_exports = (
        (args.export_client_adoption, "--export-client-adoption", "Mushroom Sleep Adoption QA",
         "73ba10f8-b10a-4914-b77c-f4587cbe3452", "aa77dc94-87dd-4059-b216-d2388eb22513",
         CLIENT_ADOPTION_SOURCE, "MUSHROOM_CLIENT_ADOPTION_WORLD_READY", False),
        (args.export_client_camp, "--export-client-camp", "Mushroom Camp Mat QA",
         "80a1ef47-c94c-4a3d-aea1-b22343eef877", "a1d2c644-da09-47b2-87f9-c1b029cff951",
         CLIENT_CAMP_SOURCE, "MUSHROOM_CLIENT_CAMP_WORLD_READY", False),
        (args.export_client_iron_portal, "--export-client-iron-portal", "Mushroom Iron Portal QA",
         "91b2ef47-c94c-4a3d-aea1-b22343eef888", "b2e3c644-da09-47b2-87f9-c1b029cff962",
         CLIENT_IRON_PORTAL_SOURCE, "MUSHROOM_CLIENT_IRON_PORTAL_WORLD_READY", False),
        (args.export_client_sitting_portal, "--export-client-sitting-portal", "Mushroom Sitting Portal QA",
         "d7c44b86-23bf-49f5-9c22-5b5a05d9e994", "0600fdd6-a75a-40ae-b910-4e91a49e7dff",
         CLIENT_SITTING_PORTAL_SOURCE, "MUSHROOM_CLIENT_SITTING_PORTAL_READY", False),
        (args.export_client_minecart, "--export-client-minecart", "Mushroom Cart Orders",
         "ae76fb88-0abf-4d87-a939-07d89047bdbc", "8beda070-441d-4238-9f44-219ef6ad8d92",
         CLIENT_MINECART_SOURCE, "MUSHROOM_CLIENT_MINECART_WORLD_READY", False),
        (args.export_expedition_client_lead, "--export-expedition-client-lead", "Mushroom Lead Handoff QA",
         "5fb1e147-df0b-4c5a-b6fe-d08c24e9ebd8", "cbe13d71-4c82-45cf-9812-7253b8ddccd3",
         EXPEDITION_LEAD_SOURCE, "MUSHROOM_LEAD_CLIENT_WORLD_READY", True),
        (args.export_expedition_client_controls, "--export-expedition-client-controls", "Mushroom Fleet Controls QA",
         "07d5540a-720d-4ccc-aa24-cc13c4ce99a1", "32e77e0d-eb6c-49da-933f-962129049b0b",
         EXPEDITION_CONTROLS_SOURCE, "MUSHROOM_FLEET_CONTROLS_WORLD_READY", True),
        (args.export_switch_field_guide, "--export-switch-field-guide", "Mushroom Switch Guide QA",
         "1aae7497-1082-4db4-aa03-8ce963df76c3", "a0ad85df-2cbe-4ca5-ba88-8bb2564e7f36",
         SWITCH_GUIDE_SOURCE, "MUSHROOM_SWITCH_GUIDE_WORLD_READY", True),
        (args.export_client_squirrel, "--export-client-squirrel", "Mushroom Squirrel Tree QA",
         "4c4fa390-8c4f-4e95-9383-dd7846ad2e7f", "df6c4a4f-efda-481a-8652-802d3faf2068",
         SQUIRREL_CLIENT_SOURCE, "MUSHROOM_SQUIRREL_CLIENT_WORLD_READY", False),
    )
    if args.export_expedition_client_controls and (
        args.export_expedition_client_exit or sum(entry[0] is not None for entry in client_exports) > 1
    ):
        parser.error("Export one client fixture per run")
    for path, option, name, probe_id, script_id, source, ready, local_multiplayer in client_exports:
        if path is None:
            continue
        if path.suffix != ".mcworld" or path.exists():
            parser.error(f"{option} must name a new .mcworld path")
        world = replace(WORLD, name=name, probe_id=probe_id, script_id=script_id)
        with disposable_run(args.failure_evidence, world) as server_dir:
            prepare_server(args.server_zip, server_dir, world)
            observes_survival = source in (EXPEDITION_LEAD_SOURCE, EXPEDITION_CONTROLS_SOURCE)
            support_scripts = (source.with_name("survival-observer.js"),) if observes_survival else ()
            install_probe(server_dir, world, source, support_scripts=support_scripts)
            install_addon(args.addon, server_dir, world)
            if local_multiplayer:
                install_companion_addons(args.with_addon, server_dir, world)
            exercise_world(server_dir, ready)
            export_expedition_client_world(server_dir, world, path, local_multiplayer=local_multiplayer)
        return
    with disposable_run(args.failure_evidence) as server_dir:
        prepare_server(args.server_zip, server_dir, WORLD)
        if args.play_seconds:
            with (server_dir / "server.properties").open("a", encoding="utf-8") as settings:
                settings.write(f"level-seed={args.play_seed}\n")
            print("MUSHROOM_PLAY_BUILD " + json.dumps({
                "archive": args.addon.name,
                "sha256": hashlib.sha256(args.addon.read_bytes()).hexdigest(),
                "server": args.server_zip.name,
                "serverSha256": hashlib.sha256(args.server_zip.read_bytes()).hexdigest(),
                "fixtures": {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                             for path in ([AUTOPLAY_SOURCE, DAYCARE_SOURCE] if args.play_case == "daycare"
                                          else [AUTOPLAY_SOURCE])},
                "seed": args.play_seed, "seconds": args.play_seconds, "case": args.play_case,
            }), flush=True)
        install_probe(server_dir, WORLD, PROBE_SOURCE)
        install_addon(args.upgrade_from or args.addon, server_dir, WORLD)
        install_companion_addons(args.with_addon, server_dir, WORLD)
        exercise_world(server_dir, "MUSHROOM_TEST_SPAWNED")
        if args.upgrade_from:
            install_addon(args.addon, server_dir, WORLD)
        exercise_world(server_dir, "MUSHROOM_TEST_REOPENED")
        if args.verify_care_persistence:
            exercise_world(server_dir, "MUSHROOM_TEST_CARE_PERSISTED")
        if any((args.verify_fetch, args.verify_adoption, args.verify_egg_adoption,
                args.verify_stay_walk, args.verify_expedition_travel, args.verify_expedition_vest,
                args.verify_expedition_camp, args.verify_expedition_iron_portal,
                args.verify_expedition_trail, args.verify_expedition_dragon,
                args.verify_flight, args.verify_boat, args.verify_woodland,
                args.verify_parity, args.play_seconds)):
            probe = enable_beta_test_apis(server_dir, WORLD)
            if args.verify_parity or args.verify_fetch:
                examples = json.dumps(json.loads(FOOD_CASES.read_text(encoding="utf-8")))
                probe.write_text(PARITY_SOURCE.read_text(encoding="utf-8")
                                 + f"\nconst FOOD_EXAMPLES = {examples};\n", encoding="utf-8")
                exercise_world(server_dir, "MUSHROOM_PARITY_PASS", timeout=90)
            if args.verify_fetch:
                examples = json.dumps(json.loads(TREAT_CASES.read_text(encoding="utf-8")))
                with install_probe_in_behavior_pack(server_dir, probe, PLAYER_PROBE_SOURCE) as fetch_probe:
                    with fetch_probe.open("a", encoding="utf-8") as output:
                        output.write(f"\nconst TREAT_EXAMPLES = {examples};\n")
                    exercise_world(server_dir, "MUSHROOM_SIM_PASS", timeout=180)
                    exercise_world(server_dir, "MUSHROOM_SIM_CARGO_SAVED")
            if args.verify_adoption:
                shutil.copyfile(ADOPTION_PROBE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_BEDROCK_WAKE_REPLACEMENT_PASS")
            if args.verify_egg_adoption:
                shutil.copyfile(EGG_PROBE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EGG_PASS")
            if args.verify_stay_walk:
                shutil.copyfile(STAY_PROBE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_STAY_WALK_PASS")
                exercise_world(server_dir, "MUSHROOM_CARRY_REOPENED")
            if args.verify_expedition_travel:
                shutil.copyfile(EXPEDITION_TRAVEL_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_TRAVEL_PASS")
                shutil.copyfile(EXPEDITION_PORTAL_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_NATIVE_NETHER_PASS")
                shutil.copyfile(EXPEDITION_BANK_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_BANK_PASS")
            if args.verify_expedition_vest:
                with install_probe_in_behavior_pack(server_dir, probe, EXPEDITION_VEST_SOURCE):
                    exercise_world(server_dir, "MUSHROOM_EXPEDITION_VEST_PASS")
                    exercise_world(server_dir, "MUSHROOM_EXPEDITION_VEST_REOPENED")
            if args.verify_expedition_camp:
                with install_probe_in_behavior_pack(server_dir, probe, EXPEDITION_CAMP_SOURCE):
                    exercise_world(server_dir, "MUSHROOM_EXPEDITION_CAMP_PASS")
                    exercise_world(server_dir, "MUSHROOM_EXPEDITION_CAMP_REOPENED")
            if args.verify_expedition_iron_portal:
                shutil.copyfile(EXPEDITION_IRON_PORTAL_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_IRON_NETHER_CROSSING_PASS", timeout=120)
            if args.verify_expedition_trail:
                shutil.copyfile(EXPEDITION_TRAIL_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_TRAIL_PASS")
                shutil.copyfile(EXPEDITION_SHOULDER_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_TRAIL_SHOULDER_PASS")
                shutil.copyfile(EXPEDITION_EASTBOUND_EDGE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EASTBOUND_WATER_EDGE_PASS")
            if args.verify_expedition_dragon:
                shutil.copyfile(EXPEDITION_DRAGON_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_EXPEDITION_DRAGON_CLOUD_RETREAT", timeout=135)
            if args.verify_flight:
                shutil.copyfile(FLIGHT_PROBE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_FLIGHT_PASS")
            if args.verify_boat or args.verify_expedition_travel:
                shutil.copyfile(BOAT_PROBE_SOURCE, probe)
                exercise_world(server_dir, "MUSHROOM_BOAT_PASS")
            if args.verify_expedition_travel:
                with install_probe_in_behavior_pack(server_dir, probe, MINECART_PROBE_SOURCE):
                    exercise_world(server_dir, "MUSHROOM_MINECART_PASS")
            if args.play_seconds:
                shutil.copyfile(AUTOPLAY_SOURCE, probe.with_name(AUTOPLAY_SOURCE.name))
                if args.play_case == "daycare":
                    shutil.copyfile(DAYCARE_SOURCE, probe.with_name(DAYCARE_SOURCE.name))
                    script = f'import {{ startDaycare }} from "./{DAYCARE_SOURCE.name}";\n'
                    script += f"startDaycare({args.play_seconds}, {args.play_seed});\n"
                else:
                    script = f'import {{ startAutoplay }} from "./{AUTOPLAY_SOURCE.name}";\n'
                    script += f"startAutoplay({args.play_seconds}, {args.play_seed}, {json.dumps(args.play_case)});\n"
                probe.write_text(script, encoding="utf-8")
                exercise_world(server_dir, "MUSHROOM_PLAY_PASS", play_seconds=args.play_seconds)
            if args.verify_woodland:
                with install_probe_in_behavior_pack(server_dir, probe, WOODLAND_PROBE_SOURCE):
                    exercise_world(server_dir, "MUSHROOM_WOODLAND_PASS", timeout=100)
                    exercise_world(server_dir, "MUSHROOM_WOODLAND_REOPENED", timeout=60)
        print("Mushroom spawned and remained in the world after a server restart.")
    if args.verify_expedition_victory or args.export_expedition_client_exit:
        # A prior probe may already have started or changed the End fight.
        world = WORLD
        if args.export_expedition_client_exit:
            world = replace(
                WORLD, name="Mushroom Expedition Client QA",
                probe_id="8ebaddd4-ab12-4bea-bc61-422d31080d50",
                script_id="d28d07d1-0e9b-486b-9322-0cbc12af82ff",
            )
        with disposable_run(args.failure_evidence, world) as server_dir:
            prepare_server(args.server_zip, server_dir, world)
            if args.export_expedition_client_exit:
                # The client probe starts beside the fountain on this fixture seed.
                with (server_dir / "server.properties").open("a", encoding="utf-8") as settings:
                    settings.write("level-seed=158\n")
            install_probe(server_dir, world, PROBE_SOURCE)
            install_addon(args.addon, server_dir, world)
            install_companion_addons(args.with_addon, server_dir, world)
            exercise_world(server_dir, "MUSHROOM_TEST_SPAWNED")
            manifest = server_dir / "behavior_packs" / FIXTURE_FOLDER / "manifest.json"
            stable_manifest = manifest.read_bytes()
            probe = enable_beta_test_apis(server_dir, world)
            shutil.copyfile(EXPEDITION_VICTORY_SOURCE, probe)
            exercise_world(server_dir, "MUSHROOM_EXPEDITION_NATIVE_DRAGON_VICTORY")
            if args.export_expedition_client_exit:
                shutil.copyfile(EXPEDITION_EXIT_SOURCE, probe)
                manifest.write_bytes(stable_manifest)
                export_expedition_client_world(server_dir, world, args.export_expedition_client_exit)


if __name__ == "__main__":
    main()
