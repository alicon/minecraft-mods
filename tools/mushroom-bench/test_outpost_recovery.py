import unittest
from outpost_recovery import assess


def observe(*ranges, health=20):
    return dict(action='observe', observation=dict(health=health, dead=health <= 0, threats=[
        dict(type='minecraft:pillager', distance=d, lineOfSight=True) for d in ranges]))


LOG = dict(action='get_inventory', observation=dict(slots=[dict(id='minecraft:oak_log', count=1)]))
PASS = 'Expedition Survival stone passed: dog=abc owner=xyz ticks=12000\n'
REOPEN = 'Expedition Survival stone reopened: dog=abc owner=xyz'
CONTACT = observe(4.5, 5.5)


class OutpostRecovery(unittest.TestCase):
    def test_quiet_or_already_supplied_run_cannot_prove_escape(self):
        for rows in ([observe(), LOG], [observe(5), LOG], [LOG, CONTACT, observe(), LOG]):
            self.assertEqual(assess(rows, PASS + REOPEN)['result'], 'inconclusive')

    def test_crossfire_requires_clear_view_then_wood_and_same_pair_after_reload(self):
        rows = [CONTACT, observe(9, health=14), observe(), LOG]
        for log in ['', PASS, PASS + REOPEN.replace('abc', 'def'), PASS + REOPEN.replace('xyz', 'uvw')]:
            self.assertEqual(assess(rows, log)['result'], 'incomplete')
        for broken in ([CONTACT, LOG, observe(), LOG], [CONTACT, observe(), CONTACT, LOG],
                       [CONTACT, observe(), LOG, observe(health=0)]):
            self.assertNotEqual(assess(broken, PASS + REOPEN)['result'], 'pass')
        self.assertEqual(assess(rows, PASS + REOPEN)['result'], 'pass')

    def test_cojzlh_died_after_repeated_hits(self):
        result = assess([CONTACT, observe(7, 8, health=5), observe(6, 7, health=0)], '')
        self.assertEqual(result['result'], 'death')
        self.assertEqual(result['contact_line'], 1)
        self.assertEqual(result['min_health'], 0)
