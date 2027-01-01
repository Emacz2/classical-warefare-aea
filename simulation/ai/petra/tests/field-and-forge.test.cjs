const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const read=f=>fs.readFileSync(__dirname+'/../'+f+'.js','utf8').replace(/\r/g,'');
const policy=read('expertDecision/policy').split('export {')[0];
const src=read('expertDecisionController'), atk=read('attackManager'), plan=read('attackPlan');
function method(n){
 const start=src.indexOf('\n\t'+n+'(');
 assert(start>0);
 return src.slice(start,src.indexOf('\n\t}',start)+3);
}
const api=vm.runInNewContext(policy+'\n({'+['researchExpertP2MilitaryTech','effectiveOperatingPopulationCap','expertObservedTechCount','attackPlanAllowsEconomicWork'].map(method).join(',')+'})',
 {aiWarn:()=>{},filters:{isBuilt:()=>true},PlayerID:2,ResearchPlan:function(g,type){this.type=type;}});
const m='citystate/city_state_attack_melee_01',r='citystate/city_state_attack_ranged_01',
 a='soldier_resistance_melee_01',b='soldier_resistance_ranged_01',m2=m.slice(0,-1)+'2';
function forge(done,eco,available,lanes=1,defending=false){
 const result=[],queues={};
 const g={getPopulation:()=>130,getPopulationLimit:()=>180,getPopulationMax:()=>180,getPlayerCiv:()=>'athen',currentPhase:()=>2,ai:{queues,queueManager:{
  addQueue:n=>queues[n]={plans:[],hasQueuedUnits:()=>false,addPlan:p=>result.push(p.type)},changePriority(){}}},
 getOwnEntitiesByClass:()=>({filter:()=>({hasEntities:()=>false})}),getOwnUnits:()=>[],
 getResources:()=>({food:440,metal:180,wood:210,stone:0}),isResearched:n=>done.includes(n),
 findResearchers:()=>[{trainingQueue:()=>[]}],findAvailableTech:()=>available.map(n=>[n,{_template:{affects:'Soldier',cost:{metal:100},
 modifications:[{value:n.includes('resistance')?'Resistance/Entity/Damage/Hack':'Attack/Melee/Damage/Hack'}]}}])};
 const bot={...api,builtByClass:()=>Array.from({length:lanes},()=>({trainingQueue:()=>[]})),isP3BoomDoctrine:()=>false,expertP2PushInPreparation:()=>true,
 expertObservedP2MilitaryTechs:Object.fromEntries(done.map(n=>[n,true])),expertObservedCoreEcoTechs:Array(eco).fill(true)};
 bot.researchExpertP2MilitaryTech(g,queues,defending);
 return result;
}
assert.deepEqual(forge([],0,[b,a,r,m]),[m]);
assert.deepEqual(forge([m],0,[a,r]),[r]);
assert.deepEqual(forge([m,r],0,[a]),[]);
assert.deepEqual(forge([m,r],2,[m2,b,a]),[a]);
assert.deepEqual(forge([m,r,a],2,[m2,b]),[b]);
assert.deepEqual(forge([m,r],2,[m2]),[]);
assert.deepEqual(forge([m,r],4,[a,b],2,true),[a]);
assert.deepEqual(forge([m,r,a,b],4,[m2],1,true),[m2]);
console.log('Passed forge priority, economy guards, defense and shared budget');
function fn(s,n){
 const i=s.indexOf('function '+n+'(');assert(i>=0);
 return s.slice(i,s.indexOf('\n}',i)+2);
}
function proto(s,n){
 const i=s.indexOf(n+' = function');assert(i>=0);
 return s.slice(i,s.indexOf('\n};',i)+3);
}
const ctx=vm.createContext({PlayerID:2,aiWarn:()=>{},difficulty:{EXPERT:6},AttackManager:function(){},
 AttackPlan:Object.assign(function(){},{TYPE_DEFAULT:'Attack',TYPE_RUSH:'Rush'}),Worker:{ROLE_ATTACK:'attack'},
 getLandAccess:()=>1,SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2});
vm.runInContext([policy,read('expertDecision/combatExchange').split('export {')[0],fn(read('entityExtend'),'getMaxStrength'),
 fn(atk,'isExpertBuildingSiegeEntity'),fn(atk,'expertFieldPower'),...['expertRushLocalBalance','expertBadExchangeDecision',
 'expertP1TimingWindowDecision','markExpertCombatRetreat'].map(n=>proto(atk,'AttackManager.prototype.'+n)),
 proto(plan,'AttackPlan.prototype.Abort')].join('\n'),ctx);
const mgr=new ctx.AttackManager();
mgr.Config={difficulty:6,DamageTypeImportance:{Hack:1}};
function unit(damage=10,champ=false,hp=1){
 const meta={};
 return {position:()=>[0,0],healthLevel:()=>hp,hasClass:c=>c==='Soldier'||(champ&&c==='Champion'),
 attackTypes:()=>['Melee'],attackStrengths:()=>({Hack:damage}),resistanceStrengths:()=>({Damage:{Hack:1}}),
 attackRange:()=>null,attackTimes:()=>({repeat:1000}),maxHitpoints:()=>100,
 getMetadata:(id,k)=>meta[k],setMetadata:(id,k,v)=>meta[k]=v,moveToRange(x,y){this.dest=[x,y];}};
}
const own=Array.from({length:84},()=>unit());
Object.assign(own,{getCentrePosition:()=>[0,0],unregister(){},hasEntities:()=>true});
const attack=Object.assign(new ctx.AttackPlan(),{unitCollection:own,position:[0,0],rallyPoint:[1,1],isStarted:()=>true,
 getAttackAccess:()=>1,removeUnit(){},removeQueues(){},type:'Attack',expertLaunchTime:100,expertLaunchSize:85,
 expertOwnLosses:7,expertLaunchEnemyPopulation:180,targetPlayer:1,targetPos:[400,400],target:{hasClass:()=>false}});
let enemy=Array.from({length:88},(_,i)=>i<20?unit(21,true):unit());
const g={ai:{elapsedTime:110,accessibility:{getAccessValue:()=>1},HQ:{baseManagers:()=>[{anchor:{position:()=>[90,0]}}]}},
 sharedScript:{playersData:{1:{popCount:180}}},getEnemyUnits:()=>enemy,getEnemyStructures:()=>[]};
assert.equal(mgr.expertP1TimingWindowDecision(g,attack).launch,false);
assert.equal(mgr.expertBadExchangeDecision(g,attack).abort,true);
attack.expertOwnLosses=3;
assert.equal(mgr.expertBadExchangeDecision(g,attack).abort,false);
attack.expertOwnLosses=7;
enemy=Array.from({length:88},()=>unit(10,false,0.7));
assert.equal(mgr.expertP1TimingWindowDecision(g,attack).launch,true);
assert.equal(mgr.expertBadExchangeDecision(g,attack).abort,false);
mgr.markExpertCombatRetreat(g,attack,'bad_exchange');
assert.equal(api.attackPlanAllowsEconomicWork(g,own[0]),false);
attack.Abort(g);
assert.deepEqual(own[0].dest,[90,0]);
console.log('Passed 84 vs 88 field strength, early withdrawal, healthy army and home regroup');
