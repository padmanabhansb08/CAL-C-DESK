// Real-browser journey using an isolated in-memory workspace. No real database is opened.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {dep,launchOptions}=require('./deps.cjs');
const {chromium}=dep('playwright');
const root=path.resolve(__dirname,'../public');
let authenticated=true;
let failReset=false;
let sessionExtra={};
let remote={teams:Array.from({length:24},(_,i)=>({id:'t'+i,name:'FFK Team '+String(i+1).padStart(2,'0'),players:Array.from({length:4},(_,j)=>({id:'p'+i+'-'+j,name:'Player '+i+'.'+j}))})),matches:[]};
function match(set,id){const ids=set==='C'?[...remote.war.qualified.A,...remote.war.qualified.B]:remote.war.groups[set];return {id,name:'Set '+set+' · '+id,stage:set,map:'Bermuda',created:new Date().toISOString(),rows:ids.map((teamId,i)=>({teamId,teamName:remote.teams.find(t=>t.id===teamId).name,placement:i+1,confirmed:true,adjustments:[],players:remote.teams.find(t=>t.id===teamId).players.map((p,j)=>({playerId:p.id,name:p.name,kills:j===0?12-i:0}))}))};}
const server=http.createServer((req,res)=>{
  const target=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname.replace(/\/$/,'/index.html'));
  if(!target.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
  fs.readFile(target,(e,data)=>{if(e){res.writeHead(404);return res.end();}res.setHeader('Content-Type',target.endsWith('.js')?'application/javascript':target.endsWith('.css')?'text/css':target.endsWith('.png')?'image/png':'text/html');res.end(data);});
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch(launchOptions());
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'application/javascript',body:''}));
    await page.route('**/api/**',async route=>{
      const url=new URL(route.request().url()),p=url.pathname,method=route.request().method();
      if(p==='/api/session')return route.fulfill({json:{authenticated,...sessionExtra}});
      if(p==='/api/login'){authenticated=true;return route.fulfill({json:{ok:true}});}
      if(p==='/api/ocr/status')return route.fulfill({json:{available:false}});
      if(p==='/api/state'){if(method==='POST'){const incoming=route.request().postDataJSON();if(failReset&&!incoming.matches.length)return route.fulfill({status:500,json:{error:'Reset failed for test'}});remote=incoming;}return route.fulfill({json:method==='POST'?{ok:true}:remote});}
      return route.fulfill({status:404,json:{error:'Unsupported test route'}});
    });
    await page.goto(base);
    await page.locator('.war-workspace .page-head h1').waitFor();
    assert.equal(await page.locator('.war-workspace .page-head h1').textContent(),'Your tournament');
    assert.match(await page.locator('.page-meta').textContent(),/Step 1 of 2/,'A fresh set starts by loading the slot list and lobby screenshots');
    assert.equal(await page.locator('.war-facts').count(),0,'No summary tiles: the progress rail replaces them');
    assert.equal(await page.locator('.war-rail .rail-node').count(),8,'The rail shows Teams, six match slots and the final table');
    assert.equal(await page.locator('.war-rail .rail-node.is-next').count(),0,'Nothing is next until the teams are loaded');
    assert.equal(await page.locator('.war-start .home-steps li').count(),2,'Getting started is inline copy with its two steps');
    assert.equal(await page.locator('.war-section', {hasText:'Getting started'}).count(),0,'Getting started is not a card');
    assert.equal(await page.locator('.stage-strip, #bracket, #war-target, .war-tie').count(),0,'No stages, bracket, tie handling or match-count setting remain');
    assert.equal(await page.locator('.war-attention').count(),0,'Nothing needs attention on a clean event');
    // N does the next thing, which is loading the set's teams. There is no "which set" question.
    await page.keyboard.press('n');await page.locator('#slot-form').waitFor();
    assert.equal(await page.locator('#slot-form input[name=set]').inputValue(),'A','N opens the slot list and lobby step for the set');
    assert.equal(await page.locator('#slot-form select').count(),0,'Loading the set asks no set question');
    await page.evaluate(()=>closeModal());
    assert.equal(await page.getByRole('button',{name:'Use registered teams',exact:true}).count(),0,'No shortcut to registered teams: the set comes only from its slot list');
    assert.equal(await page.locator('.guide-group').count(),0,'No team allocation screen');
    assert.equal(remote.war,undefined,'Opening the set must not assign teams');
    await page.getByRole('button',{name:'Tournament',exact:true}).click();
    // The organizer picks 3, 4 or 6 matches; the rail follows the choice.
    const size=n=>page.locator('.war-size button',{hasText:String(n)});
    assert.equal(await size(6).getAttribute('aria-pressed'),'true','Six matches is the default');
    await size(3).click();await page.waitForFunction(()=>document.querySelectorAll('.war-rail .rail-node').length===5);
    assert.equal(remote.war.targets.A,3,'The chosen size is saved');
    assert.equal(await page.locator('.war-workspace .page-head > div').first().getAttribute('data-eyebrow'),'3 matches');
    await size(6).click();await page.waitForFunction(()=>document.querySelectorAll('.war-rail .rail-node').length===8);
    // Teams loaded and one match saved: the next action is match 2 and the standings are on the page.
    remote.war={groups:{A:remote.teams.slice(0,12).map(t=>t.id),B:[]},targets:{A:6,B:6,C:6},qualified:{},decisions:{},cs:{},csFormat:'page-playoff-v1'};
    remote.matches=[match('A','a1')];
    await page.getByRole('button',{name:'Refresh saved data',exact:true}).click();
    await page.getByRole('button',{name:'Add match 2',exact:true}).waitFor();
    assert.match(await page.locator('.page-meta').textContent(),/1 of 6 matches played/);
    assert.equal(await page.locator('.war-table tbody tr').count(),12,'All 12 teams are listed');
    assert.equal(await page.locator('.champion').count(),0,'No winner before the sixth match');
    // The sixth match completes the set: winner shown, no more matches, the results come first.
    for(const id of ['a2','a3','a4','a5','a6'])remote.matches.push(match('A',id));
    await page.getByRole('button',{name:'Refresh saved data',exact:true}).click();
    await page.locator('.champion').waitFor();
    assert.equal(await page.locator('.champion-name').textContent(),'FFK Team 01');
    assert.equal(await page.getByRole('button',{name:/^Add match/}).count(),0,'A full set takes no more matches');
    // A finished set leads with its results; starting over stays at the bottom of the page, not in the header.
    assert.equal(await page.locator('.page-actions').getByRole('button',{name:'Download final table',exact:true}).count(),1);
    assert.equal(await page.locator('.page-actions').getByRole('button',{name:'Start a new tournament',exact:true}).count(),0);
    assert.equal(await page.locator('.war-tools summary').textContent(),'Start a new tournament');
    await page.evaluate(()=>warNew('A'));
    await page.getByText('All 6 matches are saved. Start a new tournament to continue.',{exact:true}).waitFor();
    assert.equal(await page.locator('.war-size button:disabled').count(),2,'Sizes smaller than the saved matches cannot be picked');
    // Standings: the overall table is in front, every match is one tap away, and the points table is one tap to download.
    assert.equal(await page.locator('.war-quick-tables [data-quick-table]').count(),2,'The Tournament page offers the overall table and the zip');
    await page.getByRole('button',{name:'Standings',exact:true}).click();await page.locator('.match-chips').waitFor();
    assert.equal(await page.locator('.match-chips button').count(),7,'Overall plus six matches');
    assert.equal(await page.locator('.match-chips button.active strong').textContent(),'Overall','Overall is always in front');
    assert.equal(await page.locator('#match-select').count(),0,'No dropdown to find a match');
    await page.locator('.match-chips button').nth(3).click();
    assert.equal(await page.locator('.match-chips button.active').count(),1);assert.notEqual(await page.locator('.match-chips button.active strong').textContent(),'Overall','One tap shows a single match');
    await page.getByRole('button',{name:'Standings',exact:true}).click();
    assert.equal(await page.locator('.match-chips button.active strong').textContent(),'Overall','Going back to Standings starts at Overall');
    await page.locator('#export-results').click();await page.locator('#choose-original').waitFor();await page.evaluate(()=>closeModal());
    await page.locator('[data-quick-table]').first().click();await page.locator('#poster-form').waitFor();
    await page.evaluate(()=>closeModal());
    await page.evaluate(()=>localStorage.setItem('ffk-export-last-labels-v1',JSON.stringify({week:'03',highlight:6})));
    let [one]=await Promise.all([page.waitForEvent('download'),page.locator('[data-quick-table]').first().click()]);
    assert.match(one.suggestedFilename(),/^\d{4}-\d{2}-\d{2}-overall-points-table\.png$/,'One tap downloads the overall table, named with its date');
    assert.equal(fs.readFileSync(await one.path()).subarray(1,4).toString(),'PNG','It is a real picture');
    const [many]=await Promise.all([page.waitForEvent('download',{timeout:60000}),page.getByRole('button',{name:'All tables · zip'}).click()]);
    assert.match(many.suggestedFilename(),/^\d{4}-\d{2}-\d{2}-all-points-tables\.zip$/);
    const zip=fs.readFileSync(await many.path()),end=zip.length-22;
    assert.equal(zip.readUInt32LE(end),0x06054b50,'A valid zip');assert.equal(zip.readUInt16LE(end+10),7,'Overall plus six match tables in one zip');
    const names=[];for(let at=zip.readUInt32LE(end+16),n=0;n<7;n++){const len=zip.readUInt16LE(at+28);names.push(zip.subarray(at+46,at+46+len).toString());at+=46+len;}
    assert.equal(names[0],'00-overall-points-table.png');assert.match(names[6],/^06-.*-points-table\.png$/);
    await page.getByRole('button',{name:'Tournament',exact:true}).click();
    // A set locked by the old format can still be reopened.
    remote.war.qualified={A:remote.war.groups.A.slice(0,6)};
    await page.getByRole('button',{name:'Refresh saved data',exact:true}).click();
    await page.locator('.war-attention',{hasText:'locked by the old tournament format'}).waitFor();
    remote.war.qualified={};
    await page.getByRole('button',{name:'Refresh saved data',exact:true}).click();
    await page.locator('.war-attention').waitFor({state:'detached'});
    for(const width of [390,760,1440]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'No page overflow at '+width);}
    await page.reload();await page.locator('.champion').waitFor();
    sessionExtra={setup:true};authenticated=false;await page.reload();await page.getByRole('heading',{name:'Set up the organizer password'}).waitFor();sessionExtra={};
    authenticated=false;await page.reload();await page.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
    assert.equal(await page.locator('#setup-token').count(),0,'Setup token field is only for first-run setup');
    await page.getByRole('button',{name:'Show organizer password',exact:true}).click();assert.equal(await page.locator('#organizer-password').getAttribute('type'),'text');
    await page.locator('#organizer-password').fill('synthetic-test-password');await page.getByRole('button',{name:/Sign in/}).click();
    await page.locator('.war-workspace .page-head h1').waitFor();
    await page.locator('.champion').waitFor();
    const beforeReset=structuredClone(remote);
    await page.evaluate(()=>{draft={id:'reset-draft',name:'Unfinished',map:'Bermuda',rows:[]};window.dispatchEvent(new Event('pagehide'));});
    await page.locator('.war-tools>summary').evaluate(el=>el.parentElement.open=true);await page.locator('.war-reset').click();await page.locator('.action-confirmation').getByRole('button',{name:'Keep this one',exact:true}).click();assert.deepEqual(remote,beforeReset);
    assert.equal(await page.evaluate(()=>draft.id),'reset-draft','Cancel preserves draft');
    await page.evaluate(()=>render());assert.match(await page.locator('.war-attention').textContent(),/Unfinished match: Unfinished/,'An unfinished match is listed with a way back to it');
    failReset=true;await page.locator('.war-tools>summary').evaluate(el=>el.parentElement.open=true);await page.locator('.war-reset').click();await page.locator('.action-confirmation').getByRole('button',{name:'Start new tournament',exact:true}).click();
    await page.getByText('Reset failed for test',{exact:true}).waitFor();assert.deepEqual(remote,beforeReset);assert.equal(await page.evaluate(()=>draft.id),'reset-draft','Failed reset preserves draft');
    failReset=false;await page.locator('.war-tools>summary').evaluate(el=>el.parentElement.open=true);await page.locator('.war-reset').click();await page.locator('.action-confirmation').getByRole('button',{name:'Start new tournament',exact:true}).click();
    await page.getByText('Ready for a new tournament. Add its teams to begin.',{exact:true}).waitFor();
    assert.equal(remote.matches.length,0);assert.deepEqual(remote.teams,beforeReset.teams);assert.deepEqual(remote.war.qualified,{});assert.deepEqual(remote.war.groups,{A:[],B:[]});assert.deepEqual(remote.war.cs,{});
    assert.deepEqual(remote.war.targets,{A:6,B:6,C:6},'Starting a new set must restore six matches');
    assert.equal(await page.evaluate(()=>draft),null);assert.equal(await page.evaluate(()=>localStorage.getItem('ffk-match-draft-v1')),null);
    // Map wheel: Spin is on screen without scrolling on common laptop sizes.
    for(const [width,height] of [[1366,768],[1440,900]]){
      await page.setViewportSize({width,height});await page.evaluate(()=>go('wheel'));await page.locator('#wheel-spin').waitFor();
      const spin=await page.locator('#wheel-spin').boundingBox();
      assert.ok(spin.y>=0&&spin.y+spin.height<=height&&spin.height>=44,`Spin is visible at ${width}x${height}`);
    }
    // The control page is silent until the organizer turns sound on, and remembers that choice.
    assert.equal(await page.locator('#wheel-sound').isChecked(),false,'Sound starts off');
    await page.locator('#wheel-sound').check();await page.evaluate(()=>render());
    assert.equal(await page.locator('#wheel-sound').isChecked(),true,'The sound choice is remembered');
    assert.deepEqual(errors,[]);
    console.log('PASS: slot-list-first set, six matches, set winner, old-lock recovery, sign-in persistence, new-set reset and responsive layouts.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
