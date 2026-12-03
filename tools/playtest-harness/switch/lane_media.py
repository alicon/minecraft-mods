"""Expose a disposable Bedrock server's NetherNet media to Lima localhost forwarding."""

from contextlib import ExitStack
from pathlib import Path
import selectors
import signal
import socket
import subprocess
import sys
import time


def game_media_endpoints(pid, port_range):
    process = Path("/proc") / str(pid)
    try:
        descriptors = list((process / "fd").iterdir())
        udp_table = (process / "net/udp").read_text().splitlines()[1:]
    except FileNotFoundError:
        return set()

    owned = set()
    for descriptor in descriptors:
        try:
            target = str(descriptor.readlink())
        except FileNotFoundError:
            continue
        if target.startswith("socket:["):
            owned.add(target[8:-1])

    endpoints = set()
    for row in udp_table:
        _, local, _, state, _, _, _, _, _, inode, *_ = row.split()
        if inode not in owned or state != "07":
            continue
        address, port_hex = local.split(":")
        ip_address = socket.inet_ntoa(int(address, 16).to_bytes(4, sys.byteorder))
        port = int(port_hex, 16)
        if ip_address != "0.0.0.0" and not ip_address.startswith("127.") and port in port_range:
            endpoints.add((ip_address, port))
    return endpoints


class MediaRelay:
    def __init__(self, selector, target):
        self.client = None
        with ExitStack() as sockets:
            self.listener = sockets.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
            self.listener.bind(("127.0.0.1", target[1]))
            self.upstream = sockets.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
            self.upstream.connect(target)
            self.listener.setblocking(False)
            self.upstream.setblocking(False)
            selector.register(self.listener, selectors.EVENT_READ, self.to_game)
            sockets.callback(selector.unregister, self.listener)
            selector.register(self.upstream, selectors.EVENT_READ, self.to_client)
            sockets.callback(selector.unregister, self.upstream)
            self.resources = sockets.pop_all()

    def to_game(self):
        packet, sender = self.listener.recvfrom(65535)
        if self.client is None:
            self.client = sender
        if sender == self.client:
            self.upstream.send(packet)

    def to_client(self):
        packet = self.upstream.recv(65535)
        if self.client is not None:
            self.listener.sendto(packet, self.client)

    def close(self):
        self.resources.close()


def run_bedrock(command):
    low, high = map(int, Path("/proc/sys/net/ipv4/ip_local_port_range").read_text().split())
    port_range = range(low, high + 1)
    game = subprocess.Popen(command)

    def forward_signal(signum, _frame):
        game.send_signal(signum)

    previous_term = signal.signal(signal.SIGTERM, forward_signal)
    bridges = {}
    try:
        with selectors.DefaultSelector() as selector:
            try:
                next_refresh = 0
                while game.poll() is None:
                    now = time.monotonic()
                    if now >= next_refresh:
                        active = game_media_endpoints(game.pid, port_range)
                        for endpoint in bridges.keys() - active:
                            bridges.pop(endpoint).close()
                        for endpoint in sorted(active - bridges.keys()):
                            try:
                                bridges[endpoint] = MediaRelay(selector, endpoint)
                            except OSError:
                                # A port may already be forwarded or close during enumeration.
                                continue
                            print(f"MUSHROOM_SWITCH_MEDIA_FORWARD {endpoint[0]}:{endpoint[1]}", flush=True)
                        next_refresh = now + 0.1
                    for key, _ in selector.select(timeout=max(0, next_refresh - time.monotonic())):
                        try:
                            key.data()
                        except (BlockingIOError, ConnectionRefusedError):
                            continue
            finally:
                for bridge in bridges.values():
                    bridge.close()
    finally:
        signal.signal(signal.SIGTERM, previous_term)
        if game.poll() is None:
            game.terminate()
            try:
                game.wait(timeout=5)
            except subprocess.TimeoutExpired:
                game.kill()
                game.wait()
    return game.returncode if game.returncode >= 0 else 128 - game.returncode


if __name__ == "__main__":
    sys.exit(run_bedrock(sys.argv[1:]))
