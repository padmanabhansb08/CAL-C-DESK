/* Tournament page: one set of 3, 4 or 6 matches at a time (the organizer picks).
   Step 1 loads the set's slot list and lobby screenshots (they give every team its four players), step 2 adds
   the matches, and when they are all in the standings are final. "Start a new set" clears the set for the next
   slot list. The set is stored as Set A of the tournament record, so saved results, the host desk and the
   exports keep working unchanged. */
(function(root){
  const SET='A',SIZES=[3,4,6];
  function next(){return SET;}
  function progress(s,set=SET){const w=s.war;return {played:s.matches.filter(m=>m.stage===set).length,target:w?.targets?.[set]||6,locked:!!w?.qualified?.[set]};}
  function mapForMatch(number){const rotation=['Bermuda','NexTerra','Purgatory','Kalahari','Solara'];return rotation[(Math.max(1,Math.floor(Number(number)||1))-1)%rotation.length];}
  if(typeof module!=='undefined'){module.exports={next,progress,mapForMatch};return;}
  root.WarGuide={next,progress,mapForMatch};

  const w=()=>state.war||WarTournament.initial();
  const team=id=>state.teams.find(t=>t.id===id);
  const name=id=>team(id)?.name||'To be decided';
  const SVG=d=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const CUP=SVG('M8 3h8v6a4 4 0 0 1-8 0V3m0 2H3v3a4 4 0 0 0 5 4m8-7h5v3a4 4 0 0 1-5 4m-4 1v7m-5 1h10');
  const action=(text,handler,primary=false,extra='')=>`<button type="button" class="${primary?'primary brand-main-action':''}" onclick="${handler}" ${extra}>${text}</button>`;
  const withWar=()=>({...state,war:w()});
  // The set is ready for matches once its 12 teams are known (from the slot list, or from the first saved match).
  // Teams saved on the Teams page. A set only plays the teams its own slot list gave it, so these can exist without being in the set.
  const savedCount=()=>(state.teams||[]).length;
  const loaded=()=>{const ids=w().groups?.[SET]||[];return ids.length===12&&new Set(ids).size===12&&ids.every(id=>team(id));};
  const draftInfo=()=>{try{const stored=JSON.parse(localStorage.getItem('ffk-match-draft-v1')||'null');if(stored?.draft){const d=stored.draft;return {name:d.name||'Untitled',done:(d.rows||[]).filter(r=>r.confirmed).length};}}catch{}return null;};

  // Everything that needs the organizer, in one list, each with the button that fixes it.
  function attention(){
    const items=[],d=draftInfo(),p=progress(state),loose=state.matches.filter(m=>!m.stage).length;
    if(d)items.push({text:`Unfinished match: ${d.name.replace(/^Set [ABC] · /,'')} · ${d.done} of 12 teams checked`,label:'Resume',on:'resumeMatchDraft()'});
    if(p.locked)items.push({text:'This set was locked by the old tournament format, so no more matches can be added',label:'Unlock',on:`warReopen('${SET}')`});
    if(loose&&!p.locked&&p.played<p.target)items.push({text:`${loose} saved match${loose>1?'es are':' is'} not counted in the standings`,label:'Assign',on:"document.querySelector('#loose-matches')?.scrollIntoView({behavior:'smooth',block:'center'})"});
    return items;
  }
  const attentionList=items=>items.length?`<section class="war-attention" aria-labelledby="attention-title"><h2 id="attention-title">Needs attention <span>${items.length}</span></h2><ul>${items.map(i=>`<li><span>${esc(i.text)}</span><button type="button" onclick="${i.on}">${i.label}</button></li>`).join('')}</ul></section>`:'';
  // How many matches this set plays. A size smaller than the matches already saved cannot be picked.
  function sizePicker(){
    const p=progress(state);
    return `<div class="war-size" role="group" aria-label="Matches in this tournament"><span>Matches in this tournament</span>${SIZES.map(n=>`<button type="button" aria-pressed="${n===p.target}" ${p.locked||n<p.played?'disabled':''} onclick="warSize(${n})">${n}</button>`).join('')}</div>`;
  }
  window.warSize=async n=>{
    if(busy)return toast('Wait for the current operation to finish.','warning');
    if(n===progress(state).target)return;
    await warTarget(SET,n);document.querySelector('.war-size [aria-pressed="true"]')?.focus();
  };
  // The set's progress as one rail: Teams, then each match slot, then the final table. Each node shows its real
  // state and the done ones are links. The only filled button stays in the page header.
  const railNode=(cls,label,sub,on='')=>`<li class="rail-node${cls?' is-'+cls:''}">${on?`<button type="button" onclick="${on}">`:'<span>'}<span class="rail-name">${label}</span><span class="rail-sub">${sub}</span>${on?'</button>':'</span>'}</li>`;
  function rail(){
    const p=progress(state),ok=loaded(),d=draftInfo(),ids=WarTournament.matches(withWar(),SET);
    const teams=ok?railNode('done','Teams','12 loaded',"go('roster')"):railNode('','Teams',savedCount()>=12?savedCount()+' saved · not in set':'not loaded yet',`slotListForm('${SET}')`);
    const slots=Array.from({length:p.target},(_,i)=>{
      const m=ids[i],label='Match '+(i+1);
      if(m)return railNode('done',label,'saved',`comfortResult('${esc(m.id)}')`);
      if(i===p.played&&ok&&!p.locked)return railNode('next',label,d?'half checked':'next');
      return railNode('',label,'');
    });
    const done=p.played>=p.target;
    const publish=railNode(done?'done':'','Publish',done?'final table':'after match '+p.target,done?"quickPoster('overall')":'');
    return `<nav class="war-rail" aria-label="Set progress"><ol>${teams}${slots.join('')}${publish}</ol></nav>`;
  }
  const assignRow=m=>`<div class="war-match-assign"><span>${esc(m.name)}<small>${m.stage?'Counted':'Not counted'}</small></span><select aria-label="Set for ${esc(m.name)}" data-war-link="${esc(m.id)}"><option value="">Don't count</option><option value="${SET}" ${m.stage===SET?'selected':''}>Count it</option></select><button type="button" onclick="warLink('${esc(m.id)}')">Save</button></div>`;

  // One line that says where the set stands, and the one action that moves it forward.
  function status(){
    const p=progress(state),ok=loaded();
    if(!ok){
      return {meta:savedCount()>=12?'Step 1 of 2 · your '+savedCount()+' saved teams are not in Set '+SET+' yet: load this week\'s slot list':'Step 1 of 2 · load this week\'s slot list',action:action('Load slot list',`slotListForm('${SET}')`,true)};
    }
    if(p.locked)return {meta:`${p.played} of ${p.target} matches played · locked`,action:null};
    // Finished: the results are what the organizer needs now. Starting over stays at the bottom of the page.
    if(p.played>=p.target)return {meta:`All ${p.target} matches played · final standings`,action:action('All tables · zip',"quickPoster('all')")+action('Download final table',"quickPoster('overall')",true)};
    const d=draftInfo();
    if(d)return {meta:`${p.played} of ${p.target} matches played · match ${p.played+1} is half checked`,action:action('Resume match',"resumeMatchDraft()",true)};
    if(p.played===0)return {meta:'12 teams ready · step 2: add match 1',action:action('Load slot list',`slotListForm('${SET}')`)+action('Add match 1',`warNew('${SET}')`,true)};
    return {meta:`${p.played} of ${p.target} matches played · next: match ${p.played+1}`,action:action(`Add match ${p.played+1}`,`warNew('${SET}')`,true)};
  }
  function pageHead(title,meta,act){
    return `<header class="page-head"><div data-eyebrow="${progress(state).target} matches"><h1>${title}</h1><p class="page-meta">${esc(meta)}</p></div>${act?`<div class="page-actions">${act}</div>`:''}</header>`;
  }

  let resetting=false;
  window.comfortResetWar=async()=>{
    if(busy||resetting)return toast('Wait for the current operation to finish.','warning');
    const confirmed=await confirmAction({title:'Start a new tournament?',message:'This clears the saved matches and the team list'+(draft?', plus your unfinished match draft':'')+'. Registered teams, players and learned name corrections are kept. Download a backup first if you still need these results.',accept:'Start new tournament',cancel:'Keep this one'});
    if(!confirmed||resetting)return;resetting=true;busy=true;
    const controls=[...document.querySelectorAll('.war-workspace button, .nav button')].filter(control=>!control.disabled);controls.forEach(control=>control.disabled=true);
    const button=document.querySelector('.war-reset');if(button){button.disabled=true;button.textContent='Clearing…';}
    try{
      const keep=progress(state).target,fresh=WarTournament.initial();if(SIZES.includes(keep))fresh.targets[SET]=keep;
      const clean={...state,matches:[],war:fresh};
      await api('state',clean);state=clean;draft=null;clearImages();root.clearDraftAfterWarReset?.();selected=null;tab='teams';page='war';busy=false;render();toast('Ready for a new tournament. Add its teams to begin.');
    }catch(e){toast(e.message,'error');}
    finally{resetting=false;busy=false;controls.forEach(control=>{if(control.isConnected)control.disabled=false;});if(button?.isConnected){button.disabled=false;button.textContent='Start a new tournament…';}}
  };
  const oldNew=warNew;
  window.warNew=async set=>{
    if(busy)return toast('Wait for the current results to finish.','warning');
    const p=progress(state,set);
    if(p.played>=p.target)return toast(`All ${p.target} matches are saved. Start a new tournament to continue.`,'error');
    await oldNew(set);
    if(page==='upload'&&!draft&&document.querySelector('#war-stage')){
      const stage=document.querySelector('#war-stage');stage.value=set;stage.dispatchEvent(new Event('change'));
      document.querySelector('#match-name').value='Match '+(p.played+1);
    }
  };

  function standingsRows(){
    const ids=WarTournament.members(w(),SET),rows=WarTournament.standings(withWar(),SET);
    const unplayed=ids.filter(id=>!rows.some(r=>r.teamId===id));
    return [...rows,...unplayed.map(id=>({teamId:id,teamName:name(id),rank:'—',matches:0,kills:0,wins:0,total:0}))];
  }
  function standingsTable(rows){
    return `<div class="table-wrap war-table-wrap"><table class="war-table"><thead><tr><th scope="col">#</th><th scope="col">Team</th><th scope="col" class="col-extra">Played</th><th scope="col">Kills</th><th scope="col" class="col-extra">Wins</th><th scope="col">Points</th></tr></thead><tbody>${rows.map(r=>`<tr><td class="rank">${r.rank}</td><td class="team-cell">${esc(r.teamName)}</td><td class="col-extra">${r.matches}</td><td>${r.kills}</td><td class="col-extra">${r.wins}</td><td class="total">${r.total}</td></tr>`).join('')}</tbody></table></div>`;
  }
  // Equal on every tiebreak means equal first: every team sharing rank 1 is named, never just the first in the list.
  function winner(rows,p){
    const top=rows[0];if(!top||p.played<p.target||!top.matches)return '';
    const firsts=rows.filter(r=>r.rank===top.rank),tied=firsts.length>1;
    return `<section class="champion${tied?' is-tied':''}" aria-label="${tied?'Joint winners':'Winner'}"><div class="champion-cup">${CUP}</div><div><span class="champion-label">${tied?'Tied for first · '+firsts.length+' teams':'Winner'}</span><h2 class="champion-name">${firsts.map(r=>esc(r.teamName)).join(' &amp; ')}</h2><p>${top.total} points · ${top.kills} kills · ${top.wins} ${top.wins===1?'win':'wins'}${tied?' each · level on every tiebreak':''}</p></div></section>`;
  }
  function body(){
    const p=progress(state);
    if(!loaded())return '';
    const rows=standingsRows(),matches=WarTournament.matches(withWar(),SET),loose=state.matches.filter(m=>!m.stage);
    const assign=loose.length&&!p.locked&&p.played<p.target?`<section class="war-section" id="loose-matches" aria-labelledby="loose-title"><div class="section-head"><h2 id="loose-title">Not counted</h2><p>Count them in the standings if they belong here</p></div>${loose.map(assignRow).join('')}</section>`:'';
    return `${winner(rows,p)}<section class="war-section" aria-labelledby="standings-title">
      <div class="section-head"><h2 id="standings-title">Overall standings</h2><p>Ranked by points, kills, wins, placement</p></div>
      ${matches.length?`<div class="war-quick-tables"><button type="button" class="primary" data-quick-table onclick="quickPoster('overall')">${SVG('M12 3v12m0 0-4-4m4 4 4-4M5 21h14')}<span>Download overall table</span></button>${matches.length>1?`<button type="button" data-quick-table onclick="quickPoster('all')"><span>All tables · zip</span></button>`:''}<button type="button" onclick="selected='__overall__';go('results')">Open standings</button></div>`:''}
      <p class="war-progress-label">${p.played} of ${p.target} matches played</p><div class="war-progress" role="progressbar" aria-label="Matches played" aria-valuemin="0" aria-valuemax="${p.target}" aria-valuenow="${p.played}"><span style="width:${Math.min(100,p.played/p.target*100)}%"></span></div>
      ${standingsTable(rows)}
    </section>
    <section class="war-section" aria-labelledby="matches-title"><div class="section-head"><h2 id="matches-title">Matches</h2><p>${matches.length} of ${p.target} saved</p></div>
      ${matches.length?`<ul class="war-matches">${matches.map(m=>`<li><button type="button" onclick="comfortResult('${esc(m.id)}')"><strong>${esc(m.name)}</strong><span>${esc(m.map)} · ${new Date(m.created).toLocaleDateString('en-IN')}</span><span class="war-match-open">View</span></button></li>`).join('')}</ul>`:'<p class="war-empty">No matches saved yet.</p>'}
    </section>${assign}`;
  }
  window.comfortResult=id=>{selected=id;go('results');};
  function tools(){
    return `<details class="war-tools"><summary>Start a new tournament</summary><div class="war-tools-body">
      <div class="war-setting war-danger"><div><h3>Start a new tournament</h3><p>Clears the saved matches and the team list so you can add the next slot list. Learned player name corrections stay.</p></div><button type="button" class="danger war-reset" onclick="comfortResetWar()">Start a new tournament…</button></div>
    </div></details>`;
  }
  window.renderWar=function(){
    const st=status(),items=attention(),fresh=!state.matches.length&&!loaded();
    const start=`<div class="war-start"><p class="war-start-title">Getting started</p><ol class="home-steps"><li><strong>Add the teams.</strong> Paste your slot list and add the room lobby screenshots. The app learns each team's four players from them.</li><li><strong>Add the ${progress(state).target} matches.</strong> Upload each match's result screenshots. Clear readings save themselves; you only check the unclear ones.</li></ol></div>`;
    return `<div class="war-workspace">${pageHead('Your tournament',st.meta.charAt(0).toUpperCase()+st.meta.slice(1),st.action)}<p id="war-feedback" class="error" role="alert" tabindex="-1" hidden></p>${sizePicker()}${rail()}${attentionList(items)}${fresh?start:''}${body()}${tools()}</div>`;
  };
  root.pageMounted=current=>{
    const act=document.querySelector('.page-actions .primary');if(act&&current==='war'){act.setAttribute('aria-keyshortcuts','N');act.title='Shortcut: N';}
  };
  // N does the next thing on the Tournament page, for organizers who know where they are.
  document.addEventListener('keydown',e=>{
    if(e.key.toLowerCase()!=='n'||e.ctrlKey||e.metaKey||e.altKey||page!=='war'||busy)return;
    if(e.target.closest?.('input,textarea,select,[contenteditable],dialog[open],summary'))return;
    const act=document.querySelector('.page-actions .primary');if(act){e.preventDefault();act.click();}
  });
})(typeof window==='undefined'?globalThis:window);
