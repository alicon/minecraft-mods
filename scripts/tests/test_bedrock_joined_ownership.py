"""Exercise invalid receipt shapes independently of the native ownership playtest."""

import runpy
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
SMOKE = runpy.run_path(str(SCRIPTS / "smoke-bedrock-joined-ownership.py"))
verify = SMOKE["verify"]


def inventory(eggs=1, harnesses=0, leads=0, guides=1):
    return dict(eggs=eggs, harnesses=harnesses, leads=leads, guides=guides)


def player(role, items=None):
    return dict(name=SMOKE["PLAYERS"][role], id=role, survival=True, position=dict(x=1, y=101, z=2),
                inventory=inventory(leads=2 if role == "guest" else 0) if items is None else items)


def dog(role, *, harnessed=True, seated=False, holder=None, z=0):
    return dict(id=f"dog-{role}", owner=role, position=dict(x=0, y=101, z=z),
                health=20, harnessed=harnessed, seated=seated, holder=holder)


def players_and_dogs(*, seated=False):
    return dict(owner=player("owner"), guest=player("guest"), ownerDog=dog("owner", seated=seated),
                guestDog=dog("guest", seated=seated))


def client(role, index):
    actions = ["adopt", "duplicate-adoption"]
    if role == "guest":
        actions += ["guest-harness-refused", "guest-equips-own-harness", "guest-attaches-lead", "guest-releases-lead"]
    else:
        actions += ["owner-equips-harness"]
    if index:
        actions = [f"{role}-orders-own-dog-after-rejoin"]
    return dict(role=role, member=True, dogs=["dog-guest", "dog-owner"], world=SMOKE["WORLD"].name,
                route="loopback NetherNet", gameVersion=SMOKE["PINNED_BDS_VERSION"].rsplit(".", 1)[0],
                feedback=["mushroom.owner.already_adopted"], actions=actions)


def sample_visits():
    first = dict(
        visit=1, before=dict(owner=player("owner", inventory(2, 1, 0, 0)),
                             guest=player("guest", inventory(2, 1, 2, 0)), dogs=0),
        adopted=dict(owner=dog("owner", harnessed=False), guest=dog("guest", harnessed=False)),
        duplicates=dict(owner=inventory(harnesses=1), guest=inventory(harnesses=1, leads=2), pets=["dog-guest", "dog-owner"]),
        refused=dict(attempted=True, ownerDog=dog("owner", harnessed=False), guest=inventory(harnesses=1, leads=2)),
        harnesses=dict(owner=dog("owner"), guest=dog("guest")),
        lead=dict(start=dog("owner", holder="guest"), end=dog("owner", holder="guest", z=4),
                  guestMoved=7, ownerMoved=0, recovered=2),
        atSave=players_and_dogs(),
    )
    second = dict(visit=2, entry=players_and_dogs(), after=players_and_dogs(seated=True))
    return [dict(server=server, owner=client("owner", index), guest=client("guest", index))
            for index, server in enumerate((first, second))]


class BedrockJoinedOwnershipTests(unittest.TestCase):
    def test_valid_shape_requires_both_visits(self):
        visits = sample_visits()
        verify(visits)
        for partial in ([], visits[:1], visits[:1] * 2):
            with self.subTest(partial=len(partial)), self.assertRaises(RuntimeError):
                verify(partial)

    def test_rejects_invalid_refusal_ownership_lead_eggs_or_persistence(self):
        for name, path, value in (
            ("no recorded egg use", (0, "owner", "actions"), ["duplicate-adoption", "owner-equips-harness"]),
            ("no recorded owner harness", (0, "owner", "actions"), ["adopt", "duplicate-adoption"]),
            ("adopted with a harness", (0, "server", "adopted", "owner", "harnessed"), True),
            ("missing starting gear", (0, "server", "before", "guest", "inventory", "harnesses"), 0),
            ("duplicate lost the field guide", (0, "server", "duplicates", "owner", "guides"), 0),
            ("lead gone before the walk", (0, "server", "refused", "guest", "leads"), 0),
            ("harness absent at save", (0, "server", "atSave", "guestDog", "harnessed"), False),
            ("dog still held at save", (0, "server", "atSave", "guestDog", "holder"), "owner"),
            ("harness absent after cue", (1, "server", "after", "ownerDog", "harnessed"), False),
            ("held instead of seated", (1, "server", "after", "ownerDog", "holder"), "guest"),
            ("dog sitting before the save", (0, "server", "atSave", "ownerDog", "seated"), True),
            ("missing guest harness use", (0, "server", "refused", "attempted"), False),
            ("foreign harness consumed", (0, "server", "refused", "guest", "harnesses"), 0),
            ("foreign harness accepted", (0, "server", "refused", "ownerDog", "harnessed"), True),
            ("adoption gave ownership to the other player", (0, "server", "adopted", "guest", "owner"), "owner"),
            ("wrong dog received the harness", (0, "server", "harnesses", "guest", "id"), "dog-owner"),
            ("duplicate egg spent", (0, "server", "duplicates", "guest", "eggs"), 0),
            ("old dog brought into the test", (0, "server", "before", "dogs"), 1),
            ("owner held the lead", (0, "server", "lead", "end", "holder"), "owner"),
            ("unrelated guest walk", (0, "server", "lead", "end", "position", "z"), 2),
            ("non-finite dog displacement", (0, "server", "lead", "end", "position", "z"), float("nan")),
            ("negative owner displacement", (0, "server", "lead", "ownerMoved"), -1),
            ("non-finite guest walk", (0, "server", "lead", "guestMoved"), float("inf")),
            ("lost inventory", (1, "server", "entry", "guest", "inventory", "eggs"), 0),
            ("lost harness", (1, "server", "entry", "ownerDog", "harnessed"), False),
            ("different dog on rejoin", (1, "server", "entry", "ownerDog", "id"), "other-dog"),
            ("owners share a dog observation from a previous run", (1, "guest", "dogs"), ["old-dog"]),
            ("wrong seat state after rejoin", (1, "server", "after", "ownerDog", "seated"), False),
            ("missing refusal feedback", (0, "guest", "feedback"), []),
        ):
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                altered = sample_visits()
                node = altered
                for key in path[:-1]:
                    node = node[key]
                node[path[-1]] = value
                verify(altered)

    def test_the_released_lead_must_be_recovered_on_both_routes(self):
        visits = sample_visits()
        verify(visits)
        for count in (None, 0, 1, 3):
            with self.subTest(count=count), self.assertRaisesRegex(RuntimeError, "pick up their released lead"):
                visits[0]["server"]["lead"]["recovered"] = count
                verify(visits)
