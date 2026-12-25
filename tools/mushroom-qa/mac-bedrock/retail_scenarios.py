"""Read shared assignments and verify retail-only gameplay from fresh content log markers."""

from contextlib import closing
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import time
from zipfile import ZipFile

PLATFORM = "Mac · Bedrock"
ADOPTION = "mac-bedrock:sleep-adoption"
TRAIL = "mac-bedrock:companion-trail"
TRAIL_ID = "adopt-feed-and-travel"
TRAIL_TITLE = "Adopt, feed, and explore with Mushroom"
DOG_FAILURES = {
    "TEST DOG MISSING": ("M1-exists", "The original Mushroom was missing or dead."),
    "TEST DOG IDENTITY": ("M2-identity", "The retail fixture found a changed identity or extra dog."),
    "TEST DOG CARE": ("M6-care", "Mushroom did not keep his verified health after reopening."),
}


class Blocked(RuntimeError):
    pass


class UnreadableFrame(Blocked):
    pass


class SilentHelper(Blocked):
    # A helper exited nonzero without a message, even after asking again. A bounded wait keeps asking.
    pass


class GameplayFailure(Blocked):
    def __init__(self, message, invariant=None):
        super().__init__(message)
        self.invariant = invariant


@dataclass(frozen=True)
class Assignment:
    id: str
    scenario: str
    title: str
    seed: int
    fixture: Path
    sha256: str
    adapter: str = ADOPTION
    draw: dict = None
    expected_novelty: dict = None

    @property
    def metadata(self):
        selection = {"draw": self.draw, "expected_novelty": self.expected_novelty} if self.draw else {}
        return {**({"assignment_id": self.id} if self.id else {}), "scenario_id": self.scenario,
                "seed": self.seed, **selection}


def trail_history(previous, config, revision, now):
    fixture = (config.get("scenario_fixtures") or {}).get(TRAIL) or {}
    key = [revision, config.get("client"), fixture.get("sha256")]
    prior = previous.get("trail_history", {})
    times = prior.get("played", {}) if prior.get("key") == key else {}
    return {"key": key, "played": {route: at for route, at in times.items() if now - 6 * 3600 < at <= now}}


def generated_trail(fixtures, history):
    fixture = fixtures.get(TRAIL)
    if not fixture:
        return None
    # companion-trail.js uses seed % 3 east and seed % 2 south. Six seeds cover
    # every distinct path. Rank recently played paths below unseen ones.
    start = time.time_ns() % 6
    order = [str(1 + (start + offset) % 6) for offset in range(6)]
    gains = {route: 0.0 if route in history["played"] else 1.0 for route in order}
    route = max(gains, key=gains.get)
    if not gains[route]:
        return None
    return Assignment("", TRAIL_ID, TRAIL_TITLE, int(route), Path(fixture["fixture"]), fixture["sha256"],
                      TRAIL, draw={"axis": "trail-route", "seed": start}, expected_novelty=gains)


def pending_assignment(home, fixtures):
    path = home.parent / "multiverse/audit.sqlite3"
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        rows = db.execute(
            "SELECT id,meta FROM records WHERE kind='qa-assignment' AND platform=? "
            "AND NOT EXISTS (SELECT 1 FROM records AS evidence WHERE evidence.kind='evidence' "
            "AND json_extract(evidence.meta,'$.assignment_id')=records.id) ORDER BY at,id", (PLATFORM,)
        ).fetchall()
    for key, metadata in rows:
        if not re.fullmatch(r"[a-f0-9]{24}", key):
            continue
        selected = json.loads(metadata).get("selection", {})
        seed, adapter = selected.get("seed"), selected.get("launch")
        if adapter not in (ADOPTION, TRAIL) or adapter not in fixtures or type(seed) is not int or not 0 <= seed < 1_000_000_000:
            continue
        claim = home / "assignments" / f"{key}.json"
        if claim.is_file():
            run = json.loads(claim.read_text()).get("run", "")
            if re.fullmatch(r"mac-bedrock-[0-9TZ]+", run) and (home / "evidence" / run / "mac-bedrock-result.json").is_file():
                continue
        receipt = fixtures[adapter]
        return Assignment(key, selected["scenario"], selected["title"], seed,
                          Path(receipt["fixture"]), receipt["sha256"], adapter)
    return None


def reject_gameplay_failure(labels, fallback):
    for label, (invariant, message) in DOG_FAILURES.items():
        if label in labels:
            raise GameplayFailure(message, invariant)
    if "TEST ERROR" in labels:
        raise GameplayFailure(fallback)


def expect_phase(session, name, label, *, seconds=55, advanced=None, allow_loading=False):
    guide_dismissed = False

    def observed():
        nonlocal guide_dismissed
        rows = session.read_fixture(f"scenario-{name}", allow_loading=allow_loading)
        labels = [" ".join(row["text"].upper().split()) for row in rows]
        reject_gameplay_failure(labels, "The assigned retail fixture displayed a gameplay assertion failure.")
        for text in labels:
            if text == label or text == advanced:
                return text
            if text == "MUSHROOM FIELD GUIDE" and not guide_dismissed:
                session.ui("key", "escape")
                guide_dismissed = True
        return False

    result = session.waits_for(observed, f"Retail HUD did not confirm {label}.", seconds=seconds)
    session.progress = "scenario-" + name
    return result


def seeded_trail(archive, output, seed):
    probe = "behavior_packs/bedrock_smoke_test/scripts/probe.js"
    marker = b"const TRAIL_SEED = -1;"
    script = Path(__file__).with_name("companion-trail.js").read_bytes()
    if script.count(marker) != 1:
        raise Blocked("The installed trail probe has no unique seed marker.")
    script = script.replace(marker, f"const TRAIL_SEED = {seed};".encode())
    with ZipFile(archive) as source:
        if source.namelist().count(probe) != 1 or source.read(probe).count(marker) != 1:
            raise Blocked("The pinned retail fixture has no unique trail configuration.")
        with ZipFile(output, "w") as trial:
            for entry in source.infolist():
                content = script if entry.filename == probe else source.read(entry)
                trial.writestr(entry, content)
    return output


def exercise_trail(session):
    for label, next_label, key in [
        ("TEST WALK EAST", "TEST WALK SOUTH", "w"),
        ("TEST WALK SOUTH", "TEST WALK WEST", "d"),
        ("TEST WALK WEST", "TEST TRAIL VERIFIED", "s"),
    ]:
        session.publish("playing", f"{label.replace('TEST ', '').title()} and verify that the original Mushroom follows.")
        for pulse in range(18):
            try:
                rows = session.read_fixture(f"scenario-trail-{key}-{pulse:02}")
            except (UnreadableFrame, SilentHelper):
                # A silent helper or unreadable frame skips one pulse, like a player glancing away; the loop stays bounded.
                time.sleep(.3)
                continue
            texts = {" ".join(row["text"].upper().split()) for row in rows}
            reject_gameplay_failure(texts, "The retail fixture detected a problem during the companion trail.")
            if next_label in texts:
                session.progress = next_label.casefold().replace(" ", "-")
                break
            if label in texts:
                session.ui("key", key)
            time.sleep(.3)
        else:
            raise Blocked(f"Native movement did not confirm {next_label}.")
    session.save()
    session.enter(expect_position=False)
    expect_phase(session, "trail-reopened", "TEST TRAIL SAVED", seconds=110, allow_loading=True)
    return ["same dog follows on three native trail legs", "trail position and original dog saved across reopening"]


def adoption_use_key(session):
    options = session.world.parent.parent / "minecraftpe/options.txt"
    try:
        settings = dict(line.split(":", 1) for line in options.read_text().splitlines() if ":" in line)
    except OSError as error:
        raise Blocked("The signed-in QA client's keyboard settings are unavailable.") from error
    prefix = "keyboard_type_1_key." if settings.get("ctrl_fullkeyboardgameplay") == "1" else "keyboard_type_0_key."
    keys = {"67": "c", "69": "e"}
    use = keys.get(settings.get(prefix + "use"))
    inventory = keys.get(settings.get(prefix + "inventory"))
    if not use or use == inventory or inventory != session.config.get("inventory_key", "c"):
        raise Blocked("Configure distinct QA bindings for Use and Inventory on C and E, "
                      "and set the runner's inventory key to match.")
    return use


def exercise_adoption(session, assignment):
    if hashlib.sha256(assignment.fixture.read_bytes()).hexdigest() != assignment.sha256:
        raise Blocked("The retail assignment fixture failed its integrity check.")
    use = adoption_use_key(session)
    trail = assignment.adapter == TRAIL
    fixture = (seeded_trail(assignment.fixture, session.out / "generated-trail.mcworld", assignment.seed)
               if trail else assignment.fixture)
    session.prepare_fixture(fixture)
    session.enter(expect_position=False)
    expect_phase(session, "ready", "TEST BED READY", seconds=110, allow_loading=True)
    session.publish("playing", "Placing the bed with the retail Survival controls.")
    session.ui("key", use)
    adopted = "TEST DOG ADOPTED"
    phase = expect_phase(session, "placed", "TEST BED PLACED", advanced=adopted)
    if phase != adopted:
        session.publish("playing", "Sleeping in the placed bed and checking adoption.")
        session.ui("key", use)
    phase = expect_phase(session, "adopted", adopted, advanced="TEST MEAL VERIFIED")
    if phase != "TEST MEAL VERIFIED":
        session.publish("playing", "Feeding the adopted Mushroom and checking that he healed.")
        session.ui("key", use)
    expect_phase(session, "fed", "TEST MEAL VERIFIED")
    session.save()
    session.enter(expect_position=False)
    expect_phase(session, "reopened", "TEST REOPEN VERIFIED", seconds=110, allow_loading=True,
                 advanced="TEST WALK EAST" if trail else None)
    verified = ["native bed placement", "sleep adoption", "native feeding", "same dog and health after reopen"]
    if trail:
        verified.extend(exercise_trail(session))
    session.save()
    receipt = {"food_spent": 1, "verified": verified}
    if trail:
        receipt["generated_fixture_sha256"] = hashlib.sha256(fixture.read_bytes()).hexdigest()
    return receipt
