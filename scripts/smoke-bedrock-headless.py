"""Run the playtest harness twice against a fresh NetherNet BDS world on Linux."""
import argparse
import os
from pathlib import Path
import queue
import shlex
import socket
import subprocess
import tempfile
import threading

from bedrock_smoke import SmokeWorld, collect_output, expect_line, prepare_server


def smoke(archive, artifacts):
    root = Path(__file__).resolve().parents[1]
    artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="bedrock-rejoin-") as temporary:
        server_dir = Path(temporary)
        world = SmokeWorld("Headless harness pasture", "", "", "")
        prepare_server(archive, server_dir, world, transport="nethernet")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        properties = server_dir / "server.properties"
        settings = properties.read_text().replace("allow-list=true", "allow-list=false")
        properties.write_text(settings + f"online-mode=false\nserver-ip=127.0.0.1\nserver-port={port}\n")
        prefix = shlex.split(os.environ.get("MUSHROOM_BEDROCK_SERVER_PREFIX", ""))
        with subprocess.Popen([*prefix, str(server_dir / "bedrock_server")], cwd=server_dir,
                              env={**os.environ, "LD_LIBRARY_PATH": str(server_dir)}, text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as server:
            lines = queue.Queue()
            reader = threading.Thread(target=collect_output, args=(server.stdout, lines), daemon=True)
            reader.start()
            try:
                expect_line(lines, "Server started.", startup_timeout=90)
                subprocess.run(["node", "tools/playtest-harness/src/cli.js", "--scenario", "bedrock-rejoin",
                                "--bds-port", str(port), "--artifacts-dir", str(artifacts)], cwd=root,
                               env={**os.environ, "BEDROCK_TEST_REALM_ID": ""}, timeout=215, check=True)
                for _ in range(2):
                    expect_line(lines, "Player Spawned: PicklesBot", startup_timeout=10)
                    expect_line(lines, "Player disconnected: PicklesBot", startup_timeout=10)
            finally:
                if server.poll() is None:
                    try:
                        server.stdin.write("stop\n")
                        server.stdin.flush()
                        server.wait(timeout=30)
                    except (BrokenPipeError, subprocess.TimeoutExpired):
                        server.kill()
                        server.wait()
                reader.join(timeout=5)
            if server.returncode:
                raise RuntimeError(f"Bedrock server exited with code {server.returncode}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--artifacts-dir", type=Path, required=True)
    args = parser.parse_args()
    smoke(args.archive, args.artifacts_dir.resolve())
