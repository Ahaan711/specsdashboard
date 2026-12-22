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
};
let root = null;

const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => { if(v===null||v===undefined||v==='') return null; const x = parseFloat(String(v).replace(/,/g,'')); return isFinite(x) ? x : null; };
const fmtN = (v, d=2) => v===null||v===undefined ? '—' : new Intl.NumberFormat('en-IN',{maximumFractionDigits:d}).format(v);
const pct = v => v===null||v===undefined ? '—' : (Math.round(v*1000)/10)+'%';
const txt = v => { const t = String(v==null?'':v).trim(); return t || null; };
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
  S.loading = true; S.error = ''; render();
  try{
    if(typeof _sb==='undefined' || !_sb) throw new Error('Cloud connection is not available');
    const [orgs, companies, links] = await Promise.all([
      fetchAll('nd_orgs','*', q=>q.is('deleted_at',null).order('name')),
      fetchAll('nd_companies','*', q=>q.is('deleted_at',null).order('name')),
      fetchAll('nd_links','id,org_id,company_id,role,detail', q=>q.order('id')),
    ]);
    S.orgs = orgs; S.companies = companies; S.links = links; S.loaded = true;
    index();
  }catch(e){ console.warn('[network] load', e); S.error = (e && e.message) || 'Could not load the directory'; }
  finally{ S.loading = false; render(); }
}
let orgById = new Map(), coById = new Map(), linksByOrg = new Map(), linksByCo = new Map();
function index(){
  orgById = new Map(S.orgs.map(o=>[o.id,o])); coById = new Map(S.companies.map(c=>[c.id,c]));
  linksByOrg = new Map(); linksByCo = new Map();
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
  else body = S.sub==='co' ? renderCompanies() : renderDirectory();
  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:14px">
      <div><h1 class="page-title">Network Directory</h1>
      <div class="page-sub">Auditors, lead managers and finance companies: who they are and who they work with</div></div>
      <div style="display:flex;gap:8px">${subBtn('dir','Directory')}${subBtn('co','Companies')}${subBtn('import','⇧ Import Excel')}</div>
    </div>${body}${S.open?renderOrgModal():''}${S.openCompany?renderCompanyModal():''}`;
}
function emptyState(){
  return `<div class="card" style="text-align:center;padding:40px">
    <div style="font-size:16px;font-weight:600;margin-bottom:6px">The directory is empty</div>
    <div style="color:var(--text-dim);margin-bottom:14px">Import your Auditors / Lead Managers Excel to get started.</div>
    <button class="btn btn-primary" onclick="NetworkDirectory.setSub('import')">⇧ Import Excel</button></div>`;
}

/* Directory */
function orgRows(){
  const counts = o => (linksByOrg.get(o.id)||[]).length;
  let rows = S.orgs.filter(o=>S.type==='All' || o.type===S.type);
  const q = S.q.trim().toLowerCase();
  if(q) rows = rows.filter(o=>[o.name,o.city,o.state,o.network,o.parent,o.firm_type,o.frn,o.reg_no].some(v=>String(v||'').toLowerCase().includes(q))
    || (linksByOrg.get(o.id)||[]).some(l=>(coById.get(l.company_id)?.name||'').toLowerCase().includes(q)));
  return sortRows(rows, S.sort, (o,k)=> k==='companies' ? counts(o) : k==='group' ? (o.network||o.parent||'') : o[k]);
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
      <td class="num"><b>${n||'—'}</b></td></tr>`;}).join('');
  return `<div class="toolbar"><input class="grow" placeholder="Search name, city, group, FRN or a company they work with…" value="${esc(S.q)}" oninput="NetworkDirectory.setQ(this.value)">${chips}</div>
    <div class="table-wrap"><table><thead><tr>
      ${th('Name','name',S.sort,'sortDir')}${th('Type','type',S.sort,'sortDir')}${th('City','city',S.sort,'sortDir')}${th('Group / network','group',S.sort,'sortDir')}${th('Companies','companies',S.sort,'sortDir',true)}
    </tr></thead><tbody>${tr || '<tr><td colspan="5" class="empty">No matches.</td></tr>'}</tbody></table></div>
    <div style="font-size:11px;color:var(--text-dim);margin-top:8px">${rows.length} of ${S.orgs.length} organisations. "Companies" is how many companies in the Companies sheet they audit or lead-manage. Click a row for the full profile.</div>`;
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
function renderOrgModal(){
  const o = orgById.get(S.open); if(!o) return '';
  const ls = linksByOrg.get(o.id)||[];
  const byRole = role => ls.filter(l=>l.role===role).map(l=>({l,c:coById.get(l.company_id)})).filter(x=>x.c).sort((a,b)=>a.c.name.localeCompare(b.c.name));
  const st = o.stats||{};
  const statLine = Object.keys(st).length ? [['Companies audited',st.companies_audited],['Listed',st.listed],['Active (approved)',st.active_approved],['Active (under SEBI review)',st.active_sebi_review],['Private',st.private],['Lapsed',st.lapsed],['Withdrawn',st.withdrawn]].filter(x=>x[1]!==undefined&&x[1]!==null&&x[1]!=='').map(x=>`${x[0]}: ${x[1]}`).join('  ·  ') : '';
  const table = (role,title)=>{
    const items = byRole(role); if(!items.length) return '';
    return `<h3 style="margin:16px 0 6px;font-size:13px;color:var(--text-dim);text-transform:uppercase;letter-spacing:.5px">${title} (${items.length})</h3>
      <div class="table-wrap" style="max-height:280px;overflow-y:auto"><table><thead><tr><th>Company</th><th>Status</th><th>Sector</th><th class="num">Revenue ₹Cr</th><th class="num">EBITDA ₹Cr</th><th class="num">D/E</th><th>Screen</th>${role==='auditor'?'<th>Auditor change / partner</th>':''}</tr></thead><tbody>
      ${items.map(({l,c})=>`<tr style="cursor:pointer" onclick="NetworkDirectory.openCo('${c.id}')"><td><b>${esc(c.name)}</b></td><td>${esc(c.status||'—')}</td><td>${esc(c.sector||'—')}</td>
        <td class="num">${fmtN(c.revenue)}</td><td class="num">${fmtN(c.ebitda)}</td><td class="num">${fmtN(c.debt_equity)}</td><td>${screenBadge(c.screen)}</td>
        ${role==='auditor'?`<td style="font-size:11px;color:var(--text-dim)">${esc([l.detail&&l.detail.change, l.detail&&l.detail.partner&&('Partner: '+l.detail.partner), l.detail&&l.detail.joint&&'Joint audit'].filter(Boolean).join(' · ')||'—')}</td>`:''}</tr>`).join('')}
      </tbody></table></div>`;
  };
  return `<div class="modal-bg open" onclick="if(event.target===this)NetworkDirectory.closeOrg()"><div class="modal" style="max-width:980px">
    <h2><span>${esc(o.name)} <span style="font-size:12px;font-weight:400;color:var(--text-dim)">· ${esc(o.type)}</span></span><span class="x" onclick="NetworkDirectory.closeOrg()">×</span></h2>
    <div>${kv('City / state',[o.city,o.state].filter(Boolean).join(', '))}${kv('Firm type',o.firm_type)}${kv('Network',o.network)}${kv('Parent / group',o.parent)}${kv('FRN',o.frn)}${kv('SEBI reg. no.',o.reg_no)}${kv('HQ / address',o.hq)}${kv('Depth of data',o.depth)}${kv('Notable deals',o.notable)}${kv('Assessment',o.assessment)}${kv('Audit counts',statLine)}</div>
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
    const savedOrgs = await chunked('nd_orgs', orgRows, { onConflict:'type,name_key' }, 'id,type,name_key');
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

/* ---------------- public API ---------------- */
window.NetworkDirectory = {
  open(){ root = document.getElementById('ndRoot'); render(); load(false); },
  reload(){ load(true); },
  setSub(k){ S.sub = k; render(); },
  setType(t){ S.type = t; render(); },
  setQ(v){ S.q = v; render(); const i = root.querySelector('input.grow'); if(i){ i.focus(); i.setSelectionRange(v.length,v.length); } },
  setCQ(v){ S.cq = v; render(); const i = root.querySelector('input.grow'); if(i){ i.focus(); i.setSelectionRange(v.length,v.length); } },
  setCF(k,v){ S[k] = v; render(); },
  sortDir(k){ S.sort = S.sort.key===k ? { key:k, dir:S.sort.dir==='asc'?'desc':'asc' } : { key:k, dir:(k==='companies'?'desc':'asc') }; render(); },
  sortCo(k){ S.cSort = S.cSort.key===k ? { key:k, dir:S.cSort.dir==='asc'?'desc':'asc' } : { key:k, dir:'asc' }; render(); },
  openOrg(id){ S.open = id; render(); }, closeOrg(){ S.open = null; render(); },
  openCo(id){ S.openCompany = id; render(); }, closeCo(){ S.openCompany = null; render(); },
  pickFile, runImport,
  _plan: planImport, _state: S,
};
})();
