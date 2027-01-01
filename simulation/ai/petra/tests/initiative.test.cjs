const assert = require("node:assert/strict"), fs = require("node:fs"), vm = require("node:vm");
const read = n => fs.readFileSync(__dirname+"/../"+n+".js","utf8").replace(/\r/g,"");
const src = read("expertDecisionController");
function method(n) {
 const start=src.indexOf("\n\t"+n+"(");
 assert(start>0,n);
 return src.slice(start,src.indexOf("\n\t}",start)+3);
}
function proto(file,name) {
 const s=read(file),i=s.indexOf(".prototype."+name+" = function");
 assert(i>=0,name);
 return s.slice(s.indexOf("function",i),s.indexOf("\n};",i)+2);
}
const env={ PlayerID:2,TASK_KEY:"expertDecisionTaskId",EXPERT_DEFENSE:"expertDefenseMobilized",
 EXPERT_DEFENSE_ORDER_AT:"orderAt",EXPERT_DEFENSE_ORDER_STAGE:"orderStage",
 AttackPlan:{TYPE_DEFAULT:"Attack",TYPE_RUSH:"Rush",STATE_UNEXECUTED:"unexecuted"},
 getLandAccess:(_g,e)=>e.access??1,aiWarn(){},isExpertBuildingSiegeEntity:()=>false,
 SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2,
 commitBuilders:(crew,id)=>crew.forEach(e=>e.setMetadata(2,"expertDecisionTaskId",id)) };
const methods=["planExpertArsenal","tryExpertOpportunity","interceptExpertMarch","clearExpertDefense","expertAttachEntityToPlan",
 "expertAuthorizeCombatLaunch","recordExpertConstruction","retryStalledBarracksTask"];
const api=vm.runInNewContext(read("expertDecision/policy").split("export {")[0]+"\n"+
 read("expertDecision/combatExchange").split("export {")[0]+"\n({"+
 methods.map(method).join(",")+",expertP1TimingWindowDecision:"+proto("attackManager","expertP1TimingWindowDecision")+
 ",getExplicitBuilder:"+proto("expertFixedConstructionPlan","getExplicitBuilder")+"})",env);
function unit(i,x=0) {
 const tags={plan:-1};
 return {id:()=>i,owner:()=>2,position:()=>[x,0],attackTypes:()=>["Melee"],healthLevel:()=>1,
  hasClass:k=>["Melee","Infantry","CitizenSoldier"].includes(k),isBuilder:()=>true,
  getMetadata:(_,k)=>tags[k],setMetadata:(_,k,v)=>tags[k]=v,tags};
}
const building=(k,x)=>({position:()=>[x,0],hasClass:t=>t===k});
const cc=building("CivCentre",0);
function scenario(pop=129,enemyPop=57,count=81) {
 const own=Array.from({length:count},(_,i)=>unit(i)),foes=Array.from({length:22},(_,i)=>unit(i,380));
 const structures=[building("CivCentre",380)], plans=[];
 const game={ai:{elapsedTime:671},sharedScript:{playersData:[{}, {popCount:enemyPop}]},currentPhase:()=>2,
  isPlayerEnemy:i=>i===1,getPopulation:()=>pop,getOwnUnits:()=>own,getEnemyStructures:()=>structures,getEnemyUnits:()=>foes};
 const manager={Config:{difficulty:6},expertP1TimingWindowDecision:api.expertP1TimingWindowDecision,
  expertRushLocalBalance:()=>({enemyCombat:0}),startedAttacks:{Attack:[]}};
 const bot={...api,HQ:{attackManager:manager},expertDefenseState:{active:false},expertCombatPlans:()=>plans,
  expertCombatTargetPlayer:()=>1,combatStrength:e=>e.power||1,isCombatUnit:()=>true,expertBuildingSiegeStatus:()=>({existing:0}),
  createExpertCombatPlan(){
   const members=[];members.updateEnt=e=>members.push(e);
   const p={name:0,state:"unexecuted",type:"Attack",expertAuthorityOwned:true,unitCollection:members,
    authorizeExpertLaunch(reason){this.expertLaunchAuthorized=true;this.reason=reason;return true;}};
   plans.push(p);return p;
  }};
 return {game,own,foes,structures,plans,bot,manager,run:()=>bot.tryExpertOpportunity(game,cc)};
}
env.difficulty={EXPERT:6};
let s=scenario();
s.bot.expertDefenseState={active:true,stage:"engage",enemy:1,peak:94,responseIds:[80,79]};
assert(!s.run());
s.bot.clearExpertDefense(s.game);
assert(s.run());
assert.equal(s.plans[0].reason,"counterattack");
assert.equal(s.plans[0].unitCollection.length,69);
assert.equal(s.plans[0].unitCollection[0].id(),79);
assert.equal(s.own.filter(e=>e.tags.plan===-1).length,12);
assert(!s.run());
s=scenario(143,77,89);assert(s.run());assert.equal(s.plans[0].reason,"dominance");
s=scenario(143,105,89);assert(!s.run());
s=scenario(143,105,89);s.bot.expertCounterWindow={peak:130,until:700,enemy:1,ids:[]};assert(s.run());
for (const change of [
 s=>s.structures.push(building("Tower",370),building("Fortress",390)),
 s=>s.foes.forEach(e=>e.power=5), s=>s.structures[0].access=2, s=>s.manager.expertReboomUntil=690,
 s=>s.game.sharedScript.playersData[1].state="defeated",s=>s.own.slice(0,35).forEach(e=>e.tags.expertDecisionTaskId="site"),
 s=>s.own.slice(0,35).forEach(e=>e.healthLevel=()=>0.4),s=>s.foes.push(...Array.from({length:55},(_,i)=>unit(i,380)))
]) {
 s=scenario();change(s);assert(!s.run(),change.toString());assert.equal(s.plans.length,0);
 assert(s.own.every(e=>e.tags.plan===-1));
}
s=scenario(176,131,115);
const march={name:0,type:"Attack",state:"walking",isStarted:()=>true,expertAuthorityOwned:true,
 unitCollection:s.own.slice(0,100),Abort(){this.unitCollection.forEach(e=>e.tags.plan=-1)}};
march.unitCollection.forEach(e=>e.tags.plan=0);
s.manager.startedAttacks.Attack=s.plans;s.plans.push(march);
const intercept=(count)=>s.bot.interceptExpertMarch(s.game,cc,{count,strength:count},s.own);
assert(!intercept(11));assert.equal(s.plans.length,1);
march.unitCollection.forEach(e=>e.position=()=>[300,0]);assert.equal(intercept(58).length,0);
march.unitCollection.forEach(e=>e.position=()=>[60,0]);assert.equal(intercept(58).length,100);
assert.equal(s.plans.length,0);assert(s.own.every(e=>e.tags.plan===-1));
const id="expert:arsenal:1",builder=unit(7),g={ai:{elapsedTime:90},getEntityById:()=>builder};
const fixed={metadata:{expertDecisionKind:"arsenal",expertBuilderId:7,expertTaskId:id}};
builder.tags.plan=3;assert(!api.getExplicitBuilder.call(fixed,g));
builder.tags.plan=-1;assert.equal(api.getExplicitBuilder.call(fixed,g),builder);
let removed=0;
const site={...api,activeTaskBuildIntent:{[id]:{queuedAt:0}},taskStartedAt:{},activeTaskByKind:{arsenal:id},
 pendingWoodSelectionByTask:{},taskDiagnostics:{},findQueuedTask:()=>false,adoptOrphanFoundation:()=>false,
 foundationTracker:{get:()=>({position:[100,0]}),remove:()=>removed++},releaseConstructionTeam(){},cancelQueuedConstructionTask:()=>0};
site.recordExpertConstruction(g,id,7);
assert.equal(builder.tags.expertDecisionTaskId,id);
const retry=t=>{g.ai.elapsedTime=90+t;return site.retryStalledBarracksTask(g,id,{state:"awaiting-foundation"},"arsenal")};
builder.unitAIState=()=>"INDIVIDUAL.REPAIR.APPROACHING";
for(let t=6;t<=54;t+=6){builder.position=()=>[t,0];assert(!retry(t));}
site.adoptOrphanFoundation=()=>true;assert(!retry(70));assert.equal(removed,0);
site.adoptOrphanFoundation=()=>false;assert(retry(72));assert.equal(removed,1);
site.activeTaskBuildIntent[id]={issuedBy:7};site.taskStartedAt[id]=90;g.getEntityById=()=>undefined;
assert(!retry(5));assert(retry(6));
console.log("PASS initiative, defense handoff, safe holds, builder validation and stall recovery");
const boom={...api,HQ:{phasing:3,canBuild:()=>true},activeTaskByKind:{},expertDefenseState:{active:false},
 isP3BoomDoctrine:()=>true,builtByClass:()=>[],foundationsByClass:()=>[],effectiveOperatingPopulationCap:()=>180};
const bank={food:600,wood:400,metal:100,stone:100};
const town={currentPhase:()=>2,applyCiv:t=>t,getPopulation:()=>143,getResources:()=>bank,
 getTemplate:()=>({available:()=>true,cost:()=>({wood:200,stone:100})})};
const prepare=(actions=[])=>boom.planExpertArsenal(town,{actions},{active:false},{}).actions;
assert.equal(prepare().length,1);
assert.equal(prepare(prepare()).length,1);
bank.wood=399;assert.equal(prepare().length,0);
bank.wood=500;boom.activeTaskByKind.arsenal="pending";assert.equal(prepare().length,0);
delete boom.activeTaskByKind.arsenal;boom.expertDefenseState.active=true;assert.equal(prepare().length,0);
boom.expertDefenseState.active=false;town.getTemplate=()=>({available:()=>false});assert.equal(prepare().length,0);
console.log("PASS early arsenal availability, funding, safety and duplicate guards");
