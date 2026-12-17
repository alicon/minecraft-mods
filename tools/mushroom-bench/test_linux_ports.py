"""Linux benchmark clients start in parallel before either bridge begins listening."""

import errno
import unittest
from unittest.mock import patch

from linux_job import bridge_ports


class LinuxBridgeTests(unittest.TestCase):
    def test_two_bridges_for_each_slot_stay_distinct_during_client_startup(self):
        # ZDn2s7: neither JVM has bound its ports yet.
        with patch('linux_job.socket.socket'):
            ports = [port for slot in range(12) for port in bridge_ports(slot, 2)]
        self.assertEqual(len(ports), 24)
        self.assertEqual(len(set(ports)), len(ports))
        self.assertTrue(all(1024 <= n < 32768 for n in ports))

    def test_previous_connection_can_still_be_closing(self):
        with patch('linux_job.socket.socket') as socket:
            probe = socket.return_value.__enter__.return_value
            probe.bind.side_effect = [OSError(errno.EADDRINUSE, 'busy'), None, None]
            ready = bridge_ports(7, 2)
            tried = [call.args[0] for call in probe.bind.call_args_list]
        self.assertEqual(len(set(tried)), 3)
        self.assertEqual(tried[1:], [('127.0.0.1', port) for port in ready])

    def test_failed_probe_cannot_hijack_another_slot(self):
        with patch('linux_job.socket.socket') as socket:
            probe = socket.return_value.__enter__.return_value
            probe.bind.side_effect = OSError(errno.EADDRINUSE, 'busy')
            with self.assertRaisesRegex(RuntimeError, 'slot 7'):
                bridge_ports(7, 1)
            tried = {call.args[0][1] for call in probe.bind.call_args_list}
            probe.bind.side_effect = None
            self.assertTrue(tried.isdisjoint(bridge_ports(8, 2)))
