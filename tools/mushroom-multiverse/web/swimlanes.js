const HOUR = 3600;
const SCALE = .15;
const HISTORY = 6 * HOUR;
const AUTO_REFRESH = 20000;
const labels = {active:"Active play",stalled:"Stalled",held:"Held",starting:"Starting",recorded:"Recorded"};
const time = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
const calendar = new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const seconds = value => Date.parse(value)/1000;
const format = (formatter,stamp) => formatter.format(new Date(stamp*1000));

export function createSwimlanes({el,api,openRecord,photo,focused:initialFocus=""}) {
  let focused=initialFocus, live=true, data=null, oldest=0, pending=null, disposed=false;
  let left=Math.floor(Date.now()/1000)-HISTORY, right=left+HISTORY, focus=right, label=165;
  let programScroll=null, request=0, lastRequest="", layoutWidth=0;
  const viewport=el("div",{class:"swim-scroll",tabindex:"0","aria-label":"Timeline, scroll left for earlier activity"});
  const board=el("div",{class:"swim-board"});
  const status=el("span",{class:"swim-mode","aria-live":"polite"},"Connecting to QA");
  const goLive=el("button",{type:"button",class:"swim-live",onclick:()=>jump(right,true)},"Live");
  const moveBack=el("button",{type:"button",class:"secondary",onclick:()=>jump(focus-1800)},"Earlier");
  const moveNext=el("button",{type:"button",class:"secondary",onclick:()=>jump(focus+1800)},"Later");
  const note=el("p",{class:"swim-note",role:"status"});
  viewport.append(board);
  const element=el("section",{class:"swim-view","aria-label":"Expedition timeline"},
    el("div",{class:"swim-top"},el("div",{},el("h2",{},"Expedition timeline"),status),
       el("div",{class:"swim-controls"},moveBack,moveNext,goLive)),
    viewport,note,
    el("div",{class:"swim-bottom"},
      el("div",{class:"swim-legend"},...Object.entries(labels).map(([state,text])=>el("span",{},el("i",{class:"swim-dot "+state}),text))),
      el("img",{class:"swim-mushroom",src:"./media/last-walk-home.jpg",alt:"",loading:"lazy"})));

  const x = point=>Math.round((point-left)*SCALE);
  const range = ()=>Math.min(360,Math.max(15,Math.ceil((viewport.clientWidth-label)/SCALE/60)+3));
  function setBoard() {
    layoutWidth=viewport.clientWidth;
    label=layoutWidth<600?118:165;
    board.style.setProperty("--lane-label",label+"px");
    board.style.width=Math.max(viewport.clientWidth,label+x(right)+12)+"px";
  }
  function setScroll(value) {
    programScroll=Math.max(0,Math.min(value,viewport.scrollWidth-viewport.clientWidth));
    viewport.scrollLeft=programScroll;
  }
  function reveal(point) {
    setBoard();
    setScroll(label+x(point)+12-viewport.clientWidth);
  }
  function setStatus() {
    status.textContent=live?"Following now · "+format(calendar,right):"History · "+format(calendar,focus);
    goLive.setAttribute("aria-pressed",String(live));
    moveBack.disabled=Boolean(oldest && focus<=oldest);
    moveNext.disabled=live;
  }
  function jump(point, forceLive=false) {
    live=forceLive || point>=right-10;
    focus=live?right:Math.max(oldest||0,Math.min(point,right));
    if (focus < left+range()*60) left=Math.max((oldest||0)-HOUR,focus-HISTORY);
    reveal(focus);
    load(true);
  }
  function markerButton(record, capture=false) {
    const point=seconds(record.at);
    const title=record.title+" · "+format(time,point);
    const marker=el("button",{type:"button",class:capture?"swim-capture":"swim-pin "+record.kind,
      title,"aria-label":title,onclick:()=>openRecord(record.id)},
      capture?photo(record,{loading:"lazy"}):el("span",{class:"sr-only"},title));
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
    const expanded=lane.single || focused===lane.platform;
    const active=lane.runs.filter(run=>run.state==="active").length;
    const stalled=lane.runs.filter(run=>run.state==="stalled").length;
    const held=lane.runs.filter(run=>run.state==="held").length;
    const starting=lane.runs.filter(run=>run.state==="starting").length;
    const fresh=lane.observed && data.now-lane.observed<=150;
    const pieces=live?[active?active+" active":"",stalled?stalled+" stalled":"",held?held+" held":"",starting?starting+" starting":""].filter(Boolean)
      :[lane.runs.length?lane.runs.length+" in view":""].filter(Boolean);
    const caption=pieces.join(" · ") || (live ? (lane.single?"Local Survival · no live signal":fresh?"No running clients":"No live signal") : "No runs in view");
    const title=el("span",{class:"swim-label-title"},lane.platform);
    const summary=el("small",{},caption);
    const header=lane.single?el("div",{class:"swim-toggle single swim-test-name"},title,summary):
      el("button",{type:"button",class:"swim-toggle","aria-expanded":String(expanded),
        "data-lane-toggle":lane.platform,onclick:()=>{focused=expanded?"":lane.platform;draw()}},
        el("span",{class:"swim-toggle-heading"},el("span",{class:"swim-chevron","aria-hidden":"true"},expanded?"▾":"▸"),title),summary);
    const shots=layoutMarks(lane.captures,780);
    const pins=layoutMarks(lane.events.filter(record=>record.kind!=="screenshot"),180);
    const capStrip=timelineTrack([...shots.map(row=>markerButton(row,true)),...pins.map(row=>markerButton(row))],"capture-strip");
    const output=el("section",{class:"swim-lane","aria-label":lane.platform},
      el("div",{class:"swim-row swim-lane-header"},labelCell(header),capStrip));
    if (expanded) {
      for(const run of lane.runs) output.append(runRow(run));
      if (!lane.single && !lane.runs.length) output.append(el("div",{class:"swim-row empty-lane"},
          labelCell(el("span",{},live?"No verified running clients":"No recorded runs here")),timelineTrack([])));
    }
    return output;
  }
  function runRow(run) {
    const name=run.title.replace(/^expedition-survival[.\-]/,"");
    const runState=labels[run.state] || run.state;
    const detail=el("button",{type:"button",class:"swim-thread","aria-label":run.title+" · "+runState,
        title:run.reason,onclick:()=>openRecord(run.id)},
        el("span",{},el("i",{class:"swim-dot "+run.state}),runState),el("small",{},name));
    const bands=run.spans.map(span=>{
      const segment=el("button",{type:"button",class:"swim-band "+span.state,title:run.reason,
        "aria-label":run.title+" · "+(labels[span.state]||span.state),onclick:()=>openRecord(run.id)});
      segment.style.left=x(span.start)+"px";
      segment.style.width=Math.max(4,x(span.end)-x(span.start))+"px";
      return segment;
    });
    const markers=layoutMarks(run.events.filter(record=>record.kind!=="screenshot"),170);
    return el("div",{class:"swim-row swim-run"},labelCell(detail),
      timelineTrack([...bands,...markers.map(row=>markerButton(row))]));
  }
  function draw() {
    setBoard();
    setStatus();
    if (!data) return;
    const activeLane=document.activeElement?.dataset.laneToggle;
    board.replaceChildren(axis(),...data.lanes.map(laneRow));
    if(activeLane) board.querySelector(`[data-lane-toggle="${CSS.escape(activeLane)}"]`)?.focus({preventScroll:true});
    const indicator=el("div",{class:"swim-now","aria-hidden":"true"});
    indicator.style.left=label+x(focus)+"px";
    board.append(indicator);
  }
  async function load(force=false) {
    if(disposed || !viewport.isConnected) return;
    const target=live?null:focus;
    const minutes=range();
    const key=String(target)+"/"+minutes;
    if(!force&&lastRequest===key) return;
    lastRequest=key;
    const revision=++request;
    try {
      const query=new URLSearchParams({minutes});
      if(target!==null) query.set("focus",target);
      const result=await api("timeline?"+query);
      if(disposed || revision!==request) return;
      data=result;
      oldest=data.oldest;
      if(live) {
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
        note.textContent="Could not refresh the timeline. "+error.message;
      }
    }
  }
  viewport.addEventListener("scroll",()=>{
    if(viewport.clientWidth!==layoutWidth) {
      reveal(focus);
      return;
    }
    if (programScroll!==null && Math.abs(viewport.scrollLeft-programScroll)<2) {
      programScroll=null;
      return;
    }
    programScroll=null;
    const edge=viewport.scrollLeft+viewport.clientWidth-label-12;
    focus=Math.max(oldest||0,Math.min(right,Math.round(left+edge/SCALE)));
    live=right-focus<=12;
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
  requestAnimationFrame(()=>{if(!disposed){reveal(focus);load(true)}});
  return {element,dispose:()=>{disposed=true;clearTimeout(pending);clearInterval(timer);resize.disconnect()}};
}
