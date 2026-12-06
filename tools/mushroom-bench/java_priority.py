"""Choose Java QA coverage from scored native evidence and relevant source changes."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
import json
from math import exp, log1p
from pathlib import Path
import re
import subprocess

from regression_guards import END_ENTRY, END_ENTRY_SPOT_CHECK_SECONDS, end_entry_gate_trigger
from results import read_log


ROOT = Path(__file__).resolve().parents[2]
CHURN_SCALE = 100
CHURN_WEIGHT = 0.20
STALENESS_WEIGHT = 0.015
WEIGHT_FLOOR = 0.13
MAINTENANCE_SHARE = 0.05
WEEK = END_ENTRY_SPOT_CHECK_SECONDS
LANES = {'mac': 'Mac · Java', 'linux': 'Linux · Java', 'windows': 'Windows · Java'}
NATIVE_RUNNER_PATHS = (
    'scripts/run-mushroom-java-survival.ps1', 'mods/playtest-bridge', 'tools/mushroom-bench/fixture-adapters',
    'tools/mushroom-bench/fixtures.py', 'tools/mushroom-bench/results.py', 'tools/mushroom-bench/worker.py',
    'tools/mushroom-bench/windows-trial.ps1', 'tools/mushroom-bench/linux_job.py',
)
RUNTIME_PATHS = (
    'tools/playtest-harness', 'mods/mushroom-the-yorkie', 'scripts/run-mushroom-java-survival.sh',
    'gradle/fabric-mod.gradle', 'gradle.properties', 'tools/mushroom-bench/segments.json',
    *NATIVE_RUNNER_PATHS,
)
# Only list files with a narrow, known consumer. Shared and unfamiliar runtime
# paths count for every phase so new code cannot silently drop coverage.
STAGE_FILES = {
    'expedition-portal-cast.mjs': {'S3-portal', 'S4-blaze', 'S5-eyes', 'S8-dragon'},
    'expedition-end-entry.mjs': {'S5-eyes', END_ENTRY, 'S7-crystals', 'S8-dragon'},
    'ExpeditionEndEntryClientScenario.java': {END_ENTRY},
    'ExpeditionEyeRouteClientScenario.java': {'S5-eyes', END_ENTRY},
    'expedition-end-crystals.mjs': {'S7-crystals', 'S8-dragon'},
    'ExpeditionEndCrystalClientScenario.java': {'S7-crystals'},
    'expedition-dragon-fight.mjs': {'S4-blaze', 'S5-eyes', 'S7-crystals', 'S8-dragon'},
}
SOURCE_REVISION = re.compile(r'Revision ([0-9a-f]{40})(?:,|$)')
TICK_RATE = re.compile(r'Tick rate \| (\d+)')
FROZEN_STAGE = re.compile(r'S[0-8]-[a-z-]+')


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True, stderr=subprocess.DEVNULL).strip()


def affects(path, scenario):
    file = Path(path).name
    if file == 'ExpeditionWorldVariety.java':
        # World mutations in this fixture helper require a creative preset.
        return FROZEN_STAGE.fullmatch(scenario) is None
    return scenario in STAGE_FILES.get(file, (scenario,))


@lru_cache(maxsize=512)
def runtime_diff(before, after):
    output = git('diff', '--numstat', '--no-renames', before, after, '--', *RUNTIME_PATHS)
    files = []
    for line in output.splitlines():
        added, removed, path = line.split('\t', 2)
        basename = Path(path).name
        if (basename.endswith(('.test.js', '.test.mjs', '.md'))
                or ('/src/test/' in path or '/bedrock/' in path)):
            continue
        lines = int(added) + int(removed) if added.isdecimal() and removed.isdecimal() else CHURN_SCALE
        files.append((path, lines))
    return tuple(files)


@lru_cache(maxsize=2048)
def changed_lines(before, after, scenario):
    if before == after:
        return 0
    if not before or not after:
        return CHURN_SCALE
    try:
        files = [(path, lines) for path, lines in runtime_diff(before, after) if affects(path, scenario)]
        if scenario == END_ENTRY:
            if not end_entry_gate_trigger(git, before, after, [path for path, _ in files], ()):
                return 0
        return sum(lines for _, lines in files)
    except subprocess.CalledProcessError:
        # A pruned or shallow checkout cannot establish that a test is unchanged.
        return CHURN_SCALE


@lru_cache(maxsize=16384)
def historical_revision(report):
    line = read_log(Path(report), 'source-build.txt').strip().splitlines()
    match = SOURCE_REVISION.match(line[0]) if line else None
    return match[1] if match else None


@lru_cache(maxsize=16384)
def historical_rate(report):
    try:
        with (Path(report) / 'playtest.log').open(encoding='utf-8', errors='replace') as stream:
            marker = TICK_RATE.search(stream.read(16384))
            return int(marker[1]) if marker else 20
    except OSError:
        return 20


@dataclass(frozen=True)
class Evidence:
    outcome: str
    at: float
    revision: str | None
    inputs: dict
    world: str | None = None
    rate: int = 20


@dataclass(frozen=True)
class Weight:
    weight: float
    pass_rate: float
    churn: int
    stale: float
    last: float | None
    consistent: str | None
    observations: int

    @property
    def faded(self):
        return (self.consistent is not None and self.churn == 0
                and self.pass_rate * (1 - self.pass_rate) <= WEIGHT_FLOOR)

    @property
    def spot_due(self):
        return self.consistent == 'pass' and self.stale >= 1


def learning_weight(pass_rate):
    return pass_rate * (1 - pass_rate)


def priority(rows, revision, scenario, at, *, minimum=5, diversity=1, inputs=None):
    """Use only unchanged, consistent evidence to retire ordinary coverage."""
    wins, losses = 0.0, 0.0
    unchanged = defaultdict(set)
    counts = defaultdict(int)
    latest, churn = None, 0
    for row in rows:
        lines = changed_lines(row.revision, revision, scenario)
        if not row.revision and inputs and row.inputs == inputs:
            lines = 0
        discount = exp(-lines / CHURN_SCALE)
        if row.outcome == 'pass':
            wins += discount
        else:
            losses += discount
        if lines == 0:
            unchanged[row.outcome].add(row.world or row.inputs['fixture'])
            counts[row.outcome] += 1
        if latest is None or (lines, -row.at) < (churn, -latest):
            latest, churn = row.at, lines
    p = (1 + wins) / (2 + wins + losses)
    stale = log1p(max(0, at - latest) / 3600) / log1p(WEEK / 3600) if latest is not None else 0.0
    # Owner rule: spend runs where the bot wins about half the time (the learning zone). p(1-p) peaks at 50%;
    # changes and staleness only boost a stage in proportion to how informative it is, and a stage the bot
    # always wins or always loses keeps only a small maintenance share (MAINTENANCE_SHARE of the peak).
    info = learning_weight(p)
    zone = info / 0.25
    weight = max(MAINTENANCE_SHARE * 0.25, info + zone * (CHURN_WEIGHT * min(1, churn / CHURN_SCALE)
                                                          + STALENESS_WEIGHT * min(1, stale)))
    consistent = next((outcome for outcome in counts if counts[outcome] >= minimum
                       and len(unchanged[outcome]) >= diversity), None) if len(counts) == 1 else None
    return Weight(weight, p, churn, stale, latest, consistent, len(rows))


class JavaEvidence:
    def __init__(self, db, host, at, *, runtimes=None):
        self.by_stage = defaultdict(list)
        self.by_fixture = defaultdict(list)
        self.by_world = defaultdict(list)
        self.at = at
        self.runtimes = runtimes or {}
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qa_sample_world'").fetchone():
            return
        seen = set()
        for outcome, scored_at, raw_inputs, report, world in db.execute(
            """SELECT s.outcome, coalesce((julianday(s.finished)-2440587.5)*86400, s.started) AS scored_at,
                      s.inputs, s.report, w.identity FROM qa_sample s
               LEFT JOIN qa_sample_world w USING (run_id)
               WHERE s.lane=? AND scored_at<=? AND s.outcome IN ('pass','fail')
               ORDER BY scored_at DESC, s.run_id DESC""", (LANES[host], at)
        ):
            if report and report in seen:
                continue
            if report:
                seen.add(report)
            inputs = json.loads(raw_inputs)
            details = json.loads(world) if world and world.startswith('{') else {}
            revision = details.get('revision') or (historical_revision(report) if report else None)
            rate = details.get('tick_rate') or (historical_rate(report) if report else 20)
            scenario = inputs['scenario']
            row = Evidence(outcome, scored_at, revision, inputs, details.get('identity'), rate)
            self.by_stage[scenario].append(row)
            self.by_fixture[scenario, inputs['fixture']].append(row)
            if row.world:
                self.by_world[scenario, row.world].append(row)

    def fixture(self, revision, inputs):
        scenario = inputs['scenario']
        rows = self.by_fixture[scenario, inputs['fixture']]
        rows = [row for row in rows if row.inputs['minecraft'] == inputs['minecraft']]
        return priority(rows, self.runtimes.get(revision, revision), scenario, self.at, inputs=inputs)

    def world_weight(self, revision, scenario, world, version, rate):
        rows = [row for row in self.by_world[scenario, world]
                if row.rate == rate and row.inputs['minecraft'] == version]
        return priority(rows, revision, scenario, self.at).weight

    def stages(self, revision, names, version, rate=20):
        return {name: priority([row for row in self.by_stage[name]
                               if row.rate == rate and row.inputs['minecraft'] == version],
                               revision, name, self.at, minimum=10, diversity=5)
                for name in names}


def gate_scope(weights, mandatory):
    """Keep claims and changed stages, and prioritize the remaining paired evidence."""
    ranked = sorted(weights, key=lambda name: (name in mandatory, weights[name].weight), reverse=True)
    active = [name for name in ranked if name in mandatory or not weights[name].faded or weights[name].spot_due]
    return active or ranked[:1]


def gate_omissions(receipt):
    omitted = set(receipt.get('information_selection', {}).get('omitted', []))
    if receipt.get('end_entry_regression', {}).get('decision') == 'skip':
        omitted.add(END_ENTRY)
    return omitted
