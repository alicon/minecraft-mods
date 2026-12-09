const HOUR = 3600;
const SCALE = .15;
const HISTORY = 6 * HOUR;
const AUTO_REFRESH = 20000;
const LIVE_GUTTER_RATIO = .10;
const HISTORY_GUTTER = 12;
export const activityLabels = {
  active:"Active play", stationary:"In-place activity", no_progress:"No recent progress",
  attention:"Stalled · QA", overdue:"Overdue · QA", blocked:"Blocked", held:"On hold", starting:"Starting",
  assisted:"Assisted session", recorded:"Recorded", in_game:"In game", rig_in_use:"Rig connected",
  ended:"Client no longer reported running"
};
const symbols = {
  active:"▶", stationary:"≈", no_progress:"−", attention:"!", overdue:"‼", blocked:"×",
  held:"Ⅱ", starting:"↗", assisted:"✦", recorded:"□", in_game:"●", rig_in_use:"◇"
};
export function duration(seconds) {
  const minutes=Math.floor(seconds/60);
  if (minutes<1) return "<1m";
  if (minutes<60) return minutes+"m";
  return Math.floor(minutes/60)+"h"+(minutes%60 ? " "+minutes%60+"m" : "");
}
export function attemptsLabel(count) {
  return count+" recorded "+(count===1?"attempt":"attempts");
}
function statusMark(el, state) {
  return el("i",{class:"swim-dot "+state,"aria-hidden":"true"},symbols[state]);
}
const time = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
const calendar = new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const seconds = value => Date.parse(value)/1000;
const format = (formatter,stamp) => formatter.format(new Date(stamp*1000));
const loadingNextRun = run => run.state === "starting" && Boolean(run.quest?.rotation);
const resultLabel = outcome => ({passed:"passed",failed:"failed",timeout:"timed out"})[outcome];
const passCount = passed => passed + (passed === 1 ? " pass" : " passes");

export function bugSummary(el,bugs,browse) {
  const by=bugs?.by_type || {};
  const group=(labels,counts=by)=>el("div",{class:"bug-counts"},labels.map(label=>
    el("span",{},label==="Project"?"Harness regression only":label,el("strong",{},counts[label] ?? 0))));
  return el("section",{class:"bug-summary","aria-label":"Verified bug fixes"},
    el("div",{class:"heading-row"},el("h3",{},"🐛 Bugs squashed"), el("strong",{},bugs?.total ?? 0," verified")),
    group(["Game and pack","Test harness"],bugs?.by_area || {}),
    group(["Mac · Java","Windows · Java","Mac · Bedrock","Windows · Bedrock","Switch · Bedrock","Bedrock server","Project"]),
    group(["Java","Bedrock","Mac","PC","Switch"]),
    el("p",{class:"muted"},"Counts use the fixes recorded here. A fix can appear in more than one group."),
    browse && el("button",{type:"button",class:"secondary",onclick:browse},"Browse bug fixes"));
}

export function createSwimlanes({el,api,openRecord,photo,browseBugs,focused:initialFocus=""}) {
  const expandedTypes=new Set(initialFocus?[initialFocus]:[]);
  let live=true, data=null, oldest=0, pending=null, disposed=false;
  let campaignOrder="recent";
  let left=Math.floor(Date.now()/1000)-HISTORY, right=left+HISTORY, focus=right, label=165;
  let programScroll=null, request=0, lastRequest="", layoutWidth=0;
  let updatedAt=null, updateStarted=null, updateFailed=false;
  const viewport=el("div",{class:"swim-scroll",tabindex:"0","aria-label":"Timeline, scroll left for earlier activity"});
  const board=el("div",{class:"swim-board"});
  const status=el("span",{class:"swim-mode","aria-live":"polite"},"Connecting to QA");
  const refreshText=el("span",{},"Waiting for live update");
  const refresh=el("span",{class:"swim-refresh","data-phase":"waiting"},refreshText);
  const goLive=el("button",{type:"button",class:"swim-live",onclick:()=>jump(right,true)},"Live");
  const moveBack=el("button",{type:"button",class:"secondary",onclick:()=>jump(focus-1800)},"Earlier");
  const moveNext=el("button",{type:"button",class:"secondary",onclick:()=>jump(focus+1800)},"Later");
  const note=el("p",{class:"swim-note",role:"status"});
  const questSummary=el("div",{class:"quest-summary","aria-label":"Quest progress in this view"});
  const savedCampaigns=el("div",{class:"swim-saved-campaigns","aria-label":"Saved campaigns",hidden:""});
  const savedCampaignRows=el("div",{class:"saved-campaign-rows"});
  savedCampaigns.append(el("strong",{},"Saved campaigns"),
    el("label",{},"Sort by ",el("select",{onchange:event=>{
      campaignOrder=event.currentTarget.value;
      drawCampaigns();
    }},el("option",{value:"recent"},"Recently saved"),el("option",{value:"furthest"},"Furthest progress"))),
    savedCampaignRows);
  const bugPanel=el("div",{class:"swim-bugs"});
  const questTooltip=el("aside",{class:"quest-tooltip",id:"swim-quest-tooltip",role:"tooltip",hidden:""});
  viewport.append(board);
  const element=el("section",{class:"swim-view","aria-label":"Expedition timeline"},
    el("div",{class:"swim-top"},el("div",{},el("h2",{},"Expedition timeline"),
      el("div",{class:"swim-status"},status,refresh)),
       el("div",{class:"swim-controls"},moveBack,moveNext,goLive)),
    questSummary,savedCampaigns,viewport,note,questTooltip,bugPanel,
    el("div",{class:"swim-bottom"},
      el("div",{class:"swim-legend"},...Object.keys(symbols).map(state=>el("span",{},statusMark(el,state),activityLabels[state]))),
      el("img",{class:"swim-mushroom",src:"./media/last-walk-home.jpg",alt:"",loading:"lazy"})));

  const x = point=>Math.round((point-left)*SCALE);
  const liveGutter = ()=>Math.max(HISTORY_GUTTER,Math.round((viewport.clientWidth-label)*LIVE_GUTTER_RATIO));
  const gutter = ()=>live?liveGutter():HISTORY_GUTTER;
  const range = ()=>Math.min(360,Math.max(15,Math.ceil((viewport.clientWidth-label-gutter())/SCALE/60)+3));
  function setBoard() {
    layoutWidth=viewport.clientWidth;
    label=layoutWidth<600?132:182;
    board.style.setProperty("--lane-label",label+"px");
    board.style.width=Math.max(viewport.clientWidth,label+x(right)+liveGutter())+"px";
  }
  function setScroll(value) {
    programScroll=Math.max(0,Math.min(value,viewport.scrollWidth-viewport.clientWidth));
    viewport.scrollLeft=programScroll;
  }
  function reveal(point) {
    setBoard();
    setScroll(label+x(point)+gutter()-viewport.clientWidth);
  }
  function showRefresh() {
    refresh.hidden=!live;
    if(!live) return;
    const now=performance.now();
    const age=updatedAt===null?null:Math.max(0,Math.floor((now-updatedAt)/1000));
    const elapsed=age===null?"":age<60?age+"s":duration(age);
    const late=age!==null ? age>30 : updateStarted!==null && now-updateStarted>30000;
    let phase="waiting", label="Waiting for live update";
    if(updateFailed) {
      phase="late";
      label=age===null?"Live refresh failed":"Refresh failed · last update "+elapsed+" ago";
    } else if(late) {
      phase="late";
      label=age===null?"Live update delayed":"Update delayed · last update "+elapsed+" ago";
    } else if(updateStarted!==null) {
      label="Refreshing…";
    } else if(age!==null) {
      phase="fresh";
      label=age<1?"Just refreshed":"Refreshed "+elapsed+" ago";
    }
    refresh.dataset.phase=phase;
    if(refreshText.textContent!==label) refreshText.textContent=label;
  }
  function setStatus() {
    status.textContent=live?"Following now · "+format(calendar,right):"History · "+format(calendar,focus);
    goLive.setAttribute("aria-pressed",String(live));
    moveBack.disabled=Boolean(oldest && focus<=oldest);
    moveNext.disabled=live;
    showRefresh();
  }
  function jump(point, forceLive=false) {
    live=forceLive || point>=right-10;
    focus=live?right:Math.max(oldest||0,Math.min(point,right));
    if (focus < left+range()*60) left=Math.max((oldest||0)-HOUR,focus-HISTORY);
    reveal(focus);
    load(true);
  }
  function markerButton(record, capture=false, compactCapture=false) {
    const point=seconds(record.at);
    const failed=record.status==="failed" || record.status==="blocked";
    const prefix=record.kind==="bugfix"?"Bug fix · ":failed?(record.status==="failed"?"Failed · ":"Blocked · "):"";
    const title=prefix+record.title+" · "+format(time,point);
    const marker=el("button",{type:"button",class:capture?"swim-capture":"swim-pin "+(compactCapture?"capture-pin":failed?"failure":record.kind),
      title,"aria-label":title,onclick:()=>openRecord(record.id)},
      capture?photo(record,{loading:"lazy"}):record.kind==="bugfix"?
        el("span",{"aria-hidden":"true"},"🐛"):el("span",{class:"sr-only"},title));
    marker.style.left=x(point)+"px";
    return marker;
  }
  function layoutMarks(rows, distance) {
    const visibleFrom=Math.max(data.start, left+(viewport.scrollLeft/SCALE));
    let previous=Infinity;
    const out=[];
    for (const row of [...rows].sort((a,b)=>seconds(b.at)-seconds(a.at))) {
      const point=seconds(row.at);
      if (point>=visibleFrom && point<=data.end && previous-point>=distance) {
        previous=point;
        out.push(row);
      }
    }
    return out;
  }
  function labelCell(child) { return el("div",{class:"swim-label"},child); }
  function timelineTrack(children, className="") {
    return el("div",{class:"swim-track "+className},children);
  }
  function axis() {
    const step=900,ticks=[];
    const start=Math.max(left,focus-(range()+25)*60);
    for(let tick=Math.ceil(start/step)*step;tick<=right;tick+=step){
      const mark=el("span",{class:"swim-tick"},format(time,tick));
      mark.style.left=x(tick)+"px";
      ticks.push(mark);
    }
    return el("div",{class:"swim-axis"},labelCell(el("span",{},"Test type")),
      timelineTrack(ticks));
  }
  function laneRow(lane) {
    const expanded=lane.single || expandedTypes.has(lane.platform);
    const counts={};
    for (const run of lane.runs) {
      const state=loadingNextRun(run) ? "loading_next" : run.state;
      counts[state]=(counts[state] || 0)+1;
    }
    const fresh=lane.observed && data.now-lane.observed<=150;
    const liveLabels={active:"active",stationary:"in place",no_progress:"with no recent progress seen",attention:"stalled · QA",overdue:"overdue · QA",
      blocked:"blocked",held:"held",starting:"starting",loading_next:"loading next run",assisted:"assisted",in_game:"in game",rig_in_use:"rig in use"};
    const pieces=live?Object.entries(liveLabels).filter(([state])=>counts[state])
      .map(([state,label])=>counts[state]+" "+label)
      :[lane.runs.length?lane.runs.length+" in view":""].filter(Boolean);
    const supervision=live && lane.supervision;
    const reported=live && (!fresh || !lane.runs.length) && (supervision?.active || supervision?.starting);
    const reportedCounts=reported ? [
      supervision.active && `${supervision.active} active`,
      supervision.starting && `${supervision.starting} starting`
    ].filter(Boolean).join(" · ") : "";
    const reportedCaption=reportedCounts && `${reportedCounts} reported by coordinator · gameplay telemetry delayed`;
    const switchState=lane.single && supervision && (
      supervision.state==="cooldown" && supervision.failure_scope==="rig" ? "Test blocked · retry scheduled" :
      supervision.state==="blocked" ? "Test blocked" :
      supervision.state==="held" ? "Test paused" : ""
    );
    const linuxCapacity=supervision?.label && supervision.target != null && supervision.active != null
      ? [supervision.active+"/"+supervision.target+" active",
         supervision.starting ? supervision.starting+" starting" : "",
         supervision.available_gib != null ? supervision.available_gib+" GiB available" : ""].filter(Boolean).join(" · ") : "";
    const offline=supervision?.state==="offline" ? "Offline" : "";
    const caption=switchState || offline || linuxCapacity || pieces.join(" · ") || reportedCaption || (live ? (lane.single?(fresh?"Controller online · no test running":"Switch telemetry unavailable"):(fresh?"No running clients":"No live signal")) : "No runs in view");
    const title=el("span",{class:"swim-label-title"},supervision?.label || lane.platform);
    const summary=el("small",live && lane.observed?{title:"Last checked "+format(time,lane.observed)}:{},caption);
    const reason=supervision?.reason && !["playing","at_capacity","running"].includes(supervision.state)
      ? [el("small",{class:"swim-supervision",title:supervision.reason},supervision.reason)] : [];
    if (switchState && supervision.retry_at>data.now) {
      const attempts=supervision.attempts ? supervision.attempts+" blocked "+(supervision.attempts===1?"attempt":"attempts")+" · " : "";
      reason.push(el("small",{class:"swim-supervision"},attempts+"Next retry "+format(time,supervision.retry_at)));
    }
    const header=lane.single?el("div",{class:"swim-toggle single swim-test-name"},title,summary,...reason):
      el("button",{type:"button",class:"swim-toggle","aria-expanded":String(expanded),
        "data-lane-toggle":lane.platform,onclick:()=>{
          if (expanded) expandedTypes.delete(lane.platform);
          else expandedTypes.add(lane.platform);
          draw();
        }},
        el("span",{class:"swim-toggle-heading"},el("span",{class:"swim-chevron","aria-hidden":"true"},expanded?"▾":"▸"),title),summary,...reason);
    const shots=layoutMarks(lane.captures,780);
    const pins=layoutMarks(lane.events.filter(record=>!["screenshot","bugfix"].includes(record.kind)),180);
    const fixes=layoutMarks(lane.events.filter(record=>record.kind==="bugfix"),120);
    const capStrip=timelineTrack([...shots.map(row=>markerButton(row,true)),...pins.map(row=>markerButton(row)),
      ...fixes.map(row=>markerButton(row))],"capture-strip");
    const output=el("section",{class:"swim-lane","aria-label":lane.platform},
      el("div",{class:"swim-row swim-lane-header"},labelCell(header),capStrip));
    if (expanded) {
      for(const run of lane.runs) output.append(runRow(run));
      if (!lane.single && !lane.runs.length) output.append(el("div",{class:"swim-row empty-lane"},
          labelCell(el("span",{},reported?"Waiting for fresh gameplay telemetry":live?"No verified running clients":"No recorded runs here")),timelineTrack([])));
    }
    return output;
  }
  function showQuest(anchor, run) {
    const quest=run.quest || {};
    const labels=data?.milestones || [];
    const stage=index=>index==null?"Unverified":labels[index] || "Unverified";
    const type=quest.kind==="main"?"Main quest":quest.kind==="side"?"Side quest":"Quest not reported";
    questTooltip.replaceChildren(el("strong",{},type),
      el("p",{},quest.objective || "This run has no recorded objective."),
      el("p",{class:"quest-progress-note"},run.reason),
      el("p",{class:"quest-run-id"},run.run_id));
    if (quest.rotation) {
      const {passed, outcome, at, scenario}=quest.rotation;
      questTooltip.append(el("p",{class:"quest-progress-note"},
        `${passCount(passed)} on this worker. ${scenario} ${resultLabel(outcome)} at ${format(time,at)}.`));
    }
    if (quest.pace) {
      const {target_seconds, avg_solve_seconds, solve_samples}=quest.pace;
      questTooltip.append(el("p",{class:"quest-progress-note"},
        avg_solve_seconds == null ? `Target ${duration(target_seconds)} of active play. Calibrating solve time.` :
          `Average solve ${duration(avg_solve_seconds)} across ${solve_samples} verified runs. Target ${duration(target_seconds)}.`));
    }
    if (run.recovery) {
      const {age, deadline, since, count, latest_attempt: attempt, review}=run.recovery;
      questTooltip.append(
        el("p",{},duration(age)+" stalled · "+duration(deadline-since)+" timeout"),
        el("p",{},review ? "Astra reviewed · "+format(time,seconds(review.at)) : "Awaiting an Astra review"),
        el("p",{},attemptsLabel(count)),
        attempt && el("p",{},attempt.title+" · "+attempt.body));
    }
    if (quest.kind==="main") {
      const gained=quest.advanced==null?"Advancement unverified":quest.advanced===0?"No new milestone this attempt":
        `+${quest.advanced} milestone${quest.advanced===1?"":"s"} this attempt`;
      questTooltip.append(...[
        el("p",{class:"quest-progress-note"},quest.mode==="assisted"?`Assisted · Verified ${stage(quest.index)}`:
          `Started at ${stage(quest.start)} · Current ${stage(quest.index)}`),
        quest.mode!=="assisted" && el("p",{class:"quest-progress-note"},gained," · ",
          quest.percent==null?"Completion unverified":quest.percent+"% of milestone route"),
        el("ol",{class:"quest-arc"},labels.map((milestone,index)=>el("li",{
          class:index===quest.index?"current":quest.index!=null&&index<quest.index?"reached":"pending",
          "aria-current":index===quest.index?"step":null},
          el("i",{"aria-hidden":"true"}),milestone,
          index===quest.start&&index!==quest.index?el("small",{},"Start"):null)))
      ].filter(Boolean));
    }
    questTooltip.hidden=false;
    const bounds=anchor.getBoundingClientRect(), size=questTooltip.getBoundingClientRect();
    questTooltip.style.left=Math.max(8,Math.min(innerWidth-size.width-8,bounds.right+9))+"px";
    questTooltip.style.top=Math.max(8,Math.min(innerHeight-size.height-8,bounds.top))+"px";
  }
  function hideQuest() { questTooltip.hidden=true; }
  function runRow(run) {
    const baseState=loadingNextRun(run) ? "Loading next run" : activityLabels[run.state] || run.state;
    const recovery=run.recovery;
    const runState=recovery ? (recovery.overdue ? "Overdue" : "Stalled")+" · "+duration(recovery.age) : baseState;
    const quest=run.quest || {};
    const rotation=quest.rotation;
    const pace=quest.pace;
    const questLabel=quest.kind==="main"?"Main quest":quest.kind==="side"?"Side quest":"Quest not reported";
    const milestone=quest.kind==="main" && quest.mode!=="assisted" ?
      data.milestones?.[quest.index] || "Milestone unverified" : quest.objective;
    const detail=el("button",{type:"button",class:"swim-thread","aria-label":run.title+" · "+runState+" · "+questLabel,
        "data-quest-run":run.run_id,
        "aria-describedby":"swim-quest-tooltip",
        onmouseenter:event=>showQuest(event.currentTarget,run),onmouseleave:hideQuest,
        onfocus:event=>showQuest(event.currentTarget,run),onblur:hideQuest,
        onkeydown:event=>{if(event.key==="Escape") hideQuest()},
        onclick:()=>openRecord(run.id)},
        el("span",{class:"swim-run-status"},statusMark(el,run.state),
          el("span",{class:"swim-truncate"},runState),
          quest.percent!=null && el("strong",{class:"quest-percent"},quest.percent+"%")),
        recovery && run.reason?.startsWith("Controller trace silent") &&
          el("span",{class:"swim-recovery"},"Harness failure · controller silent"),
        recovery && el("span",{class:"swim-recovery"},
          (recovery.review ? "Astra reviewed" : "Awaiting review")+" · "+attemptsLabel(recovery.count)),
        recovery?.latest_attempt && el("span",{class:"swim-recovery swim-truncate"},recovery.latest_attempt.title),
        el("span",{class:"quest-label "+(quest.kind || "unknown")},el("strong",{},questLabel),
          milestone && el("span",{class:"swim-truncate"},"· ",milestone)),
        pace && el("span",{class:"quest-rotation swim-truncate"},
          `${pace.active_seconds == null ? "Calibrating" : duration(pace.active_seconds) + " active"} · ${duration(pace.target_seconds)} target`),
        rotation && el("span",{class:"quest-rotation swim-truncate"},
          `${passCount(rotation.passed)} · Last ${resultLabel(rotation.outcome)} ${format(time,rotation.at)}`));
    if (quest.percent!=null) {
      const fill=el("i",{});
      fill.style.width=quest.percent+"%";
      detail.append(el("span",{class:"quest-meter","aria-hidden":"true"},fill));
    }
    const bands=run.spans.map(span=>{
      const stateLabel=activityLabels[span.state] || span.state;
      const description=span.reason ? stateLabel+" · "+span.reason : stateLabel;
      const segment=el("button",{type:"button",class:"swim-band "+span.state,title:description,
        "aria-label":run.title+" · "+description,onclick:()=>openRecord(run.id)});
      segment.style.left=x(span.start)+"px";
      segment.style.width=Math.max(4,x(span.end)-x(span.start))+"px";
      return segment;
    });
    const markers=layoutMarks(run.events.filter(record=>record.kind!=="screenshot"),170);
    const capturesInView=layoutMarks(run.events.filter(record=>record.kind==="screenshot"&&record.image),0);
    const previews=layoutMarks(capturesInView,420);
    const previewIds=new Set(previews.map(row=>row.id));
    return el("div",{class:"swim-row swim-run"+(capturesInView.length?" with-captures":"")},labelCell(detail),
      timelineTrack([...bands,...markers.map(row=>markerButton(row)),
        ...capturesInView.map(row=>markerButton(row,previewIds.has(row.id),!previewIds.has(row.id)))]));
  }
  function draw() {
    setBoard();
    setStatus();
    if (!data) return;
    hideQuest();
    const activeLane=document.activeElement?.dataset.laneToggle;
    const activeRun=document.activeElement?.dataset.questRun;
    board.replaceChildren(axis(),...data.lanes.map(laneRow));
    if(activeLane) board.querySelector(`[data-lane-toggle="${CSS.escape(activeLane)}"]`)?.focus({preventScroll:true});
    if(activeRun) board.querySelector(`[data-quest-run="${CSS.escape(activeRun)}"]`)?.focus({preventScroll:true});
    const indicator=el("div",{class:"swim-now","aria-hidden":"true"});
    indicator.style.left=label+x(focus)+"px";
    board.append(indicator);
    const quests=data.lanes.flatMap(lane=>lane.runs.map(run=>run.quest)).filter(Boolean);
    const mains=quests.filter(quest=>quest.kind==="main" && quest.mode!=="assisted");
    const assisted=quests.filter(quest=>quest.mode==="assisted").length;
    const frontier=Math.max(-1,...mains.map(quest=>quest.index ?? -1));
    const classified=mains.filter(quest=>quest.advanced!=null);
    const sides=quests.filter(quest=>quest.kind==="side").length;
    questSummary.replaceChildren(...[
      el("strong",{},"Main quests ",mains.length),
      el("span",{},classified.filter(quest=>quest.advanced>0).length," advanced this attempt"),
      el("span",{},classified.filter(quest=>quest.advanced===0).length," with no new milestone"),
      mains.length!==classified.length && el("span",{},mains.length-classified.length," with unverified advancement"),
      el("span",{},mains.filter(quest=>quest.mode==="restore").length," restored"),
      el("span",{},sides," side quest",sides===1?"":"s"),
      assisted>0 && el("span",{},assisted," assisted quest",assisted===1?"":"s"),
      frontier>=0 && el("span",{},"Furthest unattended in view · ",data.milestones?.[frontier]),
      browseBugs && el("button",{type:"button",class:"bug-link",onclick:browseBugs},
        "🐛 ",data.bugs?.total ?? 0," verified fixes"),
    ].filter(Boolean));
    drawCampaigns();
    bugPanel.replaceChildren(bugSummary(el,data.bugs,browseBugs));
  }
  function drawCampaigns() {
    const campaigns=(campaignOrder==="recent" ? data.recent_campaigns ?? data.campaigns : data.campaigns) || [];
    savedCampaigns.hidden=!campaigns.length;
    const focusedCampaign=document.activeElement?.dataset.savedCampaign;
    savedCampaignRows.replaceChildren(...campaigns.map(campaign=>
      el("button",{type:"button",class:"secondary","data-saved-campaign":campaign.campaign,
        onclick:()=>openRecord(campaign.run_record)},campaign.title+" · "+campaign.percent+"% · "+campaign.milestone)));
    if(focusedCampaign) savedCampaigns.querySelector(`[data-saved-campaign="${CSS.escape(focusedCampaign)}"]`)?.focus({preventScroll:true});
  }
  async function load(force=false) {
    if(disposed || !viewport.isConnected) return;
    const target=live?null:focus;
    const minutes=range();
    const key=String(target)+"/"+minutes;
    if(!force&&lastRequest===key) return;
    lastRequest=key;
    const revision=++request;
    updateStarted=live?performance.now():null;
    if(live) updateFailed=false;
    showRefresh();
    try {
      const query=new URLSearchParams({minutes});
      if(target!==null) query.set("focus",target);
      const result=await api("timeline?"+query);
      if(disposed || revision!==request || (target===null)!==live) return;
      data=result;
      oldest=data.oldest;
      if(live) {
        updatedAt=performance.now();
        right=data.now;
        focus=right;
        if(right-left>HISTORY+HOUR) left=right-HISTORY;
      }
      if(live) reveal(focus);
      draw();
      note.textContent="";
    } catch(error) {
      if(!disposed&&revision===request) {
        lastRequest="";
        updateFailed=target===null;
        note.textContent="Could not refresh the timeline. "+error.message;
      }
    } finally {
      if(!disposed&&revision===request) {
        updateStarted=null;
        showRefresh();
      }
    }
  }
  viewport.addEventListener("scroll",()=>{
    hideQuest();
    if(viewport.clientWidth!==layoutWidth) {
      reveal(focus);
      return;
    }
    if (programScroll!==null && Math.abs(viewport.scrollLeft-programScroll)<2) {
      programScroll=null;
      return;
    }
    programScroll=null;
    live=viewport.scrollWidth-viewport.clientWidth-viewport.scrollLeft<=2;
    const edge=viewport.scrollLeft+viewport.clientWidth-label-gutter();
    focus=live ? right : Math.max(oldest||0,Math.min(right,Math.round(left+edge/SCALE)));
    setStatus();
    if (!live && viewport.scrollLeft<150 && (!oldest || left>oldest-HOUR)) {
      left=Math.max((oldest||0)-HOUR,left-HISTORY);
      reveal(focus);
    }
    clearTimeout(pending);
    pending=setTimeout(()=>load(),180);
  },{passive:true});
  const resize=new ResizeObserver(()=>{
    if(!viewport.clientWidth || disposed) return;
    reveal(focus);
    if(data)draw();
    clearTimeout(pending);
    pending=setTimeout(()=>load(),120);
  });
  resize.observe(viewport);
  const timer=setInterval(()=>{if(live&&!document.hidden)load(true)},AUTO_REFRESH);
  const clock=setInterval(showRefresh,1000);
  const refreshOnReturn=()=>{if(live&&!document.hidden)load(true)};
  document.addEventListener("visibilitychange",refreshOnReturn);
  requestAnimationFrame(()=>{if(!disposed){reveal(focus);load(true)}});
  return {element,dispose:()=>{disposed=true;clearTimeout(pending);clearInterval(timer);clearInterval(clock);
    document.removeEventListener("visibilitychange",refreshOnReturn);resize.disconnect()}};
}
