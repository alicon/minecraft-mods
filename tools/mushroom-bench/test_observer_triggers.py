from datetime import datetime, timedelta, timezone
import unittest

from observer_triggers import ObserverTriggers


class ObserverTriggerTests(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 12, 4, 2, 33, tzinfo=timezone.utc)
        self.triggers = ObserverTriggers(self.start)

    def test_health_drop_uses_the_prior_peak_at_the_inclusive_tick_limit(self):
        self.assertEqual(self.triggers.sample(self.start, 100, 20), ())
        self.assertEqual(self.triggers.sample(self.start, 240, 14), ())
        self.assertEqual(self.triggers.sample(self.start, 300, 12), ('health-drop',))
        self.assertEqual(self.triggers.sample(self.start, 300, 4), ())
        self.assertEqual(self.triggers.sample(self.start, 301, 7), ())
        self.assertEqual(self.triggers.sample(self.start, 302, 5), ('health-drop',))

    def test_periodic_capture_uses_elapsed_time_and_player_violations_fire_once(self):
        self.assertEqual(self.triggers.sample(self.start + timedelta(minutes=19), 1000, 20), ())
        self.assertEqual(self.triggers.sample(self.start + timedelta(minutes=20), 1001, 20), ('periodic',))
        self.assertEqual(self.triggers.sample(self.start + timedelta(minutes=21), 1002, 20), ())
        event = {'subject': 'player', 'tick': 1002, 'id': 'P5-loop'}
        self.assertEqual(self.triggers.violation(event | {'subject': 'mushroom'}), ())
        self.assertEqual(self.triggers.violation(event), ('P5-loop',))
        self.assertEqual(self.triggers.violation(event), ())
        self.assertEqual(self.triggers.violation(event | {'tick': 1202}), ('P5-loop',))

    def test_wall_clock_keeps_observing_when_a_controller_stops_emitting_samples(self):
        self.assertEqual(self.triggers.periodic(self.start + timedelta(minutes=20)), ())
        self.assertEqual(self.triggers.sample(self.start, 100, 20), ())
        at = self.start + timedelta(minutes=20)
        self.assertEqual(self.triggers.periodic(at), ('periodic',))
        self.assertEqual(self.triggers.sample(at, 101, 19), ())
        self.assertEqual(self.triggers.periodic(at + timedelta(minutes=20)), ('periodic',))
