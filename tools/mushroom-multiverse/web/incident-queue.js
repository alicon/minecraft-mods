const groups = [
  ["active","Working now","An agent or test runner has claimed it"],
  ["queued","QA queue","Reviews, follow-ups, and gameplay checks"],
  ["waiting","Needs you","Sign-in, permissions, or physical steps"],
  ["addressed","Addressed","Recovery verified on the target"],
];

export function createIncidentQueue({el,api,openRecord,timeNode}) {
  const controls = el("div",{class:"qa-groups","aria-label":"Work status"});
  const list = el("div",{class:"qa-list","aria-label":"Incidents"});
  const details = el("div",{class:"qa-details"});
  const feed = el("ol",{class:"qa-feed",tabindex:0,"aria-label":"Agent log"});
  const logTitle = el("h3",{},"Agent activity");
  const logStatus = el("span",{class:"qa-log-status muted"});
  const log = el("section",{class:"qa-log","aria-label":"Agent activity",hidden:""},
    el("div",{class:"heading-row"},logTitle,logStatus),feed);
  const inspector = el("article",{class:"qa-inspector"},details,log);
  const connection = el("p",{class:"qa-connection muted",role:"status"},"Loading queue…");
  const root = el("section",{class:"qa-work-queue"},
    el("div",{class:"heading-row"},el("h2",{},"QA work queue"),el("a",{href:"#agents"},"Managed by QA incident worker")),
    connection,controls,
    el("div",{class:"qa-workspace"},list,inspector));
  const buttons = new Map();
  let items = [], selectedGroup, selectedId, timer, disposed = false;
  let lastPayload, lastList, lastDetail, lastFeed, lastFeedItem;

  function update() {
    const byGroup = new Map(groups.map(([key])=>[key,items.filter(item=>item.group===key)]));
    if (!selectedGroup) selectedGroup = groups.find(([key])=>byGroup.get(key).length)?.[0] || "active";
    for (const [key, name, description] of groups) {
      const count = byGroup.get(key).length;
      let control = buttons.get(key);
      if (!control) {
        control = el("button",{type:"button",class:"qa-group "+key,onclick:()=>{
          selectedGroup = key;
          selectedId = null;
          update();
        }},el("strong"),el("span",{},name),el("small",{},description));
        controls.append(control);
        buttons.set(key, control);
      }
      control.firstChild.textContent = count;
      control.setAttribute("aria-pressed",String(key===selectedGroup));
    }
    const rows = byGroup.get(selectedGroup);
    const item = rows.find(row=>row.id===selectedId) || rows[0];
    selectedId = item?.id;
    const listKey = JSON.stringify([selectedGroup,selectedId,rows.map(({id,platform,scenario,label,next_actor})=>
      [id,platform,scenario,label,next_actor])]);
    if (listKey!==lastList) {
      lastList = listKey;
      const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.incident : null;
      list.replaceChildren(...(rows.length ? rows.map(row=>
        el("button",{type:"button",class:"qa-item","data-incident":row.id,"aria-pressed":String(row.id===selectedId),
          onclick:()=>{
            selectedId = row.id;
            update();
            if (window.matchMedia("(max-width: 760px)").matches) inspector.scrollIntoView({block:"start"});
          }},
          el("span",{class:"qa-item-platform"},row.platform),el("strong",{},row.scenario),
          el("small",{},row.next_actor ? row.label+" · "+row.next_actor : row.label)))
        : [el("p",{class:"empty"},({active:"No agents are working on incidents right now.",
          queued:"No incidents are queued.",waiting:"Nothing needs your action.",addressed:"No verified recoveries in recent history."})[selectedGroup])]));
      if (focusId) list.querySelector('[data-incident="'+CSS.escape(focusId)+'"]')?.focus({preventScroll:true});
    }
    inspector.hidden = !item;
    if (!item) return;
    const {activity,...info} = item;
    const detailKey = JSON.stringify(info);
    if (detailKey!==lastDetail) {
      lastDetail = detailKey;
      details.replaceChildren(
        el("div",{class:"permission-request qa-detail-heading"},
          el("div",{class:"qa-detail-meta"},el("span",{class:"qa-status "+item.group},item.label),
            item.owner && el("span",{class:"muted"},item.owner)),
          el("h3",{},item.scenario),
          el("p",{class:"muted"},item.platform," · ",item.attempts,item.attempts===1?" attempt":" attempts")),
        item.contact_sheet && el("a",{class:"qa-contact-sheet",href:"./assets/"+item.contact_sheet,
          target:"_blank",rel:"noopener",title:"Open contact sheet"},
          el("img",{src:"./assets/"+item.contact_sheet,alt:"Contact sheet of the failed run",loading:"lazy"})),
        el("dl",{class:"qa-facts"},
          item.next_actor && [el("dt",{},"Next action by"),el("dd",{},item.next_actor)],
          item.group==="queued" && item.next_check_at && [el("dt",{},"Next QA check"),
            el("dd",{},item.next_check_at*1000>Date.now()
              ? timeNode(new Date(item.next_check_at*1000).toISOString(),Date.now())
              : "Due for the next worker cycle")],
          el("dt",{},"What happened"),el("dd",{},item.reason),
          item.observed_server_failure && [el("dt",{},"Server log"),el("dd",{},item.observed_server_failure)],
          item.group==="addressed" ? el("dt",{},"Verified") : el("dt",{},"Next step"),
          el("dd",{},item.group==="addressed" && item.resolved_at ?
            timeNode(new Date(item.resolved_at*1000).toISOString()) : item.next_action,
            item.group!=="addressed" && item.recovery && el("p",{class:"muted"},item.recovery)),
          item.review?.diagnosis && [el("dt",{},"Astra’s finding"),el("dd",{},item.review.diagnosis)],
          item.group!=="addressed" && item.review?.proof &&
            [el("dt",{},"What will verify it"),el("dd",{},item.review.proof)],
          item.candidate && [el("dt",{},"Offline result"),el("dd",{},item.candidate)],
          item.candidate_handoff && [
            el("dt",{},"Local PR branch"),el("dd",{},item.candidate_handoff.branch," · ",item.candidate_handoff.candidate_revision.slice(0,10)),
            el("dt",{},"Regression"),el("dd",{},item.candidate_handoff.test),
            el("dt",{},"Independent review"),el("dd",{},item.candidate_handoff.review?.reason || "Queued for Astra"),
            el("dt",{},"Gameplay verification"),el("dd",{},item.candidate_handoff.native_verification),
          ]),
        item.record_id && el("button",{type:"button",class:"secondary",onclick:()=>openRecord(item.record_id)},
          item.group==="addressed" ? "Open verified run" : "Open latest run"),
        item.history?.length>0 && el("details",{class:"qa-history"},el("summary",{},"Recent attempts"),
          el("ul",{},item.history.map(entry=>el("li",{},entry.at && timeNode(new Date(entry.at*1000).toISOString())," · ",entry.reason)))));
    }
    log.hidden = false;
    logStatus.textContent = item.activity_live ? "● Live" : activity.length ? "Recent agent activity" : "";
    logStatus.classList.toggle("active",item.activity_live);
    const feedKey = JSON.stringify([item.id,activity]);
    if (feedKey!==lastFeed) {
      lastFeed = feedKey;
      const follow = item.id!==lastFeedItem || feed.scrollHeight-feed.scrollTop-feed.clientHeight<24;
      const scroll = feed.scrollTop;
      lastFeedItem = item.id;
      feed.replaceChildren(...(activity.length ? activity.map(event=>el("li",{},
        timeNode(new Date(event.at*1000).toISOString(),Date.now()),
        el("span",{},el("strong",{},event.owner),event.message)))
        : [el("li",{class:"muted"},"No agent activity has been recorded for this incident.")]));
      feed.scrollTop = follow ? feed.scrollHeight : scroll;
    }
  }
  async function refresh() {
    try {
      const data = await api("incidents");
      if (disposed) return;
      const payload = JSON.stringify(data.items);
      if (payload!==lastPayload) {
        lastPayload = payload;
        items = data.items;
        update();
      }
      connection.textContent = "Updates automatically";
    } catch {
      if (!disposed) connection.textContent = "Queue updates unavailable. Retrying…";
    } finally {
      if (!disposed) timer = setTimeout(refresh,2500);
    }
  }
  refresh();
  return {element:root,dispose(){disposed=true;clearTimeout(timer)}};
}
