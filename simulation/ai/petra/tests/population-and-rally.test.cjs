const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=n=>fs.readFileSync(__dirname+'/../'+n+'.js','utf8').replace(/\r/g,'');
const src=read('expertDecisionController');
const names=['researchAtProductionCap','setExpertProductionReserves','missingChampionSlots','unitPopulationCost','operatingPopulationHeadroom',
 'expertQueuedPlanPopulation','effectiveOperatingPopulationCap','updateExpertCapState','clearBlockedExpertBatch',
 'canBreakSiegeLock','restoreExpertCCRally','researchExpertHopliteTradition','pruneOrdinaryTrainingForSiege',
 'expertEnsureCombatPlan','expertEvaluateCombatLaunch','queueAthenianSpecialUnit'];
const methods=names.map(name=>{
 const i=src.indexOf('\n\t'+name+'(');assert(i>=0,name);
 return src.slice(i,src.indexOf('\n\t}',i)+3);
});
const api=vm.runInNewContext(read('expertDecision/policy').split('export {')[0]+'\n({'+methods.join(',')+'})',{
 PlayerID:2,aiWarn:()=>{},getLandAccess:()=>1,entityPosition:e=>e.position(),hasClass:(e,c)=>e.hasClass(c),
 SquareVectorDistance:(a,b)=>(a[0]-b[0])**2,Worker:{ROLE_ATTACK:'attack'},
 AttackPlan:{STATE_UNEXECUTED:0,TYPE_DEFAULT:'Attack',TYPE_RUSH:'Rush'},
 ResearchPlan:function(g,type){this.type=type;this.category="technology";},TrainingPlan:function(g,type,metadata,number){Object.assign(this,{type,metadata,number,category:'unit'});}
});
const site=(c,x)=>({hasClass:k=>k===c,position:()=>[x,0],id:()=>x});
const cc=site('CivCentre',1),wood=site('Wood',2),berry=site('Food',3),store=site('Storehouse',100);
const queue=()=>({plans:[],hasQueuedUnits(){return this.plans.length>0},addPlan(p){this.plans.push(p)}});
const qs={citizenSoldier:queue(),minorTech:queue()};
let phase=2,pop=168,limit=180,siege={total:0,existing:0},engine=[],live=[],orders=[],cancelled=[];
const meta={};
Object.assign(cc,{trainingQueue:()=>engine,getMetadata:(_,k)=>meta[k],setMetadata:(_,k,v)=>meta[k]=v,
 setRallyPoint:(t,j)=>orders.push([t.id(),j]),unsetRallyPoint:()=>orders.push('unset'),stopProduction:id=>cancelled.push(id)});
const enemy={state:'active',popCount:115};
const g={getPopulation:()=>pop,getPopulationLimit:()=>limit,getPopulationMax:()=>180,currentPhase:()=>phase,
 getPlayerCiv:()=>'athen',isPlayerEnemy:id=>id===1,getOwnUnits:()=>live,getOwnTrainingFacilities:()=>[cc],
 getEnemyStructures:()=>[site('CivCentre',320),store],sharedScript:{playersData:[{},enemy]},
 getEntityById:id=>id===2?wood:berry,ai:{elapsedTime:800,queues:qs,queueManager:{addQueue:n=>qs[n]??=queue(),changePriority(){}}},
 getTemplate:type=>({hasClasses:a=>type==='hero'?a.includes('Hero'):type==='champ'&&a.includes('Champion+Infantry'),
 _template:{Cost:{Population:type==='ram'?4:1}}}),isResearching:()=>false,isResearched:()=>false,
 getResources:()=>({food:1500,wood:1500,stone:300,metal:350}),findAvailableTech:()=>[['citystate/hoplite_tradition',{_template:{cost:{food:100}}}]]};
const bot={...api,HQ:{Config:{priorities:{}},getAccountedPopulation:()=>pop,attackManager:{expertReserveCombatCount:()=>123,
 expertRushLocalBalance:()=>({enemyCombat:0})}},isP3BoomDoctrine:()=>true,expertCombatTargetPlayer:()=>1,findCC:()=>cc,
 builtByClass:()=>[cc,cc],foundationsByClass:()=>[],strategyPolicyOverrides:()=>({}),ensureStrategicDoctrine:()=>({id:'p3_boom_all_in'}),
 expertBuildingSiegeStatus:()=>siege,trainingRallyTarget:(_,c,j)=>j==='wood'?wood:berry,expertCombatPlans:()=>[],
 finishingState:()=>({active:false}),expertRelevantMilitaryTechStatus:()=>({complete:false}),p3BoomIphicratesReady:()=>true,
 lowestEnemyPopulation:()=>115,expertObservedTechCount:()=>({completed:5}),placementFailureCounts:{},
 createExpertCombatPlan:()=>true,expertAuthorizeCombatLaunch:(g,p,r)=>p.reason=r,trainerHasExpertSoldierWork:()=>false,
 expertCombatOwnershipMetadata:()=>({})};
const slots=()=>bot.operatingPopulationHeadroom(g);
const soldier={category:'unit',metadata:{expertDecisionTraining:'soldier'},type:'inf',number:2};
bot.setExpertProductionReserves(g,{active:false},siege,{active:false},{active:false});
assert.equal(bot.expertStrategicPopulationReserve,8); assert.equal(bot.expertChampionReserve,4);
assert.equal(slots(),0);assert.equal(bot.operatingPopulationHeadroom(g,false,false,true),4);
assert.equal(bot.operatingPopulationHeadroom(g,true),12);
limit=152;pop=150;assert.equal(slots(),2);limit=180;pop=168;
qs.citizenSoldier.plans.push(soldier);
assert.equal(bot.pruneOrdinaryTrainingForSiege(g,qs),1);
live=[site('Champion',1)];live[0].hasClass=c=>['Champion','Infantry'].includes(c);
engine=[{unitTemplate:'champ',count:1}];qs.citizenSoldier.plans.push({...soldier,type:'champ'});
assert.equal(bot.missingChampionSlots(g),0);
qs.citizenSoldier.plans=[];live=[];phase=3;
assert.equal(bot.setExpertProductionReserves(g,{active:true,desiredSiege:2},{total:1,existing:1},{},{}),4);
assert.equal(bot.unitPopulationCost(g,'hero'),0);
pop=180;engine=[{unitTemplate:'inf',id:4,metadata:soldier.metadata},{unitTemplate:'hero',id:5,metadata:soldier.metadata},
 {unitTemplate:'ram',id:6,metadata:{expertDecisionTraining:'siege'}},{technologyTemplate:'tech',id:7}];
qs.citizenSoldier.plans.push(soldier);
bot.updateExpertCapState(g,qs);assert.deepEqual(cancelled,[4]);assert.equal(qs.citizenSoldier.plans.length,0);
assert(!bot.queueAthenianSpecialUnit(g,qs,cc,{type:'hero',cost:{}},'p3-hero-iphicrates'));
engine=[]; // Research completed. Hero still fits at full population.
assert(bot.queueAthenianSpecialUnit(g,qs,cc,{type:'hero',cost:{}},'p3-hero-iphicrates'));
assert.equal(bot.expertQueuedPlanPopulation(g),0);
assert(bot.researchExpertHopliteTradition(g,qs,{}));assert(!bot.researchExpertHopliteTradition(g,qs,{}));
assert.equal(qs.expertHopliteTradition.plans.length,1);
g.findAvailableTech=()=>['citystate/hoplite_tradition','iphicrates_reforms','siege_health'].map(n=>[n,{_template:{cost:{food:100}}}]);
g.findResearchers=()=>[{trainingQueue:()=>[]}];
bot.researchAtProductionCap(g,qs);
assert.equal(qs.expertCapResearch.plans[0].type,'siege_health');
bot.researchAtProductionCap(g,qs);assert.equal(qs.expertCapResearch.plans.length,1);
assert(!bot.canBreakSiegeLock(g,siege,100));g.ai.elapsedTime+=50;
assert(!bot.canBreakSiegeLock(g,siege,79));assert(!bot.canBreakSiegeLock(g,{total:1},100));
bot.expertDefenseState={active:true};assert(!bot.canBreakSiegeLock(g,siege,100));bot.expertDefenseState.active=false;
enemy.popCount=160;assert(!bot.canBreakSiegeLock(g,siege,100));enemy.popCount=115;
assert(bot.expertEnsureCombatPlan(g));
const plan={type:'Attack',targetPlayer:1,state:0,unitCollection:{length:100},expertAuthorityOwned:true};
bot.expertEvaluateCombatLaunch(g,plan);assert.equal(plan.reason,'p3-siege-lock-relief');assert.equal(plan.target,store);
pop=limit=145;bot.updateExpertCapState(g,qs);assert.deepEqual(cancelled,[4]);assert.equal(bot.expertFullSince,undefined);
pop=9;g.ai.elapsedTime=0;engine=[];bot.restoreExpertCCRally(g,cc);bot.restoreExpertCCRally(g,cc);
assert.deepEqual(orders,[[2,'gather']]);
meta.expertPassThroughRally=true;engine=[{metadata:{expertRallyCommand:'gather',expertRallyJob:'food'}}];
bot.restoreExpertCCRally(g,cc);assert.deepEqual(orders.at(-1),[3,'gather']);
meta.expertPassThroughRally=true;engine=[{metadata:{garrisonType:'safe'}}];bot.restoreExpertCCRally(g,cc);
assert.deepEqual(orders.at(-1),[1,'garrison']);
console.log('PASS population budgets, zero-pop hero, blocked training, tech deduplication, both emergency gates and CC rally');
