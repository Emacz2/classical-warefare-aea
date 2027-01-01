import { mergePolicy } from "simulation/ai/petra/expertDecision/policy.js";
import { normalizeState, accountedFreePopulation } from "simulation/ai/petra/expertDecision/state.js";

function costOf(state, policy, kind) {
  return { ...(policy.costs[kind] || {}), ...(state.costs[kind] || {}) };
}

function resourceEnough(resources, cost, reservations = {}) {
  for (const type of ["food", "wood", "stone", "metal"]) {
    const need = (cost[type] || 0) + (reservations[type] || 0);
    if ((resources[type] || 0) < need)
      return false;
  }
  return true;
}

function addReservation(reservations, cost) {
  for (const type of ["food", "wood", "stone", "metal"])
    reservations[type] = (reservations[type] || 0) + (cost[type] || 0);
}

function predictiveHouseTrigger(state, policy) {
  const buildTime = state.housing.houseBuildTime;
  const trainTime = state.housing.civilianTrainTime;
  if (!(buildTime > 0) || !(trainTime > 0))
    return policy.houseTriggerFreePopulation;

  // Use the template's full build time deliberately. Expert normally assigns several
  // builders, but placement/walk/resource-return delays can easily consume the nominal
  // multi-builder speedup. This conservative window adapts to civ-specific house speed
  // without needing AthensExpert/BritExpert/etc.
  const secondsAtRisk = buildTime + policy.housePlacementBufferSeconds;
  const populationProduced = Math.ceil(secondsAtRisk / trainTime);
  return Math.max(
    policy.houseMinimumPredictiveHeadroom,
    Math.min(policy.houseMaximumPredictiveHeadroom, populationProduced + policy.houseSafetyPopulation)
  );
}

function housingDecision(state, policy, farm = undefined, woodsite = undefined) {
  const free = accountedFreePopulation(state);
  let trigger = predictiveHouseTrigger(state, policy);
  if (state.structures.house + state.foundations.house + state.queued.house === 0 &&
      state.population.limit <= 30)
    trigger = Math.max(1, Number(policy.openingHouseTriggerFreePopulation) || 6);
  if (state.population.max > 0 && state.population.limit >= state.population.max)
    return { needed: false, maintain: false, free, trigger, reason: `population limit ${state.population.limit} already reaches maximum ${state.population.max}` };
  const militaryExtra = state.housing.activeMilitaryTrainers * policy.houseMilitaryExtraHeadroomPerBarracks +
    (state.housing.ccSoldierActive ? policy.houseCCSoldierExtraHeadroom : 0);
  trigger = Math.min(policy.houseMaximumMilitaryHeadroom, trigger + militaryExtra);
  const pending = state.foundations.house + state.queued.house;
  if (pending > 0)
    return { needed: false, maintain: true, free, trigger, reason: "house task already exists" };

  // IT15.8.6 bottleneck protection: after House #1, predictive headroom is not a
  // license to spend the wood needed to prevent an imminent food/wood shutdown.
  // This is live-state arbitration, not a fixed build order, and a cap emergency wins.
  const houses = state.structures.house + state.foundations.house + state.queued.house;
  const fieldPipeline = state.structures.field + state.foundations.field + state.queued.field;
  const actualFree = Math.max(0, Number(state.population.limit) - Number(state.population.used));

  // Account for units already in production. Waiting for six actual slots
  // can leave a second trainer without a house during the opening.
  const productionPressure = state.population.used >= 30 || state.housing.activeMilitaryTrainers > 0;
  if (productionPressure)
    trigger = Math.min(policy.houseMaximumMilitaryHeadroom, Math.max(trigger, 7 + militaryExtra));
  if (!productionPressure && houses >= 1 && state.time < 360 && actualFree > 6 && free > 5)
    return { needed: false, maintain: false, free, trigger, reason: "opening housing still sufficient" };
  const naturalRemaining = Math.max(0, Number(state.food.totalNaturalRemaining) || 0);
  const naturalRunway = Math.max(0, Number(state.food.naturalRunwaySeconds) || 0);
  const urgentFoodInfrastructure = !!(farm && !farm.naturalFirstHold && farm.missingFields > 0 &&
    (fieldPipeline === 0 || naturalRemaining <= 350 || naturalRunway <= 75));
  const urgentWoodInfrastructure = !!(woodsite && woodsite.expand &&
    ["prebuild_next_worksite", "workforce_expand", "depleting_expand", "distance_expand",
      "income_stall_recovery", "phase_wood_recovery"].includes(woodsite.status));
  if (!productionPressure && houses >= 1 && free > Math.max(5, Number(policy.houseEmergencyFreePopulation) || 3) &&
      (urgentFoodInfrastructure || urgentWoodInfrastructure))
    return { needed: false, maintain: false, free, trigger,
      reason: `defer housing for ${urgentFoodInfrastructure ? "food" : "wood"} infrastructure debt (${free} free)` };

  // Once the military economy is running, surplus wood should become organized housing
  // before it becomes an idle 1k+ bank. Keep roughly one extra house of headroom while
  // wood is abundant; the same three-unit crew extends the house wall proactively.
  const surplusPrebuild = state.time >= 180 && state.structures.barracks > 0 &&
    state.resources.wood >= policy.houseSurplusPrebuildWood &&
    free <= trigger + policy.houseSurplusExtraHeadroom;
  if (surplusPrebuild)
    return { needed: true, maintain: false, free, trigger, reason: `surplus wood prebuild keeps military housing ahead (${free} free)` };

  if (free <= trigger) {
    const timing = state.housing.houseBuildTime > 0 && state.housing.civilianTrainTime > 0 ?
      ` (house ${state.housing.houseBuildTime}s, civilian ${state.housing.civilianTrainTime}s)` : "";
    return { needed: true, maintain: false, free, trigger, reason: `accounted free population ${free} <= predictive trigger ${trigger}${timing}` };
  }
  return { needed: false, maintain: false, free, trigger, reason: `population space healthy (${free} > ${trigger})` };
}

function hasWorthwhileAlternativeFood(state, policy) {
  return state.food.alternativeClusters > 0 && state.food.alternativeRemaining >= policy.minimumAlternativeNaturalFood;
}

function foodMode(state, policy) {
  const totalNatural = Math.max(0, Number(state.food.totalNaturalRemaining) ||
    (Number(state.food.primaryRemaining) || 0) + (Number(state.food.alternativeRemaining) || 0));
  const runway = Math.max(0, Number(state.food.naturalRunwaySeconds) || 0);
  const territoryRatio = Number.isFinite(state.food.territoryNaturalRatio) ? state.food.territoryNaturalRatio : 1;

  // A capped fruit branch must not keep suppressing permanent fields.
  const hubs = (state.structures.farmstead || 0) + (state.foundations.farmstead || 0) + (state.queued.farmstead || 0);
  if (hubs < policy.maximumNaturalFoodFarmsteads &&
      hasWorthwhileAlternativeFood(state, policy) && !state.food.alternativeCovered)
    return "natural_expand";
  if (totalNatural <= 0)
    return "transition";

  // Natural food is the first-choice P1 economy. A short runway on the currently active
  // patch is NOT enough to trigger fields while the combined in-territory pool is still
  // above ~30%. Once the combined pool reaches the threshold, start the JIT farm transition.
  if (territoryRatio > policy.territoryNaturalFarmTransitionRatio)
    return "natural";
  if (runway <= policy.fieldTransitionLeadSeconds)
    return "transition";
  return "prepare";
}


function effectiveFieldWorkerUnits(workers, diminishing = 0.90) {
  const count = Math.max(0, Math.floor(Number(workers) || 0));
  if (!count)
    return 0;
  const ratio = Number.isFinite(Number(diminishing)) ? Math.max(0, Math.min(1, Number(diminishing))) : 0.90;
  if (ratio === 1)
    return count;
  if (ratio === 0)
    return 1;
  return (1 - Math.pow(ratio, count)) / (1 - ratio);
}

function preferredFieldCrew(state, policy) {
  const observed = Math.max(1, Math.floor(Number(state.food.preferredFarmersPerField) || Number(policy.farmersPerField) || 4));
  return Math.max(1, Math.min(Math.floor(Number(policy.farmersPerField) || 4), observed));
}

function fieldDemand(state, policy) {
  const mode = foodMode(state, policy);
  const currentFarmsteads = state.structures.farmstead + state.foundations.farmstead + state.queued.farmstead;
  const builtFields = state.structures.field;
  const pendingFields = state.foundations.field + state.queued.field;
  const existingFields = builtFields + pendingFields;
  const completedFields = builtFields;
  const totalNatural = Math.max(0, Number(state.food.totalNaturalRemaining) || 0);
  const runway = Math.max(0, Number(state.food.naturalRunwaySeconds) || 0);
  const territoryRatio = Number.isFinite(state.food.territoryNaturalRatio) ? state.food.territoryNaturalRatio : 1;
  // IT15.6 hard natural-food contract: permanent fields do not begin while the
  // COMBINED usable in-territory natural-food pool remains above the true transition
  // threshold. Temporary saturation/idle food labor overflows productively to wood; it
  // is not evidence that Fields should consume Barracks/technology wood.
  const farmHandoff = state.structures.barracks + state.foundations.barracks + state.queued.barracks > 0 &&
    (state.workers.woodCivilians >= (Number(policy.targetWoodCivilians) || 20) ||
     existingFields > 0 && Number(state.food.foodInfrastructureDeficitSeconds || 0) >=
       Number(policy.foodInfrastructureEmergencySustainSeconds || 15));
  const naturalFirstHold = !farmHandoff && totalNatural > 0 && territoryRatio > policy.territoryNaturalFarmTransitionRatio;
  const margin = Math.max(1, Number(policy.foodRateSafetyMargin) || 1.12);
  const farmerRate = state.food.averageFarmerRate > 0 ? state.food.averageFarmerRate : 0.7;
  const farmersPerField = preferredFieldCrew(state, policy);
  const diminishing = Number.isFinite(Number(state.food.fieldDiminishingReturns)) ? state.food.fieldDiminishingReturns : policy.fieldDiminishingReturns;
  const effectiveWorkersPerField = effectiveFieldWorkerUnits(farmersPerField, diminishing);
  // IT14.60: pending-field throughput uses the engine's geometric diminishing-return
  // curve instead of pretending four farmers each contribute 100% gather rate.
  const fieldIncome = Math.max(0.01, farmerRate * effectiveWorkersPerField);
  const measuredIncome = Math.max(0, Number(state.food.measuredFoodIncomeRate) || 0);
  const actualNatural = Math.max(0, Number(state.food.naturalIncomeRate) || 0);
  const actualFarm = Math.max(0, Number(state.food.farmIncomeRate) || 0);

  // Pending fields are already paid-for capacity. Do not ignore them and then queue
  // several more fields to solve a deficit those foundations are about to cover.
  const projectedPipelineIncome = measuredIncome + pendingFields * fieldIncome;
  const fieldsNeededForBurn = burn => {
    const deficit = Math.max(0, burn * margin - projectedPipelineIncome);
    return existingFields + Math.ceil(deficit / fieldIncome);
  };
  const fieldsForCC = fieldsNeededForBurn(state.food.ccFoodBurnRate);
  const fieldsForOneBarracks = fieldsNeededForBurn(state.food.oneBarracksFoodBurnRate);
  const fieldsForTwoBarracks = fieldsNeededForBurn(state.food.twoBarracksFoodBurnRate);

  const barracksPipeline = state.structures.barracks + state.foundations.barracks + state.queued.barracks;
  let desiredFields = existingFields;

  // Natural food has priority. Fields are just-in-time insurance: build only when the
  // in-territory natural-food runway is approaching field construction/startup time.
  // Barracks #1 is not gated by field count.
  if (barracksPipeline === 0) {
    if (mode === "prepare")
      desiredFields = Math.max(desiredFields, 1);
    else if (mode === "transition")
      desiredFields = Math.max(desiredFields, Math.min(policy.minimumPrebuildFields, Math.max(1, fieldsForCC)));
    desiredFields = Math.min(desiredFields, policy.minimumPrebuildFields);
  }

  if (barracksPipeline >= 1) {
    // Ramp permanent food capacity progressively. Before barracks #2 we only need to
    // sustain the CC + first barracks and reach the five-field launch floor. Do NOT
    // prebuild the entire two-barracks steady-state farm economy before building #2.
    let floor = 2;
    if (state.time >= 240) floor = 3;
    if (state.time >= 270) floor = 4;
    if (state.time >= policy.secondBarracksReserveTime) floor = policy.minimumCompletedFieldsBeforeSecondBarracks;
    if (mode === "natural" && state.time < 240)
      floor = Math.min(floor, existingFields + 1);
    desiredFields = Math.max(desiredFields, floor);

    // IT15.8.12: once the first Barracks exists and natural food has entered the
    // real transition window, build the six-Field food backbone immediately. The
    // previous 2->3->4 time staircase let both CC and Barracks starve around 4:00.
    if (mode === "transition" || farmHandoff)
      desiredFields = Math.max(desiredFields, policy.minimumCompletedFieldsBeforeSecondBarracks);

    const shortRunway = totalNatural <= 0 || runway <= policy.fieldTransitionLeadSeconds + policy.naturalFoodRunwaySafetySeconds;
    if (shortRunway || state.resources.food < policy.postOpeningFoodFloor)
      desiredFields = Math.max(desiredFields, fieldsForOneBarracks);
  }

  // Once natural food is gone, every civilian already committed to food must have a
  // productive farm slot or a near-term field foundation. This is the hard no-idle
  // capacity invariant that IT13 violated with `food-wait`.
  let capacityFields = 0;
  if (totalNatural <= 0) {
    const committedFoodWorkers = Math.max(0, state.workers.food + state.workers.farm);
    capacityFields = Math.ceil(committedFoodWorkers / Math.max(1, farmersPerField));
    desiredFields = Math.max(desiredFields, capacityFields);
  }

  if (state.structures.barracks === 1 && state.time >= policy.secondBarracksReserveTime)
    desiredFields = Math.max(desiredFields, policy.minimumCompletedFieldsBeforeSecondBarracks, fieldsForOneBarracks);

  // IT15.8.16: six Fields authorize Barracks #2 but do not protect a food-starved
  // 50+ population economy. If natural food is gone and the bank is below one useful
  // production cycle, establish Field #7 before reserving Town.
  if (barracksPipeline >= 1 && totalNatural <= 0 && state.population.used >= 50 && state.resources.food < 200)
    desiredFields = Math.max(desiredFields, 7);

  // AFTER the second barracks exists, permanent food capacity follows the measured
  // two-barracks burn rate even if the CURRENT food bank happens to be large. A bank
  // surplus is temporary; it is not a reason to stop building the farm economy.
  if (state.structures.barracks >= 2)
    // Six Fields are permission to LAUNCH Barracks #2, not a steady-state food target.
    // The moment the second production building is real, continue directly toward the
    // eight-Field support floor while measured burn decides whether still more are due.
    desiredFields = Math.max(desiredFields, policy.postSecondBarracksFieldFloor || 8, fieldsForTwoBarracks);

  // Population-scaled permanent-food floor. A temporary food surplus may pause burn-rate
  // expansion, but it may never erase the long-term 6 -> 8 -> 10 -> 12 field staircase.
  let permanentFieldFloor = 0;
  if (state.population.used >= policy.fieldFloorSixPopulation) permanentFieldFloor = 6;
  if (state.population.used >= policy.fieldFloorEightPopulation) permanentFieldFloor = 8;
  if (state.population.used >= policy.fieldFloorTenPopulation) permanentFieldFloor = 10;
  if (state.population.used >= policy.fieldFloorTwelvePopulation) permanentFieldFloor = 12;

  const surplusFloor = barracksPipeline >= 1 ? policy.minimumCompletedFieldsBeforeSecondBarracks : 0;
  const foodSurplusSolved = state.time >= 240 && state.resources.food >= policy.foodSurplusPauseFarmExpansion && completedFields >= surplusFloor;

  // IT15.8.41: food ownership is not itself proof that another Field is needed. If the
  // completed/pending pipeline already covers live production burn, do not let a large
  // inherited farmer roster recursively manufacture Field #9/#10 while wood is critical.
  const liveProductionBurn = barracksPipeline >= 2 ? state.food.twoBarracksFoodBurnRate :
    barracksPipeline >= 1 ? state.food.oneBarracksFoodBurnRate : state.food.ccFoodBurnRate;
  const productionCovered = projectedPipelineIncome >= Math.max(0, liveProductionBurn * margin);
  desiredFields = Math.max(desiredFields, productionCovered ? 0 : capacityFields, permanentFieldFloor);

  // A strong food bank plus an acute wood shortage is an explicit spending veto. Existing
  // Fields remain, but no additional farm wood is spent until the imbalance clears.
  const woodCrisisFarmHold = existingFields >= Math.max(6, Number(policy.minimumCompletedFieldsBeforeSecondBarracks) || 6) &&
    state.resources.food >= (Number(policy.farmExpansionFoodSurplusHold) || 900) &&
    state.resources.wood <= (Number(policy.farmExpansionWoodCrisisHold) || 250);
  if (woodCrisisFarmHold)
    desiredFields = existingFields;

  // IT15.6: natural-first is a REAL hold, not a preference. Population field floors and
  // Barracks burn projections may prepare the later target, but they may not spend wood
  // on new Fields while healthy owned natural food remains. Existing/pending Fields are
  // never deleted; growth resumes immediately once the natural pool reaches transition.
  if (naturalFirstHold)
    desiredFields = existingFields;

  // IT14.32: ten permanent fields is the normal mature target. Fields 11-12 are
  // emergency reserve capacity only when the live food bank is actually short.
  const preferredFieldCeiling = Math.max(1, Number(policy.preferredPermanentFields) || 10);
  const emergencyFieldCeiling = Math.max(preferredFieldCeiling, Number(policy.maximumPermanentFields) || 12);
  const foodShortForReserveFields = totalNatural <= 0 && completedFields >= preferredFieldCeiling &&
    state.resources.food < (Number(policy.emergencyPermanentFieldsFoodBank) || 500);
  const liveFieldCeiling = foodShortForReserveFields ? emergencyFieldCeiling : preferredFieldCeiling;
  desiredFields = Math.min(liveFieldCeiling, Math.max(0, Math.ceil(desiredFields)));
  const missingFields = Math.max(0, desiredFields - existingFields);

  // Barracks #2 launch math: six COMPLETE fields is the normal physical minimum. After that,
  // use actual delivered income + already-pending fields and ask whether the current
  // food bank can bridge the remaining deficit for long enough to finish the transition.
  // This replaces IT13's pathological "11-12 fields before barracks #2" gate.
  const secondTargetRate = Math.max(0, state.food.twoBarracksFoodBurnRate * margin);
  const projectedSecondRate = Math.max(0, measuredIncome + pendingFields * fieldIncome);
  const secondDeficit = Math.max(0, secondTargetRate - projectedSecondRate);
  const bridgeFood = Math.max(0, state.resources.food - (policy.secondBarracksFoodReserve || 0));
  const bridgeSeconds = secondDeficit > 0 ? bridgeFood / secondDeficit : Infinity;
  const requiredSecondFields = Math.max(
    policy.minimumCompletedFieldsBeforeSecondBarracks,
    Math.ceil(secondTargetRate / Math.max(0.01, fieldIncome))
  );
  const secondBarracksFoodReady = completedFields >= policy.minimumCompletedFieldsBeforeSecondBarracks &&
    (secondDeficit <= 0 ||
     bridgeSeconds >= (policy.secondBarracksMinimumFoodBridgeSeconds || 60) ||
     state.resources.food >= policy.foodBankBridgeForSecondBarracks);

  const naturalExpansion = mode === "natural_expand";
  const maximumFarmsteads = Math.max(1, Number(policy.maximumFarmsteads) || 3);
  const desiredFarmsteads = Math.min(maximumFarmsteads,
    naturalExpansion ? Math.max(1, currentFarmsteads + 1) : Math.max(1, currentFarmsteads));
  return {
    mode,
    prebuild: farmHandoff || mode === "prepare" || mode === "transition",
    desiredFields,
    missingFields,
    desiredFarmsteads,
    naturalExpansion,
    foodSurplusSolved,
    fieldsForCC,
    fieldsForOneBarracks,
    fieldsForTwoBarracks,
    requiredSecondFields,
    secondBarracksFoodReady,
    secondBarracksBridgeSeconds: Number.isFinite(bridgeSeconds) ? bridgeSeconds : 99999,
    secondBarracksProjectedRate: projectedSecondRate,
    farmersPerField,
    effectiveWorkersPerField,
    measuredIncome,
    actualNatural,
    actualFarm,
    totalNatural,
    territoryRatio,
    naturalFirstHold,
    runway
  };
}

function woodWorksiteDecision(state, policy) {
  const w = state.woodsite;
  const sustained = w.lowWoodObservations >= policy.requiredLowWoodObservations;
  const criticallyLow = w.localWoodAmount <= policy.localWoodCriticalAmount;
  const poorDelivery = state.workers.wood >= policy.woodExpansionWorkerThreshold &&
    w.localWoodAmount <= (policy.woodDistanceExpansionAmount || policy.localWoodHealthyAmount) &&
    w.averageDropDistance > policy.targetWoodDropDistance;
  const workforcePressure = state.workers.wood >= policy.woodExpansionWorkerThreshold &&
    w.localWoodAmount <= policy.woodExpansionAmount;
  // IT14.46: a large crew on one rich forest can justify a second dropsite even before
  // depletion. This is the human "work both faces of the same forest" pattern.
  const denseWorksite = state.workers.wood >= Math.max(16, policy.woodExpansionWorkerThreshold + 4) &&
    w.localWoodAmount >= 1800 && w.averageDropDistance > 14 &&
    (Number(state.resources.wood) || 0) < 500;
  const continuityEmergency = !!(state.flags.phaseWoodCrisis || state.flags.woodIncomeStalled);
  const proactiveHandoff = state.workers.wood >= (policy.woodProactiveHandoffWorkers || 12) &&
    w.localWoodAmount <= (policy.woodProactiveHandoffAmount || 1300) && !w.alternativeExistingWorksite &&
    (Number(state.resources.wood) || 0) < 700;
  const smallOpeningPatch = state.time >= 120 &&
    state.time <= (Number(policy.openingSmallWoodHandoffLatestTime) || 240) &&
    state.structures.barracks > 0 && state.workers.wood >= 3 &&
    w.localWoodAmount <= (Number(policy.openingSmallWoodHandoffAmount) || 1200) &&
    !w.alternativeExistingWorksite && (Number(state.resources.wood) || 0) < 500;

  // IT15.0: a rich serviced forest plus a healthy wood bank is not a reason to buy
  // another Storehouse. 14.99 opened extra small woodlines while thousands of usable
  // wood remained. Reuse the current district until depletion/delivery evidence is real.
  const bankedHealthyDistrict = !continuityEmergency &&
    (Number(state.resources.wood) || 0) >= 700 &&
    w.localWoodAmount >= Math.max(Number(policy.localWoodHealthyAmount) || 800, 1800);
  if (bankedHealthyDistrict)
    return { status: "healthy_banked", expand: false, reason: "current serviced forest and wood bank are healthy; do not open another woodline" };

  // IT14.58: do not wait for a large lumber camp to hit single-digit connected wood.
  // The new dropsite can be built while the old cohort finishes the current patch.
  if (proactiveHandoff)
    return { status: "prebuild_next_worksite", expand: true, reason: "large lumber crew is approaching end-of-patch; pre-build the next wood district" };

  if (smallOpeningPatch)
    return { status: "prebuild_next_worksite", expand: true, reason: "small opening forest is depleting after Barracks #1; pre-build the replacement wood district" };

  // IT14.54: never allow a measured wood-economy failure to sit in "observe" merely
  // because the old low-wood observation counter has not caught up yet. The controller
  // only raises these flags after a real phase shortfall or delivered-wood stall.
  if (continuityEmergency && !w.alternativeExistingWorksite &&
      (criticallyLow || w.availableTargets <= 0 || poorDelivery || workforcePressure))
    return { status: state.flags.phaseWoodCrisis ? "phase_wood_recovery" : "income_stall_recovery", expand: true,
      reason: state.flags.phaseWoodCrisis ? "Town Phase is queued but wood-starved; restore a serviced forest immediately" :
        "assigned lumberjacks have stopped delivering wood; restore a serviced forest immediately" };

  if (w.alternativeExistingWorksite && (criticallyLow || poorDelivery || workforcePressure || continuityEmergency))
    return { status: "switch_existing_worksite", expand: false, reason: "reuse an existing storehouse before constructing another" };

  if (denseWorksite)
    return { status: "dense_forest_deepen", expand: true, reason: "large wood crew has enough connected forest to benefit from a second dropsite on the same patch" };

  if (workforcePressure)
    return { status: "workforce_expand", expand: true, reason: "wood workforce is large relative to remaining local wood; establish the next in-territory dropsite now" };

  if (sustained && criticallyLow)
    return { status: "depleting_expand", expand: true, reason: "local wood is critically low for several observations; prepare the next dropsite before workers idle" };

  if (sustained && poorDelivery)
    return { status: "distance_expand", expand: true, reason: "remaining local wood is low and delivery distance is persistently poor" };

  if (w.availableTargets > 0)
    return { status: criticallyLow || poorDelivery ? "depleting_observe" : "healthy", expand: false,
      reason: criticallyLow || poorDelivery ? "usable trees remain, but strategic low-wood evidence is still accumulating" : "usable local trees remain" };

  if (w.saturatedTargets > 0 && !criticallyLow)
    return { status: "temporarily_saturated", expand: false, reason: "occupied trees are not exhaustion" };

  if (w.localWoodAmount >= policy.localWoodHealthyAmount)
    return { status: "measurement_conflict", expand: false, reason: "substantial local wood remains; do not expand from one failed target search" };

  return { status: "observe", expand: false, reason: "insufficient sustained evidence for a strategic expansion" };
}

function efficientBuilderIntent(action, state, policy) {
  if (!action || action.type !== "BUILD") return action;
  if (!["house", "barracks", "market", "forge", "temple", "arsenal", "gymnasium", "prytaneion", "cleruchy", "tower"].includes(action.kind)) return action;

  const food = Math.max(0, Number(state.resources.food) || 0);
  const wood = Math.max(0, Number(state.resources.wood) || 0);
  const stone = Math.max(0, Number(state.resources.stone) || 0);
  const metal = Math.max(0, Number(state.resources.metal) || 0);
  const bank = { food, wood, stone, metal };
  const floor = Math.max(200, Math.min(food || 999999, wood || 999999, stone || 999999, metal || 999999));
  const ratio = Math.max(1.1, Number(policy.lopsidedConstructionResourceRatio) || 2.25);
  const rich = Object.entries(bank).filter(([, value]) => value >= policy.surplusConstructionResourceBank && value >= floor * ratio)
    .sort((a, b) => b[1] - a[1]);
  const woodSurplus = wood >= policy.surplusConstructionResourceBank;
  const severeWood = wood >= policy.severeConstructionResourceBank;
  const jobPriority = {};
  if (rich.length) {
    const resource = rich[0][0];
    if (resource === "wood") { jobPriority.citizenSoldierWood = 8; jobPriority.wood = 7; jobPriority.food_overflow_wood = 6; }
    else if (resource === "food") { jobPriority.farm = 8; jobPriority.food_owned = 7; jobPriority.food = 6; }
    else jobPriority[resource] = 8;
  }

  let builderPool = action.builderPool ? [...action.builderPool] : ["wood", "citizenSoldierWood"];
  let builderCount = Number(action.builderCount) || undefined;
  let preferFarmDistrictHouse = false;

  if (action.kind === "barracks") {
    const first = !action.role && state.structures.barracks + state.foundations.barracks + state.queued.barracks === 0;
    if (first) {
      // User contract: all four opening citizen-soldiers throw up Barracks #1 together.
      builderPool = ["citizenSoldierWood"];
      builderCount = policy.firstBarracksBuilders;
      jobPriority.citizenSoldierWood = 20;
    } else {
      builderPool = ["citizenSoldierWood", "wood", "food_overflow_wood", "farm", "food_owned", "food", "stone", "metal"];
      builderCount = woodSurplus ? policy.surplusBarracksBuilders : policy.normalBarracksBuilders;
      jobPriority.citizenSoldierWood = Math.max(jobPriority.citizenSoldierWood || 0, woodSurplus ? 12 : 8);
      jobPriority.wood = Math.max(jobPriority.wood || 0, woodSurplus ? 10 : 6);
    }
  } else if (action.kind === "house") {
    const opening = state.structures.house + state.foundations.house + state.queued.house === 0;
    builderPool = opening ? ["citizenSoldierWood"] :
      ["farm", "food_owned", "food", "citizenSoldierWood", "wood", "food_overflow_wood", "stone", "metal"];
    builderCount = opening ? (Number(policy.openingHouseBuilders) || 4) :
      severeWood ? policy.emergencyHouseBuilders : woodSurplus ? policy.surplusHouseBuilders : policy.normalHouseBuilders;
    if (opening)
      jobPriority.citizenSoldierWood = 30;
    // Once fields exist, nearby farmers are ideal house builders: short walk, build,
    // return to the same field. A food-heavy bank strengthens that preference.
    preferFarmDistrictHouse = state.structures.field > 0 && state.workers.farm >= 3;
    if (preferFarmDistrictHouse) {
      jobPriority.farm = Math.max(jobPriority.farm || 0, food >= wood ? 10 : 5);
      jobPriority.food_owned = Math.max(jobPriority.food_owned || 0, food >= wood ? 8 : 4);
    }
    if (woodSurplus) {
      jobPriority.citizenSoldierWood = Math.max(jobPriority.citizenSoldierWood || 0, 9);
      jobPriority.wood = Math.max(jobPriority.wood || 0, 8);
    }
  } else {
    builderPool = ["citizenSoldierWood", "wood", "food_overflow_wood", "farm", "food_owned", "food", "stone", "metal"];
    const majorStrategic = ["arsenal", "gymnasium", "prytaneion", "cleruchy"].includes(action.kind);
    const totalBank = food + wood + stone + metal;
    if (majorStrategic) {
      const severe = wood >= policy.severeConstructionResourceBank || totalBank >= (Number(policy.severeMajorStrategicBuilderBank) || 3000);
      const abundant = wood >= policy.surplusConstructionResourceBank || totalBank >= (Number(policy.majorStrategicBuilderBank) || 1800);
      builderCount = severe ? (Number(policy.severeMajorStrategicBuilders) || 10) :
        abundant ? (Number(policy.surplusMajorStrategicBuilders) || 8) : (Number(policy.majorStrategicBuilders) || 5);
      jobPriority.citizenSoldierWood = Math.max(jobPriority.citizenSoldierWood || 0, severe ? 16 : abundant ? 14 : 11);
      jobPriority.wood = Math.max(jobPriority.wood || 0, severe ? 15 : abundant ? 13 : 10);
      jobPriority.food_overflow_wood = Math.max(jobPriority.food_overflow_wood || 0, 9);
    } else {
      builderCount = woodSurplus ? policy.surplusStrategicBuilders : policy.normalStrategicBuilders;
      if (woodSurplus) {
        jobPriority.citizenSoldierWood = Math.max(jobPriority.citizenSoldierWood || 0, 9);
        jobPriority.wood = Math.max(jobPriority.wood || 0, 8);
      }
    }
  }

  return { ...action, builderPool, builderCount, builderJobPriority: jobPriority, preferFarmDistrictHouse };
}

// IT15.8.42: one live-state spending arbiter sits above the individual farm,
// production and technology planners.  Those planners may propose useful work, but a
// proposal is not permission to spend the same scarce wood several different ways.
function arbitrateEconomicSpending(actions, state, policy, farm, foodInfrastructureEmergency) {
  const measuredWood = Math.max(0, Number(state.flags.measuredWoodIncomeRate) || 0);
  const effectiveWoodWorkers = Math.max(0, Number(state.workers.wood) || 0);
  const activeBurn = state.structures.barracks >= 2 ? state.food.twoBarracksFoodBurnRate :
    state.structures.barracks >= 1 ? state.food.oneBarracksFoodBurnRate : state.food.ccFoodBurnRate;
  const foodSecure = state.resources.food >= (Number(policy.economyArbiterFoodSurplusBank) || 800) &&
    (farm.measuredIncome >= activeBurn * 0.90 || state.structures.field >= 6);
  const woodContinuityWeak = !!(state.flags.woodIncomeStalled || state.flags.phaseWoodCrisis) ||
    measuredWood < (Number(policy.economyArbiterMinimumMeasuredWoodRate) || 8) ||
    effectiveWoodWorkers < (Number(policy.economyArbiterMinimumEffectiveWoodWorkers) || 12);
  const woodCrisis = state.resources.wood <= (Number(policy.economyArbiterWoodCrisisBank) || 250) &&
    (woodContinuityWeak || foodSecure);
  const utilization = Math.max(0, Math.min(1, Number(state.housing.militaryTrainerUtilization) || 0));
  const blocked = [];

  const keep = action => {
    if (!action || !["BUILD", "RESERVE"].includes(action.type))
      return true;
    const emergencyFood = foodInfrastructureEmergency || action.priority >= 110 ||
      action.role === "farm_hub_deadlock";
    if (woodCrisis && foodSecure && !emergencyFood &&
        (action.kind === "field" || action.kind === "farmstead")) {
      blocked.push(`${action.kind}:${action.role || "optional"}:food-secure/wood-critical`);
      return false;
    }
    if (woodCrisis && action.kind === "temple") {
      blocked.push(`${action.kind}:${action.role || "economic"}:wait-for-wood-continuity`);
      return false;
    }
    if (action.kind === "barracks" && ["third_p2", "fourth_p3", "fifth_p3"].includes(action.role)) {
      const sustainable = !woodContinuityWeak &&
        state.resources.wood >= (Number(policy.economyArbiterThirdBarracksWoodBank) || 350) &&
        utilization >= (Number(policy.economyArbiterTrainerUtilization) || 0.75);
      if (!sustainable) {
        blocked.push(`${action.kind}:${action.role}:throughput=${utilization.toFixed(2)}/wood=${Math.round(state.resources.wood)}`);
        return false;
      }
    }
    return true;
  };

  return { actions: actions.filter(keep), blocked, woodCrisis, foodSecure,
    effectiveWoodWorkers, measuredWood, trainerUtilization: utilization };
}

function planEconomy(rawState, overrides = {}) {
  const policy = mergePolicy(overrides);
  const state = normalizeState(rawState);
  const actions = [];
  const reservations = { food: 0, wood: 0, stone: 0, metal: 0 };

  const farm = fieldDemand(state, policy);
  const woodsite = woodWorksiteDecision(state, policy);
  const housing = housingDecision(state, policy, farm, woodsite);
  // IT14.55: detect the impossible food-layout state directly. Natural-food dropsites
  // are not proof that the permanent farm network has usable field geometry.
  const foodCapacityDeadlock = !farm.naturalFirstHold && farm.missingFields > 0 &&
    state.food.fieldCapacityKnown && state.food.openFieldSlots <= 0 &&
    state.foundations.field + state.queued.field === 0;
  // IT14.60: measured delivered food is the final authority. A sustained shortfall
  // while permanent fields are missing makes food infrastructure an emergency even
  // when the biome still reports natural food somewhere on the map.
  const foodInfrastructureEmergency = !farm.naturalFirstHold && farm.missingFields > 0 &&
    Number(state.food.foodInfrastructureDeficitSeconds || 0) >= Number(policy.foodInfrastructureEmergencySustainSeconds || 15);
  // Missing long-term target fields are not an immediate food shortage. A hub is
  // justified by insufficient delivered income and a short bank bridge, or genuine
  // food-capacity idling with a modest bank. Keep the starving two-field escape.
  const activeFoodBurn = state.structures.barracks >= 2 ? state.food.twoBarracksFoodBurnRate :
    state.structures.barracks >= 1 ? state.food.oneBarracksFoodBurnRate : state.food.ccFoodBurnRate;
  const foodCapacityNeedsExpansion = state.resources.food < 200 ||
    (farm.measuredIncome < activeFoodBurn * (Number(policy.foodRateSafetyMargin) || 1.12) &&
     state.resources.food < Math.max(200, activeFoodBurn * 60)) ||
    (state.workers.idle >= farm.farmersPerField && state.resources.food < 500);
  const severeFoodCapacityDeadlock = foodCapacityDeadlock &&
    (state.workers.overflowWood >= policy.foodCapacityDeadlockPauseOverflow ||
     state.workers.idle >= policy.foodCapacityDeadlockPauseOverflow ||
     state.resources.food < policy.foodCapacityDeadlockFoodBank);

  // 1. Existing foundations are obligations, not optional projects.
  for (const kind of ["house", "farmstead", "field", "storehouse", "barracks", "market", "forge", "temple"]) {
    if (state.foundations[kind] > 0)
      actions.push({ type: "MAINTAIN_CONSTRUCTION", kind, priority: 100, reason: "foundation exists" });
  }

  // 2. First infrastructure. These are independent opening tasks, but reserve their real costs.
  if (state.structures.farmstead + state.foundations.farmstead + state.queued.farmstead === 0) {
    const cost = costOf(state, policy, "farmstead");
    if (resourceEnough(state.resources, cost, reservations)) {
      actions.push({ type: "BUILD", kind: "farmstead", priority: 95, builderPool: ["food", "food_owned", "farm"], reason: "opening food dropsite missing" });
      addReservation(reservations, cost);
    }
  }
  if (state.structures.storehouse + state.foundations.storehouse + state.queued.storehouse === 0) {
    const cost = costOf(state, policy, "storehouse");
    if (resourceEnough(state.resources, cost, reservations)) {
      actions.push({ type: "BUILD", kind: "storehouse", priority: 95, builderPool: ["wood", "citizenSoldierWood"], reason: "opening wood dropsite missing" });
      addReservation(reservations, cost);
    }
  }

  // 3. Housing is a hard reservation before optional expansion/tech/military spending.
  if (housing.needed) {
    const cost = costOf(state, policy, "house");
    const canBuildHouseNow = resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    if (canBuildHouseNow)
      actions.push({ type: "BUILD", kind: "house", priority: 90, builderPool: ["wood", "citizenSoldierWood"], reason: housing.reason });
    else
      actions.push({ type: "RESERVE", kind: "house", priority: 90, cost, reason: housing.reason });

    if (housing.free <= 0)
      actions.push({ type: "PAUSE_POPULATION_TRAINING", priority: 89, reason: "avoid hard population block until house is secured" });
  }

  // 4. First barracks. Its 200 wood is reserved from ~2:15 and the building is NOT
  // gated by an arbitrary field count. If berries/fruit can sustain the opening, Expert
  // uses them; field timing is handled independently by the food-runway model.
  const hasHouse = state.structures.house > 0;
  const fieldPipeline = state.structures.field + state.foundations.field + state.queued.field;
  const hasBarracksTask = state.structures.barracks + state.foundations.barracks + state.queued.barracks > 0;
  // IT15.8.5: House #1 and actual affordability are the opening Barracks clock.
  // The former 2:15 reserve / 2:30 build timers made Expert sit on 200+ wood.
  // Housing is processed above, so its genuinely needed reservation is still honored.
  if (!hasBarracksTask && hasHouse) {
    const cost = costOf(state, policy, "barracks");
    const canBuild = resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    if (canBuild)
      actions.push({ type: "BUILD", kind: "barracks", priority: 99, builderPool: ["wood", "citizenSoldierWood"], reason: "first House secured and Barracks wood available" });
    else
      actions.push({ type: "RESERVE", kind: "barracks", priority: 99, cost, reason: "reserve first-barracks wood immediately after House #1" });
  }

  // Second barracks. IT14.4 starts the decision early enough for the BUILDING to
  // finish near 5:00, not merely begin at 5:00. The original five-completed-field
  // measured-food gate remains valid. A second early path recognizes that three fields
  // already in the pipeline plus a large safe natural-food runway can support building
  // production capacity before the permanent farm economy is fully online.
  const completedBarracks = state.structures.barracks;
  const pendingBarracks = state.foundations.barracks + state.queued.barracks;
  const secondReserveWindow = state.time >= policy.secondBarracksReserveTime;
  const secondBuildWindow = state.time >= policy.secondBarracksTargetTime;
  const secondHardWindow = state.time >= policy.secondBarracksHardDeadline;
  const naturalFoodRemaining = Math.max(0, Number(state.food.totalNaturalRemaining) || 0);
  const naturalFoodRunway = Math.max(0, Number(state.food.naturalRunwaySeconds) || 0);
  const infrastructureNaturalReady = farm.naturalFirstHold ||
    (naturalFoodRemaining >= policy.naturalFoodInfrastructureRemaining &&
     naturalFoodRunway >= policy.naturalFoodInfrastructureRunwaySeconds);
  const secondNaturalReady = naturalFoodRemaining >= policy.secondBarracksEarlyNaturalFood &&
    naturalFoodRunway >= policy.secondBarracksEarlyNaturalRunwaySeconds;
  const secondEarlyReady = secondNaturalReady ||
    (fieldPipeline >= policy.secondBarracksEarlyFieldPipeline &&
     (naturalFoodRemaining >= policy.secondBarracksEarlyNaturalFood || state.resources.food >= policy.secondBarracksEarlyFoodBank));
  // IT14.96: the old "hard deadline" is now only a time window. It may never override
  // the actual food/wood capacity tests below; an empty second trainer is negative value.
  const requiredSecondSupportedFields = Math.max(1, Number(policy.secondBarracksRequiredSupportedFields) || 6);
  const supportedSecondFields = state.food.fieldCapacityKnown ?
    Math.max(fieldPipeline, Number(state.food.supportedFieldSlots) || 0) :
    Math.max(fieldPipeline, Math.max(1, state.structures.farmstead + state.foundations.farmstead + state.queued.farmstead) * policy.fieldsPerFarmstead);
  const secondLayoutReady = farm.naturalFirstHold || supportedSecondFields >= requiredSecondSupportedFields;
  // IT14.96: a timer is not an economy. When natural food is gone, Barracks #2 requires
  // six COMPLETED Fields plus enough measured/projected food throughput. It also waits
  // through a forecast-proven wood crisis: a second production building is useless when
  // the first one cannot be kept supplied.
  const secondPermanentFoodReady = state.structures.field >= policy.minimumCompletedFieldsBeforeSecondBarracks;
  const measuredWood = Math.max(0, Number(state.flags.measuredWoodIncomeRate) || 0);
  const accessibleWood = Math.max(0, Number(state.flags.woodForecastAccessible) || 0);
  const realWoodCrisis = !!state.flags.woodIncomeStalled ||
    (state.flags.woodForecastStatus === "critical" && measuredWood < 8 && accessibleWood < 1200);
  const woodProductionReady = !realWoodCrisis && (
    measuredWood >= 8 || Math.max(0, Number(state.resources.wood) || 0) >= 450 || accessibleWood >= 1200);
  // Six completed, supported Fields are the durable launch proof. Do not make the
  // Barracks wait another minute for measured income to catch up while newly staffed
  // Fields are already the physical capacity the rule asked for.
  const constrainedLayout = state.phase === 1 && state.time >= 480 && state.population.used >= 90 &&
    state.structures.field === 5 && fieldPipeline === 5 && state.food.fieldCapacityKnown &&
    state.food.openFieldSlots === 0 && state.resources.food >= 600 && measuredWood >= 8;
  const secondCapacityReady = woodProductionReady && (constrainedLayout ||
    (farm.naturalFirstHold ? secondEarlyReady : secondPermanentFoodReady && secondLayoutReady));

  // IT14.75: Barracks #2 is NOT allowed to manufacture farm topology.
  // The shared permanent-food planner owns Farmstead expansion and must first fill
  // the opening/existing hubs. If the six-field layout is not ready, Barracks #2
  // simply waits while that planner adds Fields (and, only after saturation, a hub).
  // This removes the legacy `second_barracks_food_block` bypass that could queue
  // Farmstead #2/#3 before the existing hub had been used.

  if (completedBarracks === 1 && pendingBarracks === 0 && hasHouse && secondReserveWindow && secondCapacityReady) {
    const cost = costOf(state, policy, "barracks");
    const canBuild = (secondBuildWindow || secondHardWindow) && resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    if (canBuild)
      actions.push({ type: "BUILD", kind: "barracks", role: "second", priority: 97, builderPool: ["wood", "citizenSoldierWood"], reason: `second barracks capacity-ready (fields ${state.structures.field}/${fieldPipeline} built/pipeline, supported ${supportedSecondFields}/${requiredSecondSupportedFields}, natural ${Math.round(naturalFoodRemaining)}, naturalRunway ${Math.round(Number(state.food.naturalRunwaySeconds) || 0)}s, bridge ${Math.round(farm.secondBarracksBridgeSeconds)}s)` });
    else
      actions.push({ type: "RESERVE", kind: "barracks", role: "second", priority: 97, cost, reason: "reserve wood for second barracks after six-field layout is secured" });
  }

  const strategicBuilderPool = ["wood", "citizenSoldierWood", "food", "food_owned", "food_overflow_wood", "farm", "stone", "metal"];

  // IT14.37: the P1 temple is an ACTION, not merely a reservation that blocks Forge #1.
  // Once Barracks #2 is complete, give the economic aura a real protected build window
  // before optional expansion can consume the same 200 wood.
  const earlyTemplePipeline = state.structures.temple + state.foundations.temple + state.queued.temple;
  const economicWorkers = Math.max(0, state.workers.food + state.workers.farm + state.workers.wood + state.workers.stone + state.workers.metal);
  const adaptiveTempleWindow = !state.flags.p1RushDoctrine && completedBarracks >= 1 &&
    state.population.used >= (Number(policy.p1TempleAdaptivePopulation) || 45) &&
    economicWorkers >= (Number(policy.p1TempleMinimumEconomicWorkers) || 30) &&
    !state.flags.woodIncomeStalled && !state.flags.phaseWoodCrisis;
  const p1TempleReadyNow = state.phase === 1 && state.flags.templeBuildable && (completedBarracks >= 2 || adaptiveTempleWindow) &&
    earlyTemplePipeline === 0 && state.population.used >=
      (adaptiveTempleWindow ? (Number(policy.p1TempleAdaptivePopulation) || 45) : policy.p1TemplePopulation) &&
    (fieldPipeline >= policy.p1TempleMinimumFieldPipeline || infrastructureNaturalReady);
  if (p1TempleReadyNow) {
    const cost = costOf(state, policy, "temple");
    const protectedCost = { ...cost, wood: (cost.wood || 0) + policy.p1TempleWoodReserve };
    const canBuild = resourceEnough(state.resources, protectedCost, reservations);
    addReservation(reservations, cost);
    if (canBuild)
      actions.push({ type: "BUILD", kind: "temple", role: "p1_resource_aura", priority: 98, builderCount: 4,
        builderPool: strategicBuilderPool, reason: "Village worker-efficiency temple after barracks 2" });
    else
      actions.push({ type: "RESERVE", kind: "temple", role: "p1_resource_aura", priority: 98, cost,
        reason: "protect P1 worker-efficiency temple before forge/expansion spending" });
  }

  // IT14.35 keeps the two-forge staging, but Village-phase City States get their
  // worker-efficiency temple first once its normal post-barracks window is open.
  // This matches the intended Barracks #2 -> Temple -> P2/Forge transition without
  // changing the second-barracks timing or blocking Forge #1 once Town is reached.
  const preForgeTemplePipeline = state.structures.temple + state.foundations.temple + state.queued.temple;
  const p1TemplePriorityPending = state.phase === 1 && state.flags.templeBuildable &&
    (completedBarracks >= 2 || adaptiveTempleWindow) && preForgeTemplePipeline === 0 &&
    state.population.used >= (adaptiveTempleWindow ? (Number(policy.p1TempleAdaptivePopulation) || 45) : policy.p1TemplePopulation) &&
    (fieldPipeline >= policy.p1TempleMinimumFieldPipeline || infrastructureNaturalReady);

  // IT15.8.32: the P3 economy needs its first barter outlet as soon as Town
  // begins. Reserve it ahead of the first Town forge; an actual P2 push keeps
  // its existing two-barracks timing and the Village forge remains untouched.
  const marketPipeline = state.structures.market + state.foundations.market + state.queued.market;
  const earlyBoomMarket = state.phase >= 2 && !!state.flags.p3BoomDoctrine;
  if (state.phase >= 2 && marketPipeline === 0 &&
      state.structures.barracks >= (earlyBoomMarket ? 1 : 2) &&
      state.population.used >= (earlyBoomMarket ? Math.min(65, policy.phase2MarketPopulation) : policy.phase2MarketPopulation)) {
    const cost = costOf(state, policy, "market");
    const canBuildMarket = state.resources.wood >= (cost.wood || 0) + policy.phase2MarketWoodReserve &&
      state.resources.food >= (cost.food || 0) && state.resources.stone >= (cost.stone || 0) && state.resources.metal >= (cost.metal || 0) &&
      resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    actions.push(canBuildMarket ?
      { type: "BUILD", kind: "market", role: "town_market", priority: earlyBoomMarket ? 100 : 94,
        builderPool: strategicBuilderPool, reason: "establish Town market and barter/dropsite capacity" } :
      { type: "RESERVE", kind: "market", role: "town_market", priority: earlyBoomMarket ? 100 : 94,
        cost, reason: "protect first Town market before optional P2 spending" });
  }

  const forgePipeline = state.structures.forge + state.foundations.forge + state.queued.forge;
  const forgePending = state.foundations.forge + state.queued.forge;
  const p3BoomForge = !!state.flags.p3BoomDoctrine;
  let transitionForgeTarget = 0;
  const scarcityForgeReady = state.phase >= 2 && state.flags.athensWoodScarcityForge &&
    state.structures.barracks >= 1 && state.population.used >= 55 &&
    (state.structures.field >= 6 || infrastructureNaturalReady);
  const forgeOnePopulation = p3BoomForge ? (policy.p3BoomForge1Population || 60) : policy.phase2Forge1Population;
  const forgeOneTime = p3BoomForge ? (policy.p3BoomForge1Time || 300) : policy.phase2ForgeTransitionTime;
  const forgeOneReady = (scarcityForgeReady || state.structures.barracks >= 2 &&
    state.population.used >= forgeOnePopulation &&
    (state.structures.field >= policy.phase2ForgeTransitionMinimumFields || infrastructureNaturalReady) &&
    (state.phase >= 2 || state.time >= forgeOneTime)) &&
    !p1TemplePriorityPending;
  if (forgeOneReady)
    transitionForgeTarget = 1;
  // IT15.3: P3 converts boom resources into parallel Forge throughput early enough
  // that all relevant military tiers can be finished before the army is ready to march.
  // Other doctrines keep the older on-demand second-lane rule.
  const forgeTwoPopulation = p3BoomForge ? (policy.p3BoomForge2Population || 72) : policy.phase2Forge2Population;
  const forgeTwoFoodBank = p3BoomForge ? (policy.p3BoomForge2FoodBank || 300) : policy.phase2ForgeSecondFoodBank;
  const forgeTwoReady = state.phase >= 2 &&
    state.flags.forgeSecondUseful &&
    state.structures.barracks >= 2 &&
    state.population.used >= forgeTwoPopulation &&
    (state.structures.field >= policy.phase2ForgeSecondMinimumFields || infrastructureNaturalReady) &&
    state.resources.food >= forgeTwoFoodBank;
  if (forgeTwoReady)
    transitionForgeTarget = 2;
  const forgeThreeReady = p3BoomForge && (Number(policy.p3BoomMaximumRoutineForges) || 2) >= 3 &&
    state.phase >= 2 && state.flags.forgeThirdUseful &&
    state.structures.barracks >= 2 &&
    state.population.used >= (policy.p3BoomForge3Population || 90) &&
    (state.structures.field >= (policy.p3BoomForge3MinimumFields || 6) || infrastructureNaturalReady) &&
    state.resources.food >= (policy.p3BoomForge3FoodBank || 450);
  if (forgeThreeReady)
    transitionForgeTarget = 3;
  if (forgePipeline < transitionForgeTarget && forgePending === 0) {
    const cost = costOf(state, policy, "forge");
    const canBuild = resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    const next = forgePipeline + 1;
    const priority = next === 1 ? 96 : next === 2 ? 95 : 90;
    if (canBuild)
      actions.push({ type: "BUILD", kind: "forge", role: `transition_forge_${next}`, priority,
        builderPool: strategicBuilderPool, reason: `phase infrastructure forge ${next}/${transitionForgeTarget}` });
    else
      actions.push({ type: "RESERVE", kind: "forge", role: `transition_forge_${next}`, priority,
        cost, reason: `reserve forge ${next}/${transitionForgeTarget} before optional expansion` });
  }

  // Town-phase production ramp. P1 remains exactly two barracks. Once P2 is
  // complete, eight established fields and a modest resource bank are enough to
  // justify barracks #3; this should not wait for the full ten-field mature goal.
  const thirdBarracksReady = state.phase >= 2 && completedBarracks === 2 && pendingBarracks === 0 &&
    // Get the first market online before barracks #3 so Expert gains a dropsite,
    // barter safety valve and one Town-class structure instead of letting a difficult
    // barracks placement reserve the same wood every frame.
    (state.structures.market + state.foundations.market + state.queued.market) >= 1 &&
    state.population.used >= policy.phase2ThirdBarracksPopulation &&
    (state.structures.field >= policy.phase2ThirdBarracksMinimumFields || infrastructureNaturalReady) &&
    state.resources.food >= policy.phase2ThirdBarracksFoodBank &&
    state.resources.wood >= Math.max(policy.phase2ThirdBarracksWoodBank,
      Number(policy.economyArbiterThirdBarracksWoodBank) || 350) &&
    state.housing.militaryTrainerUtilization >= (Number(policy.economyArbiterTrainerUtilization) || 0.75);
  if (thirdBarracksReady) {
    const cost = costOf(state, policy, "barracks");
    if (resourceEnough(state.resources, cost, reservations)) {
      actions.push({ type: "BUILD", kind: "barracks", role: "third_p2", priority: 93, builderPool: strategicBuilderPool, reason: `Town production ramp (${state.population.used} pop, ${state.structures.field} fields)` });
      addReservation(reservations, cost);
    }
  }

  // IT14.59: City boom converts the mature bank into production throughput. The
  // fourth/fifth Barracks are impossible before P3 by construction.
  if (state.phase >= 3 && pendingBarracks === 0 && completedBarracks >= 3 && completedBarracks < 5) {
    const fourth = completedBarracks === 3;
    const popGate = fourth ? policy.cityFourthBarracksPopulation : policy.cityFifthBarracksPopulation;
    const foodGate = fourth ? policy.cityFourthBarracksFoodBank : policy.cityFifthBarracksFoodBank;
    const woodGate = fourth ? policy.cityFourthBarracksWoodBank : policy.cityFifthBarracksWoodBank;
    if (state.population.used >= popGate && state.resources.food >= foodGate && state.resources.wood >= woodGate) {
      const cost = costOf(state, policy, "barracks");
      if (resourceEnough(state.resources, cost, reservations)) {
        actions.push({ type: "BUILD", kind: "barracks", role: fourth ? "fourth_p3" : "fifth_p3",
          priority: fourth ? 94 : 92, builderPool: strategicBuilderPool,
          reason: `City all-in production ramp ${completedBarracks + 1}/5 (${state.population.used} pop)` });
        addReservation(reservations, cost);
      }
    }
  }

  // If the next phase still needs another Town-class structure, add a second
  // strategically placed market after the core P2 military infrastructure exists.
  // This gives Athens the useful 2-market path to City Phase without invoking Petra's
  // generic building planner or disturbing the first market placement.
  const needsTownStructure = state.phase === 2 &&
    Number(state.flags.phase3TownRequired || 0) > Number(state.flags.phase3TownCount || 0);
  if (needsTownStructure && state.flags.marketBuildable && state.structures.market === 1 &&
      state.foundations.market + state.queued.market === 0 &&
      state.structures.barracks >= 2 &&
      state.population.used >= policy.phase2SecondMarketPopulation) {
    const phaseSupportPriority = Number(policy.phase3TownSupportPriority) || 91;
    const cost = costOf(state, policy, "market");
    const canBuildSecondMarket = state.resources.wood >= (cost.wood || 0) + policy.phase2SecondMarketWoodReserve &&
      state.resources.food >= (cost.food || 0) && state.resources.stone >= (cost.stone || 0) && state.resources.metal >= (cost.metal || 0) &&
      resourceEnough(state.resources, cost, reservations);
    addReservation(reservations, cost);
    if (canBuildSecondMarket)
      actions.push({ type: "BUILD", kind: "market", role: "phase3_town_support", priority: phaseSupportPriority,
        builderPool: strategicBuilderPool, reason: `satisfy Town requirement ${state.flags.phase3TownCount}/${state.flags.phase3TownRequired} for P3` });
    else
      actions.push({ type: "RESERVE", kind: "market", role: "phase3_town_support", priority: phaseSupportPriority, cost,
        reason: `reserve second Town building for P3 (${state.flags.phase3TownCount}/${state.flags.phase3TownRequired})` });
  }

  // IT14.35: temples are economic infrastructure, not a P2 luxury. They are buildable
  // in Village phase in CWA and their 75m worker aura pays back while the economy is
  // still growing. Barracks #2 remains the hard military priority; after it is complete,
  // establish one temple once a modest permanent-food pipeline exists. If the P1 window
  // was missed, retain a P2 fallback around the established worker/resource district.
  const templePending = state.structures.temple + state.foundations.temple + state.queued.temple;
  const p2TempleReady = state.phase >= 2 && state.structures.barracks >= 2 &&
    state.population.used >= policy.phase2TemplePopulation &&
    (fieldPipeline >= policy.phase2TempleMinimumFields || infrastructureNaturalReady);
  if (state.flags.templeBuildable && templePending === 0 && p2TempleReady) {
    const cost = costOf(state, policy, "temple");
    const protectedCost = { ...cost, wood: (cost.wood || 0) + (policy.phase2TempleWoodReserve || 0) };
    const canBuildTemple = resourceEnough(state.resources, protectedCost, reservations);
    addReservation(reservations, cost);
    if (canBuildTemple)
      actions.push({ type: "BUILD", kind: "temple", role: "resource_aura", priority: 97, builderCount: 4,
        builderPool: strategicBuilderPool, reason: "establish worker-efficiency temple during Town growth" });
    else
      actions.push({ type: "RESERVE", kind: "temple", role: "resource_aura", priority: 97, cost,
        reason: "protect early worker-efficiency temple from optional spending" });
  }

  // 5. Wood rollover is a hard economic continuity obligation. Once a large
  // wood workforce is outgrowing the current site, reserve/build the next dropsite
  // before optional farm expansion can spend the same wood.
  const totalStores = state.structures.storehouse + state.foundations.storehouse + state.queued.storehouse;
  const maximumWoodStores = state.phase >= 2 ? policy.maximumTownWoodStorehouses : policy.maximumVillageWoodStorehouses;
  const liveWoodServiceStores = Math.max(0, Number(state.flags.woodServiceStorehouses) || 0);
  const continuityEmergency = !!(state.flags.phaseWoodCrisis || state.flags.woodIncomeStalled);
  const underSoftWoodDistrictCap = liveWoodServiceStores < maximumWoodStores;
  // When food capacity is deadlocked and wood is already abundant, another ordinary
  // forest Storehouse is not the bottleneck. A true phase/wood-income emergency can
  // still override this brake.
  const woodExpansionBrake = foodCapacityDeadlock && !continuityEmergency &&
    state.resources.wood >= policy.foodCapacityDeadlockWoodSurplus;
  if (totalStores >= 1 && !woodExpansionBrake && (underSoftWoodDistrictCap || continuityEmergency) && woodsite.expand &&
      state.foundations.storehouse + state.queued.storehouse === 0) {
    const cost = costOf(state, policy, "storehouse");
    const canBuild = resourceEnough(state.resources, cost, reservations);
    const priority = continuityEmergency ? (Number(policy.phaseWoodRecoveryDropsiteActionPriority) || 125) : 92;
    addReservation(reservations, cost);
    if (canBuild)
      actions.push({ type: "BUILD", kind: "storehouse", role: "expansion", priority, builderPool: ["wood", "citizenSoldierWood"],
        reason: woodsite.reason + ` (live wood districts ${liveWoodServiceStores}/${maximumWoodStores})` });
    else
      actions.push({ type: "RESERVE", kind: "storehouse", role: "expansion", priority, cost,
        reason: continuityEmergency ? "wood continuity emergency: reserve the next 100 wood for a forest dropsite" :
          "reserve wood for the next worksite before optional spending" });
  }

  // 6. Natural food outranks additional farming. If another worthwhile in-territory
  // fruit/berry cluster needs a dropsite, cover it before spending the same wood on
  // extra fields. Barracks reservations above still win, so military timing is protected.
  if (farm.mode === "natural_expand") {
    const currentFarmsteads = state.structures.farmstead + state.foundations.farmstead + state.queued.farmstead;
    if (currentFarmsteads >= 1 &&
        currentFarmsteads < Math.max(1, Number(policy.maximumNaturalFoodFarmsteads) || 5) &&
        state.foundations.farmstead + state.queued.farmstead === 0) {
      const cost = costOf(state, policy, "farmstead");
      // IT14.78: if we are preparing/operating Barracks while the food bank/runway is
      // already tight, servicing the discovered natural-food branch outranks adding
      // more military throughput that the current food network cannot sustain.
      const barracksPipeline = state.structures.barracks + state.foundations.barracks + state.queued.barracks;
      const foodSupportPressure = barracksPipeline >= 1 &&
        (state.resources.food < 350 || (Number(state.food.naturalRunwaySeconds) || 0) < 240);
      const naturalExpansionPriority = foodSupportPressure ? 101 : 96;
      if (resourceEnough(state.resources, cost, reservations)) {
        actions.push({ type: "BUILD", kind: "farmstead", role: "natural_expansion", priority: naturalExpansionPriority, builderPool: ["food", "food_owned", "farm"], reason: "cover worthwhile in-territory natural food before expanding farms" });
        addReservation(reservations, cost);
      } else {
        actions.push({ type: "RESERVE", kind: "farmstead", role: "natural_expansion", priority: naturalExpansionPriority, cost, reason: "reserve wood for higher-throughput natural food" });
        addReservation(reservations, cost);
      }
    }
  }

  // 7. Permanent farm capacity is just-in-time. Fill legal touching slots first and only
  // create another farm hub after current slots are truly exhausted.
  if (farm.missingFields > 0 || farm.prebuild || farm.mode === "prepare" || farm.mode === "transition") {
    const currentFarmsteads = state.structures.farmstead + state.foundations.farmstead + state.queued.farmstead;
    const existingFields = state.structures.field + state.foundations.field + state.queued.field;
    const pendingFields = state.foundations.field + state.queued.field;

    const theoreticalFieldSlots = Math.max(1, currentFarmsteads) * policy.fieldsPerFarmstead;
    const supportedFieldSlots = state.food.fieldCapacityKnown ?
      Math.max(existingFields, state.food.supportedFieldSlots) : theoreticalFieldSlots;
    const openFieldSlots = state.food.fieldCapacityKnown ?
      Math.max(0, state.food.openFieldSlots) : Math.max(0, supportedFieldSlots - existingFields);

    // IT14.21 farmstead contract:
    // A) an uncovered worthwhile in-territory natural-food source may get its own dropsite
    //    through the natural_expand branch above; OR
    // B) a permanent farm hub may be added only after an existing hub is genuinely full:
    //    at least 3 completed fields around that saturated hub and no legal touching slot.
    // High field demand by itself is NEVER permission to spam another farmstead.
    const saturatedHubReady = state.food.maxSaturatedHubFields >= policy.minimumFieldsBeforeNextFarmHub;
    // IT14.80: network saturation uses the compact/exhaustive live Field probe, but
    // an arbitrary four/five-Field prerequisite. If two Farmsteads have both been used
    // and the exhaustive scanner proves ZERO remaining local slots, a third compact hub
    // is allowed. This escapes 2+1 (or 1+1) geometry without permitting Farmstead spam.
    const naturalGroundClearedForPermanentHub =
      Math.max(0, Number(state.food.totalNaturalRemaining) || 0) <= policy.naturalExpansionDepletionThreshold;
    // IT14.80: temporary berry/fruit footprints are future Field space, not proof that
    // an existing Farmstead is permanently saturated. Never buy a dedicated third hub
    // while meaningful safe/local natural food still occupies those districts. Finish
    // the food, let the obstruction disappear, then re-run the compact pinwheel search.
    const saturatedNetworkReady = currentFarmsteads >= 2 && existingFields >= 2 && openFieldSlots <= 0 &&
      naturalGroundClearedForPermanentHub;
    // IT14.40: the opening berry/fruit farmstead is deliberately placed as a dropsite,
    // not a perfect farm hub. On some maps it has exactly two legal field slots. Waiting
    // for three completed fields before permitting hub #2 creates a hard food deadlock:
    // 10 fields wanted, 2 possible, thousands of wood banked. Once natural food is
    // exhausted, two genuinely saturated fields are enough to prove the opening hub is
    // fully utilized. This exception applies only to the single opening-farmstead case.
    const constrainedOpeningHubReady = currentFarmsteads === 1 &&
      existingFields >= policy.minimumFieldsBeforeConstrainedOpeningFarmHub &&
      state.food.maxSaturatedHubFields >= policy.minimumFieldsBeforeConstrainedOpeningFarmHub &&
      openFieldSlots <= 0 &&
      Math.max(0, Number(state.food.totalNaturalRemaining) || 0) <= policy.naturalExpansionDepletionThreshold;
    // Zero slots is authoritative only AFTER natural ground clears and the controller's
    // exhaustive existing-hub scan. Once natural food is depleted and fields are still
    // missing, never require a Field that cannot exist in order to unlock the Farmstead
    // that would make it possible.
    // IT14.84: never require two Fields from an opening Farmstead that the live scanner
    // has already proven cannot fit them. If natural food is gone, fields are still
    // missing, no Field is pending and the opening hub has zero legal slots, hub #2 is
    // the recovery mechanism even when hub #1 managed only one (or zero) Fields. This
    // removes the circular 1-field-opening -> no-second-hub -> permanent starvation lock.
    // IT15.0: zero legal field slots is the evidence. Do not require two existing
    // fields from a two-Farmstead natural-food network before admitting that the network
    // cannot fit them. That circular prerequisite created the 14.99 two-Farmstead /
    // one-Field starvation state.
    // A proven capacity deadlock overrides the natural-ground preference. Otherwise
    // untouched fruit can permanently veto the hub needed to feed production.
    const forcedCapacityHubReady = foodCapacityDeadlock &&
      currentFarmsteads >= 1 && currentFarmsteads <= 2;
    // A permanent hub is a LAST resort after existing natural-food ground has cleared.
    // Natural-expansion Farmsteads above remain allowed because they are paying for an
    // actual new food district; this guard applies only to extra permanent farm hubs.
    const permanentHubNeeded = foodCapacityNeedsExpansion && farm.missingFields > 0 && openFieldSlots <= 0 &&
      pendingFields === 0 && (naturalGroundClearedForPermanentHub || forcedCapacityHubReady) &&
      (saturatedHubReady || saturatedNetworkReady || constrainedOpeningHubReady || forcedCapacityHubReady);
    const farmsteadActionAlreadyPlanned = actions.some(action => action && action.kind === "farmstead" && (action.type === "BUILD" || action.type === "RESERVE"));
    if (permanentHubNeeded && currentFarmsteads < Math.max(1, Number(policy.maximumFarmsteads) || 3) &&
        !farmsteadActionAlreadyPlanned && state.foundations.farmstead + state.queued.farmstead === 0) {
      const cost = costOf(state, policy, "farmstead");
      const forcedRole = forcedCapacityHubReady;
      const constrainedRole = !forcedRole && constrainedOpeningHubReady && !saturatedHubReady && !saturatedNetworkReady;
      const role = forcedRole ? "farm_hub_deadlock" : constrainedRole ? "farm_hub_constrained" : "farm_hub";
      const reason = forcedRole ?
        `FOOD CAPACITY DEADLOCK fields=${existingFields}/${farm.desiredFields} open=0 natural=${Math.round(state.food.totalNaturalRemaining)}; force dedicated farm hub now` :
        constrainedRole ?
        `opening food hub saturated at ${state.food.maxSaturatedHubFields} fields; ${farm.missingFields} fields still missing` :
        `completed farm layout has no touching field slots; ${farm.missingFields} fields still missing`;
      // A forced food-capacity hub normally costs wood only. Unrelated food/phase/unit
      // reservations must not make 1,200 banked wood look unaffordable; that exact false
      // reservation held IT15.8.13 at six Fields for several minutes. The hub still
      // reserves its own real cost immediately after admission.
      const capacityResourcesAvailable = forcedRole ? resourceEnough(state.resources, cost, {}) :
        resourceEnough(state.resources, cost, reservations);
      if (capacityResourcesAvailable) {
        actions.push({ type: "BUILD", kind: "farmstead", role, priority: forcedRole ? 114 : 96, builderCount: policy.farmsteadBuilderCap, builderPool: ["food", "food_owned", "farm"], reason });
        addReservation(reservations, cost);
      } else {
        actions.push({ type: "RESERVE", kind: "farmstead", role, priority: forcedRole ? 114 : 96, cost, reason: forcedRole ?
          "reserve wood immediately to escape zero-slot permanent-food deadlock" : constrainedRole ?
          "reserve wood to escape saturated two-field opening food hub" :
          "reserve wood for next compact farm hub after current fields finish" });
        addReservation(reservations, cost);
      }
    }

    const parallelFieldCap = (state.phase >= 2 || state.resources.wood >= policy.fieldParallelExpansionWoodBank) &&
      farm.missingFields >= 4 ? policy.maxConcurrentFieldTasksSurplus : policy.maxConcurrentFieldTasks;
    // IT14.49: uncovered worthwhile natural food is now a sequencing veto, not merely
    // a higher-priority reservation. If the planner has selected natural_expand, spend
    // the next wood on that farmstead before starting another field. Only a genuinely
    // critical food bank may use a field as an emergency bridge while placement retries.
    const naturalExpansionFieldEmergency = farm.mode === "natural_expand" &&
      state.resources.food < policy.naturalFoodEmergencyFieldFoodBank;
    if (farm.missingFields > 0 && openFieldSlots > 0 && pendingFields < parallelFieldCap &&
        (farm.mode !== "natural_expand" || naturalExpansionFieldEmergency || foodInfrastructureEmergency)) {
      const fieldCost = costOf(state, policy, "field");
      const availableStarts = Math.max(0, parallelFieldCap - pendingFields);
      // When permanent food is materially behind (for example 6 built vs 14 wanted),
      // use several idle civilians to create capacity in parallel instead of waiting for
      // one field to finish before placing the next. Existing hubs are always filled
      // before another farmstead is considered.
      const starts = Math.min(farm.missingFields, openFieldSlots, availableStarts);
      for (let i = 0; i < starts; ++i) {
        if (!resourceEnough(state.resources, fieldCost, reservations)) {
          if (i === 0) {
            actions.push({ type: "RESERVE", kind: "field", priority: foodInfrastructureEmergency ? 113 : 95, cost: fieldCost, reason: foodInfrastructureEmergency ? "sustained delivered-food deficit: reserve emergency field capacity" : "reserve wood for just-in-time permanent food capacity" });
            addReservation(reservations, fieldCost);
          }
          break;
        }
        actions.push({ type: "BUILD", kind: "field", role: `capacity_${i+1}`, priority: foodInfrastructureEmergency ? 113 : 95, builderPool: ["food", "food_owned", "farm"], reason: foodInfrastructureEmergency ? `sustained delivered-food deficit needs field capacity (${i+1}/${starts})` : farm.prebuild ? "natural-food runway says permanent food should be prepared now" : `${farm.mode} food mode needs field capacity (${i+1}/${starts})` });
        addReservation(reservations, fieldCost);
      }
    }
  }


  // IT14.55: do not manufacture dozens of civilians into a zero-slot food network.
  // Existing workers immediately build the forced hub/fields; civilian production
  // resumes automatically as soon as legal food capacity exists again.
  if (severeFoodCapacityDeadlock && state.population.used < 30)
    actions.push({ type: "PAUSE_POPULATION_TRAINING", priority: 111, reason: `food capacity deadlock: open=0 missing=${farm.missingFields} overflow=${state.workers.overflowWood} idle=${state.workers.idle}` });

  // IT14.63: Expert deliberately stops at two Forges. Their purpose is parallel
  // military research; a third Forge after the useful tech lanes are mostly exhausted
  // only consumes resources/builders without improving the timing.


  const arbitration = arbitrateEconomicSpending(actions, state, policy, farm, foodInfrastructureEmergency);
  for (let i = 0; i < arbitration.actions.length; ++i)
    arbitration.actions[i] = efficientBuilderIntent(arbitration.actions[i], state, policy);
  arbitration.actions.sort((a, b) => b.priority - a.priority);

  return {
    policy,
    state,
    derived: {
      accountedFreePopulation: accountedFreePopulation(state),
      houseTriggerFreePopulation: housing.trigger,
      foodMode: farm.mode,
      desiredFields: farm.desiredFields,
      desiredFarmsteads: farm.desiredFarmsteads,
      preferredFarmersPerField: farm.farmersPerField,
      effectiveWorkersPerField: farm.effectiveWorkersPerField,
      foodInfrastructureEmergency,
      farmPrebuild: farm.prebuild,
      maxSaturatedHubFields: state.food.maxSaturatedHubFields,
      fieldsForOneBarracks: farm.fieldsForOneBarracks,
      fieldsForTwoBarracks: farm.fieldsForTwoBarracks,
      requiredSecondFields: farm.requiredSecondFields,
      secondBarracksFoodReady: farm.secondBarracksFoodReady,
      secondBarracksBridgeSeconds: farm.secondBarracksBridgeSeconds,
      secondBarracksProjectedRate: farm.secondBarracksProjectedRate,
      woodsiteStatus: woodsite.status,
      economicArbitration: arbitration
    },
    reservations,
    authorizedSpend: arbitration.actions.filter(a => a.type === "BUILD").reduce((sum, a) => {
      const c = costOf(state, policy, a.kind);
      for (const type of ["food", "wood", "stone", "metal"])
        sum[type] += c[type] || 0;
      return sum;
    }, { food: 0, wood: 0, stone: 0, metal: 0 }),
    actions: arbitration.actions
  };
}

export {
  planEconomy,
  predictiveHouseTrigger,
  housingDecision,
  hasWorthwhileAlternativeFood,
  foodMode,
  fieldDemand,
  effectiveFieldWorkerUnits,
  woodWorksiteDecision,
  resourceEnough
  ,arbitrateEconomicSpending
};
