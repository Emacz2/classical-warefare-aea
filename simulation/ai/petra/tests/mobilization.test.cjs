const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=name=>fs.readFileSync(__dirname+'/../'+name+'.js','utf8').replace(/\r/g,'');
const src=read('expertDecisionController'), atk=read('attackManager');
const names=['assignFarmWorker','keepLiveWood','updateRushWood','rushWoodCrew','strategyPolicyOverrides','ccCivilianTrainingTarget','currentCivilianCap'];
const methods=names.map(name=>{
 const start=src.indexOf('\n\t'+name+'(');assert(start>0,name);
 return src.slice(start,src.indexOf('\n\t}',start)+3);
});
const fn=atk.indexOf('AttackManager.prototype.expertP1RushLaunchDecision =');
const ctx={PlayerID:2,aiWarn:()=>{},AttackPlan:{TYPE_RUSH:'Rush'},difficulty:{EXPERT:6},
 Worker:{SUBROLE_GATHERER:'gatherer'},isExpertBuildingSiegeEntity:()=>false,
 SquareVectorDistance:(p,q)=>(p[0]-q[0])**2+(p[1]-q[1])**2,
 hasClass:(e,k)=>e.hasClass(k),entityPosition:e=>e?.position(),getLandAccess:()=>1,
 isSupplyFull:(_,f)=>f.resourceSupplyNumGatherers()>=f.maxGatherers(),
 currentTargetId:e=>e.target,hasLiveGatherOrder:(e,id)=>e.target===id,
 policyOverridesForDoctrine:d=>({civilianCap:d.softCivilianCap}),collectWorkerMetrics:()=>({civilians:34})};
for(const k of ['FARM_LOCK','NATURAL_FOOD_LOCK','EXPERT_FUTURE_FARMER','EXPERT_FUTURE_FARM_TASK','TASK_KEY',
 'PENDING_JOB_METADATA','JOB_METADATA','SUPPLY_ID','FOOD_SITE','FOOD_SITE_CHANGED_AT','FOOD_PREVIOUS_SITE','FOOD_HOME_FARMSTEAD'])ctx[k]=k;
const api=vm.runInNewContext(read('expertDecision/policy').replace(/^export .*$/gm,'')+
 '\nconst AttackManager=function(){};\n'+atk.slice(fn,atk.indexOf('\n};',fn)+3)+
 '\n({gate:AttackManager.prototype.expertP1RushLaunchDecision,'+methods.join(',')+'})',ctx);
const doctrine={id:'early_p1_rush',rushes:1,rushSize:20,softCivilianCap:34};
const enemy=(k,x)=>({id:()=>101,position:()=>[x,0],attackTypes:()=>['Melee'],owner:()=>1,hasClass:c=>c===k});
let target=enemy('Farmstead',0), defenses=[],near=6,reinforce=4,upgrade=false;
const plan={expertAuthorityOwned:true,target,targetPlayer:1,targetPos:[0,0],unitCollection:Array(20).fill(enemy('Infantry',0))};
const HQ={expertDoctrine:doctrine,expertDecisionController:api,attackManager:{upcomingAttacks:{Rush:[plan]}},territoryMap:{getOwner:p=>p[0]>=0?2:0}};
const g={ai:{HQ,elapsedTime:350},currentPhase:()=>1,getPlayerCiv:()=>'athen',isResearched:()=>upgrade,
 getEnemyUnits:()=>[...Array(near).fill(enemy('Infantry',1)),...Array(reinforce).fill(enemy('Infantry',120))],
 getEnemyStructures:()=>defenses,sharedScript:{playersData:[{}, {popCount:40}]},getEntityById:()=>target};
Object.assign(api,{HQ,Config:{difficulty:6},ensureStrategicDoctrine:()=>doctrine});
const gate=()=>api.gate(g,plan);
assert.equal(gate().reason,'exposed-before-melee');
plan.unitCollection.pop();assert(!gate().launch);plan.unitCollection.push(enemy('Infantry',1));
defenses=[enemy('Tower',10)];assert(!gate().launch);defenses=[];
plan.target=enemy('CivCentre',0);assert(!gate().launch);plan.target=target;
reinforce=20;assert(!gate().launch);reinforce=4;
g.sharedScript.playersData[1].popCount=80;assert(!gate().launch);g.sharedScript.playersData[1].popCount=40;
api.expertDefenseState={active:true};assert(!gate().launch);api.expertDefenseState.active=false;
target=undefined;assert(!gate().launch);target=plan.target;
doctrine.id='late_p1_rush';plan.unitCollection=Array(52).fill(enemy('Infantry',1));assert(!gate().launch);
upgrade=true;assert(gate().launch);doctrine.id='early_p1_rush';upgrade=false;
const worker=id=>({id:()=>id,meta:{},position:()=>[0,0],hasClass:k=>k==='Civilian',
 getMetadata(_,k){return this.meta[k]},setMetadata(_,k,v){this.meta[k]=v},
 unitAIState(){return this.target?'INDIVIDUAL.GATHER.APPROACHING':'INDIVIDUAL.IDLE'}});
const civs=Array.from({length:34},(_,i)=>worker(i+1));
let food=600,wood=120,service=true;
g.getOwnUnits=()=>civs;g.getResources=()=>({food,wood});
api.builtByClass=()=>Array(6);api.findUsableServicedWoodWorksite=()=>service;
const pulse=()=>api.updateRushWood(g,doctrine,1);
service=false;pulse();assert(!api.rushWood);service=true;food=240;pulse();assert(!api.rushWood);
food=600;wood=400;pulse();assert(!api.rushWood);wood=120;
plan.unitCollection=Array(11);pulse();assert(!api.rushWood);plan.unitCollection=Array(12);pulse();
assert.equal(api.ccCivilianTrainingTarget(g),40);
civs.push(...Array.from({length:6},(_,i)=>worker(i+35)));
for(let i=0;i<5;i++)civs[i].meta.expertOverflowUntil=370;
civs[0].meta.FARM_LOCK=100;civs[1].meta.NATURAL_FOOD_LOCK='1';
const roster=civs.map(e=>({id:String(e.id()),ordinal:e.id()})),byId=new Map(civs.map(e=>[String(e.id()),e]));
assert.deepEqual([...api.rushWoodCrew(g,roster,byId)],[3,4,35,36,37,38,39,40]);
g.ai.elapsedTime=456;pulse();assert.equal(api.currentCivilianCap(g),34);pulse();assert(!api.rushWood.active);
const supply=(id,x,type='food')=>({id:()=>id,position:()=>[x,0],resourceSupplyAmount:()=>100,
 resourceSupplyType:()=>({generic:type}),resourceSupplyNumGatherers:()=>4,maxGatherers:()=>5});
const A=supply(100,1),B=supply(101,3),w=worker(9),other=worker(10);
const group=Array.from({length:8},(_,i)=>{const e=worker(i+1);e.meta.FARM_LOCK=i<4?100:101;return e});
g.getOwnUnits=()=>[...group,w,other];api.builtByClass=()=>[A,B];api.diagnoseWorkerOrder=()=>{};
let orders=0;api.depositBeforeResourceRetarget=()=>false;
api.ensureLegalGatherOrder=(_,e,f)=>{++orders;e.target=f.id();return {status:'ISSUED'}};
const farm=e=>api.assignFarmWorker(g,e,1);
assert(farm(w));assert.equal(w.target,100);assert.equal(w.meta.FARM_LOCK,undefined);
assert(farm(other));assert.equal(other.target,101);
group[7].meta.FARM_LOCK=undefined;
for(let i=0;i<20;i++){g.ai.elapsedTime+=1.6;assert(farm(w))}
assert.equal(orders,2);assert.equal(w.target,100);
A.resourceSupplyAmount=()=>0;assert(farm(w));assert.equal(w.target,101);
let tree=supply(300,4,'wood');g.getEntityById=()=>tree;w.target=300;w.meta.SUPPLY_ID=123;
api.resourceDropsiteForSupply=()=>true;assert(api.keepLiveWood(g,w,1));assert.equal(w.meta.SUPPLY_ID,300);
assert(!api.keepLiveWood(g,w,1,300));tree=supply(300,-1,'wood');assert(!api.keepLiveWood(g,w,1));
tree=supply(300,4,'wood');api.resourceDropsiteForSupply=()=>false;assert(!api.keepLiveWood(g,w,1));
console.log('PASS early rush safety, civilian mobilization, overflow walkers and serviced tree retention');
// Recreate two recorded force snapshots with a live exposed economic target.
// Target type and positions within each radius are assumptions, not replay state.
let distant=17;
g.getEnemyUnits=()=>[...Array(near).fill(enemy('Infantry',1)),...Array(reinforce).fill(enemy('Infantry',120)),...Array(distant).fill(enemy('Infantry',240))];
g.getEntityById=()=>target;defenses=[enemy('Barracks',100)];near=6;reinforce=3;
g.sharedScript.playersData[1].popCount=55;plan.unitCollection=Array(25).fill(enemy('Infantry',1));g.ai.elapsedTime=367;
assert(!gate().launch,'population safety still applies');
distant=19;reinforce=4;plan.unitCollection=Array(28).fill(enemy('Infantry',1));g.ai.elapsedTime=383;
assert.equal(gate().reason,'exposed-before-melee');
api.rushWood=undefined;api.builtByClass=()=>Array(6);g.getOwnUnits=()=>civs.slice(0,34);
food=399;wood=114;g.ai.elapsedTime=335;pulse();assert.equal(api.currentCivilianCap(g),38);
food=576;wood=128;g.ai.elapsedTime=383;pulse();assert.equal(api.currentCivilianCap(g),40);
food=200;pulse();assert.equal(api.currentCivilianCap(g),34);
console.log('PASS simulated early wood shortage and 25/28 attacker safety checks');
