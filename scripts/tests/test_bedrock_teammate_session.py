import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1]
with patch.object(sys, "path", [str(SCRIPTS), *sys.path]):
    require_loopback_network = runpy.run_path(str(SCRIPTS / "run-bedrock-teammate.py"))["require_loopback_network"]


class TestPrivateTeammateNetwork(unittest.TestCase):
    def test_host_network_is_rejected_before_any_configuration(self):
        with patch.object(sys, "platform", "linux"), patch("socket.if_nameindex", return_value=[(1, "lo"), (2, "eth0")]), \
                patch("subprocess.check_output") as command:
            with self.assertRaisesRegex(RuntimeError, "private Linux network"):
                require_loopback_network()
            command.assert_not_called()

    def test_dummy_address_must_route_locally_over_loopback(self):
        for device, accepted in (("lo", True), ("qaice", False)):
            with self.subTest(device=device):
                results = [json.dumps([{"linkinfo": {"info_kind": "dummy"}}]),
                           json.dumps([{"type": "local", "dev": device}]), b"", b""]
                with patch.object(sys, "platform", "linux"), patch("socket.if_nameindex", return_value=[(1, "lo"), (2, "qaice")]), \
                        patch("subprocess.check_output", side_effect=results):
                    if accepted:
                        require_loopback_network()
                    else:
                        with self.assertRaisesRegex(RuntimeError, "private Linux network"):
                            require_loopback_network()
