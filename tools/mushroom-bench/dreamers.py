"""Ask independent convergence reviewers for diverse, falsifiable gameplay bets."""

from concurrent.futures import ThreadPoolExecutor

import bet_queue
from fixtures import read_json, write_json
from thermostat import CAP


LENSES = {
    'failure-analyst': 'Start with the most frequent measured failure kinds. Tie a distinct cause to a repeatable test.',
    'expert-player': 'Think like a Minecraft speedrunner. Favor simple route and resource decisions that an expert repeats.',
    'kid-and-wiki': 'Think like a kid with access to the Minecraft Wiki. Prefer safe, simple survival tactics and '
                    'consider desert, island and other resource-poor starts.',
    'other-bots': 'Seek a reusable mechanism in Baritone (https://github.com/cabaletta/baritone), Mineflayer '
                  '(https://github.com/PrismarineJS/mineflayer), AltoClef, or the Gemini Minecraft paper '
                  '(https://arxiv.org/abs/2610.22319). Name the relevant primitive and source.',
}
FIELDS = ('title', 'hypothesis', 'segment', 'category', 'experiment', 'expected_change', 'success', 'refuted',
          'target', 'mechanism', 'novelty', 'lineage_issue')


def run_lenses(root, run, prompt, schema, config):
    def ask(lens):
        response = run(root, f'dreamer-v2-{lens}', f'{prompt}\nLens: {LENSES[lens]}', schema, config)
        if set(response) != {'bets'} or not isinstance(response['bets'], list) or len(response['bets']) > 2:
            raise ValueError(f'Invalid proposals from {lens}')
        return [{**bet, 'lens': lens} for bet in response['bets']]

    with ThreadPoolExecutor(max_workers=len(LENSES)) as executor:
        return [bet for result in executor.map(ask, LENSES) for bet in result]


def choose(db, proposals, *, structural=False):
    active = [row for row in bet_queue.inventory(db) if row['state'] in bet_queue.PENDING]
    available = max(0, CAP - len(active))
    selected, identities, tweaks = [], set(), set()
    targets = {row['target'] for row in active}
    lenses = {row['lens'] for row in active}
    remaining = [bet for bet in proposals if (bet['novelty'] == 'structural' or not structural)
                 and not bet_queue.rejection_reason(db, bet)]
    while remaining and len(selected) < available:
        bet = min(remaining, key=lambda item: (item['novelty'] != 'structural',
                                                  bet_queue.proposal_key(item)[0] in targets,
                                                  item['lens'] in lenses))
        remaining.remove(bet)
        target, identity = bet_queue.proposal_key(bet)
        if identity in identities or bet['novelty'] == 'tweak' and target in tweaks:
            continue
        selected.append(bet)
        identities.add(identity)
        targets.add(target)
        lenses.add(bet['lens'])
        if bet['novelty'] == 'tweak':
            tweaks.add(target)
    return selected


def results(root, database, run, prompt, schema, config, validate, *, structural):
    receipt = root / 'dreamer-selection.json'
    if receipt.is_file():
        return read_json(receipt)
    proposals = run_lenses(root, run, prompt, schema, config)
    valid, admissions = [], []
    for bet in proposals:
        try:
            validate(bet)
        except ValueError as error:
            admissions.append({'lens': bet['lens'], 'title': bet.get('title'), 'reason': str(error)})
        else:
            valid.append(bet)
    from kb import writer

    with writer(database) as db:
        accepted = choose(db, valid, structural=structural)
        for bet in valid:
            if bet in accepted:
                reason = 'accepted'
            elif structural and bet['novelty'] != 'structural':
                reason = 'this review requires a structural mechanism'
            else:
                reason = bet_queue.rejection_reason(db, bet) or 'duplicate in this review or lower priority'
            admissions.append({'lens': bet['lens'], 'title': bet['title'], 'reason': reason})
    write_json(root / 'dreamer-admission.json', admissions)
    write_json(receipt, accepted)
    return accepted
