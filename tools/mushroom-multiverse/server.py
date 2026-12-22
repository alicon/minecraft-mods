import approvals
from backlog_view import backlog
import mission
import qa_team
import argparse
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
from urllib.parse import parse_qs, urlsplit

from access_origin import Access
from architecture import ArchitectureHub, LOOP_IDS, loop_detail as architecture_loop
from audit import QA_HOME, ROOT, SOURCE, bug_counts, connect, decode, detail, export_audit, initialize, records, resolve_feedback, review_queue, submit_feedback
from control import ControlError, enqueue, status as control_status
from incident_queue import incident_queue
from live_views import LINUX_RUN as LINUX_LIVE_RUN
from live_views import LiveCapture, LiveViewIndex, RUN as LIVE_RUN, WINDOWS_RUN as WINDOWS_LIVE_RUN, fleet_health, fleet_hosts, list_views
import dojo
import trial_film
import pokes
from poke_delivery import run_delivery
from quests import ladder_progress
from threading import Event, Thread
from qa_reports import agent_credit, report_bug, report_fix
from fleet_status import fleet_status
from release_status import release_status
from scenarios import assign_scenario, scenario_assignments, scenario_catalog
from timeline_data import PLATFORMS, SAMPLE_TTL, timeline_window

WEB = SOURCE/"web"
TOKEN = ROOT/"lan-token"
STATIC = {"backlog.js":"backlog.js","": "index.html","app.js":"app.js","style.css":"style.css","swimlanes.js":"swimlanes.js",
          "incident-queue.js":"incident-queue.js", "live-views.js":"live-views.js", "dojo.js":"dojo.js", "fleet.js":"fleet.js",
          "architecture.js":"architecture.js", "architecture.css":"architecture.css",
          "favicon.png":"favicon.png",
          "media/treat-truce.jpg":"media/treat-truce.jpg",
          "media/last-walk-home.jpg":"media/last-walk-home.jpg",
          "media/tiny-barrel-roll.jpg":"media/tiny-barrel-roll.jpg"}

LIVE_CAPTURE = LiveCapture()
LIVE_VIEW_INDEX = LiveViewIndex()
ARCHITECTURE_HUB = ArchitectureHub(ttl=0.8)

def overview(db):
    meta = dict(db.execute("SELECT key,value FROM metadata").fetchall())
    count = dict(db.execute("SELECT kind,count(*) FROM records GROUP BY kind").fetchall())
    queue = db.execute("SELECT count(*) FROM feedback WHERE parent IS NULL AND state='open'").fetchone()[0]
    lanes = []
    for platform in PLATFORMS:
        runs = records(db,kind="run",platform=platform,limit=7)["items"]
        latest = [decode(row) for row in db.execute(
            """SELECT * FROM records WHERE platform=? AND kind IN ('evidence','screenshot')
               ORDER BY at DESC LIMIT 4""",(platform,))]
        lanes.append({"name":platform,"runs":runs,"latest":latest})
    featured = []
    for title in ("East nether covered frontier","Protected bastion barter","Windows jev native failure","Look right"):
        row = db.execute("SELECT * FROM records WHERE kind='screenshot' AND title=? ORDER BY at DESC LIMIT 1",(title,)).fetchone()
        if row:
            featured.append(decode(row))
    return {"counts":count,"last_sync":meta.get("last_sync"),"warnings":json.loads(meta.get("warnings","[]")),
            "lanes":lanes,"open_questions":queue,"featured":featured,"bugs":bug_counts(db)}


def live_lanes(db):
    recent = timeline_window(db, minutes=15)
    control = control_status(QA_HOME)
    supervised = {lane['platform']: lane for runner in control['runners'] for lane in runner['lanes']}
    observed_states = {
        'active': 'running', 'in_game': 'running', 'stationary': 'running', 'assisted': 'running',
        'attention': 'stalled', 'overdue': 'stalled', 'no_progress': 'stalled', 'blocked': 'errors',
        'starting': 'starting', 'held': 'stopped',
    }
    result = []
    for lane in recent['lanes']:
        platform = lane['platform']
        current = supervised.get('Windows · Bedrock server' if platform == 'Bedrock server' else platform, {})
        counts = dict.fromkeys(('running', 'stalled', 'errors', 'stopped', 'starting'), 0)
        for run in lane['runs']:
            if key := observed_states.get(run['state']):
                counts[key] += 1
        fresh = bool(lane['observed'] and recent['now'] - lane['observed'] <= SAMPLE_TTL)
        state = current.get('state')
        supervision = lane.get('supervision', {})
        reported = supervision.get('active') or 0
        starting = supervision.get('starting') or 0
        if not lane['runs'] and not (reported or starting):
            if state in ('running', 'playing'):
                counts['running'] = 1
            elif state in ('blocked', 'failed', 'error'):
                counts['errors'] = 1
            elif state in ('paused', 'held', 'stopped'):
                counts['stopped'] = 1
            elif state == 'starting':
                counts['starting'] = 1
        summary = current.get('scenario') or current.get('reason')
        if (not fresh or not lane['runs']) and (reported or starting):
            detail = ' · '.join(f'{count} {label}' for count, label in ((reported, 'active'), (starting, 'starting')) if count)
            label = f'{detail} reported · telemetry delayed'
        elif counts['running']:
            label = 'Running'
        elif counts['stalled']:
            label = 'Likely stalled'
        elif counts['errors']:
            label = 'Blocked' if state == 'blocked' else 'Needs attention'
        elif counts['starting']:
            label = 'Starting'
        else:
            label = current.get('status_label') or ('Idle' if fresh else 'Awaiting telemetry')
        result.append({'platform': platform, 'label': label, 'summary': summary, 'counts': counts})
    return {'lanes': result}

class AuditHTTP(BaseHTTPRequestHandler):
    server_version = "MushroomMultiverse"
    sys_version = ""

    def log_message(self, fmt, *args):
        # Access link is a bearer secret. Do not log the requested URL.
        return

    def response(self, code, mime, length, *, download=None):
        self.send_response(code)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(length))
        self.send_header("Cache-Control","no-store")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("X-Frame-Options","DENY")
        self.send_header("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
        if download:
            self.send_header("Content-Disposition",f'attachment; filename="{download}"')
        self.end_headers()

    def json(self, value, code=200, download=None):
        output = json.dumps(value,ensure_ascii=False).encode()
        self.response(code,"application/json; charset=utf-8",len(output),download=download)
        self.wfile.write(output)

    def file(self, path):
        if not path.is_file():
            self.json({"error":"File unavailable"},404)
            return
        mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
        self.response(200,mime,path.stat().st_size)
        with path.open("rb") as stream:
            shutil.copyfileobj(stream,self.wfile)

    def is_owner(self):
        return self.server.cloudflare is not None and getattr(self, "access_role", None) == "owner"

    def is_readonly(self):
        return self.server.cloudflare is not None and getattr(self, "access_role", None) == "viewer"

    def route(self):
        self.access_role = None
        parsed = urlsplit(self.path)
        if self.server.cloudflare:
            origin = self.server.cloudflare
            host = self.headers.get("Host")
            token = self.headers.get("Cf-Access-Jwt-Assertion")
            if hasattr(origin, "authenticate"):
                role = origin.authenticate(host, token)
            else:
                role = "owner" if origin.allows(host, token) else None
            if role is None:
                self.json({"error":"Cloudflare Access authentication required."},403)
                return None,{}
            self.access_role = role
            return parsed.path.lstrip("/"),parse_qs(parsed.query,keep_blank_values=True)
        candidate, trailing, route = parsed.path.lstrip("/").partition("/")
        if not hmac.compare_digest(candidate.encode(),self.server.access.encode()):
            self.json({"error":"Open your private Mushroom Multiverse link."},404)
            return None,{}
        if not trailing and self.command == "GET":
            self.send_response(302)
            self.send_header("Location","/"+candidate+"/")
            self.send_header("Cache-Control","no-store")
            self.send_header("Referrer-Policy","no-referrer")
            self.end_headers()
            return None,{}
        return route,parse_qs(parsed.query,keep_blank_values=True)

    def sse_architecture(self, query):
        import time
        try:
            interval = max(0.8, min(10.0, float(query.get("interval", ["1"])[0])))
        except ValueError:
            interval = 1.0
        once = query.get("once", ["0"])[0] == "1"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
        self.end_headers()
        stopping = getattr(self.server, "stopping", None)
        last_sent = 0.0
        try:
            while True:
                _, encoded = ARCHITECTURE_HUB.get(QA_HOME)
                frame = f"event: snapshot\ndata: {encoded}\n\n".encode("utf-8")
                self.wfile.write(frame)
                self.wfile.flush()
                last_sent = time.monotonic()
                if once:
                    return
                deadline = last_sent + interval
                while time.monotonic() < deadline:
                    if stopping is not None and stopping.is_set():
                        return
                    time.sleep(min(0.25, max(0.0, deadline - time.monotonic())))
                self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            return

    def do_GET(self):
        route,query = self.route()
        if route is None:
            return
        if route in STATIC:
            self.file(WEB/STATIC[route])
            return
        if re.fullmatch(r"assets/[a-f0-9]{32}\.(png|jpe?g|webp)",route):
            self.file(ROOT/route)
            return
        if not route.startswith("api/"):
            self.json({"error":"Route unavailable"},404)
            return
        if route == "api/architecture":
            _, encoded = ARCHITECTURE_HUB.get(QA_HOME)
            output = encoded.encode("utf-8")
            self.response(200, "application/json; charset=utf-8", len(output))
            self.wfile.write(output)
            return
        if route == "api/architecture/stream":
            self.sse_architecture(query)
            return
        if route.startswith("api/architecture/loop/"):
            loop_id = route.removeprefix("api/architecture/loop/")
            if loop_id not in LOOP_IDS:
                self.json({"error": "Unknown architecture loop."}, 404)
                return
            self.json(architecture_loop(QA_HOME, loop_id))
            return
        if route == "api/fleet-status":
            self.json(fleet_status(QA_HOME))
            return
        if route == "api/live-views":
            self.json({"views": [view.summary() for view in LIVE_VIEW_INDEX.get(QA_HOME, list_views)], "hosts": fleet_hosts(QA_HOME), "health": fleet_health(QA_HOME)})
            return
        if route.startswith("api/live-views/"):
            run = route.removeprefix("api/live-views/").removesuffix("/frame")
            view = None
            if route.endswith("/frame") and any(pattern.fullmatch(run)
                                               for pattern in (LIVE_RUN, WINDOWS_LIVE_RUN, LINUX_LIVE_RUN)):
                view = next((view for view in LIVE_VIEW_INDEX.get(QA_HOME, list_views) if view.run == run), None)
            if view is None:
                self.json({"error": "Live run unavailable."}, 404)
                return
            if pixels := LIVE_CAPTURE.frame(view):
                self.response(200, "image/png", len(pixels))
                self.wfile.write(pixels)
            else:
                self.json({"error": "Awaiting a fresh game frame."}, 503)
            return
        if route == "api/qa/backlog":
            self.json(backlog(QA_HOME))
            return
        if route == "api/qa/dojo/reviewer-tags":
            self.json(trial_film.reviewer_tags(QA_HOME))
            return
        if route == "api/qa/dojo":
            self.json(dojo.summary(QA_HOME, highlight_key=query.get('highlight', [None])[0]))
            return
        if route == "api/qa/rungs":
            self.json(ladder_progress(QA_HOME))
            return
        if route == "api/qa/dojo/clip-frame":
            pixels = dojo.clip_frame(QA_HOME, query.get('drill', [''])[0], query.get('frame', [''])[0],
                                     query.get('day', [None])[0], query.get('kind', [None])[0])
            if pixels is None:
                self.json({"error": "No such clip frame."}, 404)
            else:
                self.response(200, "image/png", len(pixels))
                self.wfile.write(pixels)
            return
        if route == "api/control":
            self.json(dict(control_status(QA_HOME, can_manage=self.is_owner()), read_only=self.is_readonly()))
            return
        if route in ('api/qa/attempt-receipt', 'api/qa/comparison-receipt'):
            try:
                if route.endswith('attempt-receipt'):
                    result = mission.attempt_receipt(QA_HOME, query.get('id', [None])[0], query.get('run', [None])[0])
                    name = 'mushroom-attempt-receipt.json'
                else:
                    result = mission.repair_receipt(QA_HOME, query.get('record', [None])[0])
                    name = 'mushroom-comparison-receipt.json'
            except ControlError as error:
                self.json({'error': str(error)}, error.code)
            else:
                self.response(200, 'application/json; charset=utf-8', len(result), download=name)
                self.wfile.write(result)
            return
        if route == "api/qa/jobs":
            job_id = query.get("id", [None])[0]
            try:
                result = mission.inspect_job(QA_HOME, job_id) if job_id else mission.list_jobs(QA_HOME)
            except ControlError as error:
                self.json({"error":str(error)}, error.code)
            else:
                self.json(dict(result, can_manage=self.is_owner(), read_only=self.is_readonly(),
                               **({'release_queue': release_status(QA_HOME)} if not job_id else {})))
            return
        if route == 'api/qa/scenario-browser':
            self.json(dict(qa_team.scenario_browser(QA_HOME, scenario_catalog()), can_manage=self.is_owner(), read_only=self.is_readonly()))
            return
        if route in ('api/qa/agent-browser', 'api/qa/live-lanes'):
            with connect() as db:
                manage = self.is_owner()
                result = (live_lanes(db) if route.endswith('live-lanes') else
                          qa_team.agent_browser(QA_HOME, manage, incidents=incident_queue(db)['items']))
            self.json(dict(result, can_manage=manage, read_only=self.is_readonly()))
            return
        if route in ('api/control/pokes', 'api/control/poke-image'):
            if not self.is_owner():
                self.json({'error': 'Sign in as the Multiverse owner.'}, 403)
                return
            request_id = query.get('id', [None])[0]
            try:
                if route.endswith('poke-image'):
                    mime, payload = pokes.asset(QA_HOME, request_id)
                    self.response(200, mime, len(payload))
                    self.wfile.write(payload)
                else:
                    self.json(pokes.listing(QA_HOME, request_id))
            except ControlError as error:
                self.json({'error': str(error)}, error.code)
            return
        fields = {key:values[0] for key,values in query.items()}
        with connect() as db:
            if route == "api/qa/trial-frame":
                run = db.execute("SELECT run_id FROM records WHERE id=? AND kind='run'",
                                 (fields.get('key', ''),)).fetchone()
                pixels = trial_film.frame(QA_HOME, run[0], fields.get('frame', '')) if run else None
                if pixels is None:
                    self.json({"error": "Trial frame unavailable."}, 404)
                else:
                    self.response(200, "image/png", len(pixels))
                    self.wfile.write(pixels)
                return
            if route == "api/approvals":
                if not self.is_owner():
                    self.json({"error":"Sign in as the Multiverse owner."}, 403)
                    return
                result = approvals.listing(db, QA_HOME)
            elif route == "api/overview":
                result = dict(overview(db), can_manage=self.is_owner(), read_only=self.is_readonly())
            elif route in {"api/qa/credit", "api/qa/scenarios", "api/qa/assignments"}:
                try:
                    if route.endswith("credit"):
                        result = agent_credit(db, fields.get("agent"))
                    elif route.endswith("assignments"):
                        result = scenario_assignments(db, fields.get("platform"))
                    else:
                        result = scenario_catalog(fields.get("platform", ""), fields.get("seed"), fields.get("scenario"),
                                                  practice=fields.get("practice") == "1")
                except ValueError as error:
                    self.json({"error": str(error)}, 400)
                    return
            elif route == "api/incidents":
                result = incident_queue(db)
            elif route == "api/timeline":
                try:
                    result = timeline_window(db,focus=int(fields["focus"]) if fields.get("focus") else None,
                                             minutes=int(fields.get("minutes",120)))
                except (ValueError, OverflowError):
                    self.json({"error":"Invalid timeline window."},400)
                    return
            elif route == "api/records":
                filters = {name:fields.get(name,"")[:240] for name in ("q","kind","platform","run")}
                try:
                    offset = max(0,min(100_000,int(fields.get("offset","0"))))
                except ValueError:
                    offset = 0
                result = records(db,**filters,offset=offset,oldest=fields.get("order")=="oldest")
            elif route.startswith("api/record/"):
                result = detail(db,route.rsplit("/",1)[-1])
                if result is None:
                    self.json({"error":"Record unavailable"},404)
                    return
                if result["kind"] == "run":
                    result["film"] = trial_film.manifest(QA_HOME, result.get("run_id"))
                result["can_manage"] = self.is_owner()
                result["read_only"] = self.is_readonly()
            elif route == "api/feedback":
                result = review_queue(db,fields.get("q",""))
            elif route == "api/export":
                result = export_audit(db)
                self.json(result,download="mushroom-multiverse-audit.json")
                return
            else:
                self.json({"error":"Route unavailable"},404)
                return
        self.json(result)

    def do_POST(self):
        route,_ = self.route()
        if route is None:
            return
        if self.is_readonly():
            self.json({"error": "Read-only Multiverse viewers cannot modify state."}, 403)
            return
        if route == "api/control/approval":
            origin = self.server.cloudflare
            if not self.is_owner() or self.headers.get("Origin") != "https://" + origin.hostname:
                self.json({"error":"Use the signed-in owner panel."}, 403)
                return
            if self.headers.get_content_type() != "application/json" or self.headers.get("X-Multiverse") != "control":
                self.json({"error":"Invalid approval request."}, 400)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 2048:
                    raise ValueError("Invalid request size.")
                data = json.loads(self.rfile.read(size))
                with connect() as db:
                    result = approvals.decide(db, data, origin.email)
            except (TypeError, ValueError) as error:
                self.json({"error":str(error)}, 409)
                return
            self.json(result)
            return
        if route in {"api/control/actions", "api/control/jobs", "api/control/job-action",
                     "api/control/scenario-idea", "api/control/agent-guidance", "api/control/poke"}:
            self.control_action(route)
            return
        if route in {"api/qa/bugs", "api/qa/fixes", "api/qa/assignments"}:
            self.qa_report(route)
            return
        if route not in {"api/feedback","api/feedback/resolve"}:
            if route is not None:
                self.json({"error":"Route unavailable"},404)
            return
        if self.headers.get_content_type() != "application/json" or self.headers.get("X-Multiverse") != "review":
            self.json({"error":"Invalid review request"},400)
            return
        try:
            size = int(self.headers.get("Content-Length","0"))
            if not 0<size<=20000:
                raise ValueError("Feedback exceeds the request limit.")
            data = json.loads(self.rfile.read(size))
            with connect() as db:
                if route.endswith("resolve"):
                    result = resolve_feedback(db,data["id"],data["state"])
                else:
                    result = submit_feedback(db,key=data["key"],kind=data["kind"],body=data["body"],
                                             author=data.get("author","Abel"),role="human",parent=data.get("parent"))
        except (TypeError,ValueError,KeyError) as error:
            self.json({"error":str(error)},400)
            return
        self.json(result,201)

    def qa_report(self, route):
        if self.headers.get_content_type() != "application/json" or self.headers.get("X-Multiverse") != "qa":
            self.json({"error": "Invalid QA submission headers."}, 400)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 12000:
                raise ValueError("Invalid QA submission size.")
            data = json.loads(self.rfile.read(size))
            with connect() as db:
                handler = {"api/qa/bugs": report_bug, "api/qa/fixes": report_fix,
                           "api/qa/assignments": assign_scenario}[route]
                result = handler(db, data)
        except (ValueError, TypeError) as error:
            self.json({"error": str(error)}, 400)
            return
        self.json(result)

    def control_action(self, route):
        origin = self.server.cloudflare
        if not self.is_owner() or self.headers.get('Origin') != 'https://' + origin.hostname:
            self.json({'error': 'Use the signed-in Multiverse site to manage runners.'}, 403)
            return
        if self.headers.get_content_type() != 'application/json' or self.headers.get('X-Multiverse') != 'control':
            self.json({'error': 'Invalid runner control request.'}, 400)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            maximum = pokes.MAX_REQUEST if route == 'api/control/poke' else 4096
            if not 0 < size <= maximum:
                raise ControlError('Invalid runner control request size.')
            data = json.loads(self.rfile.read(size))
            if route == 'api/control/poke':
                with connect() as db:
                    result = pokes.submit(QA_HOME, data, 'operator-web', lambda record: db.execute(
                        'SELECT 1 FROM records WHERE id = ?', (record,)).fetchone() is not None)
            elif route == "api/control/jobs":
                result = mission.submit(QA_HOME, data, 'operator-web')
            elif route == "api/control/job-action":
                result = mission.edit(QA_HOME, data)
            elif route == 'api/control/scenario-idea':
                result = qa_team.submit_idea(QA_HOME, data, 'operator-web')
            elif route == 'api/control/agent-guidance':
                result = qa_team.steer(QA_HOME, data, 'operator-web')
            else:
                result = enqueue(QA_HOME, data, 'web')
        except ControlError as error:
            self.json({'error': str(error)}, error.code)
        except ValueError:
            self.json({'error': 'Invalid runner control request.'}, 400)
        else:
            self.json(result, 202)

def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--bind",default="127.0.0.1")
    parser.add_argument("--port",type=int,default=8764)
    parser.add_argument("--cloudflare",nargs=4,metavar=("HOST","TEAM","AUD","EMAIL"))
    parser.add_argument("--readonly-email",action="append",default=[],
                        help="Cloudflare Access email allowed read-only viewing")
    args = parser.parse_args()
    if args.cloudflare and args.bind != "127.0.0.1":
        parser.error("The Cloudflare origin must bind to loopback.")
    if args.readonly_email and not args.cloudflare:
        parser.error("--readonly-email requires --cloudflare.")
    initialize()
    if not TOKEN.exists():
        TOKEN.write_text(secrets.token_urlsafe(24)+"\n")
    with ThreadingHTTPServer((args.bind,args.port),AuditHTTP) as server:
        server.access = TOKEN.read_text().strip()
        server.cloudflare = Access(*args.cloudflare, readonly_emails=args.readonly_email) if args.cloudflare else None
        stopping = Event()
        server.stopping = stopping
        if server.cloudflare:
            Thread(target=run_delivery, args=(QA_HOME, stopping), daemon=True, name='owner-pokes').start()
        print(f"Mushroom Multiverse listening on {args.bind}:{args.port}",flush=True)
        try:
            server.serve_forever()
        finally:
            stopping.set()

if __name__ == "__main__":
    main()
