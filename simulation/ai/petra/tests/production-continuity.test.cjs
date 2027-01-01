const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=f=>fs.readFileSync(__dirname+'/../'+f+'.js','utf8').replace(/\r/g,'')
 .replace(/^import .*$/gm,'').replace(/export\s*\{[^}]*\};?/g,'');
const src=read('expertDecisionController');
const methods=['keepFruitAssignment','ownedFruitFor','applyFutureFarmerFieldCrews','trainerResearching',
 'expertSoldierWorkCount','queueExpertSoldierBatch','selectInfantrySoldier','pruneUnfundedStandbySoldierPlans',
 'fillIdleCombatTrainers','prioritizeIdleTrainers','specialTrainableCandidates','queueAthenianSpecialUnit',
 'unitPopulationCost','effectiveOperatingPopulationCap','expertQueuedPlanPopulation','operatingPopulationHeadroom',
 'trainerHasExpertSoldierWork','setExpertProductionReserves','trainExpertMilitary'].map(n=>{
 const i=src.indexOf('\n\t'+n+'(');assert(i>0,n);return src.slice(i,src.indexOf('\n\t}',i)+3);
});
const env={PlayerID:2,aiWarn:()=>{},getLandAccess:()=>1,entityPosition:e=>e.position(),hasClass:(e,k)=>e.hasClass(k),
  JOB_METADATA:'job',TASK_KEY:'task',PENDING_JOB_METADATA:'pending',jobResourceType:x=>x,isSupplyFull:()=>false,
  SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2,
  BUILDING_SPECS:{cleruchy:{template:'cleruchy'}},Worker:{ROLE_WORKER:'worker',ROLE_ATTACK:'attack'},
  collectWorkerMetrics:()=>({civilians:36}),
  TrainingPlan:function(g,type,metadata,number){Object.assign(this,{type,template:g.getTemplate(type),metadata,number,category:'unit'});}};
const api=vm.runInNewContext(['policy','state','economyPlanner','foodEfficiency'].map(f=>read('expertDecision/'+f)).join('\n')+
 '\n'+src.slice(src.indexOf('const CIVILIAN_ORDINAL'),src.indexOf('const EXPERT_FARM_ANGLE'))+
 '\n({planEconomy,housingDecision,mergePolicy,'+methods.join(',')+'})',env);
const facility=(id,types,items=[])=>({id:()=>id,trainingQueue:()=>items,trainableEntities:()=>types});
const cc=facility(1,['jav']),b=facility(2,['spear','sword','jav']),stable=facility(3,['horse']),
 researching=facility(4,['jav'],[{technologyTemplate:'training'}]);
const trainers=[cc,b,stable,researching];
const templates={jav:['Infantry+CitizenSoldier','CitizenSoldier','Ranged','Javelineer'],
 spear:['Infantry+CitizenSoldier','CitizenSoldier','Melee','Hoplite'],
 sword:['Infantry+CitizenSoldier','CitizenSoldier','Melee','Swordsman'],horse:['Cavalry']};
const plans=[];
const qs={citizenSoldier:{get plans(){return plans},set plans(v){plans.splice(0,plans.length,...v)},addPlan:p=>plans.push(p)}};
let pop=30,limit=50,doctrine;
const g={ai:{queues:qs,elapsedTime:400,queueManager:{changePriority(){}}},getPlayerCiv:()=>'athen',getPopulation:()=>pop,
 getPopulationLimit:()=>limit,getPopulationMax:()=>180,currentPhase:()=>1,getResources:()=>({food:800,wood:900,metal:0,stone:80}),
 getOwnUnits:()=>[],getOwnTrainingFacilities:()=>trainers,getEntityById:id=>trainers.find(e=>e.id()===id),
 isResearched:()=>false,isResearching:()=>false,isTemplateDisabled:()=>false,applyCiv:x=>x,
 getTemplate:type=>({available:()=>true,hasClasses:([k])=>templates[type]?.includes(k),cost:()=>type.includes('attack_melee')?
 {food:800,metal:200}:{food:60,wood:40,metal:['sword','spear'].includes(type)?20:0}})};
Object.assign(api,{HQ:{Config:{priorities:{}},getAccountedPopulation:()=>pop,territoryMap:{getOwner:p=>p[0]>10?0:2}},
 trainerIdleSince:{},strategyPolicyOverrides:()=>({}),trainingRallyTarget:()=>null,
 expertCombatTrainingOwner:()=>null,expertCombatOwnershipMetadata:()=>({}),isCityStateCiv:()=>true,
 ensureStrategicDoctrine:()=>({id:doctrine}),isP3BoomDoctrine:()=>false,structuresByTemplate:()=>[],
 builtByClass:(g,k)=>k==='Barracks'?[b,researching]:[{}],ccCivilianTrainingTarget:()=>36,
 firstBarracksSoldierBatchQueued:true});
for(doctrine of ['early_p1_rush','late_p1_rush','p2_tech_push','p3_boom_all_in']){
 plans.length=0;
 g.ai.elapsedTime=doctrine==='late_p1_rush'?400:100;
 api.trainExpertMilitary(g,qs,cc);
 api.fillIdleCombatTrainers(g,qs);
 assert.deepEqual(plans.map(p=>p.metadata.trainer),[1,2,3],doctrine);
 assert.equal(plans[1].type,'jav');
 assert.equal(plans[2].type,'horse');
 api.fillIdleCombatTrainers(g,qs);
 assert.equal(plans.length,3);
}
plans.unshift(new env.TrainingPlan(g,'spear',{trainer:2,expertDecisionLayer:true},1));
api.prioritizeIdleTrainers(g,qs);
assert.equal(plans.at(-1).type,'spear');
plans.length=0;
limit=180;pop=172;
for(const total of [0,1,2]){
 api.setExpertProductionReserves(g,{active:false},{total}, {}, {});
 assert.equal(api.operatingPopulationHeadroom(g),4*total);
}
pop=30;limit=30;api.trainExpertMilitary(g,qs,cc);assert.equal(plans.length,0);
const housing=api.housingDecision({time:203,structures:{house:1},foundations:{house:0},queued:{house:0},
 population:{used:30,queued:4,limit:40,max:180},housing:{activeMilitaryTrainers:1},food:{}},api.mergePolicy());
assert(housing.needed);
const people=Array.from({length:5},(_,id)=>{
 const meta={job:'wood',expertDecisionCivilianOrdinal:id+1};
 return {id:()=>id,meta,position:()=>[0,0],isBuilder:()=>true,hasClass:k=>k==='Civilian',
 getMetadata:(p,k)=>meta[k],setMetadata:(p,k,v)=>meta[k]=v};
});
const supply=id=>({id:()=>id,position:()=>[id,0],resourceSupplyAmount:()=>400,hasClass:()=>false});
g.getOwnUnits=()=>people;g.getEntityById=supply;
people[0].meta.expertDecisionNaturalFoodLock='9,12';people[1].meta.expertDecisionPermanentFarmId=90;
api.workerActualResource=()=> 'wood';api.depositBeforeResourceRetarget=()=>false;
api.ensureLegalGatherOrder=(g,e,s)=>{assert.equal(s.id(),9);return {status:'ISSUED'};};
assert(api.keepFruitAssignment(g,people[0],1));
const result=api.applyFutureFarmerFieldCrews(g,{state:{food:{totalNaturalRemaining:800}},actions:[{type:'BUILD',kind:'field'}]});
assert.deepEqual(Array.from(result.actions[0].requiredBuilderIds),[2,3,4]);
assert(people.slice(2).every(e=>e.meta.job==='food_owned'));
people[0].meta.expertDecisionNaturalFoodLock='12';
assert.equal(api.keepFruitAssignment(g,people[0],1),false);
console.log('PASS four strategies, empty trainers, research, queue priority, siege space, housing, field reuse and fruit ownership');
g.getPopulationMax=()=>300;pop=200;limit=220;
assert.equal(api.operatingPopulationHeadroom(g),20);
pop=292;limit=300;
api.setExpertProductionReserves(g,{active:false},{total:0},{},{});
assert.equal(api.operatingPopulationHeadroom(g),0);
console.log('PASS training follows 300-pop match limit with two siege slots');
