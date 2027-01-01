const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict');
const load=f=>fs.readFileSync(__dirname+'/../'+f+'.js','utf8').replace(/\r/g,'').replace(/^import .*$/gm,'').replace(/export function/g,'function');
const src=load('expertDecisionController');
const names=['effectiveOperatingPopulationCap','recordExpertConstruction','checkConstructionQueue','retryStalledFieldTask','fieldSiteBlocked',
 'cancelQueuedConstructionTask','affordableNewFields','farmsteadForNextField','resizeIdleBatches','reportTrainerDelays','trainerResearching'];
const methods=names.map(n=>{const i=src.indexOf('\n\t'+n+'(');assert(i>0,n);return src.slice(i,src.indexOf('\n\t}',i)+3)});
const logs=[], spec={field:{queue:'field',template:'field'},gymnasium:{queue:'militaryBuilding'}};
let blocked=false,carrying=false,issued=0,bank={wood:90,food:70},pop=30,limit=50,room=1;
const ctx={aiWarn:x=>logs.push(x),PlayerID:2,mergePolicy:()=>({}),BUILDING_SPECS:spec,
 Engine:{ProfileStart(){},ProfileStop(){}},entityPosition:e=>e.position(),getLandAccess:()=>1,
 hasClass:(e,k)=>e.hasClass(k),createObstructionMap(){},createPetraPlacementPorts:()=>({snapToLegalPosition:p=>blocked?undefined:p}),
 ConstructionPlan:function(g,type,metadata,position){Object.assign(this,{type,metadata,position});return true}};
ctx.ConstructionPlan.prototype.onStart=()=>{};
const [api,Fixed]=vm.runInNewContext(load('expertFixedConstructionPlan')+'\n[({'+methods.join(',')+'}),ExpertFixedConstructionPlan]',ctx);
const builder={id:()=>7,position:()=>[1,1],isBuilder:()=>true,resourceCarrying:()=>carrying?[{amount:20}]:[],
 construct(){assert.equal(api.taskStartedAt.f,undefined);issued++}};
const field={plans:[]}, queues={field,militaryBuilding:{plans:[]}}, accounts={field:{wood:40,canAfford:()=>false}};
const hq={turnCache:{},expertDecisionController:api,territoryMap:{getOwner:()=>2},getAccountedPopulation:()=>pop};
const g={ai:{HQ:hq,elapsedTime:0,queues,accessibility:{getAccessValue:()=>1},queueManager:{accounts,getAvailableResources:()=>({wood:bank.wood-40})}},
 getResources:()=>bank,getEntityById:()=>builder,applyCiv:x=>x,getTemplate:()=>({cost:()=>({wood:100})}),
 getPopulation:()=>pop,getPopulationMax:()=>180,getPopulationLimit:()=>limit};
Object.assign(api,{HQ:hq,taskStartedAt:{},activeTaskBuildIntent:{f:{queuedAt:0,farmsteadId:12}},activeFieldTasks:['f'],
 taskDiagnostics:{},pendingFieldPositions:{f:[3,4]},pendingFieldAngles:{f:0},fieldPlacementFailures:{},failedFieldPositions:[],
 foundationTracker:{remove(){}},adoptOrphanFoundation:()=>false,fieldRequestAt:()=>({}),releaseFutureFieldReservations(){},releaseConstructionTeam(){}});
const plan=new Fixed(g,'field',{expertTaskId:'f',expertBuilderId:7,base:1},[3,4]);
plan.getCost=()=>({wood:100});
field.plans.push(plan);
const wait=()=>api.checkConstructionQueue(g,'field','f'), retry=()=>api.retryStalledFieldTask(g,'f',{state:'awaiting-foundation'});
for(const t of [0,8,16,100]){g.ai.elapsedTime=t;assert(!wait());assert(!retry());assert.equal(field.plans.length,1)}
assert.equal(api.activeTaskBuildIntent.f.waitReason,'resources-wood');
assert.equal(api.affordableNewFields(g),0);
bank.wood=299; assert.equal(api.affordableNewFields(g),1);wait();assert.equal(api.activeTaskBuildIntent.f.waitReason,'allocation');
carrying=true;wait();assert.equal(api.activeTaskBuildIntent.f.waitReason,'builder');
carrying=false;field.plans.shift().start(g);assert.equal(issued,1);assert.equal(api.taskStartedAt.f,100);
g.ai.elapsedTime=107;assert(!retry());g.ai.elapsedTime=108;assert(retry());assert.equal(api.failedFieldPositions.length,0);
api.activeTaskBuildIntent.f={farmsteadId:12,issuedBy:7};api.taskStartedAt.f=100;api.pendingFieldPositions.f=[3,4];blocked=true;
assert(retry());assert.equal(api.failedFieldPositions.length,1);
api.activeTaskBuildIntent.f={queuedAt:0};queues.militaryBuilding.plans.push(plan);
assert(!api.checkConstructionQueue(g,'gymnasium','f'));assert.equal(api.taskStartedAt.f,undefined);
carrying=true;api.checkConstructionQueue(g,'gymnasium','f');g.ai.elapsedTime+=31;
assert(api.checkConstructionQueue(g,'gymnasium','f'));assert.equal(queues.militaryBuilding.plans.length,0);
const hub=(id,n,d)=>({farm:{id:()=>id},slots:[[1,1]],builtFieldCount:n,homeDemand:d});
const hubs=[hub(1,3,0),hub(2,1,0)];api.farmCapacitySnapshot=()=>({hubs});
assert.equal(api.farmsteadForNextField(g,1),hubs[1]);hubs[0].homeDemand=1;assert.equal(api.farmsteadForNextField(g,1),hubs[0]);
assert.equal(api.farmsteadForNextField(g,1,0,2),hubs[1]);
const items=[],cc={id:()=>4,trainingQueue:()=>items};
g.getEntityById=()=>cc;g.getOwnTrainingFacilities=()=>[cc];
api.operatingPopulationHeadroom=()=>room;api.specialTrainableCandidates=()=>[{type:'soldier',cost:{food:60}}];api.unitPopulationCost=()=>1;
const batch={metadata:{trainer:4,expertDecisionLayer:true,expertDecisionTraining:'civilian'},template:{cost:()=>({food:60})},number:4,getCost(){return {food:60*this.number}}};
queues.villager={plans:[batch]};
api.resizeIdleBatches(g,queues);assert.equal(batch.number,1);
function reason(expected){api.reportTrainerDelays(g,queues,cc);assert.equal(api.trainerDelays[4]?.reason,expected)}
reason('ready');queues.villager.plans=[];reason('unexplained');bank.food=0;reason('resources');
items.push({technologyTemplate:'phase_town'});reason('research');items.pop();limit=pop;reason('housed');
limit=180;pop=172;api.expertStrategicPopulationReserve=8;reason('siege-reserve');
pop=171;bank.food=70;reason('unexplained');items.push({unitTemplate:'soldier'});reason(undefined);
console.log('PASS dispatch timing, field budget, obstruction recheck, builder recovery, hubs, batch resize and trainer states');
