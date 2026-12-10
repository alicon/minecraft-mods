#!/usr/bin/python3
"""Autonomous parallel QA pool supervisor with cross-machine Frontier Checkpoint Ratcheting."""
import base64
from contextlib import suppress
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import struct
import subprocess
import time
import zipfile

from mac_disk import MAC_DISK_CEILING_PERCENT, mac_disk_has_room
from linux_benchmark import LinuxBenchmark
import mac_side_trips
from windows_ssh import (benchmark_occupancy_script, legacy_reaper_script, powershell_stdin,
                         session_reaper_script, shared_connection)

QA_HOME = Path.home() / "Library/Application Support/MushroomQA"
BEAST_DIR = QA_HOME / "dads-beast"
MULTIVERSE_DIR = QA_HOME / "multiverse"
MAC_RUNTIME = QA_HOME / "mac-runtime"
MAC_POOL_ROOT = Path("/private/tmp")
CONFIG_PATH = BEAST_DIR / "pool-config.json"
STATE_PATH = BEAST_DIR / "pool-state.json"
HISTORY_PATH = BEAST_DIR / "ratchet-ledger.json"
LOCK_PATH = BEAST_DIR / "pool-supervisor.lock"
LOG_DIR = BEAST_DIR / "pool-logs"
SSH_HELPER = BEAST_DIR / "windows-qa-ssh.py"
WIN_CHECKPOINT = QA_HOME / "hourly-review/windows-checkpoint.json"

MILESTONE_RANKS = {
    "stone": 10,
    "iron": 20,
    "iron-home": 25,
    "iron-pickaxe": 28,
    "filled-bucket": 30,
    "portal-casting": 32,
    "portal-site": 35,
    "nether": 40,
    "nether-returned": 50,
    "gather-eyes": 60,
    "arm-for-end": 70,
    "follow-eyes": 80,
    "descend-stronghold": 90,
    "cross-end": 100,
    "end-surface": 110,
    "end-crystals": 120,
}


FRONTIER_MIN_RANK = MILESTONE_RANKS["iron-pickaxe"]
TERRAIN_STALL_LIMIT = 6

def benchmark_slots(cfg, host):
    value = (cfg.get("bench_slots") or {}).get(host, 0)
    if type(value) is not int or value < 0:
        raise ValueError(f"bench_slots.{host} must be a nonnegative integer")
    return value


def windows_available_gib(observation):
    return observation.get("available_gib", observation.get("free_gib", 0))


def recorded_java_pin(qa_home, config, host):
    rollout = config.get("fleet_campaign_rollout")
    lane = rollout.get(host) if isinstance(rollout, dict) else None
    pin = (lane.get("exact_revision") or lane.get("revision")) if isinstance(lane, dict) else None
    if not pin:
        path = qa_home / "releases" / f"production-{host}-java.json"
        try:
            receipt = json.loads(path.read_text(encoding="utf-8"))
            pin = receipt.get("revision") if isinstance(receipt, dict) else None
        except FileNotFoundError:
            pass
    if not isinstance(pin, str) or not re.fullmatch(r"[a-f0-9]{7,40}", pin):
        raise ValueError(f"Could not identify the current {host} Java production pin")
    return pin


def benchmark_host_receipts(path, revision):
    document = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(document, dict) or document.get("candidate") != revision:
        raise ValueError("The benchmark gate contains a different candidate.")
    if document.get("version") == 1:
        return {document.get("host"): document} if document.get("host") in ("mac", "windows", "linux") else {}
    hosts = document.get("hosts")
    if document.get("version") != 2 or not isinstance(hosts, dict) or any(
            host not in ("mac", "windows", "linux") or not isinstance(receipt, dict)
            or receipt.get("version") != 1 or receipt.get("candidate") != revision
            or receipt.get("host") != host for host, receipt in hosts.items()):
        raise ValueError("The benchmark gate has invalid host receipts.")
    return hosts


ROSTER_NAME = re.compile(r"roster(?:-[a-f0-9]{16})?\.json\Z")


def prepared_roster_version(ladder_root):
    return max((int(file.parent.name[1:]) for file in ladder_root.glob("v*/roster*.json")
                if ROSTER_NAME.fullmatch(file.name) and re.fullmatch(r"v[1-9][0-9]*", file.parent.name)),
               default=0)


def require_benchmark_pass(qa_home, revision, *, host, base=None, frozen_roster=False):
    if not re.fullmatch(r"[a-f0-9]{40}", revision or ""):
        raise RuntimeError("Benchmark promotion requires the candidate's full commit SHA.")
    path = qa_home / "bench" / "gates" / f"{revision}.json"
    try:
        receipt = benchmark_host_receipts(path, revision).get(host)
    except FileNotFoundError:
        raise RuntimeError(f"No benchmark PASS for {revision}: {path}") from None
    except (OSError, ValueError) as error:
        raise RuntimeError(f"Could not read the benchmark gate for {revision}: {path}") from error
    if (receipt is None or receipt.get("verdict") != "PASS"
            or not re.fullmatch(r"[a-f0-9]{40}", str(receipt.get("base", "")))):
        raise RuntimeError(f"Benchmark gate did not grant PASS for {revision} on {host}: {path}")
    if base is not None and receipt["base"] != base:
        raise RuntimeError(f"Benchmark PASS for {revision} compared a different production pin: {path}")
    roster = qa_home / "bench" / "held-out" / host / "roster.json"
    paths = receipt.get("changed_paths", [])
    exempt = receipt.get("scope") == [] and (
        (receipt.get("reason") == "no measurable effect"
         and all(name.startswith("docs/") and name.endswith(".md") for name in paths))
        or (receipt.get("reason") == "emergency infrastructure override" and receipt.get("override")))
    ladder_root = qa_home / "bench" / "ladders" / host
    installed = prepared_roster_version(ladder_root)
    prepared = receipt.get("prepared_ladder")
    if prepared is not None and not isinstance(prepared, dict):
        raise RuntimeError("The prepared gate has an invalid roster identity.")
    if (base is not None and installed >= 2 and not exempt and not frozen_roster
            and (prepared or {}).get("version") != installed):
        raise RuntimeError("A new promotion requires the current prepared rung gate.")
    if prepared is not None:
        version = prepared.get("version")
        if type(version) is not int or version < 3:
            raise RuntimeError("The prepared gate has an invalid roster version.")
        manifest = prepared.get("manifest", "roster.json")
        if not isinstance(manifest, str) or not ROSTER_NAME.fullmatch(manifest):
            raise RuntimeError("The prepared gate has an invalid roster name.")
        public = ladder_root / f"v{version}" / manifest
        body = public.read_bytes() if public.is_file() else b""
        scope = set(receipt.get("scope") or ())
        if (not body or hashlib.sha256(body).hexdigest() != prepared.get("sha256")
                or not receipt.get("full_suite") or not scope
                or scope != set(receipt.get("measured_scope") or ())
                or scope != set(json.loads(body).get("rungs") or ())):
            raise RuntimeError("The prepared gate needs the complete current public comparison.")
        roster = roster.parent / f"prepared-v{version}" / manifest
    if prepared or (base is not None and (roster.parent.exists() or roster.parent.is_symlink())):
        if not exempt:
            cohort = receipt.get("held_out", {})
            identity = receipt.get("held_out_roster", {})
            scope = receipt.get("scope") or []
            if (roster.parent.is_symlink() or roster.parent.parent.is_symlink()
                    or not roster.is_file() or roster.is_symlink()
                    or roster.parent.stat().st_mode & 0o077 or roster.stat().st_mode & 0o077
                    or not scope or cohort.get("verdict") != "PASS"
                    or set(cohort.get("segments", ())) != set(scope) or receipt.get("overfit_suspect") != []
                    or identity.get("sha256") != hashlib.sha256(roster.read_bytes()).hexdigest()):
                raise RuntimeError(f"Benchmark PASS for {revision} lacks the current held-out comparison: {path}")
    return receipt


def campaign_commit(host, revision):
    if host == "mac" and re.fullmatch(r"[a-f0-9]{7,12}", revision):
        with zipfile.ZipFile(MAC_RUNTIME / f"expedition-{revision}.zip") as source:
            exact = source.comment.decode("ascii")
        if not re.fullmatch(r"[a-f0-9]{40}", exact) or not exact.startswith(revision):
            raise RuntimeError(f"Mac archive does not identify the selected revision {revision}.")
        return exact
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise RuntimeError(f"The {host} campaign revision must identify an exact commit.")
    return revision


def campaign_gate_error(host, revision, config):
    if not revision:
        return None
    try:
        full = campaign_commit(host, revision)
        current = campaign_commit(host, recorded_java_pin(QA_HOME, config, host))
        # The active pin keeps its original promotion receipt. A new revision
        # needs a comparison against the current pin before it can take over.
        require_benchmark_pass(QA_HOME, full, host=host, base=current if full != current else None)
    except (OSError, RuntimeError, ValueError, zipfile.BadZipFile) as error:
        return str(error)
    return None


def load_config():
    defaults = {
        "enabled": True,
        "windows_target_active": 7,
        "windows_max_starting": 2,
        "windows_max_launches_per_tick": 2,
        "windows_min_free_gib": 6.5,
        "windows_min_commit_headroom_gib": 3.2,
        "ratchet_slots": 5,
        "mac_target_active": 2,
        "mac_ratchet_slots": 2,
        "mac_max_starting": 2,
        "mac_max_launches_per_tick": 2,
        "mac_min_avail_gib": 5.5,
        "stale_hold_minutes": 5,
        "max_promotions_per_checkpoint": 8,
        "protected_substrings": ["27993"],
    }
    with suppress(OSError, ValueError):
        defaults.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
    return defaults


def load_ledger():
    with suppress(OSError, ValueError):
        data = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    return {"promotions": {}, "fresh_counter": 0}


def save_ledger(ledger):
    tmp = HISTORY_PATH.with_suffix(".json.pending")
    tmp.write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    tmp.replace(HISTORY_PATH)


def milestone_for_campaign(c):
    phase = str(c.get("phase") or "")
    if c.get("portalCasting") and phase == "iron":
        return "portal-casting"
    if phase == "iron" and c.get("hasWaterBucket") and c.get("earnedIronPickaxe"):
        return "filled-bucket"
    if phase == "iron" and c.get("earnedIronPickaxe") is True:
        return "iron-pickaxe"
    if phase == "iron" and c.get("firstIronHome") is True:
        return "iron-home"
    return phase


def checkpoint_milestone(manifest):
    campaign = manifest.get("campaign") or {}
    item_ids = {slot.get("id") for slot in (manifest.get("inventory") or {}).get("slots", [])
                if isinstance(slot, dict)}
    return milestone_for_campaign({
        "phase": campaign.get("phase"),
        "portalCasting": campaign.get("portalCasting"),
        "firstIronHome": bool(campaign.get("firstIronHome")),
        "earnedIronPickaxe": bool(campaign.get("earnedIronPickaxe")) or "minecraft:iron_pickaxe" in item_ids,
        "hasWaterBucket": bool(campaign.get("hasWaterBucket")) or "minecraft:water_bucket" in item_ids,
    })


def windows_ssh_target():
    env_target = os.environ.get("MUSHROOM_WINDOWS_SSH_TARGET", "").strip()
    if env_target:
        return env_target
    with suppress(OSError, ValueError):
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(cfg, dict) and cfg.get("windows_ssh_target"):
            return str(cfg["windows_ssh_target"]).strip()
    return "dads-beast.local"


def ssh_base_cmd(*, shared=True):
    ssh_dir = Path.home() / ".ssh"
    command = [
        "/usr/bin/ssh", "-i", str(ssh_dir / "id_ed25519_dads_beast"),
        "-o", "HostKeyAlias=dads-beast.local", "-o", "IdentitiesOnly=yes",
        "-o", f"UserKnownHostsFile={ssh_dir / 'known_hosts_dads_beast'}",
        "-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=8",
        windows_ssh_target(),
    ]
    return shared_connection(command) if shared else command


def is_pid_alive(pid):
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def mac_runner_is_live(work):
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        pid = int((work / "runner.pid").read_text(encoding="utf-8").strip())
        if not is_pid_alive(pid):
            return False
        command = subprocess.check_output(
            ["/bin/ps", "-ww", "-p", str(pid), "-o", "command="], text=True, timeout=2,
        )
        if not re.match(
            r"(?:/bin/sh scripts/run-mushroom-java-survival\.sh|"
            r"/[^\n]*/node tools/playtest-harness/src/expedition-recovery\.mjs)(?:\s|$)",
            command.strip(),
        ):
            return False
        cwd = subprocess.check_output(
            ["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"], text=True, timeout=2,
        )
        return any(line.startswith("n") and Path(line[1:]).resolve() == work.resolve()
                   for line in cwd.splitlines())
    return False


def is_local_port_listening(port):
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout=0.15):
            return True
    except OSError:
        return False


def mac_available_memory_gib():
    avail_gib = 0.0
    with suppress(OSError, subprocess.SubprocessError, ValueError):
        vm_out = subprocess.check_output(["/usr/bin/vm_stat"], text=True, timeout=4)
        m_ps = re.search(r"page size of (\d+) bytes", vm_out)
        page_size = int(m_ps.group(1)) if m_ps else 16384
        pages = {}
        for line in vm_out.splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                v_clean = re.sub(r"[^\d]", "", v)
                if v_clean:
                    pages[k.strip()] = int(v_clean)
        reclaimable = (
            pages.get("Pages free", 0)
            + pages.get("Pages speculative", 0)
            + pages.get("Pages inactive", 0)
            + pages.get("Pages purgeable", 0)
        )
        avail_gib = round((reclaimable * page_size) / (1024 ** 3), 2)
    p_out = subprocess.check_output(
        ["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"], text=True, timeout=4
    ).strip()
    pressure = int(p_out)
    return avail_gib, pressure


def mac_java_process_rows():
    java = subprocess.run(["/usr/bin/pgrep", "-x", "java"], text=True, capture_output=True, timeout=5)
    if java.returncode == 1:
        return []
    java.check_returncode()
    pids = ",".join(java.stdout.split())
    details = subprocess.run(["/bin/ps", "-ww", "-p", pids, "-o", "pid=,state=,command="],
                             text=True, capture_output=True, timeout=5)
    if details.returncode == 1 and not details.stdout.strip() and not details.stderr.strip():
        return []
    details.check_returncode()
    return details.stdout.splitlines()


MAC_BENCH_CLIENT_LOCK = ".mushroom-bench-client.lock"


def mac_bench_client_active(source):
    # Custom replays and release smokes can use arbitrary source directory names.
    try:
        with (source / MAC_BENCH_CLIENT_LOCK).open("r") as handle:
            fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        pass
    return (source.name.startswith("mushroom-bench-") or
            (source.name in {"standard", "assisted"} and source.parent.name.startswith("mushroom-bench-")))


def inspect_and_reap_mac(cfg):
    protected = tuple(cfg.get("protected_substrings") or ())
    stale_sec = float(cfg.get("stale_hold_minutes", 5)) * 60
    pool_root = MAC_POOL_ROOT.resolve()
    reaped = []
    live_java_roots = set()
    processes = mac_java_process_rows()

    with suppress(OSError, subprocess.SubprocessError):
        for line in processes:
            parts = line.strip().split(None, 2)
            if len(parts) < 3:
                continue
            pid_s, state, cmd = parts
            if "-Dmushroom.expedition.survivalTest=true" not in cmd or "/bin/java" not in cmd:
                continue
            m = re.search(r"-Dfabric\.dli\.config=(.+?)/\.gradle/loom-cache/", cmd)
            if not m:
                continue
            # Loom's dev launch injector encodes spaces as @@0020 in JVM arguments.
            source = re.sub(r"@@([0-9a-fA-F]{1,4})", lambda match: chr(int(match[1], 16)), m[1])
            root = Path(source).resolve()
            live_java_roots.add(root)
            if (root.parent != pool_root or not re.fullmatch(r"mushroom-pool-[0-9a-f]{7,40}-client-\d+", root.name)
                    or any(tok in str(root) for tok in protected)):
                continue
            rep_dir = root / "build/playtest-reports"
            if not rep_dir.is_dir():
                continue
            candidates = [
                p for p in rep_dir.iterdir()
                if p.name.startswith("expedition-survival.") and p.name != "expedition-survival.promoted"
                and ((p / "start").is_file() or (p / "status").is_file())
            ]
            if not candidates:
                continue
            report = max(candidates, key=lambda p: ((p / "start") if (p / "start").is_file() else (p / "status")).stat().st_mtime_ns)
            status_file = report / "status"
            if not status_file.is_file() or (report / "keep-held").is_file():
                continue
            status_val = status_file.read_text(errors="replace").strip().lower()
            last_mod = status_file.stat().st_mtime
            actions = report / "actions.jsonl"
            if actions.is_file():
                last_mod = max(last_mod, actions.stat().st_mtime)
            age = time.time() - last_mod
            should_reap = (
                (status_val in {"finished", "failed", "stopped", "error"} and age > 120)
                or (status_val == "held" and age > stale_sec)
            )
            if not should_reap:
                continue
            save_src = root / "mods/mushroom-the-yorkie/build/run/clientGameTest/saves/Codex Expedition Survival"
            save_dst = report / "saved-world"
            if (save_src / "level.dat").is_file() and not (save_dst / "level.dat").is_file():
                pending = report / "saved-world.pool-pending"
                shutil.rmtree(pending, ignore_errors=True)
                shutil.copytree(save_src, pending, ignore=shutil.ignore_patterns("session.lock"))
                if (pending / "level.dat").is_file():
                    pending.rename(save_dst)
            if status_val == "held":
                (report / "retired-for-capacity").write_text(
                    f"Auto-retired stale held Mac client after {int(age // 60)}m idle.\n", encoding="utf-8"
                )
                tmp = report / "status.pool-pending"
                tmp.write_text("stopped", encoding="utf-8")
                tmp.replace(status_file)
            pid = int(pid_s)
            if state.startswith("T"):
                with suppress(OSError):
                    os.kill(pid, signal.SIGCONT)
            reaped.append({"pid": pid, "run": report.name, "prior_status": status_val})
            live_java_roots.discard(root)
        if reaped:
            time.sleep(3)
            for item in reaped:
                with suppress(OSError):
                    os.kill(item["pid"], signal.SIGTERM)

    active = 0
    starting = 0
    held = 0
    pool_held = 0
    ratchet_live = 0
    frontier_live = 0
    used_ports = set()
    now = time.time()

    def promoted_is_frontier(rep_dir):
        for cp in rep_dir.glob("promoted-seed/campaign-checkpoint-*/restore.json"):
            with suppress(OSError, ValueError):
                ms = checkpoint_milestone(json.loads(cp.read_text(encoding="utf-8")))
                if MILESTONE_RANKS.get(ms, 0) >= FRONTIER_MIN_RANK:
                    return True
        return False

    for item in MAC_POOL_ROOT.glob("mushroom-pool-*-client-*"):
        clean = re.sub(r"\.pending$", "", item.name)
        m = re.match(r"^mushroom-pool-([0-9a-f]{7,40})-client-(\d+)$", clean)
        if not m:
            continue
        port = int(m.group(2))
        used_ports.add(port)
        if item.name.endswith(".pending"):
            with suppress(OSError):
                if now - item.stat().st_mtime < 900:
                    starting += 1
            continue

        resolved_item = item.resolve()
        pid_file = item / "runner.pid"
        runner_alive = mac_runner_is_live(item)
        listening = is_local_port_listening(port)
        has_java = resolved_item in live_java_roots
        rep_dir = item / "build/playtest-reports"
        is_promoted = (rep_dir / "promoted-seed").is_dir() or (rep_dir / "expedition-survival.promoted").is_dir()
        is_frontier = is_promoted and promoted_is_frontier(rep_dir)

        reports = []
        if rep_dir.is_dir():
            reports = [
                p for p in rep_dir.iterdir()
                if p.is_dir() and p.name.startswith("expedition-survival.") and p.name != "expedition-survival.promoted"
            ]
        if not reports:
            if runner_alive or has_java:
                starting += 1
                if is_promoted:
                    ratchet_live += 1
                    if is_frontier:
                        frontier_live += 1
            continue

        report = max(reports, key=lambda p: p.stat().st_mtime_ns)
        st_path = report / "status"
        st = st_path.read_text(errors="replace").strip().lower() if st_path.is_file() else "starting"

        if st in {"failed", "finished", "stopped", "error", "launch_failed"}:
            # If runner_alive is still true, expedition-recovery.mjs is actively rewinding to the next attempt!
            if runner_alive:
                starting += 1
                if is_promoted or (report / "restored-checkpoint.json").is_file():
                    ratchet_live += 1
                    if is_frontier:
                        frontier_live += 1
            continue

        if (listening or has_java) and st == "held":
            held += 1
            if not (report / "keep-held").is_file():
                pool_held += 1
        elif (listening or has_java) and st in {"ready", "resuming"}:
            active += 1
            if is_promoted or (report / "restored-checkpoint.json").is_file():
                ratchet_live += 1
                if is_frontier:
                    frontier_live += 1
        elif runner_alive or has_java or (not pid_file.is_file() and now - report.stat().st_mtime < 840):
            starting += 1
            if is_promoted or (report / "restored-checkpoint.json").is_file():
                ratchet_live += 1
                if is_frontier:
                    frontier_live += 1

    # Independent Java runs consume host capacity without owning a pool slot.
    external_active = sum(root.parent != pool_root or not re.fullmatch(
        r"mushroom-pool-[0-9a-f]{7,40}-client-\d+", root.name) for root in live_java_roots)

    bench_active = sum(mac_bench_client_active(root) for root in live_java_roots)

    # Scan Mac checkpoints
    cp_manifests = list((MAC_RUNTIME / "seed-checkpoints").glob("campaign-checkpoint-*/restore.json"))
    cp_manifests.extend(MAC_POOL_ROOT.glob("mushroom-pool-*-client-*/build/playtest-reports/expedition-survival.*/campaign-checkpoint-*/restore.json"))
    checkpoints = []
    for cp in cp_manifests:
        if "promoted-seed" in cp.parts or "expedition-survival.promoted" in cp.parts:
            continue
        cp_dir = cp.parent
        if not (cp_dir / "world/level.dat").is_file():
            continue
        with suppress(OSError, ValueError):
            j = json.loads(cp.read_text(encoding="utf-8"))
            c = j.get("campaign") or {}
            if c.get("stage") == "expedition" and j.get("seed") and j.get("dog"):
                item_ids = {slot.get("id") for slot in (j.get("inventory") or {}).get("slots", [])
                            if isinstance(slot, dict)}
                checkpoints.append({
                    "dir": str(cp_dir.resolve()),
                    "name": cp_dir.name,
                    "seed": str(j["seed"]),
                    "dog": str(j["dog"]),
                    "phase": str(c.get("phase") or ""),
                    "portalCasting": bool(c.get("portalCasting")),
                    "firstIronHome": bool(c.get("firstIronHome")),
                    "earnedIronPickaxe": bool(c.get("earnedIronPickaxe")) or "minecraft:iron_pickaxe" in item_ids,
                    "hasWaterBucket": bool(c.get("hasWaterBucket")) or "minecraft:water_bucket" in item_ids,
                    "retainedBucketKit": bool({"minecraft:water_bucket", "minecraft:bucket"} & item_ids)
                    and bool({"minecraft:stone_pickaxe", "minecraft:iron_pickaxe", "minecraft:diamond_pickaxe",
                              "minecraft:netherite_pickaxe"} & item_ids),
                    "gameTime": int(c.get("gameTime") or 0),
                    "mtime": int(cp.stat().st_mtime),
                })

    zips = sorted(
        [
            p for p in MAC_RUNTIME.glob("expedition-*.zip")
            if p.is_file() and p.stat().st_size > 45_000_000 and re.match(r"^expedition-([0-9a-f]{7,40})\.zip$", p.name)
        ],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    latest_rev = re.match(r"^expedition-([0-9a-f]{7,40})\.zip$", zips[0].name).group(1) if zips else ""
    avail_gib, pressure = mac_available_memory_gib()
    next_port = 29500
    for p in used_ports:
        if 29500 <= p < 29900 and p >= next_port:
            next_port = p + 1

    return {
        "avail_gib": avail_gib,
        "memory_pressure": pressure,
        "latest_revision": latest_rev,
        "active_count": active + external_active,
        "external_active_count": external_active,
        "bench_active_count": bench_active,
        "starting_count": starting,
        "held_count": held,
        "pool_held_count": pool_held,
        "ratchet_live": ratchet_live,
        "frontier_live": frontier_live,
        "next_port": next_port,
        "reaped": reaped,
        "checkpoints": checkpoints,
    }


def inspect_and_reap_windows(cfg):
    stale_min = float(cfg.get("stale_hold_minutes", 5))
    ps = f"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$now = [DateTime]::UtcNow
$tcpListeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalAddress -eq '127.0.0.1')
$listeners = [System.Collections.Generic.HashSet[int]]::new()
foreach ($connection in $tcpListeners) {{
    $null = $listeners.Add([int]$connection.LocalPort)
}}
$procPorts = [System.Collections.Generic.HashSet[int]]::new()
$procStarts = @{{}}
{session_reaper_script()}
$sshSessionReaping = Clear-MushroomQAStaleSshSessions $now
{legacy_reaper_script()}
$reapedSshLoaders = 0
foreach ($proc in (Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='cmd.exe' OR Name='java.exe' OR Name='node.exe'" -ErrorAction SilentlyContinue)) {{
    if (Stop-MushroomQAStaleLoader $proc $now) {{ $reapedSshLoaders += 1; continue }}
    if ($proc.CreationDate) {{ $procStarts[[int]$proc.ProcessId] = $proc.CreationDate.ToUniversalTime() }}
    $cl = [string]$proc.CommandLine
    if ($cl -match 'expedition-[a-fA-F0-9]+-client-(?<p>[0-9]+)' -or $cl -match '-Port\\s+(?<p>[0-9]+)') {{
        $null = $procPorts.Add([int]$Matches.p)
    }}
}}
$usedPorts = [System.Collections.Generic.HashSet[int]]::new($listeners)
foreach ($p in $procPorts) {{ $null = $usedPorts.Add($p) }}
$scheduledPorts = [System.Collections.Generic.HashSet[int]]::new()
$scheduledPortHistory = [System.Collections.Generic.HashSet[int]]::new()
$sideQuestJobs = @{{}}
foreach ($task in (Get-ScheduledTask -TaskName 'MushroomQA-Pool-*' -ErrorAction SilentlyContinue)) {{
    if ($task.TaskName -notmatch '^MushroomQA-Pool-(?<port>[0-9]+)$') {{ continue }}
    $port = [int]$Matches.port
    $null = $usedPorts.Add($port)
    $null = $scheduledPortHistory.Add($port)
    $job = Join-Path $qa ('pool-jobs\\' + $task.TaskName)
    if ($task.State -in @('Running','Queued') -or
        ((Test-Path $job) -and !(Test-Path (Join-Path $job 'started')) -and
         ($now - (Get-Item $job).CreationTimeUtc).TotalMinutes -lt 2)) {{
        $null = $scheduledPorts.Add($port)
        if (Select-String -LiteralPath (Join-Path $job 'worker.ps1') -SimpleMatch 'mode=side-quest' -Quiet -ErrorAction SilentlyContinue) {{
            $sideQuestJobs[$port] = $job
        }}
    }}
}}
$liveScheduledPorts = @($scheduledPorts)
{benchmark_occupancy_script()}
$benchOccupancy = Get-MushroomBenchOccupancy $tcpListeners {benchmark_slots(cfg, 'windows')}

$retired = @()
$completedPromotions = @()
$yieldableCampaigns = @()
$sideQuestYieldable = @()
$sideQuests = @()
$active = 0
$starting = 0
$held = 0
$poolHeld = 0
$ratchetLive = 0
$frontierLive = 0

$milestoneRanks = ConvertFrom-Json '{json.dumps(MILESTONE_RANKS)}'
function Get-CampRank($restorePath) {{
    try {{
        $j = Get-Content -Raw -LiteralPath $restorePath | ConvertFrom-Json
        $c = $j.campaign
        $ids = @($j.inventory.slots | ForEach-Object {{ $_.id }})
        $ms = [string]$c.phase
        if ($ms -eq 'iron' -and $c.portalCasting) {{
            $ms = 'portal-casting'
        }} elseif ($ms -eq 'iron') {{
            if ([bool]$c.earnedIronPickaxe -or ($ids -contains 'minecraft:iron_pickaxe')) {{
                $ms = if ([bool]$c.hasWaterBucket -or ($ids -contains 'minecraft:water_bucket')) {{ 'filled-bucket' }} else {{ 'iron-pickaxe' }}
            }} elseif ([bool]$c.firstIronHome) {{
                $ms = 'iron-home'
            }}
        }}
        $dog = if ($j.dog) {{ $j.dog }} else {{ $c.dog }}
        return @{{ ms=$ms; rank=[int]$milestoneRanks.$ms; dog=[string]$dog; seed=[string]$j.seed }}
    }} catch {{
        return @{{ ms=''; rank=0; dog='' }}
    }}
}}

foreach ($item in Get-ChildItem $qa -Directory -Filter 'expedition-*-client-*') {{
    $cleanName = $item.Name -replace '\\.pending$',''
    if ($cleanName -notmatch '^expedition-(?<rev>[a-fA-F0-9]+)-client-(?<port>[0-9]+)$') {{ continue }}
    $port = [int]$Matches.port
    $null = $usedPorts.Add($port)
    $isScheduled = $scheduledPorts.Remove($port)
    if ($item.Name.EndsWith('.pending')) {{
        if ($isScheduled -or (!$scheduledPortHistory.Contains($port) -and
            ($now - $item.LastWriteTimeUtc).TotalMinutes -lt 15)) {{ $starting += 1 }}
        continue
    }}
    $repDir = Join-Path $item.FullName 'build\\playtest-reports'
    $isPromotedSlot = (Test-Path (Join-Path $repDir 'promoted-seed')) -or (Test-Path (Join-Path $repDir 'expedition-survival.promoted'))
    $promoRestore = Get-Item (Join-Path $repDir 'promoted-seed\\campaign-checkpoint-*\\restore.json') -ErrorAction SilentlyContinue | Select-Object -First 1
    $promoInfo = if ($promoRestore) {{ Get-CampRank $promoRestore.FullName }} else {{ @{{ ms=''; rank=0; dog='' }} }}
    $isFrontierSlot = [int]$promoInfo.rank -ge {FRONTIER_MIN_RANK}
    $report = Get-ChildItem $repDir -Directory -Filter 'expedition-survival.*' -ErrorAction SilentlyContinue |
        Where-Object {{ $_.Name -ne 'expedition-survival.promoted' }} |
        Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
    $listening = $listeners.Contains($port)
    $hasProc = $procPorts.Contains($port) -or $isScheduled
    $bootstrap = Join-Path $item.FullName 'pool-launch.pid'
    $bootstrapMarker = Get-Item -LiteralPath $bootstrap -ErrorAction SilentlyContinue
    $hasBootstrap = [bool]$bootstrapMarker
    $bootstrapPid = 0
    if ($hasBootstrap -and [int]::TryParse((Get-Content -Raw -LiteralPath $bootstrap), [ref]$bootstrapPid) -and
        $procStarts.ContainsKey($bootstrapPid)) {{
        # A recycled PID can belong to a different QA client and indefinitely
        # consume a startup slot. The bootstrap must predate its own marker.
        $hasProc = $hasProc -or ($procStarts[$bootstrapPid] -le $bootstrapMarker.LastWriteTimeUtc)
    }}
    if (!$report) {{
        $legacyDetachedLaunch = (Test-Path (Join-Path $item.FullName 'pool-worker.log')) -and
            (Test-Path (Join-Path $item.FullName 'pool-worker.err'))
        $unknownStartup = !$hasBootstrap -and !$legacyDetachedLaunch -and ($now - $item.CreationTimeUtc).TotalMinutes -lt 12
        if ($hasProc -or $unknownStartup) {{
            $starting += 1
            if ($isPromotedSlot) {{
                $ratchetLive += 1
                if ($isFrontierSlot) {{ $frontierLive += 1 }}
            }}
        }}
        continue
    }}
    $statusPath = Join-Path $report.FullName 'status'
    $clientExit = Join-Path $report.FullName 'client-exit-code'
    $st = if (Test-Path $statusPath) {{ (Get-Content -Raw $statusPath).Trim().ToLower() }}
          elseif (Test-Path $clientExit) {{ 'launch_failed' }} else {{ 'starting' }}

    if ($sideQuestJobs.ContainsKey($port)) {{
        $playing = $listening -and $st -eq 'ready'
        $progress = $null
        try {{ $progress = Get-Content -Raw -LiteralPath (Join-Path $sideQuestJobs[$port] 'side-quest-status.json') -ErrorAction Stop | ConvertFrom-Json }} catch {{}}
        $draining = Test-Path -LiteralPath (Join-Path $sideQuestJobs[$port] 'stop-side-quests')
        $sideQuests += [pscustomobject]@{{ port=$port; playing=$playing; run=$report.Name; progress=$progress; draining=$draining }}
        if ($playing) {{ $active += 1 }} else {{ $starting += 1 }}
        $sideQuestJobs.Remove($port)
        continue
    }}

    if ($listening -and $st -eq 'held' -and !(Test-Path (Join-Path $report.FullName 'keep-held'))) {{
        $lastWrite = (Get-Item $statusPath).LastWriteTimeUtc
        $trace = Get-Item (Join-Path $report.FullName 'actions.jsonl') -ErrorAction SilentlyContinue
        if ($trace -and $trace.LastWriteTimeUtc -gt $lastWrite) {{ $lastWrite = $trace.LastWriteTimeUtc }}
        $ageMin = ($now - $lastWrite).TotalMinutes
        if ($ageMin -gt {stale_min}) {{
            $save = Join-Path $item.FullName 'mods\\mushroom-the-yorkie\\build\\run\\clientGameTest\\saves\\Codex Expedition Survival'
            $savedWorld = Join-Path $report.FullName 'saved-world'
            if ((Test-Path (Join-Path $save 'level.dat')) -and !(Test-Path (Join-Path $savedWorld 'level.dat'))) {{
                & robocopy.exe $save $savedWorld /E /XF session.lock /R:1 /W:1 /NJH /NJS /NFL /NDL /NP | Out-Null
            }}
            Set-Content -Encoding ascii -Path (Join-Path $report.FullName 'retired-for-capacity') -Value "Auto-retired stale held Windows client ($([math]::Round($ageMin, 1))m idle)."
            Set-Content -Path $statusPath -NoNewline -Encoding ascii 'stopped'
            Start-Sleep -Seconds 4
            $still = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
            if ($still) {{
                foreach ($opid in ($still | Select-Object -ExpandProperty OwningProcess -Unique)) {{
                    cmd.exe /c "taskkill /PID $opid /T /F >nul 2>nul"
                }}
            }}
            $retired += [pscustomobject]@{{port=$port; run=$report.Name; age_minutes=[math]::Round($ageMin, 1)}}
            continue
        }}
    }}

    if ($st -in @('failed','finished','stopped','error','launch_failed')) {{
        if ($hasProc) {{
            $starting += 1
            if ($isPromotedSlot -or (Test-Path (Join-Path $report.FullName 'restored-checkpoint.json'))) {{
                $ratchetLive += 1
                if ($isFrontierSlot) {{ $frontierLive += 1 }}
            }}
        }} elseif ($promoRestore -and $promoInfo.dog -and $promoInfo.ms) {{
            $memFile = Join-Path $promoRestore.Directory.FullName 'rewind-memory.json'
            $zones = @()
            if (Test-Path -LiteralPath $memFile) {{
                try {{ $m = Get-Content -Raw -LiteralPath $memFile | ConvertFrom-Json; if ($m.failedZones) {{ $zones = @($m.failedZones) }} }} catch {{}}
            }}
            $adv = $false
            foreach ($outCp in (Get-Item (Join-Path $repDir 'expedition-survival.*\\campaign-checkpoint-*\\restore.json') -ErrorAction SilentlyContinue)) {{
                $outInfo = Get-CampRank $outCp.FullName
                if ([int]$outInfo.rank -gt [int]$promoInfo.rank) {{ $adv = $true; break }}
            }}
            $completedPromotions += [pscustomobject]@{{
                finished_at = $report.LastWriteTimeUtc
                worker_id = $item.Name
                dog = $promoInfo.dog
                seed = $promoInfo.seed
                gameplay_stalled = ((Test-Path (Join-Path $report.FullName 'restored-checkpoint.json')) -and
                    (Test-Path (Join-Path $report.FullName 'gameplay-stall')))
                milestone = $promoInfo.ms
                failed_zones = $zones
                advanced = $adv
                finished = $true
            }}
        }}
        continue
    }}
    if ($listening -and $st -eq 'held') {{
        $held += 1
        if ($isScheduled -and !(Test-Path (Join-Path $report.FullName 'keep-held'))) {{ $poolHeld += 1 }}
    }}
    elseif ($listening -and $st -in @('ready','resuming')) {{
        $active += 1
        if ($isPromotedSlot -or (Test-Path (Join-Path $report.FullName 'restored-checkpoint.json'))) {{
            $ratchetLive += 1
            if ($isFrontierSlot) {{ $frontierLive += 1 }}
        }}
        if ($isScheduled -and $st -eq 'ready') {{
            $workerPath = Join-Path $qa "pool-jobs\\MushroomQA-Pool-$port\\worker.ps1"
            $workerScript = Get-Content -Raw -LiteralPath $workerPath -ErrorAction SilentlyContinue
            if ($workerScript -match "-Stage 'expedition'" -and
                !(Test-Path (Join-Path $report.FullName 'keep-open')) -and
                !(Test-Path (Join-Path $report.FullName 'keep-held')) -and
                !(Test-Path (Join-Path $item.FullName 'stop-after-attempt'))) {{
                $driver = Get-Content -Raw (Join-Path $item.FullName 'tools\\playtest-harness\\src\\expedition-recovery.mjs') -ErrorAction SilentlyContinue
                if ($driver -match "resolve\\('stop-after-attempt'\\)") {{
                    $rank = [math]::Max($promoInfo.rank, (Get-CampRank (Join-Path $report.FullName 'restored-checkpoint.json')).rank)
                    foreach ($checkpoint in (Get-Item (Join-Path $repDir 'expedition-survival.*\\campaign-checkpoint-*\\restore.json') -ErrorAction SilentlyContinue)) {{
                        $rank = [math]::Max($rank, (Get-CampRank $checkpoint.FullName).rank)
                    }}
                    if ($rank -lt {FRONTIER_MIN_RANK}) {{
                        $candidate = [pscustomobject]@{{ worker = $item.Name; run = $report.Name; rank = $rank }}
                        if (!$isPromotedSlot -and $workerScript -match 'mode=fresh') {{ $yieldableCampaigns += $candidate }}
                        $sideQuestYieldable += $candidate
                    }}
                }}
            }}
        }}
    }}
    elseif ($st -eq 'starting' -and ($hasProc -or (!$hasBootstrap -and ($now - $report.CreationTimeUtc).TotalMinutes -lt 14))) {{
        $starting += 1
        if ($isPromotedSlot) {{
            $ratchetLive += 1
            if ($isFrontierSlot) {{ $frontierLive += 1 }}
        }}
    }}
}}
$starting += $scheduledPorts.Count
foreach ($port in $sideQuestJobs.Keys) {{
    $sideQuests += [pscustomobject]@{{ port=$port; playing=$false; run=$null; progress=$null }}
}}

$cpPaths = @(
    Get-Item (Join-Path $qa 'seed-checkpoints\\campaign-checkpoint-*\\restore.json') -ErrorAction SilentlyContinue
    Get-Item (Join-Path $qa 'expedition-*-client-*\\build\\playtest-reports\\expedition-survival.*\\campaign-checkpoint-*\\restore.json') -ErrorAction SilentlyContinue
)
$checkpoints = @()
foreach ($cp in $cpPaths) {{
    if ($cp.FullName -like '*\\promoted-seed\\*' -or $cp.FullName -like '*\\expedition-survival.promoted\\*') {{ continue }}
    $cpDir = $cp.Directory.FullName
    if (!(Test-Path (Join-Path $cpDir 'world\\level.dat'))) {{ continue }}
    try {{
        $j = Get-Content -Raw $cp.FullName | ConvertFrom-Json
        $c = $j.campaign
        if ($c -and $c.stage -eq 'expedition' -and $j.seed -and $j.dog) {{
            $itemIds = @($j.inventory.slots | ForEach-Object {{ $_.id }})
            $checkpoints += [pscustomobject]@{{
                dir = $cpDir
                name = $cp.Directory.Name
                seed = [string]$j.seed
                dog = [string]$j.dog
                phase = [string]$c.phase
                portalCasting = [bool]$c.portalCasting
                firstIronHome = [bool]$c.firstIronHome
                earnedIronPickaxe = ([bool]$c.earnedIronPickaxe -or $itemIds -contains 'minecraft:iron_pickaxe')
                hasWaterBucket = ([bool]$c.hasWaterBucket -or $itemIds -contains 'minecraft:water_bucket')
                retainedBucketKit = ($itemIds -contains 'minecraft:water_bucket' -or $itemIds -contains 'minecraft:bucket') -and
                    ($itemIds -contains 'minecraft:stone_pickaxe' -or $itemIds -contains 'minecraft:iron_pickaxe' -or
                     $itemIds -contains 'minecraft:diamond_pickaxe' -or $itemIds -contains 'minecraft:netherite_pickaxe')
                gameTime = [long]$c.gameTime
                mtime = [int][double]::Parse((Get-Date $cp.LastWriteTimeUtc -UFormat %s))
            }}
        }}
    }} catch {{}}
}}

$latestZip = Get-ChildItem $qa -File -Filter 'expedition-*.zip' |
    Where-Object {{ $_.Length -gt 45MB -and $_.Name -match '^expedition-([0-9a-f]{{7,40}})\\.zip$' }} |
    Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
$rev = if ($latestZip -and $latestZip.Name -match '^expedition-([0-9a-f]{{7,40}})\\.zip$') {{ $Matches[1] }} else {{ '' }}

$os = Get-CimInstance Win32_OperatingSystem
$mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
$headroomGib = [math]::Round(($mem.CommitLimit - $mem.CommittedBytes) / 1GB, 2)
$freeGib = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
$availableGib = if ($null -ne $mem.AvailableMBytes) {{ [math]::Round($mem.AvailableMBytes / 1024, 2) }} else {{ $freeGib }}
$maxPort = 28500
foreach ($p in $usedPorts) {{ if ($p -ge $maxPort -and $p -lt 29500) {{ $maxPort = $p + 1 }} }}

[pscustomobject]@{{
    free_gib = $freeGib
    available_gib = $availableGib
    commit_headroom_gib = $headroomGib
    latest_revision = $rev
    active_count = $active
    starting_count = $starting
    held_count = $held
    pool_held_count = $poolHeld
    ratchet_live = $ratchetLive
    frontier_live = $frontierLive
    next_port = $maxPort
    retired = $retired
    live_scheduled_ports = $liveScheduledPorts
    bench_active_count = $benchOccupancy.bench_active_slots.Count
    bench_starting_count = $benchOccupancy.bench_starting_slots.Count
    bench_active_slots = $benchOccupancy.bench_active_slots
    bench_starting_slots = $benchOccupancy.bench_starting_slots
    bench_listening_slots = $benchOccupancy.bench_listening_slots
    reaped_ssh_loaders = $reapedSshLoaders
    stale_ssh_session_candidates = $sshSessionReaping.Candidates.Count
    reaped_ssh_sessions = $sshSessionReaping.Sessions
    reaped_ssh_session_processes = $sshSessionReaping.Processes
    yieldable_campaigns = @($yieldableCampaigns | Sort-Object rank, worker)
    side_quest_yieldable = @($sideQuestYieldable | Sort-Object rank, worker)
    side_quests = @($sideQuests | Sort-Object port)
    completed_promotions = @($completedPromotions | Sort-Object finished_at -Descending | Select-Object -First 60)
    checkpoints = $checkpoints
}} | ConvertTo-Json -Depth 5 -Compress
"""
    res = subprocess.run(
        ["/usr/bin/python3", str(SSH_HELPER)],
        input=ps, text=True, capture_output=True, timeout=55, check=True
    )
    return json.loads(res.stdout.strip().splitlines()[-1])


def top_checkpoint(checkpoints):
    best = None
    best_key = (0, 0)
    for cp in checkpoints:
        rank = MILESTONE_RANKS.get(milestone_for_campaign(cp), 0)
        key = (rank, int(cp.get("mtime") or 0))
        if rank > 0 and key > best_key:
            best = cp
            best_key = key
    return best, best_key[0]


def frontier_sync_candidates(win_checkpoints, mac_checkpoints, limit=2):
    _, win_rank = top_checkpoint(win_checkpoints)
    _, mac_rank = top_checkpoint(mac_checkpoints)
    target_rank = max(win_rank, mac_rank)
    if target_rank <= 0:
        return [], []
    min_sync_rank = min(target_rank, MILESTONE_RANKS["filled-bucket"]) if target_rank >= MILESTONE_RANKS["filled-bucket"] else target_rank

    def best_by_lineage(cps):
        by_key = {}
        for cp in cps:
            ms = milestone_for_campaign(cp)
            rank = MILESTONE_RANKS.get(ms, 0)
            if rank < min_sync_rank or not cp.get("dog"):
                continue
            key = (cp["dog"], rank)
            if key not in by_key or int(cp.get("mtime") or 0) > int(by_key[key].get("mtime") or 0):
                by_key[key] = cp
        return by_key

    win_map = best_by_lineage(win_checkpoints)
    mac_map = best_by_lineage(mac_checkpoints)
    win_to_mac = sorted(
        (cp for key, cp in win_map.items() if key not in mac_map and (win_rank >= mac_rank or key[1] >= MILESTONE_RANKS["filled-bucket"])),
        key=lambda cp: (MILESTONE_RANKS.get(milestone_for_campaign(cp), 0), int(cp.get("mtime") or 0)),
        reverse=True,
    )[:limit]
    mac_to_win = sorted(
        (cp for key, cp in mac_map.items() if key not in win_map and (mac_rank >= win_rank or key[1] >= MILESTONE_RANKS["filled-bucket"])),
        key=lambda cp: (MILESTONE_RANKS.get(milestone_for_campaign(cp), 0), int(cp.get("mtime") or 0)),
        reverse=True,
    )[:limit]
    return win_to_mac, mac_to_win


def sync_frontier_across_machines(win_checkpoints, mac_checkpoints):
    synced = []
    win_to_mac, mac_to_win = frontier_sync_candidates(win_checkpoints, mac_checkpoints)

    for best_win in win_to_mac:
        seed_dir = MAC_RUNTIME / "seed-checkpoints"
        dst = seed_dir / best_win["name"]
        if not (dst / "world/level.dat").is_file():
            with suppress(OSError, subprocess.SubprocessError):
                seed_dir.mkdir(parents=True, exist_ok=True)
                pending = seed_dir / f"{best_win['name']}.pending"
                shutil.rmtree(pending, ignore_errors=True)
                pending.mkdir(parents=True, exist_ok=True)
                src_escaped = best_win["dir"].replace("'", "''")
                ps_tar = (
                    f"$d = Get-Item -LiteralPath '{src_escaped}'; "
                    "tar.exe -cf - --exclude=session.lock -C $d.Parent.FullName $d.Name"
                )
                enc = base64.b64encode(ps_tar.encode("utf-16le")).decode("ascii")
                p_ssh = subprocess.Popen(
                    [*ssh_base_cmd(), "powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
                )
                p_tar = subprocess.Popen(
                    ["/usr/bin/tar", "-xf", "-", "-C", str(pending)],
                    stdin=p_ssh.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
                )
                p_ssh.stdout.close()
                rc_tar = p_tar.wait(timeout=25)
                rc_ssh = p_ssh.wait(timeout=10)
                extracted = pending / best_win["name"]
                if rc_tar == 0 and rc_ssh == 0 and (extracted / "world/level.dat").is_file():
                    extracted.rename(dst)
                    cp_copy = dict(best_win)
                    cp_copy["dir"] = str(dst.resolve())
                    mac_checkpoints.append(cp_copy)
                    synced.append({"direction": "win->mac", "milestone": milestone_for_campaign(best_win), "name": best_win["name"]})
                shutil.rmtree(pending, ignore_errors=True)

    for best_mac in mac_to_win:
        with suppress(OSError, subprocess.SubprocessError):
            mac_dir = Path(best_mac["dir"])
            cp_name_escaped = mac_dir.name.replace("'", "''")
            ps_untar = (
                "$ErrorActionPreference = 'Stop'; "
                "$seeds = Join-Path $env:USERPROFILE 'MushroomQA\\seed-checkpoints'; "
                f"$dst = Join-Path $seeds '{cp_name_escaped}'; "
                "if (!(Test-Path (Join-Path $dst 'world\\level.dat'))) { "
                "  $pend = \"$dst.pending\"; Remove-Item -Recurse -Force $pend -ErrorAction SilentlyContinue; "
                "  New-Item -ItemType Directory -Force $pend | Out-Null; "
                "  tar.exe -xf - -C $pend; "
                f"  $ext = Join-Path $pend '{cp_name_escaped}'; "
                "  if (Test-Path (Join-Path $ext 'world\\level.dat')) { Move-Item $ext $dst }; "
                "  Remove-Item -Recurse -Force $pend -ErrorAction SilentlyContinue "
                "}; Write-Output $dst"
            )
            enc = base64.b64encode(ps_untar.encode("utf-16le")).decode("ascii")
            p_tar = subprocess.Popen(
                ["/usr/bin/tar", "-cf", "-", "--exclude=session.lock", "-C", str(mac_dir.parent), mac_dir.name],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
            )
            p_ssh = subprocess.Popen(
                [*ssh_base_cmd(), "powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", enc],
                stdin=p_tar.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True
            )
            p_tar.stdout.close()
            remote_out, _ = p_ssh.communicate(timeout=25)
            rc_ssh = p_ssh.returncode
            rc_tar = p_tar.wait(timeout=10)
            remote_dst = (remote_out or "").strip().splitlines()[-1] if (remote_out or "").strip() else ""
            if rc_ssh == 0 and rc_tar == 0 and remote_dst:
                cp_copy = dict(best_mac)
                cp_copy["dir"] = remote_dst
                win_checkpoints.append(cp_copy)
                synced.append({"direction": "mac->win", "milestone": milestone_for_campaign(best_mac), "name": mac_dir.name})

    return synced


def dedupe_zones(existing, incoming, min_gap=6.0, cap=24):
    merged = []
    for zone in [*(existing or ()), *(incoming or ())]:
        if not isinstance(zone, list) or len(zone) < 3:
            continue
        try:
            coords = [int(round(float(zone[0]))), int(round(float(zone[1]))), int(round(float(zone[2])))]
        except (TypeError, ValueError):
            continue
        if any(((coords[0] - z[0]) ** 2 + (coords[2] - z[2]) ** 2) ** 0.5 < min_gap for z in merged):
            continue
        merged.append(coords)
    return merged[-cap:]


def record_checkpoint_memory(ledger, promo_key, *, failed_zones=(), non_advancing_runs=0, worker_id=None):
    store = ledger.setdefault("checkpoint_memory", {})
    entry = store.setdefault(promo_key, {"failedZones": [], "non_advancing_runs": 0, "harvested_workers": []})
    entry["failedZones"] = dedupe_zones(entry.get("failedZones"), failed_zones)
    if worker_id:
        harvested = entry.setdefault("harvested_workers", [])
        if worker_id not in harvested:
            harvested.append(worker_id)
            entry["non_advancing_runs"] = int(entry.get("non_advancing_runs", 0)) + max(0, int(non_advancing_runs))
    elif non_advancing_runs:
        entry["non_advancing_runs"] = int(entry.get("non_advancing_runs", 0)) + max(0, int(non_advancing_runs))
    return entry


def shared_failed_zones(ledger, promo_key):
    entry = (ledger.get("checkpoint_memory") or {}).get(promo_key) or {}
    return list(entry.get("failedZones") or [])


def terrain_key(seed, milestone):
    return f"{seed}:{milestone}" if re.fullmatch(r"-?\d+", str(seed)) else None


def record_terrain_stall(ledger, seed, milestone, worker_id):
    key = terrain_key(seed, milestone)
    if key and worker_id:
        workers = ledger.setdefault("terrain_stalls", {}).setdefault(key, [])
        if worker_id not in workers and len(workers) < TERRAIN_STALL_LIMIT:
            workers.append(worker_id)


def harvest_mac_rewind_memory(ledger, latest_rev=""):
    for client in MAC_POOL_ROOT.glob("mushroom-pool-*-client-*"):
        m = re.match(r"^mushroom-pool-([0-9a-f]{7,40})-client-(\d+)$", client.name)
        if not m or not client.is_dir():
            continue
        rev = m.group(1)
        if latest_rev and rev != latest_rev:
            with suppress(OSError):
                (client / "stop-after-attempt").write_text(f"superseded by {latest_rev}\n", encoding="utf-8")
        for mem_path in (client / "build/playtest-reports/promoted-seed").glob("campaign-checkpoint-*/rewind-memory.json"):
            manifest_path = mem_path.with_name("restore.json")
            if not manifest_path.is_file():
                continue
            with suppress(OSError, ValueError):
                mem = json.loads(mem_path.read_text(encoding="utf-8"))
                man = json.loads(manifest_path.read_text(encoding="utf-8"))
                ms = checkpoint_milestone(man)
                dog = man.get("dog") or (man.get("campaign") or {}).get("dog")
                zones = mem.get("failedZones") or []
                if dog and ms:
                    # Check whether this worker never produced a higher checkpoint
                    advanced = False
                    for out_cp in (client / "build/playtest-reports").glob("expedition-survival.*/campaign-checkpoint-*/restore.json"):
                        oj = json.loads(out_cp.read_text(encoding="utf-8"))
                        oms = checkpoint_milestone(oj)
                        if MILESTONE_RANKS.get(oms, 0) > MILESTONE_RANKS.get(ms, 0):
                            advanced = True
                            break
                    finished = not mac_runner_is_live(client)
                    if finished and not advanced and any(
                        path.with_name("restored-checkpoint.json").is_file()
                        for path in (client / "build/playtest-reports").glob("expedition-survival.*/gameplay-stall")
                    ):
                        record_terrain_stall(ledger, man.get("seed"), ms, client.name)
                    if zones or (finished and not advanced):
                        record_checkpoint_memory(
                            ledger, f"{dog}:{ms}",
                            failed_zones=zones,
                            non_advancing_runs=1 if (finished and not advanced) else 0,
                            worker_id=client.name if finished else None,
                        )


def harvest_windows_rewind_memory(ledger, completed_promotions):
    for row in completed_promotions or ():
        if not isinstance(row, dict):
            continue
        dog = row.get("dog")
        ms = row.get("milestone")
        zones = row.get("failed_zones") or []
        finished = bool(row.get("finished"))
        advanced = bool(row.get("advanced"))
        if finished and not advanced and ms and row.get("gameplay_stalled"):
            record_terrain_stall(ledger, row.get("seed"), ms, row.get("worker_id"))
        if dog and ms and (zones or (finished and not advanced)):
            record_checkpoint_memory(
                ledger, f"{dog}:{ms}",
                failed_zones=zones,
                non_advancing_runs=1 if (finished and not advanced) else 0,
                worker_id=row.get("worker_id") if finished else None,
            )


def select_frontier_checkpoint(checkpoints, ledger, max_promos, revision, *,
                               excluded_keys=(), tier="any", demote_after=4):
    promotions = ledger.setdefault("promotions_by_revision", {}).setdefault(revision, {})
    memory = ledger.get("checkpoint_memory") or {}
    terrain_stalls = ledger.get("terrain_stalls") or {}
    retired = {}
    for key, workers in terrain_stalls.items():
        if len(workers) >= TERRAIN_STALL_LIMIT:
            seed, _, milestone = key.partition(":")
            retired[seed] = max(retired.get(seed, 0), MILESTONE_RANKS.get(milestone, 0))
    dispatched = ledger.setdefault("terrain_dispatches", {})
    scored = []
    best_by_dog_ms = {}
    max_rank_by_dog = {}
    for cp in checkpoints:
        ms = milestone_for_campaign(cp)
        rank = MILESTONE_RANKS.get(ms, 0)
        # A milestone can remain recorded after this save lost its bucket or pick.
        if rank <= 0 or (ms == "filled-bucket" and cp.get("retainedBucketKit") is False):
            continue
        max_rank_by_dog[cp["dog"]] = max(max_rank_by_dog.get(cp["dog"], 0), rank)
        key = (cp["dog"], ms)
        if key not in best_by_dog_ms or cp["mtime"] > best_by_dog_ms[key]["mtime"]:
            cp_copy = dict(cp)
            cp_copy["milestone"] = ms
            cp_copy["rank"] = rank
            best_by_dog_ms[key] = cp_copy

    eligible_max_rank_by_dog = {}
    for cp in best_by_dog_ms.values():
        promo_key = f"{cp['dog']}:{cp['milestone']}"
        if promo_key in excluded_keys or cp["rank"] <= retired.get(str(cp.get("seed")), 0):
            continue
        count = int(promotions.get(promo_key, 0))
        replay_limit = min(max_promos, 2) if cp["milestone"] in {"iron-home", "filled-bucket"} else max_promos
        if count < replay_limit:
            eligible_max_rank_by_dog[cp["dog"]] = max(eligible_max_rank_by_dog.get(cp["dog"], 0), cp["rank"])

    for cp in best_by_dog_ms.values():
        rank = cp["rank"]
        if tier == "frontier" and rank < FRONTIER_MIN_RANK:
            continue
        if tier == "mid" and not (10 <= rank < FRONTIER_MIN_RANK):
            continue
        promo_key = f"{cp['dog']}:{cp['milestone']}"
        key = terrain_key(cp.get("seed"), cp["milestone"])
        if promo_key in excluded_keys or rank <= retired.get(str(cp.get("seed")), 0):
            continue
        count = int(promotions.get(promo_key, 0))
        replay_limit = min(max_promos, 2) if cp["milestone"] in {"iron-home", "filled-bucket"} else max_promos
        if count >= replay_limit:
            continue
        if eligible_max_rank_by_dog.get(cp["dog"], 0) > rank:
            continue
        stalled = int((memory.get(promo_key) or {}).get("non_advancing_runs", 0))
        if max_rank_by_dog.get(cp["dog"], 0) > rank:
            stalled = 0
        effective_rank = max(1, rank - (12 * (stalled // demote_after) if demote_after > 0 else 0))
        offset = max(count, dispatched.get(key, 0))
        score = (effective_rank, -offset, cp["mtime"])
        scored.append((score, promo_key, count, key, offset, cp))

    if not scored:
        return None, 0
    scored.sort(key=lambda item: item[0], reverse=True)
    _, promo_key, count, key, offset, chosen = scored[0]
    promotions[promo_key] = count + 1
    if key:
        dispatched[key] = offset + 1
    return chosen, offset


def make_seed(tag):
    digest = hashlib.sha256(tag.encode("utf-8")).digest()[:8]
    val = struct.unpack("<q", digest)[0]
    return val if val != 0 else 1


def mac_promotion_tiers(replays, frontier, replay_target, frontier_target):
    # Restored early-game runs can already occupy the replay budget. Let the
    # next available Mac slot advance a verified frontier while those drain.
    if frontier < min(replay_target, frontier_target):
        return ("frontier", "any") if replays < replay_target else ("frontier",)
    return ("mid", "any") if replays < replay_target else ()


def spawn_windows_client(revision, policy, port, seed, promoted_cp=None, attempt_offset=0,
                         *, shared_zones=(), feeding_snapshot=None, managed_feeding=False, side_quests=None,
                         fleet_snapshot=None, fleet_default=False):
    LOG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode_tag = f"ratchet-{promoted_cp['milestone']}" if promoted_cp else "fresh"
    archive = f"expedition-{revision}.zip"
    stage = "expedition"
    launcher = "$p = Join-Path $qa 'run-native-qa.ps1'"
    snapshot_checks = []
    if feeding_snapshot:
        mode_tag = "staged-feeding"
        stage = "feeding"
        if managed_feeding:
            archive = f"expedition-{revision}-{feeding_snapshot}.zip"
        archive = f"native-canaries\\{archive}"
        launcher = "$p = Join-Path $work 'tools\\mushroom-pool\\run-native-qa.ps1'"
        snapshot_checks = [
            f"if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne '{feeding_snapshot}') {{",
            "    throw 'Windows native feeding snapshot failed verification'",
            "}",
            "if (Test-Path -LiteralPath $work) { throw 'The feeding trial requires a new disposable checkout' }",
        ]
    if side_quests:
        mode_tag = "side-quest"
    if fleet_snapshot:
        if not fleet_default:
            mode_tag = "fleet-canary"
        archive = f"native-canaries\\expedition-{revision}-{fleet_snapshot}.zip"
        launcher = "$p = Join-Path $work 'tools\\mushroom-pool\\run-native-qa.ps1'"
        snapshot_checks = [
            f"if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne '{fleet_snapshot}') {{",
            "    throw 'Windows fleet snapshot failed verification'",
            "}",
            "if (Test-Path -LiteralPath $work) { throw 'The fleet trial requires a new disposable checkout' }",
        ]
    log_path = LOG_DIR / f"win-{port}-{policy}-{mode_tag}-{revision}.log"

    prep_lines = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        "$qa = Join-Path $env:USERPROFILE 'MushroomQA'",
        "$started = Join-Path $PSScriptRoot 'started'",
        "try { [IO.File]::Open($started, 'CreateNew').Dispose() } catch [IO.IOException] {",
        "    if (Test-Path -LiteralPath $started) { exit 0 }",
        "    throw",
        "}",
        f"$work = Join-Path $qa 'expedition-{revision}-client-{port}'",
        f"$archive = Join-Path $qa '{archive}'",
        *snapshot_checks,
        "if (!(Test-Path (Join-Path $work 'gradlew.bat'))) {",
        "    New-Item -ItemType Directory -Force \"$work.pending\" | Out-Null",
        "    tar.exe -xf $archive -C \"$work.pending\"",
        "    if ($LASTEXITCODE -ne 0) { throw 'Snapshot extraction failed' }",
        "    Move-Item \"$work.pending\" $work",
        "}",
        "[IO.File]::WriteAllText((Join-Path $work 'pool-launch.pid'), [string]$PID)",
        "$env:MUSHROOM_EXPEDITION_RATCHET_RETRIES = '1'",
        "$env:MUSHROOM_EXPEDITION_MAX_RESTORES = '3'",
        "$env:MUSHROOM_EXPEDITION_RATCHET_FALLBACK = '1'",
    ]
    if promoted_cp:
        src_dir_escaped = promoted_cp["dir"].replace("'", "''")
        cp_name_escaped = promoted_cp["name"].replace("'", "''")
        seed_val = promoted_cp["seed"]
        rewind_start = int(attempt_offset) * 3
        prep_lines.extend([
            f"$srcCp = '{src_dir_escaped}'",
            f"$dstCp = Join-Path $work 'build\\playtest-reports\\promoted-seed\\{cp_name_escaped}'",
            "New-Item -ItemType Directory -Force $dstCp | Out-Null",
            "& robocopy.exe $srcCp $dstCp /E /XF session.lock /R:1 /W:1 /NJH /NJS /NFL /NDL /NP | Out-Null",
            "if ($LASTEXITCODE -ge 8) { throw \"Checkpoint robocopy failed ($LASTEXITCODE)\" }",
            "$manifestPath = Join-Path $dstCp 'restore.json'",
            "$manifestObj = Get-Content -Raw $manifestPath | ConvertFrom-Json",
            "$manifestObj.source = (Join-Path $dstCp 'world')",
            "[IO.File]::WriteAllText($manifestPath, ($manifestObj | ConvertTo-Json -Depth 12 -Compress))",
            "$memPath = Join-Path $dstCp 'rewind-memory.json'",
            f"$seededZones = ConvertFrom-Json '{json.dumps(list(shared_zones or []), separators=(',', ':'))}'",
            "$failedZones = @($seededZones)",
            "if (Test-Path $memPath) { try { $oldMem = Get-Content -Raw $memPath | ConvertFrom-Json; if ($oldMem.failedZones) { $failedZones += @($oldMem.failedZones) } } catch {} }",
            f"$newMem = @{{ attempts = {rewind_start}; failedZones = @($failedZones | Select-Object -Last 24) }} | ConvertTo-Json -Depth 6 -Compress",
            "[IO.File]::WriteAllText($memPath, $newMem)",
            "$env:MUSHROOM_EXPEDITION_RESTORE_MANIFEST = $manifestPath",
            f"$env:MUSHROOM_EXPEDITION_REWIND_ATTEMPT = '{rewind_start}'",
            "$env:MUSHROOM_EXPEDITION_REWIND_MEMORY = $memPath",
        ])
    else:
        seed_val = str(seed)

    prep_lines.extend([
        "Set-Location -LiteralPath $work",
        f'Write-Output "Windows worker PID=$PID port={port} mode={mode_tag}"',
    ])
    if side_quests:
        stages = ",".join(f"'{stage}'" for stage in side_quests["stages"])
        seeds = ",".join(map(str, side_quests["seeds"]))
        prep_lines.extend([
            f"$revision = '{revision}'",
            f"$port = {port}",
            f"$stages = @({stages})",
            f"$seeds = @({seeds})",
            "$adaptiveTrips = $" + ("true" if side_quests.get("adaptive_trips") else "false"),
            Path(__file__).with_name("windows-side-quests.ps1").read_text(encoding="utf-8"),
        ])
    else:
        prep_lines.extend([
            launcher,
            f"& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $p -Revision '{revision}' -Stage '{stage}' -Policy '{policy}' -Port {port} -Seed '{seed_val}'",
            "exit $LASTEXITCODE",
        ])
    worker_script = base64.b64encode(("\n".join(prep_lines) + "\n").encode("utf-8")).decode("ascii")
    task = f"MushroomQA-Pool-{port}"
    registration = f"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$taskName = '{task}'
$job = Join-Path $qa "pool-jobs\\$taskName"
$path = Join-Path $job 'worker.ps1'
$script = [Convert]::FromBase64String('{worker_script}')
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {{
    if (!(Test-Path -LiteralPath $path) -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) -ne '{worker_script}') {{
        throw 'The registered task belongs to a different worker'
    }}
    Write-Output "$taskName submitted. Matching task already registered."
    exit 0
}}
New-Item -ItemType Directory -Path $job -Force | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $job /inheritance:r /grant:r ("*{{0}}:(OI)(CI)F" -f $sid) "*S-1-5-18:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) {{ throw 'Could not secure the QA task directory' }}
[IO.File]::WriteAllBytes($path, $script)
$runner = '& "' + $path + '" *>> "' + (Join-Path $job 'worker.log') + '"; exit $LASTEXITCODE'
$encodedRunner = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($runner))
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Argument "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -EncodedCommand $encodedRunner" -WorkingDirectory $job
$principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 12) -MultipleInstances IgnoreNew -StartWhenAvailable
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1)
Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -Trigger $trigger | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Output "$taskName submitted. Windows log is in $job\\worker.log"
"""
    encoded, payload = powershell_stdin(registration)
    full_cmd = [*ssh_base_cmd(), "powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]

    # Only submission runs under OpenSSH. Task Scheduler owns the game and launcher.
    with log_path.open("ab") as out:
        proc = subprocess.Popen(
            full_cmd, stdin=subprocess.PIPE,
            stdout=out, stderr=subprocess.STDOUT, start_new_session=True,
        )
    with proc.stdin:
        proc.stdin.write(payload)
    if fleet_snapshot and policy == "fleet-hybrid":
        broker_log = LOG_DIR / f"win-{port}-fleet-adviser-{revision}.log"
        with broker_log.open("ab") as out:
            subprocess.Popen([
                str(MAC_RUNTIME / "bin/node"), str(fleet_broker_path()),
                f"expedition-{revision}-client-{port}", "--wait-for-run",
            ], stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
    return {
        "host": "windows",
        "port": port,
        "policy": policy,
        "mode": mode_tag,
        "attempt_offset": attempt_offset if promoted_cp else 0,
        "seed": seed_val,
        "revision": revision,
        "source_checkpoint": promoted_cp["dir"] if promoted_cp else None,
        "log": str(log_path),
        "task": task,
        **({"snapshot_sha256": feeding_snapshot or fleet_snapshot} if feeding_snapshot or fleet_snapshot else {}),
    }


def fleet_campaign_defaults(settings, mac_revision, windows_revision, *, exploration_only=False):
    rollout = settings.get("fleet_campaign_rollout")
    if not isinstance(rollout, dict):
        return {}, {}
    mac = rollout.get("mac")
    mac_pin = mac.get("revision") if isinstance(mac, dict) else None
    mac_enabled = (isinstance(mac, dict) and mac.get("enabled") is True
                   and isinstance(mac_pin, str) and re.fullmatch(r"[a-f0-9]{7,12}", mac_pin)
                   and (mac_pin == mac_revision or (MAC_RUNTIME / f"expedition-{mac_pin}.zip").is_file()))
    windows = rollout.get("windows")
    revision = windows.get("revision") if isinstance(windows, dict) else None
    digest = windows.get("sha256") if isinstance(windows, dict) else None
    windows_enabled = (
        isinstance(windows, dict) and windows.get("enabled") is True
        and isinstance(revision, str) and re.fullmatch(r"[a-f0-9]{40}", revision)
        and isinstance(windows_revision, str) and re.fullmatch(r"[a-f0-9]{7,40}", windows_revision)
        and isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest)
        and (exploration_only or fleet_broker_path().is_file())
    )
    mac_profile = mac
    mac = {"revision": mac_pin} if mac_enabled else {}
    if mac_enabled and mac_profile.get("walking_profile"):
        mac["walking_profile"] = mac_profile["walking_profile"]
    windows = {"revision": revision, "sha256": digest} if windows_enabled else {}
    if exploration_only:
        for pin in (mac, windows):
            if pin:
                pin["policy"] = "rules"
    return mac, windows


def spawn_pool_campaign(host, revision, port, seed, rollout=None, **options):
    policy = rollout.get("policy", "fleet-hybrid") if rollout else "rules"
    if host == "mac":
        if rollout and rollout.get("walking_profile"):
            options["walking_profile"] = rollout["walking_profile"]
        return spawn_mac_client(rollout["revision"] if rollout else revision, policy, port, seed, **options)
    if rollout:
        return spawn_windows_client(rollout["revision"], policy, port, seed,
                                    fleet_snapshot=rollout["sha256"], fleet_default=True, **options)
    return spawn_windows_client(revision, policy, port, seed, **options)


def launch_priority_checkpoint(request, latest_revision, checkpoints, ledger, port, *, host, rollout=None):
    if not request or request["revision"] != latest_revision:
        return None
    name = request["name"]
    checkpoint = next((cp for cp in checkpoints if cp["name"] == name), None)
    if checkpoint is None:
        return None
    key = f"{latest_revision}:{name}"
    dispatched = ledger.setdefault(f"priority_{host}_checkpoints", {})
    if key in dispatched:
        return None
    selected = {**checkpoint, "milestone": milestone_for_campaign(checkpoint)}
    launch = spawn_pool_campaign(host, latest_revision, port, selected["seed"], rollout, promoted_cp=selected)
    dispatched[key] = port
    save_ledger(ledger)
    return {**launch, "milestone": selected["milestone"]}


def launch_campaign_comparison(request, ledger, port):
    if isinstance(request, list):
        for case in request:
            if not isinstance(case, dict):
                continue
            launch = launch_campaign_comparison(case, ledger, port)
            if launch:
                return launch
        return None
    if not isinstance(request, dict):
        return None
    revision, name = request.get("revision"), request.get("checkpoint")
    policies = request.get("policies", ["hybrid", "rules", "jev"])
    if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{7,12}", revision):
        return None
    if not isinstance(policies, list) or not policies or any(
            policy not in ("fleet-hybrid", "hybrid", "rules", "jev") for policy in policies):
        return None
    root = MAC_RUNTIME / "campaign-comparisons" / revision
    archive = root / f"expedition-{revision}.zip"
    if not archive.is_file():
        return None
    selected = None
    if name is None:
        seed = str(request.get("seed", ""))
        start = f"fresh-{seed}"
    else:
        if not isinstance(name, str) or not re.fullmatch(r"campaign-checkpoint-\d+-\d+", name):
            return None
        source = root / name
        if not (source / "world/level.dat").is_file():
            return None
        try:
            checkpoint = json.loads((source / "restore.json").read_text(encoding="utf-8"))
            campaign = checkpoint["campaign"]
            milestone = checkpoint_milestone(checkpoint)
            recovery_position = campaign.get("recoveryDestination")
            archived_recovery = (
                request.get("resume_recovery") is True and isinstance(recovery_position, list)
                and len(recovery_position) == 3 and all(type(axis) is int for axis in recovery_position)
            )
            if (campaign.get("stage") != "expedition" or not milestone
                    or (milestone != "filled-bucket" and not archived_recovery)):
                return None
        except (OSError, TypeError, ValueError, KeyError, AttributeError):
            return None
        seed = str(checkpoint.get("seed", ""))
        selected = {**campaign, "seed": seed, "dir": str(source), "name": name, "milestone": milestone}
        start = name
    if not re.fullmatch(r"-?[0-9]{1,19}", seed) or not -(2**63) <= int(seed) < 2**63:
        return None
    key = f"{revision}:{start}"
    launched = ledger.setdefault("mac_campaign_comparisons", {}).setdefault(key, {})
    for prior in launched.values():
        path = MAC_POOL_ROOT / f"mushroom-pool-{revision}-client-{prior}"
        listening = is_local_port_listening(prior)
        if not listening and not mac_runner_is_live(path):
            continue
        if request.get("allow_overlap") is True and listening:
            reports = (path / "build/playtest-reports").glob("expedition-survival.*/status")
            with suppress(OSError):
                latest = max(reports, key=lambda marker: marker.stat().st_mtime_ns, default=None)
                if latest and latest.read_text(encoding="utf-8").strip() == "ready":
                    continue
        return None
    policy = None
    for mode in policies:
        prior = launched.get(mode)
        if prior is None:
            policy = mode
            break
        work = MAC_POOL_ROOT / f"mushroom-pool-{revision}-client-{prior}"
        reports = list((work / "build/playtest-reports").glob("expedition-survival.*"))
        if len(reports) != 1 or (reports[0] / "restored-checkpoint.json").is_file():
            continue
        log = reports[0] / "playtest.log"
        actions = reports[0] / "actions.jsonl"
        if actions.is_file() and actions.stat().st_size > 0:
            continue
        with suppress(OSError):
            if "The native game test exited with code" in log.read_text(encoding="utf-8"):
                # Reuse the warmed, closed worker once after a setup-only failure.
                policy, port = mode, prior
                break
    if policy is None:
        return None
    try:
        run = spawn_mac_client(revision, policy, port, seed, promoted_cp=selected, comparison_archive=archive)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Mac comparison {key} could not start {policy}: {error}", flush=True)
        return None
    launched[policy] = port
    save_ledger(ledger)
    return {**run, "milestone": selected["milestone"] if selected else "starter", "comparison": key}


def fleet_broker_path():
    return Path(__file__).parent / "fleet-adviser/tools/mushroom-pool/advise-windows-campaign.mjs" if (
        Path(__file__).parent / "fleet-adviser").is_dir() else Path(__file__).with_name("advise-windows-campaign.mjs")


def launch_windows_fleet_canary(request, ledger, port, checkpoints=()):
    if not isinstance(request, dict):
        return None
    revision, digest, seed = request.get("revision"), request.get("sha256"), str(request.get("seed", ""))
    if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{40}", revision):
        return None
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        return None
    if not re.fullmatch(r"-?[0-9]{1,19}", seed) or not -(2**63) <= int(seed) < 2**63:
        return None
    checkpoint = request.get("checkpoint")
    promoted = None
    if checkpoint is not None:
        if not isinstance(checkpoint, str) or not re.fullmatch(r"campaign-checkpoint-\d+-\d+", checkpoint):
            return None
        candidates = [cp for cp in checkpoints if cp.get("name") == checkpoint and str(cp.get("seed")) == seed
                      and cp.get("dog") == request.get("dog") and cp.get("retainedBucketKit") is True
                      and milestone_for_campaign(cp) == "filled-bucket"]
        if not candidates:
            return None
        promoted = {**max(candidates, key=lambda cp: cp.get("mtime", 0)), "milestone": "filled-bucket"}
    dispatched = ledger.setdefault("windows_fleet_canaries", {})
    key = f"{revision}:{digest}:{seed}" + (f":{checkpoint}" if checkpoint else "")
    if key in dispatched or not fleet_broker_path().is_file():
        return None
    options = {"promoted_cp": promoted} if promoted else {}
    result = spawn_windows_client(revision, "fleet-hybrid", port, seed, fleet_snapshot=digest, **options)
    dispatched[key] = port
    save_ledger(ledger)
    return result


def launch_priority_windows_seed(request, latest_revision, ledger, port, rollout=None):
    if not isinstance(request, dict) or request.get("revision") != latest_revision:
        return None
    seed_text = str(request.get("seed", ""))
    if not re.fullmatch(r"-?[0-9]{1,19}", seed_text) or not -(2**63) <= int(seed_text) < 2**63:
        return None
    seed = str(int(seed_text))
    key = f"{latest_revision}:{seed}"
    dispatched = ledger.setdefault("priority_windows_seeds", {})
    if key in dispatched:
        return None
    launch = spawn_pool_campaign("windows", latest_revision, port, seed, rollout)
    dispatched[key] = port
    save_ledger(ledger)
    return launch


def native_feeding_identity(request):
    if not isinstance(request, dict):
        return None
    revision, digest, seed = (request.get(name) for name in ("revision", "sha256", "seed"))
    if (not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision)
            or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
            or type(seed) is not int or not -(2**63) <= seed < 2**63):
        return None
    return revision, digest, seed


def launch_windows_native_feeding(request, ledger, port, *, managed=False):
    identity = native_feeding_identity(request)
    if not identity:
        return None
    revision, digest, seed = identity
    key = f"{revision}:{seed}:{digest}" if managed else f"{revision}:{seed}"
    dispatched = ledger.setdefault("windows_native_feeding", {})
    if managed:
        reservation = dispatched.get(key)
        if reservation:
            port = reservation["port"]
            log = LOG_DIR / f"win-{port}-rules-staged-feeding-{revision}.log"
            try:
                if f"MushroomQA-Pool-{port} submitted." in log.read_text(errors="replace"):
                    return None
            except OSError:
                pass
            if reservation["attempts"] >= 3 or time.time() < reservation["retry_at"]:
                return None
        else:
            reservation = {"port": port, "attempts": 0}
        reservation.update(attempts=reservation["attempts"] + 1, retry_at=time.time() + 120)
        dispatched[key] = reservation
        save_ledger(ledger)
        return spawn_windows_client(revision, "rules", port, seed, feeding_snapshot=digest, managed_feeding=True)
    if key in dispatched:
        return None
    launch = spawn_windows_client(revision, "rules", port, seed, feeding_snapshot=digest)
    dispatched[key] = port
    save_ledger(ledger)
    return launch


def managed_feeding_request():
    with suppress(OSError, ValueError):
        request = json.loads((BEAST_DIR / "native-feeding-request.json").read_text())
        if isinstance(request, dict) and request.get("expires_at", 0) > time.time():
            return request
    return None


def feeding_needs_reserved_slot(request, ledger, live_ports):
    """Keep one slot available through the first check of the selected release."""
    identity = native_feeding_identity(request)
    if not identity:
        return False
    revision, digest, seed = identity
    key = f"{revision}:{seed}:{digest}"
    registered = ledger.get("windows_native_feeding", {}).get(key, {})
    if isinstance(registered, dict) and registered.get("port") in live_ports:
        return False
    evaluations = BEAST_DIR.parent / "meta-supervisor/native-evaluations"
    release = {}
    if not (evaluations.parent / "application-paused").exists():
        with suppress(OSError, ValueError):
            selected = json.loads((evaluations / "java-feeding-release.json").read_text())
            if isinstance(selected, dict):
                release = selected
    for path in evaluations.glob("*/evaluation.json"):
        with suppress(OSError, ValueError):
            job = json.loads(path.read_text())
            if not isinstance(job, dict):
                continue
            trials = job.get("windows_trials") or {}
            if job.get("state") == "awaiting_windows":
                pending = job.get("windows_request")
                receipts = trials.values()
            elif (job.get("state") == "promoted" and not job.get("windows_monitor_count")
                  and release.get("active") == job.get("candidate") == revision
                  and release.get("job") == str(path.relative_to(BEAST_DIR.parent))):
                pending = job.get("windows_monitor_request")
                receipts = (trials.get("guard", {}),)
            else:
                continue
            if native_feeding_identity(pending) == identity:
                return True
            if any((receipt.get("revision"), receipt.get("archive_sha256"), receipt.get("seed")) == identity
                   for receipt in receipts):
                return True
    return False


def request_windows_campaign_yield(worker, run, request_key, *, for_side_quests=False):
    """Ask the exact scheduler-owned campaign to stop after its normal save."""
    match = re.fullmatch(r"expedition-[a-f0-9]{7,40}-client-(\d+)", worker)
    if (not match or not re.fullmatch(r"expedition-survival\.win-[0-9]{8}-[0-9]{6}-[0-9a-f]{8}", run)
            or not re.fullmatch(r"[0-9a-f]{40}:-?\d+:[0-9a-f]{64}", request_key)):
        return False
    port = int(match[1])
    fresh_only = " -or $launcher -notmatch 'mode=fresh'" if not for_side_quests else ""
    protect_restore = " -or\n    (Test-Path (Join-Path $report.FullName 'restored-checkpoint.json'))" if not for_side_quests else ""
    reason = "the side quest pool" if for_side_quests else "native feeding"
    script = rf"""
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$taskName = 'MushroomQA-Pool-{port}'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$launcher = Get-Content -Raw -LiteralPath (Join-Path $qa "pool-jobs\$taskName\worker.ps1") -ErrorAction SilentlyContinue
if ($task.State -ne 'Running' -or $launcher -notmatch "-Stage 'expedition'"{fresh_only}) {{ exit 0 }}
$work = Join-Path $qa '{worker}'
$marker = Join-Path $work 'stop-after-attempt'
$message = 'Yield after saving for {reason} {request_key}'
if (Test-Path -LiteralPath $marker) {{
    if ((Get-Content -Raw -LiteralPath $marker) -eq $message) {{ Write-Output 'yield requested' }}
    exit 0
}}
$report = Get-ChildItem (Join-Path $work 'build\playtest-reports') -Directory -Filter 'expedition-survival.win-*' |
    Sort-Object CreationTimeUtc -Descending | Select-Object -First 1
if ($report.Name -ne '{run}' -or
    (Get-Content -Raw -LiteralPath (Join-Path $report.FullName 'status')).Trim() -ne 'ready' -or
    (Test-Path (Join-Path $report.FullName 'keep-open')) -or
    (Test-Path (Join-Path $report.FullName 'keep-held')){protect_restore}) {{ exit 0 }}
$stream = [IO.File]::Open($marker, 'CreateNew', 'Write', 'Read')
try {{
    $payload = [Text.Encoding]::ASCII.GetBytes($message)
    $stream.Write($payload, 0, $payload.Length)
}} finally {{ $stream.Dispose() }}
Write-Output 'yield requested'
"""
    try:
        result = subprocess.run(
            ["/usr/bin/python3", str(BEAST_DIR / "windows-qa-ssh.py")], input=script, text=True,
            capture_output=True, check=True, timeout=25,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.stdout.strip() == "yield requested"


def windows_side_quest_plan(cfg, win_target):
    plan = cfg.get("windows_side_quests")
    if not isinstance(plan, dict) or not native_feeding_identity(plan):
        return None
    slots, stages, seeds = (plan.get(key) for key in ("slots", "stages", "seeds"))
    supported = {"feeding", "camp-return", "field-sleep", "quarry-care", "quarry-wake", "quarry-iron",
                 "portal", "equipment", "shelter", "defense"}
    if (type(slots) is not int or not 0 < slots < win_target
            or type(plan.get("adaptive_trips", False)) is not bool
            or not isinstance(stages, list)
            or any(not isinstance(stage, str) or stage not in supported for stage in stages)
            or not isinstance(seeds, list) or not seeds
            or any(type(seed) is not int or not 0 <= seed < 1_000_000_000 for seed in seeds)):
        return None
    return plan


def advance_windows_side_quest_rotation(plan, workers):
    if len(workers) < plan["slots"] or any(worker.get("draining") for worker in workers):
        return
    progress = [worker.get("progress") or {} for worker in workers]
    def replacement_is_playing(receipt):
        return receipt.get("passed") or (plan.get("adaptive_trips") and (receipt.get("active_seconds") or 0) >= 60)

    if any(not receipt.get("revision")
           or (receipt["revision"] == plan["revision"] and not replacement_is_playing(receipt))
           for receipt in progress):
        return
    old = next((worker for worker, receipt in zip(workers, progress)
                if receipt["revision"] != plan["revision"]), None)
    if old is None:
        return
    port = int(old["port"])
    script = rf"""
$ErrorActionPreference = 'Stop'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$job = Join-Path $qa 'pool-jobs\MushroomQA-Pool-{port}'
if (!(Select-String -LiteralPath (Join-Path $job 'worker.ps1') -SimpleMatch 'mode=side-quest' -Quiet)) {{ exit 0 }}
$progress = Get-Content -Raw -LiteralPath (Join-Path $job 'side-quest-status.json') | ConvertFrom-Json
if ($progress.revision -and $progress.revision -ne '{plan["revision"]}') {{
    [IO.File]::WriteAllText((Join-Path $job 'stop-side-quests'), 'Finish the active disposable quest before loading the new harness.')
}}
"""
    try:
        subprocess.run(["/usr/bin/python3", str(BEAST_DIR / "windows-qa-ssh.py")], input=script, text=True,
                       capture_output=True, check=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return


def drain_windows_side_quest_for_benchmark(workers, side_target):
    draining = sum(bool(worker.get("draining")) for worker in workers)
    if len(workers) - draining <= side_target or draining:
        return
    candidates = [worker for worker in workers if worker.get("playing") and worker.get("progress")]
    if not candidates:
        return
    # The worker owns its save and report. Request the same graceful stop
    # used by side quest revision rotation, without stopping its active trial.
    worker = max(candidates, key=lambda item: item["progress"].get("elapsed_seconds") or 0)
    port = int(worker["port"])
    script = rf"""
$ErrorActionPreference = 'Stop'
$qa = Join-Path $env:USERPROFILE 'MushroomQA'
$task = Get-ScheduledTask -TaskName 'MushroomQA-Pool-{port}' -ErrorAction SilentlyContinue
$job = Join-Path $qa 'pool-jobs\MushroomQA-Pool-{port}'
if ($task.State -ne 'Running' -or
    !(Select-String -LiteralPath (Join-Path $job 'worker.ps1') -SimpleMatch 'mode=side-quest' -Quiet)) {{ exit 0 }}
$marker = Join-Path $job 'stop-side-quests'
if (!(Test-Path -LiteralPath $marker)) {{
    [IO.File]::WriteAllText($marker, 'Finish the current disposable quest to release the reserved benchmark slot.')
}}
"""
    with suppress(OSError, subprocess.SubprocessError):
        subprocess.run(["/usr/bin/python3", str(BEAST_DIR / "windows-qa-ssh.py")], input=script, text=True,
                       capture_output=True, check=True, timeout=20)


def reserve_windows_side_quest_vacancy(plan, ledger, win, excess):
    pending = ledger.setdefault("windows_side_quest_yield", {})
    live_ports = win.get("live_scheduled_ports") or []
    candidates = {item["worker"]: item for item in win.get("side_quest_yieldable") or []}
    for worker in list(pending):
        record = pending[worker]
        if record["port"] not in live_ports or (not record.get("acknowledged") and worker not in candidates):
            del pending[worker]
    if excess <= 0:
        return
    now = time.time()
    record = next((item for item in pending.values()
                   if not item.get("acknowledged") and item["retry_at"] <= now), None)
    if record is None:
        if len(pending) >= excess:
            return
        item = next((item for worker, item in candidates.items() if worker not in pending), None)
        if item is None:
            return
        port = int(item["worker"].rsplit("-", 1)[1])
        record = pending[item["worker"]] = {**item, "port": port}
    record["retry_at"] = now + 120
    save_ledger(ledger)
    revision, digest, seed = native_feeding_identity(plan)
    if request_windows_campaign_yield(record["worker"], record["run"], f"{revision}:{seed}:{digest}",
                                      for_side_quests=True):
        record["acknowledged"] = True
        save_ledger(ledger)


def reserve_windows_feeding_slot(request, ledger, candidates):
    identity = native_feeding_identity(request)
    if not identity:
        return None
    revision, digest, seed = identity
    key = f"{revision}:{seed}:{digest}"
    if key in ledger.get("windows_native_feeding", {}):
        return None
    pending = ledger.setdefault("windows_feeding_yield", {})
    reservation = pending.get(key)
    now = time.time()
    if not reservation:
        if not candidates:
            return None
        campaign = candidates[0]
        reservation = {"worker": campaign["worker"], "run": campaign["run"], "retry_at": 0}
        pending[key] = reservation
    if reservation.get("acknowledged") or now < reservation["retry_at"]:
        return reservation
    reservation["retry_at"] = now + 120
    # Persist the exact target before the remote write. An uncertain response
    # can retry that target after restart without draining a second campaign.
    save_ledger(ledger)
    if request_windows_campaign_yield(reservation["worker"], reservation["run"], key):
        reservation["acknowledged"] = True
        save_ledger(ledger)
    return reservation


def spawn_mac_client(revision, policy, port, seed, promoted_cp=None, attempt_offset=0,
                     *, shared_zones=(), comparison_archive=None, side_trip=None, walking_profile=None):
    LOG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    mode_tag = f"ratchet-{promoted_cp['milestone']}" if promoted_cp else "fresh"
    if side_trip:
        mode_tag = "side-quest"
    log_path = LOG_DIR / f"mac-{port}-{policy}-{mode_tag}-{revision}.log"

    work = (MAC_POOL_ROOT / f"mushroom-pool-{revision}-client-{port}").resolve()
    archive_prefix = "side-trip-expedition" if side_trip else "expedition"
    zip_path = comparison_archive or MAC_RUNTIME / f"{archive_prefix}-{revision}.zip"
    jar_candidates = sorted(MAC_RUNTIME.glob("mc-agent-mcp-*.jar"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not jar_candidates:
        raise FileNotFoundError(f"Missing mc-agent-mcp jar in {MAC_RUNTIME}")
    jar_path = jar_candidates[0].resolve()
    baritone = None
    if walking_profile:
        digest = walking_profile.get("baritone_sha256", "")
        bridge = walking_profile.get("bridge_sha256", "")
        if (walking_profile.get("driver") != "baritone" or not re.fullmatch(r"[a-f0-9]{64}", digest)
                or not re.fullmatch(r"[a-f0-9]{64}", bridge)):
            raise ValueError("The Mac Java walking profile has invalid exact artifact digests")
        baritone = MAC_RUNTIME / f"baritone-{digest}.jar"
        if not baritone.is_file() or hashlib.sha256(baritone.read_bytes()).hexdigest() != digest:
            raise ValueError("The Mac Java walking profile needs its promoted Baritone artifact")
        jar_path = next((path.resolve() for path in jar_candidates if hashlib.sha256(path.read_bytes()).hexdigest() == bridge), None)
        if jar_path is None:
            raise ValueError("The Mac Java walking profile needs its promoted mc-agent bridge")

    if not (work / "gradlew").is_file():
        pending = MAC_POOL_ROOT / f"mushroom-pool-{revision}-client-{port}.pending"
        shutil.rmtree(pending, ignore_errors=True)
        pending.mkdir(parents=True, exist_ok=True)
        try:
            subprocess.run(["/usr/bin/unzip", "-q", str(zip_path), "-d", str(pending)], check=True, timeout=25)
        except (OSError, subprocess.SubprocessError):
            # The subprocess has ended. Preserve its partial output outside
            # the pool's active checkout names so it releases the slot now.
            failed = pending.with_name(f"failed-unpack-{pending.stem}-{time.time_ns()}")
            with suppress(OSError):
                pending.rename(failed)
            raise
        for rel in ("gradlew", "scripts/run-mushroom-java-survival.sh"):
            target = pending / rel
            if target.is_file():
                target.chmod(target.stat().st_mode | 0o111)
        pending.rename(work)
        work = work.resolve()

    env = {
        "HOME": str(Path.home()),
        "USER": Path.home().name,
        "JAVA_HOME": str((MAC_RUNTIME / "jdk21/Contents/Home").resolve()),
        "GRADLE_USER_HOME": str((MAC_RUNTIME / "gradle").resolve()),
        "GRADLE_OPTS": "-Dorg.gradle.daemon=false",
        "PATH": f"{(MAC_RUNTIME / 'jdk21/Contents/Home/bin').resolve()}:{(MAC_RUNTIME / 'bin').resolve()}:/usr/bin:/bin:/usr/sbin:/sbin",
        "MUSHROOM_EXPEDITION_NODE": str((MAC_RUNTIME / "bin/node").resolve()),
        "MUSHROOM_EXPEDITION_REVISION": revision,
        "MUSHROOM_EXPEDITION_CLIENT_FPS": "120",
        "MUSHROOM_EXPEDITION_STAGE": "expedition",
        "MUSHROOM_EXPEDITION_CHECKPOINTS": "1",
        "MUSHROOM_EXPEDITION_SPAWN_RADIUS": "0",
        "MUSHROOM_EXPEDITION_BRIDGE_PORT": str(port),
        "MUSHROOM_EXPEDITION_POLICY": policy,
        "MUSHROOM_EXPEDITION_RATCHET_RETRIES": "1",
        "MUSHROOM_EXPEDITION_MAX_RESTORES": "3",
        "MUSHROOM_EXPEDITION_RATCHET_FALLBACK": "1",
    }

    if comparison_archive:
        env.update(MUSHROOM_EXPEDITION_REPORT_ROOT=str(QA_HOME / "mac-java-reports"),
                   MUSHROOM_EXPEDITION_CLIENT_FPS="45",
                   MUSHROOM_EXPEDITION_MAX_RESTORES="1",
                   MUSHROOM_EXPEDITION_RATCHET_FALLBACK="0")
        (work / "stop-after-attempt").write_text("One exact campaign comparison attempt\n", encoding="utf-8")

    background_jar = MAC_RUNTIME / "mushroom-background.jar"
    if background_jar.is_file():
        env["JAVA_TOOL_OPTIONS"] = ('--add-exports=java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED '
                                    f'-javaagent:"{background_jar}"')

    if baritone:
        with socket.socket() as bridge_socket:
            bridge_socket.bind(("127.0.0.1", 0))
            baritone_port = bridge_socket.getsockname()[1]
        if baritone_port == port:
            raise RuntimeError("The Mac Java walking bridge needs a second loopback port")
        env.update(MUSHROOM_EXPEDITION_BARITONE_JAR=str(baritone),
                   MUSHROOM_EXPEDITION_BARITONE_PORT=str(baritone_port),
                   MUSHROOM_EXPEDITION_WALK_DRIVER="baritone")

    if promoted_cp:
        src_cp = Path(promoted_cp["dir"]).resolve()
        report_root = (QA_HOME / "mac-java-reports" / f"comparison-{revision}-{port}"
                       if comparison_archive else work / "build/playtest-reports/promoted-seed")
        dst_cp = report_root / promoted_cp["name"]
        shutil.rmtree(dst_cp, ignore_errors=True)
        dst_cp.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(src_cp, dst_cp, ignore=shutil.ignore_patterns("session.lock"))
        dst_cp = dst_cp.resolve()

        manifest_path = dst_cp / "restore.json"
        manifest_obj = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest_obj["source"] = str((dst_cp / "world").resolve())
        manifest_path.write_text(json.dumps(manifest_obj, separators=(",", ":")), encoding="utf-8")

        mem_path = dst_cp / "rewind-memory.json"
        failed_zones = list(shared_zones or [])
        if mem_path.is_file():
            with suppress(OSError, ValueError):
                old_mem = json.loads(mem_path.read_text(encoding="utf-8"))
                if isinstance(old_mem.get("failedZones"), list):
                    failed_zones = dedupe_zones(failed_zones, old_mem["failedZones"])
        rewind_start = int(attempt_offset) * 3
        mem_path.write_text(
            json.dumps({"attempts": rewind_start, "failedZones": failed_zones}, separators=(",", ":")),
            encoding="utf-8",
        )
        seed_val = str(promoted_cp["seed"])
        env["MUSHROOM_EXPEDITION_RESTORE_MANIFEST"] = str(manifest_path)
        env["MUSHROOM_EXPEDITION_REWIND_ATTEMPT"] = str(rewind_start)
        env["MUSHROOM_EXPEDITION_REWIND_MEMORY"] = str(mem_path)
    else:
        seed_val = str(seed)

    env["MUSHROOM_EXPEDITION_SEED"] = seed_val
    if side_trip:
        env.update(MUSHROOM_EXPEDITION_STAGE=side_trip["stage"],
                   MUSHROOM_EXPEDITION_CHECKPOINTS="0", MUSHROOM_EXPEDITION_TIMING="1",
                   MUSHROOM_EXPEDITION_SIDE_TRIP="1", MUSHROOM_EXPEDITION_SIDE_TRIP_ORIGIN=side_trip["origin"],
                   MUSHROOM_EXPEDITION_CLIENT_STARTUP_LOCK=str(MAC_RUNTIME / "side-trip-startup.lock"))

    with log_path.open("ab") as out:
        proc = subprocess.Popen(
            ["/bin/sh", "scripts/run-mushroom-java-survival.sh", str(jar_path)],
            cwd=str(work),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    (work / "runner.pid").write_text(f"{proc.pid}\n", encoding="utf-8")
    return {
        "host": "mac",
        "pid": proc.pid,
        "port": port,
        "policy": policy,
        "mode": mode_tag,
        "attempt_offset": attempt_offset if promoted_cp else 0,
        "seed": seed_val,
        "revision": revision,
        **({"scenario": side_trip} if side_trip else {}),
        "source_checkpoint": promoted_cp["dir"] if promoted_cp else None,
        "log": str(log_path),
    }


def refresh_windows_checkpoint():
    with suppress(OSError, ValueError, subprocess.SubprocessError):
        reporter = (BEAST_DIR / "worker-report.ps1").read_text(encoding="utf-8")
        quests_path = MULTIVERSE_DIR / "windows_quests.ps1"
        if quests_path.is_file():
            quests = quests_path.read_text(encoding="utf-8")
            script = "$includeTimeline = $false\n$worker = & {\n" + reporter + "\n} | ConvertFrom-Json\n" + quests
        else:
            script = reporter
        res = subprocess.run(
            ["/usr/bin/python3", str(SSH_HELPER)],
            input=script, text=True, capture_output=True, timeout=18, check=True
        )
        data = json.loads(res.stdout)
        if WIN_CHECKPOINT.is_file():
            with suppress(OSError, ValueError):
                old = json.loads(WIN_CHECKPOINT.read_text(encoding="utf-8"))
                for k in ("seed_selection", "scale_measurements"):
                    if k in old and k not in data:
                        data[k] = old[k]
        data["observed_at_utc"] = datetime.now(timezone.utc).isoformat()
        tmp = WIN_CHECKPOINT.with_suffix(".json.pending")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(WIN_CHECKPOINT)


def observe_host(inspect, cfg):
    try:
        return inspect(cfg)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        return {"inspection_error": type(error).__name__}


def acquire_pool_lock(lock, timeout):
    deadline = time.monotonic() + timeout
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError as error:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("The pool supervisor lock stayed busy") from error
            time.sleep(min(0.5, remaining))


def main():
    os.umask(0o077)
    BEAST_DIR.mkdir(parents=True, exist_ok=True)
    with LOCK_PATH.open("a") as lock:
        try:
            acquire_pool_lock(lock, timeout=15)
        except TimeoutError:
            print("Pool lock stayed busy for 15 seconds; skipping tick.")
            return

        cfg = load_config()
        if not cfg.get("enabled", True):
            print("Pool supervisor disabled in pool-config.json.")
            return

        java_dragon_lane = cfg.get("java_dragon_lane", False)
        if type(java_dragon_lane) is not bool:
            raise ValueError("java_dragon_lane must be a boolean")
        dispatch_paused = (BEAST_DIR / "paused").exists()
        ledger = load_ledger()
        mac = observe_host(inspect_and_reap_mac, cfg)
        windows_on_demand = cfg.get('dads_beast_os') == 'linux'
        win = ({'status': 'offline', 'reason': 'booted on demand', 'active_count': 0, 'bench_active_count': 0}
               if windows_on_demand else observe_host(inspect_and_reap_windows, cfg))
        linux_bench_reserved = benchmark_slots(cfg, 'linux')
        linux = (observe_host(lambda settings: LinuxBenchmark(settings.get('linux_benchmark')).worker('capacity'), cfg)
                 if linux_bench_reserved or windows_on_demand else None)
        win_checkpoints = win.get("checkpoints") or []
        mac_checkpoints = mac.get("checkpoints") or []
        synced = []
        if not java_dragon_lane:
            harvest_mac_rewind_memory(ledger, mac.get("latest_revision") or "")
            harvest_windows_rewind_memory(ledger, win.get("completed_promotions") or [])
            if not windows_on_demand and "inspection_error" not in win and "inspection_error" not in mac:
                with suppress(OSError, ValueError, subprocess.SubprocessError):
                    synced = sync_frontier_across_machines(win_checkpoints, mac_checkpoints)

        launched = []
        max_promos = 0 if java_dragon_lane else int(cfg.get("max_promotions_per_checkpoint", 8))
        excluded_promotions = set() if java_dragon_lane else set(cfg.get("excluded_promotion_keys", []))

        # 1. Windows worker pool ramp & frontier ratcheting
        win_target = 0 if windows_on_demand else int(cfg.get("windows_target_active", 7))
        win_ratchet_target = 0 if java_dragon_lane else int(cfg.get("ratchet_slots", 5))
        win_bench_reserved = 0 if windows_on_demand else benchmark_slots(cfg, "windows")
        win_max_starting = int(cfg.get("windows_max_starting", 2))
        win_max_per_tick = int(cfg.get("windows_max_launches_per_tick", 2))
        win_min_free = float(cfg.get("windows_min_free_gib", 6.5))
        win_available = windows_available_gib(win)
        win_min_commit = float(cfg.get("windows_min_commit_headroom_gib", 3.2))

        side_plan = windows_side_quest_plan(cfg, win_target)
        win_target = max(0, win_target - win_bench_reserved)
        win_in_flight = win.get("active_count", 0) + win.get("starting_count", 0)
        if side_plan:
            win_in_flight += win.get("pool_held_count", 0)
        win_ratchet_live = int(win.get("ratchet_live", 0))
        win_frontier_live = int(win.get("frontier_live", 0))
        win_frontier_target = 0 if java_dragon_lane else int(cfg.get("frontier_slots", max(1, win_ratchet_target - 2)))
        win_rev = win.get("latest_revision") or ""
        mac_rev = mac.get("latest_revision") or ""
        mac_fleet, windows_fleet = fleet_campaign_defaults(cfg, mac_rev, win_rev, exploration_only=java_dragon_lane)
        # Only the explicit production pins may feed exploration in the dragon lane.
        mac_rev = mac_fleet.get("revision", "" if java_dragon_lane else mac_rev)
        win_rev = windows_fleet.get("revision", "" if java_dragon_lane else win_rev)
        gate_errors = {}
        if not dispatch_paused:
            for host, revision in (("mac", mac_rev), ("windows", win_rev)):
                if host == 'windows' and windows_on_demand:
                    continue
                error = campaign_gate_error(host, revision, cfg)
                if error:
                    gate_errors[host] = error
        managed = managed_feeding_request() if not dispatch_paused else None
        side_quests = win.get("side_quests") or []
        side_live = len(side_quests)
        # A side quest worker rebuilding its next disposable world already owns
        # its slot. Only the initial warmup is a new worker admission.
        side_warmups = sum(not run["playing"] and bool((run.get("progress") or {}).get("passed"))
                           for run in side_quests)
        win_admission_starting = win.get("starting_count", 0) - side_warmups
        windows_bench_idle = max(0, win_bench_reserved - win.get("bench_active_count", 0))
        windows_memory_slots = int(min(win_available - win_min_free,
                                       win.get("commit_headroom_gib", 0) - win_min_commit) // 2.2)
        side_target = min(win_target, side_plan["slots"]) if side_plan else 0
        if windows_bench_idle > windows_memory_slots and windows_bench_idle:
            # Free one slot at a time and preserve an ordinary lane when
            # benchmark demand and ordinary Windows work share scarce memory.
            side_target = min(side_target, max(1 if win_target else 0, side_live - 1))
        main_live = win_in_flight - side_live
        main_target = win_target - side_target
        # Keep a fresh independent expedition when there are multiple campaign slots.
        if main_target > 1:
            win_ratchet_target = min(win_ratchet_target, main_target - 1)
        if side_plan and not dispatch_paused and "inspection_error" not in win:
            if win_bench_reserved and side_live > side_target:
                drain_windows_side_quest_for_benchmark(side_quests, side_target)
            else:
                advance_windows_side_quest_rotation(side_plan, side_quests)
            reserve_windows_side_quest_vacancy(side_plan, ledger, win, main_live - main_target)
        if managed and not windows_on_demand and win_in_flight >= win_target:
            reservation = reserve_windows_feeding_slot(managed, ledger, win.get("yieldable_campaigns") or [])
            if reservation:
                win["yield_for_feeding"] = reservation

        if (
            not dispatch_paused
            and not windows_on_demand
            and "inspection_error" not in win
            and (win_rev or java_dragon_lane and (managed or side_plan or cfg.get("windows_native_feeding_once")))
            and win_available >= win_min_free
            and win["commit_headroom_gib"] >= win_min_commit
            and win_admission_starting < win_max_starting
            and win_in_flight < win_target
        ):
            slots = min(win_max_per_tick, win_target - win_in_flight, win_max_starting - win_admission_starting)
            mem_slots = max(0, windows_memory_slots - windows_bench_idle)
            slots = min(slots, mem_slots)
            next_port = int(win["next_port"])
            if slots and not (BEAST_DIR / 'paused').exists():
                feeding = (launch_windows_native_feeding(managed, ledger, next_port, managed=True) if managed
                           else launch_windows_native_feeding(cfg.get("windows_native_feeding_once"), ledger, next_port))
                if feeding:
                    launched.append(feeding)
                elif feeding_needs_reserved_slot(managed, ledger, win.get("live_scheduled_ports") or []):
                    slots -= 1
                    win["feeding_slot_reserved"] = True
            if side_plan:
                side_count = min(max(0, side_target - side_live), max(0, slots - len(launched)))
                for _ in range(side_count):
                    if (BEAST_DIR / "paused").exists():
                        break
                    revision, digest, seed = native_feeding_identity(side_plan)
                    launched.append(spawn_windows_client(
                        revision, "rules", next_port + len(launched), seed,
                        feeding_snapshot=digest, managed_feeding=True, side_quests=side_plan,
                    ))
                slots = min(slots, len(launched) + max(0, main_target - main_live))
            if not java_dragon_lane and len(launched) < slots:
                fleet = launch_windows_fleet_canary(cfg.get("windows_fleet_canary"), ledger,
                                                     next_port + len(launched), win_checkpoints)
                if fleet:
                    launched.append(fleet)
            if "windows" in gate_errors:
                slots = len(launched)
            priority = launch_priority_checkpoint(
                cfg.get("windows_priority_checkpoint_once"), win_rev, win_checkpoints, ledger,
                next_port + len(launched), host="windows", rollout=windows_fleet,
            ) if not java_dragon_lane and len(launched) < slots else None
            if priority:
                launched.append(priority)
                win_ratchet_live += 1
                if MILESTONE_RANKS.get(priority["milestone"], 0) >= FRONTIER_MIN_RANK:
                    win_frontier_live += 1

            if not java_dragon_lane and len(launched) < slots:
                selected_seed = launch_priority_windows_seed(
                    cfg.get("windows_priority_seed_once"), win_rev, ledger, next_port + len(launched), windows_fleet,
                )
                if selected_seed:
                    launched.append(selected_seed)

            for idx in range(len(launched), slots if win_rev else len(launched)):
                port = next_port + idx
                want_ratchet = win_ratchet_live < win_ratchet_target and bool(win_checkpoints)
                promoted_cp = None
                attempt_offset = 0
                if want_ratchet:
                    preferred_tier = "frontier" if win_frontier_live < win_frontier_target else "mid"
                    promoted_cp, attempt_offset = select_frontier_checkpoint(
                        win_checkpoints, ledger, max_promos, win_rev,
                        excluded_keys=excluded_promotions, tier=preferred_tier,
                    )
                    if not promoted_cp and win_ratchet_live < max(1, win_ratchet_target - 1):
                        promoted_cp, attempt_offset = select_frontier_checkpoint(
                            win_checkpoints, ledger, max_promos, win_rev,
                            excluded_keys=excluded_promotions, tier="any",
                        )
                    if promoted_cp:
                        win_ratchet_live += 1
                        if MILESTONE_RANKS.get(promoted_cp.get("milestone", ""), 0) >= FRONTIER_MIN_RANK:
                            win_frontier_live += 1

                if promoted_cp:
                    promo_key = f"{promoted_cp['dog']}:{promoted_cp['milestone']}"
                    launched.append(
                        spawn_pool_campaign(
                            "windows", win_rev, port, promoted_cp["seed"], windows_fleet,
                            promoted_cp=promoted_cp, attempt_offset=attempt_offset,
                            shared_zones=shared_failed_zones(ledger, promo_key),
                        )
                    )
                else:
                    ledger["fresh_counter"] = int(ledger.get("fresh_counter", 0)) + 1
                    seed = make_seed(f"win-{win_rev}-{port}-{time.time_ns()}")
                    launched.append(spawn_pool_campaign("windows", win_rev, port, seed, windows_fleet))

        # 2. Mac worker pool ramp & frontier ratcheting
        mac_target = cfg.get("mac_target_active", 2)
        mac_target = int(mac_target) if mac_target is not None else None
        mac_ratchet_target = 0 if java_dragon_lane else int(cfg.get("mac_ratchet_slots", 2))
        mac_max_starting = int(cfg.get("mac_max_starting", 2))
        mac_max_per_tick = int(cfg.get("mac_max_launches_per_tick", 2))
        mac_min_avail = float(cfg.get("mac_min_avail_gib", 5.5))

        mac_starting = mac.get("starting_count", 0)
        mac_in_flight = mac.get("active_count", 0) + mac_starting
        if side_plan:
            mac_in_flight += mac.get("pool_held_count", 0)
        mac_ratchet_live = int(mac.get("ratchet_live", 0))
        mac_frontier_live = int(mac.get("frontier_live", 0))
        mac_frontier_target = 0 if java_dragon_lane else int(cfg.get("mac_frontier_slots", max(1, mac_ratchet_target - 1)))
        mac_memory_slots = 0
        if (not dispatch_paused and "inspection_error" not in mac and (mac_rev or java_dragon_lane)
                and mac["memory_pressure"] <= 1):
            # A starting JVM has not yet claimed its full memory allowance.
            mac_memory_slots = max(0, int((mac["avail_gib"] - mac_min_avail) // 2.5) - mac_starting)
        # An active benchmark JVM is already reflected in observed memory
        # and in-flight workers. Reserve additional capacity for unstarted slots.
        mac_bench_reserved = benchmark_slots(cfg, "mac")
        mac_bench_idle = max(0, mac_bench_reserved - mac.get("bench_active_count", 0))
        slots = min(mac_max_per_tick, mac_max_starting - mac_starting,
                    max(0, mac_memory_slots - mac_bench_idle))
        if mac_target is not None:
            slots = min(slots, mac_target - mac_in_flight - mac_bench_idle)
        mac_disk_error = None
        if slots > 0:
            try:
                if not mac_disk_has_room(QA_HOME, MAC_POOL_ROOT):
                    mac_disk_error = f"Mac Java dispatch paused at {MAC_DISK_CEILING_PERCENT}% disk usage"
            except OSError as error:
                mac_disk_error = f"Mac Java disk check failed: {error}"
            if mac_disk_error:
                mac = {**mac, "disk_admission_error": mac_disk_error}
                print(mac_disk_error, flush=True)
                slots = 0
        mac_trip_revision = None
        try:
            mac_side_trips.reconcile(MAC_RUNTIME, MAC_POOL_ROOT, ledger)
            if slots > 0:
                mac_trip_revision = mac_side_trips.plan(cfg, MAC_RUNTIME)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"Mac side quest queue unavailable: {error}", flush=True)
        if slots > 0:
            next_port = int(mac["next_port"])

            priority = None
            if not java_dragon_lane:
                priority = launch_campaign_comparison(cfg.get("mac_campaign_comparison"), ledger, next_port)
                if not priority and "mac" not in gate_errors:
                    priority = launch_priority_checkpoint(
                        cfg.get("mac_priority_checkpoint_once"), mac_rev, mac_checkpoints, ledger, next_port,
                        host="mac", rollout=mac_fleet,
                    )
            if priority:
                launched.append(priority)
                mac_ratchet_live += 1
                if MILESTONE_RANKS.get(priority["milestone"], 0) >= FRONTIER_MIN_RANK:
                    mac_frontier_live += 1

            for idx in range(int(bool(priority)), slots):
                port = next_port + idx
                if mac_trip_revision and not ledger.get("mac_side_trip") and not ledger.get("mac_trip_turn_served"):
                    trip = None
                    try:
                        trip = mac_side_trips.claim(MAC_RUNTIME, mac_trip_revision)
                        worker = spawn_mac_client(mac_trip_revision, "rules", port, trip["seed"], side_trip=trip)
                    except (OSError, ValueError, subprocess.SubprocessError) as error:
                        if trip:
                            with suppress(OSError, ValueError, subprocess.SubprocessError):
                                mac_side_trips.transact(MAC_RUNTIME, mac_trip_revision, "finish", trip["token"], "unknown", 0, 0)
                        print(f"Mac side quest could not start: {error}", flush=True)
                        mac_trip_revision = None
                    else:
                        launched.append(worker)
                        ledger["mac_side_trip"] = {**worker, "token": trip["token"]}
                        ledger["mac_trip_turn_served"] = True
                        continue
                if "mac" in gate_errors:
                    break
                if not mac_rev:
                    continue
                promoted_cp = None
                attempt_offset = 0
                tiers = () if java_dragon_lane else mac_promotion_tiers(
                    mac_ratchet_live, mac_frontier_live, mac_ratchet_target, mac_frontier_target,
                )
                for tier in tiers:
                    promoted_cp, attempt_offset = select_frontier_checkpoint(
                        mac_checkpoints, ledger, max_promos, mac_rev,
                        excluded_keys=excluded_promotions, tier=tier,
                    )
                    if promoted_cp:
                        mac_ratchet_live += 1
                        if MILESTONE_RANKS.get(promoted_cp.get("milestone", ""), 0) >= FRONTIER_MIN_RANK:
                            mac_frontier_live += 1
                        break

                if promoted_cp:
                    promo_key = f"{promoted_cp['dog']}:{promoted_cp['milestone']}"
                    launched.append(
                        spawn_pool_campaign(
                            "mac", mac_rev, port, promoted_cp["seed"], mac_fleet,
                            promoted_cp=promoted_cp, attempt_offset=attempt_offset,
                            shared_zones=shared_failed_zones(ledger, promo_key),
                        )
                    )
                else:
                    ledger["fresh_counter"] = int(ledger.get("fresh_counter", 0)) + 1
                    seed = make_seed(f"mac-{mac_rev}-{port}-{time.time_ns()}")
                    launched.append(spawn_pool_campaign("mac", mac_rev, port, seed, mac_fleet))
                if mac_trip_revision:
                    ledger["mac_trip_turn_served"] = False

        save_ledger(ledger)
        if not windows_on_demand and "inspection_error" not in win:
            refresh_windows_checkpoint()

        all_cps = [*win_checkpoints, *mac_checkpoints]
        best_cp, _ = top_checkpoint(all_cps)
        top_ms = None
        if best_cp:
            top_ms = {"milestone": milestone_for_campaign(best_cp), "seed": best_cp["seed"], "dir": best_cp["dir"]}

        summary = {
            "at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "dispatch_paused": dispatch_paused,
            "campaign_gate_errors": gate_errors,
            "campaign_default": {
                name: pin.get("policy", "fleet-hybrid") if pin else "rules"
                for name, pin in (("mac", mac_fleet), ("windows", windows_fleet))
            },
            "mac": {k: v for k, v in mac.items() if k != "checkpoints"},
            "windows": {k: v for k, v in win.items() if k not in {"checkpoints", "completed_promotions"}},
            "synced_frontiers": synced,
            "retired_terrain_count": 0 if java_dragon_lane else sum(
                len(workers) >= TERRAIN_STALL_LIMIT for workers in (ledger.get("terrain_stalls") or {}).values()
            ),
            "checkpoint_pool_size": len(win_checkpoints) + len(mac_checkpoints),
            "frontier_checkpoint": top_ms,
            "launched": launched,
            "bench_slots": {"mac": mac_bench_reserved, "windows": win_bench_reserved},
            "mac_side_trip": ledger.get("mac_side_trip"),
            "last_mac_side_trip": ledger.get("last_mac_side_trip"),
        }
        if java_dragon_lane:
            summary["java_dragon_lane"] = {
                "exploration_revision": {"mac": mac_rev or None, "windows": win_rev or None},
                "reserved_before_exploration": {"mac": mac_bench_idle, "windows": windows_bench_idle},
                "search_steering": "frozen",
            }
        if linux is not None:
            summary['linux'] = {'platform': 'linux', 'label': "Dad's Beast · Linux Java",
                                'status': 'unreachable' if 'inspection_error' in linux else 'online', **linux}
            summary['bench_slots']['linux'] = linux_bench_reserved
        if side_plan:
            mac_managed = mac_in_flight - mac.get("external_active_count", 0)
            summary["side_quest_allocation"] = {
                "windows_target": side_target,
                "windows_assigned": side_live,
                "windows_playing": sum(quest["playing"] for quest in win.get("side_quests") or []),
                "pool_target": win_target + (mac_target if mac_target is not None else mac_managed + mac_memory_slots),
                "in_flight": {"mac": mac_managed, "windows": win_in_flight},
            }
        state_pending = STATE_PATH.with_suffix(".json.pending")
        state_pending.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        state_pending.replace(STATE_PATH)
        print(json.dumps(summary))


if __name__ == "__main__":
    main()
