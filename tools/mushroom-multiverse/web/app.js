import { bugSummary, createSwimlanes } from "./swimlanes.js";

const tabs = document.querySelector("#tabs");
const content = document.querySelector("#content");
const search = document.querySelector("#search");
const dialog = document.querySelector("#detail");
const detailContent = document.querySelector("#detail-content");
const formatter = new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"});
const views = {
  overview:["Overview",""], timeline:["Expedition timeline",""], failures:["Failures and rewinds","failure"],
  harness:["Harness history","harness"], control:["Runner control",""], guidance:["Hourly guidance","guidance"],
  lessons:["Lessons learned","lesson"], reviews:["Review queue",""]
};
const kinds = {run:"Run",event:"Milestone / action",failure:"Failure / stall",rewind:"Rewind",screenshot:"Screenshot",
  evidence:"Evidence",harness:"Harness change",guidance:"Hourly review",lesson:"Lesson",bugfix:"🐛 Bug fix"};
const state = {view:"overview",q:"",kind:"",platform:"",run:"",order:"newest",offset:0,record:null,request:0};
let stats, swimlanes;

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
function timeNode(at) { return el("time",{datetime:at},date(at)); }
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
  Object.assign(state,{view,q:"",kind:views[view][1],platform:"",run:"",order:view==="harness"?"oldest":"newest",offset:0},filters);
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
  document.querySelector("#sync").textContent=stats.last_sync?"History synced "+date(stats.last_sync):"Awaiting first import";
  document.querySelector("#queue-count").textContent=stats.open_questions ? " · "+num(stats.open_questions) : "";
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
  const lanes=el("section",{},el("div",{class:"heading-row"},el("h2",{},"Test lanes")),
    el("div",{class:"lanes"},stats.lanes.map(lane=>{
      const rows=(lane.runs.length?lane.runs:lane.latest).slice(0,3);
      return el("article",{class:"lane"},el("h3",{},lane.name),el("div",{class:"lane-items"},
        rows.map(row=>el("button",{class:"lane-item",type:"button",onclick:()=>openRecord(row.id)},row.display_title || row.title,
          el("small",{},[row.quest?.objective,pretty(row.meta.mode),pretty(row.meta.status),row.kind==="run"?num(row.meta.rewinds)+" reopen":"",date(row.at)].filter(Boolean).join(" · ")))),
        button("View lane",()=>navigate("timeline",{platform:lane.name,kind:""}),"secondary")));
    })));
  const evidence=el("section",{},el("div",{class:"heading-row"},el("h2",{},"Captured moments"),
    button("All screenshots",()=>navigate("timeline",{kind:"screenshot"}),"secondary")),gallery(chosen));
  return [hero,cards,bugSummary(el,stats.bugs,()=>navigate("timeline",{kind:"bugfix"})),lanes,evidence,
    stats.warnings?.length?el("p",{class:"tagline"},"Some sources were unavailable on the last import. Previously indexed evidence is still available."):null];
}
function select(label, field, options) {
  const control = el("select",{onchange:e=>{state[field]=e.currentTarget.value;state.offset=0;render()}},
    options.map(([key,value])=>el("option",{value:key},value)));
  control.value=state[field];
  return el("label",{},label,control);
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
      lane.target!=null&&el("small",{},`${lane.active} active · ${lane.starting} starting · target ${lane.target}`),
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
  const history=el("section",{class:"control-history"},el("h3",{},"Recent actions"),
    snapshot.commands.length?el("ol",{},snapshot.commands.map(row=>el("li",{},
      el("strong",{},`${names[row.target] || row.target} · ${labels[row.action] || row.action}`),
      el("span",{},`${pretty(row.state)} · ${date(row.updated_at)}`),el("p",{},row.detail)))):
      el("p",{class:"muted"},"No runner actions recorded."));
  return [el("div",{class:"heading-row"},el("h2",{},"Runner control"),button("Refresh",render,"secondary")),
    !snapshot.can_manage&&el("p",{class:"muted"},"Sign in at mushroommultiverse.com to queue actions."),
    cards,message,history];
}
let controlTimer;
function refreshControl(fn, delay=5000) {
  clearTimeout(controlTimer);
  controlTimer=setTimeout(()=>{if(state.view==="control"&&!state.q) fn()},delay);
}
async function render() {
  const request = ++state.request;
  for (const a of tabs.querySelectorAll("[data-view]")) {
    if (a.dataset.view===state.view && !state.q) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  try {
    if (!stats || (state.view==="overview" && !state.q)) await refreshStats();
    if (request!==state.request) return;
    swimlanes?.dispose();
    swimlanes=null;
    if (state.view==="timeline"&&!state.q&&!state.kind&&!state.run) {
      swimlanes=createSwimlanes({el,api,openRecord,photo,focused:state.platform,
        browseBugs:()=>navigate("timeline",{kind:"bugfix"})});
      content.replaceChildren(swimlanes.element);
      return;
    }
    if (state.view==="overview"&&!state.q) {
      content.replaceChildren(...overview().filter(Boolean));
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
function thread(entry, replies) {
  const replyToggle=el("details",{},el("summary",{},"Reply"),reviewForm(entry.record_id,entry.id));
  const controls=el("div",{class:"actions"},button(entry.state==="open"?"Resolve":"Reopen",async()=>{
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
async function showRecord(key,resetScroll = true) {
  state.record=key;
  if (!dialog.open) dialog.showModal();
  if (resetScroll) detailContent.replaceChildren(el("p",{class:"detail-body"},"Loading evidence…"));
  try {
    const record=await api("record/"+key);
    if (state.record!==key) return;
    const metadata=record.meta || {};
    const questions=record.kind==="failure" || record.kind==="run" || record.kind==="rewind";
    const historyItems=record.timeline || [];
    const threads=(record.feedback||[]).filter(entry=>!entry.parent);
    const evidence=Object.entries(metadata.evidence || {});
    const refs=el("div",{class:"actions"},evidence.length>1
      ? evidence.map(([platform,url])=>link(url,(platform==="Project"?"Harness":platform)+" evidence"))
      : link(record.source,"Open source evidence"),record.run_id&&button("Filter timeline to this run",()=>{
      dialog.close();navigate("timeline",{kind:"",run:record.run_id});
    },"secondary"));
    const review=el("section",{},el("h3",{},"Review this evidence"),
      questions&&el("ul",{class:"prompt-list"},["What was the last confirmed state before the stall?",
        "What changed on the next attempt, and how can we tell it helped?",
        "Did this test advance the run, verify a product behavior, or repeat an earlier failure?"].map(text=>el("li",{},text))),
      threads.map(entry=>thread(entry,record.feedback.filter(reply=>reply.parent===entry.id))),reviewForm(key));
    const related=record.related_runs?.length ? el("section",{},el("h3",{},"Other attempts with this Mushroom"),
      el("p",{class:"tagline"},"Linked by the original dog identity recorded in save or restore manifests."),
      timeline(record.related_runs)) : null;
    const track=historyItems.length?el("section",{},el("h3",{},"Related timeline"),
      gallery(historyItems.filter(item=>item.image).slice(0,6)),timeline(historyItems.filter(item=>!item.image).slice(0,35))):null;
    detailContent.replaceChildren(el("div",{class:"detail-bar"},el("strong",{},labelFor(record)),button("Close",()=>dialog.close(),"secondary")),
      el("div",{class:"detail-body"},recordMeta(record),el("h2",{id:"detail-heading"},record.display_title || record.title),
        record.kind==="run" && el("div",{class:"run-identity"},
          el("p",{},record.quest?.objective || "This run has no recorded objective."),
          el("small",{},record.run_id)),
        photo(record,{class:"main-image"}),el("p",{class:"prose"},compact(record.body)),
        metadata.takeaway&&el("p",{class:"callout"},metadata.takeaway),
        metadata.loops?.length && el("section",{},el("h3",{},"Repeated decisions and outcomes"),
          el("p",{class:"tagline"},"Counts show identical messages in the sampled log tail. Check the surrounding actions before attributing a stall."),
          el("ul",{class:"prompt-list"},metadata.loops.map(row=>el("li",{},num(row.observations)+"× "+row.message)))),
        refs,review,related,track));
    if (resetScroll) dialog.scrollTop=0;
  } catch(error) {
    detailContent.replaceChildren(el("div",{class:"detail-body"},el("p",{role:"alert"},error.message),button("Close",()=>dialog.close())));
  }
}
function restoreHash() {
  const hash=location.hash.slice(1);
  if (hash.startsWith("record-")) { showRecord(hash.slice(7));return; }
  if(dialog.open) dialog.close();
  Object.assign(state,{view:views[hash]?hash:"timeline",q:"",platform:"",kind:views[hash]?.[1]||"",run:"",order:hash==="harness"?"oldest":"newest",offset:0});
  search.value="";
  render();
}
tabs.addEventListener("click",event=>{
  const a=event.target.closest("[data-view]");
  if(a){event.preventDefault();navigate(a.dataset.view);}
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
