#!/usr/bin/env python3
"""Read fleet health and control the three local Multiverse web services."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import plistlib
import socket
import sqlite3
import sys

from supervisor import QA_HOME, inspect_job, job_target, launchctl, start_job

try:
    from control import status
except ModuleNotFoundError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mushroom-multiverse"))
    from control import status

WEB_JOBS = tuple(f"com.alicon.mushroom-multiverse-{part}" for part in ("web", "origin", "tunnel"))


class WebServices:
    def __init__(self, home, agents):
        self.agents = agents
        self.parked = home / "menu-bar/web-agent-plists"

    def plist(self, label, at_login):
        return (self.agents if at_login else self.parked) / (label + ".plist")

    def locations(self):
        locations = {}
        for label in WEB_JOBS:
            candidates = [candidate for at_login in (True, False) if (candidate := self.plist(label, at_login)).exists()]
            if len(candidates) != 1 or candidates[0].is_symlink():
                raise RuntimeError(f"Expected one installed launch file for {label}.")
            path = candidates[0]
            with path.open("rb") as source:
                if plistlib.load(source).get("Label") != label:
                    raise RuntimeError(f"The installed launch file for {label} does not match.")
            locations[label] = path
        return locations

    def start_at_login(self, enabled):
        self.parked.mkdir(mode=0o700, parents=True, exist_ok=True)
        locations = self.locations()
        moved = []
        try:
            for label, source in locations.items():
                destination = self.plist(label, enabled)
                if source != destination:
                    source.rename(destination)
                    moved.append((source, destination))
        except OSError:
            for source, destination in reversed(moved):
                destination.rename(source)
            raise

    def start(self):
        paths = self.locations()
        for label, path in paths.items():
            state = inspect_job(label)
            if state is None:
                result = launchctl("bootstrap", f"gui/{os.getuid()}", str(path))
                if result is None or result.returncode:
                    raise RuntimeError(f"Could not load {label}.")
            elif not state and not start_job(label):
                raise RuntimeError(f"Could not start {label}.")

    def stop(self):
        self.locations()
        for label in reversed(WEB_JOBS):
            if inspect_job(label) is None:
                continue
            result = launchctl("bootout", job_target(label))
            if (result is None or result.returncode) and inspect_job(label) is not None:
                raise RuntimeError(f"Could not stop {label}.")

    def status(self):
        states = [inspect_job(label) for label in WEB_JOBS]
        try:
            locations = self.locations()
            modes = {path.parent == self.agents for path in locations.values()}
            at_login = modes.pop() if len(modes) == 1 else None
            detail = ""
        except (OSError, ValueError, RuntimeError) as error:
            at_login = None
            detail = str(error)
        local = responding(8764)
        origin = responding(8765)
        if all(states) and local and origin:
            label, tone = "Running", "healthy"
        elif not any(state is not None for state in states) and not (local or origin):
            label, tone = "Stopped", "idle"
        else:
            label, tone = "Starting or partially available", "waiting"
        return dict(status_label=label, tone=tone, at_login=at_login, detail=detail,
                    running=any(state is not None for state in states) or local or origin,
                    available=not detail)


def responding(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.4):
            return True
    except OSError:
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("snapshot", "start", "stop", "login-on", "login-off"))
    args = parser.parse_args()
    services = WebServices(QA_HOME, Path.home() / "Library/LaunchAgents")
    if args.action == "snapshot":
        try:
            runners = status(QA_HOME)["runners"]
            error = None
        except (OSError, sqlite3.Error):
            runners = []
            error = "QA runner status unavailable"
        print(json.dumps({"web": services.status(), "runners": runners, "runner_error": error}))
        return
    lock = QA_HOME / "menu-bar/services.lock"
    lock.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with lock.open("a") as lease:
        fcntl.flock(lease, fcntl.LOCK_EX)
        if args.action == "start":
            services.start()
        elif args.action == "stop":
            services.stop()
        else:
            services.start_at_login(args.action == "login-on")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError) as error:
        sys.exit(str(error))
