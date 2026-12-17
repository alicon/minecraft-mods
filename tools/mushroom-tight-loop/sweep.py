import json,sys,collections,os,math
from datetime import datetime
t=lambda s: datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()
def daylight_before_sleep(rows):
    # vxMXNy: a player waiting for night cannot finish before the bed opens.
    # Match EARLIEST_NATIVE_BEDTIME in the player and cap the credit at real elapsed time.
    first = None
    waiting = False
    for row in rows:
        obs = row.get('observation') or {}
        if not isinstance(obs, dict):
            continue
        if row.get('action') == 'observe' and obs.get('inWorld') and type(obs.get('timeOfDay')) is int:
            clock = obs['timeOfDay']
            if first is None:
                first, began = clock, t(row['at'])
            if clock < first:
                return 0
        elif row.get('action') == 'stationary_activity' and row.get('activity') == 'before-bed':
            waiting = True
        elif row.get('action') == 'interact_block' and obs.get('screenOpened') == 'InBedChatScreen':
            if first is None or not waiting or not obs.get('success'):
                return 0
            return max(0, min((min(clock, 12_542) - first) / 20, t(row['at']) - began))
    return 0

def trapped(pts):
    tr=0;i=0
    while i<len(pts):
        j=i;xs=[];zs=[]
        while j<len(pts):
            p=pts[j][1]
            if p: xs.append(p[0]);zs.append(p[2])
            if xs and (max(xs)-min(xs)>3 or max(zs)-min(zs)>3): break
            j+=1
        span=pts[j-1][0]-pts[i][0]
        if span>=30 and j-i>=8: tr+=span;i=j
        else: i+=1
    return tr

def movement_between_checkpoints(rows, *, count_mining=False):
    # TjK9aQ: coming back with Mushroom completes a game. Count loops between earned checkpoints.
    progress = {}
    mined = set()
    sections = [[]]
    for row in rows:
        action = row.get('action')
        if action in ('go_to', 'move'):
            position = (row.get('observation') or {}).get('position')
            sections[-1].append((t(row['at']), position if isinstance(position, list) else None))
        elif count_mining and action == 'break_block' and (row.get('observation') or {}).get('broken') is True:
            # tqIbHp keeps mining within three blocks. Count each position once, even after a replacement.
            pos = (row.get('args') or {}).get('pos')
            if isinstance(pos, list) and len(pos) == 3 and all(type(axis) is int for axis in pos):
                key = tuple(pos)
                if key not in mined:
                    mined.add(key)
                    if sections[-1]:
                        sections.append([])
        elif not count_mining and action == 'objective_progress':
            objective, count = row.get('objective'), row.get('completed')
            if isinstance(objective, str) and objective and type(count) is int and count > progress.get(objective, 0):
                progress[objective] = count
                if sections[-1]:
                    sections.append([])
    return sections

def circling(pts):
    # seconds in 30 s windows where it walked >40 blocks but net displacement <15
    q=[(a,b) for a,b in pts if b]; c=0
    if not q: return 0
    t0=q[0][0]; w=collections.defaultdict(list)
    for a,b in q: w[int((a-t0)//30)].append(b)
    for v in w.values():
        if len(v)>1 and sum(math.dist(x,y) for x,y in zip(v,v[1:]))>40 and math.dist(v[0],v[-1])<15: c+=30
    return c
def wellbeing(d):
    # #880: Mushroom's lowest HP, seconds he spent over 32 blocks from the player, and deaths in this run.
    rows=[]
    try: rows=[json.loads(l) for l in open(d+'/mushroom-wellbeing.jsonl',errors='replace') if l.strip()]
    except Exception: pass
    hp=[r['health'] for r in rows if isinstance(r.get('health'),(int,float))]
    far=0
    for a,b in zip(rows,rows[1:]):
        if isinstance(a.get('distance'),(int,float)) and a['distance']>32: far+=max(0,t(b['at'])-t(a['at']))
    try: dead=sum(1 for l in open(d+'/mushroom-deaths.jsonl',errors='replace') if l.strip())
    except Exception: dead=0
    return (min(hp) if hp else -1), far, dead
def jitter(rows):
    # #879: camera snaps per 10 minutes. A snap is a yaw swing of 120+ degrees within 1.5 s between observations;
    # a player turns that fast only now and then, the bot flipping back and forth looks robotic.
    obs=[]
    for r in rows:
        o=r.get('observation') or {}
        y=o.get('yaw')
        if isinstance(y,(int,float)) and r.get('at'): obs.append((t(r['at']),y))
    if len(obs)<3: return 0
    snaps=sum(1 for (a,ya),(b,yb) in zip(obs,obs[1:]) if b-a<=1.5 and abs((yb-ya+180)%360-180)>=120)
    return snaps/max(1,(obs[-1][0]-obs[0][0])/60)*10
for d in sys.argv[1:]:
    try: rows=[json.loads(l) for l in open(d+'/actions.jsonl',errors='replace')]
    except Exception: continue
    if not rows: continue
    st=open(d+'/status').read().strip() if os.path.exists(d+'/status') else '?'
    span=t(rows[-1]['at'])-t(rows[0]['at'])
    trap = sum(map(trapped, movement_between_checkpoints(rows, count_mining=True)))
    circ = max(map(circling, movement_between_checkpoints(rows)))
    drive=0;s=None
    for r in rows:
        if r.get('action')=='watcher_drive': s=t(r['at'])
        elif r.get('action')=='watcher_hand_back' and s: drive+=t(r['at'])-s;s=None
    if s: drive+=t(rows[-1]['at'])-s
    eyes=[((r.get('observation') or {}).get('mainHand') or {}) for r in rows if r.get('action')=='observe']
    ec=[e.get('count') for e in eyes if e.get('id')=='minecraft:ender_eye']
    fr=len([f for f in os.listdir(d+'/progress-screenshots') if f.startswith('95-deep')]) if os.path.isdir(d+'/progress-screenshots') else 0
    try: fnd=';'.join(f.get('kind','') for f in json.load(open(d+'/postmortem.json')).get('findings',[]))[:60]
    except Exception: fnd=''
    stage=next((d.split(f'/{k}/')[1].split('/')[1] for k in ('runs','creative') if f'/{k}/' in d),'?')
    wb=wellbeing(d)
    brk=sum(1 for r in rows if r.get('action')=='break_block')
    print(f"{d.rsplit('.',1)[1]} {stage[:18]:18} {st:9} span{span:5.0f} trap{trap:5.0f} circ{circ:4.0f} brk{brk:3} watch{drive:5.0f} daylight {daylight_before_sleep(rows):.0f} jit{jitter(rows):4.0f} mhp{wb[0]:3.0f} far{wb[1]:4.0f} dead{wb[2]:2} eyes{(str(ec[0])+'>'+str(ec[-1])) if ec else '-':6} fr{fr:4} {fnd}")
