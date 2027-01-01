const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const read=f=>fs.readFileSync(__dirname+"/../"+f+".js","utf8").replace(/\r/g,"")
  .replace(/^import .*$/gm,"").replace(/export\s*\{[^}]*\};?/g,"");
const src=read("expertDecisionController");
const methods=["fieldRequestAt","exhaustiveFieldCandidates","overlapsPendingField","fieldSlotsAt",
  "geometricFieldPackingSlotsAt","farmCapacitySnapshot","farmsteadForNextField","placementPorts","placementRequest",
  "applyPhase2SafetyField","phase2Readiness","phaseTechInfo","phaseCostCoverage","researchExpertPhase2"].map(name=>{
  const start=src.indexOf("\n\t"+name+"(");
  assert(start>0);
  return src.slice(start,src.indexOf("\n\t}",start)+3);
});
const grid={width:160,cellSize:1,map:new Uint8Array(160*160).fill(255)};
const env={Math,Number,Array,Object,PlayerID:2,aiWarn:()=>{},BUILDING_SPECS:{field:{template:"field"}},resolvedTemplate:(_,k)=>k,
  entityPosition:e=>e.position(),SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2,
  createObstructionMap:()=>grid,ResearchPlan:class {constructor(g,name){this.name=name;}}};
const api=vm.runInNewContext(["policy","petraMechanicalPorts","petraPlacementResolver","woodWorksite"].map(f=>read("expertDecision/"+f)).join("\n")+
  src.slice(src.indexOf("const EXPERT_FARM_ANGLE"),src.indexOf("function hasClass("))+
  "\n({bestFieldLayout,fieldEdgeGap,fieldIntersects,resolveBuildingPosition,"+methods.join(",")+"})",env);
const hub={id:()=>7,position:()=>[80,80],angle:()=>0};
const g={ai:{elapsedTime:495,queues:{},accessibility:{getAccessValue:()=>1}},
  getTemplate:k=>({obstructionRadius:()=>({max:20}),get:key=>key==="Footprint/Square"?true:k==="field"?28:10,
  cost:()=>({food:800,wood:500})}),applyCiv:x=>x,getEntityById:()=>hub,getOwnUnits:()=>[],
  getPopulation:()=>105,currentPhase:()=>1,getResources:()=>({food:116,wood:2756}),
  getPlayerCiv:()=>"athen",hasResearchers:()=>true,getPhaseName:()=>"phase_town_athen"};
const map={getOwner:()=>2,gamePosToMapPos:()=>[],getNonObstructedTile:()=>0};
Object.assign(api,{pendingFieldPositions:{},pendingFieldAngles:{},activeTaskByKind:{},placementFailureCounts:{},
  newTaskId:()=>"f1",ensureStrategicDoctrine:()=>({id:"p3_boom_all_in"}),strategyPolicyOverrides:()=>({}),
  activeResourceCorridors:()=>[],builtByClass:(_,k)=>k==="Farmstead"?[hub]:[],foundationsByClass:()=>[],
  HQ:{territoryMap:map,Config:{priorities:{majorTech:10}}},majorPhaseThreat:()=>({major:false}),specialStructurePipeline:()=>0});
const half={width:14,depth:14};
const overlap=(a,b)=>api.fieldIntersects(a,0,half,b,0,half);
const options=[[80,99],[65,99],[95,99]];
assert.equal(api.bestFieldLayout(options,[options[0]],4,overlap,20).length,2);
const snapshot=()=>api.farmCapacitySnapshot(g,1);
assert(snapshot().openFieldSlots>=4);
const build=()=>api.placementRequest(g,{kind:"field",role:"capacity_1"},null,1);
const resolve=req=>api.resolveBuildingPosition(req,api.placementPorts(g,"field",1));
g.ai.playedTurn=12;
for(let i=0;i<4;++i){
  const req=build(),chosen=resolve(req);
  assert(chosen?.position);
  assert(!api.overlapsPendingField(chosen.position,chosen.angle,half));
  api.pendingFieldPositions[i]=chosen.position;
  api.pendingFieldAngles[i]=chosen.angle;
}
assert.equal(snapshot().openFieldSlots,0);
delete g.ai.playedTurn;
api.pendingFieldPositions={};api.pendingFieldAngles={};
function pad(x,y,angle){
  grid.map.fill(0);
  for(let a=0;a<160;++a) for(let b=0;b<160;++b){
    const dx=a+.5-x,dz=b+.5-y;
    if(Math.abs(dx*Math.cos(angle)-dz*Math.sin(angle))<14 &&
       Math.abs(dx*Math.sin(angle)+dz*Math.cos(angle))<14)grid.map[a+b*160]=255;
  }
}
pad(104,80,0);
assert.equal(resolve(build()).position[0],104);
pad(106,80,0);
assert.equal(snapshot().openFieldSlots,0,"7m rejected");
const angle=Math.PI/4;
pad(85+14*Math.SQRT2+.5,80,angle);
const tilted=resolve(build());
assert.equal(tilted.angle,angle);
api.pendingFieldPositions.one=tilted.position; api.pendingFieldAngles.one=angle;
assert.equal(snapshot().openFieldSlots,0);
api.pendingFieldPositions={};
map.getOwner=()=>0;
assert.equal(snapshot().openFieldSlots,0);
map.getOwner=()=>2;
grid.map.fill(0);
api.builtByClass=(_,k)=>k==="Farmstead"?[hub,{...hub,id:()=>8},{...hub,id:()=>9}]:
  k==="Barracks"?[{}]:k==="Field"?Array(5).fill({position:()=>[99,80],id:()=>50}):[];
api.farmsteadPlacementFailures=0;
let queued=[],priority;
g.ai.queueManager={changePriority:(q,p)=>priority=p};
const queues={majorTech:{hasQueuedUnits:()=>queued.length>0,addPlan:p=>queued.push(p)}};
function tick(time){
  g.ai.elapsedTime=time;
  const cap=snapshot();
  const frame={actions:[],state:{food:{fieldCapacityKnown:cap.known,openFieldSlots:cap.openFieldSlots,
    totalNaturalRemaining:400,territoryNaturalRatio:.22}}};
  api.applyPhase2SafetyField(g,frame,cap,1);
  api.researchExpertPhase2(g,queues,frame);
}
tick(495);tick(527);assert.equal(queued.length,0);
api.majorPhaseThreat=()=>({major:true,foes:10});
tick(543);assert.equal(queued.length,0);
api.majorPhaseThreat=()=>({major:false});
tick(559);tick(575);
assert.equal(queued.length,1);assert.equal(queued[0].metadata.lane,"one-barracks-five-field-recovery");
assert.equal(priority,1100);
console.log("PASS alternate packing, four reservations, 5m/7m, rotated footprint, neutral exclusion and Town queue with zero failures");
// At the map edge both placements have four projected sides. Only the interior
// candidate actually has room for four fields on the obstruction grid.
grid.map.fill(255);
api.builtByClass=()=>[];
api.lineObstructionPenalty=()=>0;
const farmPorts=api.placementPorts(g,"farmstead",1);
const farmReq={kind:"farmstead",candidates:[[8,8],[50,50]],minimumFieldSlots:1,
  minimumLiveFieldSlots:2,preferredFieldSlots:4,naturalExpansionFood:true,pathSources:[[10,10]]};
assert(!farmPorts.extraValidation([8,8],farmReq));
assert(farmPorts.scoreCandidate([50,50],farmReq)<farmPorts.scoreCandidate([8,8],farmReq));
assert.equal(api.resolveBuildingPosition(farmReq,farmPorts).position[0],50);
console.log("PASS live farmstead capacity outranks theoretical sides");
const fruitReq={...farmReq,fruitPositions:[[70,60]],pathSources:[[70,60]]};
assert(!farmPorts.extraValidation([50,60],fruitReq),"20m from fruit is too far");
assert(farmPorts.extraValidation([60,60],fruitReq));
assert(farmPorts.scoreCandidate([60,60],fruitReq)<farmPorts.scoreCandidate([54,60],fruitReq));
console.log("PASS farmstead prefers nearby fruit and rejects distant sites");
