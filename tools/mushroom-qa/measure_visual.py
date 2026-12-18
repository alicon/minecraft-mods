"""Project filed public visual cases and their targeted before/after frame reviews."""
from hashlib import sha256
import re

from class_outcomes import public_comment, review_thread, SAMPLE, occurrence_bounds, visual_disposition
from supervisor import read_json
from visual_review import SHA, SLUG, opportunity, validate


def latest_visual_outcome(meta):
    latest = None
    for path in (meta / 'visual-classes').glob('*.json'):
        if not re.fullmatch(SLUG, path.stem) or path.resolve() != meta.resolve() / 'visual-classes' / path.name:
            continue
        case = read_json(path)
        issue = case.get('issue')
        anchor = case.get('anchor', {})
        if (case.get('slug') != path.stem or type(issue) is not int or issue <= 0
                or not re.fullmatch(SHA, anchor.get('revision', ''))):
            continue
        for batch in case.get('batches', []):
            finished, disposition = batch.get('finished'), batch.get('disposition')
            if type(finished) not in (int, float) or disposition not in ('open', 'closed'):
                continue
            revision = batch.get('pin', {}).get('revision', '')
            if not re.fullmatch(SHA, revision) or (latest and finished <= latest[0]):
                continue
            arms = [batch.get(side, []) for side in ('before', 'after')]
            reviews = [review for arm in arms for review in arm]
            if (any(len(arm) != SAMPLE for arm in arms) or len({r.get('run') for r in reviews}) != 2 * SAMPLE
                    or any(r.get('outcome') not in ('present', 'absent', 'unclear')
                           or not public_comment(r.get('url'), r.get('thread', 553)) for r in reviews)):
                continue
            if visual_disposition(*arms) != disposition:
                continue
            result = dict(behavior=path.stem, issue=f'https://github.com/alicon/minecraft-mods/issues/{issue}',
                          base=anchor['revision'], live=revision, samples_per_arm=SAMPLE)
            for label, arm in zip(('baseline', 'live'), arms):
                low, high = occurrence_bounds(arm)
                if low == high:
                    result[f'{label}_occurrences'] = low
                else:
                    result[f'{label}_occurrence_bounds'] = {'min': low, 'max': high}
            latest = finished, result
    return latest[1] if latest else None


def visual_findings(home, aggregate):
    meta = home / 'meta-supervisor'
    incidents = read_json(meta / 'incidents.json').get('incidents', {}).values()
    by_class = {item.get('scenario'): item for item in incidents if item.get('scope') == 'visual'}
    ranked = []
    mismatches = []
    for path in (meta / 'visual-classes').glob('*.json'):
        slug = path.stem
        if not re.fullmatch(SLUG, slug):
            continue
        item = by_class.get(slug, {})
        case = aggregate(home, path)
        issue = case.get('issue')
        if type(issue) is not int or issue <= 0 or case.get('slug') != slug:
            continue
        filed = {n for n in case.get('filed_proofs', []) if re.fullmatch(r'expedition-survival\.[a-zA-Z0-9_-]+', n)}
        if len(filed) < SAMPLE:
            continue
        link = f'https://github.com/alicon/minecraft-mods/issues/{issue}'
        history = {e['run']: e for e in item.get('history', []) if e.get('run') in filed}
        batches = [b for b in case.get('batches', []) if b.get('disposition') in ('open', 'closed')]
        if not batches or batches[-1]['disposition'] != 'closed':
            occurrences = {e.get('run') for e in item.get('history', []) if e.get('class') == slug}
            ranked.append((len(occurrences | filed), max((e['at'] for e in history.values()), default=0), slug,
                           dict(behavior=slug, evidence=link, filed_public_trials=len(filed), measurement=case.get('status'))))
        for name, event in history.items():
            trial = (home / event['report']).parent
            if trial.name != name or home / event['report'] != trial / 'visual-review.json':
                continue
            context = opportunity(home / 'bench/runs', trial)
            if not context:
                continue
            review = aggregate(home, trial / 'visual-review.json')
            try:
                validate(review, trial)
            except ValueError:
                continue
            claim = sha256(str(trial).encode()).hexdigest()[:24]
            worker = home / 'tight-loop/workers' / claim
            proof = aggregate(home, worker / 'receipt.json')
            url = proof.get('result', '')
            if (proof.get('evidence') != str(trial) or review['class'] != slug
                    or not public_comment(url, review_thread(worker))):
                continue
            with (trial / 'playtest.log').open('rb') as log:
                log.seek(max(0, log.seek(0, 2) - 4096))
                tail = log.read().decode(errors='replace')
            if ('] Verification | The native game test passed.' in tail and
                    re.search(r'^Benchmark native \| [^\n]+ passed: ' + re.escape(context['rung']) + r'$', tail, re.M)):
                mismatches.append((context['at'], dict(native_score='pass', stage=context['rung'], run=name,
                                                       visible_behavior=slug, review=url, frames=link)))
    return (max(ranked, key=lambda row: row[:3])[-1] if ranked else None,
            max(mismatches, key=lambda row: row[0])[1] if mismatches else None)
