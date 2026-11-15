const assert=require('node:assert/strict'),war=require('../public/tournament.js');
const s={teams:Array.from({length:25},(_,i)=>({id:'t'+i,players:[]})),matches:[]};
const make=(set,ids)=>({id:set+s.matches.length,stage:set,rows:ids.map(teamId=>({teamId}))});
const a=['t20','t14','t2','t5','t9','t1','t17','t22','t13','t3','t12','t7'];
const b=['t0','t4','t6','t8','t10','t11','t15','t16','t18','t19','t21','t23'];
// Registered teams alone never decide who plays: a set has no teams until its slot list and lobby give them.
assert.equal(war.availableTeams(s,'A').length,0,'Registered teams are not a set');
s.war=war.initial();s.war.groups.A=a; // as the slot list and lobby screenshots do
assert.deepEqual(war.availableTeams(s,'A').map(t=>t.id).sort(),[...a].sort());
const first=make('A',a);war.registerResult(s,first);s.matches.push(first);assert.deepEqual(s.war.groups.A,a);
war.registerResult(s,make('A',a.slice().reverse()));assert.deepEqual(s.war.groups.A,a,'Later match placements cannot change membership order');
assert.throws(()=>war.registerResult(s,make('A',[...a.slice(0,11),'t24'])),/same 12/);
assert.throws(()=>war.registerResult(s,make('A',b)),'A match must use the slot list teams');
assert.throws(()=>war.registerResult(s,make('A',Array(12).fill('t20'))),/different/);
s.war.groups.B=b;assert.deepEqual(war.availableTeams(s,'B').map(t=>t.id).sort(),[...b].sort());
const second=make('B',b);war.registerResult(s,second);s.matches.push(second);
assert.throws(()=>war.registerResult(s,make('C',a)),/qualified|semi-final/);
s.war.qualified.A=a.slice(0,6);s.war.qualified.B=b.slice(0,6);
war.registerResult(s,make('C',[...s.war.qualified.A,...s.war.qualified.B]));
assert.throws(()=>war.registerResult(s,first),/Reopen/);
console.log('PASS: slot-list-only sets, arbitrary roster order, stable later matches, duplicate rejection and qualified C.');
