from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from lane_lan import ServiceNotReady, lan
from retail_pair import start_relay


class LanProxyTests(unittest.TestCase):
    def setUp(self):
        self.command = [
            "proxy", "-bind", "192.168.1.12:19132", "-lan-discover", "192.168.1.12:17551",
            "-media-client-address", "192.168.1.12", "-remote", "http://127.0.0.1:19278",
            "-lan-upstream", "127.0.0.1:7551", "-media-upstream-address", "127.0.0.1",
        ]
        endpoint = {"host": "test", "config": "test.conf"}
        self.config = {"server": endpoint, "relay": endpoint, "proxy": self.command.copy()}
        self.args = SimpleNamespace(controller_host="192.168.1.20", lan=self.config)

    def test_each_launch_uses_current_rig_route_and_preserves_vm_upstreams(self):
        launches = []

        @contextmanager
        def service(argv, path, **kwargs):
            path.touch()
            if argv[0] == "proxy":
                launches.append(argv)
            yield Mock()

        with TemporaryDirectory() as folder, patch("lane_lan.service", service), \
                patch("lane_lan.await_log", side_effect=[None, None, None, ServiceNotReady("bind"), None]), \
                patch("socket.socket") as socket:
            route = socket.return_value.__enter__.return_value
            route.getsockname.side_effect = [("192.168.1.30", 50000), ("192.168.1.31", 50001)]
            runner = SimpleNamespace(directory=Path(folder), args=self.args, report={})
            self.args.addon_dir = Path(folder)
            digest = self.config["addon_sha256"] = sha256(b"tested").hexdigest()
            (self.args.addon_dir / f"mushroom-{digest}.mcaddon").write_bytes(b"tested")
            with lan(runner, Mock()):
                self.assertEqual(runner.report["addon_sha256"], digest)
                self.assertEqual(launches, [
                    [arg.replace("192.168.1.12", address) for arg in self.command]
                    for address in ("192.168.1.30", "192.168.1.31")
                ])
                self.assertEqual(self.config["proxy"], self.command)
                self.assertEqual(route.connect.call_args.args[0][0], self.args.controller_host)

    @patch("retail_pair.await_log")
    @patch("retail_pair.service")
    @patch("socket.socket")
    def test_retail_pair_uses_the_same_route_for_windows_media(self, socket, service, _await):
        socket.return_value.__enter__.return_value.getsockname.return_value = ("192.168.1.30", 50000)
        host = {"target": "192.168.1.40:7551", "host_account": "QA", "protocol": 1}
        guest = SimpleNamespace(directory=Path("test"), args=self.args)
        start_relay(Mock(), guest, self.config, host, Mock())
        proxy = service.call_args.args[0]
        self.assertEqual(proxy[proxy.index("-lan-upstream") + 1], host["target"])
        for flag in ("-media-client-address", "-media-upstream-address"):
            self.assertEqual(proxy[proxy.index(flag) + 1], "192.168.1.30")
        self.assertEqual(self.config["proxy"], self.command)
