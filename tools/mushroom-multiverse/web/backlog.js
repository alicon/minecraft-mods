const repo = "https://github.com/alicon/minecraft-mods/";
const filters = {all:"All", overdue:"Overdue", unowned:"Unowned", blocked:"Blocked",
  deployment:"Awaiting deployment", replay:"Awaiting replay", reopened:"Reopened"};
const short = revision => revision?.slice(0,8) || "unverified";
const label = value => value.replaceAll("-"," ");
const elapsed = secs => {
  const minutes = Math.round(secs/60);
  return minutes>=60 ? Math.floor(minutes/60)+"h "+minutes%60+"m" : minutes+" min";
};
const play = stat => stat.count+" trials · "+(stat.measured ? elapsed(stat.seconds) : "time unavailable")
  +(stat.measured < stat.count ? " · "+stat.measured+" timed" : "");

export function backlogView(snapshot, {el,link,date,refresh}) {
  const title = el("header",{class:"heading-row"},el("h1",{},"Backlog"),
    el("button",{type:"button",onclick:refresh},"Refresh"));
  const root = el("section",{class:"backlog"},title);
  if (!snapshot.available) {
    root.append(el("p",{role:"status"},"Waiting for a complete GitHub inventory. The issue count is unknown."));
    return root;
  }
  const items = snapshot.items;
  const when = seconds => date(seconds*1000);
  const banner = el("p",{class:snapshot.stale?"late":"",role:"status"},
    snapshot.stale?"Stale snapshot · ":"",items.length+" open · "+label(snapshot.mode)+" · "+when(snapshot.observed_at));
  root.append(banner);
  if(snapshot.play) root.append(el("div",{class:"play-totals"},
    ...[["noelle","Named Noelle play"],["creative","Other Creative"],["other","Other QA"]].map(([key,name]) =>
      el("div",{},el("strong",{},name),el("span",{},play(snapshot.play[key])))),
    el("small",{},"Last 24 hours · Time from first to last recorded action in each trial.")));

  const routes = Object.entries(snapshot.effort || {});
  if(routes.length) root.append(el("details",{class:"review-effort"},
    el("summary",{},el("strong",{},"Review effort")),
    el("small",{},"Public Mushroom bug reviews · All retained jobs. Mixed routes include model or effort changes. "
      +"Times run from worker start to receipt. Only verified verdicts count toward resolution and reopen rates."),
    ...routes.sort(([a],[b])=>a.localeCompare(b)).map(([name,g]) =>
      el("div",{class:"route-usage"},el("strong",{},name+" · "+g.issues+(g.issues===1?" issue":" issues")),
        el("div",{},g.attempts+" attempts · "+g.retries+" retries · "+g.escalated+" escalated · "
          +elapsed(g.worker_s)+" timed in "+g.timed+"/"+g.jobs+" jobs"),
        el("div",{},g.reported_tokens.toLocaleString()+" reported tokens · "+g.partial_usage+" with incomplete usage"),
        el("div",{},g.verified+" verified · "+g.reopened+" reopened · Median time to verification "
          +(g.median_resolution_s==null?"pending":elapsed(g.median_resolution_s)))))));

  const tabs = el("div",{class:"backlog-tabs",role:"group","aria-label":"Issue filters"});
  const compact = el("select",{class:"issue-filter","aria-label":"Issue status"});
  const search = el("input",{type:"search",placeholder:"Find an issue, owner or build","aria-label":"Filter backlog"});
  const list = el("div",{class:"issue-list"});
  const summary = el("small",{"aria-live":"polite"});
  const field = (name,...values) => el("div",{},el("dt",{},name),el("dd",{},...values));
  const refs = numbers => numbers.map(n=>link(repo+"issues/"+n,"#"+n));
  function issue(row) {
    const days = Math.max(0,Math.floor((snapshot.observed_at*1000-Date.parse(row.created))/86400000));
    const age = days===0?"Today":days+"d old";
    const overdue = row.filters.includes("overdue");
    const status = label(row.state);
    const detail = el("dl",{},
      field("Next step",row.next_action), field("Acceptance",row.acceptance),
      row.blocker && field("Blocked by",row.blocker),
      row.dependencies?.length ? field("Dependencies",refs(row.dependencies)) : null,
      row.unmet ? field("Unmet criteria",row.unmet) : null,
      row.open_links?.length ? field("Related issues",refs(row.open_links)) : null,
      row.reopened_at && field("Reopened",date(row.reopened_at)),
      row.evidence?.length ? field("Evidence",row.evidence.map(text=>el("div",{},text))) : null,
      ...row.claims.map(job=>field("Trial "+job.run, short(job.revision)+" · "+job.state+" · "+job.attempts+(job.attempts===1?" attempt":" attempts"),
        job.model && el("div",{},job.model," ",job.effort,job.last_tokens?" · "+job.last_tokens.toLocaleString()+" tokens reported":""),
        job.receipt && link(job.receipt,"Review receipt"))),
      row.fix_pr && field("Fix",link(repo+"pull/"+row.fix_pr,"#"+row.fix_pr)),
      ...Object.entries(row.deployments).map(([host,d])=>field(label(host),d.revision?
        link(repo+"commit/"+d.revision,short(d.revision)):"No pin", " · "+label(d.state))),
      row.prs?.length ? field("Open PRs",row.prs.map(n=>link(repo+"pull/"+n,"#"+n))) : null,
      field("GitHub",link(repo+"issues/"+row.number,"Open #"+row.number),link(row.last_comment,"Latest comment")));
    return el("details",{class:"backlog-issue"},
      el("summary",{},el("span",{class:"issue-number"},"#"+row.number),
        el("span",{class:"issue-title"},el("strong",{},row.title),el("small",{},row.owner || "Unowned"," · ",age," · ",row.kind)),
        el("span",{class:"issue-state"},status,el("small",{class:overdue?"late":""},overdue?"Overdue · ":"Review · ",when(row.review_at)))),
      detail);
  }
  let current = "all";
  const matches = (row,filter) => filter==="all" || row.filters.includes(filter);
  function show() {
    const term = search.value.toLowerCase().trim().replace(/^#/,"");
    const visible = items.filter(row=>matches(row,current) && (!term ||
      [row.title,row.number,row.owner,row.next_action,...row.claims.map(c=>c.revision),
       ...Object.values(row.deployments).map(d=>d.revision)].join(" ").toLowerCase().includes(term)));
    for (const button of tabs.children) button.setAttribute("aria-pressed",String(button.dataset.filter===current));
    summary.textContent = visible.length+" of "+items.length+" issues · Highest priority first";
    list.replaceChildren(...visible.map(issue));
    if (!visible.length) list.append(el("p",{},"No issues match this filter."));
  }
  for(const [key,name] of Object.entries(filters)) {
    compact.append(el("option",{value:key},name+" · "+items.filter(i=>matches(i,key)).length));
    tabs.append(el("button",{type:"button","data-filter":key,onclick:()=>{compact.value=current=key;show();}},
      name+" "+items.filter(i=>matches(i,key)).length));
  }
  search.addEventListener("input",show);
  compact.addEventListener("change",()=>{current=compact.value;show();});
  root.append(tabs,compact,el("div",{class:"issue-search"},search,summary),list);
  show();
  return root;
}
