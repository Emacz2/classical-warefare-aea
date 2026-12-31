const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const read=name=>fs.readFileSync(__dirname+'/../'+name,'utf8').replace(/\r/g,'');
const src=read('expertDecisionController.js');
const names=['trainAthenianSpecialUnits','queueAthenianSpecialUnit','unitPopulationCost','operatingPopulationHeadroom',
 'expertQueuedPlanPopulation','effectiveOperatingPopulationCap','specialTrainableCandidates','trainerHasExpertSoldierWork','expertSoldierWorkCount'];
const methods=names.map(name=>{
 const start=src.indexOf('\n\t'+name+'(');
 assert(start>0);
 return src.slice(start,src.indexOf('\n\t}',start)+3);
});
const api=vm.runInNewContext(read('expertDecision/policy.js').split('export {')[0]+'\n({'+methods.join(',')+'})',{
 aiWarn:()=>{},hasClass:(e,c)=>e.hasClass(c),Worker:{ROLE_ATTACK:1},
 TrainingPlan:function(g,type,metadata,number){Object.assign(this,{type,metadata,number,category:'unit'});}
});
function run({pop=179,limit=180,phase=3,food=500,wood=150,metal=200,stone=0,standby=0,reserve=0,
              costPop=1,hop=0,jav=0,civ='athen',enemy=100,stoneCost=0,busy=false}={}){
 const tmpl=(classes,cost,n=1)=>({available:()=>true,hasClasses:a=>a.some(c=>classes.includes(c)),
  cost:()=>cost,_template:{Cost:{Population:n}}});
 const templates={s:tmpl([],{}),h:tmpl(['Champion','Infantry','Melee','Hoplite'],{food:150,metal:100,stone:stoneCost},costPop),
 j:tmpl(['Champion','Infantry','Javelineer'],{food:100,metal:50,stone:stoneCost},costPop)};
 const gym={id:()=>5,trainableEntities:()=>['h','j'],trainingQueue:()=>busy?[{metadata:{expertDecisionMilitary:true}}]:[]};
 const plans=Array.from({length:standby},()=>({category:'unit',number:1,type:'s',metadata:{expertDecisionTraining:'soldier',expertDecisionStandby:true}}));
 const queues={citizenSoldier:{plans,addPlan:p=>plans.push(p)}};
 const unit=t=>({templateName:()=>t,hasClass:c=>templates[t].hasClasses([c])});
 const g={getPlayerCiv:()=>civ,currentPhase:()=>phase,ai:{elapsedTime:810,queues,queueManager:{changePriority(){}}},
 getOwnUnits:()=>[{hasClass:c=>c==='Hero'},...Array(hop).fill(unit('h')),...Array(jav).fill(unit('j'))],
 applyCiv:t=>t,getTemplate:t=>templates[t],isTemplateDisabled:()=>false,getPopulationLimit:()=>limit,
 getPopulationMax:()=>180,getResources:()=>({food,wood,metal,stone}),getOwnTrainingFacilities:()=>[gym]};
 const bot={...api,expertStrategicPopulationReserve:reserve,HQ:{getAccountedPopulation:()=>pop,Config:{priorities:{}}},
 lowestEnemyPopulation:()=>enemy,structuresByTemplate:()=>[gym],expertCombatOwnershipMetadata:()=>({})};
 bot.trainAthenianSpecialUnits(g,queues);
 bot.trainAthenianSpecialUnits(g,queues);
 return plans.map(p=>p.type).join('');
}
const cases=[[{},'h'],[{food:1561,wood:823,stone:674,metal:480,pop:180},''],
 [{standby:3},'h'],[{standby:2,pop:180},'ss'],[{reserve:1,standby:2},'ss'],
 [{limit:179},''],[{metal:130},'h'],[{metal:114},'j'],[{metal:115},'h'],[{metal:130,hop:4},'j'],[{food:300},'h'],[{food:224},''],[{food:300,hop:4},'j'],[{stoneCost:1},''],[{costPop:2},''],
 [{costPop:2,pop:178,standby:2},'h'],[{phase:2,hop:12},'j'],[{hop:15,jav:5},''],
 [{busy:true},''],[{civ:'spart'},''],[{phase:1},''],[{enemy:20},'']];
for(const [opts,result] of cases)assert.equal(run(opts),result,JSON.stringify(opts));
assert(src.indexOf('this.trainAthenianSpecialUnits(gameState, queues);')<src.indexOf('this.trainExpertMilitary(gameState, queues, cc);'));
console.log('Passed',cases.length,'mock Gymnasium scenarios and production order');
