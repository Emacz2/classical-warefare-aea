const fs = require("node:fs"), vm = require("node:vm"), assert = require("node:assert/strict");
const read = file => fs.readFileSync(__dirname + "/../" + file + ".js", "utf8")
  .replace(/\r/g, "").replace(/^import .*\n/gm, "").replace(/export\s*\{[^}]*\};?/g, "");
const src = read("expertDecisionController");
const methods = ["ensureInitialWoodSelection","phase2Readiness","applyPhase2SafetyField","updateWoodScarcityStrategy","borderWoodStorehouse"].map(name => {
  const start = src.indexOf("\n\t" + name + "(");
  assert(start > 0);
  return src.slice(start,src.indexOf("\n\t}",start)+3);
});
const bot = vm.runInNewContext(["state","policy","economyPlanner","petraMechanicalCollector","initialWoodWorksite"].map(f=>read("expertDecision/"+f)).join("\n")+
  "\n({planEconomy,collectInitialWoodCandidates,"+methods.join(",")+"})", {
    PlayerID:2,isSupplyFull:()=>false,aiWarn:()=>{},getLandAccess:()=>1,BUILDING_SPECS:{storehouse:{template:"storehouse"}},
    SquareVectorDistance:(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2
  });
const bank={food:851,wood:723,stone:2976,metal:1839};
const g={ai:{elapsedTime:700,queues:{},accessibility:{getAccessValue:()=>1}},getPopulation:()=>147,
  getResources:()=>bank,currentPhase:()=>1,applyCiv:x=>x};
const food={totalNaturalRemaining:1200,naturalRunwaySeconds:99999,territoryNaturalRatio:.32,
  fieldCapacityKnown:true,openFieldSlots:0,supportedFieldSlots:5};
const frame={state:{food}};
const map={getOwner:pos=>pos[0]<=180?2:0};
Object.assign(bot,{strategyPolicyOverrides:()=>({}),phaseTechInfo:()=>({canResearch:true,cost:{}}),phaseCostCoverage:()=>1,
  ensureStrategicDoctrine:()=>({id:"p3_boom_all_in"}), majorPhaseThreat:()=>({major:false}), foundationsByClass:()=>[],
  builtByClass:(g,k)=>k==="Storehouse"?[{position:()=>[110,100]}]:Array(k==="Field"?5:1),farmsteadPlacementFailures:3,
  HQ:{territoryMap:map}, resourceForecast:{resources:{wood:{ownAccessible:0,status:"short",neutralAccessible:6400}}},
  woodIncomeStalled:true,woodLastDeliveryAt:647,woodZeroActiveSeconds:53});
bot.applyPhase2SafetyField(g,frame,{known:true,openFieldSlots:0});
assert.equal(bot.phase2Readiness(g,frame).ready,false);
assert.equal(bot.updateWoodScarcityStrategy(g,{localWoodAmount:0},{}),false);
g.ai.elapsedTime=735;
assert.equal(bot.phase2Readiness(g,frame).state,"one-barracks-five-field-recovery");
bot.applyPhase2SafetyField(g,frame,{known:true,openFieldSlots:1});
assert.equal(bot.phase2Readiness(g,frame).ready,false);
bot.woodZeroActiveSeconds=88;
assert(bot.updateWoodScarcityStrategy(g,{localWoodAmount:0},{}));
assert.equal(bot.phase2Readiness(g,frame).state,"wood-scarcity-pivot");
assert.equal(bot.phase2Readiness.call({...bot,majorPhaseThreat:()=>({major:true})},g,frame).state,"threat-hold");
assert.equal(bot.phase2Readiness.call({...bot,phaseTechInfo:()=>({canResearch:false,cost:{}})},g,frame).ready,false);
const trees=Array.from({length:70},(_,i)=>({position:()=>[i<6?170:184+i%4,100+i%8],id:()=>i,
  resourceSupplyAmount:()=>100,resourceSupplyType:()=>({generic:"wood"})}));
g.getResourceSupplies=()=>trees;
bot.ensureInitialWoodSelection(g,{position:()=>[100,100]},1);
assert.equal(bot.initialWoodSelection.ownWoodAmount,600);
assert.equal(bot.initialWoodSelection.sustainable,false);
assert.equal(bot.initialWoodSelection.neutralWoodAmount,0);
const eligible=bot.collectInitialWoodCandidates(g,{getLandAccess:()=>1,isSupplyFull:()=>false,territoryMap:map,
  anchorPosition:[100,100],accessIndex:1,playerId:2,allowNeutralWood:false});
assert.equal(eligible.reduce((s,t)=>s+t.remaining,0),600);
g.getTemplate=()=>({get:()=>({Radius:30,Weight:0})});
assert.equal(bot.borderWoodStorehouse(g,[100,100],1),undefined);
g.getTemplate=()=>({get:()=>({Radius:30,Weight:5})});
const request=bot.borderWoodStorehouse(g,[100,100],1);
assert(request.candidates.length && request.candidates.every(p=>map.getOwner(p)===2));
assert.equal(bot.borderWoodStorehouse(g,[100,100],3),undefined);
const second=(rate,slots=0)=>bot.planEconomy({time:735,phase:1,population:{used:147,limit:180,max:180},
  resources:bank,food:{...food,openFieldSlots:slots,totalNaturalRemaining:0,territoryNaturalRatio:0},
  structures:{field:5,barracks:1,house:10,farmstead:4,storehouse:2},workers:{woodCivilians:20,farm:23},
  flags:{measuredWoodIncomeRate:rate,woodIncomeStalled:!rate}}).actions.some(a=>a.kind==="barracks"&&a.type==="BUILD");
assert(second(10));
assert(!second(0));
assert(!second(10,1));
console.log("PASS owned opening, border influence, five-field recovery, wood outage, Town guards and second barracks");
