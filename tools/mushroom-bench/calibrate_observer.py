"""Score a frozen 20-good / 20-bad set of native Mushroom QA frames."""

import argparse
from collections import Counter
from contextlib import closing
import fcntl
from pathlib import Path
import sqlite3
import subprocess
import sys

from fixtures import now, read_json, sha256, write_json
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE, REVISION, writer
from observer import TASTE, frame_identity, instant, prompt_digest, record_frame, score_frame, state_card


CASES_PER_CLASS = 20
ALERT_SCORE = 2
FALSE_POSITIVE_LIMIT = 0.15


def load_cases(manifest):
    data = read_json(manifest)
    cases = data['cases']
    if data['version'] != 1 or Counter(case['label'] for case in cases) != {
        'good': CASES_PER_CLASS, 'bad': CASES_PER_CLASS
    }:
        raise ValueError('Calibration requires exactly 20 good and 20 bad native frames')
    reports, hashes, case_ids = set(), set(), set()
    for case in cases:
        report, frame = (Path(case[key]).resolve() for key in ('report', 'frame'))
        if (not frame.is_relative_to(report) or not report.is_dir() or not frame.is_file()
                or not REVISION.fullmatch(case['revision']) or not case['evidence'].strip()):
            raise ValueError(f'Invalid native report provenance for case {case["id"]}')
        digest = sha256(frame)
        if digest != case['frame_sha256'] or digest in hashes or report in reports or case['id'] in case_ids:
            raise ValueError(f'Frame changed or calibration case is duplicated: {case["id"]}')
        instant(case['at'])
        reports.add(report)
        hashes.add(digest)
        case_ids.add(case['id'])
    return cases


def metrics(rows):
    counts = Counter(row['label'] for row in rows)
    if counts != {'good': CASES_PER_CLASS, 'bad': CASES_PER_CLASS}:
        raise ValueError('Calibration metrics require a verdict for every case')
    false_positives = sum(row['label'] == 'good' and row['score'] >= ALERT_SCORE for row in rows)
    misses = sum(row['label'] == 'bad' and row['score'] < ALERT_SCORE for row in rows)
    false_positive_rate = false_positives / counts['good']
    return {'known_good': counts['good'], 'known_bad': counts['bad'], 'alert_score': ALERT_SCORE,
            'false_positives': false_positives, 'misses': misses, 'false_positive_rate': false_positive_rate,
            'miss_rate': misses / counts['bad'], 'false_positive_limit': FALSE_POSITIVE_LIMIT,
            'passed': false_positive_rate < FALSE_POSITIVE_LIMIT}


def calibrate(qa_home, manifest, progress):
    cases = load_cases(manifest)
    manifest_hash = sha256(manifest)
    taste = TASTE.read_text(encoding='utf-8')
    prompt_hash = prompt_digest(taste)
    database = qa_home / KNOWLEDGE_DATABASE
    receipt = database.parent / 'observer-calibration.json'
    with writer(database):
        pass  # Ensure the shared knowledge schema exists before the read-only lookups.
    rows = []
    state = {'version': 1, 'manifest_sha256': manifest_hash, 'prompt_sha256': prompt_hash,
             'expected_cases': len(cases), 'cases': rows}
    with closing(sqlite3.connect(database)) as db:
        db.row_factory = sqlite3.Row
        for case in cases:
            report, frame = (Path(case[key]).resolve() for key in ('report', 'frame'))
            tick, card = state_card(report, instant(case['at']))
            identity = frame_identity(report, tick, case['frame_sha256'], prompt_hash, 'calibration')
            cached = db.execute(
                'SELECT provider,score,kind,what,confidence FROM wtf WHERE id = ? AND state_card = ?',
                (identity, card),
            ).fetchone()
            if cached is None:
                existing = db.execute('SELECT 1 FROM wtf WHERE id = ?', (identity,)).fetchone()
                if existing:
                    raise ValueError(f'Native state changed for calibration case {case["id"]}')
                provider, verdict = score_frame(qa_home, frame, card, taste)
                if sha256(frame) != case['frame_sha256']:
                    raise ValueError(f'Native frame changed while scoring case {case["id"]}')
                record_frame(qa_home, report, frame, case['revision'], tick, card, provider, verdict,
                             'calibration', prompt_hash)
                result = {'provider': provider, **verdict}
            else:
                result = dict(cached)
            rows.append({'id': case['id'], 'label': case['label'], 'verdict_id': identity, **result})
            write_json(progress, state)
            print(f'{len(rows)}/{len(cases)} {case["id"]}, score {result["score"]}', flush=True)
    if sha256(manifest) != manifest_hash:
        raise ValueError('Calibration manifest changed while scoring')
    final = state | metrics(rows) | {'finished_at': now()}
    write_json(receipt, final)
    return final


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('progress', type=Path)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    options = parser.parse_args()
    knowledge = options.qa_home / 'knowledge'
    knowledge.mkdir(parents=True, exist_ok=True)
    try:
        with (knowledge / 'observer-calibration.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = calibrate(options.qa_home, options.manifest, options.progress)
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f'Observer calibration stopped. {error}', file=sys.stderr)
        return 1
    print(f'False positives {result["false_positives"]}/{CASES_PER_CLASS}, misses '
          f'{result["misses"]}/{CASES_PER_CLASS}, passed {result["passed"]}')
    return 0 if result['passed'] else 2


if __name__ == '__main__':
    sys.exit(main())
