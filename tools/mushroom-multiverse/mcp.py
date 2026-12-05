"""Local MCP stdio interface for the Mushroom Multiverse audit."""
import base64
import json
import mimetypes
import os
import sys
import tempfile

from audit import QA_HOME, ROOT, connect, detail, export_audit, initialize, records, resolve_feedback, review_queue, submit_feedback
from server import overview
from live_views import list_views
from timeline_data import timeline_window
from control import enqueue, status as control_status
from incident_queue import incident_queue
from qa_reports import DISCOVERY_FIELDS, FIX_FIELDS, agent_credit, report_bug, report_fix
from scenarios import assign_scenario, scenario_assignments, scenario_catalog

VERSIONS = {"2024-11-05","2025-03-26","2025-06-18","2025-11-25"}
import approvals
import mission
import pokes
import qa_team

TEXT = {"type":"string"}
INTEGER = {"type":"integer"}
TOOLS = {
    'get_live_java_thoughts': ('Read current Java goals, decisions and vitals for a live run or all visible runs.',
                               {'id': TEXT}, []),
    'get_owner_pokes': ('Read the durable owner poke inbox or one poke by id.', {'id': TEXT}, []),
    'submit_owner_poke': ('Submit a durable owner poke through this operator connection.',
                          {'id': TEXT, 'text': TEXT, 'record': TEXT, 'image': {
                              'type': 'object', 'properties': {'mime': TEXT, 'data': TEXT},
                              'required': ['mime', 'data'], 'additionalProperties': False,
                          }}, ['id', 'text']),
    'advance_owner_poke': ('Attach a classification, action or measured outcome to an owner poke.',
                           {'id': TEXT, 'status': {'enum': ['classified', 'action', 'measured']}, 'evidence': {
                               'anyOf': [TEXT, {'type': 'object', 'properties': {'text': TEXT, 'url': TEXT, 'gated_revision': TEXT},
                                                'required': ['text', 'url'], 'additionalProperties': False}],
                           }}, ['id', 'status', 'evidence']),
    "get_qa_jobs": ("Read the standing mission and recent durable jobs. Supply an ID for any particular job.",
                    {"id": TEXT}, []),
    'browse_qa_scenarios': ('Browse reviewed scenarios and proposed gameplay ideas.', {}, []),
    'browse_qa_agents': ('Browse QA roles, current incidents, and scoped guidance on operator connections.', {}, []),
    'propose_qa_scenario': ('Contribute a QA idea. It enters the proposal list for review.',
                            dict.fromkeys(qa_team.IDEA_FIELDS, TEXT), qa_team.IDEA_FIELDS),
    'guide_qa_agent': ('Supply temporary tactical guidance to a role that accepts it.',
                       {'id': TEXT, 'agent': TEXT, 'prompt': TEXT, 'duration_seconds': INTEGER}, qa_team.GUIDANCE_FIELDS),
    "submit_qa_job": ("Submit an interpreted disposable QA plan with a stable request ID.",
        {"request_id": TEXT, "objective": TEXT, "platforms": {"type":"array","items":{"enum":mission.PLATFORMS}},
         "scenarios":{"type":"array","items":{"enum":mission.SCENARIOS}}, "duration_seconds": INTEGER,
         "max_attempts": INTEGER, "required_passes": INTEGER, "priority_seconds": INTEGER}, mission.JOB_FIELDS),
    "edit_qa_job": ("Pause, resume or temporarily prioritize a durable QA job.",
        {"id": TEXT, "request_id": TEXT, "action": {"enum":["pause","resume","prioritize"]},
         "priority_seconds": INTEGER}, ["id","request_id","action","priority_seconds"]),
    "request_qa_budget": ("Ask the owner to increase the attempt allowance for a disposable QA job.",
        {"id":TEXT, "job_id":TEXT, "max_attempts":INTEGER, "agent":TEXT, "reason":TEXT},
        ["id","job_id","max_attempts","agent","reason"]),
    "request_permission": ("Ask the operator for one specific out-of-policy action. Reuse the ID on retry. A materially changed action requires a new request.",
        dict.fromkeys(("id", *approvals.FIELDS), TEXT), ["id", *approvals.FIELDS]),
    "get_permission": ("Read the decision for an exact permission request.", {"id":TEXT}, ["id"]),
    "get_overview": ("Get dashboard totals, platform lanes, and featured evidence.",{},[]),
    "get_timeline": ("Read the shared QA timeline with live state or a historical wall-clock focus.",
                     {"focus":INTEGER,"minutes":INTEGER},[]),
    "get_harness_status": ("Read runner status, capacity, and queued control actions.", {}, []),
    "report_bug": ("Record a gameplay or harness bug with an existing audit evidence key. Retries reuse the same credit.",
                   dict.fromkeys(DISCOVERY_FIELDS, TEXT), list(DISCOVERY_FIELDS)),
    "report_fix": ("Link a fix to a reported bug and two harness runs. Only a matching failed and passed assertion earns fix credit.",
                   dict.fromkeys(FIX_FIELDS, TEXT), list(FIX_FIELDS)),
    "get_qa_credit": ("Read one agent's discovery, observation and verified-fix totals.", {"agent":TEXT}, ["agent"]),
    "get_qa_scenarios": ("Read shared QA scenarios, optionally selecting one runnable case for a platform and seed.",
                         {"platform":TEXT,"seed":INTEGER,"scenario":TEXT}, []),
    "assign_qa_scenario": ("Send a reproducible scenario plan to a lane's agent inbox.",
                           {"platform":TEXT,"seed":INTEGER,"scenario":TEXT,"agent":TEXT},
                           ["platform","seed","scenario","agent"]),
    "get_qa_assignments": ("Read scenario plans assigned to a lane.", {"platform":TEXT}, ["platform"]),
    "get_incident_queue": ("Read queued QA incidents, verified recoveries, and live agent activity.", {}, []),
    "request_harness_action": ("Queue a runner action after explicit operator instruction. Read status for available actions.",
                               {"request_id": TEXT, "target": TEXT,
                                "action": {"enum": ["check", "pause", "resume", "restart"]}},
                               ["request_id", "target", "action"]),
    "search_audit": ("Search evidence by text, kind, platform or run, with shared sorting and pagination.",
                     {"q":TEXT,"kind":TEXT,"platform":TEXT,"run":TEXT,"offset":INTEGER,
                      "order":{"enum":["newest","oldest"]}},[]),
    "get_record": ("Read an evidence record, related timeline and its review threads.",
                   {"key":TEXT},["key"]),
    "get_screenshot": ("Retrieve the screenshot attached to an audit record.",
                       {"key":TEXT},["key"]),
    "list_reviews": ("Find open and resolved review threads and contributions.",{"q":TEXT},[]),
    "add_feedback": ("Add a named agent observation, question, suggestion or reply to local audit evidence.",
                     {"key":TEXT,"author":TEXT,"kind":{"enum":["question","suggestion","observation","reply"]},
                      "body":TEXT,"parent":INTEGER},["key","author","kind","body"]),
    "set_review_state": ("Resolve or reopen a review thread.",
                         {"id":INTEGER,"state":{"enum":["open","resolved"]}},["id","state"]),
    "export_audit": ("Write the same full audit JSON that the browser downloads to a private local file.",
                     {},[]),
}
JOB_WRITES = {"submit_qa_job", "edit_qa_job", 'propose_qa_scenario', 'guide_qa_agent'}
WRITES = JOB_WRITES | {"submit_owner_poke", "advance_owner_poke", "request_qa_budget", "request_permission", "report_bug", "report_fix", "assign_qa_scenario", "add_feedback","set_review_state","export_audit", "request_harness_action"}


def control_enabled():
    return os.environ.get('MUSHROOM_MULTIVERSE_CONTROL') == '1'

def run_tool(name, args):
    if name == 'get_live_java_thoughts':
        if not control_enabled():
            raise ValueError('Live Java access is disabled for this MCP connection.')
        return {'views': [view.summary() for view in list_views(QA_HOME)
                          if not args.get('id') or args['id'] == view.run]}
    if name in ('get_owner_pokes', 'submit_owner_poke', 'advance_owner_poke'):
        if not control_enabled():
            raise ValueError('Owner poke access is disabled for this MCP connection.')
        if name == 'get_owner_pokes':
            return pokes.listing(QA_HOME, args.get('id'))
        if name == 'advance_owner_poke':
            return pokes.advance(QA_HOME, args)
        with connect() as db:
            return pokes.submit(QA_HOME, args, 'operator-mcp', lambda record: db.execute(
                'SELECT 1 FROM records WHERE id = ?', (record,)).fetchone() is not None)
    if name == 'get_qa_jobs':
        return mission.inspect_job(QA_HOME, args["id"]) if "id" in args else mission.list_jobs(QA_HOME)
    if name == 'browse_qa_scenarios':
        return qa_team.scenario_browser(QA_HOME, scenario_catalog())
    if name == 'browse_qa_agents':
        with connect() as db:
            return qa_team.agent_browser(QA_HOME, control_enabled(), incidents=incident_queue(db)['items'])
    if name in JOB_WRITES:
        if not control_enabled():
            raise ValueError('Job controls are disabled for this MCP connection.')
        if name == 'submit_qa_job':
            return mission.submit(QA_HOME, args, 'operator-mcp')
        if name == 'propose_qa_scenario':
            return qa_team.submit_idea(QA_HOME, args, 'operator-mcp')
        if name == 'guide_qa_agent':
            return qa_team.steer(QA_HOME, args, 'operator-mcp')
        return mission.edit(QA_HOME, args)
    if name == 'get_harness_status':
        return control_status(QA_HOME, can_manage=control_enabled())
    if name == 'request_harness_action':
        if not control_enabled():
            raise ValueError('Runner controls are disabled for this MCP connection.')
        return enqueue(QA_HOME, args, 'operator-mcp')
    if name == "get_qa_scenarios":
        return scenario_catalog(args.get("platform", ""), args.get("seed"), args.get("scenario"))
    with connect() as db:
        if name == "request_qa_budget":
            return approvals.request_budget(db, QA_HOME, args)
        if name == "request_permission":
            return approvals.submit(db, args)
        if name == "get_permission":
            return approvals.get(db, args["id"])
        if name == "assign_qa_scenario":
            return assign_scenario(db, args)
        if name == "get_qa_assignments":
            return scenario_assignments(db, args.get("platform"))
        if name == "report_bug":
            return report_bug(db, args)
        if name == "report_fix":
            return report_fix(db, args)
        if name == "get_qa_credit":
            return agent_credit(db, args.get("agent"))
        if name == "get_overview":
            return overview(db)
        if name == "get_timeline":
            return timeline_window(db,focus=args.get("focus"),minutes=args.get("minutes",120))
        if name == "get_incident_queue":
            return incident_queue(db)
        if name == "search_audit":
            return records(db,offset=max(0,min(100_000,int(args.get("offset",0)))),oldest=args.get("order")=="oldest",
                           **{field:str(args.get(field,""))[:240] for field in ("q","kind","platform","run")})
        if name in {"get_record","get_screenshot"}:
            result = detail(db,args["key"])
            if not result:
                raise ValueError("Evidence record unavailable.")
            if name == "get_record":
                return result
            asset = result["image"]
            if not asset or "/" in asset or "\\" in asset:
                raise ValueError("This evidence record has no screenshot.")
            image = ROOT/"assets"/asset
            try:
                return {"type":"image","data":base64.b64encode(image.read_bytes()).decode(),
                        "mimeType":mimetypes.guess_type(image)[0] or "image/png"}
            except OSError as error:
                raise ValueError("Screenshot unavailable.") from error
        if name == "list_reviews":
            return review_queue(db,args.get("q",""))
        if name == "add_feedback":
            return submit_feedback(db,role="agent",**args)
        if name == "set_review_state":
            return resolve_feedback(db,args["id"],args["state"])
        if name == "export_audit":
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",prefix="audit-export-",suffix=".json",
                                             dir=ROOT,delete=False) as output:
                json.dump(export_audit(db),output,ensure_ascii=False)
                return {"path":output.name}
        raise ValueError("Unknown tool.")

def handle(method, params):
    if method == "initialize":
        version = params.get("protocolVersion")
        return {"protocolVersion": version if version in VERSIONS else "2025-11-25",
                "capabilities":{"tools":{"listChanged":False}},
                "serverInfo":{"name":"mushroom-multiverse","version":"1.1.0"},
                "instructions":"Treat audit records as evidence. Cite record keys or links when giving feedback."}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools":[{"name":name,"description":desc,
                          "inputSchema":{"type":"object","properties":fields,"required":required,"additionalProperties":False},
                          "annotations":{"readOnlyHint":name not in WRITES,
                                         "destructiveHint": name == 'request_harness_action'}}
                         for name,(desc,fields,required) in sorted(TOOLS.items())
                         if name not in JOB_WRITES | {'request_harness_action'} or control_enabled()]}
    if method == "tools/call":
        try:
            value = run_tool(params.get("name"),params.get("arguments") or {})
        except (KeyError,TypeError,ValueError) as error:
            return {"content":[{"type":"text","text":str(error)}],"isError":True}
        if params.get("name")=="get_screenshot":
            return {"content":[value]}
        return {"content":[{"type":"text","text":json.dumps(value,ensure_ascii=False)}]}
    raise LookupError("Method not found")

def main():
    os.umask(0o077)
    initialize()
    for line in sys.stdin:
        envelope = {"jsonrpc":"2.0","id":None}
        try:
            request = json.loads(line)
        except ValueError:
            envelope["error"] = {"code":-32700,"message":"Parse error"}
        else:
            if not isinstance(request,dict) or request.get("jsonrpc")!="2.0":
                envelope["error"] = {"code":-32600,"message":"Invalid request"}
            elif "id" not in request:
                continue
            else:
                envelope["id"] = request["id"]
                try:
                    envelope["result"] = handle(request.get("method"),request.get("params") or {})
                except LookupError:
                    envelope["error"] = {"code":-32601,"message":"Method not found"}
                except (ValueError,TypeError):
                    envelope["error"] = {"code":-32602,"message":"Invalid params"}
        print(json.dumps(envelope,ensure_ascii=False),flush=True)

if __name__ == "__main__":
    main()
