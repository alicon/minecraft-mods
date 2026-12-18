"""Record a chief-verified memo decision and receipts. Never execute or forward reply text."""

import argparse
import json
from pathlib import Path
import re

from fixtures import now
from kb import DEFAULT_QA_HOME, KNOWLEDGE_DATABASE, writer


def line(value):
    if (not isinstance(value, str) or not value.strip() or len(value) > 600
            or not value.isprintable()):
        raise ValueError('Use a short, single-line summary or evidence reference')
    return value.strip()


def record(home, key, reply, decision, *, relay=None, effect=None):
    if not re.fullmatch('[a-z0-9-]+', key):
        raise ValueError('Use a published memo key')
    receipt = home / 'knowledge/memos/.receipts' / key / 'memo-publication.json'
    if not receipt.is_file():
        raise ValueError('No publication for this memo')
    publication = json.loads(receipt.read_text())
    url = publication['url']
    reply, decision = line(reply), line(decision)
    if (type(publication['id']) is not int or publication['id'] <= 0 or reply == url
            or url != f"https://github.com/alicon/minecraft-mods/issues/191#issuecomment-{publication['id']}"):
        raise ValueError('Expected a published #191 memo and a distinct owner reply')
    with writer(home / KNOWLEDGE_DATABASE) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS memo_reply (
            reply TEXT PRIMARY KEY, memo TEXT NOT NULL, decision_id INTEGER UNIQUE NOT NULL REFERENCES decision(id),
            relay TEXT, effect TEXT)""")
        prior = db.execute("""SELECT d.id, m.memo, d.decision, m.relay, m.effect
            FROM memo_reply m JOIN decision d ON m.decision_id=d.id WHERE m.reply=?""", (reply,)).fetchone()
        if prior:
            identity, memo, summary, sent, acted = prior
            if (memo != url or decision != summary or sent and relay is not None and relay != sent
                    or acted and effect is not None and effect != acted):
                raise ValueError('Conflicting evidence for the same reply')
            relay, effect = sent or relay, acted or effect
        if effect is not None and relay is None:
            raise ValueError('Record the relay before the implementation')
        evidence = [f'Memo {url}', f'Owner reply {reply}']
        if relay is not None:
            evidence.append(f'Relay {line(relay)}')
        if effect is not None:
            evidence.append(f'Outcome {line(effect)}')
        why = ' | '.join(evidence)
        if not prior:
            identity = db.execute('INSERT INTO decision (at, decision, why) VALUES (?, ?, ?)',
                                  (now(), decision, why)).lastrowid
            db.execute('INSERT INTO memo_reply VALUES (?, ?, ?, ?, ?)', (reply, url, identity, relay, effect))
        else:
            db.execute('UPDATE decision SET why=? WHERE id=?', (why, identity))
            db.execute('UPDATE memo_reply SET relay=?, effect=? WHERE reply=?', (relay, effect, reply))
        return identity


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qa-home', type=Path, default=DEFAULT_QA_HOME)
    parser.add_argument('memo')
    parser.add_argument('reply', help='Owner message permalink or chief session and turn ID')
    parser.add_argument('decision', help='Chief-verified summary')
    parser.add_argument('--relay', help='Implementer message or queue receipt')
    parser.add_argument('--effect', help='Implementation or trial receipt')
    args = parser.parse_args()
    print(record(args.qa_home, args.memo, args.reply, args.decision, relay=args.relay, effect=args.effect))
