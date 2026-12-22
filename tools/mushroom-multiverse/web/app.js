import { backlogView } from "./backlog.js";
import { activityLabels, attemptsLabel, bugSummary, createSwimlanes, duration } from "./swimlanes.js";
import { createIncidentQueue } from "./incident-queue.js";
import { createLiveViews } from "./live-views.js";
import { createDojo } from "./dojo.js";
import { createArchitecture } from "./architecture.js";

const tabs = document.querySelector("#tabs");
const content = document.querySelector("#content");
const search = document.querySelector("#search");
const dialog = document.querySelector("#detail");
const detailContent = document.querySelector("#detail-content");
const formatter = new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"});
const clock = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
const views = {
  backlog:["Backlog",""],
  architecture:["Architecture observatory",""],
  jobs:["QA jobs",""], pokes:["Pokes",""], approvals:["Agent-to-human requests",""], overview:["Overview",""], timeline:["Expedition timeline",""], live:["Live gameplay",""], dojo:["Skill dojo",""], failures:["Failures and rewinds","failure"],
  harness:["Harness history","harness"], control:["Runner control",""], guidance:["Hourly guidance","guidance"],
  lessons:["Lessons learned","lesson"], reviews:["Review queue",""], incidents:["QA work queue",""],
  scenarios:["Scenarios",""], agents:["Agents",""], rungs:["Expedition rungs",""]
};
const kinds = {run:"Run",event:"Milestone / action",failure:"Failure / stall",rewind:"Rewind",screenshot:"Screenshot",
  evidence:"Evidence",harness:"Harness change",guidance:"Hourly review",lesson:"Lesson",bugfix:"🐛 Bug fix"};
const state = {view:"overview",archRoute:"",job:"",q:"",kind:"",platform:"",run:"",order:"newest",offset:0,record:null,request:0};
let stats, swimlanes, incidentQueue, liveViews, dojoView, architectureView;

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name,value] of Object.entries(attributes)) {
    if (name === "class") node.className = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2),value);
    else if (value !== null && value !== undefined) node.setAttribute(name,value);
  }
  for (const item of children.flat()) {
    if (item !== null && item !== undefined && typeof item !== "boolean") node.append(item instanceof Node ? item : document.createTextNode(String(item)));
  }
  return node;
}
function date(value) {
  const time = new Date(value);
  return value && Number.isFinite(time.getTime()) ? formatter.format(time) : "Time unavailable";
}
function timeNode(at, reference) {
  const local = new Date(at);
  const full = date(at);
  const sameDay = reference && Number.isFinite(local.getTime()) && local.toDateString() === new Date(reference).toDateString();
  return el("time",{datetime:at,title:sameDay ? full : null},sameDay ? clock.format(local) : full);
}
function num(x) { return Number(x ?? 0).toLocaleString(); }
function pretty(value) { return String(value ?? "").replaceAll("_"," "); }
function compact(value) { return String(value ?? "").replace(/<!--.*?-->/gs,"").replaceAll("**","").trim(); }
function photo(record, attrs = {}) {
  if (!/^[a-f0-9]{32}\.(png|jpe?g|webp)$/.test(record.image)) return null;
  return el("img",{src:"./assets/"+record.image,alt:record.title,...attrs});
}
function link(url, label) {
  if (/^#record-[a-f0-9]{24}$/.test(url || "")) return el("a",{href:url},label);
  return /^https:\/\/github\.com\/alicon\/minecraft-mods(?:\/|$)/.test(url || "")
    ? el("a",{href:url,target:"_blank",rel:"noreferrer"},label) : null;
}
function button(label, fn, extra = "") { return el("button",{type:"button",class:extra,onclick:fn},label); }
async function api(path, data) {
  const requestType=path.startsWith("control/")?"control":"review";
  const result = await fetch("./api/"+path,data ? {method:"POST",headers:{"Content-Type":"application/json","X-Multiverse":requestType},body:JSON.stringify(data)} : {});
  const value = await result.json();
  if (!result.ok) throw new Error(value.error || "Audit request failed.");
  return value;
}
function navigate(view, filters = {}) {
  Object.assign(state,{view,archRoute:"",job:"",q:"",kind:views[view][1],platform:"",run:"",order:view==="harness"?"oldest":"newest",offset:0},filters);
  search.value = state.q;
  history.pushState(null,"","#"+view);
  render();
}
function openRecord(key) {
  if (!/^[a-f0-9]{24}$/.test(key)) return;
  if (location.hash !== "#record-"+key) history.pushState(null,"","#record-"+key);
  showRecord(key);
}
function labelFor(record) { return kinds[record.kind] || record.kind; }
function recordMeta(record) {
  const m = record.meta || {};
  const checks = Object.keys(m.evidence || {});
  const platformName = platform=>record.kind==="bugfix" && platform==="Project" ? "Harness regression only" : platform;
  return el("div",{class:"record-meta"},el("span",{class:"badge "+record.kind},labelFor(record)),
    checks.length ? checks.map(platform=>el("span",{},platformName(platform))) : platformName(record.platform),timeNode(record.at),
    m.revision && el("span",{},m.revision),m.policy && el("span",{},m.policy),
    record.kind==="bugfix" && m.area && el("span",{},m.area),
    record.kind==="bugfix" && m.verification && el("span",{},m.verification),
    m.mode && m.mode !== "Unclassified" && el("span",{},pretty(m.mode)),
    record.kind === "run" && el("span",{},num(m.rewinds)+" verified reopen"+(m.rewinds===1?"":"s")),
    record.kind === "run" && m.status && el("span",{},pretty(m.status)),m.loop_repeats>0 && el("span",{},num(m.loop_repeats)+" repeated trace messages"));
}
function recordButton(record, excerpt = false) {
  const blurb = compact((record.kind === "run" && record.quest?.objective ? record.quest.objective + " · " : "") + (record.body || ""));
  return el("button",{class:"record-button",type:"button",onclick:()=>openRecord(record.id)},recordMeta(record),
    el("span",{},record.display_title || record.title),excerpt && blurb && el("span",{class:"excerpt"},blurb.slice(0,210)+(blurb.length>210?"…":"")));
}
function timeline(items, excerpt = false) {
  return el("ol",{class:"timeline"},items.map(record=>el("li",{class:record.kind},recordButton(record,excerpt))));
}
function gallery(items) {
  const seen = new Set();
  return el("div",{class:"gallery"},items.filter(item=>item.image&&!seen.has(item.image)&&seen.add(item.image)).map(record=>
    el("button",{class:"shot",type:"button",onclick:()=>openRecord(record.id)},photo(record,{loading:"lazy"}),el("span",{},record.title,el("small",{},record.platform+" · ",timeNode(record.at))))));
}
async function refreshStats() {
  stats=await api("overview");
  tabs.querySelector('[data-view="pokes"]').hidden = !stats.can_manage;
  document.querySelector("#sync").textContent=stats.last_sync?"History synced "+date(stats.last_sync):"Awaiting first import";
  document.querySelector("#queue-count").textContent=stats.open_questions ? " · "+num(stats.open_questions) : "";
}
function laneSummary(lane) {
  const use=lane.counts;
  const metrics=[["Running",use.running,"running"],["Stalled",use.stalled,"stalled"],
    ["Errors",use.errors,"errors"],["Stopped",use.stopped,"stopped"]];
  const tone=use.running?"running":use.starting?"starting":use.errors?"errors":use.stalled?"stalled":"";
  return el("article",{class:"lane-summary"},
    el("div",{class:"lane-summary-title"},el("h3",{},lane.platform),
      el("p",{class:`lane-live ${tone}`},el("span",{class:"lane-pulse","aria-hidden":"true"}),lane.label)),
    el("div",{class:"lane-readout"},
      el("dl",{},metrics.map(([label,value,status])=>el("div",{class:value?status:""},el("dt",{},label),el("dd",{},value)))),
      lane.summary&&el("p",{title:lane.summary},lane.summary)),
    button("View timeline",()=>navigate("timeline",{platform:lane.platform,kind:""}),"secondary"));
}

let laneTimer;
async function refreshLaneCards(grid) {
  const report=grid.parentElement.querySelector(".lane-refresh");
  try {
    const snapshot=await api("qa/live-lanes");
    if(!grid.isConnected)return;
    const current=JSON.stringify(snapshot.lanes);
    if(grid.dataset.snapshot!==current) {
      const focused=grid.contains(document.activeElement)?[...grid.querySelectorAll("button")].indexOf(document.activeElement):-1;
      grid.replaceChildren(...snapshot.lanes.map(laneSummary));
      grid.dataset.snapshot=current;
      if(focused>=0)grid.querySelectorAll("button")[focused]?.focus({preventScroll:true});
    }
    report.textContent="Updates every 15 seconds";
  } catch {
    if(grid.isConnected)report.textContent=grid.children.length?"Last available status · retrying":"Waiting for lane status";
  } finally {
    if(grid.isConnected)laneTimer=setTimeout(()=>refreshLaneCards(grid),15000);
  }
}

function overview() {
  const chosen = stats.featured.length ? stats.featured : stats.lanes.flatMap(lane=>lane.latest.filter(item=>item.image)).slice(0,6);
  const counts = stats.counts;
  const hero = el("section",{class:"hero"},el("img",{class:"hero-image",src:"./media/treat-truce.jpg",alt:""}),
    el("div",{class:"hero-copy"},el("h1",{},"Mushroom Multiverse"),
      el("p",{},"Follow Survival worlds, inspect where they looped back, and turn the evidence into the next QA decision."),
      button("Explore the timeline",()=>navigate("timeline"))),
    el("span",{class:"hero-caption"},"Mushroom · Treat Truce"));
  const cards=el("div",{class:"summary"},
    [["Run records",counts.run,"timeline",{}],["Failure and stall records",counts.failure,"failures",{}],
     ["Verified reopen markers",counts.rewind,"failures",{kind:"rewind"}],["Hourly reviews",counts.guidance,"guidance",{}]]
      .map(([label,value,view,filters])=>el("button",{class:"stat",type:"button",onclick:()=>navigate(view,filters)},el("strong",{},num(value)),label)));
  const lanes=el("section",{},el("div",{class:"heading-row"},el("h2",{},"Test lanes"),
    el("small",{class:"lane-refresh muted"},"Checking lane status")),el("div",{class:"live-lanes"}));
  const evidence=el("section",{},el("div",{class:"heading-row"},el("h2",{},"Captured moments"),
    button("All screenshots",()=>navigate("timeline",{kind:"screenshot"}),"secondary")),gallery(chosen));
  return [lanes,hero,cards,bugSummary(el,stats.bugs,()=>navigate("timeline",{kind:"bugfix"})),evidence,
    stats.warnings?.length?el("p",{class:"tagline"},"Some sources were unavailable on the last import. Previously indexed evidence is still available."):null];
}
function select(label, field, options) {
  const control = el("select",{onchange:e=>{state[field]=e.currentTarget.value;state.offset=0;render()}},
    options.map(([key,value])=>el("option",{value:key},value)));
  control.value=state[field];
  return el("label",{},label,control);
}
const jobScenarios={"guest-rejoin":"Guest rejoin",local:"Local movement and inventory",causeway:"Causeway",
  "causeway-candidate":"Causeway candidate","companion-feed":"Feed Mushroom","companion-stay":"Stay and follow",
  "companion-rescue":"Companion rescue","retail-lead-rejoin":"Windows and Switch lead handoff and rejoin"};

function jobForm(snapshot, message) {
  const input=(label,name,attrs)=>el("label",{class:"job-field"},label,el("input",{name,required:"",...attrs}));
  const pick=(label,name,values)=>el("fieldset",{class:"job-options"},el("legend",{},label),
    el("div",{class:"job-choices"},values.map(value=>el("label",{},el("input",{type:"checkbox",name,value}),
      name==="scenarios"?(jobScenarios[value]||pretty(value)):value))));
  let pending;
  return el("form",{class:"job-form",onsubmit:async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    const data=new FormData(form);
    const plan={objective:data.get("objective"),platforms:data.getAll("platforms"),scenarios:data.getAll("scenarios")};
    const missing=["platforms","scenarios"].find(name=>!plan[name].length);
    if(missing) {
      message.textContent=`Choose at least one ${missing==="platforms"?"platform":"scenario"}.`;
      form.querySelector(`input[name="${missing}"]`)?.focus();
      return;
    }
    for(const field of ["duration_seconds","max_attempts","required_passes","priority_seconds"]) plan[field]=Number(data.get(field));
    const encoded=JSON.stringify(plan);
    if(pending?.encoded!==encoded) pending={encoded,request_id:crypto.randomUUID()};
    const submit=event.currentTarget.querySelector("button");
    submit.disabled=true;
    try {
      const job=await api("control/jobs",{...plan,request_id:pending.request_id});
      await render();
      content.querySelector(".job-message").append("Job accepted. ",el("a",{href:`#job-${job.id}`},"View job"));
    } catch(error) {
      message.textContent=error.message;
      submit.disabled=false;
    }
  }},
    el("h3",{class:"job-form-title"},"Assign a test"),
    el("div",{class:"job-form-body"},
      el("div",{class:"job-targets"},
        input("Objective","objective",{maxlength:"500"}),
        pick("Platforms","platforms",snapshot.platforms),
        pick("Scenarios","scenarios",snapshot.scenarios)),
      el("div",{class:"job-limits"},
        input("Duration (seconds)","duration_seconds",{type:"number",min:60,max:14400,value:1800}),
        input("Priority (seconds)","priority_seconds",{type:"number",min:0,max:14400,value:900}),
        input("Attempt limit","max_attempts",{type:"number",min:1,max:12,value:3}),
        input("Required passes","required_passes",{type:"number",min:1,max:12,value:1}))),
    el("div",{class:"job-form-footer"},message,el("button",{type:"submit"},"Submit job")));
}

function releaseQueueView(queue) {
  if (!queue?.production.length && !queue?.candidates.length) return null;
  const labels={web:"Multiverse website","mac-java":"Mac Java","windows-java":"Windows Java"};
  const states={queued:"Queued",staging:"Staging",staged:"Ready for promotion","staging-failed":"Staging failed",
    "awaiting-native-canary":"Waiting for native canary",blocked:"Blocked"};
  return el("section",{class:"job-item"},el("h3",{},"Releases"),
    el("ul",{},[...queue.production.map(row=>el("li",{},labels[row.target]+" · Live · "+row.revision.slice(0,8))),
      ...queue.candidates.map(row=>el("li",{},labels[row.target]+" · "+(states[row.status]||row.status)+" · "+row.revision.slice(0,8)+(row.reason?" · "+row.reason:"")))]));
}

function jobsView(snapshot) {
  const message=el("output",{class:"job-message",role:"status"});
  const form=snapshot.can_manage&&!snapshot.focused&&jobForm(snapshot,message);
  const fact=(label,value)=>el("div",{},el("dt",{},label),el("dd",{},value));
  const jobs=snapshot.jobs.map(job=>{
    const plan=job.plan;
    const use=job.resource_use;
    const hasTiming=(use.timed_attempts??Number(use.verified_gameplay_seconds>0))>0;
    const verifiedTime=value=>hasTiming?`${value}s`:"Not measured";
    const receipts=new Map(job.attempts.filter(attempt=>attempt.evidence?.sha256&&attempt.evidence?.path)
      .map(attempt=>[attempt.run,`./api/qa/attempt-receipt?${new URLSearchParams({id:job.id,run:attempt.run})}`]));
    const receiptLink=run=>receipts.has(run)&&el("a",{href:receipts.get(run)},"Download native receipt");
    async function change(action,seconds=0) {
      try {
        await api("control/job-action",{id:job.id,request_id:crypto.randomUUID(),action,priority_seconds:seconds});
        await render();
      } catch(error) {message.textContent=error.message;}
    }
    const expiry=el("input",{type:"number",min:1,max:14400,value:600,"aria-label":"Priority seconds"});
    return el("article",{class:"job-card"},
      el("header",{class:"job-card-title"},
        el("div",{class:"job-card-status"},el("span",{class:`job-state ${job.state}`},pretty(job.state)),
          job.priority_active&&el("span",{},`Priority until ${date(job.priority_until*1000)}`)),
        el("h3",{},el("a",{href:`#job-${job.id}`},plan.objective)),
        el("p",{},plan.platforms.join(", ")," · ",plan.scenarios.map(name=>jobScenarios[name]||name).join(", "))),
      el("dl",{class:"job-metrics"},fact("Attempts",`${use.attempts} / ${job.effective_max_attempts}`),
        fact("Passes",`${use.passed} / ${plan.required_passes}`),fact("Verified play",verifiedTime(use.verified_gameplay_seconds))),
      el("div",{class:"job-card-footer"},
      el("details",{},el("summary",{},"Plan and timing"),
        el("dl",{class:"job-timing"},fact("Next action",job.next_action),fact("Deadline",date(job.deadline*1000)),
          fact("Runner time",`${use.runner_seconds}s`),fact("Longest verified span",verifiedTime(use.longest_verified_play_seconds)),
          fact("Job ID",job.id),fact("Policy",plan.policy_version))),
      job.owner_requests?.length>0&&el("details",{},el("summary",{},"Owner requests"),
        el("ul",{},job.owner_requests.map(request=>el("li",{},request.id," · ",pretty(request.state),
          ` · Attempt limit ${request.scope.previous} → ${request.scope.max_attempts}`))),
        snapshot.can_manage&&el("a",{href:"#approvals"},"Open agent requests")),
      snapshot.can_manage&&["queued","running","paused"].includes(job.state)&&el("div",{class:"actions"},
        job.state==="paused"?button("Resume",()=>change("resume")):button("Pause",()=>change("pause")),
        expiry,button("Set priority",()=>{if(expiry.reportValidity())change("prioritize",Number(expiry.value))},"secondary")),
      job.attempts.length>0&&el("details",{},el("summary",{},"Native attempts"),
        el("ul",{},job.attempts.map(attempt=>el("li",{},attempt.scenario," · ",pretty(attempt.state)," · ",attempt.run,
          attempt.evidence&&el("p",{},attempt.evidence.reason),
          attempt.evidence&&el("dl",{class:"runner-details"},
            Object.entries({"Platform":attempt.platform,"Client":attempt.evidence.client_version||attempt.evidence.observed_client_version,
              "Build":attempt.evidence.revision||attempt.evidence.addon_sha256||attempt.evidence.config_sha256,
              "Save":attempt.evidence.save_lineage||attempt.evidence.world,"Input":attempt.evidence.input,
              "Join route":attempt.evidence.route,"Receipt SHA-256":attempt.evidence.sha256})
              .filter(([,value])=>value).flatMap(([label,value])=>[el("dt",{},label),el("dd",{},value)])),
          receiptLink(attempt.run))))),
      el("details",{},el("summary",{},"Decisions"),
        el("ol",{},job.events.map(event=>el("li",{},el("strong",{},pretty(event.kind)),
          " · ",date(event.at*1000),event.kind!=="accepted"&&el("pre",{},JSON.stringify(event.detail,null,2)),
          event.kind!=="dispatch"&&receiptLink(event.detail.run)))))));
  });
  const repairs=snapshot.repairs?.map(repair=>el("li",{},
    el("strong",{},repair.recipe," · ",pretty(repair.state)),
    repair.source_run&&el("p",{},"Source run ",repair.source_run),
    repair.reason&&el("p",{},repair.reason),
    el("a",{href:`./api/qa/comparison-receipt?${new URLSearchParams({record:repair.record})}`},"Download comparison receipt"),
    Object.keys(repair.trials).length>0&&el("ul",{},Object.entries(repair.trials).map(([name,trial])=>
      el("li",{},name," · ",pretty(trial.outcome),trial.run?" · "+trial.run:"")))));
  return [el("div",{class:"heading-row"},el("h2",{},"QA jobs"),button("Refresh",render,"secondary")),
    releaseQueueView(snapshot.release_queue),
    snapshot.mission&&el("p",{class:"job-mission"},snapshot.mission),
    snapshot.focused&&el("a",{href:"#jobs",class:"job-back"},"All QA jobs"),form,!form&&message,
    !snapshot.focused&&el("h3",{class:"job-list-title"},"Recent jobs"),
    jobs.length?el("div",{class:`job-grid${snapshot.focused?" focused":""}`},jobs):el("p",{class:"empty"},"No QA jobs yet."),
    repairs?.length>0&&el("details",{class:"lane"},el("summary",{},"Native harness comparisons"),el("ul",{},repairs))];
}

function approvalSummary(item) {
  if (item.boundary === "QA job attempt allowance") {
    try {
      const scope=JSON.parse(item.scope);
      if (Number.isInteger(scope.previous) && Number.isInteger(scope.max_attempts)) {
        return {request:`Allow up to ${scope.max_attempts} attempts`,
          impact:`Changes the limit from ${scope.previous} to ${scope.max_attempts} if the job is still active.`,
          risk:"More time on the QA runner.", riskLevel:"low", job:scope.job_id,
          displayScope:`${scope.previous} → ${scope.max_attempts} attempts · ${scope.policy_version}`};
      }
    } catch { /* Older requests may have a plain-text scope. */ }
  }
  if (item.boundary === "Add one Bedrock account to a disposable QA run") {
    const host=item.action.match(/^Use (\S+) in the Mac Bedrock client for one disposable LAN rejoin run$/)?.[1];
    const guest=item.scope.match(/Switch (\S+) client as guest\./)?.[1];
    if (host && guest) {
      return {request:`Use ${host} for one Bedrock test`,
        impact:`Disposable Mac world. ${guest} rejoins from Switch.`,
        risk:"Temporary sign-in on the Mac.", riskLevel:"medium"};
    }
  }
  return {request:item.action, impact:item.scope, risk:item.boundary, riskLevel:"unrated"};
}

function permissionsView(items) {
  const row=(label,value)=>[el("dt",{},label),el("dd",{},value)];
  const riskLabels={low:"Low",medium:"Medium",unrated:"Unrated"};
  const cards=items.map(item=>{
    const summary=approvalSummary(item);
    const message=el("output",{role:"status"});
    const pending=item.state==="pending";
    const status={pending:"Needs decision",approved:"Approved pending execution",denied:"Denied",expired:"Expired",
      claimed:"Awaiting execution result",running:"Execution started",executed:"Executed",blocked:"Execution blocked",
      unavailable:"Approved · job changed"};
    const execution=item.execution?.status||item.state;
    const actions=pending&&el("div",{class:"actions"},
      button("Approve once",()=>decide("approved")),button("Deny",()=>decide("denied"),"secondary"));
    async function decide(next) {
      for(const control of actions.querySelectorAll("button")) control.disabled=true;
      try {
        await api("control/approval",{id:item.id,state:next});
        await render();
      } catch(error) {
        message.textContent=error.message;
        for(const control of actions.querySelectorAll("button")) control.disabled=false;
      }
    }
    return el("article",{class:"permission-card"},
      el("div",{class:"permission-request"},
        el("div",{class:"permission-header"},el("span",{},"Request"),
          el("span",{class:`permission-status ${execution}`,title:item.execution?.summary},status[execution]||pretty(execution))),
        el("h3",{},summary.request)),
      el("dl",{class:"permission-facts permission-summary"},row("Impact",summary.impact),
        row("Risk",el("p",{},el("span",{class:`risk-level ${summary.riskLevel}`},riskLabels[summary.riskLevel]),summary.risk))),
      el("div",{class:"permission-footer"},actions,
        el("details",{},el("summary",{},"Details"),el("dl",{class:"permission-facts permission-audit"},
          row("Action",item.action),row("Scope",summary.displayScope||item.scope),row("Boundary",item.boundary),
          row("Reason",item.reason),item.execution?.summary&&row("Outcome",item.execution.summary),row("From",item.agent),
          row(item.decided?"Decided":"Expires",date(item.decided||item.expires)),
          row("Receipt",el("code",{},item.id)),summary.job&&row("QA job",el("a",{href:`#job-${summary.job}`},summary.job))))),
      message);
  });
  return [el("div",{class:"heading-row"},el("h2",{},"Agent-to-human requests"),button("Refresh",render,"secondary")),
    cards.length?el("div",{class:"permission-grid"},cards):el("p",{class:"empty"},"No permission requests yet.")];
}

function controlView(snapshot) {
  const labels={check:"Check now", restart:"Restart safely", pause:"Pause", resume:"Resume"};
  const names=Object.fromEntries(snapshot.runners.map(run=>[run.id,run.name]));
  const pending=new Set(snapshot.commands.filter(row=>["queued","draining"].includes(row.state)).map(row=>row.target));
  const message=el("output",{class:"control-message","aria-live":"polite"});
  function actions(runner) {
    return runner.actions.filter(action=>action!=="pause"||!runner.paused)
      .filter(action=>!["resume","restart"].includes(action)||runner.paused===(action==="resume"))
      .map(action=>el("button",{type:"button",class:"secondary",disabled:pending.has(runner.id)?"":null,onclick:async event=>{
        const control=event.currentTarget;
        control.disabled=true;
        try {
          const receipt=await api("control/actions",{target:runner.id,action,request_id:crypto.randomUUID()});
          message.textContent=receipt.detail;
          if (state.view==="control") refreshControl(render,400);
        } catch(error) {
          message.textContent=error.message;
          control.disabled=false;
        }
      }},labels[action]));
  }
  function condition(lane) {
    const tone=["healthy","waiting","attention","idle"].includes(lane.tone)?lane.tone:"idle";
    return [el("span",{class:`runner-status ${tone}`},lane.status_label||"Awaiting observation"),
      Object.hasOwn(lane,"target")&&el("small",{},`${lane.active} active · ${lane.starting} starting · ${lane.target==null?"memory-based capacity":"target "+lane.target}`),
      lane.next_revision&&el("small",{},`Next worker build ${lane.next_revision}`),
      lane.scenario&&el("small",{},lane.scenario),
      lane.retry_at&&el("small",{},`Next retry ${date(lane.retry_at*1000)}${lane.retry_scenario ? ` · ${lane.retry_scenario}` : ""}`),
      el("dl",{class:"runner-details"},el("dt",{},"What’s wrong"),el("dd",{},lane.problem||"Waiting for a runner report."),
        el("dt",{},"What you can do"),el("dd",{},lane.next_action||"Refresh to check again."))];
  }
  const cards=el("div",{class:"lanes control-runners"},snapshot.runners.map(runner=>el("article",{class:"lane"},
    el("h3",{},runner.name),
    runner.lanes.length ? el("div",{class:`control-lanes${runner.lanes.length>1?" paired":""}`},
      runner.lanes.map(lane=>el("div",{class:"control-lane"},runner.name!==lane.platform&&el("strong",{},lane.platform),condition(lane)))) :
      el("div",{class:"control-lane"},condition(runner.health||{}),
        snapshot.observed_at&&el("small",{},`Last checked ${date(snapshot.observed_at)}.`)),
    el("div",{class:"actions"},actions(runner)),
    pending.has(runner.id)&&el("small",{class:"muted"},"Action pending"))));
  const reviewLanes=Object.entries(snapshot.review_backpressure||{});
  const intake=reviewLanes.length&&el("section",{class:"control-history"},el("h3",{},"Java trial intake"),
    el("p",{},"Only new standing trials wait for review. Active trials and release checks continue."),
    el("ul",{},reviewLanes.map(([host,review])=>el("li",{},
      el("strong",{},host==="mac"?"Mac":"Dad’s Beast"),
      el("span",{},review.held
        ? `Waiting for reviews · ${review.pending} queued · resumes at ${review.resume_at}`
        : review.pause_at==null ? `${review.pending} queued · automatic throttling off`
          : `${review.pending} queued · holds new trials at ${review.pause_at}`)))));
  const history=el("section",{class:"control-history"},el("h3",{},"Recent actions"),
    snapshot.commands.length?el("ol",{},snapshot.commands.map(row=>el("li",{},
      el("strong",{},`${names[row.target] || row.target} · ${labels[row.action] || row.action}`),
      el("span",{},`${pretty(row.state)} · ${date(row.updated_at)}`),el("p",{},row.detail)))):
      el("p",{class:"muted"},"No runner actions recorded."));
  return [el("div",{class:"heading-row"},el("h2",{},"Runner control"),button("Refresh",render,"secondary")),
    !snapshot.can_manage&&el("p",{class:"muted"},snapshot.read_only?"Read-only access.":"Sign in at mushroommultiverse.com to queue actions."),
    intake,cards,message,history];
}

function catalogPanel(rows) {
  return el("dl",{class:"catalog-facts permission-facts permission-audit"},
    rows.filter(([,value])=>value).flatMap(([label,value])=>[el("dt",{},label),el("dd",{},value)]));
}

function catalogCard(title, status, rows, footer, metadata) {
  return el("article",{class:"permission-card catalog-card"},
    el("div",{class:"permission-request"},el("h3",{},title),status&&el("small",{class:"muted"},status)),
    metadata,catalogPanel(rows),footer);
}

function publicReference(value) {
  if (!value) return null;
  try {
    const ref=new URL(value);
    return ref.protocol==="https:" && !ref.username && !ref.password
      ? el("a",{href:ref.href,target:"_blank",rel:"noreferrer"},ref.hostname) : null;
  } catch { return null; }
}

async function pokeImage(file) {
  if (!file?.size) return undefined;
  const limit = 2 * 1024 * 1024;
  let photo = file;
  if (!["image/png","image/jpeg"].includes(file.type) || file.size > limit) {
    const bitmap = await createImageBitmap(file).catch(() => null);
    if (!bitmap) throw new Error("Choose a readable photo or screenshot.");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", {alpha:false});
    if (!context) { bitmap.close(); throw new Error("Choose a smaller image."); }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    photo = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .84));
    if (!photo || photo.size > limit) throw new Error("Choose a smaller image.");
  }
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",", 2)[1]);
    reader.onerror = () => reject(new Error("The attached image could not be read."));
    reader.readAsDataURL(photo);
  });
  return {mime:photo.type,data};
}

function pokeForm(record) {
  const result = el("output",{class:"catalog-result","aria-live":"polite"});
  const save = el("button",{type:"submit"},"Send poke");
  let attempt;
  const form = el("form",{class:"catalog-form-fields poke-form",onsubmit:async event=>{
    event.preventDefault();
    if (save.disabled) return;
    const fields = new FormData(event.currentTarget);
    save.disabled = true;
    result.textContent = "";
    try {
      const text = String(fields.get("text")).trim();
      if (!text) throw new Error("Describe what happened.");
      const image = await pokeImage(fields.get("image"));
      const payload = {text,record:record?.id,image};
      const signature = JSON.stringify(payload);
      if (attempt?.signature !== signature) attempt = {signature,id:crypto.randomUUID()};
      await api("control/poke",{...payload,id:attempt.id});
      form.replaceChildren(el("p",{role:"status"},"Poke received."),
        button("View pokes",()=>{if(dialog.open)dialog.close();navigate("pokes")},"secondary"));
    } catch(error) {
      result.textContent = error.message;
      save.disabled = false;
    }
  }},
    record&&el("p",{class:"poke-context"},"Attached record · ",record.display_title || record.title),
    el("label",{},"What happened?",el("textarea",{name:"text",rows:3,maxlength:4000,required:""})),
    el("label",{},"Photo or screenshot",el("input",{type:"file",name:"image",accept:"image/*"})),
    el("div",{class:"actions"},save,result));
  return el("details",{class:"catalog-form"},el("summary",{},"Poke"),form);
}

const pokeStatuses = {received:"Received",classified:"Classified",action:"Action taken",measured:"Measured"};

function pokeInbox(items) {
  return [
    el("div",{class:"heading-row"},el("h2",{},"Pokes"),button("Refresh",render,"secondary")),
    pokeForm(),
    items.length ? el("div",{class:"catalog-list"},items.map(item=>el("article",{class:"permission-card catalog-card poke-card"},
      el("div",{class:"record-meta"},el("strong",{},pokeStatuses[item.status] || item.status),timeNode(item.updated_at)),
      el("p",{class:"prose"},item.text),
      item.kind&&el("p",{},"Kind · ",pretty(item.kind).replaceAll("-"," ")),
      item.record&&button("Open attached record",()=>openRecord(item.record),"secondary"),
      item.image&&el("img",{src:"./api/control/poke-image?"+new URLSearchParams({id:item.id}),loading:"lazy",
                           alt:"Photo attached to the poke"}),
      item.action&&el("p",{},el("strong",{},"Action "),item.action.text," ",publicReference(item.action.url)),
      item.measured&&el("p",{},el("strong",{},"Measured "),item.measured.text," ",publicReference(item.measured.url)))))
      : el("p",{class:"empty"},"No pokes yet.")
  ];
}

function catalogForm(title, submit, endpoint, fields, collect) {
  let submitted;
  const result=el("output",{class:"catalog-result","aria-live":"polite"});
  const save=el("button",{type:"submit"},submit);
  const form=el("form",{class:"catalog-form-fields",onsubmit:async event=>{
    event.preventDefault();
    const view=state.view;
    const payload=collect(new FormData(event.currentTarget));
    const signature=JSON.stringify(payload);
    if (submitted?.signature!==signature) submitted={signature,id:crypto.randomUUID()};
    save.disabled=true;
    result.textContent="";
    try {
      await api(endpoint,{...payload,id:submitted.id});
      if (state.view!==view) return;
      await render();
      if (state.view===view) {
        const feedback=el("p",{class:"catalog-result-message",role:"status",tabindex:"-1"},
          view==="scenarios"?"Scenario idea submitted.":"Guidance saved.");
        content.querySelector(".heading-row")?.after(feedback);
        feedback.focus({preventScroll:true});
      }
    } catch(error) {
      result.textContent=error.message;
      save.disabled=false;
    }
  }},fields,el("div",{class:"actions catalog-submit"},save,result));
  return el("details",{class:"catalog-form"},el("summary",{},title),form);
}

function catalogInput(label,name,limit,{multiline=false,optional=false,type="text"}={}) {
  return el("label",{},label,el(multiline?"textarea":"input",
    {name,maxlength:limit,required:optional?null:"",type:multiline?null:type,rows:multiline?2:null}));
}

function worldCoverage({axes,groups}) {
  const controls=new Map();
  const result=el("output",{"aria-live":"polite"});
  const breakdown=el("div",{class:"muted"});
  const count=rows=>rows.reduce((sum,row)=>sum+row.count,0);
  function update() {
    const rows=groups.filter(row=>[...controls].every(([key,select])=>
      !select.value||select.value===row.observed[key]));
    const n=count(rows);
    result.textContent=n ? n+" recorded run"+(n===1?"":"s") : "Never tested in recorded runs";
    breakdown.textContent=[...new Set(rows.map(row=>row.platform))].map(platform=>
      platform+" ("+count(rows.filter(row=>row.platform===platform))+")").join(" · ");
  }
  const fields=Object.entries(axes).map(([key,values])=>{
    const label=key.replaceAll("_"," ").replace(/^./,letter=>letter.toUpperCase());
    const select=el("select",{onchange:update,"aria-label":label},el("option",{value:""},"Any"),
      values.map(value=>el("option",{value},value+" ("+count(groups.filter(row=>row.observed[key]===value))+")")));
    controls.set(key,select);
    return el("label",{},label,select);
  });
  update();
  return el("section",{class:"catalog-section"},
    el("div",{class:"heading-row"},el("h3",{},"World coverage"),
      button("Clear filters",()=>{controls.forEach(select=>select.value="");update();},"secondary")),
    el("p",{class:"muted"},"Counts beside each option cover all reports. The total requires every selected setting in the same public run. Missing settings stay unknown."),
    el("div",{class:"world-filters"},fields),result,breakdown);
}

function scenariosView({world_coverage:world,catalog,job_scenarios:jobs,proposals,can_manage:canManage}) {
  const filter=el("input",{type:"search","aria-label":"Filter scenarios",placeholder:"Filter scenarios",autocomplete:"off"});
  const audited=catalog.map(item=>{
    const lanes=Object.keys(item.lanes);
    return {text:JSON.stringify(item).toLowerCase(), card:catalogCard(item.title,lanes.length?"Has a runner":"Fixture needed",[
      ["Player goal",item.player_goal],["Verify",el("ul",{},item.checks.map(check=>el("li",{},check)))],
      ["Runners",lanes.join(", ")],["Source",publicReference(item.inspired_by)]
    ],el("details",{class:"catalog-disclosure"},el("summary",{},`Variations (${item.variations.length})`),
      el("ul",{},item.variations.map(variation=>el("li",{},[variation.terrain,variation.equipment,variation.training].filter(Boolean).join(" · "))))))};
  });
  const suggested=proposals.map(item=>({text:JSON.stringify(item).toLowerCase(),card:catalogCard(item.title,
    item.source==="scenario-scout"?"Proposed by Scenario scout":"Proposed by operator",[
      ["Player goal",item.goal],["Mod feature",item.capability],["Verify",item.assertion],["Source",publicReference(item.reference)]
    ])}));
  const slots=[el("div",{class:"permission-grid"}),el("div",{class:"permission-grid"}),el("ul",{class:"catalog-job-list"})];
  function show() {
    const query=filter.value.trim().toLowerCase();
    for (const [index,list] of [audited,suggested].entries()) {
      const matches=list.filter(item=>item.text.includes(query));
      slots[index].replaceChildren(...(matches.length?matches.map(item=>item.card):[
        el("p",{class:"empty"},query?"No matching scenarios.":"No ideas proposed yet.")]));
    }
    const names=jobs.map(name=>jobScenarios[name]||pretty(name)).filter(name=>name.toLowerCase().includes(query));
    slots[2].replaceChildren(...names.map(name=>el("li",{},name)));
  }
  filter.addEventListener("input",show);
  show();
  const fields=[
    catalogInput("Title","title",100),catalogInput("Mod feature","capability",200),
    catalogInput("Player goal","goal",500,{multiline:true}),catalogInput("What should the runner verify?","assertion",500,{multiline:true}),
    catalogInput("Source URL (optional)","reference",350,{optional:true,type:"url"})
  ];
  return [
    el("div",{class:"heading-row"},el("h2",{}, "Scenarios"),button("Refresh",render,"secondary")),
    world && worldCoverage(world),
    el("div",{class:"catalog-toolbar"},filter,canManage&&catalogForm("Propose a scenario","Submit idea","control/scenario-idea",
      fields,data=>Object.fromEntries(data))),
    el("section",{class:"catalog-section"},el("h3",{},`Scenario library (${catalog.length})`),slots[0]),
    el("section",{class:"catalog-section"},el("h3",{},`Proposed ideas (${proposals.length})`),slots[1]),
    el("section",{class:"catalog-section"},el("div",{class:"heading-row"},el("h3",{},`QA job options (${jobs.length})`),
      el("a",{href:"#jobs"},"Assign work")),slots[2])
  ];
}

function agentRuntime(runtime) {
  if (!runtime) return null;
  const effort=runtime.effort?.replace(/^./,letter=>letter.toUpperCase());
  const fields=[
    ["Harness",runtime.harness],
    ["Model",runtime.scripted?"No model":runtime.model||"Provider default"],
    ["Reasoning effort",runtime.scripted?"Not applicable":effort||"Provider default"]
  ];
  return el("dl",{class:"agent-runtime"},fields.map(([label,value])=>
    el("div",{},el("dt",{},label),el("dd",{},value))));
}

function agentsView({agents,scout,guidance=[],can_manage:canManage}) {
  const phases=agents.map(agent=>{
    const research=agent.research;
    const recent=research?.checked_at ? research.checked_at*1000 : agent.last_exit?.at;
    const next=agent.next_case;
    const queue=agent.queue;
    const state=queue?.active?`${queue.active} active`:agent.active?"Checking":queue?.queued?`${queue.queued} queued`:"";
    const prompts=guidance.filter(item=>item.agent===agent.id);
    const notes=research?.sources?.length ? el("details",{class:"catalog-disclosure"},
      el("summary",{},"Sources and verification"),
      el("p",{},research.evidence),
      el("ul",{},research.sources.filter(source=>/^https:\/\//.test(source.url)).map(source=>
        el("li",{},el("a",{href:source.url,target:"_blank",rel:"noopener noreferrer"},source.title))))) : null;
    return catalogCard(agent.name,state,[
      ["Role",agent.responsibility],["Boundary",agent.boundary],
      ["Queue",queue ? `${queue.active} active · ${queue.queued} queued` : null],
      ["Next case",next?.scenario||next?.label],["Next check",next?.next_check_at&&date(next.next_check_at*1000)],
      ["Last check",recent&&date(recent)],
      ["Strategy",research?.topic],
      ["Research",research?.status&&[research.status,research.method||research.reason].filter(Boolean).join(" · ")],
      ["Prior records read",research?.history_count ?? null],
      ["Latest coached outcome",research?.outcome?.replaceAll("-"," ")],
      ["Next check",research?.retry_at&&date(research.retry_at*1000)],
      ["Research",agent.id==="scenario-scout" && scout?.status ? [scout.status,scout.reason].filter(Boolean).join(" · ") : null],
      ["Next research",agent.id==="scenario-scout" && scout?.retry_at ? date(scout.retry_at*1000) : null]
    ],notes ?? (prompts.length?el("details",{class:"catalog-disclosure"},el("summary",{},`Guidance (${prompts.filter(item=>item.active).length} active)`),
      el("ul",{},prompts.map(item=>el("li",{},el("p",{},item.prompt),
        el("small",{},`${item.active?"Expires":"Expired"} ${date(item.expires*1000)}`))))):null),agentRuntime(agent.runtime));
  });
  const steering=agents.filter(agent=>agent.steerable);
  const fields=[
    el("label",{},"Agent",el("select",{name:"agent"},steering.map(agent=>el("option",{value:agent.id},agent.name)))),
    el("label",{},"Duration",el("select",{name:"duration_seconds"},[[3600,"1 hour"],[21600,"6 hours"],[86400,"24 hours"]]
      .map(([value,label])=>el("option",{value},label)))),
    catalogInput("What should this agent focus on?","prompt",700,{multiline:true})
  ];
  return [
    el("div",{class:"heading-row"},el("h2",{},"Agents"),button("Refresh",render,"secondary")),
    canManage&&steering.length>0&&catalogForm("Guide an agent","Save guidance","control/agent-guidance",fields,data=>
      ({agent:data.get("agent"),prompt:data.get("prompt"),duration_seconds:Number(data.get("duration_seconds"))})),
    el("div",{class:"permission-grid catalog-section"},phases)
  ].filter(Boolean);
}
let controlTimer;
function refreshControl(fn, delay=5000) {
  clearTimeout(controlTimer);
  controlTimer=setTimeout(()=>{if(state.view==="control"&&!state.q) fn()},delay);
}
async function render() {
  const request = ++state.request;
  clearTimeout(laneTimer);
  liveViews?.dispose();
  liveViews=null;
  dojoView?.dispose();
  dojoView=null;
  incidentQueue?.dispose();
  incidentQueue=null;
  if (state.view !== "architecture" || state.q) {
    architectureView?.dispose();
    architectureView=null;
  }
  for (const a of tabs.querySelectorAll("[data-view]")) {
    if (a.dataset.view===state.view && !state.q) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  try {
    if (!stats || (state.view==="overview" && !state.q)) await refreshStats();
    if (request!==state.request) return;
    swimlanes?.dispose();
    swimlanes=null;
    if (state.view==="architecture"&&!state.q) {
      if (!architectureView) {
        architectureView=createArchitecture({el,api,openRecord,navigate,initialRoute:state.archRoute});
        content.replaceChildren(architectureView.element);
      } else {
        architectureView.setRoute(state.archRoute);
      }
      return;
    }
    if (state.view==="backlog"&&!state.q) {
      const snapshot=await api("qa/backlog");
      if (request!==state.request) return;
      content.replaceChildren(backlogView(snapshot,{el,link,date,refresh:render}));
      return;
    }
    if (state.view==="jobs"&&!state.q) {
      const snapshot=await api("qa/jobs"+(state.job?"?"+new URLSearchParams({id:state.job}):""));
      if (request!==state.request) return;
      const view=state.job?{jobs:[snapshot],focused:true,can_manage:snapshot.can_manage}:snapshot;
      content.replaceChildren(...jobsView(view).filter(Boolean));
      return;
    }
    if (state.view==="pokes"&&!state.q) {
      const {items}=await api("control/pokes");
      if (request===state.request) content.replaceChildren(...pokeInbox(items));
      return;
    }
    if (state.view==="approvals"&&!state.q) {
      const {items}=await api("approvals");
      if (request!==state.request) return;
      content.replaceChildren(...permissionsView(items));
      return;
    }
    if (["scenarios","agents"].includes(state.view)&&!state.q) {
      const view=state.view;
      const snapshot=await api(view==="scenarios"?"qa/scenario-browser":"qa/agent-browser");
      if (request!==state.request) return;
      content.replaceChildren(...(view==="scenarios"?scenariosView(snapshot):agentsView(snapshot)));
      return;
    }
    if (state.view==="incidents"&&!state.q) {
      incidentQueue=createIncidentQueue({el,api,openRecord,timeNode});
      content.replaceChildren(incidentQueue.element);
      return;
    }
    if (state.view==="dojo"&&!state.q) {
      dojoView=createDojo({el,api});
      content.replaceChildren(dojoView.element);
      return;
    }
    if (state.view==="live"&&!state.q) {
      liveViews=createLiveViews({el,api});
      content.replaceChildren(liveViews.element);
      return;
    }
    if (state.view==="timeline"&&!state.q&&!state.kind&&!state.run) {
      swimlanes=createSwimlanes({el,api,openRecord,photo,focused:state.platform,
        browseBugs:()=>navigate("timeline",{kind:"bugfix"})});
      content.replaceChildren(swimlanes.element);
      return;
    }
    if (state.view==="rungs"&&!state.q) {
      const board=el("section", {class:"panel",hidden:true});
      content.replaceChildren(board);
      api("qa/rungs").then(snapshot=>{
        if (request!==state.request||!snapshot.lanes.length) return;
        const labels={mac:"Mac",linux:"Dad’s Beast · Linux",windows:"Windows"};
        const rows=snapshot.lanes.map(lane=>el("li",{},el("strong",{},labels[lane.host]),
          el("ul",{},lane.rungs.map(rung=>{
            const starts=Number.isInteger(rung.start_count)?` · ${rung.start_count} starts`:"";
            const status=rung.start_count===0?"Waiting for starts":rung.parked?"Parked":"Active";
            const record=rung.tries?`${Math.round(rung.rate*100)}% (${rung.wins}/${rung.tries})`:"Untried";
            const label=`${rung.label} · ${record} · ${status}${starts}`;
            if (!rung.starts?.length) return el("li",{},label);
            return el("li",{},el("details",{},el("summary",{},label),el("ul",{},rung.starts.map(start=>{
              const outcome=start.tries?`${start.wins}/${start.tries} wins`:"Untried";
              const conditions=[start.kind,start.biome?.replace("minecraft:","").replaceAll("_"," "),start.weather,
                Number.isInteger(start.time_of_day)?`tick ${start.time_of_day}`:null,
                start.spare_food?`+${start.spare_food} food`:null,
                start.unscored?`${start.unscored} unscored`:null].filter(Boolean);
              return el("li",{},[start.id,outcome,...conditions].join(" · "));
            }))));
          }))));
        board.replaceChildren(el("h2",{},"Expedition rungs"),el("ul",{},rows));
        board.hidden=false;
      }).catch(()=>{});
      return;
    }
    if (state.view==="overview"&&!state.q) {
      content.replaceChildren(...overview().filter(Boolean));
      refreshLaneCards(content.querySelector(".live-lanes"));
      return;
    }
    if (state.view==="control"&&!state.q) {
      const snapshot=await api("control");
      if (request!==state.request) return;
      content.replaceChildren(...controlView(snapshot).filter(Boolean));
      if (snapshot.commands.some(row=>["queued","draining"].includes(row.state))) refreshControl(render);
      return;
    }
    if (state.view==="reviews") {
      const rows=await api("feedback?"+new URLSearchParams({q:state.q}));
      if (request!==state.request) return;
      content.replaceChildren(el("div",{class:"heading-row"},el("h2",{},"Review queue"),
          el("span",{class:"muted"},num(rows.length)+(rows.length===1?" thread":" threads"))),
        rows.length?el("div",{},rows.map(row=>el("article",{class:"thread"},
          el("div",{class:"record-meta"},[pretty(row.kind),pretty(row.state),row.author,pretty(row.role)].map(value=>
            el("span",{},value)),timeNode(row.at)),
          el("p",{class:"prose"},row.body),button(row.record_title+" · "+row.replies+" replies",()=>openRecord(row.record_id),"secondary")))):
          el("p",{class:"empty"},state.q?"No review threads match that search.":"Open a run, failure or guidance record to start an evidence-linked review."));
      return;
    }
    const result=await api("records?"+new URLSearchParams({q:state.q,kind:state.kind,platform:state.platform,run:state.run,order:state.order,offset:state.offset}));
    if (request!==state.request) return;
    const title=state.q?"Search results":state.kind==="bugfix"?"Verified bug fixes":views[state.view][0];
    const opts=(state.view==="failures"?[["failure","Failures"],["rewind","Rewinds"]]:[["","All records"],...Object.entries(kinds)]);
    const fixView=state.kind==="bugfix";
    const platformOptions=stats.lanes.map(({name})=>[name,name]);
    if (fixView) platformOptions.push(["Windows · Bedrock","Windows · Bedrock"],["Bedrock server","Bedrock server"]);
    content.replaceChildren(el("div",{class:"heading-row"},el("h2",{},title),el("span",{class:"muted"},
        num(result.total)+(fixView?(result.total===1?" fix":" fixes"):" records"))),
      el("div",{class:"toolbar"},
        select("Evidence","kind",opts),select("Platform","platform",[["","All platforms"],...platformOptions,
          ["Project",fixView?"Harness regression only":"Project"]]),
        select("Order","order",[["newest","Newest first"],["oldest","Oldest first"]]),
        state.run && button("Clear run filter",()=>{state.run="";state.offset=0;render()},"secondary")),
      result.items.length ? (state.kind==="screenshot"?gallery(result.items):timeline(result.items,true)) : el("p",{class:"empty"},"No evidence matches those filters."),
      el("div",{class:"actions"},state.offset>0?button("Previous page",()=>page(-40),"secondary"):null,
        state.offset+result.items.length<result.total?button("Next page",()=>page(40),"secondary"):null));
  } catch(error) {
    if (request===state.request) content.replaceChildren(el("p",{class:"empty"},error.message),button("Retry",render));
  }
}
function page(step) { state.offset=Math.max(0,state.offset+step);render();content.scrollIntoView({block:"start"}); }
function reviewForm(key, parent = null) {
  const author=el("input",{name:"author",value:localStorage.getItem("multiverse-review-name")||"Abel",maxlength:60,required:""});
  const kind=el("select",{name:"kind"},["question","suggestion","observation"].map(x=>el("option",{value:x},pretty(x))));
  const body=el("textarea",{name:"body","aria-label":parent?"Reply":"Feedback",maxlength:4000,required:"",placeholder:parent?"Respond with evidence or a proposed next test.":"What needs an answer or a change?"});
  const output=el("output",{"aria-live":"polite"});
  const submit=el("button",{type:"submit"},parent?"Post reply":"Add to review queue");
  return el("form",{class:"review-form",onsubmit:async event=>{
      event.preventDefault();submit.disabled=true;
      try {
        await api("feedback",{key,parent,kind:parent?"reply":kind.value,body:body.value,author:author.value});
        localStorage.setItem("multiverse-review-name",author.value);
        await refreshStats();await showRecord(key,false);
        if(state.view==="reviews") render();
      } catch(error) {output.textContent=error.message;submit.disabled=false;}
    }},el("div",{class:"actions"},el("label",{},"Name",author),!parent&&el("label",{},"Feedback type",kind)),
    body,el("div",{class:"actions"},submit,output));
}
function thread(entry, replies, readOnly = false) {
  const replyToggle=!readOnly&&el("details",{},el("summary",{},"Reply"),reviewForm(entry.record_id,entry.id));
  const controls=!readOnly&&el("div",{class:"actions"},button(entry.state==="open"?"Resolve":"Reopen",async()=>{
    try {
      await api("feedback/resolve",{id:entry.id,state:entry.state==="open"?"resolved":"open"});
      await refreshStats();await showRecord(entry.record_id,false);
      if(state.view==="reviews") render();
    } catch(error) { controls.append(el("span",{role:"alert"},error.message)); }
  },"secondary"));
  return el("article",{class:"thread"},el("div",{class:"record-meta"},
    [entry.kind,entry.state,entry.author,entry.role].map(value=>el("span",{},pretty(value))),timeNode(entry.at)),
    el("p",{class:"prose"},entry.body),replies.map(reply=>el("div",{class:"reply"},
      el("div",{class:"record-meta"},reply.author,reply.role,timeNode(reply.at)),el("p",{class:"prose"},reply.body))),controls,replyToggle);
}
const stoppedStates = {failed:"Stopped",blocked:"Blocked",stopped:"Stopped",error:"Runner error"};
const stopLabels = {"gameplay-stall":"Gameplay stalled","owner-death":"Player death recorded",
  "companion-loss":"Lost contact with Mushroom",
  "The player could not find a dry route back to the expedition bed":"Rules couldn’t route the player back to bed"};

function linkedAttempts(attempts) {
  const reasons = new Map();
  const rows = attempts.map(item=>{
    const status = item.meta.status;
    const terminal = stoppedStates[status];
    const observed = item.observation?.state;
    const label = terminal || (["passed","finished"].includes(status) ?
      (item.meta.verified_closed_save ? "Archived" : "Finished") :
      activityLabels[observed] || "No recent activity");
    const reason = item.stop_reason && (stopLabels[item.stop_reason.title] || item.stop_reason.title);
    const ending = terminal && (reason || "Cause unavailable");
    if (ending) reasons.set(ending,(reasons.get(ending)||0)+1);
    return el("li",{},el("button",{type:"button",class:"campaign-attempt secondary",onclick:()=>openRecord(item.id)},
      el("span",{class:"campaign-attempt-meta"},el("strong",{class:terminal?"campaign-stopped":""},label),
        item.platform,timeNode(item.at)),
      el("span",{},ending || item.observation?.reason || item.meta.workspace_findings?.objective || item.run_id),
      item.meta.rewind_reason && el("small",{class:"muted"},"Reopen reason · ",item.meta.rewind_reason),
      item.meta.rewinds>0 && el("small",{class:"muted"},item.meta.rewinds,
        item.meta.rewinds===1?" verified reopen":" verified reopens")));
  });
  const breakdown = [...reasons].sort((first,second)=>second[1]-first[1]);
  return el("section",{class:"campaign-attempts"},el("h3",{},"Other attempts with this Mushroom"),
    el("p",{class:"tagline"},attempts.length," recent attempts linked by the same dog identity."),
    breakdown.length>0 && el("div",{class:"campaign-breakdown"},el("h4",{},"Why attempts stopped"),
      el("ul",{},breakdown.map(([reason,count])=>el("li",{},
        el("span",{},reason),el("strong",{},count),
        el("meter",{min:0,max:attempts.length,value:count,"aria-label":reason}))))),
    el("ol",{class:"campaign-attempt-list"},rows));
}

function runOverview(record) {
  const meta = record.meta || {};
  const quest = record.quest || {};
  const {activity, recovery, start, index, issues = []} = record.run_detail || {};
  const {respawn, objective, progress = []} = meta.workspace_findings || {};
  const report = compact(record.body);
  const resultLabels = {passed:"Passed", blocked:"Blocked", failed:"Failed", stopped:"Stopped",
    finished:"Finished", error:"Runner error", held:"On hold", ready:"Runner reported ready",
    starting:"Starting", resuming:"Resuming", ended:"Ended"};
  const harnessFailure = activity?.reason?.startsWith("Controller trace silent");
  const closed = recovery?.disposition?.closed || meta.verified_closed_save;
  const runtime = activity && (closed ? "Archived and closed"
    : harnessFailure ? (recovery?.overdue ? "Harness failure · overdue" : "Harness failure · controller silent")
    : activityLabels[activity.state] || pretty(activity.state));
  const qaStall = activity?.fresh && activity.state === "attention" && record.platform?.endsWith("Java");
  const reason = activity?.reason?.replace(/ · check the (worker|current objective)$/, "");
  const observed = activity && el("p",{class:"run-observation"},
    activity.fresh && activity.state !== "ended" ? "Latest runner sample · " : "Last runner sample · ",
    timeNode(activity.at));
  const dimension = {"minecraft:overworld":"the Overworld", "minecraft:the_nether":"the Nether",
    "minecraft:the_end":"the End"}[respawn?.dimension];
  const playerStatus = meta.player_status;
  const health = respawn && (typeof respawn.max_health === "number"
    ? `${respawn.health}/${respawn.max_health} health` : `${respawn.health} health`);
  const terminal = ["passed","failed","blocked","stopped","error","finished","ended"].includes(meta.status);
  const primaryState = closed ? "Archived and closed" : terminal ? resultLabels[meta.status]
    : (activity?.fresh || activity?.state === "ended") ? runtime
    : activity ? "No recent runner signal" : resultLabels[meta.status] || "Run state unavailable";
  const bedrockReport = record.platform?.includes("Bedrock") && resultLabels[meta.status] && report;
  const problem = ["blocked","failed","stopped","error"].includes(meta.status);
  const shownIssues = issues.filter((item,i) => issues.findIndex(other => other.title === item.title) === i);
  const milestones = [];
  if (index && !progress.length) {
    if (quest.mode === "assisted") milestones.push("Reported expedition stage · "+index+".");
    else if (start && quest.advanced === 0) milestones.push("Remained at "+index+". No new expedition milestone was recorded.");
    else if (start && quest.advanced > 0) milestones.push(start+" → "+index+" · "+num(quest.advanced)+" milestones advanced.");
    else milestones.push("Furthest recorded milestone · "+index+". Starting milestone unavailable.");
  }
  if (typeof meta.checkpoints === "number") {
    milestones.push(meta.checkpoints ? num(meta.checkpoints)+" checkpoint saves recorded for this run." : "No checkpoint saves recorded for this run.");
  }
  if (meta.rewinds > 0) milestones.push(num(meta.rewinds)+(meta.rewinds === 1 ? " verified checkpoint reopen." : " verified checkpoint reopens."));
  milestones.push(...progress);

  return el("div",{class:"run-overview"},
    el("section",{},el("h3",{},"State"),
      el("p",{},el("strong",{},primaryState)),
      activity && runtime !== primaryState && el("p",{},runtime),
      reason && reason !== runtime && el("p",{},reason),
      meta.assisted_exit && el("p",{},({
        completed:"The assisted job completed and the native client verified the closed save.",
        "controller-exited":"The assisted controller exited. The runner closed and saved the world.",
        deadline:"The assisted job reached its time limit. The runner closed and saved the world.",
        "runner-expired":"The runner stopped reporting. Minecraft closed and verified the save independently."
      })[meta.assisted_exit]),
      qaStall && recovery && el("p",{class:recovery.overdue?"recovery-overdue":"run-owner"},
        duration(recovery.age)+" stalled · "+duration(recovery.deadline-recovery.since)+" timeout"),
      qaStall && el("p",{class:"run-owner"},"Gameplay QA owns the recovery. No action is needed from you."),
      observed,
      respawn && el("p",{},`Last player capture · Respawned${dimension ? " in "+dimension : ""} with ${health}${respawn.inventory_empty ? " and an empty inventory" : ""}.`),
      respawn && el("p",{class:"run-observation"},timeNode(respawn.at)),
      !respawn && playerStatus && el("p",{},"Last player status · ",playerStatus.text),
      !respawn && playerStatus && el("p",{class:"run-observation"},timeNode(playerStatus.at))),
    el("section",{class:"run-issues"},el("h3",{},"Issues"),
      problem && bedrockReport && el("p",{},report),
      shownIssues.length ? el("ul",{},shownIssues.map(item=>el("li",{},
        el("a",{href:"#record-"+item.id,onclick:event=>{event.preventDefault();openRecord(item.id)}},stopLabels[item.title] || item.title),
        el("small",{class:"issue-time"}," · ",timeNode(item.at, record.at)))))
        : !(problem && bedrockReport) && el("p",{},problem ? "No specific cause was recorded." : "No failure was recorded in the available evidence.")),
    meta.field_replans?.length && el("section",{class:"run-recovery"},el("h3",{},"Changed tactics in the same world"),
      el("ul",{},meta.field_replans.map(replan=>el("li",{},stopLabels[replan.reason] || replan.reason,
        el("small",{class:"issue-time"}," · ",timeNode(replan.at,record.at)))))),
    recovery && el("section",{class:"run-recovery"},el("h3",{},"Recovery"),
      el("p",{},recovery.review
        ? ["Astra reviewed this run · ",timeNode(recovery.review.at)," · ",
            el("a",{href:"#record-"+recovery.review.guidance,
              onclick:event=>{event.preventDefault();openRecord(recovery.review.guidance)}},"Read Astra’s plan")]
        : "Awaiting an Astra review for this run."),
      recovery.disposition && el("p",{},el("strong",{},recovery.disposition.title)," · ",recovery.disposition.body),
      el("p",{},el("strong",{},attemptsLabel(recovery.count))),
      recovery.attempts.length ? el("ol",{},recovery.attempts.map(attempt=>el("li",{},
        el("a",{href:"#record-"+attempt.id,onclick:event=>{event.preventDefault();openRecord(attempt.id)}},attempt.title),
        el("small",{class:"issue-time"}," · ",timeNode(attempt.at, activity.at)),
        el("p",{},attempt.body)))) : el("p",{},"No recovery attempt has been recorded for this run.")),
    el("section",{},el("h3",{},"Progress"),
      !objective && quest.objective && el("p",{},quest.objective),
      bedrockReport && meta.status === "passed" && el("p",{},report),
      milestones.length ? el("ul",{},milestones.map(message=>el("li",{},message)))
        : !(bedrockReport && meta.status === "passed") && el("p",{},"No completed milestone was recorded.")));
}
function trialFilm(record, key) {
  const film = record.film;
  if (!film?.frames?.length) return null;
  const slider = el("input", {type:"range", min:0, max:film.frames.length-1, value:0, "aria-label":"Replay frame"});
  const still = el("img", {class:"main-image", alt:"Recorded trial gameplay"});
  const position = el("output");
  const note = el("p", {class:"callout"});
  const rating = el("div", {class:"actions"});
  let timer, playing=false;
  const stop = () => { playing=false; clearTimeout(timer); play.textContent="Play"; };
  const play = button("Play", () => {
    if (playing) return stop();
    playing=true;
    play.textContent="Pause";
    if (slider.valueAsNumber===film.frames.length-1) show(0);
    else advance();
  });
  function advance() {
    clearTimeout(timer);
    if (!playing) return;
    if (slider.valueAsNumber>=film.frames.length-1 || !dialog.open || !slider.isConnected) return stop();
    timer=setTimeout(()=>show(slider.valueAsNumber+1),750);
  }
  function show(index) {
    slider.value=index;
    const name=film.frames[index];
    still.src="./api/qa/trial-frame?"+new URLSearchParams({key,frame:name});
    const cause=film.cause?.first_frame===name ? film.cause : null;
    const seconds=film.elapsed?.[index] ?? (cause && Number.isFinite(cause.seconds_from_first_frame)
      ? Math.round(cause.seconds_from_first_frame) : null);
    const time=Number.isFinite(seconds) ? " · ~"+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0") : "";
    position.textContent="Frame "+(index+1)+" of "+film.frames.length+time;
    note.textContent=(cause ? "Reviewer finding · "+cause.tag+" · "+cause.cause+"  " : "")
      +(film.notes[name] ? "Reviewer suggestion · "+film.notes[name] : "");
    note.hidden=!cause && !film.notes[name];
    rating.replaceChildren();
    if (film.notes[name] && record.can_manage && !record.read_only) {
      for (const verdict of ["👍 Agree","👎 Disagree"]) {
        rating.append(button(verdict,async()=>{
          stop();
          const body="Film review · "+name+" · "+verdict+" · "+film.notes[name];
          rating.replaceChildren("Saving…");
          try {
            await api("feedback",{key,kind:"observation",author:"Owner",body});
            if (slider.valueAsNumber===index) rating.replaceChildren("Saved to feedback");
          } catch(error) {
            if (slider.valueAsNumber===index) rating.replaceChildren(error.message);
          }
        },"secondary"));
      }
    }
  }
  still.onload=advance;
  still.onerror=()=>{stop(); position.textContent="Frame no longer available";};
  slider.oninput=()=>{stop();show(slider.valueAsNumber);};
  dialog.addEventListener("close",stop,{once:true});
  const jumps=film.frames.map((name,i)=>film.notes[name] || name===film.cause?.first_frame ? i : -1).filter(i=>i>=0)
    .map(i=>button((film.frames[i]===film.cause?.first_frame ? "Finding at frame " : "Note at frame ")+(i+1),()=>{stop();show(i);},"secondary"));
  show(0);
  return el("section",{class:"trial-film"},el("h3",{},"Trial replay"),still,
    el("div",{class:"actions"},play,slider,position),el("div",{class:"actions"},jumps),note,rating);
}

async function showRecord(key,resetScroll = true) {
  state.record=key;
  if (!dialog.open) dialog.showModal();
  if (resetScroll) detailContent.replaceChildren(el("p",{class:"detail-body"},"Loading evidence…"));
  try {
    const record=await api("record/"+key);
    if (state.record!==key) return;
    const metadata=record.meta || {};
    const isRun=record.kind==="run";
    const historyItems=record.timeline || [];
    const threads=(record.feedback||[]).filter(entry=>!entry.parent);
    const evidence=Object.entries(metadata.evidence || {});
    const refs=el("div",{class:"actions"},evidence.length>1
      ? evidence.map(([platform,url])=>link(url,(platform==="Project"?"Harness":platform)+" evidence"))
      : link(record.source,isRun?"Open project issue":"Open source evidence"),record.run_id&&button("Filter timeline to this run",()=>{
      dialog.close();navigate("timeline",{kind:"",run:record.run_id});
    },"secondary"));
    const review=(!record.read_only || threads.length) && el("details",{class:"run-evidence",open:!isRun || threads.length ? "" : null},
      el("summary",{},threads.length ? "Feedback · "+num(threads.length) : "Leave feedback"),
      threads.map(entry=>thread(entry,record.feedback.filter(reply=>reply.parent===entry.id),record.read_only)),
      !record.read_only&&reviewForm(key));
    const prior = record.resumed_from;
    const continuations = record.continuations || [];
    const campaign = (prior || continuations.length) && el("section",{},el("h3",{},"Campaign attempts"),
      el("div",{class:"actions"},
        prior && button("Open the archived source run",()=>openRecord(prior.id),"secondary"),
        continuations.map(item=>button("Open resumed attempt · "+date(item.at),()=>openRecord(item.id),"secondary"))));
    const related=record.related_runs?.length ? linkedAttempts(record.related_runs) : null;
    const track=historyItems.length?el("section",{},el("h3",{},"Related timeline"),
      gallery(historyItems.filter(item=>item.image).slice(0,6)),timeline(historyItems.filter(item=>!item.image).slice(0,35))):null;
    const trace=el("div",{},photo(record,{class:"main-image"}),
      record.body && el("p",{class:"prose"},compact(record.body)),
      metadata.takeaway&&el("p",{class:"callout"},metadata.takeaway),
      metadata.loops?.length && el("section",{},el("h3",{},"Repeated trace messages"),
        el("ul",{class:"prompt-list"},metadata.loops.map(row=>el("li",{},num(row.observations)+"× "+row.message)))));
    detailContent.replaceChildren(el("div",{class:"detail-bar"},el("strong",{},labelFor(record)),button("Close",()=>dialog.close(),"secondary")),
      el("div",{class:"detail-body"},
        isRun ? el("div",{class:"record-meta"},metadata.workspace_findings?.objective && el("span",{},record.platform),
          record.quest?.mode === "assisted" && el("span",{},"Assisted playtest"),timeNode(record.at)) : recordMeta(record),
        el("h2",{id:"detail-heading"},metadata.workspace_findings?.objective || record.display_title || record.title),
        isRun && runOverview(record),
        isRun && trialFilm(record,key),
        isRun ? el("details",{class:"run-evidence"},el("summary",{},"Run trace and captures"),
          el("p",{class:"run-id"},record.run_id),trace) : trace,
        refs,record.can_manage&&pokeForm(record),campaign,related,track,review));
    if (resetScroll) {
      detailContent.querySelector(".detail-bar button").focus({preventScroll:true});
      dialog.scrollTop=0;
    }
  } catch(error) {
    if (state.record!==key) return;
    detailContent.replaceChildren(el("div",{class:"detail-body"},el("p",{role:"alert"},error.message),button("Close",()=>dialog.close())));
  }
}
function restoreHash() {
  const hash=location.hash.slice(1);
  if (hash.startsWith("record-")) { showRecord(hash.slice(7));return; }
  if(dialog.open) dialog.close();
  const isArch = hash === "architecture" || hash.startsWith("architecture/");
  const archRoute = isArch ? hash.slice("architecture".length).replace(/^\//, "") : "";
  const job=/^job-([A-Za-z0-9_-]{1,80})$/.exec(hash)?.[1]||"";
  Object.assign(state,{view:isArch?"architecture":job?"jobs":hash.startsWith("dojo-")?"dojo":views[hash]?hash:"timeline",archRoute,job,q:"",platform:"",kind:views[isArch?"architecture":hash]?.[1]||"",run:"",order:hash==="harness"?"oldest":"newest",offset:0});
  search.value="";
  render();
}
tabs.addEventListener("click",event=>{
  const a=event.target.closest("[data-view]");
  if(a){event.preventDefault();tabs.querySelector(".tabs-more").open=false;navigate(a.dataset.view);}
});
const tabsMore=tabs.querySelector(".tabs-more");
document.addEventListener("click",event=>{if(tabsMore.open&&!tabsMore.contains(event.target))tabsMore.open=false;});
tabsMore.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&tabsMore.open){tabsMore.open=false;tabsMore.querySelector("summary").focus();}
});
document.querySelector("#search-form").addEventListener("submit",event=>{
  event.preventDefault();
  if(state.view==="reviews"){state.q=search.value.trim();render();}
  else navigate("timeline",{q:search.value.trim(),kind:""});
});
dialog.addEventListener("close",()=>{
  state.record=null;
  if (location.hash.startsWith("#record-")) history.replaceState(null,"","#"+state.view);
});
window.addEventListener("popstate",restoreHash);
window.addEventListener("hashchange",restoreHash);
restoreHash();
if(location.hash.startsWith("#record-")) render();
