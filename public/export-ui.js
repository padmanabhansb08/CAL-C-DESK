/* Exports. "Export" always means the view on screen (teams, players or a graph) as PNG, PDF or CSV.
   Scoreboard artwork is a separate, clearly named option for team standings. */
const LABELS_KEY='ffk-export-labels-v1',LAST_LABELS_KEY='ffk-export-last-labels-v1';
function savedLabels(match){try{return JSON.parse(localStorage.getItem(LABELS_KEY)||'{}')[match.id]||match.posterOptions||{};}catch{return match.posterOptions||{};}}
// Saved per match in this browser, whichever download button is used.
function rememberLabels(match,labels){try{const all=JSON.parse(localStorage.getItem(LABELS_KEY)||'{}');all[match.id]=labels;localStorage.setItem(LABELS_KEY,JSON.stringify(all));localStorage.setItem(LAST_LABELS_KEY,JSON.stringify({week:labels.week,highlight:labels.highlight}));}catch{}}
function posterRows(match){return teamRowsFor(match).slice(0,12).map(r=>{const s=score(r);return {name:r.teamName,place:s.placement,kills:s.kills,total:s.total,wins:match.isOverall?r.wins:r.placement===1?1:0,matches:match.isOverall?r.matches:undefined,rank:r.rank};});}
function teamRowsFor(match){return window.resultTeamRows?resultTeamRows(match):rankedRows(match);}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
function shareAction(blob,name){
  try{const file=new File([blob],name,{type:blob.type||'application/octet-stream'});
    if(!navigator.canShare?.({files:[file]})||!matchMedia('(pointer: coarse)').matches)return [];
    return [{label:'Share',run:()=>navigator.share({files:[file],title:name}).catch(e=>{if(e.name!=='AbortError')toast('Could not share: '+e.message,'error');})}];}catch{return [];}
}
function downloadCanvas(canvas,name,format){if(format==='pdf'){const blob=scoreboardPDF(canvas);downloadBlob(blob,name+'.pdf');return blob;}canvas.toBlob(blob=>{if(!blob)return;downloadBlob(blob,name+'.png');const share=shareAction(blob,name+'.png');if(share.length)toast('Downloaded '+name+'.png','success',share);},'image/png');}
// File names say what and when: event, scope and the match date, so a folder of downloads sorts itself.
function exportStem(match){const day=IST_DAY.format(new Date(match.created||Date.now()));return day+'-'+(match.isOverall?'overall':String(state.matches.indexOf(match)+1).padStart(2,'0')+'-'+fileStem(match)).replace(/-+/g,'-');}

let posterRevision=0;
function posterOptions(){const f=$('#poster-form');return {date:f.date.value?f.date.value.slice(8,10)+'/'+f.date.value.slice(5,7)+'/'+f.date.value.slice(2,4):'',week:f.week.value.trim(),match:f.match.value.trim(),highlight:Number(f.highlight.value)};}
async function updatePoster(){const revision=++posterRevision,buttons=['#poster-download','#poster-pdf'].map(s=>$(s));buttons.forEach(b=>b.disabled=true);const m=resultMatch();try{const offscreen=document.createElement('canvas');const options=posterOptions();if(m.isOverall)options.note=(m.rows.length>12?'TOP 12 OF '+m.rows.length+' TEAMS / ':'')+'OVERALL / '+m.matchCount+' MATCHES / INCLUDES HOST ADJUSTMENTS';await WarScoreboard.render(offscreen,posterRows(m),options);if(revision!==posterRevision||!$('#poster-canvas'))return;const visible=$('#poster-canvas');visible.width=offscreen.width;visible.height=offscreen.height;visible.getContext('2d').drawImage(offscreen,0,0);buttons.forEach(b=>b.disabled=false);$('#poster-error').textContent='';}catch(e){if($('#poster-error'))$('#poster-error').textContent='Could not generate graphic: '+e.message;}}
function openPoster(scope){
  const m=resultMatch();if(!m)return toast('Save a verified match before creating the scoreboard.','error');
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(m.created)),opts=savedLabels(m);
  modal(`<div class="panel-head"><h2>${m.isOverall?'Overall scoreboard artwork':'Scoreboard artwork'}</h2><button type="button" onclick="openExportChooser()">Back</button></div><p>${m.isOverall?'Overall totals across all '+m.matchCount+' saved matches. '+(m.rows.length>12?'The artwork has room for the top 12 of '+m.rows.length+' teams. Use “Full table” in Export for every team. ':''):'Team standings for this match on the scoreboard artwork. '}PLACE = placement points. KILLS = kill points. TOTAL includes host adjustments.</p>
    <form id="poster-form" class="form-grid"><label>Event date<input name="date" type="date" required value="${esc(opts.isoDate||date)}"></label><label>Week label<input name="week" value="${esc(opts.week??lastLabels()?.week??'01')}" maxlength="12"></label><label>Match label<input name="match" value="${esc(opts.match||(m.isOverall?'ALL':String(state.matches.indexOf(m)+1).padStart(2,'0')))}" maxlength="6"></label><label>Highlight the top<select name="highlight">${[0,4,6,12].map(n=>`<option value="${n}" ${(opts.highlight??lastLabels()?.highlight??6)===n?'selected':''}>${n===0?'None':'Top '+n}</option>`).join('')}</select></label></form>
    <div class="poster-preview"><canvas id="poster-canvas" aria-label="Live scoreboard artwork preview"></canvas></div><p id="poster-error" class="error" role="alert"></p>
    <div class="actions">${scope==='all'?`<button type="button" class="primary" id="poster-zip">Download all ${state.matches.length+1} tables · zip ↓</button>`:''}<button type="button" class="${scope==='all'?'':'primary'}" id="poster-download" disabled>Download PNG ↓</button><button type="button" id="poster-pdf" disabled>Download PDF ↓</button></div><p class="caption">${WarBrand.current.key==='ffk'?'2364':'1512'} × 1194 pixels · Labels are remembered for this match in this browser.</p>`,{wide:true,className:'brand-dialog'});
  $('#poster-form').oninput=updatePoster;$('#poster-form').onsubmit=e=>e.preventDefault();
  const keep=()=>rememberLabels(m,{...posterOptions(),isoDate:$('#poster-form').date.value});
  const download=format=>{downloadCanvas($('#poster-canvas'),exportStem(m)+'-points-table',format);keep();};
  $('#poster-download').onclick=()=>download('png');$('#poster-pdf').onclick=()=>download('pdf');
  const zip=$('#poster-zip');if(zip)zip.onclick=()=>{keep();closeModal();runQuickPoster('all');};
  updatePoster();
}
// ---- Quick points table: one tap, no form. The week and highlight come from the last time the form was used;
// the date and match number come from the match itself. The first time, the form opens so the week can be set.
const IST_DAY=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'});
function lastLabels(){try{return JSON.parse(localStorage.getItem(LAST_LABELS_KEY)||'null');}catch{return null;}}
function quickLabels(match){
  const saved=savedLabels(match),last=lastLabels(),week=saved.week??last?.week;if(week==null)return null;
  const iso=saved.isoDate||IST_DAY.format(new Date(match.created));
  return {date:iso.slice(8,10)+'/'+iso.slice(5,7)+'/'+iso.slice(2,4),week,match:saved.match||(match.isOverall?'ALL':String(state.matches.indexOf(match)+1).padStart(2,'0')),highlight:Number(saved.highlight??last?.highlight??6)};
}
async function posterBlobFor(match,labels){
  const canvas=document.createElement('canvas'),options={...labels};
  if(match.isOverall)options.note=(match.rows.length>12?'TOP 12 OF '+match.rows.length+' TEAMS / ':'')+'OVERALL / '+match.matchCount+' MATCHES / INCLUDES HOST ADJUSTMENTS';
  await WarScoreboard.render(canvas,posterRows(match),options);
  return new Promise((ok,no)=>canvas.toBlob(blob=>blob?ok(blob):no(Error('the picture could not be made')),'image/png'));
}
async function runQuickPoster(scope){
  const overall=WarOverall.aggregate(state),targets=scope==='all'?[overall,...state.matches]:scope==='overall'?[overall]:[resultMatch()];
  if(!targets[0])return;
  if(targets.some(t=>!quickLabels(t))){toast('Set the week label once. The next tables use it.');return openPoster(scope);}
  const buttons=[...document.querySelectorAll('[data-quick-table]')];buttons.forEach(b=>b.disabled=true);
  try{
    const files=[];
    for(let i=0;i<targets.length;i++){
      const match=targets[i];if(targets.length>1)toast('Making table '+(i+1)+' of '+targets.length+'…');
      files.push({name:(match.isOverall?'00-overall':String(state.matches.indexOf(match)+1).padStart(2,'0')+'-'+fileStem(match))+'-points-table.png',blob:await posterBlobFor(match,quickLabels(match))});
    }
    const out=files.length===1?{blob:files[0].blob,name:exportStem(targets[0])+'-points-table.png'}:{blob:await WarZipMake.makeZip(files),name:IST_DAY.format(new Date(overall.created))+'-all-points-tables.zip'};
    downloadBlob(out.blob,out.name);
    toast(files.length===1?'Points table downloaded':files.length+' points tables downloaded in one zip','success',shareAction(out.blob,out.name));
  }catch(e){toast('Could not make the points table: '+e.message,'error');}
  finally{buttons.forEach(b=>{if(b.isConnected)b.disabled=false;});}
}
// Kill graph artwork. Its matches: this match, a set on one day (the poster's "SET B · DAY 2"), a whole set, or all.
const KILL_LABELS_KEY='ffk-killgraph-labels-v1';
function killScopes(current){
  const day=m=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(m.created)),nice=d=>d.slice(8,10)+'/'+d.slice(5,7),scopes=[];
  if(current&&!current.isOverall)scopes.push({id:'match',label:'This match · '+current.name,matches:[current],stage:current.stage,map:current.map});
  const sets=[...new Set(state.matches.map(m=>m.stage).filter(Boolean))].sort();
  sets.forEach(set=>{const inSet=state.matches.filter(m=>m.stage===set),days=[...new Set(inSet.map(day))].sort();
    days.forEach(d=>{const ms=inSet.filter(m=>day(m)===d);scopes.push({id:'day:'+set+':'+d,label:`Set ${set} on ${nice(d)} · ${ms.length} match${ms.length===1?'':'es'}`,matches:ms,stage:set,date:d});});
    if(days.length>1)scopes.push({id:'set:'+set,label:`Set ${set}, all days · ${inSet.length} matches`,matches:inSet,stage:set});});
  scopes.push({id:'all',label:'All saved matches · '+state.matches.length,matches:state.matches});
  scopes.forEach(s=>{const maps=[...new Set(s.matches.map(m=>m.map).filter(Boolean))];s.map=s.map||(maps.length===1?maps[0]:'');});
  const preferred=current&&!current.isOverall&&current.stage?scopes.find(s=>s.id==='day:'+current.stage+':'+day(current)):null;
  return {scopes,preferred:preferred||scopes[0]};
}
let killRevision=0;
function openKillGraph(){
  const current=resultMatch(),{scopes,preferred}=killScopes(current);let saved={};try{saved=JSON.parse(localStorage.getItem(KILL_LABELS_KEY)||'{}');}catch{}
  const maps=['Bermuda','NexTerra','Purgatory','Kalahari','Solara','Alpine'];
  modal(`<div class="panel-head"><h2>Kill graph artwork</h2><button type="button" onclick="openExportChooser()">Back</button></div><p>Team kills on the kill graph. Teams stand in slot order; the top fragger is gold and crowned. Kills come only from saved results.</p>
    <form id="kill-form" class="form-grid"><label>Matches<select name="scope">${scopes.map(s=>`<option value="${esc(s.id)}" ${s===preferred?'selected':''}>${esc(s.label)}</option>`).join('')}</select></label>
    <label>Order<select name="order"><option value="slot" ${saved.order!=='kills'?'selected':''}>Slot order</option><option value="kills" ${saved.order==='kills'?'selected':''}>Most kills first</option></select></label>
    <label>Week<input name="week" maxlength="6" value="${esc(saved.week||'')}"></label><label>Season<input name="season" maxlength="6" value="${esc(saved.season||'')}"></label>
    <label>Set label<input name="set" maxlength="14"></label><label>Day label<input name="day" maxlength="14" value="${esc(saved.day||'')}" placeholder="DAY 2"></label>
    <label>Map<select name="map"><option value="">No map</option>${maps.map(m=>`<option>${m}</option>`).join('')}</select></label></form>
    <div class="poster-preview"><canvas id="kill-canvas" aria-label="Kill graph artwork preview"></canvas></div><p id="kill-error" class="error" role="alert"></p>
    <div class="actions"><button type="button" class="primary" id="kill-download" disabled>Download PNG ↓</button><button type="button" id="kill-pdf" disabled>Download PDF ↓</button></div><p class="caption">1920 × 1080 pixels · Week, season and day are remembered in this browser.</p>`,{wide:true,className:'brand-dialog'});
  const form=$('#kill-form'),scope=()=>scopes.find(s=>s.id===form.scope.value)||preferred;
  const fill=()=>{const s=scope();form.set.value=s.stage?'SET '+s.stage:'';const map=maps.find(m=>m.toLowerCase()===String(s.map||'').toLowerCase());form.map.value=map||'';};
  const draw=async()=>{const revision=++killRevision,buttons=['#kill-download','#kill-pdf'].map(s=>$(s));buttons.forEach(b=>b.disabled=true);
    try{const s=scope(),list=WarKillGraph.rows(state,s.matches,form.order.value);if(!list.length)throw Error('No saved results in these matches.');
      const off=document.createElement('canvas');await WarKillGraph.render(off,list,{week:form.week.value.trim(),season:form.season.value.trim(),set:form.set.value.trim().toUpperCase(),day:form.day.value.trim().toUpperCase(),map:form.map.value,order:form.order.value});
      if(revision!==killRevision||!$('#kill-canvas'))return;const view=$('#kill-canvas');view.width=off.width;view.height=off.height;view.getContext('2d').drawImage(off,0,0);buttons.forEach(b=>b.disabled=false);$('#kill-error').textContent='';
      try{localStorage.setItem(KILL_LABELS_KEY,JSON.stringify({week:form.week.value.trim(),season:form.season.value.trim(),day:form.day.value.trim(),order:form.order.value}));}catch{}}
    catch(e){if($('#kill-error'))$('#kill-error').textContent='Could not draw the kill graph: '+e.message;}};
  form.onsubmit=e=>e.preventDefault();form.oninput=e=>{if(e.target.name==='scope')fill();draw();};form.onchange=form.oninput;
  const stem=()=>{const s=scope();return 'kill-graph-'+(s.stage?'set-'+s.stage+'-':'')+(s.date||s.id.replace(/[^a-z0-9]/gi,'-'));};
  $('#kill-download').onclick=()=>downloadCanvas($('#kill-canvas'),stem(),'png');$('#kill-pdf').onclick=()=>downloadCanvas($('#kill-canvas'),stem(),'pdf');
  fill();draw();
}
function downloadPosterPDF(){const canvas=$('#poster-canvas');if(canvas?.width)downloadCanvas(canvas,fileStem(resultMatch())+'-scoreboard','pdf');}

// A plain, complete table image (every row), used for the full standings and the player leaderboard.
async function tableCanvas({title,subtitle,headers,rows,widths,align}){
  if(document.fonts)await document.fonts.ready;
  const scale=2,width=1200,rowH=38,top=118,height=top+rowH*(rows.length+1)+56,canvas=document.createElement('canvas');canvas.width=width*scale;canvas.height=height*scale;
  const ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.fillStyle='#0b0b0c';ctx.fillRect(0,0,width,height);
  ctx.fillStyle=WarBrand.current.accent;ctx.fillRect(40,36,8,52);ctx.fillStyle='#fff';ctx.textBaseline='middle';ctx.font='800 34px "Barlow Condensed", sans-serif';ctx.fillText(String(title).toUpperCase(),62,52);
  ctx.fillStyle='#b8b3b3';ctx.font='500 17px "DM Sans", sans-serif';ctx.fillText(subtitle,62,80);
  const total=widths.reduce((a,b)=>a+b,0),cols=[];let x=40;widths.forEach(w=>{const cw=w/total*(width-80);cols.push([x,cw]);x+=cw;});
  const cell=(text,[cx,cw],y,i,font,color)=>{ctx.save();ctx.beginPath();ctx.rect(cx,y,cw,rowH);ctx.clip();ctx.font=font;ctx.fillStyle=color;const pad=10,right=align?.[i]==='right',value=fitText(ctx,String(text),cw-pad*2);ctx.textAlign=right?'right':'left';ctx.fillText(value,right?cx+cw-pad:cx+pad,y+rowH/2);ctx.restore();};
  ctx.fillStyle=WarBrand.current.accentDark;ctx.fillRect(40,top,width-80,rowH);headers.forEach((h,i)=>cell(h,cols[i],top,i,'700 16px "Barlow Condensed", sans-serif','#fff'));
  rows.forEach((row,r)=>{const y=top+rowH*(r+1);ctx.fillStyle=r%2?'#151213':'#1c1819';ctx.fillRect(40,y,width-80,rowH);row.forEach((v,i)=>cell(v,cols[i],y,i,(i===row.length-1?'700':'500')+' 17px "DM Sans", sans-serif',i===row.length-1?'#ffcd2e':'#fff'));});
  ctx.fillStyle='#8f8a8a';ctx.font='500 13px "DM Sans", sans-serif';ctx.textAlign='left';ctx.fillText(WarBrand.current.top+' · '+new Date().toLocaleDateString('en-IN'),40,height-26);
  return canvas;
}
// Shrinks nothing; trims with an ellipsis so text never leaves its cell.
function fitText(ctx,text,max){if(ctx.measureText(text).width<=max)return text;let s=text;while(s.length>1&&ctx.measureText(s+'…').width>max)s=s.slice(0,-1);return s+'…';}
async function graphCanvas(){
  const svg=document.querySelector('#export-graph svg');if(!svg)throw Error('Open the graph first.');
  const clone=svg.cloneNode(true),box=svg.viewBox.baseVal,w=box.width||svg.clientWidth,h=box.height||svg.clientHeight;
  clone.setAttribute('xmlns','http://www.w3.org/2000/svg');clone.setAttribute('width',w);clone.setAttribute('height',h);clone.removeAttribute('style');
  clone.insertAdjacentHTML('afterbegin',`<rect x="0" y="0" width="${w}" height="${h}" fill="#0b0b0c"/><style>text{font-family:"DM Sans",Arial,sans-serif}</style>`);
  const image=new Image();image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(clone));await image.decode();
  const scale=2,canvas=document.createElement('canvas');canvas.width=w*scale;canvas.height=h*scale;const ctx=canvas.getContext('2d');ctx.scale(scale,scale);ctx.drawImage(image,0,0,w,h);return canvas;
}
async function viewCanvas(){
  const match=resultMatch(),overall=match.isOverall,subtitle=overall?`Overall · ${match.matchCount} saved matches · ${match.rows.length} teams`:`${match.map}${match.stage?' · Set '+match.stage:''} · ${new Date(match.created).toLocaleDateString('en-IN')}`;
  if(tab==='teams'){
    const rows=teamRowsFor(match);
    return tableCanvas({title:overall?'Overall points table':match.name,subtitle,headers:overall?['#','Team','Played','Wins','Kills','Place','Adj.','Points']:['#','Team','Finish','Kills','Place','Adj.','Points'],widths:overall?[6,34,9,9,9,9,9,11]:[6,40,10,10,10,10,12],align:overall?[0,0,'right','right','right','right','right','right']:[0,0,'right','right','right','right','right'],
      rows:rows.map(r=>{const s=score(r);return overall?[r.rank,r.teamName,r.matches,r.wins,s.kills,s.placement,s.adjustment,s.total]:[r.rank,r.teamName,'#'+r.placement,s.kills,s.placement,s.adjustment,s.total];})});
  }
  if(tab==='players'){const rows=resultPlayerRows(match);return tableCanvas({title:(overall?'Overall':match.name)+' · players',subtitle,headers:['#','Player','Team','Kills'],widths:[6,40,40,14],align:[0,0,0,'right'],rows:rows.map(p=>[p.rank,p.name+(p.isSubstitute?' (sub)':''),p.teamName,p.kills])});}
  return graphCanvas();
}
async function exportView(format){
  const match=resultMatch(),button=document.activeElement;if(button?.tagName==='BUTTON')button.disabled=true;
  try{const canvas=await viewCanvas();downloadCanvas(canvas,fileStem(match)+'-'+tab,format);toast(viewLabel(tab)+' downloaded as '+format.toUpperCase());}
  catch(e){toast('Could not export this view: '+e.message,'error');}
  finally{if(button?.isConnected)button.disabled=false;}
}
function openExportChooser(){
  const match=resultMatch();if(!match)return;const view=viewLabel(tab),teams=tab==='teams';
  const custom=WarTemplates.list(),usage=WarTemplates.usage();
  modal(`<div class="panel-head"><div><span class="caption">${esc(match.isOverall?'Overall points table':match.name)}</span><h2>Export ${esc(view.toLowerCase())}</h2></div><button type="button" onclick="closeModal()">Close</button></div>
    <section class="export-data export-view"><div><strong>${esc(view)}${teams&&match.isOverall?` · all ${match.rows.length} teams`:''}</strong><p>Exactly what is on screen${tab==='players'?', every player':teams?', every team':''}.</p></div><div class="actions"><button type="button" class="primary" data-export="png">${uiIcon('image',{size:'sm'})} <span>PNG</span></button><button type="button" data-export="pdf">${uiIcon('download',{size:'sm'})} <span>PDF</span></button><button type="button" id="choose-csv">${uiIcon('download',{size:'sm'})} <span>CSV</span></button></div></section>
    <h3 class="export-section-title">Kill graph artwork</h3>
    <div class="export-templates"><button type="button" class="export-template" id="choose-killgraph"><span class="export-layout-preview" aria-hidden="true">${uiIcon('leaderboard',{size:'md'})}</span><span><strong>${WarBrand.current.key==='ffk'?'FFK kill graph':'Kill graph'}</strong><small>Team kills by slot · a match, a set day or a whole set · PNG or PDF</small></span>${uiIcon('chevron_right',{size:'sm'})}</button></div>
    <h3 class="export-section-title">Scoreboard artwork${teams?'':' · team standings'}</h3>
    ${teams?'':`<p class="caption">Artwork always shows team standings, not the ${esc(view.toLowerCase())}.</p>`}
    <div class="export-templates"><button type="button" class="export-template" id="choose-original">${WarBrand.current.key==='ffk'?'<img src="assets/scoreboard-reference.webp" alt="">':`<span class="export-layout-preview" aria-hidden="true">${uiIcon('image',{size:'md'})}</span>`}<span><strong>${WarBrand.current.key==='ffk'?'FFK scoreboard artwork':'Scoreboard artwork'}</strong><small>${match.isOverall&&match.rows.length>12?'Top 12 of '+match.rows.length+' teams':'Team standings'} · PNG or PDF</small></span>${uiIcon('chevron_right',{size:'sm'})}</button>
    ${custom.map(t=>`<div class="export-template-row"><button type="button" class="export-template" data-custom-template="${esc(t.id)}"><img src="${esc(t.image)}" alt=""><span><strong>${esc(t.name)}</strong><small>Saved in this browser · team standings</small></span>${uiIcon('chevron_right',{size:'sm'})}</button><button type="button" class="danger template-delete" data-delete-template="${esc(t.id)}" aria-label="Delete template ${esc(t.name)}">${uiIcon('delete',{size:'sm'})}</button></div>`).join('')}
    <button type="button" class="export-template add-template" id="choose-add"><span class="export-layout-preview add-template-preview" aria-hidden="true">${uiIcon('add',{size:'md'})}</span><span><strong>Add template</strong><small>Upload artwork and place the results table</small></span>${uiIcon('chevron_right',{size:'sm'})}</button></div>
    <details class="template-tools"><summary>Manage saved templates${custom.length?' · '+custom.length:''}</summary><p class="caption">${custom.length} template${custom.length===1?'':'s'} using about ${usage} of this browser’s storage. Move them to another browser with a template file.</p><div class="actions"><button type="button" id="templates-export" ${custom.length?'':'disabled'}>Save template file</button><label class="button-like">Load template file<input type="file" id="templates-import" accept="application/json,.json" class="native-file-input"></label></div></details>`,{width:'min(780px,96vw)',className:'brand-dialog'});
  document.querySelectorAll('[data-export]').forEach(b=>b.onclick=()=>exportView(b.dataset.export));
  $('#choose-csv').onclick=()=>downloadCSV();
  $('#choose-original').onclick=()=>openPoster();
  $('#choose-killgraph').onclick=()=>openKillGraph();
  $('#choose-add').onclick=()=>WarTemplates.open(null,openExportChooser);
  document.querySelectorAll('[data-custom-template]').forEach(b=>b.onclick=()=>WarTemplates.open(WarTemplates.list().find(t=>t.id===b.dataset.customTemplate),openExportChooser));
  document.querySelectorAll('[data-delete-template]').forEach(b=>b.onclick=async()=>{const t=WarTemplates.list().find(x=>x.id===b.dataset.deleteTemplate);closeModal();if(t&&await confirmAction({title:'Delete template?',message:`“${t.name}” will be removed from this browser.`,accept:'Delete template',cancel:'Keep template'})){WarTemplates.remove(t.id);toast('Template deleted');}openExportChooser();});
  $('#templates-export').onclick=()=>WarTemplates.exportAll();
  $('#templates-import').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{const n=await WarTemplates.importFile(file);toast(n+' template'+(n===1?'':'s')+' loaded');openExportChooser();}catch(error){toast('Could not load templates: '+error.message,'error');}};
}
