import re
import selectors
import socket
import subprocess
import sys
import unittest
from pathlib import Path


@unittest.skipUnless(sys.platform.startswith("linux"), "Uses the Linux guest UDP socket table")
class LaneMediaTests(unittest.TestCase):
    def test_relay_reaches_only_the_game_process_and_withdraws_on_exit(self):
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
            try:
                route.connect(("192.0.2.1", 9))
            except OSError as error:
                self.skipTest(f"No non-loopback IPv4 route available: {error}")
            local_address = route.getsockname()[0]
        echo = """\
import socket, sys
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as game:
    game.bind((sys.argv[1], 0))
    game.settimeout(8)
    payload, sender = game.recvfrom(512)
    game.sendto(payload + b'-from-game', sender)
"""
        helper = Path(__file__).with_name("lane_media.py")
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as unrelated:
            unrelated.bind((local_address, 0))
            with subprocess.Popen(
                [sys.executable, str(helper), sys.executable, "-c", echo, local_address],
                stdout=subprocess.PIPE,
            ) as process:
                try:
                    with selectors.DefaultSelector() as selector:
                        selector.register(process.stdout, selectors.EVENT_READ)
                        self.assertTrue(selector.select(5), "Relay did not start")
                    line = process.stdout.readline().decode().strip()
                    match = re.fullmatch(r"MUSHROOM_SWITCH_MEDIA_FORWARD ([\d.]+):(\d+)", line)
                    self.assertIsNotNone(match, line)
                    self.assertEqual(match[1], local_address)
                    game_port = int(match[2])
                    self.assertNotEqual(game_port, unrelated.getsockname()[1])
                    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
                        client.settimeout(3)
                        client.sendto(b"test-media", ("127.0.0.1", game_port))
                        self.assertEqual(client.recvfrom(512), (b"test-media-from-game", ("127.0.0.1", game_port)))
                    self.assertEqual(process.wait(timeout=3), 0)
                    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as withdrawn:
                        withdrawn.bind(("127.0.0.1", game_port))
                finally:
                    if process.poll() is None:
                        process.terminate()
                        process.wait(timeout=3)
