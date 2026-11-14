const assert=require('node:assert/strict'),guide=require('../public/war.js'),tournament=require('../public/tournament.js');
const state={teams:Array.from({length:24},(_,i)=>({id:'team'+i})),matches:[]};
assert.deepEqual(Array.from({length:7},(_,i)=>guide.mapForMatch(i+1)),['Bermuda','NexTerra','Purgatory','Kalahari','Solara','Bermuda','NexTerra']);
assert.equal(guide.next(state),'A');state.war=tournament.initial();assert.equal(guide.next(state),'A');
assert.deepEqual(state.war.targets,{A:6,B:6,C:6});assert.equal(guide.progress(state,'B').target,6);
state.matches=[{stage:'A'},{stage:'A'},{stage:'B'},{stage:undefined}];state.war.targets.A=3;
assert.deepEqual(guide.progress(state,'A'),{played:2,target:3,locked:false});
// One set at a time: the current set is always the one the desk works on, even if an old record has qualifiers.
state.war.qualified.A=state.teams.slice(0,6).map(t=>t.id);assert.equal(guide.next(state),'A');
assert.deepEqual(guide.progress(state,'A'),{played:2,target:3,locked:true},'An old locked set reports as locked');
console.log('PASS: result-first routing without allocation, current-set progress and map rotation.');
