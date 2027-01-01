const assert=require('node:assert/strict'), fs=require('node:fs'),vm=require('node:vm');
const read=n=>fs.readFileSync(__dirname+'/../'+n+'.js','utf8').replace(/\r/g,'');
const env={PlayerID:2,Resources:{GetCodes:()=>['food','metal']},aiWarn(){},
 SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2,entityPosition:e=>e.position(),
 AttackPlan:{TYPE_DEFAULT:'Attack',TYPE_HUGE_ATTACK:'Huge',STATE_UNEXECUTED:'waiting'},
 BUILDING_SPECS:{forge:{template:'forge'}},difficulty:{EXPERT:5},hasClass:(e,k)=>e.hasClass(k)};
function fn(file,name){
 const s=read(file),i=s.indexOf('.prototype.'+name+' = function');
 assert(i>=0,name);
 return vm.runInNewContext('('+s.slice(s.indexOf('function',i),s.indexOf('\n};',i)+2)+')',env);
}
const c=read('expertDecisionController');
function method(name){
 const i=c.indexOf('\n\t'+name+'(');assert(i>=0);
 return c.slice(i,c.indexOf('\n\t}',i)+3);
}
const bot=vm.runInNewContext(read('expertDecision/policy').split('export {')[0]+'\n({'+
 ['secondForgeResearchUseful','scanIncomingBaseThreat','expertEvaluateCombatLaunch'].map(method).join(',')+'})',env);
const dispatch=fn('queueManager','startExpertTrainers');
function run(food,pop=30){
 const started=[],money=(food,metal=0)=>({food,metal,canAfford(x){return this.food>=x.food&&this.metal>=x.metal},
 subtract(x){this.food-=x.food;this.metal-=x.metal}});
 const facility=i=>({owner:()=>2,id:()=>i,trainingQueue:()=>i===5?[{technologyTemplate:'phase'}]:[]});
 const plan=(i,n=1,m=0)=>({number:n,type:'inf',category:'unit',cost:money(50,m),isGo:()=>true,canStart:()=>true,
 metadata:{trainer:i,expertDecisionTraining:'soldier',expertDecisionLayer:true},
 start(){started.push([i,this.number])},getCost(){return money(this.number*50,this.number*m)}});
 const q=plans=>({plans,getNext(){return this.plans[0]}});
 const queues={citizenSoldier:q([plan(1,1,100),plan(2,4),plan(3),plan(4),plan(5)]),
 majorTech:q([{category:'technology',getBestResearchers:()=>[facility(4)],getCost:()=>money(200)}])};
 const accounts={citizenSoldier:money(50),majorTech:money(200)};
 dispatch.call({accounts,queues,queueArrays:Object.entries(queues),getAvailableResources:()=>money(food-50)},
 {ai:{elapsedTime:120},getPopulationLimit:()=>100,getEntityById:facility},
 {HQ:{getAccountedPopulation:()=>pop},effectiveOperatingPopulationCap:()=>100,expertStrategicPopulationReserve:8,unitPopulationCost:()=>1});
 assert.equal(accounts.majorTech.food,200);return started;
}
assert.deepEqual(run(100),[[2,1],[3,1]]);
assert.deepEqual(run(250),[[2,4],[3,1]]);
assert.deepEqual(run(250,91),[[2,1]]);
assert.deepEqual(run(250,92),[]);
const wave=fn('attackManager','expertWaveGroup'),exchange=fn('attackManager','expertRecentExchange');
const g={ai:{elapsedTime:10,HQ:{}},sharedScript:{playersData:{1:{popCount:110}}}};
const army={type:'Attack',targetPlayer:1,isStarted:()=>true,isAvailableUnit:()=>true,unitCollection:{length:30}};
const troops=Array.from({length:8},(_,i)=>({healthLevel:()=>1,position:()=>[i,1],getMetadata:()=>undefined}));
assert.equal(wave(g,army,troops,7).length,0);
assert.equal(wave(g,army,[...troops.slice(1),{...troops[0],position:()=>[99,99]}],8).length,0);
g.ai.HQ.expertDecisionController={expertDefenseState:{active:true,outmatched:true}};
assert.equal(wave(g,army,troops,8).length,0);
g.ai.HQ.expertDecisionController=null;
assert.equal(wave(g,army,troops,8).length,8);
assert.equal(wave(g,army,troops,8).length,0);
let hp=1;
const mgr={Config:{difficulty:5},expertFinishingTargetProgress:()=>({health:hp,targetId:2,capture:0}),
 expertRushLocalBalance:()=>({enemyCombat:20,enemyPower:40,ownPower:20})};
const d={abort:false};
exchange.call(mgr,g,army,d);
g.ai.elapsedTime=20;army.expertOwnLosses=9;hp=.8;exchange.call(mgr,g,army,d);assert(!d.abort);
g.ai.elapsedTime=36;army.expertOwnLosses=18;exchange.call(mgr,g,army,d);assert(d.abort);
const incoming=Array.from({length:8},()=>({position:()=>[265,0],owner:()=>1,unitAIOrderData:()=>[{x:20,z:0}]}));
const cc={position:()=>[0,0]};bot.isCombatUnit=()=>true;bot.combatStrength=()=>1;
env.centerOf=()=>[265,0];
g.getEnemyUnits=()=>incoming.slice(0,7);assert(!bot.scanIncomingBaseThreat(g,cc));
g.getEnemyUnits=()=>incoming;assert.equal(bot.scanIncomingBaseThreat(g,cc).count,8);
let block;
bot.expertLogLaunchBlock=(_g,_p,reason)=>block=reason;bot.expertDefenseState={active:true,outmatched:true};
bot.expertEvaluateCombatLaunch(g,{state:'waiting'});assert.equal(block,'home-defense');
const forge={id:()=>42,trainingQueue:()=>[]};
bot.builtByClass=()=>[forge];bot.isP3BoomDoctrine=()=>true;
const bank={food:600,wood:550,metal:300,stone:0};
const tech={_template:{affects:'Soldier',modifications:[{value:'Resistance/Armor'}],cost:{metal:100}}};
Object.assign(g,{currentPhase:()=>3,applyCiv:x=>x,getTemplate:()=>({cost:()=>({wood:200,metal:50})}),
 getResources:()=>bank,getOwnUnits:()=>troops.map(()=>({hasClass:()=>true})),findResearchers:()=>[forge],
 isResearching:()=>false,isResearched:()=>false,findAvailableTech:()=>[['a',tech],['b',tech]]});
assert(!bot.secondForgeResearchUseful(g));forge.trainingQueue=()=>[{technologyTemplate:'attack_melee'}];
assert(bot.secondForgeResearchUseful(g));bank.metal=260;assert(!bot.secondForgeResearchUseful(g));
bank.metal=300;g.findAvailableTech=()=>[['a',tech]];assert(!bot.secondForgeResearchUseful(g));
const best=fn('queueplanResearch','getBestResearchers');
g.ai.HQ.turnCache={expertResearchSites:new Set([42])};
g.findResearchers=()=>({hasEntities:()=>true,values:()=>[forge,{id:()=>43,trainingQueue:()=>[]}]});
forge.trainingQueue=()=>[];
assert.equal(best.call({metadata:{expertMilitaryTech:'p2'},template:{costSum:()=>100}},g)[0].id(),43);
console.log('PASS concurrent production, reserve, wave size and losses, threat detection, launch hold and forge spending');
const tags={plan:-1,expertCombatOwnerPlan:1,expertDecisionTraining:'soldier'};
const late={getMetadata:(_,k)=>tags[k],setMetadata:(_,k,v)=>tags[k]=v,hasClass:k=>k==='CitizenSoldier'};
vm.runInNewContext('({'+method('expertActivatePreownedMilitary')+'})',{...env,EXPERT_DEFENSE:'defense',Worker:{ROLE_WORKER:'worker'}})
 .expertActivatePreownedMilitary.call({HQ:{attackManager:{getPlan:()=>({name:1,isStarted:()=>true})}}},{getOwnUnits:()=>[late]});
assert.equal(tags.expertCombatOwnerPlan,-1);
assert.equal(tags.role,'worker');
