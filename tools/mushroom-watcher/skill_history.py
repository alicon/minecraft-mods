"""Bounded public rung history, consulted once when the watcher joins a trial."""
from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import sqlite3


def track_record(home, rung):
    database = home / 'knowledge/knowledge.sqlite3'
    if not database.is_file() or not isinstance(rung, str) or rung in ('', '?'):
        return {}
    try:
        with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True, timeout=0.1)) as db:
            rows = db.execute("""SELECT report, outcome FROM run WHERE segment=?
                AND source IN ('bench','bench-linux') AND outcome IN ('pass','fail-bot','fail-mushroom','timeout')
                AND report IS NOT NULL ORDER BY finished_at DESC LIMIT 32""", (rung,)).fetchall()
    except sqlite3.Error:
        return {}
    wins, total = Counter(), Counter()
    for path, result in rows:
        try:
            summary = json.loads((Path(path) / 'postmortem.json').read_text())
        except (ValueError, OSError, TypeError):
            continue
        counts = summary.get('skill_sources') if isinstance(summary, dict) else None
        if not isinstance(counts, dict):
            continue
        total['rules'] += 1
        wins['rules'] += int(result == 'pass')
        for source, pair in counts.items():
            if (source in ('fast', 'slow') and isinstance(pair, list) and len(pair) == 2
                    and all(type(n) is int for n in pair) and 0 <= pair[0] <= pair[1] and pair[1]):
                # Equal weight per trial, half for skill accuracy and half for the final rung.
                total[source] += 1
                wins[source] += (1 - pair[0] / pair[1] + int(result == 'pass')) / 2
    return {name: round((wins[name] + 2) / (n + 4), 4) for name, n in total.items()}
