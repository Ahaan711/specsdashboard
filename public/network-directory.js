/* Network Directory — auditors, lead managers, finance companies and the companies they work with.
   Self-contained: loaded only when the tab is first opened. It reads and writes only the nd_* tables and never
   touches the Leads Pipeline state or its sync. Uses the page's Supabase client (_sb) and the vendored SheetJS. */
(function(){
'use strict';
if(window.NetworkDirectory) return;

const TYPES = ['Auditor','Lead Manager','NBFC / Finance','Arranger','Other'];
const PAGE = 1000;
const S = {
  loaded:false, loading:false, error:'', orgs:[], companies:[], links:[],
  sub:'dir', type:'All', q:'', sort:{ key:'companies', dir:'desc' },
  cq:'', cStatus:'', cScreen:'', cSector:'', cSort:{ key:'name', dir:'asc' },
  open:null, openCompany:null, importState:null,
  meetings:[], contacts:[], deals:[], picker:null, away:false, mtgQ:'', mtgType:'', mtgDue:false, mtgOpen:{}, metOnly:false, fState:'', fCity:'', cState:'', cCity:'', form:null, addOrg:false, msg:'', busy:false,
};
let root = null;

const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { if(v===null||v===undefined||v==='') return null; const x = parseFloat(String(v).replace(/,/g,'')); return isFinite(x) ? x : null; };
const fmtN = (v, d=2) => v===null||v===undefined ? '—' : new Intl.NumberFormat('en-IN',{maximumFractionDigits:d}).format(v);
const pct = v => v===null||v===undefined ? '—' : (Math.round(v*1000)/10)+'%';
const txt = v => { const t = String(v==null?'':v).trim(); return t || null; };
// Placeholders such as "n/d" in the source sheets are not real firms.
const isPlaceholder = n => /^\s*(n\/?d|n\/?a|none|nil|-+|tbd|not (directly )?(verified|disclosed|available).*)\s*$/i.test(String(n||''));
function nameKey(s){
  return String(s||'').toLowerCase().replace(/\(.*?\)/g,'').replace(/&/g,'and')
    .replace(/\b(pvt|private|ltd|limited|llp|the)\b/g,'').replace(/[^a-z0-9]/g,'');
}

/* ---------------- data access ---------------- */
async function fetchAll(table, columns, filter){
  const out = [];
  for(let from=0;; from+=PAGE){
    let q = _sb.from(table).select(columns).range(from, from+PAGE-1);
    if(filter) q = filter(q);
    const { data, error } = await q;
    if(error) throw error;
    out.push(...(data||[]));
    if(!data || data.length<PAGE) break;
  }
  return out;
}
async function load(force){
  if(S.loading) return;
  if(S.loaded && !force) return;
  const silent = S.loaded, before = silent ? signature() : '';                 // refreshing data already on screen: no spinner, keep any open form
  S.loading = true; S.error = ''; if(!silent) render();
  try{
    if(typeof _sb==='undefined' || !_sb) throw new Error('Cloud connection is not available');
    const [orgs, companies, links, meetings, contacts, deals] = await Promise.all([
      fetchAll('nd_orgs','*', q=>q.is('deleted_at',null).order('name')),
      fetchAll('nd_companies','*', q=>q.is('deleted_at',null).order('name')),
      fetchAll('nd_links','id,org_id,company_id,role,detail', q=>q.order('id')),
      fetchAll('nd_meetings','*', q=>q.is('deleted_at',null).order('meeting_date',{ascending:false})),
      fetchAll('nd_contacts','*', q=>q.is('deleted_at',null).order('name')),
      fetchAll('nd_deals','*', q=>q.is('deleted_at',null).order('deal_date',{ascending:false})),
    ]);
    S.orgs = orgs; S.companies = companies; S.links = links; S.meetings = meetings; S.contacts = contacts; S.deals = deals; S.loaded = true;
    index();
  }catch(e){ console.warn('[network] load', e); if(!silent) S.error = (e && e.message) || 'Could not load the directory'; }   // a failed background refresh keeps what is on screen
  finally{
    S.loading = false;
    if(!silent) render();
    else if(signature()!==before && !busyEditing()) render();
  }
}
const sig = a => a.length+':'+a.reduce((m,x)=>{ const t = x.updated_at||''; return t>m?t:m; },'');
function signature(){ return [S.orgs,S.companies,S.meetings,S.contacts,S.deals].map(sig).join('|')+'|'+S.links.length; }
// Never re-draw while someone is typing in a form, a search box or a dropdown, or has the Excel preview open.
function busyEditing(){
  if(S.form || S.addOrg || S.busy || S.picker || S.away || S.sub==='import') return true;
  const a = document.activeElement; return !!(a && root && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type!=='checkbox');
}
let pollTimer = null;
function startPolling(){
  if(pollTimer) return;
  pollTimer = setInterval(()=>{
    const sec = document.getElementById('network');
    if(document.hidden || !sec || !sec.classList.contains('active') || S.loading) return;
    load(true);
  }, 20000);
}
let orgById = new Map(), coById = new Map(), linksByOrg = new Map(), linksByCo = new Map(), mtgByOrg = new Map(), conByOrg = new Map(), dealsByOrg = new Map();
function index(){
  orgById = new Map(S.orgs.map(o=>[o.id,o])); coById = new Map(S.companies.map(c=>[c.id,c]));
  linksByOrg = new Map(); linksByCo = new Map(); mtgByOrg = new Map(); conByOrg = new Map(); dealsByOrg = new Map();
  S.deals.forEach(d=>{ if(orgById.has(d.org_id)) (dealsByOrg.get(d.org_id)||dealsByOrg.set(d.org_id,[]).get(d.org_id)).push(d); });
  S.meetings.forEach(m=>{ if(orgById.has(m.org_id)) (mtgByOrg.get(m.org_id)||mtgByOrg.set(m.org_id,[]).get(m.org_id)).push(m); });
  S.contacts.forEach(c=>{ if(orgById.has(c.org_id)) (conByOrg.get(c.org_id)||conByOrg.set(c.org_id,[]).get(c.org_id)).push(c); });
  S.links.forEach(l=>{
    if(!orgById.has(l.org_id) || !coById.has(l.company_id)) return;
    (linksByOrg.get(l.org_id)||linksByOrg.set(l.org_id,[]).get(l.org_id)).push(l);
    (linksByCo.get(l.company_id)||linksByCo.set(l.company_id,[]).get(l.company_id)).push(l);
  });
}

/* ---------------- rendering ---------------- */
function cmp(a,b){
  if(a===null||a===undefined||a==='') return (b===null||b===undefined||b==='') ? 0 : 1;
  if(b===null||b===undefined||b==='') return -1;
  return typeof a==='number' && typeof b==='number' ? a-b : String(a).localeCompare(String(b), undefined, {numeric:true, sensitivity:'base'});
}
function sortRows(rows, sort, get){
  const sign = sort.dir==='desc' ? -1 : 1;
  return rows.map((r,i)=>({r,i,v:get(r,sort.key)})).sort((x,y)=>{
    const xe = x.v===null||x.v===undefined||x.v==='', ye = y.v===null||y.v===undefined||y.v==='';
    if(xe||ye) return xe&&ye ? x.i-y.i : (xe?1:-1);   // blanks always last
    return (cmp(x.v,y.v)*sign) || (x.i-y.i);
  }).map(x=>x.r);
}
const th = (label, key, sortState, fn, num) =>
  `<th class="${num?'num ':''}sortable" onclick="NetworkDirectory.${fn}('${key}')">${esc(label)}${sortState.key===key ? (sortState.dir==='asc'?' ▲':' ▼') : ''}</th>`;

function render(){
  if(!root) root = document.getElementById('ndRoot');
  if(!root) return;
  const subBtn = (k,l)=>`<button class="btn ${S.sub===k?'btn-primary':'btn-ghost'}" onclick="NetworkDirectory.setSub('${k}')">${l}</button>`;
  let body = '';
  if(S.loading && !S.loaded) body = '<div class="card" style="text-align:center;color:var(--text-dim)">Loading directory…</div>';
  else if(S.error) body = `<div class="card" style="color:var(--red-neg)">Could not load the directory: ${esc(S.error)} <button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.reload()">Retry</button></div>`;
  else if(S.sub==='import') body = renderImport();
  else if(!S.orgs.length && !S.companies.length) body = emptyState();
  else body = S.sub==='co' ? renderCompanies() : S.sub==='mtg' ? renderMeetings() : renderDirectory();
  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:14px">
      <div><h1 class="page-title">Network Directory</h1>
      <div class="page-sub">Auditors, lead managers and finance companies: who they are and who they work with</div></div>
      <div style="display:flex;gap:8px">${subBtn('dir','Directory')}${subBtn('mtg','Meetings')}${subBtn('co','Companies')}${subBtn('import','⇧ Import Excel')}</div>
    </div>${S.msg?`<div class="card" style="position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:3000;max-width:620px;margin-bottom:70px;box-shadow:0 8px 30px rgba(0,0,0,.5);color:var(--amber)">${esc(S.msg)} <a href="#" onclick="event.preventDefault();NetworkDirectory.clearMsg()" style="margin-left:8px">dismiss</a></div>`:''}${body}${S.away?'':`${S.addOrg?renderAddOrg():''}${S.open?renderOrgModal():''}${S.openCompany?renderCompanyModal():''}${S.picker?renderPicker():''}`}`;
}
function emptyState(){
  return `<div class="card" style="text-align:center;padding:40px">
    <div style="font-size:16px;font-weight:600;margin-bottom:6px">The directory is empty</div>
    <div style="color:var(--text-dim);margin-bottom:14px">Import your Auditors / Lead Managers Excel to get started.</div>
    <button class="btn btn-primary" onclick="NetworkDirectory.setSub('import')">⇧ Import Excel</button></div>`;
}

/* Directory */
function lastMeetingRec(id){ const m = (mtgByOrg.get(id)||[]).filter(x=>x.meeting_date).sort((a,b)=>String(a.meeting_date).localeCompare(String(b.meeting_date))); return m.length ? m[m.length-1] : null; }
function lastMeeting(id){ const m = (mtgByOrg.get(id)||[]).map(x=>x.meeting_date).filter(Boolean).sort(); return m.length ? m[m.length-1] : null; }
const fmtDate = d => { if(!d) return '—'; const t = new Date(d+'T00:00:00'); return isNaN(t) ? d : t.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}); };
const uniqSorted = arr => Array.from(new Set(arr.filter(Boolean))).sort((a,b)=>a.localeCompare(b));
const selectOpts = (arr, cur, all) => `<option value="">${all}</option>`+arr.map(v=>`<option value="${esc(v)}" ${v===cur?'selected':''}>${esc(v)}</option>`).join('');
function orgRows(){
  const counts = o => (linksByOrg.get(o.id)||[]).length;
  let rows = S.orgs.filter(o=>(S.type==='All' || o.type===S.type) && (!S.metOnly || o.met) && (!S.fState || o.state===S.fState) && (!S.fCity || o.city===S.fCity));
  const q = S.q.trim().toLowerCase();
  if(q) rows = rows.filter(o=>[o.name,o.city,o.state,o.network,o.parent,o.firm_type].some(v=>String(v||'').toLowerCase().includes(q))
    || (linksByOrg.get(o.id)||[]).some(l=>(coById.get(l.company_id)?.name||'').toLowerCase().includes(q)));
  return sortRows(rows, S.sort, (o,k)=> k==='companies' ? counts(o) : k==='group' ? (o.network||o.parent||'') : k==='met' ? (o.met?1:0) : k==='last' ? lastMeeting(o.id) : k==='lastPerson' ? ((lastMeetingRec(o.id)||{}).their_attendees||'') : k==='lastUs' ? ((lastMeetingRec(o.id)||{}).our_attendees||'') : o[k]);
}
function renderDirectory(){
  const typeCounts = {}; S.orgs.forEach(o=>typeCounts[o.type]=(typeCounts[o.type]||0)+1);
  const chips = ['All',...TYPES].filter(t=>t==='All'||typeCounts[t]).map(t=>
    `<button class="btn ${S.type===t?'btn-primary':'btn-ghost'} btn-sm" onclick="NetworkDirectory.setType('${t}')">${esc(t)} <span style="opacity:.7">${t==='All'?S.orgs.length:typeCounts[t]}</span></button>`).join(' ');
  const rows = orgRows();
  const tr = rows.map(o=>{
    const n = (linksByOrg.get(o.id)||[]).length;
    return `<tr style="cursor:pointer" onclick="NetworkDirectory.openOrg('${o.id}')">
      <td><b>${esc(o.name)}</b></td><td>${esc(o.type)}</td><td>${esc([o.city,o.state].filter(Boolean).join(', ')||'—')}</td>
      <td style="color:var(--text-dim);font-size:12px">${esc(o.network||o.parent||o.firm_type||'—')}</td>
      <td class="num"><b>${n||'—'}</b></td>
      <td style="text-align:center" onclick="event.stopPropagation()"><input type="checkbox" ${o.met?'checked':''} title="Had a call / meeting" onchange="NetworkDirectory.setMet('${o.id}',this.checked)"></td>
      ${(()=>{ const m = lastMeetingRec(o.id); return m ? `<td style="font-size:12px;white-space:nowrap">${fmtDate(m.meeting_date)}</td><td style="font-size:12px">${esc(m.their_attendees||'—')}</td><td style="font-size:12px">${esc(m.our_attendees||'—')}</td>` : '<td>—</td><td>—</td><td>—</td>'; })()}</tr>`;}).join('');
  return `<div class="toolbar"><input class="grow" placeholder="Search name, city, group or a company they work with…" value="${esc(S.q)}" oninput="NetworkDirectory.setQ(this.value)">${chips}
      <select onchange="NetworkDirectory.setCF('fState',this.value)">${selectOpts(uniqSorted(S.orgs.map(o=>o.state)),S.fState,'All states')}</select>
      <select onchange="NetworkDirectory.setCF('fCity',this.value)">${selectOpts(uniqSorted(S.orgs.filter(o=>!S.fState||o.state===S.fState).map(o=>o.city)),S.fCity,'All cities')}</select>
      <button class="btn ${S.metOnly?'btn-primary':'btn-ghost'} btn-sm" onclick="NetworkDirectory.toggleMetOnly()">✓ Met ${S.orgs.filter(o=>o.met).length}</button>
      <button class="btn btn-primary btn-sm" onclick="NetworkDirectory.showAdd()">+ Add organisation</button></div>
    <div class="table-wrap"><table><thead><tr>
      ${th('Name','name',S.sort,'sortDir')}${th('Type','type',S.sort,'sortDir')}${th('City','city',S.sort,'sortDir')}${th('Group / network','group',S.sort,'sortDir')}${th('Companies','companies',S.sort,'sortDir',true)}${th('Met','met',S.sort,'sortDir')}${th('Last meeting','last',S.sort,'sortDir')}${th('Person met','lastPerson',S.sort,'sortDir')}${th('Who from Spark','lastUs',S.sort,'sortDir')}
    </tr></thead><tbody>${tr || '<tr><td colspan="9" class="empty">No matches.</td></tr>'}</tbody></table></div>
    <div style="font-size:11px;color:var(--text-dim);margin-top:8px">${rows.length} of ${S.orgs.length} organisations. "Companies" is how many companies in the Companies sheet they audit or lead-manage. Tick "Met" once you've had a call or meeting; logging a meeting ticks it for you. Click a row for the full profile.</div>`;
}

/* Companies */
function coRows(){
  let rows = S.companies.slice();
  const q = S.cq.trim().toLowerCase();
  if(q) rows = rows.filter(c=>[c.name,c.sector,c.city,c.state,c.business].some(v=>String(v||'').toLowerCase().includes(q))
    || (linksByCo.get(c.id)||[]).some(l=>(orgById.get(l.org_id)?.name||'').toLowerCase().includes(q)));
  if(S.cStatus) rows = rows.filter(c=>c.status===S.cStatus);
  if(S.cScreen) rows = rows.filter(c=>(c.screen||'')===(S.cScreen==='—'?'':S.cScreen));
  if(S.cSector) rows = rows.filter(c=>c.sector===S.cSector);
  if(S.cState) rows = rows.filter(c=>c.state===S.cState);
  if(S.cCity) rows = rows.filter(c=>c.city===S.cCity);
  const orgNames = (c,role)=>(linksByCo.get(c.id)||[]).filter(l=>l.role===role).map(l=>orgById.get(l.org_id)?.name).filter(Boolean).join(', ');
  return sortRows(rows, S.cSort, (c,k)=> k==='auditor' ? orgNames(c,'auditor') : k==='lms' ? orgNames(c,'lead_manager') : c[k]);
}
function renderCompanies(){
  const opts = (arr,cur,all)=>`<option value="">${all}</option>`+arr.map(v=>`<option ${v===cur?'selected':''}>${esc(v)}</option>`).join('');
  const uniq = k => Array.from(new Set(S.companies.map(c=>c[k]).filter(Boolean))).sort((a,b)=>a.localeCompare(b));
  const rows = coRows();
  const tr = rows.map(c=>{
    const names = role => (linksByCo.get(c.id)||[]).filter(l=>l.role===role).map(l=>orgById.get(l.org_id)).filter(Boolean)
      .map(o=>`<a href="#" onclick="event.preventDefault();event.stopPropagation();NetworkDirectory.openOrg('${o.id}')" style="color:var(--accent,#4ea1ff);text-decoration:none">${esc(o.name)}</a>`).join(', ') || '—';
    return `<tr style="cursor:pointer" onclick="NetworkDirectory.openCo('${c.id}')">
      <td><b>${esc(c.name)}</b></td><td>${esc(c.status||'—')}</td><td>${esc(c.sector||'—')}</td>
      <td style="font-size:12px">${names('auditor')}</td><td style="font-size:12px">${names('lead_manager')}</td>
      <td class="num">${fmtN(c.issue_size)}</td><td class="num">${fmtN(c.revenue)}</td><td class="num">${fmtN(c.ebitda)}</td><td class="num">${fmtN(c.pat)}</td>
      <td class="num">${fmtN(c.debt_equity)}</td><td>${screenBadge(c.screen)}</td></tr>`;}).join('');
  return `<div class="toolbar"><input class="grow" placeholder="Search company, sector, city, auditor or lead manager…" value="${esc(S.cq)}" oninput="NetworkDirectory.setCQ(this.value)">
      <select onchange="NetworkDirectory.setCF('cStatus',this.value)">${opts(uniq('status'),S.cStatus,'All statuses')}</select>
      <select onchange="NetworkDirectory.setCF('cScreen',this.value)"><option value="">All screens</option>${['PASS','WATCH','FAIL','—'].map(v=>`<option ${v===S.cScreen?'selected':''}>${v}</option>`).join('')}</select>
      <select onchange="NetworkDirectory.setCF('cState',this.value)">${selectOpts(uniqSorted(S.companies.map(c=>c.state)),S.cState,'All states')}</select>
      <select onchange="NetworkDirectory.setCF('cCity',this.value)">${selectOpts(uniqSorted(S.companies.filter(c=>!S.cState||c.state===S.cState).map(c=>c.city)),S.cCity,'All cities')}</select>
      <select onchange="NetworkDirectory.setCF('cSector',this.value)">${opts(uniq('sector'),S.cSector,'All sectors')}</select></div>
    <div class="table-wrap"><table><thead><tr>
      ${th('Company','name',S.cSort,'sortCo')}${th('Status','status',S.cSort,'sortCo')}${th('Sector','sector',S.cSort,'sortCo')}${th('Auditor','auditor',S.cSort,'sortCo')}${th('Lead managers','lms',S.cSort,'sortCo')}
      ${th('Issue ₹Cr','issue_size',S.cSort,'sortCo',true)}${th('Revenue ₹Cr','revenue',S.cSort,'sortCo',true)}${th('EBITDA ₹Cr','ebitda',S.cSort,'sortCo',true)}${th('PAT ₹Cr','pat',S.cSort,'sortCo',true)}${th('Debt/Equity','debt_equity',S.cSort,'sortCo',true)}${th('Screen','screen',S.cSort,'sortCo')}
    </tr></thead><tbody>${tr || '<tr><td colspan="11" class="empty">No matches.</td></tr>'}</tbody></table></div>
    <div style="font-size:11px;color:var(--text-dim);margin-top:8px">${rows.length} of ${S.companies.length} companies. Blank financials mean the source sheet had no figure.</div>`;
}
function screenBadge(s){
  if(!s) return '<span style="color:var(--text-dim)">—</span>';
  const c = s==='PASS' ? 'var(--green-pos)' : s==='FAIL' ? 'var(--red-neg)' : 'var(--amber)';
  return `<span style="color:${c};font-weight:600;font-size:12px">${esc(s)}</span>`;
}

/* Profiles */
function kv(label, value){ return value ? `<div style="display:flex;gap:12px;padding:5px 0;border-bottom:1px solid var(--border);font-size:13px"><span style="width:150px;flex:none;color:var(--text-dim)">${esc(label)}</span><span style="flex:1;white-space:pre-wrap">${esc(value)}</span></div>` : ''; }
const inp = 'style="width:100%;padding:8px 10px;background:var(--bg-input,#0b1530);border:1px solid var(--border);border-radius:6px;color:inherit;font:inherit"';
const field = (label, html, wide) => `<label style="display:block;${wide?'grid-column:1/-1;':''}font-size:12px;color:var(--text-dim)">${label}${html}</label>`;
const today = () => { const d = new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
const section = (title, action, inner) => `<div style="display:flex;justify-content:space-between;align-items:center;margin:18px 0 6px"><h3 style="margin:0;font-size:13px;color:var(--text-dim);text-transform:uppercase;letter-spacing:.5px">${title}</h3>${action||''}</div>${inner}`;
function meetingForm(o){
  const m = S.form.id ? S.meetings.find(x=>x.id===S.form.id) : null; const v = k => esc(m ? (m[k]||'') : '');
  return `<div class="card" style="margin-bottom:10px"><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    ${field('Date met',`<input id="mfDate" type="date" ${inp} value="${m?esc(m.meeting_date||''):today()}">`)}
    ${field('Follow-up date (optional)',`<input id="mfFollow" type="date" ${inp} value="${v('follow_up_date')}">`)}
    ${field('Who from Spark',`<input id="mfUs" ${inp} value="${v('our_attendees')}" placeholder="e.g. Ahaan, Saurabh">`)}
    ${field('Person met (name, role)',`<input id="mfThem" ${inp} value="${v('their_attendees')}" placeholder="e.g. Raj Mehta, CFO">`)}
    ${field('Notes',`<textarea id="mfNotes" rows="4" ${inp}>${v('notes')}</textarea>`,true)}
    ${field('Next steps',`<textarea id="mfNext" rows="2" ${inp}>${v('next_steps')}</textarea>`,true)}
    ${S.form.id?'':`<label style="grid-column:1/-1;font-size:13px;display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" id="mfOpp"> They shared an opportunity (you'll pick an existing lead or add a new one after saving)</label>`}
  </div><div style="margin-top:10px;display:flex;gap:8px"><button class="btn btn-primary btn-sm" ${S.busy?'disabled':''} onclick="NetworkDirectory.saveMeeting()">Save meeting</button><button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.cancelForm()">Cancel</button></div></div>`;
}
function contactForm(){
  const c = S.form.id ? S.contacts.find(x=>x.id===S.form.id) : null; const v = k => esc(c ? (c[k]||'') : '');
  return `<div class="card" style="margin-bottom:10px"><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    ${field('Name',`<input id="cfName" ${inp} value="${v('name')}">`)}${field('Role / title',`<input id="cfRole" ${inp} value="${v('role')}">`)}
    ${field('Email',`<input id="cfEmail" ${inp} value="${v('email')}">`)}${field('Phone',`<input id="cfPhone" ${inp} value="${v('phone')}">`)}
    ${field('Notes',`<input id="cfNotes" ${inp} value="${v('notes')}">`,true)}
  </div><div style="margin-top:10px;display:flex;gap:8px"><button class="btn btn-primary btn-sm" ${S.busy?'disabled':''} onclick="NetworkDirectory.saveContact()">Save contact</button><button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.cancelForm()">Cancel</button></div></div>`;
}
function renderAddOrg(){
  const o = typeof S.addOrg==='string' ? orgById.get(S.addOrg) : null;
  const v = k => esc(o ? (o[k]||'') : '');
  const typeOpts = (TYPES.includes(o&&o.type)||!o ? TYPES : [o.type,...TYPES]).map(t=>`<option ${o&&o.type===t?'selected':''}>${esc(t)}</option>`).join('');
  return `<div class="modal-bg open" style="z-index:1200" onclick="if(event.target===this)NetworkDirectory.hideAdd()"><div class="modal" style="max-width:720px">
    <h2><span>${o?'Edit organisation':'Add organisation'}</span><span class="x" onclick="NetworkDirectory.hideAdd()">×</span></h2>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      ${field('Name *',`<input id="aoName" ${inp} value="${v('name')}">`,true)}
      ${field('Type',`<select id="aoType" ${inp}>${typeOpts}</select>`)}
      ${field('Firm type',`<input id="aoFirm" ${inp} value="${v('firm_type')}" placeholder="e.g. Large national firm, NBFC, Merchant banker">`)}
      ${field('Group / parent',`<input id="aoParent" ${inp} value="${v('parent')}">`)}
      ${field('Network',`<input id="aoNetwork" ${inp} value="${v('network')}">`)}
      ${field('City',`<input id="aoCity" ${inp} value="${v('city')}">`)}${field('State',`<input id="aoState" ${inp} value="${v('state')}">`)}
      ${field('HQ / address',`<input id="aoHq" ${inp} value="${v('hq')}">`,true)}
      ${field('Notable deals / track record',`<textarea id="aoNotable" rows="2" ${inp}>${v('notable')}</textarea>`,true)}
      ${field('Our assessment',`<textarea id="aoAssess" rows="3" ${inp}>${v('assessment')}</textarea>`,true)}
      ${field('About them',`<textarea id="aoNotes" rows="3" ${inp}>${esc(o&&o.extra&&o.extra.about||'')}</textarea>`,true)}
    </div>
    ${o?'':`<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)"><div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">Have you met them? Fill any of these in and the meeting is logged and "Met" is ticked for you.</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${field('Person met (name, role)',`<input id="aoPerson" ${inp} placeholder="e.g. Raj Mehta, CFO">`)}${field('Who from Spark',`<input id="aoUs" ${inp} placeholder="e.g. Ahaan, Saurabh">`)}${field('Date met',`<input id="aoMetDate" type="date" ${inp}>`)}</div></div>`}
    <div style="font-size:11px;color:var(--text-dim);margin-top:8px">Deals they've done or sent us, meetings and contacts are added from the profile after saving.</div>
    <div style="margin-top:12px;display:flex;gap:8px"><button class="btn btn-primary" ${S.busy?'disabled':''} onclick="NetworkDirectory.saveOrg()">${o?'Save':'Add'}</button><button class="btn btn-ghost" onclick="NetworkDirectory.hideAdd()">Cancel</button></div>
  </div></div>`;
}
const DEAL_KINDS = ['Done by them','Sent to us','Sent by us'];
function dealForm(){
  const d = S.form.id ? S.deals.find(x=>x.id===S.form.id) : null; const v = k => esc(d ? (d[k]==null?'':d[k]) : '');
  return `<div class="card" style="margin-bottom:10px"><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
    ${field('Company / deal',`<input id="dfCo" ${inp} value="${v('company_name')}">`,true)}
    ${field('What kind',`<select id="dfKind" ${inp}>${DEAL_KINDS.map(k=>`<option ${d&&d.kind===k?'selected':''}>${k}</option>`).join('')}</select>`)}
    ${field('Their role',`<input id="dfRole" ${inp} value="${v('role')}" placeholder="Auditor, lead manager, arranger, referrer…">`)}
    ${field('Date',`<input id="dfDate" type="date" ${inp} value="${d?esc(d.deal_date||''):''}">`)}
    ${field('Size ₹ Cr',`<input id="dfSize" ${inp} value="${v('size_cr')}">`)}
    ${field('Sector',`<input id="dfSector" ${inp} value="${v('sector')}">`)}
    ${field('Outcome / status',`<input id="dfStatus" ${inp} value="${v('status')}" placeholder="e.g. Closed, Passed, In discussion">`)}
    ${field('Notes',`<textarea id="dfNotes" rows="2" ${inp}>${v('notes')}</textarea>`,true)}
  </div><div style="margin-top:10px;display:flex;gap:8px"><button class="btn btn-primary btn-sm" ${S.busy?'disabled':''} onclick="NetworkDirectory.saveDeal()">Save deal</button><button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.cancelForm()">Cancel</button></div></div>`;
}
function renderOrgModal(){
  const o = orgById.get(S.open); if(!o) return '';
  const ls = linksByOrg.get(o.id)||[];
  const byRole = role => ls.filter(l=>l.role===role).map(l=>({l,c:coById.get(l.company_id)})).filter(x=>x.c).sort((a,b)=>a.c.name.localeCompare(b.c.name));
  const st = o.stats||{};
  const statLine = Object.keys(st).length ? [['Companies audited',st.companies_audited],['Listed',st.listed],['Active (approved)',st.active_approved],['Active (under SEBI review)',st.active_sebi_review],['Private',st.private],['Lapsed',st.lapsed],['Withdrawn',st.withdrawn]].filter(x=>x[1]!==undefined&&x[1]!==null&&x[1]!=='').map(x=>`${x[0]}: ${x[1]}`).join('  ·  ') : '';
  const table = (role,title)=>{
    const items = byRole(role); if(!items.length) return '';
    return section(`${title} (${items.length})`,'',`<div class="table-wrap" style="max-height:280px;overflow-y:auto"><table><thead><tr><th>Company</th><th>Status</th><th>Sector</th><th class="num">Revenue ₹Cr</th><th class="num">EBITDA ₹Cr</th><th class="num">D/E</th><th>Screen</th>${role==='auditor'?'<th>Auditor change / partner</th>':''}</tr></thead><tbody>
      ${items.map(({l,c})=>`<tr style="cursor:pointer" onclick="NetworkDirectory.openCo('${c.id}')"><td><b>${esc(c.name)}</b></td><td>${esc(c.status||'—')}</td><td>${esc(c.sector||'—')}</td>
        <td class="num">${fmtN(c.revenue)}</td><td class="num">${fmtN(c.ebitda)}</td><td class="num">${fmtN(c.debt_equity)}</td><td>${screenBadge(c.screen)}</td>
        ${role==='auditor'?`<td style="font-size:11px;color:var(--text-dim)">${esc([l.detail&&l.detail.change, l.detail&&l.detail.partner&&('Partner: '+l.detail.partner), l.detail&&l.detail.joint&&'Joint audit'].filter(Boolean).join(' · ')||'—')}</td>`:''}</tr>`).join('')}
      </tbody></table></div>`);
  };
  const mt = (mtgByOrg.get(o.id)||[]).slice().sort((a,b)=>String(b.meeting_date||'').localeCompare(String(a.meeting_date||'')));
  const mtList = mt.map(m=>`<div class="card" style="margin-bottom:8px;padding:12px">
      <div style="display:flex;justify-content:space-between;gap:8px"><b>${fmtDate(m.meeting_date)}</b>
        <span style="font-size:12px"><a href="#" onclick="event.preventDefault();NetworkDirectory.editMeeting('${m.id}')">Edit</a> &nbsp; <a href="#" onclick="event.preventDefault();NetworkDirectory.deleteMeeting('${m.id}')" style="color:var(--red-neg)">Delete</a></span></div>
      <div style="font-size:12px;color:var(--text-dim);margin:2px 0 6px">${m.our_attendees?'From Spark: '+esc(m.our_attendees):''}${m.our_attendees&&m.their_attendees?' &nbsp;·&nbsp; ':''}${m.their_attendees?'Met: '+esc(m.their_attendees):''}</div>
      ${m.notes?`<div style="white-space:pre-wrap;font-size:13px">${esc(m.notes)}</div>`:''}
      ${m.next_steps?`<div style="white-space:pre-wrap;font-size:13px;margin-top:6px"><span style="color:var(--text-dim)">Next steps:</span> ${esc(m.next_steps)}</div>`:''}
      ${m.follow_up_date?`<div style="font-size:12px;margin-top:6px;color:var(--amber)">Follow up by ${fmtDate(m.follow_up_date)}</div>`:''}
      ${meetingOpps(m)}</div>`).join('');
  const cons = (conByOrg.get(o.id)||[]).slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const conList = cons.length ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Phone</th><th>Notes</th><th></th></tr></thead><tbody>${cons.map(c=>`<tr><td><b>${esc(c.name)}</b></td><td>${esc(c.role||'—')}</td><td>${esc(c.email||'—')}</td><td>${esc(c.phone||'—')}</td><td style="font-size:12px">${esc(c.notes||'')}</td>
      <td style="white-space:nowrap;font-size:12px"><a href="#" onclick="event.preventDefault();NetworkDirectory.editContact('${c.id}')">Edit</a> &nbsp; <a href="#" onclick="event.preventDefault();NetworkDirectory.deleteContact('${c.id}')" style="color:var(--red-neg)">Remove</a></td></tr>`).join('')}</tbody></table></div>` : '<div style="font-size:13px;color:var(--text-dim)">No contacts yet.</div>';
  const dl = (dealsByOrg.get(o.id)||[]).slice().sort((a,b)=>String(b.deal_date||'').localeCompare(String(a.deal_date||'')));
  const dealList = dl.length ? `<div class="table-wrap"><table><thead><tr><th>Date</th><th>Company / deal</th><th>Kind</th><th>Their role</th><th class="num">₹ Cr</th><th>Sector</th><th>Outcome</th><th>Notes</th><th></th></tr></thead><tbody>${dl.map(d=>{
      const lk = d.lead_id ? leadInfo(d.lead_id) : null;
      const name = lk ? (lk.gone ? `${esc(d.company_name)} <span style="font-size:11px;color:var(--text-dim)">(lead removed)</span>` : `<a href="#" onclick="event.preventDefault();NetworkDirectory.openLead('${esc(d.lead_id)}')" style="color:var(--accent,#4ea1ff);text-decoration:none"><b>${esc(lk.company)}</b> ↗</a>`) : `<b>${esc(d.company_name)}</b>`;
      const size = lk && !lk.gone ? lk.size : d.size_cr, sector = lk && !lk.gone ? lk.sector : d.sector, outcome = lk && !lk.gone ? lk.stage : d.status;
      return `<tr><td>${fmtDate(d.deal_date)}</td><td>${name}${d.lead_id&&lk&&!lk.gone?'<div style="font-size:10px;color:var(--text-dim)">in Leads Pipeline</div>':''}</td><td>${esc(d.kind)}</td><td>${esc(d.role||'—')}</td><td class="num">${fmtN(size)}</td><td>${esc(sector||'—')}</td><td>${esc(outcome||'—')}</td><td style="font-size:12px;max-width:260px">${esc(d.notes||'')}</td>
      <td style="white-space:nowrap;font-size:12px"><a href="#" onclick="event.preventDefault();NetworkDirectory.editDeal('${d.id}')">Edit</a> &nbsp; <a href="#" onclick="event.preventDefault();NetworkDirectory.deleteDeal('${d.id}')" style="color:var(--red-neg)">${d.lead_id?'Unlink':'Delete'}</a></td></tr>`;}).join('')}</tbody></table></div>` : '<div style="font-size:13px;color:var(--text-dim)">No deals recorded yet. Add deals they have done, or link an opportunity they sent to a lead.</div>';
  const f = S.form && S.form.orgId===o.id ? S.form : null;
  return `<div class="modal-bg open" onclick="if(event.target===this)NetworkDirectory.closeOrg()"><div class="modal" style="max-width:980px">
    <h2><span>${esc(o.name)} <span style="font-size:12px;font-weight:400;color:var(--text-dim)">· ${esc(o.type)}</span></span><span class="x" onclick="NetworkDirectory.closeOrg()">×</span></h2>
    <label style="display:inline-flex;align-items:center;gap:8px;margin-bottom:10px;font-size:14px;cursor:pointer"><input type="checkbox" ${o.met?'checked':''} onchange="NetworkDirectory.setMet('${o.id}',this.checked)"> <b>Had a call / meeting with them</b></label> <a href="#" style="margin-left:16px;font-size:12px" onclick="event.preventDefault();NetworkDirectory.editOrg('${o.id}')">✎ Edit details</a>
    <div>${kv('City / state',[o.city,o.state].filter(Boolean).join(', '))}${kv('Firm type',o.firm_type)}${kv('Network',o.network)}${kv('Parent / group',o.parent)}${kv('HQ / address',o.hq)}${kv('Depth of data',o.depth)}${kv('Notable deals',o.notable)}${kv('Assessment',o.assessment)}${kv('About',o.extra&&o.extra.about)}${kv('Audit counts',statLine)}</div>
    ${section(`Meetings (${mt.length})`, f&&f.kind==='meeting'?'':`<button class="btn btn-primary btn-sm" onclick="NetworkDirectory.newMeeting()">+ Log meeting</button>`, (f&&f.kind==='meeting'?meetingForm(o):'')+(mtList||(f&&f.kind==='meeting'?'':'<div style="font-size:13px;color:var(--text-dim)">No meetings logged yet.</div>')))}
    ${section(`Deals &amp; referrals (${dl.length})`, f&&f.kind==='deal'?'':`<button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.newDeal()">+ Add deal</button> <button class="btn btn-primary btn-sm" onclick="NetworkDirectory.openPicker(null)">⇄ Opportunity shared</button>`, (f&&f.kind==='deal'?dealForm():'')+dealList)}
    ${section(`Contacts (${cons.length})`, f&&f.kind==='contact'?'':`<button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.newContact()">+ Add contact</button>`, (f&&f.kind==='contact'?contactForm():'')+conList)}
    ${table('auditor','Companies they audit')}${table('lead_manager','Companies they lead-manage')}
    ${!ls.length?'<div style="margin-top:14px;color:var(--text-dim);font-size:13px">No companies linked to this organisation in the imported sheets.</div>':''}
  </div></div>`;
}
function renderCompanyModal(){
  const c = coById.get(S.openCompany); if(!c) return '';
  const ls = linksByCo.get(c.id)||[];
  const orgLinks = role => ls.filter(l=>l.role===role).map(l=>orgById.get(l.org_id)).filter(Boolean)
    .map(o=>`<a href="#" onclick="event.preventDefault();NetworkDirectory.openOrg('${o.id}')" style="color:var(--accent,#4ea1ff);text-decoration:none">${esc(o.name)}</a>`).join(', ');
  const fin = [['Revenue ₹Cr',fmtN(c.revenue)],['EBITDA ₹Cr',fmtN(c.ebitda)],['EBITDA margin',pct(c.ebitda_margin)],['PAT ₹Cr',fmtN(c.pat)],['PAT margin',pct(c.pat_margin)],['Net worth ₹Cr',fmtN(c.net_worth)],['Total debt ₹Cr',fmtN(c.total_debt)],['Debt / equity',fmtN(c.debt_equity)],['Issue size ₹Cr',fmtN(c.issue_size)]];
  return `<div class="modal-bg open" style="z-index:1100" onclick="if(event.target===this)NetworkDirectory.closeCo()"><div class="modal" style="max-width:860px">
    <h2><span>${esc(c.name)} <span style="font-size:12px;font-weight:400;color:var(--text-dim)">· ${esc(c.status||'')}</span></span><span class="x" onclick="NetworkDirectory.closeCo()">×</span></h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px">${fin.map(([l,v])=>`<div class="card" style="padding:10px"><div style="font-size:11px;color:var(--text-dim)">${l}</div><div style="font-size:18px;font-weight:600">${v}</div></div>`).join('')}</div>
    <div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">Financial year: ${esc(c.fy||'not stated')} · Screen: ${screenBadge(c.screen)}</div>
    <div>${kv('Sector',c.sector)}${kv('City / state',[c.city,c.state].filter(Boolean).join(', '))}${kv('Listing / DRHP date',c.listing_date)}${kv('Promoters',c.promoters)}${kv('Business',c.business)}</div>
    <div style="display:flex;gap:12px;padding:8px 0;font-size:13px"><span style="width:150px;color:var(--text-dim)">Auditor(s)</span><span style="flex:1">${orgLinks('auditor')||esc(c.auditor_text||'—')}</span></div>
    <div style="display:flex;gap:12px;padding:8px 0;font-size:13px"><span style="width:150px;color:var(--text-dim)">Lead managers</span><span style="flex:1">${orgLinks('lead_manager')||esc(c.lead_managers_text||'—')}</span></div>
  </div></div>`;
}

/* ---------------- Excel import ---------------- */
const LM_ALIASES = { 'iifl':'iiflcapitalservices', 'iiflsecurities':'iiflcapitalservices', 'sbicaps':'sbicapitalmarkets', 'axis':'axiscapital', 'jm':'jmfinancial', 'kotak':'kotakmahindracapital' };
function sheetRows(wb, name){
  const ws = wb.Sheets[name]; if(!ws) return [];
  return XLSX.utils.sheet_to_json(ws, { defval:null, raw:true });
}
function planImport(wb){
  const orgs = new Map();           // `${type}|${key}` -> org row
  const warnings = [];
  const addOrg = (type, name, fields, source)=>{
    if(isPlaceholder(name)) return null;
    let key = nameKey(name); if(!key) return null;
    let id = type+'|'+key;
    if(orgs.has(id) && fields && fields.__fresh){ // same name appears twice in a sheet: keep both, told apart by city
      key = key + nameKey(fields.city||'x'); id = type+'|'+key;
    }
    if(!orgs.has(id)) orgs.set(id, { type, name:String(name).trim(), name_key:key, source, stats:{}, extra:{} });
    const o = orgs.get(id); if(fields){ delete fields.__fresh; Object.assign(o, fields); }
    return o;
  };
  const A = sheetRows(wb,'Auditors'), L = sheetRows(wb,'Lead managers'), C = sheetRows(wb,'Companies'), AC = sheetRows(wb,'Auditor by company');
  if(!C.length) throw new Error('This file has no "Companies" sheet — is it the right workbook?');
  A.forEach(r=>{ if(!r['Audit firm'] || /\(joint\)/i.test(String(r['Audit firm']))) return;   // joint-audit rows are split onto the individual firms below
    addOrg('Auditor', r['Audit firm'], { __fresh:true, city:txt(r['City']), state:txt(r['State']), frn:txt(r['FRN']), firm_type:txt(r['Firm type']), network:txt(r['Network']),
      stats:{ companies_audited:num(r['Companies audited']), listed:num(r['Listed']), active_approved:num(r['Active (approved)']), active_sebi_review:num(r['Active (under SEBI review)']),
              private:num(r['Private (unlisted)']), lapsed:num(r['Lapsed']), withdrawn:num(r['Withdrawn']) } }, 'excel'); });
  L.forEach(r=>{ if(!r['Lead manager']) return;
    addOrg('Lead Manager', r['Lead manager'], { __fresh:true, depth:txt(r['Depth']), firm_type:txt(r['Type']), parent:txt(r['Parent / group']), reg_no:txt(r['SEBI reg. no.']), hq:txt(r['HQ']),
      notable:txt(r['Notable deals']), assessment:txt(r['Assessment']) }, 'excel'); });
  const companies = new Map();
  C.forEach(r=>{ if(!r['Company']) return; const key = nameKey(r['Company']); if(!key || companies.has(key)) return;
    companies.set(key, { name:String(r['Company']).trim(), name_key:key, status:txt(r['Status']), sector:txt(r['Sector']), city:txt(r['Company city']), state:txt(r['Company state']),
      auditor_text:txt(r['Statutory auditor']), lead_managers_text:txt(r['Lead managers']), listing_date:txt(r['DRHP / listing date']), fy:txt(r['FY']),
      issue_size:num(r['Issue size (₹ Cr)']), revenue:num(r['Revenue (₹ Cr)']), ebitda:num(r['EBITDA (₹ Cr)']), ebitda_margin:num(r['EBITDA margin']), pat:num(r['PAT (₹ Cr)']),
      pat_margin:num(r['PAT margin']), net_worth:num(r['Net worth (₹ Cr)']), total_debt:num(r['Total debt (₹ Cr)']), debt_equity:num(r['Debt / equity (x)']),
      screen:txt(r['Screen']), promoters:txt(r['Promoters']), business:txt(r['Business']), source:'excel' }); });
  const links = new Map();   // `${orgId}|${coKey}|${role}`
  const stubs = new Set(), unmatchedCo = new Set();
  const splitAuditors = name => { const t = String(name||'').trim(); if(!t) return []; if(/\(joint\)/i.test(t)){
      // "A and B (joint)" is two firms, but "D A R P N and Company" is one firm whose name contains "and".
      const parts = t.replace(/\(joint\)/ig,'').split(/\s+and\s+/i).map(s=>s.trim()).filter(Boolean), out = [];
      parts.forEach(pt=>{ if(out.length && /^(company|co\.?|associates|partners|llp|co llp)$/i.test(pt)) out[out.length-1] += ' and '+pt; else out.push(pt); });
      return out; }
    return [t]; };
  const findOrg = (type, name, extra)=>{
    if(isPlaceholder(name)) return null;
    const key = nameKey(name); if(!key) return null;
    const alias = type==='Lead Manager' && LM_ALIASES[key] ? LM_ALIASES[key] : key;
    const hit = orgs.get(type+'|'+alias) || [...orgs.values()].find(o=>o.type===type && (o.name_key===alias || (o.name_key.startsWith(alias) && alias.length>=6)));
    if(hit) return hit;
    stubs.add(type+': '+String(name).trim());
    return addOrg(type, name, extra||{}, 'excel-link');
  };
  const addLink = (org, coKey, role, detail)=>{ if(!org||!companies.has(coKey)) return; const k = org.type+'|'+org.name_key+'|'+coKey+'|'+role;
    if(!links.has(k)) links.set(k, { org, coKey, role, detail }); else Object.assign(links.get(k).detail, detail); };
  AC.forEach(r=>{ const coKey = nameKey(r['Company']); if(!companies.has(coKey)){ if(r['Company']) unmatchedCo.add(String(r['Company'])); return; }
    const names = splitAuditors(r['Audit firm']);
    names.forEach(n=>addLink(findOrg('Auditor', n, { city:txt(r['City']), state:txt(r['State']), frn:txt(r['FRN']) }), coKey, 'auditor',
      { change:txt(r['Auditor change (3 yrs)']), partner:txt(r['Signing partner']), joint:names.length>1 })); });
  companies.forEach((c,coKey)=>{
    if(c.auditor_text && ![...links.values()].some(l=>l.coKey===coKey && l.role==='auditor')){
      const names = splitAuditors(c.auditor_text); names.forEach(n=>addLink(findOrg('Auditor', n), coKey, 'auditor', { joint:names.length>1, from:'companies sheet' })); }
    String(c.lead_managers_text||'').split(',').map(s=>s.trim()).filter(Boolean).forEach(n=>addLink(findOrg('Lead Manager', n), coKey, 'lead_manager', {}));
  });
  return { orgs:[...orgs.values()], companies:[...companies.values()], links:[...links.values()], stubs:[...stubs], unmatchedCo:[...unmatchedCo], warnings,
    counts:{ auditors:[...orgs.values()].filter(o=>o.type==='Auditor').length, lms:[...orgs.values()].filter(o=>o.type==='Lead Manager').length } };
}
async function chunked(table, rows, opts, sel){
  const out = [];
  for(let i=0;i<rows.length;i+=200){
    let q = _sb.from(table).upsert(rows.slice(i,i+200), opts);
    if(sel) q = q.select(sel);
    const { data, error } = await q; if(error) throw error;
    if(data) out.push(...data);
  }
  return out;
}
async function runImport(){
  const p = S.importState && S.importState.plan; if(!p || S.importState.running) return;
  S.importState.running = true; S.importState.log = ['Saving organisations…']; render();
  try{
    const orgRows = p.orgs.map(o=>({ type:o.type, name:o.name, name_key:o.name_key, city:o.city||null, state:o.state||null, frn:o.frn||null, reg_no:o.reg_no||null,
      firm_type:o.firm_type||null, network:o.network||null, parent:o.parent||null, hq:o.hq||null, depth:o.depth||null, notable:o.notable||null, assessment:o.assessment||null,
      stats:o.stats||{}, source:o.source||'excel' }));
    // Organisations you added or edited by hand are left exactly as they are; the import only links to them.
    const protectedKeys = new Set(S.orgs.filter(o=>o.source==='manual' || (o.extra&&o.extra.edited)).map(o=>o.type+'|'+o.name_key));
    const savedOrgs = await chunked('nd_orgs', orgRows.filter(o=>!protectedKeys.has(o.type+'|'+o.name_key)), { onConflict:'type,name_key' }, 'id,type,name_key');
    S.orgs.filter(o=>protectedKeys.has(o.type+'|'+o.name_key)).forEach(o=>savedOrgs.push({ id:o.id, type:o.type, name_key:o.name_key }));
    S.importState.log.push(`Organisations saved: ${savedOrgs.length}`, 'Saving companies…'); render();
    const savedCo = await chunked('nd_companies', p.companies, { onConflict:'name_key' }, 'id,name_key');
    S.importState.log.push(`Companies saved: ${savedCo.length}`, 'Saving links…'); render();
    const oid = new Map(savedOrgs.map(o=>[o.type+'|'+o.name_key, o.id])), cid = new Map(savedCo.map(c=>[c.name_key, c.id]));
    const linkRows = p.links.map(l=>({ org_id:oid.get(l.org.type+'|'+l.org.name_key), company_id:cid.get(l.coKey), role:l.role, detail:l.detail||{} })).filter(l=>l.org_id&&l.company_id);
    await chunked('nd_links', linkRows, { onConflict:'org_id,company_id,role' });
    S.importState.log.push(`Links saved: ${linkRows.length}`, 'Done.');
    S.importState.done = true; S.importState.running = false;
    await load(true); S.sub = 'import'; render();
  }catch(e){
    console.warn('[network] import', e);
    S.importState.running = false; S.importState.error = (e && (e.message||e.details)) || 'Import failed';
    render();
  }
}
function renderImport(){
  const st = S.importState;
  const intro = `<div class="card" style="margin-bottom:14px"><h3>Import from Excel</h3>
    <div style="font-size:13px;line-height:1.6;color:var(--text-dim)">Choose your "Auditor-LMs List" workbook (sheets: Companies, Auditors, Auditor by company, Lead managers). You'll see a preview before anything is saved.
    Importing again is safe: existing entries are updated by name and nothing is deleted. Meeting notes and manual additions are never overwritten.</div>
    <div style="margin-top:12px"><input type="file" accept=".xlsx,.xls" onchange="NetworkDirectory.pickFile(this.files[0])"></div></div>`;
  if(!st) return intro;
  if(st.error) return intro+`<div class="card" style="color:var(--red-neg)">${esc(st.error)}</div>`;
  const p = st.plan;
  if(!p) return intro+'<div class="card" style="color:var(--text-dim)">Reading the file…</div>';
  const kvl = (l,v)=>`<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border)"><span>${l}</span><b>${v}</b></div>`;
  return intro+`<div class="card"><h3>${st.done?'Import finished':'Preview'}</h3>
    <div style="max-width:520px">${kvl('Auditors',p.counts.auditors)}${kvl('Lead managers',p.counts.lms)}${kvl('Companies',p.companies.length)}${kvl('Company ↔ auditor / lead manager links',p.links.length)}</div>
    ${p.stubs.length?`<div style="margin-top:10px;font-size:12px;color:var(--amber)">${p.stubs.length} names were not in the Auditors / Lead managers sheets and will be added as new entries (e.g. ${esc(p.stubs.slice(0,6).join('; '))}${p.stubs.length>6?'…':''}).</div>`:''}
    ${p.unmatchedCo.length?`<div style="margin-top:6px;font-size:12px;color:var(--amber)">${p.unmatchedCo.length} companies in "Auditor by company" are not in "Companies" and were skipped: ${esc(p.unmatchedCo.slice(0,5).join('; '))}</div>`:''}
    ${(st.log||[]).length?`<div style="margin-top:10px;font-size:12px;color:var(--text-dim)">${st.log.map(esc).join('<br>')}</div>`:''}
    ${st.done?'':`<div style="margin-top:14px"><button class="btn btn-primary" ${st.running?'disabled':''} onclick="NetworkDirectory.runImport()">${st.running?'Importing…':'Import now'}</button></div>`}
  </div>`;
}
function pickFile(file){
  if(!file) return;
  S.importState = { fileName:file.name };
  const fr = new FileReader();
  fr.onload = e=>{
    try{
      if(typeof XLSX==='undefined') throw new Error('Excel reader not available');
      const wb = XLSX.read(e.target.result, { type:'array' });
      S.importState.plan = planImport(wb);
    }catch(err){ S.importState.error = err.message||'Could not read this file'; }
    render();
  };
  fr.onerror = ()=>{ S.importState.error = 'Could not read this file'; render(); };
  fr.readAsArrayBuffer(file);
  render();
}

/* ---------------- Leads Pipeline link (read-only lookups; a new lead is created only by the normal Add Lead form) ---------------- */
const leadsReady = () => typeof state!=='undefined' && state && Array.isArray(state.leads);
function leadInfo(id){
  if(!leadsReady()) return { gone:false, company:'(Leads Pipeline loading…)', size:null, sector:'', stage:'' };
  const l = state.leads.find(x=>x.id===id);
  if(!l) return { gone:true };
  return { gone:false, company:l.company||'', size:num(l.size), sector:l.sector||'', stage:l.stage||'' };
}
function meetingOpps(m){
  const ds = (dealsByOrg.get(m.org_id)||[]).filter(d=>d.meeting_id===m.id);
  const list = ds.map(d=>{ const lk = d.lead_id ? leadInfo(d.lead_id) : null;
    return `<div style="font-size:12px;margin-top:4px">💼 Opportunity: ${lk && !lk.gone && d.lead_id ? `<a href="#" onclick="event.preventDefault();NetworkDirectory.openLead('${esc(d.lead_id)}')" style="color:var(--accent,#4ea1ff)"><b>${esc(lk.company)}</b> ↗</a> <span style="color:var(--text-dim)">· ${esc(lk.stage)}</span>` : `<b>${esc(d.company_name)}</b>`}</div>`; }).join('');
  return list + `<div style="margin-top:8px"><a href="#" style="font-size:12px" onclick="event.preventDefault();NetworkDirectory.openPicker('${m.id}')">⇄ Opportunity shared in this meeting</a></div>`;
}
function pickList(){
  const pk = S.picker; if(!pk) return '';
  if(!leadsReady()) return '<div style="color:var(--text-dim);font-size:13px">The Leads Pipeline is still loading. Close this and try again in a moment.</div>';
  const q = (pk.q||'').trim().toLowerCase();
  const linked = new Set((dealsByOrg.get(pk.orgId)||[]).map(d=>d.lead_id).filter(Boolean));
  let rows = state.leads.filter(l=>!q || [l.company,l.referredBy,l.sector,l.stage,l.primaryPerson].some(v=>String(v||'').toLowerCase().includes(q)));
  rows = rows.sort((a,b)=>String(a.company||'').localeCompare(String(b.company||'')));
  const shown = rows.slice(0,40);
  return (shown.map(l=>`<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border)">
      <div><b>${esc(l.company||'')}</b> <span style="font-size:11px;color:var(--text-dim)">· ${esc(l.stage||'')}${l.size?' · ₹'+esc(l.size)+' Cr':''}${l.referredBy?' · via '+esc(l.referredBy):''}</span></div>
      ${linked.has(l.id)?'<span style="font-size:12px;color:var(--text-dim)">already linked</span>':`<button class="btn btn-ghost btn-sm" onclick="NetworkDirectory.linkLead('${esc(l.id)}')">Link</button>`}</div>`).join('')
    || '<div style="color:var(--text-dim);font-size:13px;padding:8px 0">No lead matches. Add it as a new lead below.</div>')
    + (rows.length>40 ? `<div style="font-size:11px;color:var(--text-dim);padding-top:6px">Showing 40 of ${rows.length}; type to narrow.</div>` : '');
}
function renderPicker(){
  const pk = S.picker, o = orgById.get(pk.orgId); if(!o) return '';
  return `<div class="modal-bg open" style="z-index:1300" onclick="if(event.target===this)NetworkDirectory.closePicker()"><div class="modal" style="max-width:640px">
    <h2><span>Opportunity shared by ${esc(o.name)}</span><span class="x" onclick="NetworkDirectory.closePicker()">×</span></h2>
    <div style="font-size:12px;color:var(--text-dim);margin-bottom:8px">Pick a lead that already exists in the Leads Pipeline, or add a brand-new one. Linking doesn't change the lead.</div>
    <input id="ndPickQ" ${inp} placeholder="Search leads by company, arranger, sector or stage…" value="${esc(pk.q||'')}" oninput="NetworkDirectory.setPickQ(this.value)">
    <div id="ndPickList" style="max-height:300px;overflow-y:auto;margin:8px 0">${pickList()}</div>
    <div style="display:flex;gap:8px;margin-top:6px"><button class="btn btn-primary" onclick="NetworkDirectory.newLead()">+ Add as a new lead</button><button class="btn btn-ghost" onclick="NetworkDirectory.closePicker()">Cancel</button></div>
  </div></div>`;
}
async function insertLinkDeal(orgId, meetingId, lead){
  const m = meetingId ? S.meetings.find(x=>x.id===meetingId) : null;
  const row = { org_id:orgId, meeting_id:meetingId||null, lead_id:lead.id, company_name:lead.company||'(unnamed lead)', kind:'Sent to us', role:'Referrer',
    deal_date:(m&&m.meeting_date)||today(), size_cr:num(lead.size), sector:txt(lead.sector) };
  const { data, error } = await _sb.from('nd_deals').insert(row).select().single(); if(error) throw error;
  S.deals.push(data); index();
}
async function linkLead(leadId){
  const pk = S.picker; if(!pk) return;
  const lead = leadsReady() && state.leads.find(x=>x.id===leadId); if(!lead) return;
  if((dealsByOrg.get(pk.orgId)||[]).some(d=>d.lead_id===leadId)){ S.msg = 'That lead is already linked to this organisation.'; render(); return; }
  await guarded(async()=>{ await insertLinkDeal(pk.orgId, pk.meetingId, lead); S.picker = null; });
}
function newLead(){
  const pk = S.picker; if(!pk) return;
  if(typeof ndOpenNewLead!=='function'){ S.msg = 'The Leads Pipeline form is not available right now.'; render(); return; }
  const o = orgById.get(pk.orgId), m = pk.meetingId ? S.meetings.find(x=>x.id===pk.meetingId) : null;
  const note = `Shared by ${o.name}${m&&m.their_attendees?' ('+m.their_attendees+')':''}${m?' at the meeting on '+fmtDate(m.meeting_date):''}. Added from the Network Directory.`;
  const orgId = pk.orgId, meetingId = pk.meetingId;
  S.picker = null; goAway();
  ndOpenNewLead({ referredBy:o.name, leadDate:(m&&m.meeting_date)||today(), note }, async (id, lead)=>{
    try{ await insertLinkDeal(orgId, meetingId, lead||{ id, company:'' }); }
    catch(e){ console.warn('[network] link new lead', e); S.msg = 'The lead was saved, but linking it here failed. Use "Opportunity shared" to link it.'; }
    render();
  });
}
function openLead(id){
  if(typeof openLeadDetail!=='function' || !leadsReady() || !state.leads.some(x=>x.id===id)) return;
  goAway(); openLeadDetail(id);
}
// While a Leads Pipeline window is open on top, the directory windows step aside and come back when it closes.
let awayObserver = null;
function goAway(){
  S.away = true; render();
  const ids = ['leadModal','leadDetailModal'];
  if(awayObserver) awayObserver.disconnect();
  awayObserver = new MutationObserver(()=>{
    if(ids.some(i=>{ const e = document.getElementById(i); return e && e.classList.contains('open'); })) return;
    awayObserver.disconnect(); awayObserver = null; S.away = false; render();
  });
  ids.forEach(i=>{ const e = document.getElementById(i); if(e) awayObserver.observe(e, { attributes:true, attributeFilter:['class'] }); });
  setTimeout(()=>{ if(S.away && !ids.some(i=>{ const e = document.getElementById(i); return e && e.classList.contains('open'); })){ if(awayObserver){ awayObserver.disconnect(); awayObserver = null; } S.away = false; render(); } }, 1500);
}

/* ---------------- Meetings view (every meeting, newest first) ---------------- */
function renderMeetings(){
  const q = S.mtgQ.trim().toLowerCase(), td = today();
  let rows = S.meetings.filter(m=>orgById.has(m.org_id));
  if(S.mtgType) rows = rows.filter(m=>orgById.get(m.org_id).type===S.mtgType);
  if(S.mtgDue) rows = rows.filter(m=>m.follow_up_date && m.follow_up_date<=td);
  if(q) rows = rows.filter(m=>[orgById.get(m.org_id).name,m.their_attendees,m.our_attendees,m.notes,m.next_steps].some(v=>String(v||'').toLowerCase().includes(q)));
  rows = rows.slice().sort((a,b)=>String(b.meeting_date||'').localeCompare(String(a.meeting_date||'')));
  const types = Array.from(new Set(S.meetings.map(m=>orgById.get(m.org_id)&&orgById.get(m.org_id).type).filter(Boolean))).sort();
  const due = S.meetings.filter(m=>m.follow_up_date && m.follow_up_date<=td).length;
  const trs = rows.map(m=>{
    const o = orgById.get(m.org_id), open = !!S.mtgOpen[m.id], opps = (dealsByOrg.get(m.org_id)||[]).filter(d=>d.meeting_id===m.id);
    const prev = t => { const x = String(t||''); return x.length>110 ? x.slice(0,110)+'…' : x; };
    return `<tr style="cursor:pointer" onclick="NetworkDirectory.toggleMtg('${m.id}')"><td style="white-space:nowrap">${open?'▾':'▸'} ${fmtDate(m.meeting_date)}</td>
      <td><a href="#" onclick="event.preventDefault();event.stopPropagation();NetworkDirectory.openOrg('${o.id}')" style="color:var(--accent,#4ea1ff);text-decoration:none"><b>${esc(o.name)}</b></a><div style="font-size:11px;color:var(--text-dim)">${esc(o.type)}</div></td>
      <td style="font-size:12px">${esc(m.their_attendees||'—')}</td><td style="font-size:12px">${esc(m.our_attendees||'—')}</td>
      <td style="font-size:12px">${esc(prev(m.notes)||'—')}${opps.length?` <span title="Opportunity shared" style="color:var(--amber)">💼 ${opps.length}</span>`:''}</td>
      <td style="font-size:12px;white-space:nowrap;${m.follow_up_date&&m.follow_up_date<=td?'color:var(--amber);font-weight:600':''}">${m.follow_up_date?fmtDate(m.follow_up_date):'—'}</td></tr>
      ${open?`<tr><td colspan="6" style="background:rgba(255,255,255,.03)"><div style="padding:8px 4px;white-space:pre-wrap;font-size:13px">${m.notes?esc(m.notes):'<span style="color:var(--text-dim)">No notes.</span>'}${m.next_steps?`\n\n<span style="color:var(--text-dim)">Next steps:</span> ${esc(m.next_steps)}`:''}</div>
        ${opps.map(d=>{ const lk = d.lead_id?leadInfo(d.lead_id):null; return `<div style="font-size:12px;padding:2px 4px">💼 ${lk&&!lk.gone?`<a href="#" onclick="event.preventDefault();NetworkDirectory.openLead('${esc(d.lead_id)}')" style="color:var(--accent,#4ea1ff)"><b>${esc(lk.company)}</b> ↗</a> · ${esc(lk.stage)}`:`<b>${esc(d.company_name)}</b>`}</div>`; }).join('')}
        <div style="padding:6px 4px"><a href="#" onclick="event.preventDefault();NetworkDirectory.openOrg('${o.id}')">Open ${esc(o.name)} profile →</a></div></td></tr>`:''}`;
  }).join('');
  return `<div class="toolbar"><input class="grow" placeholder="Search notes, person met, Spark attendee or organisation…" value="${esc(S.mtgQ)}" oninput="NetworkDirectory.setMtgQ(this.value)">
      <select onchange="NetworkDirectory.setCF('mtgType',this.value)">${selectOpts(types,S.mtgType,'All types')}</select>
      <button class="btn ${S.mtgDue?'btn-primary':'btn-ghost'} btn-sm" onclick="NetworkDirectory.toggleMtgDue()">⏰ Follow-ups due ${due}</button></div>
    <div class="table-wrap"><table><thead><tr><th>Date</th><th>Organisation</th><th>Person met</th><th>Who from Spark</th><th>Notes</th><th>Follow up</th></tr></thead><tbody>${trs||'<tr><td colspan="6" class="empty">No meetings logged yet. Log one from an organisation\'s profile.</td></tr>'}</tbody></table></div>
    <div style="font-size:11px;color:var(--text-dim);margin-top:8px">${rows.length} meeting${rows.length===1?'':'s'}. Click a row to read the full notes; click the organisation to open its profile.</div>`;
}

/* ---------------- edits (organisations, meetings, contacts) ---------------- */
const $v = id => { const e = document.getElementById(id); return e ? e.value.trim() : ''; };
async function guarded(fn){
  if(S.busy) return; S.busy = true;
  try{ await fn(); }
  catch(e){ console.warn('[network] save', e); S.msg = 'Could not save: '+((e && (e.message||e.details)) || 'unknown error')+'. Nothing was lost; please try again.'; }
  finally{ S.busy = false; render(); }
}
async function setMet(id, checked){
  const o = orgById.get(id); if(!o) return;
  if(!checked && (mtgByOrg.get(id)||[]).length){ S.msg = 'Cannot untick "Met" while meetings are logged for this organisation. Delete the meetings first if they were added by mistake.'; render(); return; }
  const prev = o.met; o.met = checked; render();
  const { error } = await _sb.from('nd_orgs').update({ met:checked }).eq('id', id);
  if(error){ o.met = prev; S.msg = 'Could not save: '+error.message; render(); }
}
async function saveOrg(){
  const name = $v('aoName'); if(!name){ S.msg = 'Please enter a name.'; render(); return; }
  const editing = typeof S.addOrg==='string' ? orgById.get(S.addOrg) : null;
  const type = $v('aoType') || 'Other', key = nameKey(name);
  const dup = S.orgs.find(o=>o.type===type && o.name_key===key && (!editing || o.id!==editing.id));
  if(dup){ S.addOrg = false; S.open = dup.id; S.msg = `"${dup.name}" is already in the directory as ${dup.type}, so I opened it instead.`; render(); return; }
  await guarded(async()=>{
    const row = { type, name, name_key:key, city:txt($v('aoCity')), state:txt($v('aoState')), parent:txt($v('aoParent')), network:txt($v('aoNetwork')), firm_type:txt($v('aoFirm')),
      hq:txt($v('aoHq')), notable:txt($v('aoNotable')), assessment:txt($v('aoAssess')) };
    if(editing){
      row.extra = { ...(editing.extra||{}), about:txt($v('aoNotes')), edited:true };   // "edited" keeps a later Excel re-import from overwriting these details
      const { data, error } = await _sb.from('nd_orgs').update(row).eq('id', editing.id).select().single(); if(error) throw error;
      S.orgs = S.orgs.map(o=>o.id===editing.id ? data : o); index(); S.addOrg = false;
    }else{
      row.extra = { about:txt($v('aoNotes')) }; row.source = 'manual';
      const { data, error } = await _sb.from('nd_orgs').insert(row).select().single(); if(error) throw error;
      S.orgs.push(data); index(); S.addOrg = false; S.open = data.id; S.type = 'All'; S.q = '';
      const person = txt($v('aoPerson')), spark = txt($v('aoUs')), metDate = $v('aoMetDate');
      if(person || spark || metDate){                                   // first meeting, logged together with the organisation
        try{
          const { data:m, error:me } = await _sb.from('nd_meetings').insert({ org_id:data.id, meeting_date:metDate||today(), their_attendees:person, our_attendees:spark }).select().single(); if(me) throw me;
          S.meetings.push(m); index(); await ensureMet(data.id);
        }catch(e){ console.warn('[network] first meeting', e); S.msg = 'The organisation was added, but the meeting could not be saved. Please log it from the profile.'; }
      }
    }
  });
}
async function saveDeal(){
  const f = S.form; if(!f) return;
  const row = { org_id:f.orgId, company_name:$v('dfCo'), kind:$v('dfKind')||'Done by them', role:txt($v('dfRole')), deal_date:$v('dfDate')||null, size_cr:num($v('dfSize')), sector:txt($v('dfSector')), status:txt($v('dfStatus')), notes:txt($v('dfNotes')) };
  if(!row.company_name){ S.msg = 'Please enter the company or deal name.'; render(); return; }
  if($v('dfSize') && row.size_cr===null){ S.msg = 'Size should be a number in ₹ Cr.'; render(); return; }
  await guarded(async()=>{
    if(f.id){
      const { data, error } = await _sb.from('nd_deals').update(row).eq('id', f.id).select().single(); if(error) throw error;
      S.deals = S.deals.map(d=>d.id===f.id ? data : d);
    }else{
      const { data, error } = await _sb.from('nd_deals').insert(row).select().single(); if(error) throw error;
      S.deals.push(data);
    }
    index(); S.form = null;
  });
}
async function deleteDeal(id){
  if(!confirm('Delete this deal?')) return;
  await guarded(async()=>{
    const { error } = await _sb.from('nd_deals').update({ deleted_at:new Date().toISOString() }).eq('id', id); if(error) throw error;
    S.deals = S.deals.filter(d=>d.id!==id); index();
  });
}
async function ensureMet(orgId){
  const o = orgById.get(orgId); if(!o || o.met) return;
  const { error } = await _sb.from('nd_orgs').update({ met:true }).eq('id', orgId); if(error) throw error; o.met = true;
}
async function saveMeeting(){
  const f = S.form; if(!f) return;
  const row = { org_id:f.orgId, meeting_date:$v('mfDate')||null, follow_up_date:$v('mfFollow')||null, our_attendees:txt($v('mfUs')), their_attendees:txt($v('mfThem')), notes:txt($v('mfNotes')), next_steps:txt($v('mfNext')) };
  if(!row.meeting_date){ S.msg = 'Please pick the meeting date.'; render(); return; }
  const wantsOpp = !!(document.getElementById('mfOpp') && document.getElementById('mfOpp').checked); let lastSaved = f.id;
  await guarded(async()=>{
    if(f.id){
      const { data, error } = await _sb.from('nd_meetings').update(row).eq('id', f.id).select().single(); if(error) throw error;
      S.meetings = S.meetings.map(m=>m.id===f.id ? data : m);
    }else{
      const { data, error } = await _sb.from('nd_meetings').insert(row).select().single(); if(error) throw error;
      S.meetings.push(data); lastSaved = data.id;
    }
    index(); await ensureMet(f.orgId); S.form = null;
    if(wantsOpp) S.picker = { orgId:f.orgId, meetingId:lastSaved, q:'' };
  });
}
async function deleteMeeting(id){
  if(!confirm('Delete this meeting note?')) return;
  await guarded(async()=>{
    const { error } = await _sb.from('nd_meetings').update({ deleted_at:new Date().toISOString() }).eq('id', id); if(error) throw error;
    S.meetings = S.meetings.filter(m=>m.id!==id); index();
  });
}
async function saveContact(){
  const f = S.form; if(!f) return;
  const row = { org_id:f.orgId, name:$v('cfName'), role:txt($v('cfRole')), email:txt($v('cfEmail')), phone:txt($v('cfPhone')), notes:txt($v('cfNotes')) };
  if(!row.name){ S.msg = 'Please enter the contact\'s name.'; render(); return; }
  await guarded(async()=>{
    if(f.id){
      const { data, error } = await _sb.from('nd_contacts').update(row).eq('id', f.id).select().single(); if(error) throw error;
      S.contacts = S.contacts.map(c=>c.id===f.id ? data : c);
    }else{
      const { data, error } = await _sb.from('nd_contacts').insert(row).select().single(); if(error) throw error;
      S.contacts.push(data);
    }
    index(); S.form = null;
  });
}
async function deleteContact(id){
  if(!confirm('Remove this contact?')) return;
  await guarded(async()=>{
    const { error } = await _sb.from('nd_contacts').update({ deleted_at:new Date().toISOString() }).eq('id', id); if(error) throw error;
    S.contacts = S.contacts.filter(c=>c.id!==id); index();
  });
}

/* ---------------- public API ---------------- */
window.NetworkDirectory = {
  open(){ root = document.getElementById('ndRoot'); render(); load(S.loaded); startPolling(); },   // re-opening the tab refreshes quietly
  reload(){ load(true); },
  setSub(k){ S.sub = k; render(); },
  setType(t){ S.type = t; render(); },
  setQ(v){ S.q = v; render(); const i = root.querySelector('input.grow'); if(i){ i.focus(); i.setSelectionRange(v.length,v.length); } },
  setCQ(v){ S.cq = v; render(); const i = root.querySelector('input.grow'); if(i){ i.focus(); i.setSelectionRange(v.length,v.length); } },
  setCF(k,v){ S[k] = v; if(k==='fState') S.fCity = ''; if(k==='cState') S.cCity = ''; render(); },
  sortDir(k){ S.sort = S.sort.key===k ? { key:k, dir:S.sort.dir==='asc'?'desc':'asc' } : { key:k, dir:(k==='companies'?'desc':'asc') }; render(); },
  sortCo(k){ S.cSort = S.cSort.key===k ? { key:k, dir:S.cSort.dir==='asc'?'desc':'asc' } : { key:k, dir:'asc' }; render(); },
  openOrg(id){ S.open = id; S.form = null; render(); }, closeOrg(){ S.open = null; S.form = null; render(); },
  clearMsg(){ S.msg = ''; render(); },
  toggleMetOnly(){ S.metOnly = !S.metOnly; render(); },
  showAdd(){ S.addOrg = true; render(); }, hideAdd(){ S.addOrg = false; render(); },
  setMet, saveOrg, saveDeal, deleteDeal, editOrg(id){ S.addOrg = id; render(); },
  setMtgQ(v){ S.mtgQ = v; render(); const i = root.querySelector('input.grow'); if(i){ i.focus(); i.setSelectionRange(v.length,v.length); } },
  toggleMtg(id){ S.mtgOpen[id] = !S.mtgOpen[id]; render(); }, toggleMtgDue(){ S.mtgDue = !S.mtgDue; render(); },
  openPicker(mid){ S.picker = { orgId:S.open, meetingId:mid||null, q:'' }; render(); }, closePicker(){ S.picker = null; render(); },
  setPickQ(v){ if(S.picker){ S.picker.q = v; const l = document.getElementById('ndPickList'); if(l) l.innerHTML = pickList(); } },
  linkLead, newLead, openLead,
  newDeal(){ S.form = { kind:'deal', orgId:S.open, id:null }; render(); }, editDeal(id){ S.form = { kind:'deal', orgId:S.open, id }; render(); }, newMeeting(){ S.form = { kind:'meeting', orgId:S.open, id:null }; render(); }, editMeeting(id){ S.form = { kind:'meeting', orgId:S.open, id }; render(); },
  newContact(){ S.form = { kind:'contact', orgId:S.open, id:null }; render(); }, editContact(id){ S.form = { kind:'contact', orgId:S.open, id }; render(); },
  cancelForm(){ S.form = null; render(); }, saveMeeting, saveContact, deleteMeeting, deleteContact,
  openCo(id){ S.openCompany = id; render(); }, closeCo(){ S.openCompany = null; render(); },
  pickFile, runImport,
  _plan: planImport, _state: S,
};
})();
