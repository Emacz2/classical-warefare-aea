import * as filters from "simulation/ai/common-api/filters.js";
import { aiWarn, SquareVectorDistance } from "simulation/ai/common-api/utils.js";
import * as difficulty from "simulation/ai/petra/difficultyLevel.js";
import { getLandAccess, getMaxStrength, isLineInsideEnemyTerritory, isSupplyFull, returnResources } from "simulation/ai/petra/entityExtend.js";
import { createObstructionMap } from "simulation/ai/petra/mapModule.js";
import { ExpertFixedConstructionPlan } from "simulation/ai/petra/expertFixedConstructionPlan.js";
import { TrainingPlan } from "simulation/ai/petra/queueplanTraining.js";
import { ResearchPlan } from "simulation/ai/petra/queueplanResearch.js";
import { Worker } from "simulation/ai/petra/worker.js";
import { AttackPlan } from "simulation/ai/petra/attackPlan.js";

import { createMemory, stepDecision } from "simulation/ai/petra/expertDecision/decisionEngine.js";
import { mergePolicy } from "simulation/ai/petra/expertDecision/policy.js";
import { buildResourceForecast, forecastBalanceDirective } from "simulation/ai/petra/expertDecision/resourceForecast.js";
import { chooseDoctrine, doctrineById, policyOverridesForDoctrine } from "simulation/ai/petra/expertDecision/strategyPolicy.js";
import { predictiveHouseTrigger, effectiveFieldWorkerUnits } from "simulation/ai/petra/expertDecision/economyPlanner.js";
import {
	createCivilianRoster, reconcileCivilianRoster, decideCivilianJob, decidePostOpeningCivilianJob, resourceBalanceDirective, foodWoodFeedbackDirective,
	serializeCivilianRoster, deserializeCivilianRoster
} from "simulation/ai/petra/expertDecision/civilianAssignmentPolicy.js";
import {
	PrimaryFoodClusterTracker, collectFoodClusters, collectInitialWoodCandidates, collectWoodTrees,
	summarizeWoodTrees, collectWorkerMetrics, entityPosition, toEntities
} from "simulation/ai/petra/expertDecision/petraMechanicalCollector.js";
import { selectInitialWoodWorksite, initialStorehousePlacementCandidates } from
	"simulation/ai/petra/expertDecision/initialWoodWorksite.js";
import { FoundationTracker } from "simulation/ai/petra/expertDecision/foundationTracker.js";
import { observePetra, BUILDING_SPECS, resolvedTemplate, countPendingCivilianTraining } from
	"simulation/ai/petra/expertDecision/petraApiAdapter.js";
import { executeDecisionFrame, executeWorkerAction, buildKey, JOB_METADATA, PENDING_JOB_METADATA } from
	"simulation/ai/petra/expertDecision/petraActionAdapter.js";
import { prepareMechanicalExecution } from "simulation/ai/petra/expertDecision/petraMechanicalCoordinator.js";
import { createPetraPlacementPorts, readTemplateGeometry } from
	"simulation/ai/petra/expertDecision/petraMechanicalPorts.js";
import { generatePlacementCandidates } from
	"simulation/ai/petra/expertDecision/petraPlacementResolver.js";
import { selectFoundationStarter, selectFoundationStarterCandidate, selectMaintenanceTeam, commitBuilders, TASK_KEY } from
	"simulation/ai/petra/expertDecision/petraBuilderResolver.js";
import { desiredBuilders, constructionPriority, allocateBuilderBudget } from "simulation/ai/petra/expertDecision/constructionLifecycle.js";
import { hasLiveGatherOrder, hasLiveRepairOrder, ensureGatherOrder, ensureRepairOrder, describeLiveOrder } from
	"simulation/ai/petra/expertDecision/liveOrderVerifier.js";
import { decideWoodWorkerTarget } from "simulation/ai/petra/expertDecision/workerPolicy.js";
import { chooseServicedWoodDistrict, existingFarmsteadProbeBudget } from
	"simulation/ai/petra/expertDecision/woodWorksite.js";
import { needsDepositBeforeRetarget, pendingTransitionDecision, isCrossResourceJobChange, jobResourceType } from "simulation/ai/petra/expertDecision/resourceTransitionPolicy.js";
import { encodeFoodSite, decodeFoodSite, matchingFoodCluster, effectiveGatherRate, naturalRunwaySeconds, shouldSwitchFoodSite } from
	"simulation/ai/petra/expertDecision/foodEfficiency.js";
import { DEFAULT_OWNERSHIP_METADATA, isExpertOpeningEconomyEntity } from
	"simulation/ai/petra/expertDecision/petraOwnershipGate.js";

const CIVILIAN_ORDINAL = "expertDecisionCivilianOrdinal";
const WORKSITE_ID = "expertDecisionWoodWorksite";
const SUPPLY_ID = "supply";
const FARM_LOCK = "expertDecisionPermanentFarmId";
const FOOD_SITE = "expertDecisionFoodSite";
const FOOD_SITE_CHANGED_AT = "expertDecisionFoodSiteChangedAt";
const FOOD_PREVIOUS_SITE = "expertDecisionPreviousFoodSite";
const EXPERT_DEFENSE = "expertDefenseMobilized";
const EXPERT_DEFENSE_ORDER_AT = "expertDefenseOrderAt";
const EXPERT_DEFENSE_ORDER_STAGE = "expertDefenseOrderStage";
const EXPERT_CIVILIAN_EVAC = "expertCivilianEvacuating";
const EXPERT_CIVILIAN_DANGER_AT = "expertCivilianDangerAt";
const EXPERT_WICKER_PEELED = "expertPostWickerWood";
const EXPERT_WICKER_BRANCH = "expertPostWickerFoodBranch";
const NATURAL_FOOD_LOCK = "expertDecisionNaturalFoodLock";
const FOOD_HOME_FARMSTEAD = "expertDecisionFoodHomeFarmstead";
const FOOD_HOME_PERMANENT = "expertDecisionFoodHomePermanent";
const EXPERT_ADAPTIVE_FOOD = "expertAdaptiveFoodRebalance";
const EXPERT_FALLBACK_LEASE_UNTIL = "expertFallbackLeaseUntil";
const EXPERT_FALLBACK_LEASE_RESOURCE = "expertFallbackLeaseResource";
const EXPERT_FALLBACK_ORDER_AT = "expertFallbackOrderAt";
const EXPERT_FALLBACK_ORDER_TARGET = "expertFallbackOrderTarget";
const EXPERT_FALLBACK_FAILED_TARGET = "expertFallbackFailedTarget";
const EXPERT_FALLBACK_FAILURES = "expertFallbackFailures";
const EXPERT_JOB_LEASE_UNTIL = "expertResourceJobLeaseUntil";
const EXPERT_JOB_LEASE_RESOURCE = "expertResourceJobLeaseResource";
const EXPERT_STRATEGIC_MOVE_AT = "expertStrategicMoveAt";
const EXPERT_WOOD_MIGRATION_HOLD_UNTIL = "expertWoodMigrationHoldUntil";
const EXPERT_NEUTRAL_WOOD_RESCUE = "expertNeutralWoodRescue";
// IT14.90: post-opening civilians reserved for permanent farm expansion. They may
// temporarily gather while waiting, but if selected to build a Field they stay there.
const EXPERT_FUTURE_FARMER = "expertFuturePermanentFarmer";
const EXPERT_FUTURE_FARM_TASK = "expertFuturePermanentFarmTask";
const EXPERT_RETURN_STARTED_AT = "expertResourceReturnStartedAt";
const EXPERT_RETURN_SUPPLY_ID = "expertResourceReturnSupplyId";
const EXPERT_RETURN_GENERIC = "expertResourceReturnGeneric";
const CONTROL_UNTIL = -1; // save-compatibility only: Expert no longer auto-hands off to Petra.
const CITY_STATE_CIVS = new Set(["athen", "spart", "theb"]);
const EARLY_AXE_CIVS = new Set(["athen", "theb"]);
const P1_MINING_TECHS = new Set(["gather_mining_servants", "gather_mining_wedgemallet"]);
// IT14.81: mirror the compact human farm layout used in the reference placement.
// 0 A.D.'s normal fixed construction orientation is 135 degrees; Fields inherit the
// actual Farmstead angle rather than silently falling back to their own default.
const EXPERT_FARM_ANGLE = 3 * Math.PI / 4;

function expertWorldToLocal(origin, point, angle)
{
	const dx = Number(point[0]) - Number(origin[0]);
	const dz = Number(point[1]) - Number(origin[1]);
	const cosa = Math.cos(angle);
	const sina = Math.sin(angle);
	return [dx * cosa - dz * sina, dx * sina + dz * cosa];
}

function expertLocalToWorld(origin, u, v, angle)
{
	const cosa = Math.cos(angle);
	const sina = Math.sin(angle);
	return [Number(origin[0]) + u * cosa + v * sina, Number(origin[1]) - u * sina + v * cosa];
}

// Separating axes of both footprints. Positions are in the simulation's X/Z plane.
function fieldIntersects(a, aa, ah, b, ba, bh)
{
	const c = Math.abs(Math.cos(aa - ba));
	const s = Math.abs(Math.sin(aa - ba));
	const separated = (angle, h, other) => {
		const [u, v] = expertWorldToLocal(a, b, angle);
		return Math.abs(u) >= h.width + c * other.width + s * other.depth - 0.001 ||
			Math.abs(v) >= h.depth + s * other.width + c * other.depth - 0.001;
	};
	return !separated(aa, ah, bh) && !separated(ba, bh, ah);
}

// Minimum distance between disjoint rotated rectangles occurs at a vertex and an edge.
function fieldEdgeGap(a, aa, ah, b, ba, bh)
{
	if (fieldIntersects(a, aa, ah, b, ba, bh))
		return Infinity;
	let gap = Infinity;
	const corners = (p, angle, h, q, otherAngle, other) => {
		for (const x of [-h.width, h.width])
			for (const z of [-h.depth, h.depth])
			{
				const [u, v] = expertWorldToLocal(q, expertLocalToWorld(p, x, z, angle), otherAngle);
				gap = Math.min(gap, Math.hypot(Math.max(0, Math.abs(u) - other.width),
					Math.max(0, Math.abs(v) - other.depth)));
			}
	};
	corners(a, aa, ah, b, ba, bh);
	corners(b, ba, bh, a, aa, ah);
	return gap;
}

// Try alternate first choices, preserving the original tight layout on ties.
// Bounded work even when a perimeter scan yields hundreds of valid points.
function bestFieldLayout(legal, initial, limit, overlap, attempts)
{
	let best = initial;
	const count = Math.min(attempts, legal.length);
	for (let i = 0; i < count && best.length < limit; ++i)
	{
		const first = legal[Math.floor(i * legal.length / count)];
		const plan = [first];
		for (const position of legal)
		{
			if (plan.some(p => overlap(p, position)))
				continue;
			plan.push(position);
			if (plan.length === limit)
				break;
		}
		if (plan.length > best.length)
			best = plan;
	}
	return best;
}

function hasClass(ent, name)
{
	return !!(ent && ent.hasClass && ent.hasClass(name));
}

// IT14.62: gameplay "building siege" means an actual mechanical siege engine.
// Do not let infantry/champions that happen to carry a broad Siege class satisfy
// ram/catapult production, finishing, retreat, or population-reserve logic.
function isExpertBuildingSiegeEntity(ent)
{
	if (!ent || !hasClass(ent, "Siege") || hasClass(ent, "SiegeTower"))
		return false;
	if (hasClass(ent, "Ram"))
		return true;
	return !hasClass(ent, "Human") && !hasClass(ent, "Infantry") && !hasClass(ent, "Cavalry") && !hasClass(ent, "Organic");
}

function isExpertBuildingSiegeTemplate(template, type = "")
{
	if (!template || !template.hasClasses || !template.hasClasses(["Siege"]) || template.hasClasses(["SiegeTower"]))
		return false;
	if (template.hasClasses(["Ram"]) || String(type).toLowerCase().includes("ram"))
		return true;
	return !template.hasClasses(["Human"]) && !template.hasClasses(["Infantry"]) &&
		!template.hasClasses(["Cavalry"]) && !template.hasClasses(["Organic"]);
}

function finiteId(ent)
{
	return ent && ent.id && Number.isFinite(ent.id()) ? ent.id() : undefined;
}

function currentTargetId(ent)
{
	if (!ent || !ent.unitAIOrderData)
		return undefined;
	const orders = ent.unitAIOrderData();
	if (!orders || !orders.length)
		return undefined;
	const target = orders[0] && orders[0].target;
	return Number.isFinite(target) ? target : undefined;
}

function centerOf(entities)
{
	let x = 0, z = 0, n = 0;
	for (const ent of entities)
	{
		const p = entityPosition(ent);
		if (!p)
			continue;
		x += p[0]; z += p[1]; ++n;
	}
	return n ? [x / n, z / n] : undefined;
}

function pointSegmentDistanceSquared(point, a, b)
{
	if (!point || !a || !b)
		return Infinity;
	const vx = b[0] - a[0];
	const vz = b[1] - a[1];
	const wx = point[0] - a[0];
	const wz = point[1] - a[1];
	const len2 = vx*vx + vz*vz;
	if (len2 <= 0.0001)
		return SquareVectorDistance(point, a);
	const t = Math.max(0, Math.min(1, (wx*vx + wz*vz) / len2));
	const px = a[0] + t*vx;
	const pz = a[1] + t*vz;
	const dx = point[0] - px;
	const dz = point[1] - pz;
	return dx*dx + dz*dz;
}

export class ExpertDecisionController
{
	constructor(HQ)
	{
		this.HQ = HQ;
		this.controlUntil = CONTROL_UNTIL;
		this.lastDesiredFields = 0;
		this.released = false;
		this.releaseReason = undefined;
		this.lastUpdateTurn = -1;
		this.lastDiag = -100;
		this.memory = createMemory();
		this.civilianRoster = createCivilianRoster();
		this.foodTracker = new PrimaryFoodClusterTracker();
		this.foundationTracker = new FoundationTracker({ "playerId": PlayerID });
		this.initialWoodSelection = undefined;
		this.openingTeleportCount = 0;
		this.openingGatherTeleportCount = 0;
		this.expertLaunchBlockDiagnostics = {};
		this.primaryWoodWorksite = undefined;
		// IT14.61: if the opening Storehouse plan stalls before a foundation exists,
		// each retry widens the woodsite search rather than blindly repeating the same
		// perfect-but-unusable placement forever.
		this.openingStorehouseRecoveryCount = 0;
		// IT14.93: after the opening lumber camp completes, allow its builders/workers
		// to settle before any second Storehouse can be justified.
		this.lastStorehouseCompletedAt = -99999;
		this.activeTaskByKind = {};
		// IT14.43: keep the planner's crew/pool preference for the life of the foundation.
		this.activeTaskBuildIntent = {};
		this.placementFailureCounts = {};
		this.activeFieldTasks = [];
		this.pendingFieldPositions = {};
		this.pendingFieldAngles = {};
		// IT14.85: a Farmstead selected this frame immediately reserves its future Field
		// district, even before the simulation materializes the Farmstead foundation.
		// This prevents a Temple/Market/Storehouse queued in the same update from stealing
		// the exact 3-4 compact Field faces that made the Farmstead site desirable.
		this.pendingFarmsteadPositions = {};
		// IT14.82: rejected/unmaterialized field coordinates are short-lived blacklisted
		// so a retry advances to a different compact slot instead of repeating forever.
		this.failedFieldPositions = [];
		this.taskCounters = {};
		this.taskStartedAt = {};
		this.pendingWoodSelectionByTask = {};
		this.pendingFoodSelectionByTask = {};
		this.readyNextFoodCluster = undefined;
		// IT14.37: natural-food expansion is sequential. Once Expert pays for a
		// farmstead at a new fruit/berry district, that district must be consumed
		// before another 100-wood natural-food farmstead may be started.
		this.activeNaturalExpansionCluster = undefined;
		this.orderDiagnostics = {};
		this.taskDiagnostics = {};
		this.openingChickenIds = [];
		this.openingChickensCaptured = false;
		this.openingChickenPhaseComplete = false;
		this.fieldPlacementFailures = {};
		this.farmsteadPlacementFailures = 0;
		this.firstCCSoldierBatchQueued = false;
		this.secondCCEmergencyBatchQueued = false;
		// IT14.78: P1 may borrow the CC for infantry only after 30 civilians. A
		// timestamp prevents the rush pulse from turning the CC into a permanent Barracks.
		this.lastP1CCSoldierQueueAt = -99999;
		this.firstBarracksSoldierBatchQueued = false;
		this.foodIncomeSample = undefined;
		this.foodIncomeEMA = 0;
		this.foodIncomeMeasured = false;
		// IT14.60: sustained delivered-food deficit timer. This is deliberately
		// independent of biome/resource labels and resets as soon as throughput recovers.
		this.foodInfrastructureDeficitSince = -99999;
		// IT14.54: independently measure delivered wood. Desired-job metadata is not
		// evidence that lumber is reaching a dropsite.
		this.woodIncomeSample = undefined;
		this.woodIncomeEMA = 0;
		this.woodIncomeMeasured = false;
		this.woodLastDeliveryAt = -99999;
		this.woodIncomeStalled = false;
		// IT14.68: tiny delayed deliveries must not hide a completely dead lumber line.
		this.woodZeroActiveSince = -99999;
		this.woodZeroActiveSeconds = 0;
		this.lastWoodEmergencyLevel2At = -99999;
		this.phaseWoodCrisis = false;
		this.phase2QueuedAt = -99999;
		this.phase2Shortfall = { food: 0, wood: 0, stone: 0, metal: 0 };
		this.lastPhaseStallDiag = -99999;
		this.lastPhaseSafetyDiag = -99999;
		this.phase2FiveFieldDeadlockSince = -99999;
		this.lastWoodStallDiag = -99999;
		this.lastResourceRebalanceTime = -99999;
		// IT15.3: productive gatherers have inertia. Forecast balancing can still react,
		// but it may not repeatedly uproot whole workforces every few seconds.
		this.lastProductiveResourceRebalanceTime = -99999;
		this.lastFoodPressureRebalanceTime = -99999;
		this.lastFoodWoodFeedback = { "mode": "opening" };
		this.lastImmediateFoodSlots = 0;
		this.lastResourceBalance = undefined;
		// IT14.91: four-resource forecast state.  Income/spend EMAs are intentionally
		// independent of the older food/wood continuity measurements so forecast
		// decisions can compare food, wood, stone and metal on the same footing.
		this.resourceFlowSample = undefined;
		this.resourceFlowIncomeEMA = { food: 0, wood: 0, stone: 0, metal: 0 };
		this.resourceFlowSpendEMA = { food: 0, wood: 0, stone: 0, metal: 0 };
		this.resourceFlowMeasured = false;
		this.resourceForecast = undefined;
		this.lastResourceForecastDiag = -99999;
		this.lastForecastBarterAt = -99999;
		this.lastForecastStorehouseAt = -99999;
		this.lastForecastNaturalFoodAt = -99999;
		this.lastPhase2Decision = { "state": "waiting", "reason": "opening" };
		this.woodMigrationWindowStart = -99999;
		this.woodMigrationsThisWindow = 0;
		this.expertDefenseState = { "active": false, "stage": "idle", "startedAt": -99999, "lastSeen": -99999 };
		this.lastEmergencyTowerTime = -99999;
		this.emergencyTowerCount = 0;
		this.postWickerBerryPeelDone = false;
		this.postWickerBranchCluster = undefined;
		this.postWickerBranchWorkerIds = [];
		this.postWickerBranchFarmsteadPending = false;
		this.postWickerBranchFarmsteadStartedAt = -99999;
		this.lastHuntingCavalryDiag = -99999;
		// IT14.62 optional frontier expansion diagnostic and temporary siege-pop reserve.
		this.lastCleruchyDiag = -99999;
		this.lastCleruchyCompletedAt = -99999;
		this.failedCleruchyAnchors = [];
		this.lastScarcityExpansionAttempt = -99999;
		this.expertStrategicPopulationReserve = 0;
		this.expertChampionReserve = 0;
		// Once a covered secondary natural-food branch is exhausted, guarantee that the
		// economy begins field #1 instead of sending those food-owned civilians back to
		// double-stack the original berries or overflow to wood.
		this.secondaryNaturalDepletionFieldPending = false;
		// IT14.15: remember the amount of every natural-food supply when it first
		// becomes ours. This gives the farm transition a territory-wide denominator
		// instead of letting one nearly-depleted tracked patch trigger fields while
		// other in-territory fruit is still healthy.
		this.naturalFoodDiscoveredAmounts = {};
		this.lastTerritoryNaturalFoodRatio = 1;
		this.trainerIdleSince = {};
		// IT14.48 Athens production no longer follows a rigid 2 Hoplite / 1 Marine /
		// 1 Javelineer cycle. Composition is maintained as a broad melee/ranged share
		// so an unavailable or temporarily unaffordable role never idles a barracks.
		this.athensP2TrainingCursor = 0;
		this.lastStrategicMetalRebalanceTime = -99999;
		this.lastMilitaryTechHoldDiag = -99999;
		this.lastFinishingDiag = -99999;
		// IT14.52: generic dropsite service records measured return->resource round trips.
		// This catches obstacle detours that straight-line geometry cannot see.
		this.resourceRoundTripBySupply = {};
		this.lastResourceServiceBuildTime = -99999;
		this.lastResourceServiceDiag = -99999;
		this.lastFoodCapacityDeadlockDiag = -99999;
		// IT14.89 field/farm-capacity progress guards.
		this.lastFieldPipeline = 0;
		this.lastFieldPipelineProgressAt = -99999;
		this.lastFieldWatchdogDiag = -99999;
		this.lastFarmThirdHubRepackAt = -99999;
		this.committedFarmHubFields = undefined;
		this.lastWoodDriftHoldDiag = -99999;
		// IT14.53: Athens special production is deliberately small and opportunistic.
		// These diagnostics/cooldowns keep it from spamming champion/hero queue attempts.
		this.lastAthenianSpecialBuildDiag = -99999;
		this.lastAthenianSpecialTrainingDiag = -99999;
		this.lastAthenianSlingerDiag = -99999;
		this.lastHousingSuppressDiag = -99999;
		this.lastAthenianP1ForgeDiag = -99999;
		this.lastAthenianP1MeleeDiag = -99999;
		// IT14.56: primary food/wood eco technologies are bought one at a time.
		this.expertPrimaryEcoTech = undefined;
		this.expertPrimaryEcoTechQueuedAt = -99999;
		this.placementFailureAt = {};
		this.lastFarmHubCooldownDiag = -99999;
		// IT14.44: remember which dedicated P2 package technologies Expert has paid for.
		// This lets research ordering be human-like: two forge upgrades for the push,
		// then food/wood continuity before buying ever-deeper military tiers.
		this.expertObservedP2MilitaryTechs = {};
		this.expertObservedCoreEcoTechs = {};
		// IT14.46: one coherent strategy is selected once per match. The doctrine is
		// intentionally lightweight: it biases timings/civilian commitment while the
		// existing economy, placement and combat mechanics remain shared.
		this.strategyDoctrine = undefined;
		this.strategyLogged = false;
		this.strategyP2TransitionLogged = false;
		// IT14.96: remember a map-forced P1->P2 adaptation across saves.
		this.strategyWoodPivot = false;
		this.strategyPivotedFrom = undefined;
		this.lastStrategyWoodPivotDiag = -99999;
		this.lastP1EcoSweepDiag = -99999;
		this.lastNeutralFoodAnnexDiag = -99999;
		this.lastRallyDiag = -99999;
		// IT15.8 economic safety kernel. Strategy and worker doctrine are preferences;
		// a real resource-continuity emergency outranks them until productive income returns.
		this.economicSafety = { active: false, resource: undefined, noOwnedWood: false, neutralWoodRescue: false };
		this.lastEconomicSafetyDiag = -99999;
		this.lastEconomicSafetyOverrideDiag = -99999;
		// IT15.8 mature-population revision. Grow to the civilian ceiling once, then
		// replace civilian casualties only when the dedicated food engine needs them.
		this.civilianGrowthCeilingReached = false;
		this.lastMatureCivilianFoodTarget = -1;
		this.lastMatureCivilianDiag = -99999;
	}


	ensureStrategicDoctrine(gameState)
	{
		if (!this.strategyDoctrine)
		{
			// randFloat is the engine-seeded AI RNG, so this remains replay-deterministic.
			this.strategyDoctrine = chooseDoctrine(randFloat(0, 1));
		}
		// AttackManager runs later in Headquarters.update; expose a read-only snapshot
		// so it can create the matching Rush/default plan without duplicating RNG.
		this.HQ.expertDoctrine = { ...this.strategyDoctrine };
		if (!this.strategyLogged)
		{
			this.strategyLogged = true;
			aiWarn("[EXPERT-STRATEGY] selected=" + this.strategyDoctrine.id +
				" label=" + this.strategyDoctrine.label + " civ=" + gameState.getPlayerCiv());
		}
		return this.strategyDoctrine;
	}

	normalizeRushRecoveryStrategy(gameState)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager || !manager.expertRushRecoveryMode)
			return false;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine)
			return false;
		if (doctrine.id !== "early_p1_rush" && doctrine.id !== "late_p1_rush")
		{
			const phase = gameState.currentPhase ? Number(gameState.currentPhase()) || 1 : 1;
			const now = Number(gameState.ai.elapsedTime) || 0;
			if (phase >= 2 && now >= (Number(manager.expertRushRecoveryUntil) || -99999))
			{
				manager.expertRushRecoveryMode = false;
				aiWarn("[EXPERT-ECO-SAFETY] rush-recovery cleared phase=" + phase + " t=" + Math.round(now));
			}
			return false;
		}
		const activeRush = !!(manager.startedAttacks && (manager.startedAttacks[AttackPlan.TYPE_RUSH] || []).some(plan =>
			plan && plan.unitCollection && plan.unitCollection.length > 0));
		if (activeRush)
			return false;

		// IT15.8: a failed/aborted P1 is over. It may not leave its labor doctrine
		// permanently attached to the economy. Convert immediately to the shared P2
		// recovery lane; the surviving army remains useful reserve military.
		this.strategyPivotedFrom = doctrine.id;
		this.strategyDoctrine = doctrineById("p2_tech_push");
		this.HQ.expertDoctrine = { ...this.strategyDoctrine };
		manager.maxRushes = 0;
		aiWarn("[EXPERT-ECO-SAFETY] rush-recovery pivot " + doctrine.id + "->p2_tech_push" +
			" recoveryUntil=" + Math.round(Number(manager.expertRushRecoveryUntil) || 0));
		return true;
	}

	updateEconomicSafetyState(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const bank = gameState.getResources() || {};
		const actual = this.actualWorkerOrders(gameState);
		const wood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		const food = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		const phase = gameState.currentPhase ? Number(gameState.currentPhase()) || 1 : 1;
		const mature = now >= (Number(policy.ecoSafetyMinimumTime) || 150) || phase >= 2;
		const otherMax = Math.max(Number(bank.food) || 0, Number(bank.stone) || 0, Number(bank.metal) || 0);
		const woodBank = Math.max(0, Number(bank.wood) || 0);
		const woodCritical = !!(wood && (wood.status === "critical" || wood.status === "short"));
		const activeWood = Math.max(0, Number(actual.wood) || 0);
		const hardZeroWood = activeWood <= (Number(policy.ecoSafetyMaximumActiveWood) || 1);
		const lowActiveWood = activeWood <= (Number(policy.ecoSafetyLowActiveWoodWorkers) || 6);
		const extremeImbalance = otherMax >= (Number(policy.ecoSafetyExtremeSurplusBank) || 1800) &&
			otherMax >= Math.max(1, woodBank) * (Number(policy.ecoSafetyExtremeSurplusRatio) || 6);
		const woodEmergency = woodCritical && (
			this.phaseWoodCrisis || this.woodIncomeStalled ||
			(mature && hardZeroWood && woodBank <= (Number(policy.ecoSafetyCriticalWoodBank) || 300)) ||
			(mature && lowActiveWood && woodBank <= (Number(policy.ecoSafetyEarlyWarningWoodBank) || 250)) ||
			(extremeImbalance && woodBank <= (Number(policy.ecoSafetyCriticalWoodBank) || 300))
		);
		const ownAccessible = wood ? Math.max(0, Number(wood.ownAccessible) || 0) : 0;
		const noOwnedWood = woodEmergency && ownAccessible <= (Number(policy.ecoSafetyOwnedWoodFloor) || 80);
		// Forecast stock is advisory. If it claims owned wood exists but the watchdog has
		// proved zero actual wood flow, treat that as an access deadlock and open the same
		// capped rescue. A stale accessibility estimate may never keep the bot trapped.
		const accessDeadlock = woodEmergency && hardZeroWood && (this.woodIncomeStalled || this.phaseWoodCrisis);
		const neutralWoodRescue = (noOwnedWood || accessDeadlock) &&
			woodBank < (Number(policy.ecoSafetyNeutralWoodReleaseBank) || 700);

		// Food gets a smaller generic guard so an unrelated future strategy cannot make
		// "zero food income" legal either. Farm/natural-food planning still owns the fix.
		const foodBank = Math.max(0, Number(bank.food) || 0);
		const activeFood = Math.max(0, Number(actual.food) || 0) + Math.max(0, Number(actual.farm) || 0) + Math.max(0, Number(actual.chicken) || 0);
		const foodEmergency = !!(food && food.status === "critical" && mature &&
			activeFood <= (Number(policy.ecoSafetyMaximumActiveFood) || 1) &&
			foodBank <= (Number(policy.ecoSafetyCriticalFoodBank) || 220));

		const next = woodEmergency ? {
			active: true, resource: "wood", noOwnedWood, neutralWoodRescue,
			bank: woodBank, actual: Math.max(0, Number(actual.wood) || 0), ownAccessible, phase
		} : foodEmergency ? {
			active: true, resource: "food", noOwnedWood: false, neutralWoodRescue: false,
			bank: foodBank, actual: activeFood, ownAccessible: food ? Math.max(0, Number(food.ownAccessible) || 0) : 0, phase
		} : {
			active: false, resource: undefined, noOwnedWood: false, neutralWoodRescue: false,
			bank: woodBank, actual: Math.max(0, Number(actual.wood) || 0), ownAccessible, phase
		};
		const changed = !this.economicSafety || this.economicSafety.active !== next.active ||
			this.economicSafety.resource !== next.resource || this.economicSafety.noOwnedWood !== next.noOwnedWood ||
			this.economicSafety.neutralWoodRescue !== next.neutralWoodRescue;
		this.economicSafety = next;
		if ((changed || next.active) && now - (Number(this.lastEconomicSafetyDiag) || -99999) >=
			(Number(policy.ecoSafetyDiagnosticSeconds) || 8))
		{
			this.lastEconomicSafetyDiag = now;
			aiWarn("[EXPERT-ECO-SAFETY] " + (next.active ? "ACTIVE" : "clear") +
				" resource=" + (next.resource || "-") + " bank=" + Math.round(next.bank || 0) +
				" actual=" + Math.round(next.actual || 0) + " owned=" + Math.round(next.ownAccessible || 0) +
				" neutralRescue=" + (next.neutralWoodRescue ? 1 : 0) +
				" res=" + Math.round(Number(bank.food) || 0) + "/" + Math.round(woodBank) + "/" +
				Math.round(Number(bank.stone) || 0) + "/" + Math.round(Number(bank.metal) || 0));
		}
		return next;
	}

	economySafetyAllowsNeutralWood(gameState)
	{
		// IT15.8.24: recovery cannot override owned-territory gathering.
		return false;
	}

	ensureLegalGatherOrder(gameState, ent, supply)
	{
		const pos = entityPosition(supply);
		const type = supply && supply.resourceSupplyType && supply.resourceSupplyType();
		if (!pos || !type || this.HQ.territoryMap.getOwner(pos) !== PlayerID ||
		    type && type.generic === "food" && hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
			return { status: "FAILED" };
		return ensureGatherOrder(ent, supply);
	}

	neutralWoodRescueCount(gameState)
	{
		let count = 0;
		for (const ent of gameState.getOwnUnits().values())
			if (ent && ent.getMetadata && ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true)
				++count;
		return count;
	}

	workerHasLiveResourceAssignment(gameState, ent, generic)
	{
		if (!ent || !ent.getMetadata)
			return false;
		const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
		if ((state.includes("RETURNRESOURCE") || state.includes("RETURNINGRESOURCE")) && ent.resourceCarrying)
			for (const item of ent.resourceCarrying() || [])
				if (item && item.type === generic && Number(item.amount) > 0)
					return true;
		const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		if (!Number.isFinite(supplyId))
			return false;
		const target = gameState.getEntityById(supplyId);
		if (!target)
			return false;
		const actualGeneric = hasClass(target, "Field") ? "food" : this.resourceGenericForSupply(target);
		if (actualGeneric !== generic)
			return false;
		return hasLiveGatherOrder(ent, supplyId) || state.includes("GATHER.APPROACHING") ||
			state.includes("GATHER.WALKING") || state.includes("GATHER.GATHERING");
	}

	applyEconomicSafetyLaborOverride(gameState, accessIndex)
	{
		const safety = this.economicSafety;
		if (!safety || !safety.active)
			return 0;
		if (safety.resource === "food")
			return this.applyEconomicSafetyFoodOverride(gameState, accessIndex);
		if (safety.resource !== "wood")
			return 0;

		const policy = mergePolicy();
		const actual = this.actualWorkerOrders(gameState);
		const bank = gameState.getResources();
		const otherMax = Math.max(Number(bank.food) || 0, Number(bank.stone) || 0, Number(bank.metal) || 0);
		const minimum = Math.max(1, Number(policy.ecoSafetyMinimumWoodWorkers) || 12);
		const maximum = Math.max(minimum, Number(policy.ecoSafetyMaximumWoodWorkers) || 24);
		// Safety is deliberately based on ACTUAL gathering, not job metadata. A severe
		// zero-income state gets a wider rescue crew; an owned-wood exhaustion rescue is
		// capped by ecoSafetyNeutralWoodRescueWorkers below.
		let target = minimum;
		if (this.woodIncomeStalled || this.phaseWoodCrisis || otherMax >= 3000)
			target = Math.min(maximum, 16);
		if (!safety.noOwnedWood && otherMax >= 6000)
			target = Math.min(maximum, 20);
		if (safety.noOwnedWood)
			target = Math.min(target, Math.max(1, Number(policy.ecoSafetyNeutralWoodRescueWorkers) || 16));
		let need = Math.max(0, target - Math.max(0, Number(actual.wood) || 0));
		if (!need)
			return 0;

		const minimumFoodWorkers = Math.max(6, Number(policy.ecoSafetyMinimumFoodWorkers) || 12);
		let foodPeelBudget = Math.max(0,
			Math.max(0, Number(actual.food) || 0) + Math.max(0, Number(actual.farm) || 0) - minimumFoodWorkers);
		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    hasClass(ent, "Cavalry") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			const idle = !!(ent.isIdle && ent.isIdle());
			const alreadyWoodJob = job === "wood" || job === "citizenSoldierWood";
			if (alreadyWoodJob && this.workerHasLiveResourceAssignment(gameState, ent, "wood"))
				continue;
			let priority = alreadyWoodJob ? 140 : (idle ? 100 : 0);
			if (job === "stone") priority += 80;
			else if (job === "metal") priority += 70;
			else if (job === "food" || job === "food_owned" || job === "farm")
			{
				if ((Number(bank.food) || 0) < (Number(policy.ecoSafetyFoodSurplusForWoodPeel) || 1200) || foodPeelBudget <= 0)
					continue;
				priority += 40;
			}
			else if (!alreadyWoodJob)
				priority += 90;
			if (state.includes("RETURNRESOURCE") || state.includes("RETURNINGRESOURCE"))
				priority -= 15;
			candidates.push({ ent, job, priority, alreadyWoodJob,
				foodJob: job === "food" || job === "food_owned" || job === "farm" });
		}
		candidates.sort((a, b) => b.priority - a.priority || a.ent.id() - b.ent.id());

		let moved = 0;
		let attempted = 0;
		const batch = Math.max(1, Number(policy.ecoSafetyReassignBatch) || 12);
		for (const item of candidates)
		{
			if (!need || attempted >= batch)
				break;
			++attempted;
			const ent = item.ent;
			const oldJob = item.job;
			const desired = hasClass(ent, "CitizenSoldier") ? "citizenSoldierWood" : "wood";
			if (!item.alreadyWoodJob && !this.setDesiredJob(gameState, ent, desired, { force: true }))
				continue;
			// Clear stale failed-target state before proving the override with a real order.
			ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET, undefined);
			ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, undefined);
			ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, undefined);
			if (!this.assignSafeFallback(gameState, ent, accessIndex, ["wood"]))
			{
				if (!item.alreadyWoodJob)
				{
					ent.setMetadata(PlayerID, JOB_METADATA, oldJob);
					ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
					ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, undefined);
					ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, undefined);
				}
				// Access is the problem. Do not manufacture another escalating worker loop.
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
				continue;
			}
			ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
			if (item.foodJob)
				--foodPeelBudget;
			++moved;
			--need;
			if ((Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastEconomicSafetyOverrideDiag) || -99999) >= 2)
			{
				this.lastEconomicSafetyOverrideDiag = Number(gameState.ai.elapsedTime) || 0;
				aiWarn("[EXPERT-ECO-SAFETY] labor override worker=" + ent.id() + " " + (oldJob || "-") +
					"->" + desired + " neutral=" + (ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true ? 1 : 0) +
					" remaining=" + need);
			}
		}
		return moved;
	}

	applyEconomicSafetyFoodOverride(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const actual = this.actualWorkerOrders(gameState);
		const bank = gameState.getResources();
		const target = Math.max(8, Number(policy.ecoSafetyMinimumFoodWorkers) || 12);
		let need = Math.max(0, target - (Math.max(0, Number(actual.food) || 0) + Math.max(0, Number(actual.farm) || 0) + Math.max(0, Number(actual.chicken) || 0)));
		if (!need)
			return 0;
		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    hasClass(ent, "Cavalry") || hasClass(ent, "CitizenSoldier") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if ((job === "food" || job === "food_owned" || job === "farm") && this.workerHasLiveResourceAssignment(gameState, ent, "food"))
				continue;
			let priority = ent.isIdle && ent.isIdle() ? 100 : 0;
			if (job === "food" || job === "food_owned" || job === "farm") priority += 130;
			else if (job === "stone") priority += 80;
			else if (job === "metal") priority += 70;
			else if (job === "wood")
			{
				if ((Number(bank.wood) || 0) < 700 || (Number(actual.wood) || 0) <= 12)
					continue;
				priority += 30;
			}
			else priority += 60;
			candidates.push({ ent, job, priority });
		}
		candidates.sort((a, b) => b.priority - a.priority || a.ent.id() - b.ent.id());
		let moved = 0;
		const batch = Math.max(1, Number(policy.ecoSafetyReassignBatch) || 12);
		for (const item of candidates)
		{
			if (!need || moved >= batch)
				break;
			const ent = item.ent;
			const oldJob = item.job;
			const desired = hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") ? "food_owned" : "food";
			if (!(oldJob === "food" || oldJob === "food_owned" || oldJob === "farm") &&
			    !this.setDesiredJob(gameState, ent, desired, { force: true }))
				continue;
			if (!this.assignSafeFallback(gameState, ent, accessIndex, ["food"]))
			{
				if (!(oldJob === "food" || oldJob === "food_owned" || oldJob === "farm"))
					ent.setMetadata(PlayerID, JOB_METADATA, oldJob);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
				continue;
			}
			ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
			++moved;
			--need;
		}
		return moved;
	}

	applyEconomicSafetyFrame(gameState, frame)
	{
		if (!frame || !this.economicSafety || !this.economicSafety.active || this.economicSafety.resource !== "wood")
			return frame;
		const bank = gameState.getResources();
		// During a wood continuity emergency, a rich food economy must stop buying more
		// food infrastructure. Existing Fields keep working; new Field/Farmstead wood is
		// reserved for wood access, housing/phase continuity and (in Town) the Market.
		if ((Number(bank.food) || 0) < 650)
			return frame;
		const removed = [];
		const actions = (frame.actions || []).filter(action =>
		{
			if (!action || (action.type !== "BUILD" && action.type !== "RESERVE"))
				return true;
			if (action.kind !== "field" && action.kind !== "farmstead")
				return true;
			removed.push(action.kind + ":" + (action.role || "normal"));
			return false;
		});
		if (removed.length)
			aiWarn("[EXPERT-ECO-SAFETY] suppress wood-spend " + removed.join(",") +
				" bank=" + Math.round(Number(bank.food) || 0) + "/" + Math.round(Number(bank.wood) || 0));
		return removed.length ? { ...frame, actions } : frame;
	}

	applyFinalEconomicSpendingArbiter(gameState, frame)
	{
		if (!frame)
			return frame;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const bank = gameState.getResources();
		const workers = this.economyWorkerMetrics(gameState);
		const actual = this.actualWorkerOrders(gameState);
		const housing = this.housingMetrics(gameState, this.findCC(gameState));
		const foodRate = Math.max(0, Number(frame.state && frame.state.food && frame.state.food.measuredFoodIncomeRate) || 0);
		const barracks = this.builtByClass(gameState, "Barracks").length;
		const burn = Math.max(0, Number(frame.state && frame.state.food &&
			(barracks >= 2 ? frame.state.food.twoBarracksFoodBurnRate :
			 barracks === 1 ? frame.state.food.oneBarracksFoodBurnRate : frame.state.food.ccFoodBurnRate)) || 0);
		const foodSecure = (Number(bank.food) || 0) >= (Number(policy.economyArbiterFoodSurplusBank) || 800) &&
			(foodRate >= burn * 0.90 || this.builtByClass(gameState, "Field").length >= 6);
		const measuredWood = Math.max(0, Number(this.woodIncomeEMA) || 0);
		const effectiveWood = Math.max(0, Number(workers.wood) || 0);
		const actualWood = Math.max(0, Number(actual.wood) || 0);
		const woodWeak = this.woodIncomeStalled || this.phaseWoodCrisis ||
			measuredWood < (Number(policy.economyArbiterMinimumMeasuredWoodRate) || 8) ||
			effectiveWood < (Number(policy.economyArbiterMinimumEffectiveWoodWorkers) || 12) || actualWood < 4;
		const woodCrisis = (Number(bank.wood) || 0) <= (Number(policy.economyArbiterWoodCrisisBank) || 250) &&
			(woodWeak || foodSecure);
		const removed = [];
		const actions = (frame.actions || []).filter(action =>
		{
			if (!action || !["BUILD", "RESERVE"].includes(action.type))
				return true;
			const emergencyFood = action.priority >= 110 || action.role === "farm_hub_deadlock";
			if (woodCrisis && foodSecure && !emergencyFood &&
			    (action.kind === "field" || action.kind === "farmstead" || action.kind === "temple"))
			{
				removed.push(action.kind + ":" + (action.role || "optional"));
				return false;
			}
			if (action.kind === "barracks" && ["third_p2", "fourth_p3", "fifth_p3"].includes(action.role))
			{
				const sustainable = !woodWeak && (Number(bank.wood) || 0) >=
					(Number(policy.economyArbiterThirdBarracksWoodBank) || 350) &&
					housing.militaryTrainerUtilization >= (Number(policy.economyArbiterTrainerUtilization) || 0.75);
				if (!sustainable)
				{
					removed.push(action.kind + ":" + action.role);
					return false;
				}
			}
			return true;
		});
		if (woodCrisis && foodSecure && this.committedFarmHubFields)
		{
			removed.push("committed-field-debt");
			this.committedFarmHubFields = undefined;
		}
		if (removed.length)
			aiWarn("[EXPERT-ARBITER] blocked=" + removed.join(",") + " bank=" +
				Math.round(Number(bank.food) || 0) + "/" + Math.round(Number(bank.wood) || 0) +
				" wood=" + effectiveWood + "/" + actualWood + " rate=" + measuredWood.toFixed(1) +
				" trainers=" + housing.busyMilitaryTrainers + "/" + housing.activeMilitaryTrainers);
		return removed.length ? { ...frame, actions } : frame;
	}

	updateWoodScarcityStrategy(gameState, woodsite, woodContinuity)
	{
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine || this.strategyWoodPivot || !gameState.currentPhase || gameState.currentPhase() !== 1)
			return false;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < (Number(policy.strategyWoodPivotMinimumTime) || 120))
			return false;
		const manager = this.HQ && this.HQ.attackManager;
		const p1RushDoctrine = doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush";
		// IT15.8: a LIVE rush may finish its commitment, but a historical launch flag
		// may never trap the economy after that rush has aborted/ended.
		const activeRush = !!(manager && manager.startedAttacks &&
			(manager.startedAttacks[AttackPlan.TYPE_RUSH] || []).some(plan => plan && plan.unitCollection && plan.unitCollection.length > 0));
		if (p1RushDoctrine && manager && manager.expertRushHasLaunched && activeRush)
			return false;
		const wood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		if (!wood)
			return false;
		const bank = Math.max(0, Number(gameState.getResources().wood) || 0);
		const local = Math.max(0, Number(woodsite && woodsite.localWoodAmount) || 0);
		const income = Math.max(0, Number(woodContinuity && woodContinuity.delivered && woodContinuity.delivered.rate) || Number(wood.income) || 0);
		const accessible = Math.max(0, Number(wood.ownAccessible) || 0);
		const criticalStock = wood.status === "critical" &&
			(accessible <= (Number(policy.strategyWoodPivotMaximumAccessibleWood) || 900) ||
			 local <= (Number(policy.strategyWoodPivotMaximumLocalWood) || 500));
		const severeShortStock = wood.status === "short" &&
			accessible <= 0.67 * (Number(policy.strategyWoodPivotMaximumAccessibleWood) || 900) &&
			local <= 0.70 * (Number(policy.strategyWoodPivotMaximumLocalWood) || 500);
		const poorStock = criticalStock || severeShortStock;
		const poorFlow = this.woodIncomeStalled || income <= (Number(policy.strategyWoodPivotMaximumIncomeRate) || 9);
		const poorBank = bank <= (Number(policy.strategyWoodPivotMaximumWoodBank) || 350);
		const exhausted = this.woodIncomeStalled && this.woodZeroActiveSeconds >= 60 &&
			now - this.woodLastDeliveryAt >= 60 && accessible === 0 && local === 0;
		if (!exhausted && !(poorStock && poorBank && poorFlow))
			return false;

		this.strategyPivotedFrom = doctrine.id;
		this.strategyWoodPivot = true;
		if (p1RushDoctrine)
		{
			// Cancel only an UNLAUNCHED rush. Existing soldiers remain useful reserve units.
			if (manager && manager.upcomingAttacks)
				for (const plan of [...(manager.upcomingAttacks[AttackPlan.TYPE_RUSH] || [])])
					if (plan && !(plan.isStarted && plan.isStarted()))
						this.expertCancelAuthorityPlan(gameState, plan, "wood-scarcity-pivot");
			this.strategyDoctrine = doctrineById("p2_tech_push");
			this.HQ.expertDoctrine = { ...this.strategyDoctrine };
			if (manager)
			{
				manager.expertRushRecoveryMode = true;
				manager.maxRushes = 0;
			}
		}
		// P2/P3 doctrines keep their identity; they simply enter the same one-Barracks
		// fast-Town recovery lane. This is crucial on the exact sparse Steppe case where
		// 14.95 rolled P2 Tech Push yet still tried to behave like a normal two-Barracks map.
		const adapted = p1RushDoctrine ? doctrine.id + "->p2_tech_push" : doctrine.id + "->wood-recovery";
		aiWarn("[EXPERT-STRATEGY] ADAPT " + adapted + (exhausted ? " reason=owned-wood-exhausted" : " reason=wood-scarcity") +
			" bank=" + Math.round(bank) + " accessible=" + Math.round(accessible) +
			" local=" + Math.round(local) + " income=" + income.toFixed(1));
		return true;
	}

	// One bounded mobilization allowance. Count only civilian cutters because
	// citizen-soldiers may leave the woodline on the very next update.
	updateRushWood(gameState, doctrine, accessIndex)
	{
		const now = gameState.ai.elapsedTime;
		const manager = this.HQ.attackManager;
		const bank = gameState.getResources();
		const pulse = this.rushWood;
		if (pulse && !pulse.active)
			return;
		if (gameState.currentPhase() !== 1 || doctrine.id !== "early_p1_rush" ||
		    manager?.expertRushRecoveryMode || this.expertDefenseState?.active ||
		    pulse && (now >= pulse.until || bank.food < 250 || bank.wood >= 500))
		{
			if (pulse)
			{
				pulse.active = false;
				aiWarn("[EXPERT-RUSH-WOOD] released t=" + Math.round(now) + " bank=" + bank.food + "/" + bank.wood);
			}
			return;
		}
		if (pulse)
		{
			if (bank.food >= 500 && bank.wood <= 220 && pulse.cap < pulse.limit)
				pulse.cap = pulse.limit;
			return;
		}
		// A steep shortage gets a smaller head start before the normal surplus trigger.
		const urgent = bank.wood <= 150 && bank.food >= 350;
		if (!manager || manager.expertRushHasLaunched || (!urgent && (bank.food < 500 || bank.wood > 220)))
			return;
		const rush = manager.upcomingAttacks?.[AttackPlan.TYPE_RUSH]?.find(plan =>
			plan.expertAuthorityOwned && plan.unitCollection?.length >= Math.ceil(doctrine.rushSize * 0.6));
		if (!rush)
			return;
		const civilians = [...gameState.getOwnUnits().values()].filter(e =>
			hasClass(e, "Civilian") && !hasClass(e, "CitizenSoldier") && !hasClass(e, "Cavalry"));
		const base = Number(doctrine.softCivilianCap) || 34;
		if (civilians.length < base || this.builtByClass(gameState, "Field").length < 5)
			return;
		const cutters = civilians.filter(e => {
			const id = currentTargetId(e);
			if (!Number.isFinite(id) || !e.unitAIState?.()?.includes(".GATHER."))
				return false;
			const tree = gameState.getEntityById(id);
			return tree?.resourceSupplyType?.()?.generic === "wood" && entityPosition(tree) &&
				this.HQ.territoryMap.getOwner(tree.position()) === PlayerID && tree.resourceSupplyAmount() > 0;
		}).length;
		if (cutters >= 8 || !this.findUsableServicedWoodWorksite(gameState, accessIndex))
			return;
		const extra = Math.min(bank.food < 500 ? 4 : 6, 8 - cutters);
		this.rushWood = { active: true, until: now + 105, base, cap: base + extra, limit: base + Math.min(6, 8 - cutters), ids: [] };
		aiWarn("[EXPERT-RUSH-WOOD] start t=" + Math.round(now) + " cutters=" + cutters +
			" cap=" + (base + extra) + " army=" + rush.unitCollection.length);
	}

	rushWoodCrew(gameState, roster, byId)
	{
		const pulse = this.rushWood;
		if (!pulse?.active)
			return new Set();
		const ids = new Set(pulse.ids.filter(id => byId.has(String(id))));
		// Keep established farmers and berry crews. Up to two temporary overflow
		// workers can help immediately while new CC trainees arrive.
		let borrowed = roster.filter(e => e.ordinal <= pulse.base && ids.has(Number(e.id))).length;
		for (const entry of roster)
		{
			const ent = byId.get(entry.id);
			if (!ent || ids.has(ent.id()) || ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
			    ent.getMetadata(PlayerID, PENDING_JOB_METADATA) !== undefined ||
			    ent.getMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK) !== undefined ||
			    ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK) !== undefined ||
			    Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK))))
				continue;
			if (entry.ordinal <= pulse.base)
			{
				if (borrowed >= 2 || !(ent.getMetadata(PlayerID, "expertOverflowUntil") > gameState.ai.elapsedTime))
					continue;
				++borrowed;
			}
			if (ids.size >= pulse.cap - pulse.base + 2)
				break;
			ids.add(ent.id());
			aiWarn("[EXPERT-RUSH-WOOD] assigned civilian=" + ent.id());
		}
		pulse.ids = [...ids];
		return ids;
	}

	strategyPolicyOverrides(gameState)
	{
		const doctrine = this.ensureStrategicDoctrine(gameState);
		let base = policyOverridesForDoctrine(doctrine, Number(gameState.ai.elapsedTime) || 0);
		const attacks = this.HQ.attackManager;
		// IT15.0: rush civilian caps are composition doctrine, not merely an opening
		// timer. Keep the small dedicated food workforce through Town Phase; City
		// Phase or explicit rush recovery may reopen the 60-civilian global ceiling.
		const phase = gameState.currentPhase ? Number(gameState.currentPhase()) || 1 : 1;
		if (Number(doctrine.rushes) > 0 && phase < 3)
			base = { ...base, civilianCap: Math.max(1, Number(doctrine.softCivilianCap) || 36) };
		// IT15.8: recovery outranks rush composition, but it does not open a 60-civilian
		// Village-Phase flood. Use the old 40/42 recovery band until Town, then the normal
		// P2 economy may grow to the global ceiling.
		if (attacks && attacks.expertRushRecoveryMode)
		{
			const recoveryCap = this.strategyPivotedFrom === "early_p1_rush" ?
				(Number(mergePolicy().ecoSafetyEarlyRushRecoveryCivilianCap) || 40) :
				(Number(mergePolicy().ecoSafetyLateRushRecoveryCivilianCap) || 42);
			return { ...base, civilianCap: phase < 2 ? Math.min(50, recoveryCap) : 50,
				p1TemplePopulation: 48, p1TempleMinimumFieldPipeline: 2 };
		}
		// IT14.52: a live rush may protect its launch timing, but once the army actually
		// leaves home the worker-aura Temple becomes an immediate economic follow-up.
		if (this.rushWood?.active && phase === 1 && doctrine.id === "early_p1_rush")
			base = { ...base, civilianCap: this.rushWood.cap, targetWoodCivilians: 8, maxDynamicWoodCivilians: 8 };
		if (attacks && attacks.expertRushHasLaunched)
			return { ...base, p1TemplePopulation: 48, p1TempleMinimumFieldPipeline: 2 };
		return base;
	}

	currentCivilianCap(gameState)
	{
		return Math.max(1, Number(this.strategyPolicyOverrides(gameState).civilianCap) || mergePolicy().civilianCap);
	}

	matureCivilianFoodTarget(gameState, workers = undefined)
	{
		const policy = mergePolicy();
		const globalCap = this.currentCivilianCap(gameState);
		if (!this.civilianGrowthCeilingReached)
			return globalCap;

		const fields = this.builtByClass(gameState, "Field").length;
		const profile = this.fieldGatherProfile(gameState);
		const farmersPerField = Math.max(1, Number(profile && profile.preferred) || Number(policy.farmersPerField) || 4);
		let naturalFoodCivilians = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			const actual = this.workerActualResource(gameState, ent);
			if (actual !== "food")
				continue;
			const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
			if (!supply || !hasClass(supply, "Field"))
				++naturalFoodCivilians;
		}

		// Four civilians per live Field is the permanent food backbone. Active natural-food
		// civilians are additive while those sources still exist. The small absolute floor
		// protects rebuild capacity if farms are destroyed; it is not a refill-to-60 rule.
		const foodCapacityTarget = fields * farmersPerField + naturalFoodCivilians +
			Math.max(0, Number(policy.matureCivilianFoodReserveWorkers) || 0);
		const floor = Math.max(1, Number(policy.matureCivilianAbsoluteFloor) || 24);
		return Math.max(1, Math.min(globalCap, Math.max(floor, foodCapacityTarget)));
	}

	ccCivilianTrainingTarget(gameState)
	{
		// IT15.0: rush doctrines use a deliberately small dedicated-civilian economy.
		// Civilians own food; citizen-soldiers own wood/minerals until mobilization.
		// More civilians are allowed only as a small recovery band when the existing
		// food network has real open capacity and workers are already being used well.
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const globalCap = Math.max(1, Number(policy.civilianCap) || 50);
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const phase = gameState.currentPhase ? Number(gameState.currentPhase()) || 1 : 1;
		const manager = this.HQ && this.HQ.attackManager;
		const rush = doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush");
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		if (!this.civilianGrowthCeilingReached && workers.civilians >= globalCap)
		{
			this.civilianGrowthCeilingReached = true;
			this.lastMatureCivilianFoodTarget = -1;
			aiWarn("[EXPERT-CIV-MATURE] ceiling-reached civilians=" + workers.civilians + " cap=" + globalCap +
				" future replacements=food-demand");
		}
		// IT15.8: after a failed P1 has converted to the P2 recovery doctrine, keep the
		// explicit 40/42 Village recovery cap from strategyPolicyOverrides until Town.
		if (manager && manager.expertRushRecoveryMode && phase < 2)
			return Math.max(1, Math.min(globalCap, Number(policy.civilianCap) || 42));
		// IT15.0: launching the rush does not magically turn the CC back into a
		// 60-civilian factory. Preserve the Steven-style food backbone through P2;
		// the CC remains a military trainer once the soft cap is reached. City Phase
		// may reopen the global civilian ceiling for long-game recovery/expansion.
		if (!rush || phase >= 3)
		{
			if (!this.civilianGrowthCeilingReached)
				return globalCap;
			const matureTarget = this.matureCivilianFoodTarget(gameState, workers);
			const now = Number(gameState.ai.elapsedTime) || 0;
			if (matureTarget !== this.lastMatureCivilianFoodTarget || now - this.lastMatureCivilianDiag >= 30)
			{
				this.lastMatureCivilianFoodTarget = matureTarget;
				this.lastMatureCivilianDiag = now;
				aiWarn("[EXPERT-CIV-MATURE] replacement-target=" + matureTarget + "/" + globalCap +
					" civilians=" + workers.civilians + " fields=" + this.builtByClass(gameState, "Field").length);
			}
			return matureTarget;
		}

		const fallback = doctrine.id === "early_p1_rush" ? 34 : 36;
		const softCap = Math.max(1, Math.min(globalCap, Number(policy.civilianCap) || fallback));
		if (workers.civilians < softCap)
			return softCap;

		// Once the timing army is substantially formed, civilian recovery may not steal CC cycles.
		const minArmy = Math.max(12, doctrine.id === "early_p1_rush" ?
			(Number(policy.expertLateP1RushMinimumLaunchArmy) || 20) :
			Math.min(50, Number(policy.expertLateP1RushMinimumLaunchArmy) || 50));
		for (const plan of manager && manager.upcomingAttacks && manager.upcomingAttacks[AttackPlan.TYPE_RUSH] || [])
			if (plan && plan.unitCollection && plan.unitCollection.length >= Math.floor(minArmy * 0.65))
				return softCap;

		const actual = this.actualWorkerOrders(gameState);
		const active = Math.max(1, actual.food + actual.farm + actual.wood + actual.stone + actual.metal +
			actual.chicken + actual.builders + actual.returning + actual.approaching + actual.idle + actual.unproductive);
		const productiveFraction = Math.max(0, 1 - (actual.idle + actual.unproductive) / active);
		const walkingFraction = Math.max(0, actual.approaching / active);
		const efficient = productiveFraction >= (Number(policy.expertLateP1CivilianEfficiencyMinimum) || 0.90) &&
			walkingFraction <= (Number(policy.expertLateP1CivilianWalkingMaximum) || 0.25);

		const foodForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		const foodShort = !!(foodForecast && (foodForecast.status === "critical" || foodForecast.status === "short"));
		const foodLaborCanHelp = foodShort && Math.max(0, Number(this.lastImmediateFoodSlots) || 0) > 0;
		if (efficient && foodLaborCanHelp)
		{
			const recoveryCap = doctrine.id === "early_p1_rush" ?
				(Number(policy.expertEarlyP1CivilianRecoveryCap) || 40) :
				(Number(policy.expertLateP1CivilianRecoveryCap) || 42);
			return Math.max(softCap, Math.min(globalCap, recoveryCap));
		}
		return softCap;
	}

	ccMilitaryExceptionReason(gameState)
	{
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		// IT15.8.18: strategy soft caps are composition targets, not permission for an
		// ordinary P2/P3 opening to turn the CC into a Barracks.  Before the global
		// strategy's civilian ceiling, only a real P1 attack package or live defense may train
		// soldiers from the CC.
		const civilianCeiling = this.currentCivilianCap(gameState);
		if (this.rushWood?.active && workers.civilians < civilianCeiling && !this.expertDefenseState?.active)
			return undefined;
		if (workers.civilians >= civilianCeiling)
			return "civilian-cap";

		// A genuine base defense may borrow the CC for one emergency military pulse.
		const defense = this.expertDefenseState;
		if (defense && defense.active && Math.max(0, Number(defense.foeCount) || 0) > 0)
			return "defense";

		const doctrine = this.ensureStrategicDoctrine(gameState);
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		// P1 is the only case where the attack can be real before the global civilian ceiling.  Do
		// not confuse mere doctrine selection/early arming with "doing a P1 attack": the
		// rush must already be near its actual launch package.
		if ((!gameState.currentPhase || gameState.currentPhase() === 1) && doctrine &&
		    (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush"))
		{
			const targetArmy = Math.max(12, Number(doctrine.rushSize) || 20);
			const fraction = Math.max(0.5, Math.min(1, Number(policy.expertCCP1AttackExceptionArmyFraction) || 0.75));
			const minimum = Math.max(Number(policy.expertCCP1AttackExceptionMinimumArmy) || 12, Math.ceil(targetArmy * fraction));
			const manager = this.HQ && this.HQ.attackManager;
			for (const plan of manager && manager.upcomingAttacks && manager.upcomingAttacks[AttackPlan.TYPE_RUSH] || [])
				if (plan && plan.expertAuthorityOwned && plan.unitCollection &&
				    (plan.expertLaunchAuthorized || plan.unitCollection.length >= minimum))
					return "p1-attack";
			// A launched P1 reserve/attack has already crossed the decision boundary. It may
			// receive CC reinforcements while the P1 doctrine is live, but this exception
			// disappears immediately on reaching Town phase.
			for (const plan of this.expertCombatPlans(true))
				if (plan && plan.expertAuthorityOwned && plan.unitCollection && plan.unitCollection.length > 0)
					return "p1-attack";
		}
		return undefined;
	}

	isP3BoomDoctrine(gameState)
	{
		const doctrine = this.ensureStrategicDoctrine(gameState);
		return !!(doctrine && doctrine.id === "p3_boom_all_in");
	}

	isExpert()
	{
		return this.HQ.Config.difficulty >= difficulty.EXPERT;
	}

	isExpertControlActive(gameState)
	{
		return this.isExpert() && !this.released;
	}

	isActive(gameState)
	{
		return this.isExpertControlActive(gameState);
	}

	isExpertEconomyEntity(ent)
	{
		return isExpertOpeningEconomyEntity(ent, { "playerId": PlayerID });
	}

	attackPlanAllowsEconomicWork(gameState, ent)
	{
		if (!ent || !ent.getMetadata)
			return true;
		// IT14.45 wounded veterans must actually get home before the economy controller
		// gives them a new gather order.  Once they cross back into friendly territory,
		// clear the return marker and let them resume ordinary work immediately.
		const combatRetreatUntil = ent.getMetadata(PlayerID, "expertCombatRetreatUntil");
		if (combatRetreatUntil !== undefined)
		{
			// A retreat can start on friendly ground. Do not send the unit back to work immediately.
			if (Number(ent.getMetadata(PlayerID, "expertRegroupUntil")) > gameState.ai.elapsedTime)
				return false;
			const pos = ent.position && ent.position();
			if (pos && this.HQ.territoryMap.getOwner(pos) === PlayerID)
			{
				ent.setMetadata(PlayerID, "expertRegroupUntil", undefined);
				ent.setMetadata(PlayerID, "expertCombatRetreatUntil", undefined);
				ent.setMetadata(PlayerID, "expertCombatRetreatReason", undefined);
			}
			else
				return false;
		}
		const woundedUntil = ent.getMetadata(PlayerID, "expertWoundedReturnUntil");
		if (woundedUntil !== undefined)
		{
			const pos = ent.position && ent.position();
			if (pos && this.HQ.territoryMap.getOwner(pos) === PlayerID)
			{
				ent.setMetadata(PlayerID, "expertWoundedReturnUntil", undefined);
				ent.setMetadata(PlayerID, "expertWoundedFromPlan", undefined);
			}
			else
				// Never turn a wounded retreat into a remote gather order merely because
				// the trip took longer than expected.  The marker clears only after the
				// unit actually reaches friendly territory.
				return false;
		}
		const planId = ent.getMetadata(PlayerID, "plan");
		if (planId === undefined || planId === -1)
			return true;
		if (!this.HQ.attackManager || !this.HQ.attackManager.getPlan)
			return false;
		const plan = this.HQ.attackManager.getPlan(planId);
		// Units keep gathering for the entire recruitment/assembly phase. The short
		// STATE_COMPLETING regroup window is deliberately left to Petra so Expert
		// never fights the launch movement orders. IT14.37 shortens that window in
		// attackPlan.js instead of making workers overwrite regroup commands.
		return !!(plan && plan.state === "unexecuted");
	}


	expertMilitaryReserveMetrics(gameState)
	{
		const out = { civilians: 0, reserveMilitary: 0, gatheringReserve: 0, committedMilitary: 0 };
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata)
				continue;
			if (hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
			{
				++out.civilians;
				continue;
			}
			if (!hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			// IT14.64: an unexecuted attack plan may already mark units PartOfArmy.
			// Those citizen-soldiers should still gather until the plan actually starts.
			const committed = ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
				!this.attackPlanAllowsEconomicWork(gameState, ent);
			if (committed)
			{
				++out.committedMilitary;
				continue;
			}
			++out.reserveMilitary;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (["wood", "citizenSoldierWood", "food_overflow_wood", "stone", "metal", "food", "food_owned", "farm"].includes(job) &&
			    !(ent.isIdle && ent.isIdle()))
				++out.gatheringReserve;
		}
		return out;
	}

	secondForgeResearchUseful(gameState)
	{
		if (!gameState || gameState.currentPhase() < 2) return false;
		const forges = this.builtByClass(gameState, "Forge");
		if (forges.length !== 1) return false;
		const forge = forges[0];
		const job = forge.trainingQueue()?.[0];
		const busy = job?.technologyTemplate || job?.techTemplate || job?.technology;
		if (!busy || !(this.expertObservedP2MilitaryTechs?.[busy] || /attack|resistance|armor|armour|shield/i.test(busy)))
			return false;
		const structure = gameState.getTemplate(gameState.applyCiv(BUILDING_SPECS.forge.template));
		if (!structure) return false;
		const cost = structure.cost();
		const bank = gameState.getResources();
		const p = mergePolicy();
		const boom = this.isP3BoomDoctrine(gameState);
		if (bank.food < (boom ? p.p3BoomForge2FoodBank : p.phase2Forge2FoodBank) ||
		    bank.wood < (boom ? p.p3BoomForge2WoodBank : p.phase2Forge2UsefulWoodBank) ||
		    bank.metal < (boom ? p.p3BoomForge2MetalBank : p.phase2Forge2MetalBank)) return false;
		const reserve = { food: p.phase2MilitaryTechFoodReserve, wood: p.phase2MilitaryTechWoodReserve,
			stone: 0, metal: p.phase2MilitaryTechMetalReserve };
		const army = Array.from(gameState.getOwnUnits().values()).filter(ent =>
			ent.hasClass("CitizenSoldier") || ent.hasClass("Champion"));
		const choices = new Map();
		for (const [name, data] of gameState.findAvailableTech() || [])
		{
			if (name === busy || gameState.isResearching(name) || gameState.isResearched(name) ||
			    !data._template?.modifications?.some(m => /^(Attack|Resistance|Health)\//.test(m.value))) continue;
			const sites = gameState.findResearchers(name, true);
			if (!sites || !Array.from(sites.values()).some(ent => ent.id() === forge.id())) continue;
			const affects = String(data._template.affects || "");
			if (!/(Soldier|Infantry|Cavalry|Spearman|Javelineer|Hoplite)/i.test(affects)) continue;
			const specific = /attack_melee/i.test(name) ? "Melee" : /attack_ranged/i.test(name) ? "Ranged" :
				!/(Infantry|Soldier)/i.test(affects) && affects.match(/Cavalry|Spearman|Javelineer|Hoplite/)?.[0];
			if (army.filter(ent => !specific || ent.hasClass(specific)).length < 6) continue;
			choices.set(name, typeof data.cost === "function" ? data.cost(forge) : data._template.cost || {});
		}
		for (const [a,x] of choices)
			for (const [b,y] of choices)
				if (a !== b && Object.keys(reserve).every(r =>
					bank[r] >= (cost[r] || 0) + (x[r] || 0) + (y[r] || 0) + reserve[r])) return true;
		return false;
	}

	thirdForgeResearchUseful(gameState)
	{
		if (!gameState || !this.isP3BoomDoctrine(gameState) || !gameState.currentPhase || gameState.currentPhase() < 2 ||
		    this.builtByClass(gameState, "Forge").length !== 2)
			return false;
		const policy = mergePolicy();
		if (this.builtByClass(gameState, "Forge").length >= Math.max(2, Number(policy.p3BoomMaximumRoutineForges) || 2))
			return false;
		let occupied = 0;
		for (const name of Object.keys(this.expertObservedP2MilitaryTechs || {}))
			if (gameState.isResearching && gameState.isResearching(name))
				++occupied;
		if (occupied < 2)
			return false;
		const tech = this.expertRelevantMilitaryTechStatus(gameState);
		if (tech.complete || tech.available + tech.researching < 2)
			return false;
		const res = gameState.getResources();
		return (Number(res.food) || 0) >= (Number(policy.p3BoomForge3FoodBank) || 450) &&
			(Number(res.wood) || 0) >= (Number(policy.p3BoomForge3WoodBank) || 350) &&
			(Number(res.metal) || 0) >= (Number(policy.p3BoomForge3MetalBank) || 175);
	}

	primaryEcoTechBusy(gameState)
	{
		const name = this.expertPrimaryEcoTech;
		if (!name)
			return false;
		if (gameState.isResearched && gameState.isResearched(name))
		{
			this.expertPrimaryEcoTech = undefined;
			this.expertPrimaryEcoTechQueuedAt = -99999;
			return false;
		}
		if (gameState.isResearching && gameState.isResearching(name))
			return true;
		for (const qName of Object.keys(gameState.ai && gameState.ai.queues || {}))
			for (const plan of gameState.ai.queues[qName] && gameState.ai.queues[qName].plans || [])
				if (plan && plan.type === name)
					return true;
		const grace = Number(mergePolicy().ecoSequentialMissingPlanGraceSeconds) || 30;
		if ((Number(gameState.ai.elapsedTime) || 0) - (Number(this.expertPrimaryEcoTechQueuedAt) || -99999) < grace)
			return true;
		this.expertPrimaryEcoTech = undefined;
		this.expertPrimaryEcoTechQueuedAt = -99999;
		return false;
	}

	markPrimaryEcoTech(gameState, name)
	{
		this.expertPrimaryEcoTech = name;
		this.expertPrimaryEcoTechQueuedAt = Number(gameState.ai.elapsedTime) || 0;
	}

	economyWorkerMetrics(gameState)
	{
		const out = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		out.attackCommitted = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !this.isExpertEconomyEntity(ent))
				continue;
			const unavailable = ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
				!this.attackPlanAllowsEconomicWork(gameState, ent);
			if (!unavailable)
				continue;
			++out.attackCommitted;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry") &&
			    (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood" ||
			     (["food", "food_owned", "farm"].includes(job) && ent.getMetadata(PlayerID, "gather-type") === "wood")))
				out.woodCivilians = Math.max(0, out.woodCivilians - 1);
			if (job === "food" || job === "food_owned")
				out.food = Math.max(0, out.food - 1);
			else if (job === "farm")
				out.farm = Math.max(0, out.farm - 1);
			else if (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood")
				out.wood = Math.max(0, out.wood - 1);
			else if (job === "stone")
				out.stone = Math.max(0, out.stone - 1);
			else if (job === "metal")
				out.metal = Math.max(0, out.metal - 1);
			if (ent.isIdle && ent.isIdle())
				out.idle = Math.max(0, out.idle - 1);
		}
		return out;
	}

	claimWorker(gameState, ent)
	{
		if (!this.isExpertControlActive(gameState) || !this.isExpertEconomyEntity(ent))
			return false;
		if (ent.setMetadata)
		{
			ent.setMetadata(PlayerID, DEFAULT_OWNERSHIP_METADATA, true);
			if (ent.getMetadata(PlayerID, "role") === undefined && !hasClass(ent, "Cavalry"))
				ent.setMetadata(PlayerID, "role", Worker.ROLE_WORKER);
			if (ent.getMetadata(PlayerID, "subrole") === undefined && !hasClass(ent, "Cavalry"))
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
		}
		return true;
	}

	handleWorker(gameState, ent)
	{
		return this.claimWorker(gameState, ent);
	}

	findCC(gameState)
	{
		for (const ent of gameState.getOwnStructures().values())
			if (entityPosition(ent) && hasClass(ent, "CivCentre") &&
			    (!ent.foundationProgress || ent.foundationProgress() === undefined))
				return ent;
		return undefined;
	}

	baseAccess(gameState, cc)
	{
		const bases = this.HQ.baseManagers();
		if (bases.length && Number.isFinite(bases[0].accessIndex))
			return bases[0].accessIndex;
		return getLandAccess(gameState, cc);
	}

	foodCaptureContext(gameState, cc, accessIndex)
	{
		return {
			"getLandAccess": getLandAccess,
			"territoryMap": this.HQ.territoryMap,
			"anchorPosition": cc.position(),
			"accessIndex": accessIndex,
			"playerId": PlayerID,
			"linkDistance": 24,
			"frontierFoodDistance": Number(mergePolicy().frontierNaturalFoodRecognitionDistance) || 18
		};
	}

	clustersOverlap(a, b)
	{
		if (!a || !b || !Array.isArray(a.ids) || !Array.isArray(b.ids))
			return false;
		const ids = new Set(a.ids);
		return b.ids.some(id => ids.has(id));
	}

	foodClusters(gameState, foodContext)
	{
		try
		{
			return collectFoodClusters(gameState, foodContext);
		}
		catch (e)
		{
			return [];
		}
	}

	foodClusterNetwork(gameState, foodContext)
	{
		const clusters = this.foodClusters(gameState, foodContext).map(cluster => {
			const availableIds = [];
			for (const id of cluster.ids || [])
			{
				const supply = gameState.getEntityById(id);
				if (supply && supply.resourceSupplyAmount && supply.resourceSupplyAmount() > 0 && !isSupplyFull(gameState, supply))
					availableIds.push(id);
			}
			return { ...cluster, availableIds, covered: this.foodClusterCovered(gameState, cluster) };
		});
		return {
			clusters,
			totalRemaining: clusters.reduce((sum, cluster) => sum + Math.max(0, Number(cluster.remaining) || 0), 0),
			availableClusters: clusters.filter(cluster => cluster.availableIds.length)
		};
	}

	naturalFoodClusterWorkers(gameState, cluster)
	{
		if (!cluster || !Array.isArray(cluster.ids) || !cluster.ids.length)
			return [];
		const ids = new Set(cluster.ids.map(Number));
		const workers = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job !== "food" && job !== "food_owned")
				continue;
			const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			const siteIds = decodeFoodSite(ent.getMetadata(PlayerID, FOOD_SITE));
			if (ids.has(supplyId) || siteIds.some(id => ids.has(Number(id))))
				workers.push(ent);
		}
		return workers;
	}

	naturalFoodSupplyLoads(gameState, cluster, excludeId = undefined)
	{
		const ids = new Set((cluster && cluster.ids || []).map(Number));
		const loads = new Map([...ids].map(id => [id, 0]));
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata || worker.id() === excludeId ||
			    !hasClass(worker, "Civilian") || hasClass(worker, "CitizenSoldier") || hasClass(worker, "Cavalry"))
				continue;
			const job = worker.getMetadata(PlayerID, JOB_METADATA);
			if (job !== "food" && job !== "food_owned")
				continue;
			const supplyId = Number(worker.getMetadata(PlayerID, SUPPLY_ID));
			if (loads.has(supplyId))
				loads.set(supplyId, loads.get(supplyId) + 1);
		}
		return loads;
	}

	naturalFoodClusterActiveWorkers(gameState, cluster)
	{
		const loads = this.naturalFoodSupplyLoads(gameState, cluster);
		let total = 0;
		for (const value of loads.values())
			total += value;
		return total;
	}

	naturalFoodSupplyWorkerLimit(gameState, supplyId, cluster)
	{
		const policy = mergePolicy();
		const supply = gameState.getEntityById(Number(supplyId));
		const name = supply && supply.templateName ? String(supply.templateName()).toLowerCase() : "";
		// Apple trees are a single, larger source: up to three civilians is efficient.
		// All ordinary natural food disperses from the first command, independent of
		// Wicker: fill unused supplies first, then allow at most two workers per source.
		// Isolated large/unknown fruit trees retain the explicit three-worker exception.
		if (name.includes("apple"))
			return Math.max(1, Number(policy.naturalFoodAppleTreeMaxWorkers) || 3);
		if (name.includes("berry") || name.includes("berries"))
			return Math.max(1, Number(policy.naturalFoodMaxWorkersPerSupply) || 2);
		if ((cluster && cluster.ids || []).length === 1)
			return Math.max(1, Number(policy.naturalFoodSingleSupplyMaxWorkers) || 3);
		return Math.max(1, Number(policy.naturalFoodMaxWorkersPerSupply) || 2);
	}

	naturalFoodClusterHasPreferredSlot(gameState, cluster, ent)
	{
		if (!cluster || !ent || !ent.getMetadata)
			return false;
		const ids = new Set((cluster.ids || []).map(Number));
		const currentSupplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		if (ids.has(currentSupplyId))
			return true;
		const active = this.naturalFoodClusterActiveWorkers(gameState, cluster);
		if (active >= mergePolicy().naturalFoodMaxWorkersPerCluster)
			return false;
		const loads = this.naturalFoodSupplyLoads(gameState, cluster, ent.id());
		return (cluster.availableIds || []).some(id => {
			const limit = this.naturalFoodSupplyWorkerLimit(gameState, id, cluster);
			return !Number.isFinite(limit) || (loads.get(Number(id)) || 0) < limit;
		});
	}

	naturalFoodClusterAllowsWorker(gameState, cluster, ent)
	{
		if (!cluster || !ent || !ent.getMetadata)
			return false;
		const ids = new Set((cluster.ids || []).map(Number));
		const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		// A worker with a real live assignment may finish that bush. Merely committing
		// FOOD_SITE metadata is not permission to bypass the one-worker-per-supply rule.
		if (ids.has(supplyId))
			return true;
		return this.naturalFoodClusterHasPreferredSlot(gameState, cluster, ent);
	}

	territoryNaturalFoodMetrics(gameState, foodNetwork)
	{
		let current = 0;
		for (const cluster of foodNetwork && foodNetwork.clusters || [])
			for (const id of cluster.ids || [])
			{
				const supply = gameState.getEntityById(Number(id));
				if (!supply || !supply.resourceSupplyAmount)
					continue;
				const amount = Math.max(0, Number(supply.resourceSupplyAmount()) || 0);
				current += amount;
				const key = String(Number(id));
				const prior = Number(this.naturalFoodDiscoveredAmounts[key]) || 0;
				// Some fruit regenerates slowly. Preserve the largest amount observed while
				// the supply is in our territory so regeneration does not make the ratio > 1.
				if (amount > prior)
					this.naturalFoodDiscoveredAmounts[key] = amount;
			}
		const discovered = Object.values(this.naturalFoodDiscoveredAmounts).reduce((sum, value) => sum + Math.max(0, Number(value) || 0), 0);
		const ratio = discovered > 0 ? Math.max(0, Math.min(1, current / discovered)) : 0;
		this.lastTerritoryNaturalFoodRatio = ratio;
		return { current, discovered, ratio };
	}

	immediateFoodCapacitySlots(gameState, foodNetwork)
	{
		const policy = mergePolicy();
		let slots = 0;
		for (const cluster of foodNetwork && foodNetwork.clusters || [])
		{
			const loads = this.naturalFoodSupplyLoads(gameState, cluster);
			const activeAssigned = [...loads.values()].reduce((sum, value) => sum + value, 0);
			let preferredSupplySlots = 0;
			for (const id of cluster.ids || [])
			{
				const supply = gameState.getEntityById(id);
				if (!supply || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 || isSupplyFull(gameState, supply))
					continue;
				const hard = supply.maxGatherers ? Number(supply.maxGatherers()) : NaN;
				const live = supply.resourceSupplyNumGatherers ? Number(supply.resourceSupplyNumGatherers()) || 0 : 0;
				const queued = this.HQ.basesManager && this.HQ.basesManager.GetTCGatherer ? Number(this.HQ.basesManager.GetTCGatherer(id)) || 0 : 0;
				const engineOpen = Number.isFinite(hard) && hard > 0 ? Math.max(0, hard - live - queued) : 1;
				if (engineOpen > 0)
				{
					const limit = this.naturalFoodSupplyWorkerLimit(gameState, id, cluster);
					preferredSupplySlots += Number.isFinite(limit) ?
						Math.max(0, Math.min(engineOpen, limit - (loads.get(Number(id)) || 0))) : engineOpen;
				}
			}
			const clusterSlots = Math.max(0, policy.naturalFoodMaxWorkersPerCluster - activeAssigned);
			slots += Math.min(preferredSupplySlots, clusterSlots);
		}

		// Permanent fields are not subject to the natural-patch eight-worker ceiling.
		for (const field of this.builtByClass(gameState, "Field"))
		{
			if (!field || !field.resourceSupplyAmount || field.resourceSupplyAmount() <= 0 || isSupplyFull(gameState, field))
				continue;
			const hard = field.maxGatherers ? Number(field.maxGatherers()) : NaN;
			const live = field.resourceSupplyNumGatherers ? Number(field.resourceSupplyNumGatherers()) || 0 : 0;
			const queued = this.HQ.basesManager && this.HQ.basesManager.GetTCGatherer ? Number(this.HQ.basesManager.GetTCGatherer(field.id())) || 0 : 0;
			slots += Number.isFinite(hard) && hard > 0 ? Math.max(0, hard - live - queued) : 1;
		}
		return slots;
	}

	lowestBankTarget(resources, allowed = ["wood", "metal", "stone"], weights = {})
	{
		return [...allowed].sort((a, b) =>
			((Number(resources[a]) || 0) / Math.max(0.01, Number(weights[a]) || 1)) -
			((Number(resources[b]) || 0) / Math.max(0.01, Number(weights[b]) || 1)) || a.localeCompare(b))[0];
	}

	foodDropsites(gameState)
	{
		const out = [];
		for (const structure of gameState.getOwnStructures().values())
			if (entityPosition(structure) && hasClass(structure, "DropsiteFood") && (!structure.foundationProgress || structure.foundationProgress() === undefined))
				out.push(structure);
		return out;
	}

	foodClusterDropDistance(gameState, cluster)
	{
		if (!cluster || !cluster.center)
			return Infinity;
		let best = Infinity;
		for (const dropsite of this.foodDropsites(gameState))
			best = Math.min(best, Math.sqrt(SquareVectorDistance(cluster.center, dropsite.position())));
		return best;
	}

	foodClusterFarmsteadWorthwhile(gameState, cluster)
	{
		const policy = mergePolicy();
		if (!cluster || !(cluster.remaining > 0))
			return false;
		const distance = this.foodClusterDropDistance(gameState, cluster);
		if (!Number.isFinite(distance))
			return cluster.remaining >= policy.minimumAlternativeNaturalFood;
		if (distance <= policy.naturalFoodDropsiteComfortDistance)
			return false;
		const trips = cluster.remaining / Math.max(1, policy.naturalFoodFarmsteadCarryCapacity);
		const distanceSaved = Math.max(0, distance - policy.naturalFoodFarmsteadIdealDistance);
		const workerSecondsSaved = trips * 2 * distanceSaved / Math.max(1, policy.naturalFoodFarmsteadAssumedWalkSpeed);
		return workerSecondsSaved >= policy.naturalFoodFarmsteadPaybackWorkerSeconds;
	}

	foodClusterScore(gameState, ent, cluster)
	{
		if (!cluster || !cluster.availableIds || !cluster.availableIds.length)
			return -Infinity;
		const rates = ent.resourceGatherRates ? ent.resourceGatherRates() || {} : {};
		let rawRate = 0;
		for (const id of cluster.availableIds)
		{
			const supply = gameState.getEntityById(id);
			const type = supply && supply.resourceSupplyType ? supply.resourceSupplyType() : undefined;
			if (type && type.generic === "food")
				rawRate = Math.max(rawRate, Number(rates["food." + type.specific]) || 0);
		}
		let template;
		try { template = ent.templateName ? gameState.getTemplate(ent.templateName()) : undefined; }
		catch (e) { template = undefined; }
		const walkSpeed = template && typeof template.walkSpeed === "function" ? Number(template.walkSpeed()) || 1 : 1;
		const dropDistance = this.foodClusterDropDistance(gameState, cluster);
		const effective = effectiveGatherRate(rawRate, 10, Number.isFinite(dropDistance) ? dropDistance : 50, walkSpeed);
		// Prefer effective throughput first, then remaining food so a worker commits to a
		// useful site instead of bouncing between two nearby bushes every controller tick.
		return effective * 1000 + Math.min(999, Math.max(0, Number(cluster.remaining) || 0));
	}

	playerGatheredResource(gameState, generic)
	{
		const candidates = [
			gameState && gameState.playerData,
			gameState && gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[PlayerID],
			gameState && gameState.ai && gameState.ai.sharedScript && gameState.ai.sharedScript.playersData && gameState.ai.sharedScript.playersData[PlayerID]
		];
		for (const data of candidates)
		{
			const value = data && data.statistics && data.statistics.resourcesGathered && Number(data.statistics.resourcesGathered[generic]);
			if (Number.isFinite(value))
				return value;
		}
		return undefined;
	}

	playerGatheredFood(gameState)
	{
		return this.playerGatheredResource(gameState, "food");
	}

	measureDeliveredFoodIncome(gameState)
	{
		const now = Number(gameState.ai.elapsedTime) || 0;
		const total = this.playerGatheredFood(gameState);
		if (!Number.isFinite(total))
			return { measured: false, rate: 0 };
		if (!this.foodIncomeSample)
		{
			this.foodIncomeSample = { time: now, total };
			return { measured: this.foodIncomeMeasured, rate: this.foodIncomeEMA };
		}
		const dt = now - this.foodIncomeSample.time;
		if (dt >= 4 && total >= this.foodIncomeSample.total)
		{
			const instantaneous = (total - this.foodIncomeSample.total) / dt;
			this.foodIncomeEMA = this.foodIncomeMeasured ? 0.65 * this.foodIncomeEMA + 0.35 * instantaneous : instantaneous;
			this.foodIncomeMeasured = true;
			this.foodIncomeSample = { time: now, total };
		}
		return { measured: this.foodIncomeMeasured, rate: Math.max(0, this.foodIncomeEMA) };
	}

	measureDeliveredWoodIncome(gameState)
	{
		const now = Number(gameState.ai.elapsedTime) || 0;
		const total = this.playerGatheredResource(gameState, "wood");
		if (!Number.isFinite(total))
			return { measured: false, rate: 0, total: undefined, deliveredNow: false };
		if (!this.woodIncomeSample)
		{
			this.woodIncomeSample = { time: now, total };
			this.woodLastDeliveryAt = now;
			return { measured: this.woodIncomeMeasured, rate: this.woodIncomeEMA, total, deliveredNow: false };
		}
		const dt = now - this.woodIncomeSample.time;
		let deliveredNow = false;
		if (dt >= 4 && total >= this.woodIncomeSample.total)
		{
			const delta = total - this.woodIncomeSample.total;
			const instantaneous = delta / dt;
			this.woodIncomeEMA = this.woodIncomeMeasured ? 0.65 * this.woodIncomeEMA + 0.35 * instantaneous : instantaneous;
			this.woodIncomeMeasured = true;
			if (delta > 0)
			{
				this.woodLastDeliveryAt = now;
				deliveredNow = true;
			}
			this.woodIncomeSample = { time: now, total };
		}
		return { measured: this.woodIncomeMeasured, rate: Math.max(0, this.woodIncomeEMA), total, deliveredNow };
	}


	// IT14.91: measure all four resource flows from player statistics and bank deltas.
	// spend = previous bank + newly gathered - current bank.  Barter/tribute noise is
	// intentionally smoothed by the EMA; the forecast never treats one tick as doctrine.
	measureResourceFlows(gameState)
	{
		const now = Number(gameState.ai.elapsedTime) || 0;
		const bank = gameState.getResources();
		const gathered = {};
		for (const type of ["food", "wood", "stone", "metal"])
			gathered[type] = this.playerGatheredResource(gameState, type);
		if (!this.resourceFlowSample)
		{
			this.resourceFlowSample = { time: now, bank: { food: Number(bank.food) || 0, wood: Number(bank.wood) || 0,
				stone: Number(bank.stone) || 0, metal: Number(bank.metal) || 0 }, gathered };
			return;
		}
		const dt = now - Number(this.resourceFlowSample.time || 0);
		if (dt < 4)
			return;
		let valid = false;
		for (const type of ["food", "wood", "stone", "metal"])
		{
			const currentGathered = Number(gathered[type]);
			const previousGathered = Number(this.resourceFlowSample.gathered && this.resourceFlowSample.gathered[type]);
			if (!Number.isFinite(currentGathered) || !Number.isFinite(previousGathered) || currentGathered < previousGathered)
				continue;
			valid = true;
			const gatherDelta = currentGathered - previousGathered;
			const income = Math.max(0, gatherDelta / dt);
			const previousBank = Math.max(0, Number(this.resourceFlowSample.bank && this.resourceFlowSample.bank[type]) || 0);
			const currentBank = Math.max(0, Number(bank[type]) || 0);
			const spend = Math.max(0, (previousBank + gatherDelta - currentBank) / dt);
			if (this.resourceFlowMeasured)
			{
				this.resourceFlowIncomeEMA[type] = 0.68 * (Number(this.resourceFlowIncomeEMA[type]) || 0) + 0.32 * income;
				this.resourceFlowSpendEMA[type] = 0.72 * (Number(this.resourceFlowSpendEMA[type]) || 0) + 0.28 * spend;
			}
			else
			{
				this.resourceFlowIncomeEMA[type] = income;
				this.resourceFlowSpendEMA[type] = spend;
			}
		}
		if (valid)
			this.resourceFlowMeasured = true;
		this.resourceFlowSample = { time: now, bank: { food: Number(bank.food) || 0, wood: Number(bank.wood) || 0,
			stone: Number(bank.stone) || 0, metal: Number(bank.metal) || 0 }, gathered };
	}

	queuedResourceCosts(gameState)
	{
		const total = { food: 0, wood: 0, stone: 0, metal: 0 };
		const queues = gameState && gameState.ai && gameState.ai.queues || {};
		for (const queue of Object.values(queues))
		{
			if (!queue || !Array.isArray(queue.plans))
				continue;
			// Deep production queues are intent, not an immediate bill. Count the first two
			// plans per queue so recurring production affects the forecast without exploding it.
			for (const plan of queue.plans.slice(0, 2))
			{
				if (!plan || !plan.getCost)
					continue;
				let cost;
				try { cost = plan.getCost(); } catch (e) { continue; }
				for (const type of ["food", "wood", "stone", "metal"])
					total[type] += Math.max(0, Number(cost && cost[type]) || 0);
			}
		}
		return total;
	}

	resourceForecastBaseline(gameState, foodThroughput)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const phase = gameState.currentPhase ? Math.max(1, Number(gameState.currentPhase()) || 1) : 1;
		const prefix = phase >= 3 ? "P3" : phase >= 2 ? "P2" : "P1";
		const baseline = {
			food: Number(policy["resourceForecast" + prefix + "FoodSpendPerSecond"]) || 0,
			wood: Number(policy["resourceForecast" + prefix + "WoodSpendPerSecond"]) || 0,
			stone: Number(policy["resourceForecast" + prefix + "StoneSpendPerSecond"]) || 0,
			metal: Number(policy["resourceForecast" + prefix + "MetalSpendPerSecond"]) || 0
		};
		const barracks = this.builtByClass(gameState, "Barracks").length;
		const burn = barracks >= 2 ? Number(foodThroughput && foodThroughput.twoBarracksFoodBurnRate) || 0 :
			barracks === 1 ? Number(foodThroughput && foodThroughput.oneBarracksFoodBurnRate) || 0 :
			Number(foodThroughput && foodThroughput.ccFoodBurnRate) || 0;
		baseline.food = Math.max(baseline.food, burn);
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (doctrine && doctrine.id === "p2_tech_push")
		{
			baseline.wood *= 1.08;
			baseline.metal *= 1.18;
		}
		else if (doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush"))
		{
			baseline.food *= 1.08;
			baseline.wood *= 1.05;
		}
		return baseline;
	}

	resourceForecastReserves(gameState)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const phase = gameState.currentPhase ? Math.max(1, Number(gameState.currentPhase()) || 1) : 1;
		const prefix = phase >= 3 ? "P3" : phase >= 2 ? "P2" : "P1";
		return {
			food: Number(policy["resourceForecastReserve" + prefix + "Food"]) || 0,
			wood: Number(policy["resourceForecastReserve" + prefix + "Wood"]) || 0,
			stone: Number(policy["resourceForecastReserve" + prefix + "Stone"]) || 0,
			metal: Number(policy["resourceForecastReserve" + prefix + "Metal"]) || 0
		};
	}

	immediatelyAccessibleResources(gameState, cc, accessIndex)
	{
		const policy = mergePolicy();
		const own = { food: 0, wood: 0, stone: 0, metal: 0 };
		const neutral = { food: 0, wood: 0, stone: 0, metal: 0 };
		const ownRadius = Math.max(20, Number(policy.resourceForecastOwnAccessibleRadius) || 55);
		const ownRadius2 = ownRadius * ownRadius;
		// IT15.1: neutral resources are expansion intelligence, not immediately-accessible
		// economic stock. The forecast must not count resources workers are forbidden to gather.
		const cap = Math.max(100, Number(policy.resourceForecastSupplyCapPerEntity) || 5000);
		const anchorsByType = {};
		for (const type of ["food", "wood", "stone", "metal"])
		{
			anchorsByType[type] = [];
			if (cc && entityPosition(cc)) anchorsByType[type].push(cc.position());
			for (const drop of this.resourceDropsites(gameState, type))
				if (entityPosition(drop)) anchorsByType[type].push(drop.position());
		}
		for (const type of ["food", "wood", "stone", "metal"])
		{
			if (!gameState.getResourceSupplies)
				continue;
			for (const supply of gameState.getResourceSupplies(type).values())
			{
				const pos = entityPosition(supply);
				if (!pos || !supply.resourceSupplyAmount || getLandAccess(gameState, supply) !== accessIndex)
					continue;
				if (type === "food" && hasClass(supply, "Field"))
					continue;
				const raw = Number(supply.resourceSupplyAmount());
				if (!Number.isFinite(raw) || raw <= 0)
					continue;
				const amount = Math.min(raw, cap);
				const owner = this.HQ.territoryMap.getOwner(pos);
				if (owner === PlayerID && anchorsByType[type].some(anchor => SquareVectorDistance(anchor, pos) <= ownRadius2))
					own[type] += amount;
			}
		}
		return { own, neutral };
	}

	updateResourceForecast(gameState, cc, accessIndex, foodThroughput)
	{
		this.measureResourceFlows(gameState);
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const bank = gameState.getResources();
		const accessible = this.immediatelyAccessibleResources(gameState, cc, accessIndex);
		const forecast = buildResourceForecast({
			banks: { food: bank.food, wood: bank.wood, stone: bank.stone, metal: bank.metal },
			incomeRates: this.resourceFlowIncomeEMA,
			spendRates: this.resourceFlowSpendEMA,
			baselineSpend: this.resourceForecastBaseline(gameState, foodThroughput),
			queuedCosts: this.queuedResourceCosts(gameState),
			accessibleOwn: accessible.own,
			accessibleNeutral: accessible.neutral,
			reserves: this.resourceForecastReserves(gameState),
			minimumFloat: {
				food: policy.resourceForecastMinimumFloatFood, wood: policy.resourceForecastMinimumFloatWood,
				stone: policy.resourceForecastMinimumFloatStone, metal: policy.resourceForecastMinimumFloatMetal
			},
			shortHorizon: policy.resourceForecastShortHorizonSeconds,
			mediumHorizon: policy.resourceForecastMediumHorizonSeconds,
			floatHorizon: policy.resourceForecastFloatHorizonSeconds,
			shortAccessWeight: policy.resourceForecastShortAccessibleWeight,
			mediumAccessWeight: policy.resourceForecastMediumAccessibleWeight
		});
		this.resourceForecast = forecast;
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now - this.lastResourceForecastDiag >= (Number(policy.resourceForecastDiagnosticSeconds) || 16))
		{
			this.lastResourceForecastDiag = now;
			const target = forecast.rankedNeeds && forecast.rankedNeeds[0];
			const donor = forecast.rankedSurplus && forecast.rankedSurplus[0];
			const compact = type => {
				const r = forecast.resources[type];
				return type[0].toUpperCase() + "=" + Math.round(r.bank) + "/" + r.income.toFixed(1) + "/" +
					Math.round(r.accessible) + "/" + Math.round(r.mediumDemand) + "/L" + Math.round(r.liquidMediumMargin) +
					"/S" + Math.round(r.mediumMargin) + ":" + r.status;
			};
			aiWarn("[EXPERT-FORECAST] target=" + (target ? target.type + ":" + target.status : "none") +
				" donor=" + (donor ? donor.type + ":" + donor.status : "none") + " " +
				["food", "wood", "stone", "metal"].map(compact).join(" "));
		}
		return forecast;
	}

	forecastDirective(allowedTargets)
	{
		return forecastBalanceDirective(this.resourceForecast, allowedTargets);
	}

	forecastResourceCritical(type)
	{
		const resource = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources[type];
		return !!(resource && resource.status === "critical");
	}

	foodClusterCovered(gameState, cluster)
	{
		if (!cluster || !cluster.center)
			return false;
		if (this.readyNextFoodCluster && this.clustersOverlap(cluster, this.readyNextFoodCluster))
			return true;
		for (const pending of Object.values(this.pendingFoodSelectionByTask))
			if (this.clustersOverlap(cluster, pending))
				return true;
		// CCs and farmsteads are both valid food dropsites. A fruit patch already close
		// to the CC must not trigger a redundant farmstead merely because it is not close
		// to the opening farmstead.
		const comfort = mergePolicy().naturalFoodDropsiteComfortDistance;
		for (const dropsite of this.foodDropsites(gameState))
			if (SquareVectorDistance(dropsite.position(), cluster.center) <= comfort * comfort)
				return true;
		return false;
	}

	foodClusterAssignmentServiced(gameState, cluster)
	{
		if (!cluster || !cluster.center)
			return false;
		const comfort = Number(mergePolicy().naturalFoodDropsiteComfortDistance) || 15;
		const servicePoints = (cluster.ids || []).map(id => gameState.getEntityById(Number(id)))
			.map(entityPosition).filter(Boolean);
		if (!servicePoints.length)
			servicePoints.push(cluster.center);
		const serves = position => servicePoints.some(point =>
			SquareVectorDistance(position, point) <= comfort * comfort);
		// Gathering may begin beside a completed dropsite, or once the dedicated
		// Farmstead foundation has actually been placed. A queued/pending Farmstead is
		// not service: sending civilians before the foundation exists recreates the
		// long-haul berry walk this gate is intended to prevent.
		for (const dropsite of this.foodDropsites(gameState))
			if (serves(dropsite.position()))
				return true;
		for (const foundation of this.foundationsByClass(gameState, "Farmstead"))
			if (entityPosition(foundation) && serves(foundation.position()))
				return true;
		return false;
	}

	alternativeFoodInfo(gameState, foodContext, foodObservation)
	{
		const current = new Set(foodObservation && foodObservation.ids || []);
		const policy = mergePolicy();
		const allClusters = this.foodClusters(gameState, foodContext);
		if (this.activeNaturalExpansionCluster)
		{
			const active = allClusters.find(cluster => this.clustersOverlap(cluster, this.activeNaturalExpansionCluster));
			const remaining = active ? Math.max(0, Number(active.remaining) || 0) : 0;
			const unlockRemaining = Math.max(Number(policy.naturalExpansionDepletionThreshold) || 10,
				Number(policy.naturalExpansionNextDistrictUnlockRemaining) || 350);
			if (active && remaining > unlockRemaining)
			{
				// Keep workers committed to the newly-served source, but only block the NEXT
				// Farmstead while this district is still nearly full. IT14.59 deliberately
				// pipelines source #3 before source #2 reaches literal zero.
				return {
					"clusters": [active], "next": active, "remaining": remaining,
					"covered": true, "physicallyCovered": true, "farmsteadWorthwhile": false
				};
			}
			aiWarn("[EXPERT-FOOD] serviced natural district ready for next expansion remaining=" + Math.round(remaining));
			this.activeNaturalExpansionCluster = undefined;
		}
		const alternatives = allClusters.filter(cluster =>
			cluster.remaining >= policy.minimumAlternativeNaturalFood && !cluster.ids.some(id => current.has(id)));
		const details = alternatives.map(cluster => {
			const physicallyCovered = this.foodClusterCovered(gameState, cluster);
			const farmsteadWorthwhile = this.foodClusterFarmsteadWorthwhile(gameState, cluster);
			return { cluster, physicallyCovered, farmsteadWorthwhile, covered: physicallyCovered || !farmsteadWorthwhile };
		});
		// IT14.15: once the Wicker branch is covered, do not keep reporting that
		// already-served cluster as the only alternative. Walk outward through every
		// worthwhile uncovered in-territory cluster before permanent farms begin.
		const selected = details.find(item => item.farmsteadWorthwhile && !item.physicallyCovered) || details[0];
		const next = selected && selected.cluster;
		return {
			"clusters": alternatives,
			"next": next,
			"remaining": next ? next.remaining : 0,
			"covered": selected ? selected.covered : false,
			"physicallyCovered": selected ? selected.physicallyCovered : false,
			"farmsteadWorthwhile": selected ? selected.farmsteadWorthwhile : false
		};
	}

	advanceFoodTracker(gameState, foodContext)
	{
		let observation = this.foodTracker.observe(gameState, foodContext);
		if (observation.remaining > 0)
			return observation;

		const clusters = this.foodClusters(gameState, foodContext);
		let next;
		if (this.readyNextFoodCluster)
			next = clusters.find(cluster => this.clustersOverlap(cluster, this.readyNextFoodCluster));
		if (!next)
			next = clusters.find(cluster => this.foodClusterCovered(gameState, cluster));
		if (!next)
			return observation;

		this.foodTracker.retarget(next);
		this.readyNextFoodCluster = undefined;
		observation = this.foodTracker.observe(gameState, foodContext);
		aiWarn("[EXPERT-FOOD] switched natural-food cluster remaining=" + Math.round(observation.remaining));
		return observation;
	}

	foodPathSources(gameState, ids)
	{
		const out = [];
		for (const id of ids || [])
		{
			const ent = gameState.getEntityById(id);
			const pos = entityPosition(ent);
			if (pos)
				out.push(pos);
		}
		return out;
	}

	templateBuildTime(template)
	{
		if (!template || typeof template.get !== "function")
			return 0;
		const value = Number(template.get("Cost/BuildTime"));
		return Number.isFinite(value) && value > 0 ? value : 0;
	}

	housingMetrics(gameState, cc)
	{
		const houseType = gameState.applyCiv(BUILDING_SPECS.house.template);
		const house = gameState.getTemplate(houseType);
		const training = this.trainingExecution(gameState, cc);
		const civilian = training && training.template ? gameState.getTemplate(training.template) : undefined;
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		const barracks = [...gameState.getOwnTrainingFacilities().values()].filter(ent =>
			(!cc || ent.id() !== cc.id()) && (hasClass(ent, "Barracks") || hasClass(ent, "Stable") ||
			hasClass(ent, "Gymnasium") || hasClass(ent, "Range") || hasClass(ent, "CivCentre") ||
			hasClass(ent, "Fortress") || hasClass(ent, "Military")));
		let busyMilitaryTrainers = 0;
		for (const trainer of barracks)
			if (trainer && trainer.trainingQueue && (trainer.trainingQueue() || []).length)
				++busyMilitaryTrainers;
		return {
			"houseBuildTime": this.templateBuildTime(house),
			"housePopulationBonus": house && typeof house.getPopulationBonus === "function" ? Number(house.getPopulationBonus()) || 0 : 0,
			"civilianTrainTime": this.templateBuildTime(civilian),
			"activeMilitaryTrainers": barracks.length,
			"busyMilitaryTrainers": busyMilitaryTrainers,
			"militaryTrainerUtilization": barracks.length ? busyMilitaryTrainers / barracks.length : 0,
			"ccSoldierActive": workers.civilians >= this.ccCivilianTrainingTarget(gameState)
		};
	}

	trainerBatchTimeModifier(gameState, trainer)
	{
		if (!trainer || !trainer.templateName)
			return 1;
		let template;
		try
		{
			template = gameState.getBuiltTemplate ? gameState.getBuiltTemplate(trainer.templateName()) : gameState.getTemplate(trainer.templateName());
		}
		catch (e)
		{
			return 1;
		}
		if (!template || typeof template.get !== "function")
			return 1;
		const value = Number(template.get("Trainer/BatchTimeModifier"));
		return Number.isFinite(value) && value > 0 ? value : 1;
	}

	batchFoodBurnRate(gameState, trainer, unitType, batchSize)
	{
		if (!trainer || !unitType)
			return 0;
		const template = gameState.getTemplate(unitType);
		if (!template)
			return 0;
		const batch = Math.max(1, Math.floor(Number(batchSize) || 1));
		const baseTime = this.templateBuildTime(template);
		if (!(baseTime > 0))
			return 0;
		let cost = 0;
		try
		{
			const raw = template.cost ? template.cost(trainer) : undefined;
			cost = Number(raw && raw.food) || 0;
		}
		catch (e)
		{
			cost = 0;
		}
		if (!(cost > 0))
			return 0;
		const modifier = this.trainerBatchTimeModifier(gameState, trainer);
		const totalTime = baseTime * Math.pow(batch, modifier);
		return totalTime > 0 ? cost * batch / totalTime : 0;
	}

	fieldGatherProfile(gameState)
	{
		const policy = mergePolicy();
		let hard = Infinity;
		let diminishing = Number(policy.fieldDiminishingReturns) || 0.90;
		for (const field of this.builtByClass(gameState, "Field"))
		{
			if (!field)
				continue;
			if (field.maxGatherers)
			{
				const value = Number(field.maxGatherers());
				if (Number.isFinite(value) && value > 0)
					hard = Math.min(hard, value);
			}
			if (field.getDiminishingReturns)
			{
				const value = Number(field.getDiminishingReturns());
				if (Number.isFinite(value) && value >= 0 && value <= 1)
					diminishing = value;
			}
		}
		// Before field #1 exists, inspect the civ field template when the API exposes
		// the same supply helpers. Han therefore plans around its real 3-worker cap.
		if (!Number.isFinite(hard))
		{
			try
			{
				const type = gameState.applyCiv("structures/{civ}/field");
				const template = gameState.getBuiltTemplate ? gameState.getBuiltTemplate(type) : gameState.getTemplate(type);
				if (template && template.maxGatherers)
				{
					const value = Number(template.maxGatherers());
					if (Number.isFinite(value) && value > 0)
						hard = value;
				}
				if (template && template.getDiminishingReturns)
				{
					const value = Number(template.getDiminishingReturns());
					if (Number.isFinite(value) && value >= 0 && value <= 1)
						diminishing = value;
				}
			}
			catch (e) {}
		}
		const preferred = Math.max(1, Math.min(Number(policy.farmersPerField) || 4, Number.isFinite(hard) ? hard : Number(policy.farmersPerField) || 4));
		return { preferred, diminishing };
	}

	updateFoodInfrastructureDeficit(gameState, throughput)
	{
		const policy = mergePolicy();
		const barracks = this.builtByClass(gameState, "Barracks").length;
		const burn = barracks >= 2 ? Number(throughput.twoBarracksFoodBurnRate) || 0 :
			barracks === 1 ? Number(throughput.oneBarracksFoodBurnRate) || 0 : Number(throughput.ccFoodBurnRate) || 0;
		const measured = Number(throughput.measuredFoodIncomeRate) || 0;
		const deficit = throughput.measuredFoodIncomeAvailable && burn > 0 &&
			measured < burn * Math.max(1, Number(policy.foodRateSafetyMargin) || 1.12);
		if (!deficit)
		{
			this.foodInfrastructureDeficitSince = -99999;
			return 0;
		}
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!Number.isFinite(this.foodInfrastructureDeficitSince) || this.foodInfrastructureDeficitSince < 0)
			this.foodInfrastructureDeficitSince = now;
		return Math.max(0, now - this.foodInfrastructureDeficitSince);
	}

	foodThroughputMetrics(gameState, cc, foodNetwork)
	{
		const policy = mergePolicy();
		let activeNaturalRate = 0;
		let expectedNaturalDepletionRate = 0;
		let activeFarmRate = 0;
		let farmWorkers = 0;
		let grainRateSamples = 0;
		let grainRateTotal = 0;

		// This is deliberately ACTUAL-order based. A worker merely labelled "food" does
		// not contribute theoretical income while walking, oscillating, building or idle.
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !ent.resourceGatherRates)
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (!["food", "food_owned", "farm"].includes(job))
				continue;
			const rates = ent.resourceGatherRates() || {};
			const grain = Number(rates["food.grain"]) || 0;
			if (grain > 0)
			{
				grainRateTotal += grain;
				++grainRateSamples;
			}
			const targetId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			const supply = Number.isFinite(targetId) ? gameState.getEntityById(targetId) : undefined;
			const type = supply && supply.resourceSupplyType ? supply.resourceSupplyType() : undefined;
			const rate = type && type.generic === "food" ? Number(rates["food." + type.specific]) || 0 : 0;

			// Runway is a long-run depletion estimate, not current delivered income. For a
			// worker assigned to natural food, include the source<->dropsite walking cost so
			// a distant berry patch is correctly slower than an adjacent one. This estimate
			// never gets added to measured income; it is used only to decide WHEN fields must
			// be prepared before the natural network runs out.
			if (supply && type && type.generic === "food" && !hasClass(supply, "Field") && rate > 0)
			{
				const cluster = foodNetwork && foodNetwork.clusters ? foodNetwork.clusters.find(c => (c.ids || []).includes(targetId)) : undefined;
				let template;
				try { template = ent.templateName ? gameState.getTemplate(ent.templateName()) : undefined; } catch (e) { template = undefined; }
				const walkSpeed = template && typeof template.walkSpeed === "function" ? Number(template.walkSpeed()) || 1 : 1;
				const distance = cluster ? this.foodClusterDropDistance(gameState, cluster) : 0;
				expectedNaturalDepletionRate += effectiveGatherRate(rate, 10, Number.isFinite(distance) ? distance : 50, walkSpeed);
			}

			if (!Number.isFinite(targetId) || !hasLiveGatherOrder(ent, targetId))
				continue;
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			if (!state.includes("GATHER.GATHERING") || !supply || !type || type.generic !== "food")
				continue;
			if (hasClass(supply, "Field"))
			{
				activeFarmRate += rate;
				++farmWorkers;
			}
			else
				activeNaturalRate += rate;
		}

		const delivered = this.measureDeliveredFoodIncome(gameState);
		const measuredFoodIncomeRate = delivered.measured ? delivered.rate : activeNaturalRate + activeFarmRate;
		const averageFarmerRate = farmWorkers > 0 ? activeFarmRate / farmWorkers : grainRateSamples > 0 ? grainRateTotal / grainRateSamples : 0.7;
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		const civilianExecution = this.trainingExecution(gameState, cc);
		const civilianBatch = gameState.getPopulation() < 24 ? 3 : gameState.getResources().food >= 450 ? 4 : 3;
		const ccCivilianTarget = this.ccCivilianTrainingTarget(gameState);
		let ccFoodBurnRate = workers.civilians < ccCivilianTarget && civilianExecution && civilianExecution.template ?
			this.batchFoodBurnRate(gameState, cc, civilianExecution.template, civilianBatch) : 0;
		// IT14.99: once the CC converts from civilians to soldiers, that trainer still burns
		// food. The old model dropped CC burn to zero exactly when Late-P1 added a third
		// military production lane, causing the farm/food planner to under-budget the rush.
		if (workers.civilians >= ccCivilianTarget && cc)
		{
			const ccSoldier = this.selectInfantrySoldier(gameState, cc, "cc-cap");
			if (ccSoldier)
				ccFoodBurnRate = this.batchFoodBurnRate(gameState, cc, ccSoldier.type, 1);
		}

		let barracksRate = 0;
		const barracks = this.builtByClass(gameState, "Barracks").sort((a, b) => a.id() - b.id())[0];
		if (barracks)
		{
			const selected = this.selectInfantrySoldier(gameState, barracks, "barracks");
			if (selected)
				barracksRate = this.batchFoodBurnRate(gameState, barracks, selected.type, policy.soldierTrainingBatch);
		}

		const naturalRemaining = foodNetwork ? foodNetwork.totalRemaining : 0;
		const naturalRunway = naturalRunwaySeconds(naturalRemaining, Math.max(activeNaturalRate, expectedNaturalDepletionRate));
		return {
			"naturalIncomeRate": activeNaturalRate,
			"expectedNaturalDepletionRate": expectedNaturalDepletionRate,
			"farmIncomeRate": activeFarmRate,
			"measuredFoodIncomeRate": Math.max(0, measuredFoodIncomeRate),
			"measuredFoodIncomeAvailable": delivered.measured,
			"totalNaturalRemaining": naturalRemaining,
			"naturalRunwaySeconds": Number.isFinite(naturalRunway) ? naturalRunway : 99999,
			"averageFarmerRate": averageFarmerRate,
			"ccFoodBurnRate": ccFoodBurnRate,
			"oneBarracksFoodBurnRate": ccFoodBurnRate + barracksRate,
			"twoBarracksFoodBurnRate": ccFoodBurnRate + 2 * barracksRate
		};
	}

	isCityStateCiv(gameState)
	{
		return CITY_STATE_CIVS.has(gameState.getPlayerCiv());
	}

	wickerTechNames()
	{
		return ["gather_wicker_baskets", "gather_wicker_baskets_maur"];
	}

	multipleWorthwhileFruit(foodClusters)
	{
		const policy = mergePolicy();
		return (foodClusters || []).filter(cluster => cluster.remaining >= policy.minimumAlternativeNaturalFood).length >= 2;
	}

	wickerCommitted(gameState, queues)
	{
		const names = this.wickerTechNames();
		if (names.some(name => gameState.isResearched(name) || gameState.isResearching(name)))
			return true;
		const q = queues && queues.minorTech;
		return !!(q && q.plans && q.plans.some(plan => plan.metadata && plan.metadata.expertEcoTech === "wicker"));
	}

	wickerCompleted(gameState)
	{
		return this.wickerTechNames().some(name => gameState.isResearched(name));
	}

	earlyAxeCommitted(gameState, queues)
	{
		const axe = "gather_lumbering_ironaxes";
		if (gameState.isResearched(axe) || gameState.isResearching(axe))
			return true;
		const q = queues && queues.minorTech;
		return !!(q && q.plans && q.plans.some(plan => plan.metadata && plan.metadata.expertEcoTech === "ironaxes"));
	}

	earlyAxeCompleted(gameState)
	{
		return gameState.isResearched("gather_lumbering_ironaxes");
	}

	expertEcoResourcePressure(gameState)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const phase = gameState && gameState.currentPhase ? Math.max(1, Number(gameState.currentPhase()) || 1) : 1;
		const resources = gameState && gameState.getResources ? gameState.getResources() : {};
		const food = Math.max(0, Number(resources.food) || 0);
		const wood = Math.max(0, Number(resources.wood) || 0);
		const foodTarget = phase >= 2 ? Number(policy.ecoSmartFoodBankTargetP2) || 900 : Number(policy.ecoSmartFoodBankTargetP1) || 650;
		const woodTarget = phase >= 2 ? Number(policy.ecoSmartWoodBankTargetP2) || 750 : Number(policy.ecoSmartWoodBankTargetP1) || 550;
		const clamp = value => Math.max(0.5, Math.min(3.0, value));
		let foodPressure = clamp(foodTarget / Math.max(100, food));
		let woodPressure = clamp(woodTarget / Math.max(100, wood));

		// IT14.55 smart eco-tech ordering: bank imbalance matters more than a fixed
		// "farm before lumber" list. If one primary resource is abundant while the
		// other is below its operating target, accelerate the bottleneck and devalue
		// another upgrade to the already-rich resource. Food and wood remain the two
		// primary resources; stone/metal lanes never receive this primary-resource bonus.
		const abundance = Math.max(1.25, Number(policy.ecoSmartAbundanceRatio) || 1.6);
		const bottleneckBonus = Math.max(0, Number(policy.ecoSmartBottleneckPressureBonus) || 0.9);
		if (food >= foodTarget * abundance && wood < woodTarget)
		{
			woodPressure = clamp(woodPressure + bottleneckBonus);
			foodPressure = clamp(foodPressure * 0.65);
		}
		else if (wood >= woodTarget * abundance && food < foodTarget)
		{
			foodPressure = clamp(foodPressure + bottleneckBonus);
			woodPressure = clamp(woodPressure * 0.65);
		}

		return { food, wood, foodTarget, woodTarget, foodPressure, woodPressure, phase };
	}

	expertEcoTechPressureScore(gameState, values, name = "")
	{
		const pressure = this.expertEcoResourcePressure(gameState);
		let score = 0;
		let foodTech = false;
		let woodTech = false;
		for (const rawValue of values || [])
		{
			const value = String(rawValue || "");
			if (value.includes("food.grain"))
			{
				foodTech = true;
				score += 145 * pressure.foodPressure;
			}
			else if (value.includes("food.fruit"))
			{
				foodTech = true;
				score += 125 * pressure.foodPressure;
			}
			else if (value.includes("wood.tree"))
			{
				woodTech = true;
				score += 140 * pressure.woodPressure;
			}
			else if (value.includes("stone.rock") || value.includes("metal.ore"))
				score += 75;
			else if (value.startsWith("ResourceGatherer/Capacities"))
				score += 95 * Math.max(pressure.foodPressure, pressure.woodPressure);
			else if (value.startsWith("ResourceGatherer/"))
				score += 50;
		}

		// Names are a fallback for techs whose modification schema is less explicit.
		if (!foodTech && String(name).startsWith("gather_farming_"))
		{
			foodTech = true;
			score += 120 * pressure.foodPressure;
		}
		if (!woodTech && String(name).startsWith("gather_lumbering_"))
		{
			woodTech = true;
			score += 120 * pressure.woodPressure;
		}

		// Make a genuine primary-resource shortage decisive rather than merely a
		// five-point tie-break. This is the human-like rule the user asked for:
		// e.g. 1500 food / 250 wood should buy the affordable wood upgrade before plows.
		const decisive = Math.max(0, Number(mergePolicy().ecoSmartBottleneckScoreBonus) || 110);
		if (woodTech && pressure.woodPressure >= pressure.foodPressure + 0.35)
			score += decisive;
		if (foodTech && pressure.foodPressure >= pressure.woodPressure + 0.35)
			score += decisive;
		return { score, foodTech, woodTech, pressure };
	}

	openingTechSafeBeforeHouse(gameState, cc, policy)
	{
		if (!cc)
			return false;
		const housing = this.housingMetrics(gameState, cc);
		const trigger = predictiveHouseTrigger({ "housing": housing }, policy);
		const accounted = this.HQ.getAccountedPopulation(gameState);
		const queuedCivilians = gameState.ai.queues.villager ? gameState.ai.queues.villager.countQueuedUnits() : 0;
		const free = gameState.getPopulationLimit() - accounted - queuedCivilians;
		return free > trigger + policy.basketsBeforeHouseExtraHeadroom;
	}

	deferFirstHouseForCityStateWicker(gameState, queues, foodClusters)
	{
		if (!this.isCityStateCiv(gameState) || !this.multipleWorthwhileFruit(foodClusters))
			return false;
		if (this.builtByClass(gameState, "House").length || this.foundationsByClass(gameState, "House").length)
			return false;
		if (this.wickerCompleted(gameState))
			return false;
		// Never create a hard population lock if something external delayed the tech.
		const free = gameState.getPopulationLimit() - this.HQ.getAccountedPopulation(gameState) -
			this.expertQueuedPlanPopulation(gameState);
		return free > mergePolicy().openingHouseTriggerFreePopulation;
	}

	filterFrameForOpeningTech(gameState, queues, foodClusters, frame)
	{
		const wickerGate = this.deferFirstHouseForCityStateWicker(gameState, queues, foodClusters);
		const wickerExpansionGate = this.isCityStateCiv(gameState) && this.multipleWorthwhileFruit(foodClusters) &&
			this.builtByClass(gameState, "Farmstead").length >= 1 && !this.wickerCompleted(gameState);
		const storehouseSecured = this.builtByClass(gameState, "Storehouse").length > 0 ||
			this.foundationsByClass(gameState, "Storehouse").length > 0 ||
			(gameState.ai.queues.dropsites && gameState.ai.queues.dropsites.plans &&
			 gameState.ai.queues.dropsites.plans.some(plan => plan.metadata && plan.metadata.expertDecisionKind === "storehouse"));
		const noHouseYet = this.builtByClass(gameState, "House").length === 0 && this.foundationsByClass(gameState, "House").length === 0;
		const free = gameState.getPopulationLimit() - this.HQ.getAccountedPopulation(gameState) -
			this.expertQueuedPlanPopulation(gameState);
		// Athens/Thebes opening contract: after the opening storehouse is secured, Iron Axe
		// completes before the first house/field unless population is at genuine emergency headroom.
		// Wicker may still precede it when there are multiple worthwhile fruit patches.
		const axeGate = EARLY_AXE_CIVS.has(gameState.getPlayerCiv()) && storehouseSecured && noHouseYet &&
			!this.earlyAxeCompleted(gameState) && free > mergePolicy().houseEmergencyFreePopulation;
		if (!wickerGate && !wickerExpansionGate && !axeGate)
			return frame;
		return {
			...frame,
			"actions": frame.actions.filter(action => {
				if (action.type === "PAUSE_POPULATION_TRAINING")
					return false;
				if (action.kind === "house" && free > mergePolicy().openingHouseTriggerFreePopulation && (wickerGate || axeGate))
					return false;
				if (action.kind === "farmstead" && wickerExpansionGate)
					return false;
				if (action.kind === "field" && axeGate)
					return false;
				return true;
			})
		};
	}

	applyPostWickerBerryPeel(gameState, foodObservation, foodAlternative)
	{
		const policy = mergePolicy();
		if (this.postWickerBerryPeelDone || !policy.postWickerOneWorkerPerBush || !this.wickerCompleted(gameState))
			return;
		const liveIds = (foodObservation && foodObservation.ids || []).filter(id => {
			const supply = gameState.getEntityById(Number(id));
			return supply && supply.resourceSupplyAmount && supply.resourceSupplyAmount() > 0 && !hasClass(supply, "Animal");
		});
		if (!liveIds.length)
			return;
		const live = new Set(liveIds.map(Number));
		const workers = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			if ((job === "food" || job === "food_owned") && live.has(supplyId))
				workers.push(ent);
		}
		const keepLimit = Math.min(live.size, Math.max(1, Number(policy.naturalFoodMaxWorkersPerCluster) || 6));
		if (workers.length <= keepLimit)
		{
			this.postWickerBerryPeelDone = true;
			aiWarn("[EXPERT-BERRIES] Wicker peel complete workers=" + workers.length + " bushes=" + live.size + " moved=0");
			return;
		}

		// Keep one assigned civilian per live bush. Existing assignments are deliberately
		// sticky; this is a one-time Wicker transition, not a continuous rebalance loop.
		const keep = new Set();
		for (const id of live)
		{
			if (keep.size >= keepLimit)
				break;
			const group = workers.filter(ent => Number(ent.getMetadata(PlayerID, SUPPLY_ID)) === id).sort((a, b) => a.id() - b.id());
			if (group.length)
				keep.add(group[0].id());
		}
		for (const ent of workers.slice().sort((a, b) => a.id() - b.id()))
		{
			if (keep.size >= Math.min(keepLimit, workers.length))
				break;
			keep.add(ent.id());
		}
		let peel = workers.filter(ent => !keep.has(ent.id()));

		// IT14.14: if Wicker reveals spare berry workers AND a worthwhile secondary
		// in-territory food cluster exists, those workers establish that branch instead
		// of becoming lumberjacks. The same two civilians build the farmstead and then
		// remain locked to that cluster. Only fall back to wood when there is no useful
		// secondary natural-food job.
		const branch = foodAlternative && foodAlternative.next && foodAlternative.next.center &&
			foodAlternative.next.remaining >= policy.minimumAlternativeNaturalFood ? foodAlternative.next : undefined;
		if (branch && peel.length)
		{
			// IT15.8.2: branch capacity includes civilians already assigned there. In the
			// 5-bush + single-apple case, two civilians may reach the apple before Wicker;
			// only one of the three peeled berry civilians should then join them.
			const branchLoads = this.naturalFoodSupplyLoads(gameState, branch);
			let branchOpenSlots = 0;
			for (const id of branch.availableIds && branch.availableIds.length ? branch.availableIds : branch.ids || [])
			{
				const limit = this.naturalFoodSupplyWorkerLimit(gameState, id, branch);
				if (Number.isFinite(limit))
					branchOpenSlots += Math.max(0, limit - (branchLoads.get(Number(id)) || 0));
				else
					branchOpenSlots += peel.length;
			}
			branchOpenSlots = Math.min(branchOpenSlots,
				Math.max(0, Number(policy.naturalFoodMaxWorkersPerCluster) - this.naturalFoodClusterActiveWorkers(gameState, branch)));
			const branchPeel = peel.slice(0, branchOpenSlots);
			const surplusPeel = peel.slice(branchOpenSlots);
			peel = branchPeel;
			for (const ent of surplusPeel)
			{
				ent.setMetadata(PlayerID, EXPERT_WICKER_PEELED, true);
				this.setDesiredJob(gameState, ent, "wood");
				aiWarn("[EXPERT-BERRIES] post-Wicker branch-full worker=" + ent.id() + " -> wood");
			}
			if (!peel.length)
			{
				this.postWickerBerryPeelDone = true;
				aiWarn("[EXPERT-BERRIES] Wicker peel complete workers=" + workers.length + " bushes=" + live.size +
					" branchSlots=0 moved=0");
				return;
			}
			const site = encodeFoodSite(branch.ids);
			const now = Number(gameState.ai.elapsedTime) || 0;
			this.postWickerBranchCluster = { ...branch, ids: [...branch.ids], center: [...branch.center] };
			this.postWickerBranchWorkerIds = peel.map(ent => ent.id());
			// A cluster already comfortably covered by a food dropsite needs no redundant
			// farmstead. Otherwise keep the peeled civilians on their present berries until
			// the branch farmstead foundation owns them; this prevents a failed placement
			// attempt from sending them on a long food walk before the dropsite exists.
			this.postWickerBranchFarmsteadPending = !!(foodAlternative.farmsteadWorthwhile && !foodAlternative.physicallyCovered);
			this.postWickerBranchFarmsteadStartedAt = this.postWickerBranchFarmsteadPending ? now : -99999;
			for (const ent of peel)
			{
				ent.setMetadata(PlayerID, EXPERT_WICKER_BRANCH, true);
				ent.setMetadata(PlayerID, EXPERT_WICKER_PEELED, undefined);
				if (this.postWickerBranchFarmsteadPending)
					continue;
				const oldSite = encodeFoodSite(decodeFoodSite(ent.getMetadata(PlayerID, FOOD_SITE)));
				if (oldSite && oldSite !== site)
					ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, oldSite);
				ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, site);
				ent.setMetadata(PlayerID, FOOD_SITE, site);
				ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, now);
				ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
				this.setDesiredJob(gameState, ent, "food_owned");
			}
			aiWarn("[EXPERT-BERRIES] Wicker branch workers=" + peel.length + " food=" + Math.round(branch.remaining) +
				" farmstead=" + this.postWickerBranchFarmsteadPending);
		}
		else
		{
			for (const ent of peel)
			{
				ent.setMetadata(PlayerID, EXPERT_WICKER_PEELED, true);
				this.setDesiredJob(gameState, ent, "wood");
				aiWarn("[EXPERT-BERRIES] post-Wicker peel worker=" + ent.id() + " -> wood deposit-first");
			}
		}
		this.postWickerBerryPeelDone = true;
		aiWarn("[EXPERT-BERRIES] Wicker peel complete workers=" + workers.length + " bushes=" + live.size + " moved=" + peel.length);
	}

	releasePostWickerBranchFarmstead(gameState, reason)
	{
		if (!this.postWickerBranchCluster)
		{
			this.postWickerBranchFarmsteadPending = false;
			this.postWickerBranchFarmsteadStartedAt = -99999;
			return;
		}
		const site = encodeFoodSite(this.postWickerBranchCluster.ids || []);
		const now = Number(gameState.ai.elapsedTime) || 0;
		for (const id of this.postWickerBranchWorkerIds)
		{
			const ent = gameState.getEntityById(Number(id));
			if (!ent || !ent.getMetadata || !ent.setMetadata)
				continue;
			ent.setMetadata(PlayerID, EXPERT_WICKER_BRANCH, true);
			ent.setMetadata(PlayerID, EXPERT_WICKER_PEELED, undefined);
			if (site)
			{
				ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, site);
				ent.setMetadata(PlayerID, FOOD_SITE, site);
				ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, now);
			}
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			this.setDesiredJob(gameState, ent, "food_owned");
		}
		this.postWickerBranchFarmsteadPending = false;
		this.postWickerBranchFarmsteadStartedAt = -99999;
		aiWarn("[EXPERT-BERRIES] wicker farmstead released reason=" + reason +
			" workers=" + this.postWickerBranchWorkerIds.length + " permanent-food-lane=free");
	}

	abandonUnfoundedWickerTask(gameState)
	{
		const taskId = this.activeTaskByKind.farmstead;
		if (!taskId || !(this.activeTaskBuildIntent[taskId] && this.activeTaskBuildIntent[taskId].role === "wicker_branch"))
			return false;
		let observed;
		try { observed = this.foundationTracker.observeTask(gameState, taskId); }
		catch (e) { observed = undefined; }
		if (observed && observed.state === "foundation")
			return false;
		this.cancelQueuedConstructionTask(gameState, taskId);
		this.releaseConstructionTeam(gameState, taskId);
		delete this.activeTaskByKind.farmstead;
		delete this.activeTaskBuildIntent[taskId];
		delete this.taskStartedAt[taskId];
		delete this.pendingFoodSelectionByTask[taskId];
		delete this.pendingFarmsteadPositions[taskId];
		delete this.taskDiagnostics[taskId];
		if (this.foundationTracker && this.foundationTracker.remove)
			this.foundationTracker.remove(taskId);
		return true;
	}

	applyPostWickerBranchConstruction(gameState, frame)
	{
		if (!this.postWickerBranchFarmsteadPending || !this.postWickerBranchCluster || !this.postWickerBranchWorkerIds.length)
			return frame;
		const policy = mergePolicy();
		const firstBarracksPlaced = this.builtByClass(gameState, "Barracks").length > 0 ||
			this.foundationsByClass(gameState, "Barracks").length > 0;
		if (!firstBarracksPlaced)
		{
			// Barracks #1 owns the opening wood first. Keep the peeled civilians on
			// their local productive jobs and start the Farmstead placement clock only
			// after the Barracks foundation exists.
			this.postWickerBranchFarmsteadStartedAt = Number(gameState.ai.elapsedTime) || 0;
			return frame;
		}
		if (this.builtByClass(gameState, "Farmstead").length >= Math.max(1, Number(policy.maximumFarmsteads) || 3))
		{
			this.releasePostWickerBranchFarmstead(gameState, "farmstead-cap");
			return frame;
		}
		const now = Number(gameState.ai.elapsedTime) || 0;
		const failures = Number(this.placementFailureCounts["farmstead:wicker_branch"] || 0);
		const age = Number.isFinite(Number(this.postWickerBranchFarmsteadStartedAt)) ?
			Math.max(0, now - Number(this.postWickerBranchFarmsteadStartedAt)) : 0;
		const forcedPermanentHub = (frame.actions || []).some(action => action && action.kind === "farmstead" &&
			action.role === "farm_hub_deadlock");
		const foodDeficitSeconds = frame && frame.state && frame.state.food ?
			Number(frame.state.food.foodInfrastructureDeficitSeconds) || 0 : 0;

		let activeHasFoundation = false;
		const taskId = this.activeTaskByKind.farmstead;
		if (taskId && this.activeTaskBuildIntent[taskId] && this.activeTaskBuildIntent[taskId].role === "wicker_branch")
		{
			try { activeHasFoundation = this.foundationTracker.observeTask(gameState, taskId).state === "foundation"; }
			catch (e) { activeHasFoundation = false; }
		}

		// IT14.61: an already-placed branch Farmstead should be finished, but an
		// impossible/unfounded Wicker location may never suppress permanent food.
		if (!activeHasFoundation && (forcedPermanentHub ||
		    failures >= policy.wickerFarmsteadPlacementFailureLimit ||
		    age >= policy.wickerFarmsteadPlacementTimeoutSeconds ||
		    foodDeficitSeconds >= policy.foodInfrastructureEmergencySustainSeconds))
		{
			this.abandonUnfoundedWickerTask(gameState);
			const reason = forcedPermanentHub ? "permanent-food-deadlock" :
				failures >= policy.wickerFarmsteadPlacementFailureLimit ? "placement-failures=" + failures :
				age >= policy.wickerFarmsteadPlacementTimeoutSeconds ? "timeout=" + Math.round(age) + "s" :
				"food-deficit=" + Math.round(foodDeficitSeconds) + "s";
			this.releasePostWickerBranchFarmstead(gameState, reason);
			return frame;
		}

		// While a viable branch dropsite is genuinely pending, it owns the Farmstead
		// slot so the same two civilians do not race an ordinary hub.
		const actions = (frame.actions || []).filter(action => action.kind !== "farmstead");
		if (this.activeTaskByKind.farmstead)
			actions.push({ "type": "MAINTAIN_CONSTRUCTION", "kind": "farmstead", "role": "wicker_branch",
				"builderPool": ["food", "food_owned"], "requiredBuilderIds": [...this.postWickerBranchWorkerIds], "builderCount": 2 });
		else
			actions.push({ "type": "BUILD", "kind": "farmstead", "role": "wicker_branch", "priority": 99,
				"builderPool": ["food", "food_owned"], "requiredBuilderIds": [...this.postWickerBranchWorkerIds] });
		return { ...frame, actions };
	}

	applyFirstBarracksOpeningGate(gameState, frame)
	{
		if (!frame || !Array.isArray(frame.actions) ||
		    this.builtByClass(gameState, "Barracks").length || this.foundationsByClass(gameState, "Barracks").length)
			return frame;
		const farmsteads = this.builtByClass(gameState, "Farmstead").length + this.foundationsByClass(gameState, "Farmstead").length;
		const storehouses = this.builtByClass(gameState, "Storehouse").length + this.foundationsByClass(gameState, "Storehouse").length;
		const population = Math.max(0, Number(gameState.getPopulation()) || 0);
		const populationLimit = Math.max(population, Number(gameState.getPopulationLimit()) || 0);
		const freePopulation = Math.max(0, populationLimit - population);
		const houses = this.builtByClass(gameState, "House").length + this.foundationsByClass(gameState, "House").length;
		// Release the opening restriction at 30 population or earlier under pressure.
		const holdSecondHouse = houses >= 1 && population < 30 && freePopulation > 6 &&
			populationLimit - this.HQ.getAccountedPopulation(gameState) - this.expertQueuedPlanPopulation(gameState) > 6;
		let blocked = 0;
		const actions = frame.actions.filter(action =>
		{
			if (!action)
				return false;
			if (action.kind === "farmstead" && farmsteads >= 1 && action.role !== "primary")
			{
				++blocked;
				return false;
			}
			if (action.kind === "storehouse" && storehouses >= 1 && action.role !== "primary")
			{
				++blocked;
				return false;
			}
			if (action.kind === "house" && holdSecondHouse &&
			    (action.type === "BUILD" || action.type === "RESERVE"))
			{
				++blocked;
				return false;
			}
			return true;
		});
		// Also remove an unstarted second-House plan inherited from the preceding update;
		// foundations are never cancelled here.
		if (holdSecondHouse)
		{
			const queue = gameState.ai && gameState.ai.queues && gameState.ai.queues.house;
			if (queue && Array.isArray(queue.plans) && queue.plans.length)
			{
				blocked += queue.plans.length;
				queue.plans = [];
			}
		}
		if (blocked && (Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastFirstBarracksGateDiag) || -99999) >= 8)
		{
			this.lastFirstBarracksGateDiag = Number(gameState.ai.elapsedTime) || 0;
			aiWarn("[EXPERT-OPENING-GATE] hold secondary infrastructure until Barracks #1 is placed blocked=" + blocked +
				" freePop=" + freePopulation);
		}
		return blocked ? { ...frame, actions } : frame;
	}

	researchExpertEcoTech(gameState, queues, foodClusters, cc)
	{
		if (!queues || !queues.minorTech || queues.minorTech.hasQueuedUnits())
			return;

		const policy = mergePolicy();
		const availableTechs = gameState.findAvailableTech() || [];
		const available = new Map();
		for (const tech of availableTechs)
			if (tech && tech[0])
				available.set(tech[0], tech[1]);

		const farmsteadSecured = this.builtByClass(gameState, "Farmstead").length > 0 ||
			this.foundationsByClass(gameState, "Farmstead").length > 0 ||
			(gameState.ai.queues.dropsites && gameState.ai.queues.dropsites.plans &&
			 gameState.ai.queues.dropsites.plans.some(plan => plan.metadata && plan.metadata.expertDecisionKind === "farmstead"));
		const storehouseSecured = this.builtByClass(gameState, "Storehouse").length > 0 ||
			this.foundationsByClass(gameState, "Storehouse").length > 0 ||
			(gameState.ai.queues.dropsites && gameState.ai.queues.dropsites.plans &&
			 gameState.ai.queues.dropsites.plans.some(plan => plan.metadata && plan.metadata.expertDecisionKind === "storehouse"));

		const houseBuilt = this.builtByClass(gameState, "House").length > 0;
		const houseSecured = houseBuilt || this.foundationsByClass(gameState, "House").length > 0 ||
			(gameState.ai.queues.house && gameState.ai.queues.house.hasQueuedUnits());

		const baskets = this.wickerTechNames();
		const multipleFruit = this.multipleWorthwhileFruit(foodClusters);
		// IT15.8.17: multiple palms/bushes inside one connected opening patch are still
		// one natural-food source. Wicker requires a second worthwhile owned cluster.
		const wickerPriority = multipleFruit;
		const basketDone = baskets.some(name => gameState.isResearched(name));
		const basketBusy = baskets.some(name => gameState.isResearching(name));
		if (wickerPriority && !basketDone && !basketBusy && farmsteadSecured && storehouseSecured)
		{
			// Greek city states deliberately buy Baskets first when multiple fruit sources
			// exist. Other civs retain the predictive safety calculation.
			let safeBeforeHouse = this.isCityStateCiv(gameState) || houseBuilt;
			if (!safeBeforeHouse && !houseBuilt && cc)
			{
				const housing = this.housingMetrics(gameState, cc);
				const trigger = predictiveHouseTrigger({ "housing": housing }, policy);
				const accounted = this.HQ.getAccountedPopulation(gameState);
				const queuedCivilians = gameState.ai.queues.villager ? gameState.ai.queues.villager.countQueuedUnits() : 0;
				const free = gameState.getPopulationLimit() - accounted - queuedCivilians;
				safeBeforeHouse = free > trigger + policy.basketsBeforeHouseExtraHeadroom;
			}

			if (safeBeforeHouse)
			{
				const name = baskets.find(tech => available.has(tech));
				if (name)
				{
					const plan = new ResearchPlan(gameState, name, true);
					plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "wicker" };
					queues.minorTech.addPlan(plan);
					// Opening dropsites remain first (950).  Safe baskets beat a normal house (900).
					gameState.ai.queueManager.changePriority("minorTech", Math.max(this.HQ.Config.priorities.minorTech || 1, this.isCityStateCiv(gameState) ? 980 : 925));
					aiWarn("[EXPERT-TECH] queued " + name + (houseBuilt ? "" : " before first house"));
				}
			}
			return;
		}
		if (wickerPriority && !basketDone)
			return;

		// Athens and Thebes deliberately take Iron Axe before the first house once the
		// opening storehouse is secured. Wicker still wins first with multiple fruit.
		// The housing filter carries the emergency-pop escape hatch.
		const earlyAxe = EARLY_AXE_CIVS.has(gameState.getPlayerCiv()) && storehouseSecured && !houseBuilt;
		if (!houseSecured && !earlyAxe)
			return;
		const axe = "gather_lumbering_ironaxes";
		const axeDone = gameState.isResearched(axe);
		const axeBusy = gameState.isResearching(axe);
		if (!axeDone)
		{
			if (axeBusy)
				return;
			if (available.has(axe))
			{
				const plan = new ResearchPlan(gameState, axe, true);
				plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "ironaxes" };
				queues.minorTech.addPlan(plan);
				gameState.ai.queueManager.changePriority("minorTech", Math.max(this.HQ.Config.priorities.minorTech || 1, earlyAxe && !houseSecured ? 940 : 700));
				aiWarn("[EXPERT-TECH] queued " + axe + (earlyAxe && !houseSecured ? " before first house" : ""));
				return;
			}
		}

		// IT14.56 primary food/wood research is sequential. If a pressure-ranked
		// primary eco tech is already queued/researching, do not let the farm-transition
		// shortcut sneak Plows (or a wood override) into a second simultaneous lane.
		if (this.primaryEcoTechBusy(gameState))
			return;

		// Human Athens references consistently add Plows as the first fields come online.
		// Do not buy it speculatively before the permanent farm engine has actually started.
		const plows = "gather_farming_plows";
		const farmStarted = this.builtByClass(gameState, "Field").length > 0 ||
			this.foundationsByClass(gameState, "Field").length > 0 ||
			(gameState.ai.queues.field && gameState.ai.queues.field.hasQueuedUnits());
		const naturalTransitionReached = !Number.isFinite(Number(this.lastTerritoryNaturalFoodRatio)) ||
			Number(this.lastTerritoryNaturalFoodRatio) <= Number(policy.territoryNaturalFarmTransitionRatio || 0.25);
		if (farmStarted && naturalTransitionReached && !gameState.isResearched(plows) && !gameState.isResearching(plows) && available.has(plows))
		{
			// IT14.56: Plows is no longer an unconditional "farm came online" purchase. If
			// wood is the clear primary bottleneck and another live lumber upgrade is
			// affordable, take that upgrade first and re-evaluate Plows afterward.
			const pressure = this.expertEcoResourcePressure(gameState);
			let woodOverride;
			if (pressure.woodPressure > pressure.foodPressure * 1.20)
			{
				const bank = gameState.getResources();
				for (const [name, tech] of available.entries())
				{
					if (name === axe || gameState.isResearched(name) || gameState.isResearching(name) ||
					    !tech || !tech._template || !Array.isArray(tech._template.modifications))
						continue;
					const values = tech._template.modifications.map(mod => String(mod && mod.value || ""));
					if (!values.some(value => value.includes("wood.tree")))
						continue;
					const raw = tech._template.cost || {};
					const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0,
						stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
					if ((Number(bank.food) || 0) < cost.food + 100 || (Number(bank.wood) || 0) < cost.wood + 50 ||
					    (Number(bank.stone) || 0) < cost.stone || (Number(bank.metal) || 0) < cost.metal)
						continue;
					const smart = this.expertEcoTechPressureScore(gameState, values, name);
					if (!woodOverride || smart.score > woodOverride.score)
						woodOverride = { name, score: smart.score };
				}
			}
			const pick = woodOverride && woodOverride.name || plows;
			const plowPlan = new ResearchPlan(gameState, pick, true);
			if (!plowPlan)
				return;
			plowPlan.metadata = { "expertDecisionLayer": true, "expertEcoTech": pick === plows ? "plows" : "pressure-wood-before-plows" };
			queues.minorTech.addPlan(plowPlan);
			this.markPrimaryEcoTech(gameState, pick);
			gameState.ai.queueManager.changePriority("minorTech", Math.max(this.HQ.Config.priorities.minorTech || 1, pick === plows ? 760 : 790));
			aiWarn("[EXPERT-TECH] queued " + pick + (pick === plows ? " with farm transition" : " before Plows due wood pressure") +
				" smartPressure=f" + pressure.foodPressure.toFixed(2) + "/w" + pressure.woodPressure.toFixed(2));
			return;
		}

		// After the replay-locked opening upgrades, surplus resources should become
		// productivity instead of a 5,000-food bank. The sequential guard above also
		// covers this surplus path, so every purchase is re-scored against the new bank.
		// Research any affordable Village-
		// phase technology that actually improves gathering/carrying, prioritizing the
		// resources with the largest current workforces.
		const resources = gameState.getResources();
		if (resources.food < policy.ecoTechSurplusFood && resources.wood < policy.ecoTechSurplusWood)
			return;
		const economic = [];
		for (const [name, tech] of available.entries())
		{
			if (!tech || !tech._template || !Array.isArray(tech._template.modifications))
				continue;
			const values = tech._template.modifications.map(mod => mod && String(mod.value || ""));
			if (!values.some(value => value.startsWith("ResourceGatherer/")))
				continue;
			const rawCost = tech._template.cost || {};
			const cost = {
				"food": Number(rawCost.food) || 0, "wood": Number(rawCost.wood) || 0,
				"stone": Number(rawCost.stone) || 0, "metal": Number(rawCost.metal) || 0
			};
			if (resources.food < cost.food + policy.ecoTechFoodReserve ||
			    resources.wood < cost.wood + policy.ecoTechWoodReserve ||
			    resources.stone < cost.stone || resources.metal < cost.metal)
				continue;
			const smart = this.expertEcoTechPressureScore(gameState, values, name);
			const totalCost = cost.food + cost.wood + cost.stone + cost.metal;
			economic.push({ name, score: smart.score * 1000 - totalCost, smart });
		}
		if (!economic.length)
			return;
		economic.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
		const pick = economic[0].name;
		const plan = new ResearchPlan(gameState, pick, false);
		if (!plan)
			return;
		plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "surplus" };
		queues.minorTech.addPlan(plan);
		this.markPrimaryEcoTech(gameState, pick);
		gameState.ai.queueManager.changePriority("minorTech", Math.max(this.HQ.Config.priorities.minorTech || 1, 620));
		const pickInfo = economic[0].smart && economic[0].smart.pressure;
		aiWarn("[EXPERT-TECH] queued surplus eco upgrade " + pick +
			(pickInfo ? " smartPressure=f" + pickInfo.foodPressure.toFixed(2) + "/w" + pickInfo.woodPressure.toFixed(2) +
			" bank=" + Math.round(pickInfo.food) + "/" + Math.round(pickInfo.wood) : ""));
	}

	researchExpertSurplusEcoParallel(gameState, queues)
	{
		// The food/wood core lanes may be busy while a large bank can buy a
		// separate, useful mining/carry upgrade. Keep this to one additional lane.
		if (!gameState.currentPhase || gameState.currentPhase() < 2 || !gameState.ai.queueManager)
			return false;
		const bank = gameState.getResources();
		if (bank.food < 1200 || bank.wood < 600 || bank.stone < 250 || bank.metal < 250)
			return false;
		const lane = "expertSurplusEcoParallel";
		gameState.ai.queueManager.addQueue(lane, 790);
		const queue = queues[lane];
		if (!queue || queue.hasQueuedUnits())
			return false;
		const already = new Set();
		for (const q of Object.values(queues))
			for (const plan of q && q.plans || [])
				if (plan && plan.type)
					already.add(plan.type);
		const workers = this.economyWorkerMetrics(gameState);
		const options = [];
		for (const [name, data] of gameState.findAvailableTech() || [])
		{
			if (!name || already.has(name) || gameState.isResearched(name) || gameState.isResearching(name) ||
			    !data || !data._template || !Array.isArray(data._template.modifications))
				continue;
			const values = data._template.modifications.map(mod => String(mod && mod.value || ""));
			const mining = values.some(value => value.includes("stone.rock") || value.includes("metal.ore"));
			const carrying = values.some(value => value.startsWith("ResourceGatherer/Capacities"));
			if ((!mining || (Number(workers.stone) || 0) + (Number(workers.metal) || 0) < 3) && !carrying)
				continue;
			const cost = data._template.cost || {};
			if (bank.food < (Number(cost.food) || 0) + 500 || bank.wood < (Number(cost.wood) || 0) + 250 ||
			    bank.stone < (Number(cost.stone) || 0) + 100 || bank.metal < (Number(cost.metal) || 0) + 100)
				continue;
			options.push({ name, score: (mining ? (Number(workers.stone) || 0) + (Number(workers.metal) || 0) : 0) * 100 -
				(Number(cost.food) || 0) - (Number(cost.wood) || 0) - (Number(cost.stone) || 0) - (Number(cost.metal) || 0) });
		}
		options.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
		if (!options.length)
			return false;
		const plan = new ResearchPlan(gameState, options[0].name, false);
		plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "parallel-surplus" };
		queue.addPlan(plan);
		aiWarn("[EXPERT-TECH] queued parallel surplus=" + options[0].name +
			" bank=" + Math.round(bank.food) + "/" + Math.round(bank.wood) + "/" +
			Math.round(bank.stone) + "/" + Math.round(bank.metal));
		return true;
	}


	researchExpertP1EcoSweep(gameState, queues)
	{
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		if (this.strategyWoodPivot)
			return 0;
		const longGame = doctrine.id === "p2_tech_push" || doctrine.id === "p3_boom_all_in";
		const sweepStart = longGame ? Math.min(Number(policy.p1EcoSweepStartTime) || 330, 240) : policy.p1EcoSweepStartTime;
		if (!doctrine.p1EcoSweepBeforeP2 || !gameState.currentPhase || gameState.currentPhase() !== 1 ||
		    gameState.ai.elapsedTime < sweepStart || !gameState.ai || !gameState.ai.queueManager)
			return 0;
		if (this.primaryEcoTechBusy(gameState))
			return 0;

		// IT14.77: the pressure-ranked P1 sweep may never leapfrog the opening Iron Axe
		// contract for Athens/Thebes. Once the opening Storehouse exists, optional P1 eco
		// research waits for Axe; phase reservation is independent and remains free to run.
		const openingAxe = "gather_lumbering_ironaxes";
		const openingStorehouseSecured = this.builtByClass(gameState, "Storehouse").length > 0 ||
			this.foundationsByClass(gameState, "Storehouse").length > 0 ||
			(gameState.ai.queues.dropsites && gameState.ai.queues.dropsites.plans &&
			 gameState.ai.queues.dropsites.plans.some(plan => plan.metadata && plan.metadata.expertDecisionKind === "storehouse"));
		if (EARLY_AXE_CIVS.has(gameState.getPlayerCiv()) && openingStorehouseSecured && !gameState.isResearched(openingAxe))
			return 0;

		const queueManager = gameState.ai.queueManager;
		const laneCount = 1;
		const lanes = [];
		for (let i = 0; i < laneCount; ++i)
		{
			const name = "expertP1EcoTech" + (i + 1);
			queueManager.addQueue(name, 1050 - i * 3);
			lanes.push(name);
		}

		const alreadyQueued = new Set();
		for (const name of lanes)
		{
			const q = gameState.ai.queues[name];
			for (const plan of q && q.plans || [])
				if (plan && plan.type)
					alreadyQueued.add(plan.type);
		}
		for (const qName of ["minorTech"])
			for (const plan of gameState.ai.queues[qName] && gameState.ai.queues[qName].plans || [])
				if (plan && plan.type)
					alreadyQueued.add(plan.type);

		const candidates = [];
		for (const tech of gameState.findAvailableTech() || [])
		{
			const name = tech && tech[0], data = tech && tech[1];
			if (name === "gather_farming_plows" && Number.isFinite(Number(this.lastTerritoryNaturalFoodRatio)) &&
			    Number(this.lastTerritoryNaturalFoodRatio) > Number(policy.territoryNaturalFarmTransitionRatio || 0.25))
				continue;
			if (!name || alreadyQueued.has(name) || gameState.isResearched(name) || gameState.isResearching(name) ||
			    !data || !data._template || !Array.isArray(data._template.modifications))
				continue;
			const values = data._template.modifications.map(mod => String(mod && mod.value || ""));
			if (!values.some(value => value.startsWith("ResourceGatherer/")))
				continue;
			// IT14.55 mining has its own protected lane. Keeping it out of the broad P1
			// sweep prevents food/wood upgrades and the phase reservation from accidentally
			// starving or double-reserving the two first-tier mining technologies.
			if (String(name).startsWith("gather_mining_") ||
			    values.some(value => value.includes("stone.rock") || value.includes("metal.ore")))
				continue;
			const raw = data._template.cost || {};
			const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0,
				stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
			const smart = this.expertEcoTechPressureScore(gameState, values, name);
			candidates.push({ name, cost, score: smart.score * 1000 - cost.food - cost.wood - cost.stone - cost.metal, smart });
		}
		if (!candidates.length)
			return 0;
		candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

		const resources = gameState.getResources();
		let remaining = { food: Number(resources.food) || 0, wood: Number(resources.wood) || 0,
			stone: Number(resources.stone) || 0, metal: Number(resources.metal) || 0 };
		// Before Town Phase is actually reserved, keep enough bank for the phase click.
		// Once it is queued/researching the queue manager has already reserved that cost.
		const nextPhase = gameState.getPhaseName ? gameState.getPhaseName(2) : undefined;
		const phaseCommitted = (nextPhase && gameState.isResearching && gameState.isResearching(nextPhase)) ||
			(queues && queues.majorTech && queues.majorTech.hasQueuedUnits());
		if (!phaseCommitted)
		{
			const info = this.phaseTechInfo(gameState);
			const cost = info && info.cost || {};
			remaining.food -= Number(cost.food) || 0;
			remaining.wood -= Number(cost.wood) || 0;
			remaining.stone -= Number(cost.stone) || 0;
			remaining.metal -= Number(cost.metal) || 0;
		}

		let queued = 0;
		for (const lane of lanes)
		{
			const q = gameState.ai.queues[lane];
			if (!q || q.hasQueuedUnits())
				continue;
			const index = candidates.findIndex(c => remaining.food >= c.cost.food && remaining.wood >= c.cost.wood &&
				remaining.stone >= c.cost.stone && remaining.metal >= c.cost.metal);
			if (index < 0)
				continue;
			const pick = candidates.splice(index, 1)[0];
			const plan = new ResearchPlan(gameState, pick.name, false);
			if (!plan)
				continue;
			plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "p1-sweep", "strategy": doctrine.id };
			q.addPlan(plan);
			this.markPrimaryEcoTech(gameState, pick.name);
			queueManager.changePriority(lane, 1050 - lanes.indexOf(lane) * 3);
			remaining.food -= pick.cost.food; remaining.wood -= pick.cost.wood;
			remaining.stone -= pick.cost.stone; remaining.metal -= pick.cost.metal;
			++queued;
			const pressure = pick.smart && pick.smart.pressure;
			aiWarn("[EXPERT-STRATEGY] P1 eco sweep queued=" + pick.name + " lane=" + lane +
				(pressure ? " smartPressure=f" + pressure.foodPressure.toFixed(2) + "/w" + pressure.woodPressure.toFixed(2) +
				" bank=" + Math.round(pressure.food) + "/" + Math.round(pressure.wood) : ""));
		}
		if (!queued && gameState.ai.elapsedTime - this.lastP1EcoSweepDiag >= 20)
		{
			this.lastP1EcoSweepDiag = gameState.ai.elapsedTime;
			aiWarn("[EXPERT-STRATEGY] P1 eco sweep waiting candidates=" + candidates.length +
				" phaseCommitted=" + phaseCommitted);
		}
		return queued;
	}



	researchExpertMiningEcoTech(gameState, queues, frame)
	{
		if (!gameState || !gameState.currentPhase || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const phase = Number(gameState.currentPhase()) || 1;
		if (phase < 1)
			return false;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (phase === 1)
		{
			if (now < policy.miningTechP1StartTime || gameState.getPopulation() < policy.miningTechP1MinimumPopulation ||
			    this.builtByClass(gameState, "Field").length < policy.miningTechP1MinimumFields)
				return false;
			// Town Phase always wins the instant it becomes a valid click.
			const phaseDecision = this.phase2Readiness(gameState, frame);
			if (phaseDecision && phaseDecision.ready)
				return false;
		}

		const queueName = "expertMiningEcoTech";
		const priority = phase >= 3 ?
			(Math.max(Number(policy.miningTechPriority) || 805, Number(policy.miningTechP3DebtPriority) || 900)) :
			(Number(policy.miningTechPriority) || 805);
		gameState.ai.queueManager.addQueue(queueName, priority);
		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits())
			return !!(queue && queue.hasQueuedUnits());

		const alreadyQueued = new Set();
		for (const qName of Object.keys(gameState.ai.queues || {}))
			for (const qPlan of gameState.ai.queues[qName] && gameState.ai.queues[qName].plans || [])
				if (qPlan && qPlan.type)
					alreadyQueued.add(qPlan.type);

		const workers = this.economyWorkerMetrics(gameState);
		const candidates = [];
		for (const item of gameState.findAvailableTech() || [])
		{
			const name = item && item[0], data = item && item[1];
			if (!name || alreadyQueued.has(name) || gameState.isResearched(name) || gameState.isResearching(name) ||
			    !data || !data._template || !Array.isArray(data._template.modifications))
				continue;
			const values = data._template.modifications.map(mod => String(mod && mod.value || ""));
			const stone = values.some(value => value.includes("stone.rock"));
			const metal = values.some(value => value.includes("metal.ore"));
			// This lane is deliberately only the two Village mining upgrades. Higher
			// mining tiers remain normal surplus eco choices later in Town/City.
			if (!P1_MINING_TECHS.has(String(name)) || (!stone && !metal))
				continue;
			const raw = data._template.cost || {};
			const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0,
				stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
			const total = cost.food + cost.wood + cost.stone + cost.metal;
			let score = 100000 - total;
			if (stone) score += 3000 + 250 * (Number(workers.stone) || 0);
			if (metal) score += 3000 + 250 * (Number(workers.metal) || 0);
			candidates.push({ name, cost, score });
		}
		if (!candidates.length)
			return false;
		candidates.sort((a,b) => b.score - a.score || a.name.localeCompare(b.name));

		const resources = gameState.getResources();
		let phaseReserve = { food: 0, wood: 0, stone: 0, metal: 0 };
		if (phase === 1)
		{
			const info = this.phaseTechInfo(gameState);
			if (info && info.cost)
				phaseReserve = { food: Number(info.cost.food) || 0, wood: Number(info.cost.wood) || 0,
					stone: Number(info.cost.stone) || 0, metal: Number(info.cost.metal) || 0 };
		}
		const foodReserve = phase === 1 ? policy.miningTechP1FoodReserve :
			phase >= 3 ? policy.miningTechP3FoodReserve : policy.miningTechP2FoodReserve;
		const woodReserve = phase === 1 ? policy.miningTechP1WoodReserve :
			phase >= 3 ? policy.miningTechP3WoodReserve : policy.miningTechP2WoodReserve;
		for (const candidate of candidates)
		{
			if ((Number(resources.food) || 0) < candidate.cost.food + phaseReserve.food + foodReserve ||
			    (Number(resources.wood) || 0) < candidate.cost.wood + phaseReserve.wood + woodReserve ||
			    (Number(resources.stone) || 0) < candidate.cost.stone + phaseReserve.stone ||
			    (Number(resources.metal) || 0) < candidate.cost.metal + phaseReserve.metal)
				continue;
			const plan = new ResearchPlan(gameState, candidate.name, false);
			if (!plan)
				continue;
			plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": phase === 1 ? "p1-mining" : phase >= 3 ? "p3-mining-debt" : "p2-mining", "phase": phase };
			queue.addPlan(plan);
			gameState.ai.queueManager.changePriority(queueName, priority);
			aiWarn("[EXPERT-MINING-TECH] queued=" + candidate.name + " phase=" + phase +
				" bank=" + Math.round(resources.food) + "/" + Math.round(resources.wood) + "/" +
				Math.round(resources.stone) + "/" + Math.round(resources.metal) +
				(phase === 1 ? " protectedP2=" + Math.round(phaseReserve.food) + "/" + Math.round(phaseReserve.wood) + "/" + Math.round(phaseReserve.stone) + "/" + Math.round(phaseReserve.metal) : ""));
			return true;
		}
		return false;
	}

	researchExpertAthenianSlingerUnlock(gameState, queues)
	{
		if (!gameState || gameState.getPlayerCiv() !== "athen" || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const techName = "unlock_slingers";
		if (gameState.isResearched(techName) || gameState.isResearching(techName))
			return false;
		if (!this.builtByClass(gameState, "Forge").length)
			return false;
		const available = new Map(gameState.findAvailableTech() || []);
		if (!available.has(techName) || !(gameState.hasResearchers && gameState.hasResearchers(techName, true)))
			return false;

		const queueName = "expertUnlockTech";
		gameState.ai.queueManager.addQueue(queueName, 820);
		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits())
			return !!(queue && queue.hasQueuedUnits());

		const plan = new ResearchPlan(gameState, techName, false);
		if (!plan)
			return false;
		const liveCost = plan.getCost();
		const cost = {
			food: Math.max(0, Number(liveCost.food) || 0),
			wood: Math.max(0, Number(liveCost.wood) || 0),
			stone: Math.max(0, Number(liveCost.stone) || 0),
			metal: Math.max(0, Number(liveCost.metal) || 0)
		};
		const policy = mergePolicy();
		const res = gameState.getResources();
		const safetyWood = !!(this.economicSafety && this.economicSafety.active && this.economicSafety.resource === "wood");
		const lowWood = safetyWood || this.phaseWoodCrisis || this.woodIncomeStalled ||
			(Number(res.wood) || 0) <= (Number(policy.athensSlingerLowWood) || 300);
		if (!lowWood)
			return false;
		const pivotFoodFloor = this.strategyWoodPivot || safetyWood ? 450 : (Number(policy.athensSlingerUnlockMinimumFoodBank) || 900);
		const pivotFoodReserve = this.strategyWoodPivot || safetyWood ? 250 : (Number(policy.athensSlingerUnlockFoodReserve) || 600);
		const foodReady = (Number(res.food) || 0) >= Math.max(pivotFoodFloor, cost.food + pivotFoodReserve);
		const stoneReady = (Number(res.stone) || 0) >= cost.stone + (Number(policy.athensSlingerUnlockStoneReserve) || 75);
		const metalReady = (Number(res.metal) || 0) >= cost.metal;
		// Until the data-side unlock is converted to its intended four-unit cost, do not
		// spend scarce wood to solve a wood shortage. With the planned 300F/100S cost this
		// gate naturally opens without any AI hardcoding of that price.
		const woodSafe = cost.wood <= 0;
		if (!foodReady || !stoneReady || !metalReady || !woodSafe)
		{
			const now = Number(gameState.ai.elapsedTime) || 0;
			if (now - this.lastAthenianSlingerDiag >= 20)
			{
				this.lastAthenianSlingerDiag = now;
				aiWarn("[EXPERT-SLINGER] waiting unlock cost=" + Math.round(cost.food) + "/" + Math.round(cost.wood) + "/" +
					Math.round(cost.stone) + "/" + Math.round(cost.metal) + " bank=" + Math.round(res.food) + "/" +
					Math.round(res.wood) + "/" + Math.round(res.stone) + "/" + Math.round(res.metal) +
					(!woodSafe ? " reason=unlock-still-costs-wood" : " reason=reserve"));
			}
			return false;
		}

		plan.metadata = { "expertDecisionLayer": true, "expertUnlockTech": "slingers", "woodPressure": true };
		queue.addPlan(plan);
		gameState.ai.queueManager.changePriority(queueName, 820);
		aiWarn("[EXPERT-SLINGER] queued " + techName + " liveCost=" + Math.round(cost.food) + "/" +
			Math.round(cost.wood) + "/" + Math.round(cost.stone) + "/" + Math.round(cost.metal) +
			" bankWood=" + Math.round(res.wood));
		return true;
	}

	researchExpertHopliteTradition(gameState, queues, frame)
	{
		if (!gameState || !gameState.currentPhase || !queues || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const civ = gameState.getPlayerCiv && gameState.getPlayerCiv();
		if (!new Set(["athen", "spart", "theb"]).has(civ))
			return false;
		const techName = "citystate/hoplite_tradition";
		if (gameState.isResearched(techName) || gameState.isResearching(techName) ||
		    Object.values(queues).some(q => q && (q.plans || []).some(plan => plan && plan.type === techName)))
			return false;

		const available = new Map(gameState.findAvailableTech() || []);
		const tech = available.get(techName);
		if (!tech || !tech._template)
			return false;

		const phase = gameState.currentPhase();
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		const barracks = this.builtByClass(gameState, "Barracks").length;
		const fields = this.builtByClass(gameState, "Field").length;
		const fieldPipeline = fields + this.foundationsByClass(gameState, "Field").length +
			(gameState.ai.queues.field ? gameState.ai.queues.field.countQueuedUnits() : 0);
		if (barracks < 2 && gameState.getPopulation() < this.effectiveOperatingPopulationCap(gameState))
			return false;

		const raw = tech._template.cost || {};
		const cost = {
			food: Math.max(0, Number(raw.food) || 0),
			wood: Math.max(0, Number(raw.wood) || 0),
			stone: Math.max(0, Number(raw.stone) || 0),
			metal: Math.max(0, Number(raw.metal) || 0)
		};
		const resources = gameState.getResources();
		let queueName = "minorTech";
		let mode = "p2-doctrine";

		if (phase === 1)
		{
			const doctrine = this.ensureStrategicDoctrine(gameState);
			const rushDoctrine = doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush");
			// IT15.8.18 Greek P1 has one unambiguous package: Forge + Melee-I.
			// Tradition remains a Town-phase economy/composition tech, but it may not
			// consume the Village CC or suppress the agreed melee timing.
			if (rushDoctrine)
				return false;
			if (!rushDoctrine || now < policy.hopliteTraditionMinimumTime ||
			    now > policy.hopliteTraditionLatestP1StartTime ||
			    gameState.getPopulation() < policy.hopliteTraditionMinimumPopulation ||
			    fieldPipeline < policy.hopliteTraditionMinimumFieldPipeline)
				return false;
			if (this.HQ.attackManager && this.HQ.attackManager.expertRushHasLaunched)
				return false;
			if (queues.majorTech && queues.majorTech.hasQueuedUnits())
				return false;

			// IT14.66 makes Hoplite Tradition a real P1 production branch rather than a
			// late surplus tech.  Only choose it when the current army is actually hoplite-
			// heavy enough to repay the 60s CC research lock through 8s training and the
			// recurring -5F/-5W citizen-hoplite discount.
			let hoplites = 0;
			let combat = 0;
			for (const ent of gameState.getOwnUnits().values())
			{
				if (!ent || !ent.attackTypes || !ent.attackTypes() || hasClass(ent, "Support") || hasClass(ent, "Animal"))
					continue;
				if (hasClass(ent, "CitizenSoldier") || hasClass(ent, "Soldier"))
					++combat;
				if (hasClass(ent, "Hoplite") && !hasClass(ent, "Champion"))
					++hoplites;
			}
			const minHoplites = Math.max(1, Number(policy.hopliteTraditionRushMinimumHoplites) || 8);
			const minShare = Math.max(0, Math.min(1, Number(policy.hopliteTraditionRushMinimumShare) || 0.35));
			if (hoplites < minHoplites || (combat > 0 && hoplites / combat < minShare))
				return false;

			// If Town is already a real click this turn, take the phase. Otherwise the rush
			// doctrine is allowed to spend on its production package without hoarding the
			// entire future Town cost at the same time; the absolute phase watchdog remains.
			const phaseDecision = this.phase2Readiness(gameState, frame);
			if (phaseDecision && phaseDecision.ready)
				return false;
			if (resources.food < cost.food + policy.hopliteTraditionFoodReserve ||
			    resources.wood < cost.wood + policy.hopliteTraditionWoodReserve ||
			    resources.stone < cost.stone ||
			    resources.metal < cost.metal + policy.hopliteTraditionMetalReserve)
				return false;

			queueName = "expertHopliteTradition";
			gameState.ai.queueManager.addQueue(queueName, 1065);
			mode = doctrine.id + "-p1-production";
		}
		else if (phase >= 2)
		{
			queueName = "expertHopliteTradition";
			gameState.ai.queueManager.addQueue(queueName, 960);
			mode = "dedicated";
			// Ordinarily Athens locks in the broad Town attack pair first. At the agreed
			// P3-all-in commitment time, however, an idle CC with an affordable Tradition
			// is worse than strict ordering; spend through this lane while City reserves
			// its independent majorTech account.
			const doctrine = this.ensureStrategicDoctrine(gameState);
			const p3SpendingLane = doctrine && doctrine.id === "p3_boom_all_in" &&
				now >= (Number(policy.expertP3CommitMinimumTime) || 720);
			if (phase === 2 && civ === "athen" && !p3SpendingLane && gameState.getPopulation() < gameState.getPopulationLimit())
			{
				const coreReady = name => gameState.isResearched(name) || gameState.isResearching(name) ||
					Object.prototype.hasOwnProperty.call(this.expertObservedP2MilitaryTechs || {}, name);
				if (!coreReady("citystate/city_state_attack_melee_01") || !coreReady("citystate/city_state_attack_ranged_01"))
					return false;
			}
			if (resources.food < cost.food + policy.phase2MilitaryTechFoodReserve ||
			    resources.wood < cost.wood + policy.phase2MilitaryTechWoodReserve ||
			    resources.stone < cost.stone ||
			    resources.metal < cost.metal + policy.phase2MilitaryTechMetalReserve)
				return false;
		}
		else
			return false;

		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits())
			return !!(queue && queue.hasQueuedUnits());
		const plan = new ResearchPlan(gameState, techName, false);
		if (!plan)
			return false;
		plan.metadata = { "expertDecisionLayer": true, "expertMilitaryTech": "hoplite_tradition", "phase": phase, "mode": mode };
		queue.addPlan(plan);
		gameState.ai.queueManager.changePriority(queueName, Math.max(phase === 1 ? 1065 : 960,
			this.HQ.Config.priorities[queueName] || this.HQ.Config.priorities.minorTech || 1));
		aiWarn("[EXPERT-HOPLITE] queued " + techName + " phase=" + phase + " mode=" + mode +
			" bank=" + Math.round(resources.food) + "/" + Math.round(resources.wood) + "/" +
			Math.round(resources.stone) + "/" + Math.round(resources.metal));
		return true;
	}

	researchExpertP2CoreEcoTech(gameState, queues)
	{
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() < 2 || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const queueManager = gameState.ai.queueManager;
		const policy = mergePolicy();
		if (this.primaryEcoTechBusy(gameState))
			return true;
		const smartPressure = this.expertEcoResourcePressure(gameState);
		// IT14.55 smart eco ordering: process the scarcer primary resource first. The
		// first lane reserves its live tech cost before the second lane is considered,
		// so a farming upgrade can no longer consume the bank needed for a more urgent
		// wood upgrade merely because food used to be hard-coded first.
		const laneDefs = [
			{ name: "expertEcoTechFood", kind: "food", pressure: smartPressure.foodPressure },
			{ name: "expertEcoTechWood", kind: "wood", pressure: smartPressure.woodPressure }
		].sort((a, b) => b.pressure - a.pressure || (a.kind === "wood" ? -1 : 1));
		for (let i = 0; i < laneDefs.length; ++i)
		{
			laneDefs[i].priority = 825 - i * 10;
			queueManager.addQueue(laneDefs[i].name, laneDefs[i].priority);
		}

		const resources = gameState.getResources();
		let remaining = { food: resources.food, wood: resources.wood, stone: resources.stone, metal: resources.metal };
		let coreAvailable = false;
		let queued = 0;
		for (const lane of laneDefs)
		{
			const queue = gameState.ai.queues[lane.name];
			if (queue && queue.hasQueuedUnits())
			{
				coreAvailable = true;
				continue;
			}
			const candidates = [];
			for (const tech of gameState.findAvailableTech() || [])
			{
				const name = tech && tech[0], data = tech && tech[1];
				if (!name || !data || !data._template || !Array.isArray(data._template.modifications) ||
				    (gameState.isResearching && gameState.isResearching(name)))
					continue;
				const values = data._template.modifications.map(mod => String(mod && mod.value || ""));
				const foodTech = String(name).startsWith("gather_farming_") || values.some(value => value.includes("food.grain"));
				const woodTech = String(name).startsWith("gather_lumbering_") || values.some(value => value.includes("wood.tree"));
				if (lane.kind === "food" ? !foodTech : !woodTech)
					continue;
				coreAvailable = true;
				const raw = data._template.cost || {};
				const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0, stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
				const total = cost.food + cost.wood + cost.stone + cost.metal;
				const smart = this.expertEcoTechPressureScore(gameState, values, name);
				candidates.push({ name, cost, score: smart.score * 1000 - total, smart });
			}
			if (!candidates.length)
				continue;
			candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
			const pick = candidates.find(c =>
				remaining.food >= c.cost.food + policy.phase2CoreEcoFoodReserve &&
				remaining.wood >= c.cost.wood + policy.phase2CoreEcoWoodReserve &&
				remaining.stone >= c.cost.stone &&
				remaining.metal >= c.cost.metal + policy.phase2CoreEcoMetalReserve);
			if (!pick)
				continue;
			const plan = new ResearchPlan(gameState, pick.name, false);
			if (!plan)
				continue;
			plan.metadata = { "expertDecisionLayer": true, "expertEcoTech": "p2-core-" + lane.kind, "lane": lane.name, "smartPressure": lane.pressure };
			queue.addPlan(plan);
			this.markPrimaryEcoTech(gameState, pick.name);
			this.expertObservedCoreEcoTechs[pick.name] = lane.kind;
			queueManager.changePriority(lane.name, lane.priority);
			remaining.food -= pick.cost.food; remaining.wood -= pick.cost.wood;
			remaining.stone -= pick.cost.stone; remaining.metal -= pick.cost.metal;
			++queued;
			aiWarn("[EXPERT-P2-ECO] queued " + pick.name + " lane=" + lane.name +
				" smartPressure=f" + smartPressure.foodPressure.toFixed(2) + "/w" + smartPressure.woodPressure.toFixed(2) +
				" bank=" + Math.round(smartPressure.food) + "/" + Math.round(smartPressure.wood));
			break;
		}
		return coreAvailable || queued > 0;
	}

	expertObservedTechCount(gameState, observed)
	{
		let queued = 0;
		let completed = 0;
		for (const name of Object.keys(observed || {}))
		{
			++queued;
			if (gameState.isResearched && gameState.isResearched(name))
				++completed;
		}
		return { queued, completed };
	}

	expertP2PushInPreparation()
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager)
			return false;
		for (const collection of [manager.upcomingAttacks, manager.startedAttacks])
			for (const type of Object.keys(collection || {}))
				for (const plan of collection[type] || [])
					if (plan && plan.unitCollection && plan.unitCollection.length >= 20)
						return true;
		return false;
	}

	expertMajorAttackNearLaunch(gameState)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager)
			return false;
		const policy = mergePolicy();
		for (const type of [AttackPlan.TYPE_RUSH, AttackPlan.TYPE_DEFAULT, AttackPlan.TYPE_HUGE_ATTACK])
			for (const plan of manager.startedAttacks && manager.startedAttacks[type] || [])
				if (plan && plan.unitCollection && plan.unitCollection.hasEntities && plan.unitCollection.hasEntities())
					return true;
		const threshold = Math.max(24, Number(policy.athensCleruchyAttackDeferArmy) || 44);
		for (const type of [AttackPlan.TYPE_RUSH, AttackPlan.TYPE_DEFAULT, AttackPlan.TYPE_HUGE_ATTACK])
			for (const plan of manager.upcomingAttacks && manager.upcomingAttacks[type] || [])
				if (plan && plan.unitCollection && plan.unitCollection.length >= threshold)
					return true;
		return false;
	}

	expertCombatPrimaryTypes()
	{
		return [AttackPlan.TYPE_RUSH, AttackPlan.TYPE_DEFAULT, AttackPlan.TYPE_HUGE_ATTACK];
	}

	expertCombatPlans(started = undefined)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager)
			return [];
		const groups = started === true ? [manager.startedAttacks] : started === false ? [manager.upcomingAttacks] : [manager.startedAttacks, manager.upcomingAttacks];
		const out = [];
		for (const group of groups)
			for (const type of this.expertCombatPrimaryTypes())
				for (const plan of group && group[type] || [])
					if (plan)
						out.push(plan);
		return out;
	}

	expertCombatTargetPlayer(gameState)
	{
		const cc = this.findCC(gameState);
		const ourPos = cc && cc.position && cc.position();
		const ourAccess = cc ? getLandAccess(gameState, cc) : undefined;
		let best;
		let bestDistance = Infinity;
		for (let player = 1; player < gameState.sharedScript.playersData.length; ++player)
		{
			if (!gameState.isPlayerEnemy(player))
				continue;
			const pdata = gameState.sharedScript.playersData[player];
			if (!pdata || pdata.state === "defeated")
				continue;
			for (const enemyCC of gameState.getEnemyStructures(player).filter(filters.byClass("CivCentre")).values())
			{
				if (!enemyCC || !enemyCC.position || !enemyCC.position())
					continue;
				if (ourAccess !== undefined && getLandAccess(gameState, enemyCC) !== ourAccess)
					continue;
				const dist = ourPos ? SquareVectorDistance(ourPos, enemyCC.position()) : 0;
				if (dist < bestDistance)
				{
					bestDistance = dist;
					best = player;
				}
			}
			if (best === undefined)
				best = player;
		}
		if (best !== undefined && this.HQ.attackManager)
			this.HQ.attackManager.currentEnemyPlayer = best;
		return best;
	}

	configureExpertRushPlan(gameState, plan, doctrine)
	{
		if (!plan || !doctrine)
			return;
		const target = Math.max(12, Number(doctrine.rushSize) || 20);
		const policy = mergePolicy();
		const minFraction = doctrine.id === "late_p1_rush" ? 0.80 : 0.78;
		const minTotal = doctrine.id === "late_p1_rush" ?
			Math.max(10, Math.min(target, Math.max(Math.min(50,
				Number(policy.expertLateP1RushMinimumLaunchArmy) || 50), Math.round(target * minFraction)))) :
			Math.max(10, Math.min(target, Math.round(target * minFraction)));
		let screenLabel = "infantryMin=" + minTotal;
		if (gameState.getPlayerCiv() === "athen")
		{
			const meleeShare = Number(mergePolicy().athensMeleeShare) || 0.58;
			const meleeTarget = Math.max(1, Math.min(target - 1, Math.round(target * meleeShare)));
			const rangedTarget = Math.max(1, target - meleeTarget);
			const meleeMin = Math.max(1, Math.min(meleeTarget, Math.round(minTotal * meleeShare)));
			const rangedMin = Math.max(1, Math.min(rangedTarget, minTotal - meleeMin));
			delete plan.unitStat.Infantry;
			plan.unitStat.MeleeInfantry = { "priority": 1.1, "minSize": meleeMin, "targetSize": meleeTarget, "batchSize": 2,
				"classes": ["Infantry+Melee+CitizenSoldier"], "interests": [["strength", 1], ["costsResource", 0.5, "stone"], ["costsResource", 0.6, "metal"]] };
			plan.unitStat.RangedInfantry = { "priority": 1, "minSize": rangedMin, "targetSize": rangedTarget, "batchSize": 2,
				"classes": ["Infantry+Ranged+CitizenSoldier"], "interests": [["strength", 1], ["costsResource", 0.5, "stone"], ["costsResource", 0.6, "metal"]] };
			screenLabel = "screen=" + meleeTarget + "M/" + rangedTarget + "R min=" + meleeMin + "M/" + rangedMin + "R";
		}
		else if (plan.unitStat.Infantry)
		{
			plan.unitStat.Infantry.targetSize = target;
			plan.unitStat.Infantry.minSize = minTotal;
		}
		if (plan.unitStat.FastMoving)
			delete plan.unitStat.FastMoving;
		aiWarn("[EXPERT-AUTH] rush-shape=" + doctrine.id + " targetArmy=" + target + " " + screenLabel);
	}

	createExpertCombatPlan(gameState, type, reason)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager)
			return undefined;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const targetPlayer = this.expertCombatTargetPlayer(gameState);
		if (targetPlayer === undefined) return undefined;
		const data = { "expertAuthorityOwned": true };
		if (type === AttackPlan.TYPE_RUSH)
			data.targetSize = Math.max(12, Number(doctrine.rushSize) || 20);
		const plan = new AttackPlan(gameState, this.HQ.Config, manager.totalNumber, type, data);
		if (!plan || plan.failed)
			return undefined;
		++manager.totalNumber;
		if (type === AttackPlan.TYPE_RUSH)
		{
			this.configureExpertRushPlan(gameState, plan, doctrine);
			++manager.rushNumber;
		}
		else
			++manager.attackNumber;
		plan.targetPlayer = targetPlayer;
		plan.expertAuthorityReason = reason;
		plan.init(gameState);
		manager.upcomingAttacks[type].push(plan);
		aiWarn("[EXPERT-AUTH] create plan=" + plan.name + " type=" + type + " reason=" + reason +
			" targetPlayer=" + plan.targetPlayer);
		return plan;
	}

	expertAdoptExistingCombatPlans(gameState)
	{
		for (const plan of this.expertCombatPlans())
		{
			if (plan.expertAuthorityOwned)
				continue;
			plan.expertAuthorityOwned = true;
			const alreadyCrossedLaunchBoundary = plan.state !== AttackPlan.STATE_UNEXECUTED;
			plan.expertAuthorityState = plan.isStarted && plan.isStarted() ? "LAUNCHED" :
				plan.state === AttackPlan.STATE_COMPLETING ? "COMPLETING" : "ASSEMBLING";
			// Save-compatibility: a legacy COMPLETING/started plan has already crossed its
			// launch boundary; adopting it must not strand it behind the new invariant.
			plan.expertLaunchAuthorized = alreadyCrossedLaunchBoundary;
			aiWarn("[EXPERT-AUTH] adopted legacy plan=" + plan.name + " state=" + plan.expertAuthorityState);
		}
	}

	// Evaluate before the doctrine decides whether to create an attack. Preview
	// the exact force and target without claiming anyone until the checks pass.
	tryExpertOpportunity(gameState, cc)
	{
		const manager = this.HQ.attackManager;
		const now = gameState.ai.elapsedTime;
		const reply = this.expertCounterWindow;
		const counter = reply && now <= reply.until;
		if (!manager || !cc.position() || this.expertDefenseState.active || now < manager.expertReboomUntil ||
		    now < manager.expertRushRecoveryUntil || now < this.nextExpertOpportunity ||
		    gameState.currentPhase() < 2 && !counter)
			return false;
		this.nextExpertOpportunity = now + (counter ? 5 : 12);
		const plans = this.expertCombatPlans();
		const existing = plans[0];
		if (plans.length > 1 || existing && (!existing.expertAuthorityOwned || existing.expertLaunchAuthorized ||
		    existing.type !== AttackPlan.TYPE_DEFAULT || existing.state !== AttackPlan.STATE_UNEXECUTED))
			return false;
		const enemy = existing?.targetPlayer ?? (counter ? reply.enemy : this.expertCombatTargetPlayer(gameState));
		const data = gameState.sharedScript.playersData[enemy];
		if (!data || data.state === "defeated" || !gameState.isPlayerEnemy(enemy) || !(data.popCount > 0))
			return false;
		const ratio = gameState.getPopulation() / data.popCount;
		const won = counter && enemy === reply.enemy && reply.peak - data.popCount >= 20;
		const minimum = ratio >= 2 ? 40 : ratio >= 1.6 ? 50 : won && ratio >= 1.35 ? 60 : 0;
		if (!minimum) return false;
		const origin = cc.position();
		const access = getLandAccess(gameState, cc);
		const targets = Array.from(gameState.getEnemyStructures(enemy).values()).filter(e =>
			e.position() && e.hasClass("CivCentre") && getLandAccess(gameState, e) === access);
		targets.sort((a,b) => SquareVectorDistance(a.position(), origin) - SquareVectorDistance(b.position(), origin));
		if (!targets.length) return false;
		const veterans = new Set(counter ? reply.ids : []);
		const pool = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			const id = ent.getMetadata(PlayerID, "plan");
			if (id !== undefined && id !== -1 || !ent.position() || ent.healthLevel() < 0.75 ||
			    !ent.hasClass("Infantry") || !(ent.hasClass("CitizenSoldier") || ent.hasClass("Champion")) ||
			    !ent.attackTypes()?.length || getLandAccess(gameState, ent) !== access ||
			    SquareVectorDistance(ent.position(), origin) > 210 * 210 ||
			    [TASK_KEY, EXPERT_DEFENSE, "transport", "transporter", "garrisonHolder", "PartOfArmy",
			     "expertCombatRetreatUntil", "expertWoundedReturnUntil"].some(k => ent.getMetadata(PlayerID, k) !== undefined))
				continue;
			pool.push(ent);
		}
		// Retain a real, healthy home reserve even after a rout.
		const force = existing ? Array.from(existing.unitCollection.values()) : [];
		if (pool.length < 12 || force.length + pool.length - 12 < minimum ||
		    force.some(e => !e.position() || e.healthLevel() < 0.75 || getLandAccess(gameState, e) !== access ||
		        e.getMetadata(PlayerID, TASK_KEY) !== undefined || e.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined))
			return false;
		pool.sort((a,b) => Number(veterans.has(b.id())) - Number(veterans.has(a.id())) ||
			b.healthLevel() - a.healthLevel() || a.id() - b.id());
		const extra = pool.slice(0, Math.min(pool.length - 12, Math.max(0, 100 - force.length)));
		force.push(...extra);
		const melee = force.filter(e => e.hasClass("Melee")).length;
		if (melee < Math.ceil(force.length * 0.25)) return false;
		const probe = { type: AttackPlan.TYPE_DEFAULT, name: existing?.name ?? -1, targetPlayer: enemy,
			target: targets[0], targetPos: targets[0].position(), position: origin, rallyPoint: origin, unitCollection: force };
		const gate = manager.expertP1TimingWindowDecision(gameState, probe);
		const strength = unit => this.combatStrength(unit) * Math.sqrt(unit.healthLevel());
		const power = force.reduce((sum,e) => sum + strength(e), 0);
		let opposition = 0;
		for (const ent of gameState.getEnemyUnits(enemy).values())
			if (ent.position() && this.isCombatUnit(ent) && !ent.hasClass("Animal"))
				opposition += strength(ent);
		const ready = gate.launch && power > 0 && power >= 1.25 * opposition &&
			gate.attackers >= minimum && gate.attackers >= 1.2 * gate.knownEnemyCombat &&
			getLandAccess(gameState, probe.target) === access &&
			(gate.staticDefenses <= 2 || this.expertBuildingSiegeStatus(gameState).existing > 0);
		aiWarn("[EXPERT-OPPORTUNITY] t=" + Math.round(now) + " enemy=" + enemy + " pop=" +
			gameState.getPopulation() + "/" + data.popCount + " force=" + force.length + " known=" +
			gate.knownEnemyCombat + " power=" + Math.round(power) + "/" + Math.round(opposition) + " decision=" + (ready ? "launch" : "hold") + " check=" + gate.reason);
		if (!ready) return false;
		const reason = won ? "counterattack" : "dominance";
		const plan = existing || this.createExpertCombatPlan(gameState, AttackPlan.TYPE_DEFAULT, reason);
		if (!plan) return false;
		plan.targetPlayer = enemy;
		plan.target = probe.target;
		plan.targetPos = probe.targetPos;
		plan.path = undefined;
		for (const ent of extra) this.expertAttachEntityToPlan(plan, ent);
		if (this.expertAuthorizeCombatLaunch(gameState, plan, reason))
		{
			this.expertCounterWindow = undefined;
			this.nextExpertOpportunity = now + 45;
			return true;
		}
		return false;
	}

	// A departing army is a single commitment. If ordinary home troops
	// cannot handle the threat, end its march before giving defensive orders.
	interceptExpertMarch(gameState, cc, threat, local)
	{
		const free = local.filter(ent => !(ent.getMetadata(PlayerID, "plan") >= 0));
		if (free.length >= threat.count * 1.25 &&
		    free.reduce((n,e) => n + this.combatStrength(e), 0) >= threat.strength * 1.35)
			return;
		const manager = this.HQ.attackManager;
		const redirected = [];
		for (const plan of this.expertCombatPlans())
		{
			if (!plan.expertAuthorityOwned || plan.type === AttackPlan.TYPE_RUSH && !plan.expertLaunchAuthorized) continue;
			const started = plan.isStarted();
			if (started && plan.state !== "walking") continue;
			const members = Array.from(plan.unitCollection.values());
			const close = members.filter(e => e.position() && SquareVectorDistance(e.position(), cc.position()) <= 125 * 125);
			if (!close.length || close.length < members.length * 0.65 ||
			    threat.count < Math.min(12, Math.ceil(members.length / 4)) && !threat.siegeCount) continue;
			const list = (started ? manager.startedAttacks : manager.upcomingAttacks)[plan.type];
			const index = list.indexOf(plan);
			if (index < 0) continue;
			plan.Abort(gameState);
			list.splice(index, 1);
			redirected.push(...close.map(e => e.id()));
			aiWarn("[EXPERT-INTERCEPT] plan=" + plan.name + " redirected=" + close.length + " threat=" + threat.count);
		}
		return redirected;
	}

	expertEnsureCombatPlan(gameState)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager || this.expertCombatPlans().length)
			return undefined;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		const phase = gameState.currentPhase ? gameState.currentPhase() : 1;
		const barracks = this.builtByClass(gameState, "Barracks").length;
		if (!barracks && this.HQ.hasPotentialBase && this.HQ.hasPotentialBase())
			return undefined;
		if (phase === 1 && Number(doctrine.rushes) > 0 && manager.rushNumber < Number(doctrine.rushes) &&
		    now >= Math.max(0, Number(doctrine.soldierTrainingStartTime) || 0) && barracks >= 1)
		{
			if (!(doctrine.id === "late_p1_rush" && gameState.getPlayerCiv() === "athen" && manager.expertLateP1UnupgradedCancelled &&
			      !(gameState.isResearched && gameState.isResearched("citystate/city_state_attack_melee_01"))))
				return this.createExpertCombatPlan(gameState, AttackPlan.TYPE_RUSH, doctrine.id);
		}

		const finishing = this.finishingState(gameState);
		const reserve = manager.expertReserveCombatCount ? manager.expertReserveCombatCount(gameState) : 0;
		// P3 Boom normally refuses a P2 timing attack, but a genuinely broken opponent is
		// an opportunity override: finish the game instead of role-playing the build order.
		if (doctrine.id === "p3_boom_all_in" && phase < 3 && !finishing.active)
			return undefined;

		// IT14.77: an UNEXECUTED AttackPlan owns its assigned CitizenSoldiers. Creating the
		// P3 plan as soon as City was reached made 70-90 useful soldiers stand in an
		// assembly plan for minutes while waiting for tech/hero/siege. Keep them economically
		// productive until the package is actually close enough to launch this same update.
		if (doctrine.id === "p3_boom_all_in" && phase >= 3 && !finishing.active)
		{
			const operating = this.effectiveOperatingPopulationCap(gameState);
			const pop = gameState.getPopulation();
			const siege = this.expertBuildingSiegeStatus(gameState);
			const tech = this.expertRelevantMilitaryTechStatus(gameState);
			const heroReady = this.p3BoomIphicratesReady(gameState);
			const minimumArmy = Math.max(70, Number(policy.expertP3BoomAllInMinimumArmy) || 90);
			const homeReserve = Math.max(4, Number(policy.expertP3BoomAllInHomeReserve) || 6);
			const reserveReady = reserve >= minimumArmy + homeReserve;
			const siegeTarget = Math.max(2, Number(policy.expertP3BoomSiegeTarget) || 2);
			const siegeReady = siege.total >= siegeTarget;
			const oneSiegeReady = siege.total >= Math.max(1, Number(policy.expertP3BoomMinimumLaunchSiege) || 1);
			const popReady = pop >= operating - Math.max(0, Number(policy.expertP3BoomAllInPopulationSlack) || 5);
			const enemyPop = this.lowestEnemyPopulation(gameState);
			const maxPopOvermatch = pop >= operating && oneSiegeReady && reserveReady &&
				Number.isFinite(enemyPop) && enemyPop <= Math.max(Number(policy.expertP3BoomMaxPopOvermatchEnemyPopulation) || 60,
					pop * (Number(policy.expertP3BoomMaxPopOvermatchRatio) || 0.65));
			const maxPopPackageReady = pop >= operating && oneSiegeReady && reserveReady && heroReady && tech.complete;
			const completedTechs = this.expertObservedTechCount(gameState, this.expertObservedP2MilitaryTechs).completed;
			const advantageReady = now >= (Number(policy.expertP3BoomAdvantageLaunchTime) || 780) && oneSiegeReady &&
				reserve >= Math.max(70, Number(policy.expertP3BoomAdvantageMinimumArmy) || 84) + homeReserve &&
				completedTechs >= Math.max(1, Number(policy.expertP3BoomAdvantageRequiredCompletedTechs) || 2) &&
				Number.isFinite(enemyPop) && enemyPop <= pop * (Number(policy.expertP3BoomAdvantageEnemyPopulationRatio) || 0.75);
			const heroFailures = Number(this.placementFailureCounts["prytaneion:athens_p3_heroes"] || 0);
			const hardDeadline = now >= (Number(policy.expertP3BoomHardLaunchTime) || 1080);
			const absoluteDeadline = now >= (Number(policy.expertP3BoomAbsoluteLaunchTime) || 1200);
			const heroFailureWaive = heroFailures >= (Number(policy.expertP3BoomHeroPlacementFailureWaive) || 3);
			const normalReady = reserveReady && siegeReady && heroReady && popReady && tech.complete;
			const hardReady = reserveReady && siegeReady && hardDeadline && pop >= operating - 15 &&
				(heroReady || heroFailureWaive || absoluteDeadline);
			const absoluteReady = reserveReady && oneSiegeReady && absoluteDeadline && pop >= operating - 20;
			// IT14.85: two engines remain the preferred package, but the second ram may never
			// become a circular veto at 180/180. If the opponent is already badly outmatched,
			// or the full hero+tech package is otherwise ready, one real siege engine is enough
			// to create the finishing plan and free population through combat.
			if (!normalReady && !hardReady && !absoluteReady && !maxPopOvermatch && !maxPopPackageReady && !advantageReady &&
			    !this.canBreakSiegeLock(gameState, siege, reserve - homeReserve))
				return undefined;
		}
		const phase2Researching = phase === 1 && gameState.getPhaseName && gameState.isResearching && gameState.isResearching(gameState.getPhaseName(2));
		const p1ReserveReady = phase === 1 && now >= (Number(policy.expertP1ReserveAttackMinimumTime) || 360) &&
			reserve >= (Number(policy.expertP1ReserveAttackMinimumArmy) || 45);
		if (now < (Number(manager.expertReboomUntil) || -99999))
		{
			const finishOverride = finishing.active && reserve >=
				Math.max(8, Number(policy.expertFinishingRecoveryOverrideMinimumReserve) || 24);
			if (!finishOverride)
				return undefined;
			manager.expertReboomUntil = now;
			manager.expertRushRecoveryUntil = Math.min(Number(manager.expertRushRecoveryUntil) || now, now);
			manager.expertRushRecoveryMode = false;
			manager.expertReboomNeedsRelaunch = false;
			aiWarn("[EXPERT-FINISH] cancel-reboom enemyPop=" + finishing.enemyPopulation +
				" reserve=" + reserve + " reason=kill-window");
		}
		if ((phase >= 2 || phase2Researching || p1ReserveReady) && barracks >= 1)
			return this.createExpertCombatPlan(gameState, AttackPlan.TYPE_DEFAULT,
				doctrine.id === "p3_boom_all_in" ? "p3-max-tech-all-in" :
				p1ReserveReady ? "p1-reserve" : phase2Researching ? "town-researching" : "p2-primary");
		return undefined;
	}

	expertCombatTrainingOwner(gameState)
	{
		const started = this.expertCombatPlans(true).filter(plan => plan && plan.expertAuthorityOwned);
		if (started.length)
		{
			const primary = started.sort((a, b) => (b.unitCollection ? b.unitCollection.length : 0) - (a.unitCollection ? a.unitCollection.length : 0))[0];
			// IT15.3 P1 pressure doctrine: after the rush launches, fresh citizen-soldiers
			// work the home economy instead of trickling 1-3 at a time across the map.
			// Wounded-replacement logic may still send a deliberate batch when the field
			// army actually needs replacements; otherwise a failed push leaves us ahead
			// economically for the retreat/boom/tech transition.
			if (primary.type === AttackPlan.TYPE_RUSH)
				return undefined;
			return primary;
		}
		// IT15.8.35: once launch is authorized, stop tagging new trainees for that
		// upcoming plan.  Otherwise every new queued unit renews the preparation wait.
		const upcoming = this.expertCombatPlans(false).filter(plan => plan && plan.expertAuthorityOwned &&
			!plan.expertLaunchAuthorized);
		return upcoming.length ? upcoming[0] : undefined;
	}

	expertCombatOwnershipMetadata(gameState, fallbackOwner = "reserve")
	{
		const plan = this.expertCombatTrainingOwner(gameState);
		return plan ? { "plan": plan.name, "expertCombatOwner": "plan:" + plan.name, "expertCombatOwnerPlan": plan.name } :
			{ "plan": -1, "expertCombatOwner": fallbackOwner, "expertCombatOwnerPlan": -1 };
	}

	expertAttachEntityToPlan(plan, ent)
	{
		if (!plan || !ent || !ent.getMetadata || !ent.setMetadata)
			return false;
		ent.setMetadata(PlayerID, "plan", plan.name);
		ent.setMetadata(PlayerID, "expertCombatOwner", "plan:" + plan.name);
		ent.setMetadata(PlayerID, "expertCombatOwnerPlan", plan.name);
		if (plan.unitCollection && plan.unitCollection.updateEnt)
			plan.unitCollection.updateEnt(ent);
		for (const cat in plan.unit || {})
			if (plan.unit[cat] && plan.unit[cat].updateEnt)
				plan.unit[cat].updateEnt(ent);
		return true;
	}

	expertP2AttackArmyTarget(gameState, targetPlayer = undefined)
	{
		const policy = mergePolicy();
		const manager = this.HQ && this.HQ.attackManager;
		const level = manager && (targetPlayer === undefined || manager.expertP2EscalationTargetPlayer === targetPlayer) ?
			Math.max(0, Math.min(3, Number(manager.expertP2EscalationLevel) || 0)) : 0;
		let target = Math.max(60, Number(policy.expertP2OpportunityNoTechArmy) || 60);
		if (level >= 1)
			target = Math.max(target, Number(policy.expertP2EscalationFirstArmyTarget) || 75);
		if (level >= 2)
			target = Math.max(target, Number(policy.expertP2EscalationSecondArmyTarget) || 90);
		if (level >= 3)
			target = Math.max(target, Number(policy.expertP2EscalationMaximumArmyTarget) || 94);

		let enemyPop = this.lowestEnemyPopulation(gameState);
		if (targetPlayer !== undefined && gameState.sharedScript && gameState.sharedScript.playersData)
		{
			const pdata = gameState.sharedScript.playersData[targetPlayer];
			if (pdata && pdata.state !== "defeated")
				enemyPop = Math.max(0, Number(pdata.popCount) || 0);
		}
		if (Number.isFinite(enemyPop) && enemyPop >= (Number(policy.expertP2StrongEnemyPopulation) || 150))
			target = Math.max(target, Number(policy.expertP2StrongEnemyArmyTarget) || 80);
		else if (Number.isFinite(enemyPop) && enemyPop >= (Number(policy.expertP2HealthyEnemyPopulation) || 120))
			target = Math.max(target, Number(policy.expertP2HealthyEnemyArmyTarget) || 70);

		// Preserve the live civilian target, a 12-soldier home screen, and room for siege inside
		// the 180 operating cap. Escalation may use nearly everything else, never more.
		const operating = this.effectiveOperatingPopulationCap(gameState);
		const civilianCap = Math.max(0, this.currentCivilianCap(gameState));
		const maximum = Math.max(60, operating - civilianCap - 12 -
			Math.max(0, Number(policy.expertSiegeReplacementPopulationReserve) || 4));
		return Math.max(60, Math.min(target, maximum));
	}

	expertAssignReserveToPlan(gameState, plan)
	{
		if (!plan || !plan.expertAuthorityOwned || plan.state !== AttackPlan.STATE_UNEXECUTED || plan.expertLaunchAuthorized)
			return 0;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const policy = mergePolicy();
		const phase = gameState.currentPhase ? gameState.currentPhase() : 1;
		const target = plan.type === AttackPlan.TYPE_RUSH ? Math.max(12, Number(doctrine.rushSize) || 20) :
			doctrine.id === "p3_boom_all_in" ? Math.max(80, Math.min(
				Number(policy.expertP3BoomAllInAssignmentTarget) || 100, this.effectiveOperatingPopulationCap(gameState) - 75)) :
			phase === 1 ? Math.max(45, Number(policy.expertP1ReserveAttackMinimumArmy) || 45) :
			this.expertP2AttackArmyTarget(gameState, plan.targetPlayer);
		if (plan.unitCollection && plan.unitCollection.length >= target)
			return 0;
		const homeReserve = plan.type === AttackPlan.TYPE_RUSH ? 8 :
			doctrine.id === "p3_boom_all_in" ? Math.max(4, Number(policy.expertP3BoomAllInHomeReserve) || 6) : 12;
		const candidates = [];
		let totalUnowned = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.position || !ent.position() || !ent.getMetadata || !ent.setMetadata ||
			    hasClass(ent, "Support") || isExpertBuildingSiegeEntity(ent) || hasClass(ent, "Animal") ||
			    !(hasClass(ent, "CitizenSoldier") || hasClass(ent, "Champion")))
				continue;
			const assigned = ent.getMetadata(PlayerID, "plan");
			if (assigned !== undefined && assigned !== -1)
				continue;
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, "garrisonHolder") !== undefined ||
			    ent.getMetadata(PlayerID, "expertWoundedReturnUntil") !== undefined || ent.getMetadata(PlayerID, "expertCombatRetreatUntil") !== undefined ||
			    ent.getMetadata(PlayerID, "expertDecisionTraining") === "hunt_cavalry")
				continue;
			++totalUnowned;
			candidates.push(ent);
		}
		const canClaim = Math.max(0, totalUnowned - homeReserve);
		let need = Math.max(0, Math.min(target - (plan.unitCollection ? plan.unitCollection.length : 0), canClaim));
		if (!need)
			return 0;
		candidates.sort((a, b) => (hasClass(b, "Champion") ? 1 : 0) - (hasClass(a, "Champion") ? 1 : 0) ||
			((b.healthLevel && b.healthLevel()) || 1) - ((a.healthLevel && a.healthLevel()) || 1) || a.id() - b.id());
		let added = 0;
		for (const ent of candidates)
		{
			if (added >= need)
				break;
			if (this.expertAttachEntityToPlan(plan, ent))
				++added;
		}
		if (added)
			aiWarn("[EXPERT-AUTH] assign plan=" + plan.name + " added=" + added + " army=" + plan.unitCollection.length +
				" target=" + target + " homeReserve=" + homeReserve);
		return added;
	}

	expertActivatePreownedMilitary(gameState)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager)
			return;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata)
				continue;
			if (ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
			    ent.getMetadata(PlayerID, "expertWoundedReturnUntil") !== undefined ||
			    ent.getMetadata(PlayerID, "expertCombatRetreatUntil") !== undefined)
				continue;
			const owner = Number(ent.getMetadata(PlayerID, "expertCombatOwnerPlan"));
			if (!Number.isFinite(owner) || owner < 0)
				continue;
			const plan = manager.getPlan && manager.getPlan(owner);
			if (!plan)
			{
				ent.setMetadata(PlayerID, "plan", -1);
				ent.setMetadata(PlayerID, "expertCombatOwner", "reserve");
				ent.setMetadata(PlayerID, "expertCombatOwnerPlan", -1);
				continue;
			}
			// HQ clears a late trainee's plan when the army has already left.
			// Drop the old ownership tag too, or it rejoins on its own.
			if (ent.getMetadata(PlayerID, "plan") === -1 && hasClass(ent, "CitizenSoldier") &&
			    (ent.getMetadata(PlayerID, "expertDecisionTraining") === "soldier" ||
			     ent.getMetadata(PlayerID, "expertDecisionSpecial") === "combat-refill"))
			{
				ent.setMetadata(PlayerID, "expertCombatOwner", "reserve");
				ent.setMetadata(PlayerID, "expertCombatOwnerPlan", -1);
				ent.setMetadata(PlayerID, "role", Worker.ROLE_WORKER);
				continue;
			}
			if (Number(ent.getMetadata(PlayerID, "plan")) !== Number(plan.name))
				this.expertAttachEntityToPlan(plan, ent);
			const activated = Number(ent.getMetadata(PlayerID, "expertCombatActivatedPlan"));
			if ((plan.isStarted && plan.isStarted() || hasClass(ent, "Champion") || isExpertBuildingSiegeEntity(ent)) &&
			    activated !== Number(plan.name) && plan.activateExpertOwnedUnit)
				plan.activateExpertOwnedUnit(gameState, ent);
		}
	}

	expertCancelAuthorityPlan(gameState, plan, reason)
	{
		const manager = this.HQ && this.HQ.attackManager;
		if (!manager || !plan)
			return false;
		plan.expertAuthorityState = "CANCELLED";
		plan.Abort(gameState);
		const list = manager.upcomingAttacks[plan.type] || [];
		const index = list.indexOf(plan);
		if (index >= 0)
			list.splice(index, 1);
		if (plan.type === AttackPlan.TYPE_RUSH)
		{
			manager.expertRushRecoveryMode = true;
			manager.expertRushRecoveryUntil = Math.max(Number(manager.expertRushRecoveryUntil) || -99999,
				(Number(gameState.ai.elapsedTime) || 0) + 45);
		}
		aiWarn("[EXPERT-AUTH] cancel plan=" + plan.name + " reason=" + reason);
		return true;
	}

	expertAuthorizeCombatLaunch(gameState, plan, reason)
	{
		if (!plan || !plan.expertAuthorityOwned || plan.state !== AttackPlan.STATE_UNEXECUTED || plan.expertLaunchAuthorized)
			return false;
		if (!plan.authorizeExpertLaunch || !plan.authorizeExpertLaunch(reason))
			return false;
		plan.expertLaunchAuthorizedAt = Number(gameState.ai.elapsedTime) || 0;
		aiWarn("[EXPERT-AUTH] LAUNCH-AUTHORIZED plan=" + plan.name + " type=" + plan.type +
			" army=" + (plan.unitCollection ? plan.unitCollection.length : 0) + " reason=" + reason);
		return true;
	}

	expertLogLaunchBlock(gameState, plan, blocker, detail = "")
	{
		if (!plan || !plan.unitCollection || plan.unitCollection.length < 40)
			return;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const key = String(plan.name);
		const previous = this.expertLaunchBlockDiagnostics[key];
		if (previous && previous.blocker === blocker && now - previous.at < 32)
			return;
		const overmatch = plan.expertOvermatchCaptureStatus &&
			plan.expertOvermatchCaptureStatus(gameState);
		const safety = overmatch ?
			" overmatch=" + overmatch.blocker + " inf=" + (overmatch.infantry ?? "?") +
			" melee=" + (overmatch.melee ?? "?") + " enemy=" + (overmatch.enemyPop ?? "?") +
			" ccDef=" + (overmatch.defenders ?? "?") + "/" + (overmatch.defenderLimit ?? "?") +
			" garrison=" + (overmatch.garrison ?? "?") + "/" + (overmatch.garrisonLimit ?? "?") +
			" firing=" + (overmatch.firing ?? "?") + "/3" : "";
		// Report gate changes promptly; suppress repeated per-tick logging.
		this.expertLaunchBlockDiagnostics[key] = { blocker, at: now };
		aiWarn("[EXPERT-LAUNCH-BLOCK] t=" + Math.round(now) + " plan=" + plan.name +
			" phase=" + (gameState.currentPhase ? gameState.currentPhase() : "?") +
			" army=" + plan.unitCollection.length + " block=" + blocker +
			(detail ? " " + detail : "") + safety);
	}

	expertEvaluateCombatLaunch(gameState, plan)
	{
		if (!plan || plan.state !== AttackPlan.STATE_UNEXECUTED || plan.expertLaunchAuthorized)
			return;
		const defense = this.expertDefenseState;
		if (defense?.active && (defense.outmatched || defense.defenderStrength < 1.15 * defense.foeStrength ||
		    defense.stage === "assemble" && defense.assemblyFraction < 0.65))
		{
			this.expertLogLaunchBlock(gameState, plan, "home-defense", "incoming=" + defense.foeCount);
			return;
		}
		const manager = this.HQ.attackManager;
		const policy = mergePolicy();
		const phase = gameState.currentPhase ? gameState.currentPhase() : 1;
		const army = plan.unitCollection ? plan.unitCollection.length : 0;
		if (plan.type === AttackPlan.TYPE_RUSH)
		{
			const decision = manager.expertP1RushLaunchDecision ? manager.expertP1RushLaunchDecision(gameState, plan) : { launch: false };
			if (decision.cancel)
				this.expertCancelAuthorityPlan(gameState, plan, decision.reason || "rush-cancel");
			else if (decision.launch)
				this.expertAuthorizeCombatLaunch(gameState, plan, "rush:" + (decision.reason || "advantage"));
			else
				this.expertLogLaunchBlock(gameState, plan, "rush-timing", "reason=" + (decision.reason || "waiting"));
			return;
		}
		// A clear local overmatch is an opportunity to end the game. Do not make a
		// nearly full infantry army wait at home for City Phase or another ram.
		if (!(this.expertDefenseState && this.expertDefenseState.active) && phase >= 2 && army >= 70 && plan.expertOvermatchCaptureReady &&
		    plan.expertOvermatchCaptureReady(gameState))
		{
			if (this.expertAuthorizeCombatLaunch(gameState, plan, "infantry-overmatch"))
			{
				plan.expertInfantryOvermatch = true;
				aiWarn("[EXPERT-OVERMATCH] launch plan=" + plan.name + " infantry=" + army +
					" enemyPop=" + this.lowestEnemyPopulation(gameState));
			}
			return;
		}

		if (phase === 1)
		{
			if (army < (Number(policy.expertP1ReserveAttackMinimumArmy) || 45))
			{
				this.expertLogLaunchBlock(gameState, plan, "p1-army", "required=" + (Number(policy.expertP1ReserveAttackMinimumArmy) || 45));
				return;
			}
			const decision = manager.expertP1TimingWindowDecision ? manager.expertP1TimingWindowDecision(gameState, plan) : { launch: false };
			if (decision.launch)
				this.expertAuthorizeCombatLaunch(gameState, plan, "p1-reserve:" + (decision.reason || "advantage"));
			else
				this.expertLogLaunchBlock(gameState, plan, "p1-timing", "reason=" + (decision.reason || "waiting") +
					" attackers=" + (decision.attackers ?? "?") + " defenders=" + (decision.defenders ?? "?") +
					" reinforcements=" + (decision.nearbyReinforcements ?? "?") +
					" static=" + (decision.staticDefenses ?? "?") + " enemyCombat=" + (decision.knownEnemyCombat ?? "?"));
			return;
		}

		const finishing = this.finishingState(gameState);
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (doctrine.id === "p3_boom_all_in")
		{
			// Opportunity override: if the opponent is already strategically broken, the
			// boom doctrine does not wait for City/Iphicrates/max-tech theater. End the game.
			if (finishing.active && army >= Math.max(8, Number(policy.expertFinishingMinimumArmy) || 36))
			{
				this.expertAuthorizeCombatLaunch(gameState, plan, "p3-opportunity-finish");
				return;
			}
			if (phase < 3)
			{
				this.expertLogLaunchBlock(gameState, plan, "p3-phase", "required=city");
				return;
			}
			const operating = this.effectiveOperatingPopulationCap(gameState);
			const pop = gameState.getPopulation();
			const popReady = pop >= operating - Math.max(0, Number(policy.expertP3BoomAllInPopulationSlack) || 5);
			const siege = this.expertBuildingSiegeStatus(gameState);
			const tech = this.expertRelevantMilitaryTechStatus(gameState);
			const heroReady = this.p3BoomIphicratesReady(gameState);
			if (this.canBreakSiegeLock(gameState, siege, army, plan))
			{
				if (this.expertAuthorizeCombatLaunch(gameState, plan, "p3-siege-lock-relief"))
					this.expertFullSince = undefined;
				return;
			}
			const armyReady = army >= Math.max(70, Number(policy.expertP3BoomAllInMinimumArmy) || 90);
			const siegeTarget = Math.max(2, Number(policy.expertP3BoomSiegeTarget) || 2);
			const siegeReady = siege.total >= siegeTarget;
			const oneSiegeReady = siege.total >= Math.max(1, Number(policy.expertP3BoomMinimumLaunchSiege) || 1);
			const elapsed = Number(gameState.ai.elapsedTime) || 0;
			const enemyPop = this.lowestEnemyPopulation(gameState);
			const maxPopOvermatch = pop >= operating && oneSiegeReady && armyReady && Number.isFinite(enemyPop) &&
				enemyPop <= Math.max(Number(policy.expertP3BoomMaxPopOvermatchEnemyPopulation) || 60,
					pop * (Number(policy.expertP3BoomMaxPopOvermatchRatio) || 0.65));
			const maxPopPackageReady = pop >= operating && oneSiegeReady && armyReady && heroReady && tech.complete;
			const completedTechs = this.expertObservedTechCount(gameState, this.expertObservedP2MilitaryTechs).completed;
			const advantageReady = elapsed >= (Number(policy.expertP3BoomAdvantageLaunchTime) || 780) && oneSiegeReady &&
				army >= Math.max(70, Number(policy.expertP3BoomAdvantageMinimumArmy) || 84) &&
				completedTechs >= Math.max(1, Number(policy.expertP3BoomAdvantageRequiredCompletedTechs) || 2) &&
				Number.isFinite(enemyPop) && enemyPop <= pop * (Number(policy.expertP3BoomAdvantageEnemyPopulationRatio) || 0.75);
			const heroFailures = Number(this.placementFailureCounts["prytaneion:athens_p3_heroes"] || 0);
			const hardDeadline = elapsed >= (Number(policy.expertP3BoomHardLaunchTime) || 1080);
			const absoluteDeadline = elapsed >= (Number(policy.expertP3BoomAbsoluteLaunchTime) || 1200);
			const heroFailureWaive = heroFailures >= (Number(policy.expertP3BoomHeroPlacementFailureWaive) || 3);
			const hardHeroGate = heroReady || (hardDeadline && heroFailureWaive) || absoluteDeadline;
			const hardLaunch = hardDeadline && pop >= operating - 15 && armyReady && siegeReady && hardHeroGate;
			const absoluteLaunch = absoluteDeadline && pop >= operating - 20 && armyReady && oneSiegeReady;
			const normalLaunch = heroReady && popReady && tech.complete;
			const maxPopEscape = maxPopOvermatch || maxPopPackageReady;
			if ((armyReady && ((siegeReady && (normalLaunch || hardLaunch)) || absoluteLaunch || maxPopEscape)) || advantageReady)
			{
				const heroWaived = !heroReady && (hardLaunch || absoluteLaunch || maxPopOvermatch);
				aiWarn("[EXPERT-P3-ALL-IN] ready pop=" + pop + "/" + operating + " army=" + army +
					" siege=" + siege.total + "/" + siegeTarget + " techAvail=" + tech.available + " techBusy=" + tech.researching +
					" iphicrates=" + heroReady + (heroWaived ? " hero-waived=1 failures=" + heroFailures : "") +
					(maxPopEscape && !siegeReady ? " maxpop-one-siege=1 enemyPop=" + enemyPop : "") +
					((hardLaunch || absoluteLaunch) && !tech.complete ? " hard-deadline=1" : "") +
					(absoluteLaunch ? " absolute-deadline=1" : ""));
				this.expertAuthorizeCombatLaunch(gameState, plan,
					advantageReady ? "p3-advantage-conversion" : maxPopEscape && !siegeReady ? "p3-maxpop-one-siege" : "p3-max-tech-all-in");
			}
			else
				this.expertLogLaunchBlock(gameState, plan, "p3-package", "pop=" + pop + "/" + operating +
					" siege=" + siege.total + "/" + siegeTarget + " tech=" + tech.complete +
					" hero=" + heroReady + " armyReady=" + armyReady);
			return;
		}
		if (finishing.active && army >= Math.max(8, Number(policy.expertFinishingMinimumArmy) || 36))
		{
			this.expertAuthorizeCombatLaunch(gameState, plan, "finish");
			return;
		}
		const adaptiveTarget = this.expertP2AttackArmyTarget(gameState, plan.targetPlayer);
		if (army < adaptiveTarget)
		{
			this.expertLogLaunchBlock(gameState, plan, "p2-army", "required=" + adaptiveTarget);
			return;
		}
		const escalation = manager.expertP2EscalationTargetPlayer === plan.targetPlayer ?
			Math.max(0, Number(manager.expertP2EscalationLevel) || 0) : 0;
		// An escalated City-phase follow-up with a real Arsenal waits for its real
		// engine(s), not merely a queued TrainingPlan. If Arsenal placement is impossible
		// the larger army remains free to launch; this gate cannot create a placement deadlock.
		if (phase >= 3 && escalation > 0 && this.builtByClass(gameState, "Arsenal").length)
		{
			const desiredSiege = escalation >= 2 ? Math.max(2, Number(policy.expertP2EscalationSecondSiegeTarget) || 2) :
				Math.max(1, Number(policy.expertP2EscalationFirstSiegeTarget) || 1);
			const siege = this.expertBuildingSiegeStatus(gameState);
			if (siege.existing < desiredSiege)
			{
				this.expertLogLaunchBlock(gameState, plan, "p2-siege", "built=" + siege.existing + "/" + desiredSiege);
				return;
			}
		}
		const tech = manager.getExpertP2AttackTechGate ? manager.getExpertP2AttackTechGate(gameState) : { ready: true, active: 0, completed: 0 };
		const minimum = Math.max(adaptiveTarget, Number(policy.expertP2OpportunityMinimumArmy) || 45);
		const activeEnough = (Number(tech.active) || Number(tech.completed) || 0) >= (Number(policy.expertP2OpportunityMinimumActiveTechs) || 1);
		const packageReady = !!tech.ready && army >= minimum;
		const opportunityReady = army >= minimum && activeEnough;
		if (!packageReady && !opportunityReady)
		{
			this.expertLogLaunchBlock(gameState, plan, "p2-tech", "ready=" + tech.ready + " active=" + tech.active +
				" completed=" + tech.completed + " needed=" + (Number(policy.expertP2OpportunityMinimumActiveTechs) || 1));
			return;
		}
		const decision = manager.expertP1TimingWindowDecision ? manager.expertP1TimingWindowDecision(gameState, plan) : { launch: false };
		if (decision.launch)
			this.expertAuthorizeCombatLaunch(gameState, plan, (packageReady ? "p2-package:" : "p2-opportunity:") + (decision.reason || "advantage"));
		else
			this.expertLogLaunchBlock(gameState, plan, "p2-timing", "reason=" + (decision.reason || "waiting") +
				" attackers=" + (decision.attackers ?? "?") + " defenders=" + (decision.defenders ?? "?") +
				" reinforcements=" + (decision.nearbyReinforcements ?? "?") +
				" static=" + (decision.staticDefenses ?? "?") + " enemyCombat=" + (decision.knownEnemyCombat ?? "?"));
	}

	updateExpertCombatAuthority(gameState)
	{
		if (!this.isExpertControlActive(gameState) || !this.HQ.attackManager)
			return;
		this.expertAdoptExistingCombatPlans(gameState);
		if (!this.expertDefenseState?.intercepted)
			this.expertEnsureCombatPlan(gameState);
		for (const plan of this.expertCombatPlans(false))
			if (plan && plan.expertAuthorityOwned)
			{
				this.expertAssignReserveToPlan(gameState, plan);
				this.expertEvaluateCombatLaunch(gameState, plan);
			}
		// IT15.8.35 launch watchdog.  An authorized plan must advance into mechanical
		// completion immediately; log and re-arm it if another subsystem changed its
		// forced state.  The AttackManager remains the sole owner of array transitions.
		const now = Number(gameState.ai && gameState.ai.elapsedTime) || 0;
		for (const plan of this.expertCombatPlans(false))
		{
			if (!plan || !plan.expertAuthorityOwned || !plan.expertLaunchAuthorized ||
			    plan.state !== AttackPlan.STATE_UNEXECUTED)
				continue;
			const authorizedAt = Number(plan.expertLaunchAuthorizedAt);
			if (!Number.isFinite(authorizedAt))
				plan.expertLaunchAuthorizedAt = now;
			else if (now - authorizedAt >= 4 && now >= (Number(plan.expertLastLaunchWatchdogAt) || -99999) + 4)
			{
				plan.expertLastLaunchWatchdogAt = now;
				if (plan.emptyQueues)
					plan.emptyQueues();
				if (plan.forceStart)
					plan.forceStart();
				aiWarn("[EXPERT-AUTH-WATCHDOG] plan=" + plan.name + " state=" + plan.state +
					" army=" + (plan.unitCollection ? plan.unitCollection.length : 0) +
					" authorizedFor=" + Math.round(now - authorizedAt));
			}
		}
		// A nearly defeated opponent is still an opponent. When a finishing plan
		// shrinks, send a coherent reserve batch to that live plan instead of
		// leaving 80+ citizen-soldiers searching saturated gathering sites.
		const finish = this.finishingState(gameState);
		if (finish.active)
		{
			const live = this.expertCombatPlans(true).filter(plan => plan && plan.expertAuthorityOwned &&
				plan.targetPlayer === finish.targetPlayer && plan.unitCollection);
			live.sort((a, b) => b.unitCollection.length - a.unitCollection.length);
			const plan = live[0];
			if (plan && plan.unitCollection.length < 80)
			{
				const reserve = [];
				for (const ent of gameState.getOwnUnits().values())
					if (ent && entityPosition(ent) && ent.getMetadata &&
					    (hasClass(ent, "CitizenSoldier") || hasClass(ent, "Champion")) &&
					    !hasClass(ent, "Support") && !isExpertBuildingSiegeEntity(ent) &&
					    (ent.getMetadata(PlayerID, "plan") === undefined || ent.getMetadata(PlayerID, "plan") === -1) &&
					    ent.getMetadata(PlayerID, EXPERT_DEFENSE) === undefined &&
					    ent.getMetadata(PlayerID, "garrisonHolder") === undefined &&
					    ent.getMetadata(PlayerID, "expertCombatRetreatUntil") === undefined)
						reserve.push(ent);
				if (reserve.length >= 20)
				{
					reserve.sort((a, b) => a.id() - b.id());
					let added = 0;
					const cap = Math.min(reserve.length - 12, 80 - plan.unitCollection.length);
					for (const ent of this.HQ.attackManager.expertWaveGroup(gameState, plan, reserve, cap))
						if (plan.addExpertReinforcement(gameState, ent))
							++added;
					if (added)
							aiWarn("[EXPERT-FINISH] rallied reserve=" + added + " plan=" + plan.name +
								" army=" + plan.unitCollection.length + " enemyPop=" + finish.enemyPopulation);
				}
			}
		}
		this.expertActivatePreownedMilitary(gameState);
	}

	visibleEnemyCombatCount(gameState, player)
	{
		if (player === undefined || !gameState.getEnemyUnits)
			return 0;
		let count = 0;
		for (const ent of gameState.getEnemyUnits(player).values())
		{
			if (!ent || !entityPosition(ent) || hasClass(ent, "Support") && !hasClass(ent, "Soldier"))
				continue;
			if (hasClass(ent, "Soldier") || hasClass(ent, "Champion") || hasClass(ent, "Cavalry") ||
			    hasClass(ent, "Infantry") && ent.attackTypes && ent.attackTypes())
				++count;
		}
		return count;
	}

	expertRelevantMilitaryTechStatus(gameState)
	{
		let available = 0, researching = 0;
		const relevantName = /CitizenSoldier|Infantry|Soldier|Hoplite|Spearman|Javelineer/i;
		for (const [name, tech] of gameState.findAvailableTech ? gameState.findAvailableTech() || [] : [])
		{
			// IT14.88: Iphicratean Reforms is a deliberate armor-for-mobility tradeoff,
			// not a mandatory max-tech checkbox. A separate surplus rule may buy it.
			if (String(name) === "iphicrates_reforms")
				continue;
			const template = tech && tech._template;
			const mods = template && template.modifications;
			if (!mods || !mods.some(mod => mod && /^(Attack\/|Resistance\/Entity\/Damage|Health\/Max|UnitMotion\/)/.test(String(mod.value || ""))))
				continue;
			const affects = Array.isArray(template.affects) ? template.affects.join(" ") : String(template.affects || "");
			if (affects && !relevantName.test(affects))
				continue;
			++available;
			if (gameState.isResearching && gameState.isResearching(name))
				++researching;
		}
		// A currently-researching military plan can temporarily hide its next tier from
		// findAvailableTech(), so inspect Expert research lanes as well.
		for (const qName of ["expertMilitaryTech1", "expertMilitaryTech2", "expertMilitaryTech3", "expertAthensP1Melee", "expertHopliteTradition", "expertCapResearch"])
		{
			const queue = gameState.ai && gameState.ai.queues && gameState.ai.queues[qName];
			if (queue && queue.hasQueuedUnits && queue.hasQueuedUnits())
				++researching;
		}
		return { available, researching, complete: available === 0 && researching === 0 };
	}

	researchExpertAthenianIphicrateanReforms(gameState, queues)
	{
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() < 3 ||
		    gameState.getPlayerCiv() !== "athen" || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const techName = "iphicrates_reforms";
		if (gameState.isResearched && gameState.isResearched(techName))
			return true;
		if (gameState.isResearching && gameState.isResearching(techName))
			return true;

		// Never buy the optional armor-for-speed trade while core military tiers remain.
		// It may finish during an all-in, but it is never allowed to hold that all-in.
		if (!this.expertRelevantMilitaryTechStatus(gameState).complete)
			return false;
		const policy = mergePolicy();
		const enemyPop = this.lowestEnemyPopulation(gameState);
		if (Number.isFinite(enemyPop) && enemyPop <= (Number(policy.athensIphicrateanStopEnemyPopulation) || 40))
			return false;
		if (this.phaseWoodCrisis || this.woodIncomeStalled)
			return false;

		let infantry = 0, melee = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !hasClass(ent, "Infantry") || hasClass(ent, "Support") || hasClass(ent, "Animal"))
				continue;
			if (!hasClass(ent, "Soldier") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Champion"))
				continue;
			++infantry;
			if (hasClass(ent, "Melee"))
				++melee;
		}
		const share = infantry ? melee / infantry : 0;
		if (melee < (Number(policy.athensIphicrateanMinimumMeleeInfantry) || 20) ||
		    share < (Number(policy.athensIphicrateanMinimumMeleeShare) || 0.45))
			return false;

		const available = new Map(gameState.findAvailableTech ? gameState.findAvailableTech() || [] : []);
		const tech = available.get(techName);
		if (!tech || !tech._template)
			return false;
		const raw = tech._template.cost || {};
		const cost = {
			food: Math.max(0, Number(raw.food) || 0), wood: Math.max(0, Number(raw.wood) || 0),
			stone: Math.max(0, Number(raw.stone) || 0), metal: Math.max(0, Number(raw.metal) || 0)
		};
		const bank = gameState.getResources();
		if (bank.food < cost.food + (Number(policy.athensIphicrateanFoodReserve) || 900) ||
		    bank.wood < cost.wood + (Number(policy.athensIphicrateanWoodReserve) || 700) ||
		    bank.stone < cost.stone + (Number(policy.athensIphicrateanStoneReserve) || 0) ||
		    bank.metal < cost.metal + (Number(policy.athensIphicrateanMetalReserve) || 350))
			return false;

		const queueName = "expertAthensIphicrateanReforms";
		gameState.ai.queueManager.addQueue(queueName, 790);
		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits && queue.hasQueuedUnits())
			return !!queue;
		const plan = new ResearchPlan(gameState, techName, false);
		if (!plan)
			return false;
		plan.metadata = { "expertDecisionLayer": true, "expertMilitaryTech": "iphicratean-optional",
			"optionalAllInTech": true, "meleeShare": share };
		queue.addPlan(plan);
		gameState.ai.queueManager.changePriority(queueName, 790);
		aiWarn("[EXPERT-ATHENS] queued optional Iphicratean-Reforms melee=" + melee + "/" + infantry +
			" share=" + share.toFixed(2) + " bank=" + Math.round(bank.food) + "/" + Math.round(bank.wood) +
			"/" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
		return true;
	}

	p3BoomIphicratesReady(gameState)
	{
		if (gameState.getPlayerCiv() !== "athen")
			return true;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !hasClass(ent, "Hero") || !ent.templateName)
				continue;
			if (String(ent.templateName()).toLowerCase().includes("iphicrates"))
				return true;
		}
		return false;
	}

	researchExpertP2MilitaryTech(gameState, queues, defending = false)
	{
		this.lastP2MilitaryTechCandidateAvailable = false;
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() < 2 || !gameState.ai || !gameState.ai.queueManager)
			return false;

		const forges = this.builtByClass(gameState, "Forge");
		const forgeCount = forges.length;
		const idle = forges.filter(f => !f.trainingQueue()?.length);
		if (!forgeCount || !idle.length)
			return false;
		const policy = mergePolicy();
		const atCap = gameState.getPopulation() >= Math.min(gameState.getPopulationLimit(), this.effectiveOperatingPopulationCap(gameState));
		const militaryProgress = this.expertObservedTechCount(gameState, this.expertObservedP2MilitaryTechs);
		const ecoProgress = this.expertObservedTechCount(gameState, this.expertObservedCoreEcoTechs);
		const phase3Name = gameState.getPhaseName && gameState.getPhaseName(3);
		const p3Transition = this.isP3BoomDoctrine(gameState) && (gameState.currentPhase() >= 3 || this.HQ.phasing === 3 ||
			(phase3Name && gameState.isResearching && gameState.isResearching(phase3Name)) ||
			(phase3Name && queues.majorTech && Array.isArray(queues.majorTech.plans) && queues.majorTech.plans.some(plan => plan && plan.type === phase3Name)));
		const p3AllIn = p3Transition;
		const p2Push = this.expertP2PushInPreparation();
		const bank = gameState.getResources();
		// IT14.47: the first food+wood Town eco pair remains mandatory after the opening
		// two military upgrades.  After that continuity package is protected, however,
		// an army that is already assembling/fighting may convert a genuine bank surplus
		// into additional military techs instead of waiting for every second-tier eco tech.
		const surplus = bank.food >= policy.expertP2WarTechFoodReserve &&
			bank.wood >= policy.expertP2WarTechWoodReserve && bank.metal >= policy.expertP2WarTechMetalReserve;
		if (!surplus && !atCap && !p3AllIn && militaryProgress.queued >= policy.expertP2MilitaryTechsBeforeEco && ecoProgress.queued < 2)
			return false;
		const warMode = p3AllIn || (p2Push && militaryProgress.queued >= policy.expertP2MilitaryTechsBeforeEco && ecoProgress.queued >= 2);
		const warSurplus = warMode &&
			bank.food >= policy.expertP2WarTechFoodReserve &&
			bank.wood >= policy.expertP2WarTechWoodReserve &&
			bank.stone >= policy.expertP2WarTechStoneReserve &&
			bank.metal >= policy.expertP2WarTechMetalReserve;
		const waitingForEconomy = !atCap && !p3AllIn && militaryProgress.queued >= policy.expertP2MilitaryTechsBeforeSecondEcoPair &&
			ecoProgress.queued < 4 && !warSurplus && !surplus;
		// Only first-tier armor can overlap the second economic pair.
		if (waitingForEconomy && gameState.getPlayerCiv() !== "athen")
			return false;
		const queueManager = gameState.ai.queueManager;
		const laneNames = ["expertMilitaryTech1", "expertMilitaryTech2", "expertMilitaryTech3"].slice(0, Math.min(3, forgeCount));
		for (let i = 0; i < laneNames.length; ++i)
			queueManager.addQueue(laneNames[i], 780 - i * 5);

		const resources = { food: bank.food, wood: bank.wood, stone: bank.stone, metal: bank.metal };
		const earlyForge = defending || p2Push || atCap || p3Transition || gameState.getPlayerCiv() === "athen" && militaryProgress.queued < 4;
		const foodReserve = warMode && !earlyForge ? policy.expertP2WarTechFoodReserve : policy.phase2MilitaryTechFoodReserve;
		const woodReserve = warMode && !earlyForge ? policy.expertP2WarTechWoodReserve : policy.phase2MilitaryTechWoodReserve;
		const stoneReserve = warMode ? policy.expertP2WarTechStoneReserve : 0;
		const metalReserve = warMode && !earlyForge ? policy.expertP2WarTechMetalReserve : policy.phase2MilitaryTechMetalReserve;
		const alreadyQueued = new Set();
		for (const qName of [...laneNames, "expertCapResearch", "expertAthensP1Melee", "majorTech"])
		{
			const queue = gameState.ai.queues[qName];
			if (!queue || !queue.plans)
				continue;
			for (const qPlan of queue.plans)
				if (qPlan && qPlan.type)
				{
					alreadyQueued.add(qPlan.type);
					const bill = qPlan.getCost?.() || {};
					for (const r of Object.keys(resources)) resources[r] -= bill[r] || 0;
				}
		}

		// IT14.50: rank forge value against the army that actually exists. Athens is
		// intentionally ~58/42 melee/ranged, so a second melee attack tier should not
		// sit behind low-value luxuries while the metal bank grows.
		let meleeArmy = 0, rangedArmy = 0, hopliteArmy = 0, cavalryArmy = 0, javelineerArmy = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.hasClass)
				continue;
			if (ent.hasClass("Cavalry"))
			{
				if (ent.hasClass("Soldier") || ent.hasClass("CitizenSoldier") || ent.hasClass("Champion")) ++cavalryArmy;
				continue;
			}
			if (!ent.hasClass("CitizenSoldier"))
				continue;
			if (ent.hasClass("Javelineer")) ++javelineerArmy;
			if (ent.hasClass("Melee"))
			{
				++meleeArmy;
				if (ent.hasClass("Hoplite")) ++hopliteArmy;
			}
			else if (ent.hasClass("Ranged")) ++rangedArmy;
		}
		const combatTotal = Math.max(1, meleeArmy + rangedArmy);
		const meleeShare = meleeArmy / combatTotal;
		const rangedShare = rangedArmy / combatTotal;
		const athens = gameState.getPlayerCiv() === "athen";
		const doctrineMeleeShare = athens ? (Number(policy.athensMeleeShare) || 0.58) : meleeShare;
		// Early P2 often begins immediately after the deliberately ranged opening pulse.
		// Score tech against the intended finished army as well as the temporary live snapshot.
		const techMeleeShare = athens ? Math.max(meleeShare, doctrineMeleeShare) : meleeShare;
		const techRangedShare = athens ? Math.min(rangedShare, 1 - doctrineMeleeShare) : rangedShare;

		const availableTechs = gameState.findAvailableTech() || [];
		// Prefer broad protection before the second attack tier. Score all available
		// choices so an unaffordable upgrade cannot block a cheaper core upgrade.
		const core = [
			"citystate/city_state_attack_melee_01", "citystate/city_state_attack_ranged_01",
			"soldier_resistance_melee_01", "soldier_resistance_ranged_01",
			"citystate/city_state_attack_melee_02", "citystate/city_state_attack_ranged_02",
			"citystate/city_state_attack_melee_03", "citystate/city_state_attack_ranged_03"
		];
		const isArmor = name => name === core[2] || name === core[3];
		const candidates = [];
		for (const tech of availableTechs)
		{
			const name = tech && tech[0], data = tech && tech[1];
			// IT14.88: keep Iphicratean Reforms under its dedicated surplus/tradeoff
			// rule even if a future template revision adds a broad top-level affects.
			if (String(name) === "iphicrates_reforms" || name === "citystate/hoplite_tradition")
				continue;
			if (!name || alreadyQueued.has(name) || (gameState.isResearching && gameState.isResearching(name)) ||
			    !data || !data._template || !Array.isArray(data._template.modifications))
				continue;
			const affects = String(data._template.affects || "");
			if (!/(CitizenSoldier|Infantry|Soldier|Spearman|Javelineer|Cavalry|Hoplite)/i.test(affects))
				continue;
			if (waitingForEconomy && !isArmor(name))
				continue;
			if (athens && gameState.isResearched && gameState.isResearched(name))
				continue;
			const pureCavalry = /Cavalry/i.test(affects) && !/(Infantry|CitizenSoldier)/i.test(affects);
			const pureJavelineer = /Javelineer/i.test(affects) && !/(Infantry|Soldier|CitizenSoldier)/i.test(affects);
			if (pureCavalry && cavalryArmy < 4)
				continue;
			if (pureJavelineer && javelineerArmy < Math.max(6, Math.ceil((meleeArmy + rangedArmy) * 0.15)))
				continue;
			const rangedTier = String(name).match(/city_state_attack_ranged_(\d+)$/);
			if (athens && rangedTier && (rangedTier[1] === "01" || meleeShare >= 0.45))
			{
				const meleeCounterpart = "citystate/city_state_attack_melee_" + rangedTier[1];
				const meleeReady = gameState.isResearched && gameState.isResearched(meleeCounterpart) ||
					gameState.isResearching && gameState.isResearching(meleeCounterpart) || alreadyQueued.has(meleeCounterpart) ||
					Object.prototype.hasOwnProperty.call(this.expertObservedP2MilitaryTechs || {}, meleeCounterpart);
				if (!meleeReady)
					continue;
			}
			const rank = athens ? core.indexOf(name) : -1;
			let score = rank >= 0 ? (core.length - rank) * 10000 : 0;
			if (rank >= 4 && rank % 2 && rangedShare > 0.55) score += 12000;
			// The first P2 push wants army-wide value, not a cavalry upgrade while Expert
			// deliberately produces almost no cavalry or a narrow one-unit-class luxury tech.
			if (/(CitizenSoldier|Infantry|Soldier)/i.test(affects)) score += 90;
			if (/Hoplite/i.test(affects)) score += 20;
			if (/Javelineer/i.test(affects) && !/(Infantry|Soldier)/i.test(affects)) score -= 35;
			if (/Cavalry/i.test(affects) && !/(Infantry|CitizenSoldier)/i.test(affects)) score -= 160;
			for (const mod of data._template.modifications)
			{
				const value = String(mod && mod.value || "");
				if (value.startsWith("Attack/")) score += 130;
				else if (value.startsWith("Resistance/")) score += 115;
				else if (value.includes("Health/Max")) score += 105;
				else if (value.startsWith("UnitMotion/")) score += 70;
			}
			if (/attack_melee/i.test(name)) score += Math.round(180 * techMeleeShare);
			if (/attack_ranged/i.test(name)) score += Math.round(140 * techRangedShare);
			if (athens && /hoplite_tradition/i.test(name) && hopliteArmy >= 4)
				score += 260;
			// IT14.58 Athens normally fields a melee-majority army and uniquely has Melee-I
			// in Village. If it was missed there, recover that advantage before Ranged-I.
			if (athens && techMeleeShare >= 0.50)
			{
				const meleeMatch = String(name).match(/city_state_attack_melee_(\d+)$/);
				const rangedMatch = String(name).match(/city_state_attack_ranged_(\d+)$/);
				if (meleeMatch)
					score += 300;
				if (rangedMatch)
				{
					const counterpart = "citystate/city_state_attack_melee_" + rangedMatch[1];
					const meleeTierDone = (gameState.isResearched && gameState.isResearched(counterpart)) ||
						(gameState.isResearching && gameState.isResearching(counterpart)) || alreadyQueued.has(counterpart);
					if (!meleeTierDone) score -= 420;
				}
			}
			if (/resistance_melee/i.test(name)) score += Math.round(90 * techMeleeShare);
			if (/resistance_ranged/i.test(name)) score += Math.round(90 * techRangedShare);
			if (/_02(?:$|\/)/i.test(name)) score += 25;
			if (!score)
				continue;
			this.lastP2MilitaryTechCandidateAvailable = true;
			const sites = gameState.findResearchers(name);
			if (!sites || !Array.from(sites.values()).some(ent => !ent.trainingQueue()?.length))
				continue;
			const raw = data._template.cost || {};
			const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0, stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
			const requiredBank = { food: cost.food + foodReserve, wood: cost.wood + woodReserve,
				stone: cost.stone + stoneReserve, metal: cost.metal + metalReserve };
			const affordable = resources.food >= requiredBank.food && resources.wood >= requiredBank.wood &&
				resources.stone >= requiredBank.stone && resources.metal >= requiredBank.metal;
			if (!affordable) continue;
			const totalCost = cost.food + cost.wood + cost.stone + cost.metal;
			candidates.push({ name, cost, score: score * 1000 - totalCost });
		}
		if (!candidates.length)
			return false;
		candidates.sort((a, b) =>
			b.score - a.score || a.name.localeCompare(b.name));

		let queued = 0;
		let remaining = { food: resources.food, wood: resources.wood, stone: resources.stone, metal: resources.metal };
		for (const qName of laneNames)
		{
			const queue = gameState.ai.queues[qName];
			if (!queue || queue.hasQueuedUnits() || queued >= idle.length)
				continue;
			let pickIndex = -1;
			for (let i = 0; i < candidates.length; ++i)
			{
				const c = candidates[i];
				const canPayNow = remaining.food >= c.cost.food + foodReserve &&
					remaining.wood >= c.cost.wood + woodReserve &&
					remaining.stone >= c.cost.stone + stoneReserve &&
					remaining.metal >= c.cost.metal + metalReserve;
				if (canPayNow)
				{ pickIndex = i; break; }
			}
			if (pickIndex < 0)
				continue;
			const pick = candidates.splice(pickIndex, 1)[0];
			const plan = new ResearchPlan(gameState, pick.name, false);
			if (!plan)
				continue;
			plan.metadata = { "expertDecisionLayer": true, "expertMilitaryTech": "p2", "lane": qName };
			queue.addPlan(plan);
			this.expertObservedP2MilitaryTechs[pick.name] = true;
			queueManager.changePriority(qName, 780 - Math.max(0, laneNames.indexOf(qName)) * 5);
			remaining.food -= pick.cost.food; remaining.wood -= pick.cost.wood;
			remaining.stone -= pick.cost.stone; remaining.metal -= pick.cost.metal;
			++queued;
			aiWarn("[EXPERT-P2] queued military tech " + pick.name + " lane=" + qName +
				(warSurplus ? " mode=war-surplus" : " mode=core-push"));
		}
		return queued > 0;
	}

	phaseTechInfo(gameState)
	{
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() !== 1)
			return undefined;
		const name = gameState.getPhaseName ? gameState.getPhaseName(2) : undefined;
		if (!name)
			return undefined;

		// Phase technologies are not reliably exposed by findAvailableTech() while Petra
		// is still in Village phase. Petra's own phase manager uses hasResearchers(), so
		// Expert must use the same capability check instead of silently vetoing P2.
		const canResearch = !!(gameState.hasResearchers && gameState.hasResearchers(name, true));
		let raw = {};
		try
		{
			const template = gameState.getTemplate && gameState.getTemplate(name);
			let researcher;
			const researchers = gameState.findResearchers && gameState.findResearchers(name, true);
			if (researchers && researchers.hasEntities && researchers.hasEntities())
				for (const ent of researchers.values())
				{
					researcher = ent;
					break;
				}
			if (template && template.cost)
				raw = template.cost(researcher) || {};
			else if (template && template._template)
				raw = template._template.cost || {};
		}
		catch (e)
		{
			raw = {};
		}
		return {
			name,
			canResearch,
			cost: {
				food: Math.max(0, Number(raw.food) || 0),
				wood: Math.max(0, Number(raw.wood) || 0),
				stone: Math.max(0, Number(raw.stone) || 0),
				metal: Math.max(0, Number(raw.metal) || 0)
			}
		};
	}

	majorPhaseThreat(gameState)
	{
		const policy = mergePolicy();
		if (this.expertDefenseState && this.expertDefenseState.active &&
		    Number(this.expertDefenseState.foeCount || 0) >= policy.phase2MajorThreatUnits)
			return { "major": true, "foes": Number(this.expertDefenseState.foeCount) || 0 };
		const cc = this.findCC(gameState);
		const ccPos = cc && entityPosition(cc);
		let foes = 0;
		for (const army of this.HQ.defenseManager && this.HQ.defenseManager.armies || [])
		{
			if (!army || !Array.isArray(army.foeEntities) || !army.foeEntities.length)
				continue;
			if (ccPos && army.foePosition &&
			    SquareVectorDistance(ccPos, army.foePosition) > policy.phase2MajorThreatRadius * policy.phase2MajorThreatRadius)
				continue;
			for (const id of army.foeEntities)
				if (gameState.getEntityById(id))
					++foes;
		}
		return { "major": foes >= policy.phase2MajorThreatUnits, foes };
	}


	combatStrength(ent)
	{
		if (!ent)
			return 0;
		try
		{
			return Math.max(0, Number(getMaxStrength(ent, this.HQ.Config.debug, this.HQ.Config.DamageTypeImportance)) || 0);
		}
		catch (e)
		{
			return 1;
		}
	}

	isCombatUnit(ent)
	{
		if (!ent || hasClass(ent, "Support") || hasClass(ent, "Trader") || hasClass(ent, "Ship") || hasClass(ent, "FishingBoat"))
			return false;
		try
		{
			return !!(ent.attackTypes && ent.attackTypes() && ent.attackTypes().length);
		}
		catch (e)
		{
			return hasClass(ent, "Soldier") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Champion") || hasClass(ent, "Cavalry");
		}
	}

	enemyIsApproachingBase(gameState, ent, ccPos, dist)
	{
		const policy = mergePolicy();
		if (dist <= policy.defenseAutomaticDangerRadius)
			return true;
		if (!ent || !ent.unitAIOrderData)
			return false;
		const orders = ent.unitAIOrderData() || [];
		for (const order of orders)
		{
			if (!order)
				continue;
			if (Number.isFinite(Number(order.target)))
			{
				const target = gameState.getEntityById(Number(order.target));
				if (target && target.owner && target.owner() === PlayerID)
					return true;
			}
			const x = Number(order.x), z = Number(order.z);
			if (!Number.isFinite(x) || !Number.isFinite(z))
				continue;
			const destinationDistance = Math.sqrt(SquareVectorDistance([x, z], ccPos));
			if (destinationDistance + policy.defenseApproachImprovement < dist)
				return true;
		}
		return false;
	}

	civilianSafeGarrison(gameState, ent, accessIndex, threatPosition)
	{
		if (!this.HQ.garrisonManager || !ent || !ent.canGarrison || !ent.canGarrison() || !entityPosition(ent))
			return false;
		const holders = [];
		for (const holder of gameState.getOwnStructures().values())
		{
			if (!holder || !entityPosition(holder) || !holder.isGarrisonHolder || !holder.isGarrisonHolder())
				continue;
			if (!hasClass(holder, "House") && !hasClass(holder, "CivCentre"))
				continue;
			if (getLandAccess(gameState, holder) !== accessIndex || !ent.hasClasses || !ent.hasClasses(holder.garrisonableClasses()))
				continue;
			if (this.HQ.garrisonManager.numberOfGarrisonedSlots(holder) >= holder.garrisonMax())
				continue;
			const threatDist = threatPosition ? SquareVectorDistance(holder.position(), threatPosition) : Infinity;
			holders.push({ holder, threatDist, workerDist: SquareVectorDistance(holder.position(), ent.position()) });
		}
		if (!holders.length)
			return false;
		// Prefer a nearby shelter that also moves the civilian away from the threat.
		holders.sort((a, b) => b.threatDist - a.threatDist || a.workerDist - b.workerDist || a.holder.id() - b.holder.id());
		this.HQ.garrisonManager.garrison(gameState, ent, holders[0].holder, "protection");
		aiWarn("[EXPERT-CIV] garrison worker=" + ent.id() + " holder=" + holders[0].holder.id());
		return true;
	}

	assignCivilianSafeWork(gameState, ent, accessIndex, threatPosition, cc)
	{
		if (!ent || !entityPosition(ent) || !threatPosition)
			return false;
		const policy = mergePolicy();
		const currentGeneric = jobResourceType(ent.getMetadata(PlayerID, JOB_METADATA));
		const order = [];
		for (const generic of [currentGeneric, "food", "wood", "metal", "stone"])
			if (generic && !order.includes(generic)) order.push(generic);
		for (const generic of order)
		{
			const candidates = this.resourceCandidatesInOwnTerritory(gameState, ent, accessIndex, generic).filter(supply => {
				const pos = entityPosition(supply);
				return pos && SquareVectorDistance(pos, threatPosition) >= policy.civilianSafeResourceThreatDistance * policy.civilianSafeResourceThreatDistance &&
					(!cc || SquareVectorDistance(pos, cc.position()) <= policy.civilianSafeResourceCCDistance * policy.civilianSafeResourceCCDistance);
			});
			if (!candidates.length)
				continue;
			candidates.sort((a, b) => SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()) || a.id() - b.id());
			const target = candidates[0];
			ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
			ent.setMetadata(PlayerID, "gather-type", generic);
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
			if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
				this.HQ.basesManager.AddTCGatherer(target.id());
			const result = this.ensureLegalGatherOrder(gameState, ent, target);
			aiWarn("[EXPERT-CIV] safe-work worker=" + ent.id() + " resource=" + generic + " target=" + target.id());
			return result.status !== "FAILED";
		}
		return false;
	}

	coordinateCivilianSafety(gameState, cc)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!gameState.getEnemyUnits)
			return;
		const enemies = [];
		for (const enemy of gameState.getEnemyUnits().values())
			if (enemy && entityPosition(enemy) && this.isCombatUnit(enemy))
				enemies.push(enemy);
		// IT15.0: Expert owns the release side of its own civilian shelter decision.
		// Do not rely on the generic garrison manager's different threat thresholds.
		for (const holder of gameState.getOwnStructures().values())
		{
			if (!holder || !holder.garrisoned || !holder.unload || !entityPosition(holder) ||
			    (!hasClass(holder, "House") && !hasClass(holder, "CivCentre")))
				continue;
			let holderThreatened = false;
			for (const enemy of enemies)
				if (SquareVectorDistance(holder.position(), enemy.position()) <=
				    policy.civilianDangerRadius * policy.civilianDangerRadius)
				{
					holderThreatened = true;
					break;
				}
			if (holderThreatened)
				continue;
			for (const id of [...(holder.garrisoned() || [])])
			{
				const civilian = gameState.getEntityById(Number(id));
				if (!civilian || !hasClass(civilian, "Civilian") || hasClass(civilian, "CitizenSoldier") ||
				    civilian.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) === undefined)
					continue;
				const last = Number(civilian.getMetadata(PlayerID, EXPERT_CIVILIAN_DANGER_AT));
				if (!Number.isFinite(last) || now - last < policy.civilianEvacuationReleaseSeconds)
					continue;
				holder.unload(id);
				aiWarn("[EXPERT-CIV] ungarrison worker=" + id + " holder=" + holder.id() + " reason=threat-clear");
			}
		}

		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			const pos = entityPosition(ent);
			if (!pos)
				continue; // still garrisoned/transitioning; explicit release is handled above.
			let nearest, nearest2 = Infinity;
			for (const enemy of enemies)
			{
				const d2 = SquareVectorDistance(pos, enemy.position());
				if (d2 < nearest2) { nearest2 = d2; nearest = enemy; }
			}
			const danger = nearest && nearest2 <= policy.civilianDangerRadius * policy.civilianDangerRadius;
			if (!danger)
			{
				const last = Number(ent.getMetadata(PlayerID, EXPERT_CIVILIAN_DANGER_AT));
				if (ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined && Number.isFinite(last) && now - last >= policy.civilianEvacuationReleaseSeconds)
				{
					ent.setMetadata(PlayerID, EXPERT_CIVILIAN_EVAC, undefined);
					ent.setMetadata(PlayerID, EXPERT_CIVILIAN_DANGER_AT, undefined);
					if (ent.getMetadata(PlayerID, "garrisonHolder") === undefined && ent.stopMoving)
						ent.stopMoving();
					aiWarn("[EXPERT-CIV] resume worker=" + ent.id());
				}
				continue;
			}
			ent.setMetadata(PlayerID, EXPERT_CIVILIAN_EVAC, true);
			ent.setMetadata(PlayerID, EXPERT_CIVILIAN_DANGER_AT, now);
			const taskId = ent.getMetadata(PlayerID, TASK_KEY);
			if (taskId !== undefined)
				this.releaseConstructionWorker(ent, taskId);
			if (ent.getMetadata(PlayerID, "garrisonHolder") !== undefined)
				continue;
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			if (carrying.some(item => item && Number(item.amount) > 0))
			{
				if (returnResources(gameState, ent))
					aiWarn("[EXPERT-CIV] deposit-retreat worker=" + ent.id() + " enemy=" + nearest.id());
				continue;
			}
			const accessIndex = getLandAccess(gameState, ent);
			if (nearest2 <= policy.civilianImmediateGarrisonRadius * policy.civilianImmediateGarrisonRadius)
			{
				if (this.civilianSafeGarrison(gameState, ent, accessIndex, nearest.position()))
					continue;
			}
			if (this.assignCivilianSafeWork(gameState, ent, accessIndex, nearest.position(), cc))
				continue;
			this.civilianSafeGarrison(gameState, ent, accessIndex, nearest.position());
		}
	}

	scanIncomingBaseThreat(gameState, cc)
	{
		const policy = mergePolicy();
		const ccPos = cc && entityPosition(cc);
		if (!ccPos || !gameState.getEnemyUnits)
			return undefined;
		const enemies = [];
		const nearbySiege = [];
		let strength = 0;
		let nearest = Infinity;
		const max2 = policy.defenseAwarenessRadius * policy.defenseAwarenessRadius;
		const distant = new Map();
		for (const ent of gameState.getEnemyUnits().values())
		{
			// IT15.5: strategic base defense is for hostile PLAYERS, never Gaia wildlife.
			// Savanna elephants were being interpreted as an incoming army in IT15.4,
			// pulling citizen-soldiers off the economy and even triggering emergency towers.
			const owner = ent && ent.owner ? ent.owner() : undefined;
			if (owner === 0 || (Number.isFinite(Number(owner)) && gameState.isPlayerEnemy && !gameState.isPlayerEnemy(owner)))
				continue;
			const pos = entityPosition(ent);
			if (!pos || !this.isCombatUnit(ent))
				continue;
			const dist2 = SquareVectorDistance(pos, ccPos);
			if (dist2 > max2)
			{
				if (dist2 <= 300 * 300 && (ent.unitAIOrderData?.() || []).some(order => {
					const dest = order?.target ? gameState.getEntityById(order.target)?.position?.() : [order?.x, order?.z];
					return dest && SquareVectorDistance(dest, ccPos) <= 135 * 135;
				}))
				{
					if (!distant.has(owner)) distant.set(owner, []);
					distant.get(owner).push(ent);
				}
				continue;
			}
			const dist = Math.sqrt(dist2);
			// A surviving catapult remains a base threat even when its escort
			// has died or it has paused to fire.
			const siege = hasClass(ent, "Siege") && !hasClass(ent, "Human");
			if (!siege && !this.enemyIsApproachingBase(gameState, ent, ccPos, dist))
				continue;
			enemies.push(ent);
			if (siege)
				nearbySiege.push(ent);
			strength += this.combatStrength(ent);
			nearest = Math.min(nearest, dist);
		}
		for (const group of distant.values())
			if (group.length >= 8)
				for (const ent of group)
				{
					enemies.push(ent);
					strength += this.combatStrength(ent);
					nearest = Math.min(nearest, Math.sqrt(SquareVectorDistance(entityPosition(ent), ccPos)));
				}
		// IT14.38: do not ignore a small raid once it is already inside the economy.
		// Farther threats still need a meaningful group, but 3 attackers inside ~85m
		// are enough to mobilize. This prevents concentrated human armies from killing
		// scattered working citizen-soldiers before the old 12-unit gate trips.
		const required = nearbySiege.length ? 1 : nearest <= 85 ? 3 : nearest > policy.defenseAwarenessRadius ? 8 : policy.defenseThreatMinimumUnits;
		if (enemies.length < required)
			return undefined;
		const position = centerOf(nearbySiege.length ? nearbySiege : enemies) || ccPos;
		return { "entities": enemies, "count": enemies.length, "siegeCount": nearbySiege.length, strength, position, nearest };
	}

	expertDefenders(gameState)
	{
		const defenders = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!this.isCombatUnit(ent))
				continue;
			if (ent.getMetadata && (ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "transporter") !== undefined))
				continue;
			defenders.push(ent);
		}
		return defenders;
	}

	selectExpertDefenseResponse(gameState, defenders, threat, state, outmatched)
	{
		if (!Array.isArray(defenders) || !defenders.length)
			return [];
		if (outmatched)
			return defenders.slice();

		const policy = mergePolicy();
		const minimum = Math.min(defenders.length, Math.max(
			threat.siegeCount ? 12 : Number(policy.defenseResponseMinimumUnits) || 8,
			Math.ceil(threat.count * (Number(policy.defenseResponseMinimumCountRatio) || 1.25))));
		const maximum = Math.min(defenders.length, Math.max(minimum,
			threat.siegeCount ? 18 : 0,
			Math.ceil(threat.count * (Number(policy.defenseResponseMaximumCountRatio) || 1.75))));
		const targetStrength = Math.max(1, Number(threat.strength) || threat.count) *
			(Number(policy.defenseResponseStrengthRatio) || 1.35);
		const byId = new Map(defenders.map(ent => [ent.id(), ent]));
		const selected = [];
		const selectedIds = new Set();
		for (const id of state && Array.isArray(state.responseIds) ? state.responseIds : [])
		{
			const ent = byId.get(Number(id));
			if (!ent)
				continue;
			selected.push(ent);
			selectedIds.add(ent.id());
		}
		let strength = selected.reduce((sum, ent) => sum + this.combatStrength(ent), 0);
		if (selected.length < minimum || strength < targetStrength)
		{
			const candidates = defenders.filter(ent => !selectedIds.has(ent.id()));
			candidates.sort((a, b) =>
			{
				const committed = ent => {
					if (!ent || !ent.getMetadata)
						return 0;
					const plan = ent.getMetadata(PlayerID, "plan");
					return ent.getMetadata(PlayerID, "PartOfArmy") !== undefined ||
						plan !== undefined && plan !== -1 ? 1 : 0;
				};
				const ca = committed(a), cb = committed(b);
				if (ca !== cb)
					return ca - cb;
				const ap = entityPosition(a), bp = entityPosition(b);
				const ad = ap ? SquareVectorDistance(ap, threat.position) : Infinity;
				const bd = bp ? SquareVectorDistance(bp, threat.position) : Infinity;
				return ad - bd || a.id() - b.id();
			});
			for (const ent of candidates)
			{
				if (selected.length >= maximum)
					break;
				selected.push(ent);
				selectedIds.add(ent.id());
				strength += this.combatStrength(ent);
				if (selected.length >= minimum && strength >= targetStrength)
					break;
			}
		}
		if (state)
		{
			state.responseTargetMinimum = minimum;
			state.responseTargetMaximum = maximum;
			state.responseTargetStrength = targetStrength;
		}
		return selected;
	}

	defenseTowerNearBase(gameState, cc)
	{
		const ccPos = cc && entityPosition(cc);
		if (!ccPos)
			return undefined;
		const towers = this.builtByClass(gameState, "Tower").filter(ent => entityPosition(ent));
		towers.sort((a, b) => SquareVectorDistance(a.position(), ccPos) - SquareVectorDistance(b.position(), ccPos) || a.id() - b.id());
		return towers.find(tower => SquareVectorDistance(tower.position(), ccPos) <= 65 * 65);
	}

	towerBuildAffordable(gameState)
	{
		const policy = mergePolicy();
		let type;
		try { type = resolvedTemplate(gameState, "tower"); }
		catch (e) { return false; }
		if (this.HQ.canBuild && !this.HQ.canBuild(gameState, type))
			return false;
		let cost = {};
		try
		{
			const template = gameState.getTemplate(type);
			cost = template && template.cost ? template.cost() || {} : {};
		}
		catch (e) { return false; }
		const res = gameState.getResources();
		for (const resource of ["food", "wood", "stone", "metal"])
		{
			const reserve = resource === "wood" ? policy.defenseTowerReserveWood : 0;
			if ((Number(res[resource]) || 0) < (Number(cost[resource]) || 0) + reserve)
				return false;
		}
		return true;
	}

	clearExpertDefense(gameState, reason = "clear")
	{
		if (!this.expertDefenseState || !this.expertDefenseState.active)
			return;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || ent.getMetadata(PlayerID, EXPERT_DEFENSE) === undefined)
				continue;
			ent.setMetadata(PlayerID, EXPERT_DEFENSE, undefined);
			ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_AT, undefined);
			ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_STAGE, undefined);
			if (ent.getMetadata(PlayerID, "PartOfArmy") === undefined && ent.position && ent.position() && ent.stopMoving)
				ent.stopMoving();
		}
		const state = this.expertDefenseState;
		if (state.enemy !== undefined && state.peak > 0)
		{
			this.expertCounterWindow = { enemy: state.enemy, peak: state.peak,
				until: gameState.ai.elapsedTime + 60, ids: state.responseIds || [] };
			this.nextExpertOpportunity = gameState.ai.elapsedTime;
		}
		aiWarn("[EXPERT-DEF] cleared stage=" + this.expertDefenseState.stage + " reason=" + reason);
		this.expertDefenseState = { "active": false, "stage": "idle", "startedAt": -99999, "lastSeen": Number(gameState.ai.elapsedTime) || 0 };
	}

	defenseGarrisonCount(gameState, tower)
	{
		if (!tower)
			return 0;
		let count = tower.garrisoned ? (tower.garrisoned() || []).length : 0;
		const holders = this.HQ.garrisonManager && this.HQ.garrisonManager.holders;
		if (holders && holders.has(tower.id()))
			count += (holders.get(tower.id()).list || []).length;
		return count;
	}

	garrisonEmergencyTower(gameState, tower, defenders, slots)
	{
		if (!tower || !this.HQ.garrisonManager || slots <= 0)
			return;
		const occupied = this.HQ.garrisonManager.numberOfGarrisonedSlots(tower);
		let left = Math.max(0, Math.min(slots, tower.garrisonMax ? tower.garrisonMax() : slots) - occupied);
		if (!left)
			return;
		const candidates = defenders.filter(ent => entityPosition(ent) && ent.canGarrison && ent.canGarrison() &&
			ent.getMetadata(PlayerID, "garrisonHolder") === undefined && ent.getMetadata(PlayerID, TASK_KEY) === undefined);
		candidates.sort((a, b) => Number(hasClass(b, "Ranged")) - Number(hasClass(a, "Ranged")) ||
			SquareVectorDistance(a.position(), tower.position()) - SquareVectorDistance(b.position(), tower.position()) || a.id() - b.id());
		for (const ent of candidates)
		{
			if (left <= 0)
				break;
			const carrying = ent.resourceCarrying ? ent.resourceCarrying() || [] : [];
			if (carrying.some(item => item && Number(item.amount) > 0))
			{
				returnResources(gameState, ent);
				continue;
			}
			this.HQ.garrisonManager.garrison(gameState, ent, tower, "protection");
			--left;
		}
	}

	unloadEmergencyTower(tower)
	{
		if (!tower || !tower.garrisoned || !tower.unload)
			return;
		for (const id of [...(tower.garrisoned() || [])])
			tower.unload(id);
	}

	issueExpertDefenseOrder(gameState, ent, state, force = false)
	{
		if (!ent || !ent.getMetadata || !ent.setMetadata)
			return false;
		const pos = entityPosition(ent);
		if (!pos)
			return false;
		if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined)
			return false;
		const planId = ent.getMetadata(PlayerID, "plan");
		if (planId >= 0)
		{
			const plan = this.HQ.attackManager?.getPlan(planId);
			if (plan) plan.removeUnit(ent, true);
		}
		ent.setMetadata(PlayerID, "expertCombatOwnerPlan", -1);
		ent.setMetadata(PlayerID, "expertCombatOwner", "defense");
		ent.setMetadata(PlayerID, EXPERT_DEFENSE, true);
		if (ent.getMetadata(PlayerID, "garrisonHolder") !== undefined)
			return true;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const lastAt = Number(ent.getMetadata(PlayerID, EXPERT_DEFENSE_ORDER_AT));
		const lastStage = ent.getMetadata(PlayerID, EXPERT_DEFENSE_ORDER_STAGE);
		if (!force && lastStage === state.stage && Number.isFinite(lastAt) && now - lastAt < mergePolicy().defenseOrderRefreshSeconds)
			return true;

		const carrying = ent.resourceCarrying ? ent.resourceCarrying() || [] : [];
		if (state.stage === "assemble")
		{
			let queued = false;
			if (carrying.some(item => item && Number(item.amount) > 0))
				queued = returnResources(gameState, ent);
			if (ent.moveToRange)
				ent.moveToRange(state.rallyPoint[0], state.rallyPoint[1], 8, 20, queued);
		}
		else if (state.stage === "engage")
		{
			if (carrying.some(item => item && Number(item.amount) > 0))
			{
				returnResources(gameState, ent);
				ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_AT, now);
				ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_STAGE, state.stage);
				return true;
			}
			if (ent.attackMove)
				ent.attackMove(state.threatPosition[0], state.threatPosition[1], { "attack": ["Unit"] });
		}
		ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_AT, now);
		ent.setMetadata(PlayerID, EXPERT_DEFENSE_ORDER_STAGE, state.stage);
		return true;
	}

	coordinateExpertDefense(gameState, cc)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const threat = this.scanIncomingBaseThreat(gameState, cc);
		if (!threat)
		{
			if (this.expertDefenseState.active && now - this.expertDefenseState.lastSeen >= policy.defenseThreatReleaseSeconds)
				this.clearExpertDefense(gameState, "threat-gone");
			return this.expertDefenseState;
		}

		// Count only units that can realistically intercept. Keep the distant
		// field army together instead of recalling its members individually.
		const local = this.expertDefenders(gameState).filter(ent => {
			const pos = entityPosition(ent);
			if (!pos || ent.getMetadata(PlayerID, TASK_KEY) !== undefined) return false;
			const id = ent.getMetadata(PlayerID, "plan");
			const committed = id >= 0 && this.HQ.attackManager?.getPlan(id)?.isStarted();
			return SquareVectorDistance(pos, cc.position()) <= (committed ? 125 * 125 : 210 * 210);
		});
		const intercepted = this.interceptExpertMarch(gameState, cc, threat, local);
		const availableDefenders = local.filter(ent => {
			const id = ent.getMetadata(PlayerID, "plan");
			const plan = id >= 0 && this.HQ.attackManager?.getPlan(id);
			return !plan || !plan.expertAuthorityOwned || plan.type === AttackPlan.TYPE_RUSH && !plan.expertLaunchAuthorized;
		});
		const availableDefenderStrength = availableDefenders.reduce((sum, ent) => sum + this.combatStrength(ent), 0);
		const outmatched = threat.strength > Math.max(1, availableDefenderStrength) * policy.defenseTowerOutmatchedRatio ||
			threat.count > Math.max(1, availableDefenders.length) * policy.defenseTowerOutnumberedRatio;
		const ccPos = cc.position();
		const tower = this.defenseTowerNearBase(gameState, cc);
		const towerPending = !!this.activeTaskByKind.tower || this.foundationsByClass(gameState, "Tower").length > 0;

		let state = this.expertDefenseState;
		const newlyMobilized = !state.active;
		if (newlyMobilized)
			state = {
				"active": true, "stage": "assemble", "startedAt": now, "lastSeen": now,
				"rallyPoint": [ccPos[0], ccPos[1]], "responseIds": []
			};
		if (intercepted?.length)
		{
			state.intercepted = true;
			// Preserve the local march as a single response to a major attack.
			const limit = Math.ceil(threat.count * 1.5);
			state.responseIds = [...new Set([...state.responseIds, ...intercepted])].slice(0, limit);
		}
		const attacker = threat.entities[0].owner();
		if (state.enemy === undefined) state.enemy = attacker;
		if (state.enemy === attacker)
			state.peak = Math.max(state.peak || 0, Number(gameState.sharedScript.playersData[attacker]?.popCount) || 0);
		const defenders = this.selectExpertDefenseResponse(gameState, availableDefenders, threat, state, outmatched);
		const defenderStrength = defenders.reduce((sum, ent) => sum + this.combatStrength(ent), 0);
		state.responseIds = defenders.map(ent => ent.id());
		if (newlyMobilized)
			aiWarn("[EXPERT-DEF] mobilize incoming=" + threat.count + " response=" + defenders.length +
				"/" + availableDefenders.length + " nearest=" + Math.round(threat.nearest) + " outmatched=" + outmatched);
		state.lastSeen = now;
		if (threat.nearest > policy.defenseAwarenessRadius) state.stage = "assemble";
		state.threatPosition = [threat.position[0], threat.position[1]];
		state.foeCount = threat.count;
		state.foeStrength = threat.strength;
		state.defenderCount = defenders.length;
		state.defenderStrength = defenderStrength;
		state.availableDefenderCount = availableDefenders.length;
		state.availableDefenderStrength = availableDefenderStrength;
		state.outmatched = outmatched;
		state.nearest = threat.nearest;
		state.rallyPoint = [ccPos[0], ccPos[1]];
		state.towerId = tower ? tower.id() : undefined;

		let towerGarrisoned = tower ? new Set([...(tower.garrisoned ? tower.garrisoned() || [] : [])]) : new Set();
		if (tower && this.HQ.garrisonManager && this.HQ.garrisonManager.holders && this.HQ.garrisonManager.holders.has(tower.id()))
			for (const id of this.HQ.garrisonManager.holders.get(tower.id()).list || [])
				towerGarrisoned.add(id);
		let assembled = 0;
		for (const ent of defenders)
		{
			if (towerGarrisoned.has(ent.id()))
			{
				++assembled;
				continue;
			}
			const pos = entityPosition(ent);
			if (pos && SquareVectorDistance(pos, state.rallyPoint) <= policy.defenseAssemblyRadius * policy.defenseAssemblyRadius)
				++assembled;
		}
		state.assembled = assembled;
		state.assemblyFraction = defenders.length ? assembled / defenders.length : 0;

		const warningGood = threat.nearest >= policy.defenseTowerMinWarningDistance && threat.nearest <= policy.defenseTowerMaxWarningDistance;
		state.shouldBuildTower = outmatched && warningGood && !tower && !towerPending &&
			this.emergencyTowerCount < policy.defenseTowerMaxEmergencyCount && now - this.lastEmergencyTowerTime >= policy.defenseTowerCooldownSeconds &&
			this.towerBuildAffordable(gameState);
		state.towerExpected = !!(state.towerExpected || tower || towerPending || state.shouldBuildTower);

		if (state.stage === "assemble")
		{
			if (outmatched && tower)
			{
				this.garrisonEmergencyTower(gameState, tower, defenders, policy.defenseTowerGarrisonSlots);
				towerGarrisoned = new Set([...(tower.garrisoned ? tower.garrisoned() || [] : [])]);
				if (this.HQ.garrisonManager && this.HQ.garrisonManager.holders && this.HQ.garrisonManager.holders.has(tower.id()))
					for (const id of this.HQ.garrisonManager.holders.get(tower.id()).list || [])
						towerGarrisoned.add(id);
			}
			const waited = now - state.startedAt;
			const towerReadyEnough = !outmatched || !state.towerExpected ||
				!!(tower && this.defenseGarrisonCount(gameState, tower) >= Math.min(3, policy.defenseTowerGarrisonSlots));
			const threatReady = assembled >= Math.min(defenders.length,
				Math.ceil(threat.count * (Number(policy.defenseResponseEngageThreatRatio) || 1.05)));
			const waitedReady = waited >= policy.defenseAssemblyMaxWaitSeconds && assembled >= Math.min(defenders.length,
				Math.ceil(threat.count * (Number(policy.defenseResponseWaitThreatRatio) || 0.85)));
			if (threat.nearest <= policy.defenseAwarenessRadius &&
			    ((state.assemblyFraction >= policy.defenseAssemblyFraction && threatReady && towerReadyEnough) ||
			     threat.nearest <= policy.defenseImmediateEngageRadius || waitedReady && towerReadyEnough))
			{
				state.stage = "engage";
				state.engagedAt = now;
				aiWarn("[EXPERT-DEF] engage assembled=" + assembled + "/" + defenders.length +
					" fraction=" + state.assemblyFraction.toFixed(2) + " foe=" + threat.count +
					" response=" + defenders.length + "/" + availableDefenders.length + " outmatched=" + outmatched);
			}
		}

		if (state.stage === "engage" && tower && !outmatched)
			this.unloadEmergencyTower(tower);

		for (const ent of defenders)
		{
			if (state.stage === "engage" && tower && outmatched && towerGarrisoned.has(ent.id()))
				continue;
			this.issueExpertDefenseOrder(gameState, ent, state);
		}

		this.expertDefenseState = state;
		return state;
	}

	hasActiveExpertDefense()
	{
		return !!(this.expertDefenseState && this.expertDefenseState.active);
	}

	assignExpertDefenseUnit(gameState, army, ent)
	{
		if (!this.hasActiveExpertDefense() || !ent)
			return false;
		const state = this.expertDefenseState;
		state.responseIds = Array.isArray(state.responseIds) ? state.responseIds : [];
		if (!state.responseIds.includes(ent.id()))
		{
			const maximum = Math.max(1, Number(state.responseTargetMaximum) || state.defenderCount || 0);
			if (!state.outmatched && state.responseIds.length >= maximum)
				return false;
			state.responseIds.push(ent.id());
			state.defenderCount = Math.max(Number(state.defenderCount) || 0, state.responseIds.length);
		}
		return this.issueExpertDefenseOrder(gameState, ent, state, true);
	}

	phaseCostCoverage(resources, cost)
	{
		const ratios = [];
		for (const type of ["food", "wood", "stone", "metal"])
		{
			const need = Math.max(0, Number(cost && cost[type]) || 0);
			if (!need)
				continue;
			ratios.push(Math.min(1, Math.max(0, Number(resources && resources[type]) || 0) / need));
		}
		return ratios.length ? ratios.reduce((sum, value) => sum + value, 0) / ratios.length : 1;
	}

	rescanExistingFarmCapacityBeforeThirdHub(gameState, accessIndex, farmCapacity)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const farms = this.builtByClass(gameState, "Farmstead");
		if (farms.length < 1 || (farmCapacity && Number(farmCapacity.openFieldSlots) > 0) ||
		    now - (Number(this.lastFarmThirdHubRepackAt) || -99999) < (Number(policy.farmThirdHubRepackCooldownSeconds) || 30))
			return farmCapacity;
		this.lastFarmThirdHubRepackAt = now;
		const farmIds = new Set(farms.map(farm => farm.id()));
		const before = (this.failedFieldPositions || []).length;
		this.failedFieldPositions = (this.failedFieldPositions || []).filter(item =>
		{
			if (!item || !Number.isFinite(Number(item.farmsteadId)) || !farmIds.has(Number(item.farmsteadId)))
				return true;
			// This is the final check before paying for another Farmstead. Retry every slot on
			// existing hubs: a recent rejection may only reflect a then-pending foundation.
			return false;
		});
		const cleared = before - this.failedFieldPositions.length;
		const rescanned = this.farmCapacitySnapshot(gameState, accessIndex);
		aiWarn("[EXPERT-FARM-REPACK] before-third-hub farms=" + farms.length + " clearedFailures=" + cleared +
			" open=" + Number(rescanned.openFieldSlots || 0) + " supported=" + Number(rescanned.supportedFieldSlots || 0));
		return rescanned;
	}

	applyPreThirdFarmsteadCapacityRescan(gameState, frame, accessIndex)
	{
		if (!frame || !(frame.actions || []).some(action => action && action.kind === "farmstead" && action.role === "farm_hub_deadlock"))
			return frame;
		// The economy planner can request the same emergency hub outside the narrow P1
		// phase-safety helper. Intercept every additional Farmstead here so each deadlock path
		// gives the existing hubs one final compact-slot rescan before spending 100 wood.
		if (this.builtByClass(gameState, "Farmstead").length < 1)
			return frame;
		const rescanned = this.rescanExistingFarmCapacityBeforeThirdHub(gameState, accessIndex,
			this.farmCapacitySnapshot(gameState, accessIndex));
		if (!rescanned || !rescanned.known || Number(rescanned.openFieldSlots) <= 0)
		{
			// IT15.8.36: an additional permanent food hub is only useful if the economy
			// can immediately use it. Carry a two/three-field debt through construction;
			// this prevents builders from finishing the Farmstead and returning to wood.
			const builtFields = this.builtByClass(gameState, "Field").length;
			const foundations = this.foundationsByClass(gameState, "Field").length;
			const queued = gameState.ai.queues.field ? gameState.ai.queues.field.countQueuedUnits() : 0;
			const desired = Math.max(0, Number(frame.economy && frame.economy.derived && frame.economy.derived.desiredFields) || 0);
			const missing = Math.max(0, desired - builtFields - foundations - queued);
			const wood = Math.max(0, Number(gameState.getResources().wood) || 0);
			const actions = (frame.actions || []).map(action => {
				if (!action || action.kind !== "farmstead" || action.role !== "farm_hub_deadlock")
					return action;
				if (missing < 2 || wood < 200)
					return undefined;
				return { ...action, "committedFieldCount": Math.min(3, missing) };
			}).filter(Boolean);
			if (actions.length !== (frame.actions || []).length)
				aiWarn("[EXPERT-FARM-COMMIT] defer-third-hub missing=" + missing + " wood=" + Math.round(wood));
			else
				aiWarn("[EXPERT-FARM-COMMIT] third-hub fields=" + Math.min(3, missing) + " wood=" + Math.round(wood));
			return { ...frame, actions };
		}
		const actions = (frame.actions || []).filter(action => !(action && action.kind === "farmstead" && action.role === "farm_hub_deadlock"));
		if (!actions.some(action => action && action.kind === "field" && (action.type === "BUILD" || action.type === "RESERVE")))
			actions.unshift({ "type": "BUILD", "kind": "field", "role": "pre_third_hub_repack",
				"priority": Number(mergePolicy().phase2SafetyFieldPriority) || 125, "builderCount": 3,
				"builderPool": ["food", "food_owned", "farm"] });
		aiWarn("[EXPERT-FARM-REPACK] replace-third-hub-with-field open=" + Number(rescanned.openFieldSlots || 0));
		return { ...frame, actions };
	}

	applyCommittedFarmHubFields(gameState, frame)
	{
		const debt = this.committedFarmHubFields;
		if (!frame || !debt || debt.remaining <= 0)
			return frame;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const farm = gameState.getEntityById(Number(debt.farmsteadId));
		if (!farm || !entityPosition(farm) || now > Number(debt.expiresAt || 0))
		{
			this.committedFarmHubFields = undefined;
			return frame;
		}
		const already = (frame.actions || []).some(action => action && action.kind === "field" &&
			Number(action.requiredFarmsteadId) === Number(debt.farmsteadId));
		if (already)
			return frame;
		const actions = [...(frame.actions || [])];
		actions.unshift({ "type": "BUILD", "kind": "field", "role": "committed_new_hub",
			"requiredFarmsteadId": Number(debt.farmsteadId), "priority": 140,
			"builderCount": 4, "builderPool": ["food", "food_owned", "farm"] });
		return { ...frame, actions };
	}

	applyPermanentFieldProgressWatchdog(gameState, frame, accessIndex, foodNetwork)
	{
		if (!frame) return frame;
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const economyDesired = frame.economy && frame.economy.derived ? frame.economy.derived.desiredFields : undefined;
		const fallbackDesired = frame.derived ? frame.derived.desiredFields : undefined;
		const built = this.builtByClass(gameState, "Field").length;
		const foundations = this.foundationsByClass(gameState, "Field").length;
		const queued = gameState.ai.queues.field ? gameState.ai.queues.field.countQueuedUnits() : 0;
		const pipeline = built + foundations + queued;
		let idleFoodDebt = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") ||
			    !(ent.isIdle && ent.isIdle()) || ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "food" || job === "food_owned" || job === "farm" || ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true)
				++idleFoodDebt;
		}
		const baseDesired = Math.max(0, Number(economyDesired !== undefined && economyDesired !== null ? economyDesired : fallbackDesired) || 0);
		const crew = Math.max(1, Number(frame.economy && frame.economy.derived && frame.economy.derived.preferredFarmersPerField) || 4);
		const natural = frame.state && frame.state.food || {};
		const naturalRemaining = Math.max(0, Number(natural.totalNaturalRemaining) || 0);
		const naturalRatio = Number.isFinite(Number(natural.territoryNaturalRatio)) ? Number(natural.territoryNaturalRatio) :
			(Number.isFinite(Number(this.lastTerritoryNaturalFoodRatio)) ? Number(this.lastTerritoryNaturalFoodRatio) : 1);
		const naturalSlots = Math.max(0, Number(this.immediateFoodCapacitySlots(gameState, foodNetwork)) || 0);
		const healthyNatural = naturalRemaining > 0 && naturalRatio > Number(policy.territoryNaturalFarmTransitionRatio || 0.25);
		// IT15.6: a one-update idle food worker is NOT proof that a Field is late while
		// healthy berries/fruit remain. Let no-idle overflow use wood and retry natural food.
		// The old IT15.2 override is retained only after the real natural-food transition.
		const idleFieldDebt = !healthyNatural ? idleFoodDebt : 0;
		const desired = Math.max(healthyNatural ? pipeline : baseDesired, idleFieldDebt > 0 ? pipeline + Math.ceil(idleFieldDebt / crew) : 0);
		if (pipeline > Number(this.lastFieldPipeline || 0) || this.lastFieldPipelineProgressAt < -90000)
			this.lastFieldPipelineProgressAt = now;
		this.lastFieldPipeline = pipeline;
		if (desired <= pipeline)
		{
			this.lastFieldPipelineProgressAt = now;
			return frame;
		}
		const deficitSeconds = Math.max(0, Number(natural.foodInfrastructureDeficitSeconds) || 0);
		const foodBank = Math.max(0, Number(gameState.getResources().food) || 0);
		const pressure = idleFieldDebt > 0 ||
			(!healthyNatural && naturalRemaining <= (Number(policy.fieldProgressWatchdogNaturalRemaining) || 120)) ||
			deficitSeconds >= (Number(policy.fieldProgressWatchdogFoodDeficitSeconds) || 12) || foodBank <= 300;
		const forecastFood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		let readyFutureFarmers = 0;
		for (const ent of gameState.getOwnUnits().values())
			if (ent && ent.getMetadata && ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true &&
			    ent.getMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK) === undefined && !Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK))) &&
			    ent.getMetadata(PlayerID, TASK_KEY) === undefined)
				++readyFutureFarmers;
		const forecastFieldPressure = !!(forecastFood && (forecastFood.status === "critical" || forecastFood.status === "short") &&
			readyFutureFarmers >= Math.max(2, Number(policy.futureFarmFieldBuilderMinimum) || 3));
		const watchdogDelay = idleFieldDebt > 0 ? 0 : forecastFieldPressure ? 6 : (Number(policy.fieldProgressWatchdogSeconds) || 24);
		if (!pressure || now - this.lastFieldPipelineProgressAt < watchdogDelay)
			return frame;
		if ((frame.actions || []).some(action => action && action.kind === "field" && (action.type === "BUILD" || action.type === "RESERVE")))
			return frame;
		const capacity = this.farmCapacitySnapshot(gameState, accessIndex);
		if (!capacity.known || Number(capacity.openFieldSlots) <= 0)
			return frame;
		const action = { "type": "BUILD", "kind": "field", "role": "field_progress_watchdog",
			"priority": Number(policy.fieldProgressWatchdogPriority) || 127, "builderCount": 3,
			"builderPool": ["food", "food_owned", "farm"] };
		if (now - (Number(this.lastFieldWatchdogDiag) || -99999) >= 8)
		{
			this.lastFieldWatchdogDiag = now;
			aiWarn("[EXPERT-FIELD-WATCH] force next field pipeline=" + pipeline + "/" + desired +
				" open=" + Number(capacity.openFieldSlots || 0) + " food=" + Math.round(foodBank) +
				" natural=" + Math.round(naturalRemaining) + " ratio=" + naturalRatio.toFixed(2) + " slots=" + naturalSlots + " idleFoodDebt=" + idleFoodDebt +
				" stalled=" + Math.round(now - this.lastFieldPipelineProgressAt) + "s");
		}
		// IT14.95: issuing a request is NOT progress.  The timer is reset only when the
		// real Field pipeline (built + foundation + queued) increases above.  In 14.94 the
		// watchdog could request Field #6, lose that request to crew availability, reset its
		// own timer, and then wait another full interval while food remained critical.
		return { ...frame, "actions": [action, ...(frame.actions || [])] };
	}

	// Resolve the actual site, including supplies missing from a cluster snapshot.
	ownedFruitFor(gameState, ent)
	{
		const ids = decodeFoodSite(ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK));
		return ids.map(id => gameState.getEntityById(Number(id))).filter(e =>
			e && entityPosition(e) && e.resourceSupplyAmount && e.resourceSupplyAmount() > 0 &&
			this.HQ.territoryMap.getOwner(e.position()) === PlayerID && !hasClass(e, "Field") && !hasClass(e, "Animal"));
	}

	keepFruitAssignment(gameState, ent, accessIndex)
	{
		if (!hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") ||
		    !ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK))
			return false;
		const current = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		const supplies = this.ownedFruitFor(gameState, ent).filter(e =>
			getLandAccess(gameState, e) === accessIndex && (e.id() === current || !isSupplyFull(gameState, e)));
		if (!supplies.length)
			return false;
		supplies.sort((a,b) => Number(b.id() === current) - Number(a.id() === current) ||
			SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()));
		const source = supplies[0];
		if (this.depositBeforeResourceRetarget(gameState, ent, "food", "fruit-site"))
			return true;
		ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
		ent.setMetadata(PlayerID, SUPPLY_ID, source.id());
		ent.setMetadata(PlayerID, "gather-type", "food");
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
		const order = this.ensureLegalGatherOrder(gameState, ent, source);
		if (current !== source.id())
			aiWarn("[EXPERT-FRUIT] worker=" + ent.id() + " target=" + source.id() + " status=" + order.status);
		return order.status !== "FAILED";
	}

	applyFutureFarmerFieldCrews(gameState, frame)
	{
		if (!frame || !Array.isArray(frame.actions))
			return frame;
		const policy = mergePolicy();
		const fieldBuildCount = frame.actions.filter(action => action && action.kind === "field" && action.type === "BUILD").length;
		if (!fieldBuildCount)
			return frame;
		const eligible = ent => ent && entityPosition(ent) && ent.getMetadata && ent.isBuilder && ent.isBuilder() &&
			hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry") &&
			!ent.getMetadata(PlayerID, "PartOfArmy") &&
			(ent.getMetadata(PlayerID, "plan") === undefined || ent.getMetadata(PlayerID, "plan") === -1) &&
			!(ent.unitAIState?.() || "").includes(".COMBAT.") &&
			!["transport", TASK_KEY, EXPERT_FUTURE_FARM_TASK, EXPERT_DEFENSE, EXPERT_CIVILIAN_EVAC, FARM_LOCK]
				.some(key => ent.getMetadata(PlayerID, key) !== undefined) &&
			!this.ownedFruitFor(gameState, ent).length && this.workerActualResource(gameState, ent) !== "food";
		const target = Math.max(1, Number(policy.futureFarmFieldBuilderTarget) || 4);
		const normalMinimum = Math.max(1, Math.min(target, Number(policy.futureFarmFieldBuilderMinimum) || 3));
		const emergencyMinimum = Math.max(1, Math.min(normalMinimum, Number(policy.futureFarmFieldBuilderEmergencyMinimum) || 2));
		const bank = gameState.getResources();
		const future = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (eligible(ent) && ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true)
				future.push(ent);
		}
		const foodForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		const naturalRemaining = frame.state && frame.state.food ? Math.max(0, Number(frame.state.food.totalNaturalRemaining) || 0) : 0;
		const emergencyFieldRecovery = fieldBuildCount > 0 && naturalRemaining <=
			(Math.max(0, Number(policy.fieldProgressWatchdogNaturalRemaining) || 120)) && foodForecast &&
			(foodForecast.status === "critical" || foodForecast.status === "short");
		// Recover a normal three-person crew first even in an emergency.  The two-person
		// minimum is only a last-resort launch floor if the map truly cannot provide three.
		// This prevents the watchdog from repeatedly creating a Field action that the crew
		// filter then discards for lack of its own builders.
		const neededPool = fieldBuildCount * normalMinimum;
		if (future.length < neededPool)
		{
			const candidates = [];
			for (const ent of gameState.getOwnUnits().values())
			{
				if (!eligible(ent) || future.includes(ent))
					continue;
				const job = ent.getMetadata(PlayerID, JOB_METADATA);
				const actual = this.workerActualResource(gameState, ent) || jobResourceType(job);
				const stock = this.resourceForecast?.resources?.[actual];
				const idle = ent.isIdle && ent.isIdle();
				if (!idle && (stock?.status === "critical" || stock?.status === "short") &&
				    Number(bank[actual] || 0) < 350)
					continue;
				const score = idle ? 4 : job === "food_owned" ? 3 : stock?.status === "surplus" ? 2 :
					Number(bank[actual] || 0) >= 500 ? 1 : 0;
				candidates.push({ ent, score });
			}
			candidates.sort((a,b) => b.score - a.score || a.ent.id() - b.ent.id());
			for (const item of candidates)
			{
				if (future.length >= neededPool) break;
				future.push(item.ent);
			}
		}
		future.sort((a, b) => {
			const oa = Number(a.getMetadata(PlayerID, CIVILIAN_ORDINAL)) || 99999;
			const ob = Number(b.getMetadata(PlayerID, CIVILIAN_ORDINAL)) || 99999;
			return oa - ob || a.id() - b.id();
		});
		let cursor = 0;
		const actions = [];
		for (const action of frame.actions)
		{
			if (!action || action.kind !== "field" || action.type !== "BUILD")
			{
				actions.push(action);
				continue;
			}
			const natural = frame.state && frame.state.food ? frame.state.food : {};
			const emergency = emergencyFieldRecovery || ((Number(bank.food) || 0) <= (Number(policy.futureFarmFieldEmergencyFoodBank) || 120) &&
				Math.max(0, Number(natural.totalNaturalRemaining) || 0) <= 0);
			const minimum = emergency ? emergencyMinimum : normalMinimum;
			const available = future.length - cursor;
			// Wait only after the existing eligible civilian pool has been checked.
			if (available < minimum)
			{
				if ((Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastFutureFarmCrewWaitDiag) || -99999) >= 8)
				{
					this.lastFutureFarmCrewWaitDiag = Number(gameState.ai.elapsedTime) || 0;
					aiWarn("[EXPERT-FARM-CREW] wait-new-civilians available=" + available + "/" + minimum +
						" role=" + (action.role || "field") +
						" food=" + Math.round(Number(bank.food) || 0));
				}
				continue;
			}
			const otherCrews = Math.min(fieldBuildCount - 1, Math.floor(available / minimum) - 1);
			const count = Math.min(target, available - minimum * otherCrews);
			const selected = future.slice(cursor, cursor + count);
			cursor += count;
			for (const ent of selected)
			{
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
				ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
				ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
			}
			actions.push({ ...action,
				"builderCount": count,
				"requiredBuilderIds": selected.map(ent => ent.id()),
				"builderPool": ["food", "food_owned", "farm"],
				"builderJobPriority": { "farm": 8, "food_owned": 7, "food": 6 }
			});
			if ((Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastFutureFarmCrewDiag) || -99999) >= 6)
			{
				this.lastFutureFarmCrewDiag = Number(gameState.ai.elapsedTime) || 0;
				aiWarn("[EXPERT-FARM-CREW] field role=" + (action.role || "field") +
					" futureBuilders=" + selected.map(ent => ent.id()).join(",") + " stay=farmer");
			}
		}
		return { ...frame, actions };
	}

	applyPhase2SafetyField(gameState, frame, farmCapacity, accessIndex)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		if (!gameState.currentPhase || gameState.currentPhase() !== 1 ||
		    (Number(gameState.ai.elapsedTime) || 0) < (Number(policy.phase2EmergencyFieldExpansionTime) || 330))
			return frame;
		const natural = frame && frame.state && frame.state.food ? frame.state.food : undefined;
		const naturalRatio = natural && Number.isFinite(Number(natural.territoryNaturalRatio)) ? Number(natural.territoryNaturalRatio) : 0;
		const naturalRemaining = natural ? Math.max(0, Number(natural.totalNaturalRemaining) || 0) : 0;
		const target = Math.max(1, Number(policy.phase2AbsoluteMinimumFields) || 6);
		// A controller field task is represented by the field queue before placement and by
		// a foundation after placement. Counting activeFieldTasks as well would double-count
		// that same future field and could falsely satisfy the six-field two-Barracks phase floor.
		const pipeline = this.builtByClass(gameState, "Field").length +
			this.foundationsByClass(gameState, "Field").length +
			(gameState.ai.queues.field ? gameState.ai.queues.field.countQueuedUnits() : 0);
		if (pipeline >= target)
		{
			this.phase2FiveFieldDeadlockSince = -99999;
			return frame;
		}
		const actions = [...(frame.actions || [])];
		let open = farmCapacity && farmCapacity.known ? Math.max(0, Number(farmCapacity.openFieldSlots) || 0) : 0;
		const now = Number(gameState.ai.elapsedTime) || 0;
		// IT14.69: remember only the pathological "exactly one field short and no legal
		// touching slot" state. Normal six-field builds never enter this timer.
		if (pipeline === target - 1 && farmCapacity && farmCapacity.known && open <= 0)
		{
			if (!Number.isFinite(Number(this.phase2FiveFieldDeadlockSince)) || this.phase2FiveFieldDeadlockSince < -90000)
				this.phase2FiveFieldDeadlockSince = now;
		}
		else
			this.phase2FiveFieldDeadlockSince = -99999;
		// Track missing capacity even with one barracks and untouched berries.
		// Keep the existing rules for forcing actual field construction.
		if (this.builtByClass(gameState, "Barracks").length < 2 ||
		    (naturalRemaining > 0 && naturalRatio > Number(policy.territoryNaturalFarmTransitionRatio || 0.25)))
			return frame;
		if (open <= 0)
		{
			const farmsteadPipeline = this.builtByClass(gameState, "Farmstead").length + this.foundationsByClass(gameState, "Farmstead").length;
			// IT15.8.1: before another Farmstead, run one last existing-hub rescan after
			// expiring old transient field failures. If a legal compact slot reappears,
			// fill it instead of buying a new food hub.
			if (farmsteadPipeline >= 1 && farmsteadPipeline < Math.max(1, Number(policy.maximumFarmsteads) || 3))
			{
				const rescanned = this.rescanExistingFarmCapacityBeforeThirdHub(gameState, accessIndex, farmCapacity);
				open = rescanned && rescanned.known ? Math.max(0, Number(rescanned.openFieldSlots) || 0) : 0;
				if (open > 0)
				{
					const existingField = actions.find(action => action && action.kind === "field");
					if (existingField) existingField.priority = Math.max(Number(existingField.priority) || 0, Number(policy.phase2SafetyFieldPriority) || 125);
					else actions.push({ "type": "BUILD", "kind": "field", "role": "pre_third_hub_repack",
						"priority": Number(policy.phase2SafetyFieldPriority) || 125, "builderCount": Number(policy.phase2SafetyFieldBuilders) || 2,
						"builderPool": ["food", "food_owned", "farm"] });
					return { ...frame, actions };
				}
			}
			if (farmsteadPipeline >= Math.max(1, Number(policy.maximumFarmsteads) || 3))
				return frame;
			const existing = actions.find(action => action && action.kind === "farmstead");
			if (existing)
				existing.priority = Math.max(Number(existing.priority) || 0, Number(policy.phase2SafetyHubPriority) || 126);
			else
				actions.push({ "type": "BUILD", "kind": "farmstead", "role": "farm_hub_deadlock",
					"priority": Number(policy.phase2SafetyHubPriority) || 126, "builderCount": 3,
					"builderPool": ["food", "food_owned", "farm"] });
		}
		else
		{
			const existing = actions.find(action => action && action.kind === "field");
			if (existing)
				existing.priority = Math.max(Number(existing.priority) || 0, Number(policy.phase2SafetyFieldPriority) || 125);
			else
				actions.push({ "type": "BUILD", "kind": "field", "role": "phase2_safety",
					"priority": Number(policy.phase2SafetyFieldPriority) || 125,
					"builderCount": Number(policy.phase2SafetyFieldBuilders) || 2,
					"builderPool": ["food", "food_owned", "farm"] });
		}
		if (now - (Number(this.lastPhaseSafetyDiag) || -99999) >= 8)
		{
			this.lastPhaseSafetyDiag = now;
			aiWarn("[EXPERT-PHASE-SAFETY] pipeline=" + pipeline + "/" + target + " open=" + open +
				" action=" + (open > 0 ? "field" : "new-farmstead"));
		}
		return { ...frame, actions };
	}

	phase2Readiness(gameState, frame)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const info = this.phaseTechInfo(gameState);
		if (!info)
			return { "ready": false, "state": gameState.currentPhase && gameState.currentPhase() > 1 ? "complete" : "unavailable", "reason": "not in Village phase" };
		const now = Number(gameState.ai.elapsedTime) || 0;
		const pop = gameState.getPopulation();
		const fields = this.builtByClass(gameState, "Field").length;
		const fieldPipeline = fields + this.foundationsByClass(gameState, "Field").length +
			(gameState.ai.queues.field ? gameState.ai.queues.field.countQueuedUnits() : 0);
		const barracks = this.builtByClass(gameState, "Barracks").length;
		const resources = gameState.getResources();
		const coverage = this.phaseCostCoverage(resources, info.cost);
		const naturalRemaining = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.totalNaturalRemaining) || 0) : 0;
		const naturalRunway = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.naturalRunwaySeconds) || 0) : 0;
		const naturalRatio = frame && frame.state && frame.state.food && Number.isFinite(Number(frame.state.food.territoryNaturalRatio)) ?
			Number(frame.state.food.territoryNaturalRatio) : 0;
		const naturalTransitionHealthy = naturalRemaining > 0 && naturalRatio > Number(policy.territoryNaturalFarmTransitionRatio || 0.25);
		const naturalInfrastructureHealthy = naturalTransitionHealthy || (naturalRemaining >= policy.naturalFoodInfrastructureRemaining &&
			naturalRunway >= policy.naturalFoodInfrastructureRunwaySeconds);
		const foodInfrastructureHealthy = fieldPipeline >= policy.phase2PreferredFields || naturalInfrastructureHealthy;
		const lateFoodFloor = fieldPipeline >= policy.phase2LateMinimumFields || naturalInfrastructureHealthy;
		const absoluteFoodFloor = fieldPipeline >= policy.phase2AbsoluteMinimumFields || naturalInfrastructureHealthy;
		const openFieldSlots = frame && frame.state && frame.state.food ? Math.max(0, Number(frame.state.food.openFieldSlots) || 0) : 0;
		const foodDeficitSeconds = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.foodInfrastructureDeficitSeconds) || 0) : 0;
		const deadlockFoodFloor = fieldPipeline >= (Number(policy.phase2DeadlockEscapeMinimumFields) || 2) &&
			openFieldSlots <= 0 && naturalRemaining <= (Number(policy.phase2DeadlockEscapeNaturalFood) || 100) &&
			foodDeficitSeconds >= (Number(policy.phase2DeadlockEscapeFoodDeficitSeconds) || 180);
		const fiveFieldDeadlockAge = this.phase2FiveFieldDeadlockSince > -90000 ?
			Math.max(0, now - Number(this.phase2FiveFieldDeadlockSince)) : 0;
		const fiveFieldLayoutEscape = fieldPipeline === Math.max(1, (Number(policy.phase2AbsoluteMinimumFields) || 6) - 1) &&
			openFieldSlots <= 0 && naturalRemaining <= (Number(policy.phase2DeadlockEscapeNaturalFood) || 100) &&
			now >= (Number(policy.phase2FiveFieldLayoutEscapeTime) || 480) &&
			fiveFieldDeadlockAge >= (Number(policy.phase2FiveFieldLayoutEscapeSeconds) || 30) &&
			(Number(this.farmsteadPlacementFailures) || 0) >= (Number(policy.phase2FiveFieldLayoutEscapeMinimumFailures) || 3);
		const productionReady = barracks >= 2;
		const phaseDoctrine = this.ensureStrategicDoctrine(gameState);
		// IT14.99: "Late P1 Timing Rush" owns its timing window. The generic seven-minute
		// Town lane used to reserve phase resources at ~7:45 and cancel the rush before its
		// army could leave. Hold ALL ordinary P2 lanes until the rush launches, is explicitly
		// abandoned, or reaches its 9:30 opportunity deadline.
		const attackManager = this.HQ && this.HQ.attackManager;
		const lateP1Deadline = Number(policy.expertLateP1RushOpportunityDeadline) || 570;
		const lateP1PhaseHold = phaseDoctrine && phaseDoctrine.id === "late_p1_rush" &&
			now < lateP1Deadline && !(attackManager && (attackManager.expertRushHasLaunched || attackManager.expertRushRecoveryMode));
		if (lateP1PhaseHold)
			return {
				ready: false, state: "rush-hold",
				reason: `Late-P1 owns P1 through ${Math.round(lateP1Deadline)}s; t=${Math.round(now)} pop=${pop} barracks=${barracks}`,
				name: info.name, cost: info.cost, coverage, fields, fieldPipeline, barracks, pop, time: now
			};
		// IT14.81 P3 hard safety: farm geometry is allowed to affect HOW cleanly the
		// boom transitions, but it may never trap the P3 doctrine in Village forever.
		// Normal P3 still targets the ordinary 6-8 Field Town timing.  If by 7:30 we
		// already have two Barracks, 80+ pop and four permanent Fields with natural food
		// essentially exhausted, queue Town and let the existing barter/recovery layer
		// fund the phase instead of waiting for an impossible fifth/sixth placement.
		const woodScarcityPhaseEscape = this.strategyWoodPivot && barracks >= 1 &&
			(fieldPipeline >= (Number(policy.strategyWoodPivotPhase2MinimumFields) || 4) || naturalInfrastructureHealthy) &&
			now >= (Number(policy.strategyWoodPivotPhase2MinimumTime) || 300) &&
			pop >= (Number(policy.strategyWoodPivotPhase2MinimumPopulation) || 55) &&
			coverage >= (Number(policy.strategyWoodPivotPhase2CostCoverage) || 0.65);
		const p3GeometryPhaseEscape = phaseDoctrine && phaseDoctrine.id === "p3_boom_all_in" && productionReady &&
			fieldPipeline >= 4 && now >= 450 && pop >= 80 && naturalRemaining <= 200;
		// IT14.71 alternate build: preserve the normal 2-Barracks => 6-field rule.
		// If terrain repeatedly defeats the dedicated six-field food-block search,
		// a ONE-Barracks economy with four actual fields may take a controlled fast P2
		// rather than remain in Village forever. This is intentionally a different build.
		const oneBarracksFourFieldEscape = barracks === 1 &&
			fieldPipeline >= (Number(policy.phase2OneBarracksLayoutEscapeMinimumFields) || 4) &&
			openFieldSlots <= 0 &&
			naturalRemaining <= (Number(policy.phase2DeadlockEscapeNaturalFood) || 100) &&
			now >= (Number(policy.phase2OneBarracksLayoutEscapeTime) || 480) &&
			pop >= (Number(policy.phase2OneBarracksLayoutEscapeMinimumPopulation) || 90) &&
			coverage >= (Number(policy.phase2OneBarracksLayoutEscapeCostCoverage) || 0.65) &&
			(Number(this.farmsteadPlacementFailures) || 0) >= (Number(policy.phase2OneBarracksLayoutEscapeMinimumFailures) || 6);
		// IT14.72: 14.71 exposed a missing salvage state. Two Barracks + four
		// fields could fail every three-slot Farmstead search forever, while the one-
		// Barracks and five-field escape lanes were both inapplicable. Preserve six
		// fields as the normal contract, but after sustained, proven placement failure
		// allow Town so a human cannot win simply by waiting for the AI to starve in P1.
		const twoBarracksFourFieldEscape = barracks >= 2 &&
			fieldPipeline >= (Number(policy.phase2TwoBarracksFourFieldEscapeMinimumFields) || 4) &&
			fieldPipeline < (Number(policy.phase2AbsoluteMinimumFields) || 6) &&
			openFieldSlots <= 0 &&
			naturalRemaining <= (Number(policy.phase2TwoBarracksFourFieldEscapeNaturalFood) || 200) &&
			now >= (Number(policy.phase2TwoBarracksFourFieldEscapeTime) || 540) &&
			pop >= (Number(policy.phase2TwoBarracksFourFieldEscapeMinimumPopulation) || 90) &&
			coverage >= (Number(policy.phase2TwoBarracksFourFieldEscapeCostCoverage) || 0.60) &&
			(Number(this.farmsteadPlacementFailures) || 0) >= (Number(policy.phase2TwoBarracksFourFieldEscapeMinimumFailures) || 8);
		// IT14.74: healthy >25% combined natural food substitutes for the old six-Field
		// Barracks/phase insurance floor. Once the transition opens, permanent capacity
		// becomes authoritative again.
		const twoBarracksFieldFloor = naturalTransitionHealthy || fieldPipeline >= (Number(policy.phase2AbsoluteMinimumFields) || 6);

		let ready = false;
		let lane = "waiting";
		if (productionReady && twoBarracksFieldFloor && foodInfrastructureHealthy && now >= policy.phase2ExceptionalTime &&
		    pop >= policy.phase2ExceptionalPopulation && coverage >= policy.phase2ExceptionalCostCoverage)
			ready = true, lane = "exceptional";
		else if (productionReady && twoBarracksFieldFloor && foodInfrastructureHealthy && now >= policy.phase2NormalTime &&
		         pop >= policy.phase2NormalPopulation && coverage >= policy.phase2NormalCostCoverage)
			ready = true, lane = "normal";
		else if (productionReady && twoBarracksFieldFloor && foodInfrastructureHealthy && now >= policy.phase2MatureTime &&
		         pop >= policy.phase2MaturePopulation)
			ready = true, lane = "mature";
		else if (productionReady && twoBarracksFieldFloor && absoluteFoodFloor &&
		         now >= policy.phase2AbsoluteTime && pop >= policy.phase2AbsolutePopulation)
			ready = true, lane = "absolute-7m";
		else if (woodScarcityPhaseEscape)
			ready = true, lane = "wood-scarcity-pivot";
		else if (barracks === 1 && fields === 5 && fieldPipeline === 5 && now >= 480 && pop >= 90 &&
		         frame && frame.state && frame.state.food && frame.state.food.fieldCapacityKnown &&
		         openFieldSlots === 0 && fiveFieldDeadlockAge >= 30 &&
		         (coverage >= 0.85 || now >= 540))
			ready = true, lane = "one-barracks-five-field-recovery";
		else if (p3GeometryPhaseEscape)
			ready = true, lane = "p3-geometry-failsafe";
		else if (productionReady && fiveFieldLayoutEscape && pop >= policy.phase2AbsolutePopulation)
			ready = true, lane = "five-field-layout-failsafe";
		else if (twoBarracksFourFieldEscape)
			ready = true, lane = "two-barracks-four-field-layout-failsafe";
		else if (oneBarracksFourFieldEscape)
			ready = true, lane = "one-barracks-four-field-layout-failsafe";
		else if (productionReady && deadlockFoodFloor &&
		         now >= (Number(policy.phase2DeadlockEscapeTime) || 540) && pop >= policy.phase2AbsolutePopulation)
			ready = true, lane = "food-deadlock-escape";
		else if (productionReady && twoBarracksFieldFloor && lateFoodFloor && now >= policy.phase2LateTime &&
		         pop >= policy.phase2LatePopulation)
			ready = true, lane = "late";
		else if (productionReady && twoBarracksFieldFloor && lateFoodFloor && now >= policy.phase2ExceptionalTime &&
		         (now >= policy.phase2OverdueTime || pop >= policy.phase2OverduePopulation))
			ready = true, lane = "overdue";

		const threat = ready ? this.majorPhaseThreat(gameState) : { "major": false, "foes": 0 };
		if (ready && threat.major)
			return {
				ready: false, state: "threat-hold",
				reason: `P2 ready but ${threat.foes} invading units are near the core; fight first`,
				name: info.name, cost: info.cost, coverage, fields, fieldPipeline, barracks, pop, time: now, threat: threat.foes
			};

		return {
			ready: ready && info.canResearch,
			state: ready ? (info.canResearch ? lane : "blocked-no-researcher") : "waiting",
			reason: `t=${Math.round(now)} pop=${pop} fields=${fields}/${fieldPipeline} natural=${Math.round(naturalRemaining)} runway=${Math.round(naturalRunway)}s barracks=${barracks} coverage=${coverage.toFixed(2)} canResearch=${info.canResearch}`,
			name: info.name, cost: info.cost, coverage, fields, fieldPipeline, barracks, pop, time: now
		};
	}

	phase2QueuedPlan(queues)
	{
		if (!queues || !queues.majorTech || !Array.isArray(queues.majorTech.plans))
			return undefined;
		return queues.majorTech.plans.find(plan => plan && plan.metadata && plan.metadata.expertPhase2);
	}

	phase2PlanShortfall(gameState, plan)
	{
		const resources = gameState.getResources();
		let cost = {};
		try { cost = plan && plan.getCost ? plan.getCost() : {}; }
		catch (e) { cost = {}; }
		const out = {};
		for (const generic of ["food", "wood", "stone", "metal"])
			out[generic] = Math.max(0, (Number(cost && cost[generic]) || 0) - (Number(resources && resources[generic]) || 0));
		return out;
	}

	refreshPhase2QueueWatchdog(gameState, queues)
	{
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!gameState.currentPhase || gameState.currentPhase() !== 1)
		{
			this.phaseWoodCrisis = false;
			this.phase2Shortfall = { food: 0, wood: 0, stone: 0, metal: 0 };
			this.phase2QueuedAt = -99999;
			return;
		}
		const nextPhase = gameState.getPhaseName ? gameState.getPhaseName(2) : undefined;
		if (nextPhase && gameState.isResearching && gameState.isResearching(nextPhase))
		{
			this.phaseWoodCrisis = false;
			this.phase2Shortfall = { food: 0, wood: 0, stone: 0, metal: 0 };
			this.phase2QueuedAt = -99999;
			return;
		}
		const plan = this.phase2QueuedPlan(queues);
		if (!plan)
		{
			this.phaseWoodCrisis = false;
			this.phase2Shortfall = { food: 0, wood: 0, stone: 0, metal: 0 };
			this.phase2QueuedAt = -99999;
			return;
		}
		if (!plan.metadata)
			plan.metadata = {};
		let queuedAt = Number(plan.metadata.expertPhaseQueuedAt);
		if (!Number.isFinite(queuedAt))
		{
			queuedAt = now;
			plan.metadata.expertPhaseQueuedAt = now;
		}
		this.phase2QueuedAt = queuedAt;
		this.phase2Shortfall = this.phase2PlanShortfall(gameState, plan);
		const waited = Math.max(0, now - queuedAt);
		const stall = waited >= (Number(mergePolicy().phase2QueueStallSeconds) || 8);
		this.phaseWoodCrisis = stall && this.phase2Shortfall.wood > 0;
		if (stall && Object.values(this.phase2Shortfall).some(value => value > 0) && now - this.lastPhaseStallDiag >= 8)
		{
			this.lastPhaseStallDiag = now;
			aiWarn("[EXPERT-PHASE] STALLED waited=" + Math.round(waited) + "s shortfall=" +
				["food", "wood", "stone", "metal"].map(g => g + "=" + Math.round(this.phase2Shortfall[g] || 0)).join("/") +
				(this.phaseWoodCrisis ? " recovery=WOOD" : ""));
		}
	}

	updateWoodContinuityWatchdog(gameState, workers, woodsite)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const delivered = this.measureDeliveredWoodIncome(gameState);
		const actual = this.actualWorkerOrders(gameState);
		const enoughWorkers = (Number(workers && workers.wood) || 0) >= (Number(policy.woodIncomeWatchMinimumWorkers) || 8);
		const zeroActiveWood = enoughWorkers && (Number(actual.wood) || 0) === 0;
		if (zeroActiveWood)
		{
			if (!Number.isFinite(Number(this.woodZeroActiveSince)) || this.woodZeroActiveSince < -90000)
				this.woodZeroActiveSince = now;
		}
		else
			this.woodZeroActiveSince = -99999;
		const hardZeroSeconds = zeroActiveWood && this.woodZeroActiveSince > -90000 ? now - this.woodZeroActiveSince : 0;
		this.woodZeroActiveSeconds = hardZeroSeconds;
		const hardZeroStall = hardZeroSeconds >= 8;
		const lowOrNoActiveWood = zeroActiveWood ||
			(Number(woodsite && woodsite.localWoodAmount) || 0) <= (Number(policy.woodExpansionAmount) || 1200);
		const sinceDelivery = Number.isFinite(Number(this.woodLastDeliveryAt)) ? now - Number(this.woodLastDeliveryAt) : 0;
		const forecastWood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		const forecastComfortable = !!(forecastWood && (forecastWood.status === "surplus" || forecastWood.status === "balanced") &&
			forecastWood.bank >= Math.max(Number(forecastWood.dynamicCeiling) || 0, Number(policy.resourceJobEmergencyWoodBank) || 250));
		// IT14.91: zero current lumber deliveries are not a crisis while the bank plus
		// accessible stock already covers projected spending. This removes the Arctic
		// "7k wood but WOOD STALLED" false alarm without weakening true low-runway cases.
		this.woodIncomeStalled = !forecastComfortable && !!(hardZeroStall || (delivered.measured && enoughWorkers && lowOrNoActiveWood &&
			sinceDelivery >= (Number(policy.woodIncomeStallSeconds) || 12)));
		if (this.woodIncomeStalled && now - this.lastWoodStallDiag >= 10)
		{
			this.lastWoodStallDiag = now;
			aiWarn("[EXPERT-WOOD] STALLED desired=" + (Number(workers.wood) || 0) + " actual=" + (Number(actual.wood) || 0) +
				" local=" + Math.round(Number(woodsite.localWoodAmount) || 0) + " delivered=" + delivered.rate.toFixed(2) +
				" lastDelivery=" + Math.round(sinceDelivery) + "s zeroActive=" + Math.round(hardZeroSeconds) + "s");
		}
		return { delivered, actual };
	}

	applyWoodEmergencyLevel2(gameState, accessIndex, workers, actual)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!this.woodIncomeStalled || this.woodZeroActiveSeconds < (Number(policy.woodEmergencyLevel2Seconds) || 12) ||
		    now - (Number(this.lastWoodEmergencyLevel2At) || -99999) < 4)
			return 0;
		const current = Math.max(0, Number(actual && actual.wood) || 0);
		const desired = Math.max(0, Number(workers && workers.wood) || 0);
		const target = Math.max(1, Math.min(Number(policy.woodEmergencyLevel2TargetWorkers) || 20, Math.max(desired, 8)));
		let needed = Math.max(0, target - current);
		if (!needed)
			return 0;

		const foodBank = Number(gameState.getResources().food) || 0;
		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) || hasClass(ent, "Cavalry") ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "PartOfArmy") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined ||
			    ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK))
				continue;
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			if (state.includes(".COMBAT."))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood" || job === "chicken")
				continue;
			const lockedField = Number(ent.getMetadata(PlayerID, FARM_LOCK));
			if (Number.isFinite(lockedField) && foodBank < 1800)
				continue;
			const idle = ent.isIdle && ent.isIdle() ? 0 : 1;
			const jobRank = job === "stone" || job === "metal" ? 0 :
				job === undefined || job === null ? 1 : job === "food_owned" ? 2 : job === "farm" ? 4 : 3;
			candidates.push({ ent, idle, jobRank });
		}
		candidates.sort((a, b) => a.idle - b.idle || a.jobRank - b.jobRank || a.ent.id() - b.ent.id());
		const limit = Math.min(needed, Math.max(1, Number(policy.woodEmergencyLevel2ReassignBatch) || 12), candidates.length);
		let moved = 0;
		for (const item of candidates.slice(0, limit))
		{
			const ent = item.ent;
			const job = hasClass(ent, "CitizenSoldier") ? "citizenSoldierWood" : "wood";
			if (!this.setDesiredJob(gameState, ent, job))
				continue;
			if (this.assignEmergencyWood(gameState, ent, accessIndex))
				++moved;
		}
		if (moved)
		{
			this.lastWoodEmergencyLevel2At = now;
			aiWarn("[EXPERT-WOOD-L2] forced=" + moved + " target=" + target + " actual=" + current +
				" zeroActive=" + Math.round(this.woodZeroActiveSeconds) + "s foodBank=" + Math.round(foodBank));
		}
		return moved;
	}

	resetPhaseWoodRecoveryPriority(gameState, queues)
	{
		if (!gameState.ai || !gameState.ai.queueManager)
			return;
		// IT14.54: never broadly demote the phase queue. While the Expert Town plan is
		// actually waiting, keep its established 1100 priority; only the exact cost of one
		// authorized recovery Storehouse may be borrowed from its sticky account. Once the
		// phase plan starts/leaves the queue, return majorTech to Petra's normal priority.
		const phaseWaiting = !!this.phase2QueuedPlan(queues || gameState.ai.queues);
		gameState.ai.queueManager.changePriority("majorTech", phaseWaiting ?
			Math.max(this.HQ.Config.priorities.majorTech || 1, 1100) : (this.HQ.Config.priorities.majorTech || 700));
		// Priorities are sticky too. Reset dropsites before the new frame; current actions
		// (including a recovery Storehouse) will raise it again later in this update.
		gameState.ai.queueManager.changePriority("dropsites", this.HQ.Config.priorities.dropsites || 950);
	}

	fundPhaseWoodRecoveryStorehouse(gameState, queues)
	{
		if (!this.phaseWoodCrisis || !this.phase2QueuedPlan(queues) || !gameState.ai ||
		    !gameState.ai.queueManager || !gameState.ai.queues || !gameState.ai.queues.dropsites)
			return false;
		const queue = gameState.ai.queues.dropsites;
		const plans = queue.plans || [];
		let index = plans.findIndex(candidate => candidate && candidate.metadata &&
			candidate.metadata.expertDecisionLayer && candidate.metadata.expertDecisionKind === "storehouse" &&
			candidate.metadata.expertDecisionRole === "expansion");
		// A pre-existing Expert Storehouse may already be occupying this one-at-a-time lane.
		// Funding it still breaks the queue deadlock; a dedicated forest expansion can follow.
		if (index < 0)
			index = plans.findIndex(candidate => candidate && candidate.metadata &&
				candidate.metadata.expertDecisionLayer && candidate.metadata.expertDecisionKind === "storehouse");
		if (index < 0)
			return false;
		const plan = plans[index];
		if (typeof plan.getCost !== "function")
			return false;
		if (index > 0)
		{
			plans.splice(index, 1);
			plans.unshift(plan);
		}

		const manager = gameState.ai.queueManager;
		if (!manager.accounts || !manager.accounts.majorTech || !manager.accounts.dropsites ||
		    typeof manager.transferAccounts !== "function")
			return false;
		const cost = plan.getCost();
		const phaseWoodShortfall = Math.max(0, Number(this.phase2Shortfall.wood) || 0);
		const bridgeLimit = Math.max(1, Number(mergePolicy().phaseWoodBridgeShortfall) || 25);
		if (phaseWoodShortfall > 0 && phaseWoodShortfall <= bridgeLimit)
		{
			// The IT14.53 failure was literally 298/300 wood. Do not turn a two-wood
			// phase shortfall into a 102-wood shortfall by paying for the new Storehouse first.
			// Keep the recovery plan queued, but let emergency long-haul lumber deliveries
			// finish Town Phase before the dropsite claims fresh wood.
			manager.changePriority("dropsites", this.HQ.Config.priorities.dropsites || 950);
			return false;
		}
		const beforeWood = Number(manager.accounts.dropsites.wood) || 0;
		manager.transferAccounts(cost, "majorTech", "dropsites");
		const afterWood = Number(manager.accounts.dropsites.wood) || 0;
		const movedWood = Math.max(0, afterWood - beforeWood);
		if (movedWood > 0)
			aiWarn("[EXPERT-PHASE] recovery-fund majorTech->dropsites wood=" + Math.round(movedWood) +
				" storehouseCost=" + Math.round(Number(cost.wood) || 0) +
				" phaseShortfall=" + Math.round(Number(this.phase2Shortfall.wood) || 0));
		// The construction was explicitly authorized as the phase-recovery action. Give that
		// one queue enough priority to start promptly, without exposing the rest of the phase
		// reservation to houses, ordinary techs or military spending.
		manager.changePriority("dropsites", Math.max(this.HQ.Config.priorities.dropsites || 1, 1250));
		return movedWood > 0;
	}

	researchExpertPhase2(gameState, queues, frame)
	{
		if (!queues || !queues.majorTech)
			return false;
		if (gameState.currentPhase && gameState.currentPhase() !== 1)
		{
			this.lastPhase2Decision = { "state": "complete", "reason": "Town phase reached" };
			return false;
		}
		const nextPhase = gameState.getPhaseName ? gameState.getPhaseName(2) : undefined;
		if (nextPhase && gameState.isResearching && gameState.isResearching(nextPhase))
		{
			this.lastPhase2Decision = { "state": "researching", "reason": nextPhase + " is in progress" };
			return true;
		}
		if (queues.majorTech.hasQueuedUnits())
		{
			this.lastPhase2Decision = this.phaseWoodCrisis ?
				{ "state": "stalled-wood", "reason": "queued phase is waiting for " + Math.round(this.phase2Shortfall.wood || 0) + " wood" } :
				{ "state": "queued", "reason": "phase research already queued" };
			return true;
		}
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		// IT14.38: the economic temple is still built aggressively after Barracks #2,
		// but never hold Town phase hostage for it. IT14.37 spent ~2.5 minutes in
		// temple-hold and the temple still completed only after P2. Phase progression
		// and temple construction are independent lanes.
		const decision = this.phase2Readiness(gameState, frame);
		this.lastPhase2Decision = decision;
		if (!decision.ready)
			return false;

		// IT14.57 Athens P2-Tech-Push soft hold: if the Village Forge is already being
		// built, give it a short chance to expose/queue Melee I before Town. Never hold
		// beyond the absolute phase timing; a failed Forge attempt must not derail P2.
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const athensForgeCommitted = this.specialStructurePipeline(gameState, "forge") > 0 ||
			(frame && frame.actions || []).some(action => action && action.kind === "forge" && action.role === "athens_p1_forge");
		if (gameState.getPlayerCiv() === "athen" && doctrine && doctrine.id === "p2_tech_push" &&
		    now < (Number(policy.phase2AbsoluteTime) || 420) && athensForgeCommitted)
		{
			const melee = "citystate/city_state_attack_melee_01";
			const meleeQueue = gameState.ai.queues && gameState.ai.queues.expertAthensP1Melee;
			const committed = (gameState.isResearched && gameState.isResearched(melee)) ||
				(gameState.isResearching && gameState.isResearching(melee)) || !!(meleeQueue && meleeQueue.hasQueuedUnits());
			if (!committed)
			{
				this.lastPhase2Decision = { ...decision, state: "athens-p1-melee-hold",
					reason: "Village Forge in pipeline; brief hold for Athens Melee I before absolute Town timing" };
				return false;
			}
		}
		const plan = new ResearchPlan(gameState, decision.name, true);
		if (!plan)
			return false;
		plan.metadata = { "expertDecisionLayer": true, "expertPhase2": true, "lane": decision.state,
			"expertPhaseQueuedAt": now };
		this.phase2QueuedAt = now;
		plan.queueToReset = "majorTech";
		queues.majorTech.addPlan(plan);
		this.HQ.phasing = 2;
		// Phase reservation beats normal population/military spending once the economy has
		// proven it is mature enough. This converts P1 surplus into new spending options.
		gameState.ai.queueManager.changePriority("majorTech", Math.max(this.HQ.Config.priorities.majorTech || 1, 1100));
		aiWarn("[EXPERT-PHASE] queued " + decision.name + " lane=" + decision.state + " " + decision.reason);
		return true;
	}

	researchExpertP3Commitment(gameState, queues)
	{
		if (!gameState || !queues || !queues.majorTech || !gameState.currentPhase ||
		    gameState.currentPhase() !== 2 || !gameState.getPhaseName || !gameState.ai || !gameState.ai.queueManager)
			return false;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine || doctrine.id !== "p3_boom_all_in")
			return false;
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < (Number(policy.expertP3CommitMinimumTime) || 720) ||
		    gameState.getPopulation() < (Number(policy.expertP3CommitMinimumPopulation) || 100))
			return false;
		const city = gameState.getPhaseName(3);
		if (!city || gameState.isResearching && gameState.isResearching(city))
			return !!city;
		if (queues.majorTech.hasQueuedUnits())
			return !!(Array.isArray(queues.majorTech.plans) && queues.majorTech.plans.some(plan => plan && plan.type === city));

		// The available-tech list is the authoritative prerequisite check. Once City is
		// exposed, queue it immediately so majorTech owns the bank instead of allowing
		// Fields, houses, or optional research to consume the intended all-in resources.
		const available = new Map(gameState.findAvailableTech ? gameState.findAvailableTech() || [] : []);
		if (!available.has(city))
			return false;
		const plan = new ResearchPlan(gameState, city, true);
		if (!plan)
			return false;
		plan.metadata = { "expertDecisionLayer": true, "expertPhase3": true,
			"expertPhaseQueuedAt": now, "lane": "p3-all-in-commitment" };
		plan.queueToReset = "majorTech";
		queues.majorTech.addPlan(plan);
		this.HQ.phasing = 3;
		gameState.ai.queueManager.changePriority("majorTech", Math.max(this.HQ.Config.priorities.majorTech || 1, 1125));
		aiWarn("[EXPERT-PHASE] queued " + city + " lane=p3-all-in-commitment t=" + Math.round(now) +
			" pop=" + gameState.getPopulation());
		return true;
	}

	lineObstructionPenalty(obstructionMap, from, to)
	{
		if (!obstructionMap || !Array.isArray(from) || !Array.isArray(to))
			return 0;
		const data = obstructionMap.map || obstructionMap.data;
		const width = Number(obstructionMap.width);
		const cellSize = Number(obstructionMap.cellSize);
		if (!data || !Number.isFinite(width) || !Number.isFinite(cellSize) || cellSize <= 0)
			return 0;
		const dist = Math.sqrt(SquareVectorDistance(from, to));
		const steps = Math.max(2, Math.ceil(dist / cellSize));
		let blocked = 0;
		for (let i = 2; i <= steps - 2; ++i)
		{
			const t = i / steps;
			const x = from[0] + (to[0] - from[0]) * t;
			const z = from[1] + (to[1] - from[1]) * t;
			const mx = Math.floor(x / cellSize);
			const mz = Math.floor(z / cellSize);
			if (mx < 0 || mz < 0 || mx >= width || mz >= width)
				continue;
			const value = data[mx + mz * width];
			if (Number(value) < 255)
				++blocked;
		}
		return blocked;
	}

	ensureInitialWoodSelection(gameState, cc, accessIndex)
	{
		if (this.initialWoodSelection && this.initialWoodSelection.position)
			return;
		const policy = mergePolicy();
		// Neutral forest belongs in expansion planning only.
		const trees = collectInitialWoodCandidates(gameState, {
			"getLandAccess": getLandAccess,
			"isSupplyFull": isSupplyFull,
			"territoryMap": this.HQ.territoryMap,
			"anchorPosition": cc.position(),
			"accessIndex": accessIndex,
			"playerId": PlayerID,
			"searchRadius": Number(policy.openingWoodSearchRadius) || 180,
			"allowNeutralWood": false,
			"frontierWoodDistance": Number(policy.frontierWoodRecognitionDistance) || 25
		});
		const choose = candidates => selectInitialWoodWorksite(candidates, cc.position(), {
			"radius": Number(policy.openingWoodClusterRadius) || 40,
			"approachWeight": Number(policy.openingWoodApproachWeight) || 0.35,
			"dropWeight": Number(policy.openingWoodDropWeight) || 6,
			"treeCountWeight": Number(policy.openingWoodTreeCountWeight) || 16,
			"continuationLinkDistance": Number(policy.openingWoodContinuationLinkDistance) || 28,
			"continuationReach": Number(policy.openingWoodContinuationReach) || 110,
			"continuationWeight": Number(policy.openingWoodContinuationWeight) || 0.65
		});
		let selection = choose(trees);
		const legalRadius = Math.max(12, Number(policy.openingWoodLegalPlacementRadius) || 32);
		const legalDistances = [];
		for (let distance = 0; distance <= legalRadius + 0.001; distance += 4)
			legalDistances.push(distance);
		const treeById = new Map(trees.map(tree => [Number(tree.id), tree]));
		const annotate = site =>
		{
			if (!site || !Array.isArray(site.position))
				return undefined;
			const placementCandidates = initialStorehousePlacementCandidates(
				{ "action": "SELECT_INITIAL_WOODSITE", ...site },
				{ "distances": legalDistances, "angleCount": 32 });
			let legalPosition, legalOffset = Infinity;
			for (const position of placementCandidates)
			{
				if (this.HQ.territoryMap.getOwner(position) !== PlayerID ||
				    gameState.ai.accessibility.getAccessValue(position) !== accessIndex)
					continue;
				const offset = Math.sqrt(SquareVectorDistance(site.position, position));
				if (offset < legalOffset)
				{
					legalOffset = offset;
					legalPosition = position;
				}
			}
			if (!legalPosition)
				return undefined;
			let ownWood = 0, neutralWood = 0;
			for (const id of site.forestTreeIds && site.forestTreeIds.length ? site.forestTreeIds : site.treeIds || [])
			{
				const tree = treeById.get(Number(id));
				if (!tree) continue;
				if (Number(tree.territoryOwner) === 0) neutralWood += Math.max(0, Number(tree.remaining) || 0);
				else if (Number(tree.territoryOwner) === PlayerID) ownWood += Math.max(0, Number(tree.remaining) || 0);
			}
			const minimum = Math.max(1, Number(policy.openingWoodMinimumSustainableAmount) || 800);
			return { ...site, legalStorehousePosition: [...legalPosition], legalStorehouseOffset: legalOffset,
				ownWoodAmount: ownWood, neutralWoodAmount: neutralWood,
				sustainable: ownWood >= minimum,
				effectiveOpeningScore: (Number(site.score) || 0) - legalOffset * (Number(policy.openingWoodLegalOffsetWeight) || 6) };
		};

		let ranked = selection && selection.position ? (selection.ranked && selection.ranked.length ? selection.ranked : [selection])
			.map(annotate).filter(Boolean) : [];
		if (!ranked.length)
		{
			this.initialWoodSelection = selection;
			return;
		}

		const sustainable = ranked.filter(site => site.sustainable);
		const pool = sustainable.length ? sustainable : ranked;
		pool.sort((a, b) => b.effectiveOpeningScore - a.effectiveOpeningScore ||
			b.localWoodAmount - a.localWoodAmount || a.approachDistance - b.approachDistance);
		let selected = pool[0];
		const richest = [...pool].sort((a, b) =>
			Number(b.forestWoodAmount || b.localWoodAmount) - Number(a.forestWoodAmount || a.localWoodAmount) ||
			b.localWoodAmount - a.localWoodAmount || a.approachDistance - b.approachDistance)[0];
		const dominanceRatio = Math.max(1, Number(policy.openingWoodDominanceRatio) || 1.75);
		if (richest && selected && richest !== selected &&
		    Number(richest.forestWoodAmount || richest.localWoodAmount) >= Number(selected.forestWoodAmount || selected.localWoodAmount) * dominanceRatio &&
		    richest.approachDistance <= (Number(policy.openingWoodDominanceMaxApproach) || 170) &&
		    richest.approachDistance - selected.approachDistance <= (Number(policy.openingWoodDominanceMaxExtraApproach) || 90))
			selected = richest;
		const ordered = [selected, ...ranked.filter(site => site !== selected).sort((a, b) =>
			(Number(b.sustainable) - Number(a.sustainable)) || b.effectiveOpeningScore - a.effectiveOpeningScore ||
			b.localWoodAmount - a.localWoodAmount || a.approachDistance - b.approachDistance)];
		this.initialWoodSelection = { ...selected, ranked: ordered };
		aiWarn("[EXPERT-WOOD-OPEN] selected mode=" + (selected.sustainable ? "sustainable" : "bridge") +
			" wood=" + Math.round(Number(selected.localWoodAmount) || 0) +
			" forest=" + Math.round(Number(selected.forestWoodAmount || selected.localWoodAmount) || 0) +
			" continuation=" + Math.round(Number(selected.continuationWoodAmount) || 0) +
			" own=" + Math.round(Number(selected.ownWoodAmount) || 0) +
			" neutral=" + Math.round(Number(selected.neutralWoodAmount) || 0) +
			" approach=" + (Number(selected.approachDistance) || 0).toFixed(1) +
			" legalOffset=" + (Number(selected.legalStorehouseOffset) || 0).toFixed(1) +
			" avgDrop=" + (Number(selected.averageDropDistance) || 0).toFixed(1) +
			" candidates=" + ranked.length + " top=" + ordered.slice(0, 3).map(site =>
				Math.round(Number(site.localWoodAmount) || 0) + "@" + Math.round(Number(site.approachDistance) || 0)).join(","));
	}

	builtByClass(gameState, className)
	{
		const out = [];
		for (const ent of gameState.getOwnStructures().values())
			if (entityPosition(ent) && hasClass(ent, className) &&
			    (!ent.foundationProgress || ent.foundationProgress() === undefined))
				out.push(ent);
		return out;
	}

	foundationsByClass(gameState, className)
	{
		const out = [];
		for (const ent of gameState.getOwnFoundations().values())
			if (entityPosition(ent) && hasClass(ent, className))
				out.push(ent);
		return out;
	}

	structuresByTemplate(gameState, type, foundations = false)
	{
		const out = [];
		const collection = foundations ? gameState.getOwnFoundations() : gameState.getOwnStructures();
		for (const ent of collection.values())
		{
			if (!ent || !entityPosition(ent) || !ent.templateName)
				continue;
			const name = String(ent.templateName() || "");
			// Foundations may expose either the built template name or foundation|<type>.
			if (name === type || name.endsWith("|" + type) || name.includes(type))
			{
				if (!foundations && ent.foundationProgress && ent.foundationProgress() !== undefined)
					continue;
				out.push(ent);
			}
		}
		return out;
	}


	applyAthenianP1ForgeInfrastructure(gameState, frame)
	{
		if (!gameState || !this.isCityStateCiv(gameState) || !gameState.currentPhase || gameState.currentPhase() !== 1)
			return frame;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine || (doctrine.id !== "early_p1_rush" && doctrine.id !== "late_p1_rush" && doctrine.id !== "p2_tech_push"))
			return frame;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		const rushDoctrine = doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush";
		const start = doctrine.id === "early_p1_rush" ? policy.athensP1ForgeEarlyRushStartTime :
			doctrine.id === "late_p1_rush" ? policy.athensP1ForgeLateRushStartTime : policy.athensP1ForgeTechPushStartTime;
		// A Greek P1 Forge owns the infrastructure slot after Barracks #1.  Ordinary
		// tech-push play keeps its existing two-Barracks prerequisite.
		const minimumBarracks = rushDoctrine ? 1 : 2;
		if (now < start || gameState.getPopulation() < policy.athensP1ForgeMinimumPopulation || this.builtByClass(gameState, "Barracks").length < minimumBarracks)
			return frame;
		if (rushDoctrine)
		{
			const launched = !!(this.HQ.attackManager && this.HQ.attackManager.expertRushHasLaunched);
			if (launched || now > policy.athensP1MeleeLateRushLatestHold)
				return frame;
		}
		// IT14.57: the old Temple-first gate made the Athens P1 Forge contract impossible
		// in the exact P2-Tech-Push benchmark we wanted to exploit. Forge construction
		// now gets the first chance at the relevant resource, while Town Phase remains
		// protected by the live-cost check below and an absolute 7-minute escape hatch.
		if (doctrine.id === "p2_tech_push" && gameState.ai.queues && gameState.ai.queues.majorTech &&
		    gameState.ai.queues.majorTech.hasQueuedUnits())
			return frame;
		let actions = [...(frame.actions || [])];
		if (actions.some(action => action && action.kind === "forge" && (action.type === "BUILD" || action.type === "MAINTAIN_CONSTRUCTION" || action.type === "RESERVE")) ||
		    this.specialStructurePipeline(gameState, "forge") > 0)
			return frame;
		const type = gameState.applyCiv(BUILDING_SPECS.forge.template);
		const template = gameState.getTemplate(type);
		if (!template || typeof template.cost !== "function" || !this.HQ.canBuild || !this.HQ.canBuild(gameState, type))
			return frame;
		const cost = template.cost();
		const bank = gameState.getResources();
		let phaseReserve = { food: 0, wood: 0, stone: 0, metal: 0 };
		// Tech-push Athens may build the Forge in Village only when the Town click is
		// still fully protected. Late-P1 timing may intentionally spend some transition
		// wood because the P1 melee advantage is itself part of the timing.
		if (doctrine.id === "p2_tech_push")
		{
			const info = this.phaseTechInfo(gameState);
			if (info && info.cost)
				phaseReserve = { food: Number(info.cost.food) || 0, wood: Number(info.cost.wood) || 0,
					stone: Number(info.cost.stone) || 0, metal: Number(info.cost.metal) || 0 };
		}
		const reserve = {
			food: phaseReserve.food + policy.athensP1ForgeFoodReserve,
			wood: phaseReserve.wood + policy.athensP1ForgeWoodReserve,
			stone: phaseReserve.stone,
			metal: phaseReserve.metal + policy.athensP1ForgeMetalReserve
		};
		// IT14.62: Late-P1 Forge + Melee-I is one timing package. Do not spend the
		// Forge cost unless the same live bank can also pay the unique melee upgrade
		// while retaining its operating reserves. This prevents a decorative Forge
		// from consuming the food/wood window and then making the army wait for a tech
		// that cannot possibly queue.
		let meleeCost = { food: 0, wood: 0, stone: 0, metal: 0 };
		if (rushDoctrine)
		{
			try
			{
				const meleeTemplate = gameState.getTemplate("citystate/city_state_attack_melee_01");
				const rawMelee = meleeTemplate && meleeTemplate.cost ? meleeTemplate.cost() : meleeTemplate && meleeTemplate._template && meleeTemplate._template.cost || {};
				meleeCost = { food: Number(rawMelee.food) || 0, wood: Number(rawMelee.wood) || 0,
					stone: Number(rawMelee.stone) || 0, metal: Number(rawMelee.metal) || 0 };
			}
			catch (e) {}
		}
		for (const resource of ["food", "wood", "stone", "metal"])
		{
			const forgeSpend = Number(cost && cost[resource]) || 0;
			const techSpend = 0;
			const packageReserve = rushDoctrine ?
				Math.max(Number(reserve[resource]) || 0,
					resource === "food" ? Number(policy.athensP1MeleeFoodReserve) || 0 :
					resource === "wood" ? Number(policy.athensP1MeleeWoodReserve) || 0 :
					resource === "metal" ? Number(policy.athensP1MeleeMetalReserve) || 0 : 0) :
				(Number(reserve[resource]) || 0);
			const spend = forgeSpend + techSpend;
			if (spend > 0 && (Number(bank[resource]) || 0) < spend + packageReserve)
				return frame;
		}
		if (doctrine.id === "p2_tech_push")
			actions = actions.filter(action => !(action && action.kind === "temple" &&
				(action.type === "BUILD" || action.type === "RESERVE")));
		actions.push({
			type: "BUILD", kind: "forge", role: "athens_p1_forge", priority: rushDoctrine ? 101 : 99,
			builderCount: 3,
			builderPool: ["citizenSoldierWood", "wood", "food_overflow_wood", "stone", "metal"],
			reason: rushDoctrine ? "Athens P1 Forge for required melee timing upgrade" : "Athens Village Forge for P2 tech-push head start"
		});
		if (now - this.lastAthenianP1ForgeDiag >= 15)
		{
			this.lastAthenianP1ForgeDiag = now;
			aiWarn("[EXPERT-ATHENS-P1] build=forge strategy=" + doctrine.id + " pop=" + gameState.getPopulation() +
				" bank=" + Math.round(bank.food) + "/" + Math.round(bank.wood) + "/" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
		}
		return { ...frame, actions };
	}

	researchExpertAthenianP1MeleeTech(gameState, queues)
	{
		if (!gameState || !this.isCityStateCiv(gameState) || !gameState.currentPhase || gameState.currentPhase() !== 1 ||
		    !gameState.ai || !gameState.ai.queueManager)
			return false;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine || !this.builtByClass(gameState, "Forge").length) return false;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < policy.athensP1MeleeTechStartTime && !this.expertCombatPlans(false).length)
			return false;
		const techName = "citystate/city_state_attack_melee_01";
		if (gameState.isResearched(techName))
		{
			this.expertObservedP2MilitaryTechs[techName] = "athens-p1";
			return true;
		}
		const queueName = "expertAthensP1Melee";
		gameState.ai.queueManager.addQueue(queueName, 1080);
		const queue = gameState.ai.queues[queueName];
		if (!queue)
			return false;
		if (queue.hasQueuedUnits() || gameState.isResearching(techName))
			return true;
		const available = new Map(gameState.findAvailableTech() || []);
		if (!available.has(techName) || gameState.hasResearchers && !gameState.hasResearchers(techName, true))
			return false;
		// If Town Phase is already queued, do not create a new Village-side reservation.
		if (queues && queues.majorTech && queues.majorTech.hasQueuedUnits())
			return false;
		const plan = new ResearchPlan(gameState, techName, false);
		if (!plan)
			return false;
		const cost = plan.getCost();
		const bank = gameState.getResources();
		let phaseReserve = { food: 0, wood: 0, stone: 0, metal: 0 };
		const rushLaunched = this.HQ.attackManager && this.HQ.attackManager.expertRushHasLaunched;
		if (!["early_p1_rush", "late_p1_rush"].includes(doctrine.id) || rushLaunched)
		{
			const info = this.phaseTechInfo(gameState);
			if (info && info.cost)
				phaseReserve = { food: Number(info.cost.food) || 0, wood: Number(info.cost.wood) || 0,
					stone: Number(info.cost.stone) || 0, metal: Number(info.cost.metal) || 0 };
		}
		const reserve = {
			food: phaseReserve.food + policy.athensP1MeleeFoodReserve,
			wood: phaseReserve.wood + policy.athensP1MeleeWoodReserve,
			stone: phaseReserve.stone,
			metal: phaseReserve.metal + policy.athensP1MeleeMetalReserve
		};
		// As with the Forge, protect Town only on resources this technology consumes.
		// A zero-wood melee tech must not wait for an unrelated full wood phase bank.
		for (const resource of ["food", "wood", "stone", "metal"])
		{
			const spend = Number(cost && cost[resource]) || 0;
			if (spend > 0 && (Number(bank[resource]) || 0) < spend + (Number(reserve[resource]) || 0))
				return false;
		}
		plan.metadata = { "expertDecisionLayer": true, "expertMilitaryTech": "athens-p1-melee", "strategy": doctrine.id };
		queue.addPlan(plan);
		this.expertObservedP2MilitaryTechs[techName] = "athens-p1";
		gameState.ai.queueManager.changePriority(queueName, 1080);
		this.lastAthenianP1MeleeDiag = now;
		aiWarn("[EXPERT-ATHENS-P1] queued melee-tech=" + techName + " strategy=" + doctrine.id +
			" bank=" + Math.round(bank.food) + "/" + Math.round(bank.wood) + "/" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
		return true;
	}

	applyGreekP1ForgeBeforeSecondBarracks(gameState, frame)
	{
		if (!gameState || !frame || !this.isCityStateCiv(gameState) ||
		    !gameState.currentPhase || gameState.currentPhase() !== 1)
			return frame;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		if (!doctrine || (doctrine.id !== "early_p1_rush" && doctrine.id !== "late_p1_rush"))
			return frame;
		const techName = "citystate/city_state_attack_melee_01";
		const queue = gameState.ai && gameState.ai.queues && gameState.ai.queues.expertAthensP1Melee;
		const meleeCommitted = !!(gameState.isResearched && gameState.isResearched(techName)) ||
			!!(gameState.isResearching && gameState.isResearching(techName)) ||
			!!(queue && queue.hasQueuedUnits && queue.hasQueuedUnits());
		const forgeReady = this.builtByClass(gameState, "Forge").length > 0;
		if (forgeReady && meleeCommitted)
			return frame;
		const removed = [];
		const actions = (frame.actions || []).filter(action =>
		{
			const second = action && action.kind === "barracks" && action.role === "second" &&
				(action.type === "BUILD" || action.type === "RESERVE");
			if (second)
				removed.push(action.type);
			return !second;
		});
		if (removed.length)
			aiWarn("[EXPERT-GREEK-P1] hold Barracks #2 until Forge + Melee-I committed forge=" +
				forgeReady + " melee=" + meleeCommitted);
		return removed.length ? { ...frame, actions } : frame;
	}

	specialStructurePipeline(gameState, kind)
	{
		const spec = BUILDING_SPECS[kind];
		if (!spec)
			return 0;
		const type = gameState.applyCiv(spec.template);
		let queued = 0;
		const queue = gameState.ai.queues && gameState.ai.queues[spec.queue];
		if (queue && Array.isArray(queue.plans))
			for (const plan of queue.plans)
				if (plan && (plan.type === type || plan.metadata && plan.metadata.expertDecisionKind === kind))
					++queued;
		return this.structuresByTemplate(gameState, type).length +
			this.structuresByTemplate(gameState, type, true).length +
			(this.activeTaskByKind[kind] ? 1 : 0) + queued;
	}

	specialBuildingAffordable(gameState, type, reserve = {})
	{
		const template = gameState.getTemplate(type);
		if (!template || typeof template.cost !== "function")
			return false;
		const cost = template.cost();
		const bank = gameState.getResources();
		for (const resource of ["food", "wood", "stone", "metal"])
			if ((Number(bank[resource]) || 0) < (Number(cost && cost[resource]) || 0) + (Number(reserve[resource]) || 0))
				return false;
		return true;
	}

	getPrimaryWoodPosition(gameState)
	{
		if (this.primaryWoodWorksite && Array.isArray(this.primaryWoodWorksite.position))
			return this.primaryWoodWorksite.position;
		const stores = this.builtByClass(gameState, "Storehouse");
		if (stores.length)
		{
			const wanted = this.primaryWoodWorksite && this.primaryWoodWorksite.taskId;
			const exact = wanted && stores.find(ent => ent.getMetadata && ent.getMetadata(PlayerID, "expertTaskId") === wanted);
			const selected = exact || stores[0];
			this.primaryWoodWorksite = {
				"entityId": selected.id(),
				"position": selected.position(),
				"taskId": selected.getMetadata ? selected.getMetadata(PlayerID, "expertTaskId") : undefined
			};
			return selected.position();
		}
		return this.initialWoodSelection && this.initialWoodSelection.position;
	}

	countLiveCivilianTraining(gameState)
	{
		let pendingCivilians = 0, pendingBatches = 0;
		for (const ent of gameState.getOwnTrainingFacilities().values())
		{
			if (!ent.trainingQueue)
				continue;
			for (const item of ent.trainingQueue() || [])
			{
				const metadata = item.metadata || {};
				if (metadata.expertDecisionTraining !== "civilian" && metadata.expertDecisionCivilian !== true)
					continue;
				const count = Number(item.count ?? item.number ?? 1);
				pendingCivilians += Number.isFinite(count) && count > 0 ? count : 1;
				++pendingBatches;
			}
		}
		return { pendingCivilians, pendingBatches };
	}

	syncJobs(gameState, foodNetwork, foodThroughput)
	{
		const policy = mergePolicy();
		const resources = gameState.getResources();
		const fields = this.builtByClass(gameState, "Field").length;
		const fieldProfile = this.fieldGatherProfile(gameState);
		const preferredFarmersPerField = fieldProfile.preferred;
		let metrics = this.economyWorkerMetrics(gameState);
		let farmWorkers = metrics.farm;
		let woodCivilians = metrics.woodCivilians;
		let foodWorkers = metrics.food + metrics.farm;
		let stoneWorkers = metrics.stone;
		let metalWorkers = metrics.metal;
		let foodSlots = this.immediateFoodCapacitySlots(gameState, foodNetwork);

		const throughput = foodThroughput || {};
		const barracksCount = this.builtByClass(gameState, "Barracks").length;
		const activeBurn = barracksCount >= 2 ? (Number(throughput.twoBarracksFoodBurnRate) || 0) :
			barracksCount === 1 ? (Number(throughput.oneBarracksFoodBurnRate) || 0) : (Number(throughput.ccFoodBurnRate) || 0);
		const steadyFarmerRate = Math.max(0.5, Number(throughput.averageFarmerRate) || 0.7);
		const averageFieldEfficiency = effectiveFieldWorkerUnits(preferredFarmersPerField, fieldProfile.diminishing) / preferredFarmersPerField;
		const farmShare = foodWorkers > 0 ? Math.max(0, Math.min(1, farmWorkers / foodWorkers)) : 0;
		const blendedFoodEfficiency = (1 - farmShare) + farmShare * averageFieldEfficiency;
		const requiredFoodWorkers = Math.max(
			policy.openingNaturalFoodCivilians,
			Math.ceil(activeBurn * Math.max(1, policy.foodRateSafetyMargin) / Math.max(0.01, steadyFarmerRate * blendedFoodEfficiency))
		);
		const foodWoodFeedback = foodWoodFeedbackDirective({
			"time": gameState.ai.elapsedTime,
			"food": resources.food, "wood": resources.wood,
			"foodIncomeRate": Number(throughput.measuredFoodIncomeRate) || 0,
			"foodBurnRate": activeBurn,
			"foodSlots": foodSlots,
			"fieldFoundations": this.foundationsByClass(gameState, "Field").length,
			"fields": fields,
			"overflowWood": metrics.overflowWood,
			"woodCivilians": woodCivilians,
			"startTime": policy.foodWoodFeedbackStartTime,
			"recoveryFoodBank": policy.foodRecoveryFoodBank,
			"recoveryWoodBank": policy.foodRecoveryWoodBank,
			"recoveryWoodFoodRatio": policy.foodRecoveryWoodFoodRatio,
			"strongWoodFoodRatio": policy.foodRecoveryStrongWoodFoodRatio,
			"recoveryRateRatio": policy.foodRecoveryRateRatio,
			"minimumCivilianWood": policy.foodRecoveryMinimumCivilianWood,
			"maxReassign": policy.foodRecoveryReassignBatch,
			"releaseFields": policy.matureFoodWoodReleaseFields,
			"releaseFoodBank": policy.matureFoodWoodReleaseBank,
			"releaseRateRatio": policy.matureFoodWoodReleaseRateRatio,
			"releaseFoodWoodRatio": policy.matureFoodWoodReleaseRatio,
			"releaseWoodBankCeiling": policy.matureFoodWoodReleaseWoodBankCeiling
		});
		this.lastFoodWoodFeedback = foodWoodFeedback;

		const reserveWeights = {
			"food": policy.resourceReserveWeightFood, "wood": policy.resourceReserveWeightWood,
			"metal": policy.resourceReserveWeightMetal, "stone": policy.resourceReserveWeightStone
		};
		const balanceInput = {
			"food": resources.food, "wood": resources.wood, "stone": resources.stone, "metal": resources.metal,
			"activationBank": policy.resourceBalanceActivationBank,
			"ratioFloor": policy.resourceBalanceRatioFloor,
			"newWorkerRatio": policy.resourceBalanceNewWorkerRatio,
			"strongRatio": policy.resourceBalanceStrongRatio,
			"foodPriorityBank": policy.resourceBalanceFoodPriorityBank,
			"weights": reserveWeights
		};
		const balancingActive = gameState.ai.elapsedTime >= policy.resourceBalanceStartTime;
		const foodAllowed = foodSlots > 0;
		const miningUnlocked = fields >= policy.miningMinimumCompletedFields;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const attackManager = this.HQ && this.HQ.attackManager;
		const lateP1FoodWoodMode = doctrine && doctrine.id === "late_p1_rush" && gameState.currentPhase &&
			gameState.currentPhase() === 1 && !(attackManager && (attackManager.expertRushHasLaunched || attackManager.expertRushRecoveryMode));
		// IT14.99: a timing rush should not build a large speculative mining economy. Stone/metal
		// remain legal only when something already queued has an immediate bill for them.
		const queuedCosts = lateP1FoodWoodMode ? this.queuedResourceCosts(gameState) : undefined;
		const immediateMiningTargets = lateP1FoodWoodMode && miningUnlocked ? ["metal", "stone"].filter(type =>
			(Number(queuedCosts && queuedCosts[type]) || 0) > 0) : [];
		const genericTargets = lateP1FoodWoodMode ?
			(foodAllowed ? ["food", "wood", ...immediateMiningTargets] : ["wood", ...immediateMiningTargets]) :
			miningUnlocked ? (foodAllowed ? ["food", "wood", "metal", "stone"] : ["wood", "metal", "stone"]) :
			(foodAllowed ? ["food", "wood"] : ["wood"]);
		const soldierTargets = lateP1FoodWoodMode ? ["wood", ...immediateMiningTargets] :
			(miningUnlocked ? ["wood", "metal", "stone"] : ["wood"]);
		const genericBalance = balancingActive && this.resourceForecast ? this.forecastDirective(genericTargets) :
			balancingActive ? resourceBalanceDirective({ ...balanceInput, "allowedTargets": genericTargets }) : { "active": false };
		const soldierBalance = balancingActive && this.resourceForecast ? this.forecastDirective(soldierTargets) :
			balancingActive ? resourceBalanceDirective({ ...balanceInput, "allowedTargets": soldierTargets }) : { "active": false };
		// IT14.24: 20 civilians is the opening target, not a permanent ceiling/floor.
		// A live feedback signal decides whether NEW civilians may reinforce wood.
		// Existing farmers are still never stripped off food merely to chase wood.
		const matureFoodWoodRelease = foodWoodFeedback.allowNewCivilianWood;
		const forecastWood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		const forecastWoodUrgent = !!(forecastWood && (forecastWood.status === "critical" || forecastWood.status === "short"));
		const civilianWoodAllowed = matureFoodWoodRelease || forecastWoodUrgent;
		const civilianTargets = lateP1FoodWoodMode ?
			(foodAllowed ? (civilianWoodAllowed ? ["food", "wood", ...immediateMiningTargets] : ["food", ...immediateMiningTargets]) :
				(civilianWoodAllowed ? ["wood", ...immediateMiningTargets] : immediateMiningTargets.length ? [...immediateMiningTargets] : ["wood"])) :
			miningUnlocked ?
				(foodAllowed ? (civilianWoodAllowed ? ["food", "wood", "metal", "stone"] : ["food", "metal", "stone"]) :
					(civilianWoodAllowed ? ["wood", "metal", "stone"] : ["metal", "stone"])) :
				(civilianWoodAllowed ? ["food", "wood"] : ["food"]);
		const civilianBalance = balancingActive && this.resourceForecast ? this.forecastDirective(civilianTargets) :
			balancingActive ? resourceBalanceDirective({ ...balanceInput, "allowedTargets": civilianTargets }) : { "active": false };
		this.lastImmediateFoodSlots = foodSlots;
		this.lastResourceBalance = genericBalance;

		const civilians = [];
		const explicit = {};
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!entityPosition(ent) || !this.isExpertEconomyEntity(ent))
				continue;
			this.claimWorker(gameState, ent);
			if (ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			if (!this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			if (hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
			{
				civilians.push(ent);
				const ord = ent.getMetadata(PlayerID, CIVILIAN_ORDINAL);
				if (Number.isFinite(ord) && ord > 0)
					explicit[String(ent.id())] = ord;
			}
			else if (hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
			{
				// Citizen-soldiers are the flexible non-food workforce. Civilians are better
				// gatherers, so soldiers never get sent to food by the bank governor. Once a
				// 1k+ imbalance exists, NEW soldiers repair wood/stone/metal first.
				const current = ent.getMetadata(PlayerID, JOB_METADATA);
				const pending = ent.getMetadata(PlayerID, PENDING_JOB_METADATA);
				if (!["citizenSoldierWood", "wood", "food", "food_owned", "farm", "stone", "metal"].includes(current) && !pending)
				{
					const target = soldierBalance.active ? soldierBalance.target : "wood";
					const desired = this.resourceJobForEntity(ent, target);
					this.setDesiredJob(gameState, ent, desired);
					if (soldierBalance.active)
						aiWarn("[EXPERT-BALANCE] new citizen-soldier=" + ent.id() + " -> " + target + " bank=" +
							Math.round(resources.food) + "/" + Math.round(resources.wood) + "/" + Math.round(resources.stone) + "/" + Math.round(resources.metal));
				}
			}
			else if (hasClass(ent, "Cavalry") && ent.canGather && ent.canGather("food"))
				this.setDesiredJob(gameState, ent, "chicken");
		}

		const reconciled = reconcileCivilianRoster(this.civilianRoster, civilians.map(ent => ent.id()), explicit);
		this.civilianRoster = reconciled.roster;
		const byId = new Map(civilians.map(ent => [String(ent.id()), ent]));
		const woodCrew = this.rushWood?.active ? this.rushWoodCrew(gameState, reconciled.civilians, byId) : undefined;
		const globalCivilianCap = this.currentCivilianCap(gameState);
		if (!this.civilianGrowthCeilingReached && civilians.length >= globalCivilianCap)
		{
			this.civilianGrowthCeilingReached = true;
			this.lastMatureCivilianFoodTarget = -1;
			aiWarn("[EXPERT-CIV-MATURE] ceiling-reached civilians=" + civilians.length + " cap=" + globalCivilianCap +
				" future replacements=food-demand");
		}
		const matureFoodTarget = this.civilianGrowthCeilingReached ?
			Math.min(civilians.length, this.matureCivilianFoodTarget(gameState, metrics)) : 0;
		const matureFoodBackboneIds = new Set();
		if (matureFoodTarget > 0)
		{
			const ranked = reconciled.civilians.map(entry => {
				const ent = byId.get(entry.id);
				const current = ent && ent.getMetadata ? ent.getMetadata(PlayerID, JOB_METADATA) : undefined;
				const locked = ent && Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK)));
				const foodOwned = current === "farm" || current === "food" || current === "food_owned";
				return { entry, ent, locked, foodOwned };
			}).filter(item => item.ent);
			ranked.sort((a, b) => Number(b.locked) - Number(a.locked) || Number(b.foodOwned) - Number(a.foodOwned) ||
				a.entry.ordinal - b.entry.ordinal || a.ent.id() - b.ent.id());
			for (const item of ranked.slice(0, matureFoodTarget))
				matureFoodBackboneIds.add(item.ent.id());
		}
		const openingEnd = policy.startingNaturalFoodCivilians + policy.secondTrainedFoodCivilians + policy.targetWoodCivilians;
		const rushFoodCivilianDoctrine = !!(doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush") &&
			!(this.economicSafety && this.economicSafety.active) &&
			!(attackManager && attackManager.expertRushRecoveryMode));
		// If Wicker peeled one/two opening berry civilians to wood because no secondary
		// natural branch existed, count those workers INSIDE the 20-civilian wood tranche.
		// Otherwise the ordinal script would quietly create 21-22 permanent wood civilians.
		const wickerWoodPeelCount = civilians.filter(ent => ent.getMetadata(PlayerID, EXPERT_WICKER_PEELED) === true).length;
		const scriptedWoodTarget = Math.max(policy.firstTrainedWoodCivilians, policy.targetWoodCivilians - wickerWoodPeelCount);
		const barracksFoodHandoff = fields < Math.max(6, Number(policy.minimumCompletedFieldsBeforeSecondBarracks) || 6) &&
			(this.builtByClass(gameState, "Barracks").length + this.foundationsByClass(gameState, "Barracks").length > 0) &&
			(woodCivilians >= policy.targetWoodCivilians ||
			 Number(this.lastTerritoryNaturalFoodRatio) <= Number(policy.territoryNaturalFarmTransitionRatio || 0.25));
		// IT14.92: food_owned metadata is not proof that a civilian is already useful
		// farm labor; many of those workers may be temporarily mining. Count actual
		// permanent farmers plus uncommitted future-farmer reservations instead.
		let futureFarmLabor = farmWorkers + civilians.filter(ent => ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true &&
			ent.getMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK) === undefined && !Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK)))).length;

		for (const entry of reconciled.civilians)
		{
			const ent = byId.get(entry.id);
			if (!ent)
				continue;
			ent.setMetadata(PlayerID, CIVILIAN_ORDINAL, entry.ordinal);

			const lockedFieldId = Number(ent.getMetadata(PlayerID, FARM_LOCK));
			const lockedField = Number.isFinite(lockedFieldId) ? gameState.getEntityById(lockedFieldId) : undefined;
			if (lockedField && hasClass(lockedField, "Field") && lockedField.resourceSupplyAmount && lockedField.resourceSupplyAmount() > 0)
			{
				if (ent.getMetadata(PlayerID, JOB_METADATA) !== "farm")
					ent.setMetadata(PlayerID, JOB_METADATA, "farm");
				continue;
			}
			if (Number.isFinite(lockedFieldId))
				ent.setMetadata(PlayerID, FARM_LOCK, undefined);

			const current = ent.getMetadata(PlayerID, JOB_METADATA);
			if (woodCrew?.has(ent.id()) && ent.getMetadata(PlayerID, TASK_KEY) === undefined &&
			    ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK) === undefined)
			{
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, undefined);
				ent.setMetadata(PlayerID, "expertOverflowUntil", undefined);
				ent.setMetadata(PlayerID, "expertOverflowField", undefined);
				if (current !== "wood" && this.setDesiredJob(gameState, ent, "wood", { force: true }))
					++woodCivilians;
				continue;
			}
			const hadPermanentJob = ["wood", "food", "food_owned", "farm", "stone", "metal"].includes(current);
			let desired;

			// IT15.8 mature population: after reaching 60 civilians once, preserve only the
			// civilian food backbone. If farmer casualties occur, surviving secondary-resource
			// civilians rotate into food before the CC is allowed to retrain replacements.
			// Citizen-soldiers therefore inherit wood/stone/metal population as civilians die.
			if (!rushFoodCivilianDoctrine && matureFoodBackboneIds.has(ent.id()))
			{
				if (ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) !== true)
					ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
				if (current !== "food" && current !== "food_owned" && current !== "farm")
				{
					if (current === "wood")
						woodCivilians = Math.max(0, woodCivilians - 1);
					else if (current === "stone")
						stoneWorkers = Math.max(0, stoneWorkers - 1);
					else if (current === "metal")
						metalWorkers = Math.max(0, metalWorkers - 1);
					this.setDesiredJob(gameState, ent, "food_owned", { "force": true });
					++foodWorkers;
					aiWarn("[EXPERT-CIV-MATURE] rotate-to-food civilian=" + ent.id() + " from=" + (current || "none") +
						" target=" + matureFoodTarget);
				}
				continue;
			}

			// IT15.1 Steven contract: a rush build's dedicated civilians ARE the food engine.
			// Only the three scripted opening lumber civilians may remain on wood before the
			// permanent six-Field backbone exists. Every other dedicated civilian is
			// food-owned regardless of a stale "permanent" wood/stone/metal job inherited
			// from an earlier decision tick. Citizen-soldiers own the secondary economy.
			const openingLumberCivilian = entry.ordinal > policy.startingNaturalFoodCivilians &&
				entry.ordinal <= policy.startingNaturalFoodCivilians + policy.firstTrainedWoodCivilians;
			if (rushFoodCivilianDoctrine && (!openingLumberCivilian || fields >= 6))
			{
				if (entry.ordinal > openingEnd && ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) !== true)
					ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
				if (current !== "food" && current !== "food_owned" && current !== "farm")
				{
					if (current === "wood")
						woodCivilians = Math.max(0, woodCivilians - 1);
					else if (current === "stone")
						stoneWorkers = Math.max(0, stoneWorkers - 1);
					else if (current === "metal")
						metalWorkers = Math.max(0, metalWorkers - 1);
					this.setDesiredJob(gameState, ent, "food_owned", { "force": true });
					++foodWorkers;
					aiWarn("[EXPERT-FOOD-DOCTRINE] civilian=" + ent.id() + " " + (current || "none") +
						"->food_owned ordinal=" + entry.ordinal + " fields=" + fields);
				}
				continue;
			}

			// IT15.8.12 normal first-Barracks handoff: do not finish the old 20-civilian
			// lumber script while the permanent food engine is missing. Only civilians
			// that have not yet received a permanent job enter this path, so the original
			// berry crew finishes its natural sources and existing lumberjacks stay put.
			if (barracksFoodHandoff && !hadPermanentJob)
			{
				if (ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) !== true)
				{
					ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
					++futureFarmLabor;
				}
				this.setDesiredJob(gameState, ent, "food_owned", { "force": true });
				++foodWorkers;
				aiWarn("[EXPERT-FARM-HANDOFF] new civilian=" + ent.id() +
					" reserved=future-farmer fields=" + fields + " target=6");
				continue;
			}

			if (entry.ordinal <= openingEnd)
			{
				// IT15.0 Steven-derived handoff: once six permanent Fields are online in a
				// rush build, even the three trained opening lumber civilians become
				// food-owned. Citizen-soldiers inherit the secondary-resource economy.
				const rushFoodBackbone = Number(policy.targetWoodCivilians) <= 3 && fields >= 6 &&
					entry.ordinal > policy.startingNaturalFoodCivilians &&
					entry.ordinal <= policy.startingNaturalFoodCivilians + policy.firstTrainedWoodCivilians;
				if (rushFoodBackbone)
				{
					desired = farmWorkers < fields * preferredFarmersPerField ? "farm" : "food_owned";
					// This is a doctrine handoff, not ordinary resource balancing. The old
					// permanent-job lease must not veto moving the three opening lumber
					// civilians onto the completed food backbone.
					if (jobResourceType(current) === "wood")
					{
						ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, undefined);
						ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, undefined);
						ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, undefined);
						ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, undefined);
						ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
						ent.setMetadata(PlayerID, "gather-type", undefined);
						ent.setMetadata(PlayerID, JOB_METADATA, desired);
						ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
						if (!hasClass(ent, "Cavalry"))
							ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
						aiWarn("[EXPERT-FOOD-BACKBONE] civilian=" + ent.id() + " wood->" + desired +
							" fields=" + fields + " doctrine=" + (this.ensureStrategicDoctrine(gameState).id || "rush"));
					}
				}

				// IT14.24 feedback may deliberately peel one/two opening wood civilians back
				// to food under a real food deficit. The ordinal script must not undo that
				// correction on the next decision tick.
				if (!desired && ent.getMetadata(PlayerID, EXPERT_ADAPTIVE_FOOD) === true)
					desired = "food_owned";
				else if (!desired && ent.getMetadata(PlayerID, EXPERT_WICKER_BRANCH) === true && ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK))
					desired = "food_owned";
				else if (!desired && ent.getMetadata(PlayerID, EXPERT_WICKER_BRANCH) === true && this.postWickerBranchFarmsteadPending)
					desired = "food";
				else if (!desired && ent.getMetadata(PlayerID, EXPERT_WICKER_PEELED) === true)
					desired = "wood";
				const d = desired ? undefined : decideCivilianJob({
					"ordinal": entry.ordinal,
					"fields": fields,
					"farmWorkers": farmWorkers,
					"farmersPerField": preferredFarmersPerField,
					"startingNaturalFoodCivilians": policy.startingNaturalFoodCivilians,
					"firstTrainedWoodCivilians": policy.firstTrainedWoodCivilians,
					"secondTrainedFoodCivilians": policy.secondTrainedFoodCivilians,
					"targetWoodCivilians": scriptedWoodTarget
				});
				if (d) desired = d.job;
				if (desired === "food" && (!foodNetwork || foodNetwork.totalRemaining <= 0))
					desired = farmWorkers < fields * preferredFarmersPerField ? "farm" : "food_owned";
			}
			else
			{
				// IT14.90: after the scripted ~20 civilian wood tranche, NEW civilians
				// are the permanent farm-expansion labor. We keep the normal food_owned
				// job so they can gather natural food or work temporary overflow while
				// waiting, but the metadata flag makes them the exclusive normal Field
				// builder pool. Existing lumberjacks/miners are not pulled across the map.
				const futureFarmTargetWorkers = Math.max(policy.farmersPerField,
					(Number(policy.futureFarmTargetFields) || 10) * preferredFarmersPerField);
				if (!hadPermanentJob && (entry.ordinal > openingEnd ||
				    woodCivilians >= policy.targetWoodCivilians && barracksCount > 0) &&
				    ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) !== true &&
				    futureFarmLabor < futureFarmTargetWorkers)
				{
					ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
					++futureFarmLabor;
					desired = "food_owned";
					aiWarn("[EXPERT-FARM-CREW] new civilian=" + ent.id() +
						" reserved=future-farmer foodLabor=" + foodWorkers + "/" + futureFarmTargetWorkers);
				}

				const idleWithFoodCapacity = ent.isIdle && ent.isIdle() && foodSlots > 0 &&
					!["food", "food_owned", "farm"].includes(current);
				if (["wood", "food", "food_owned", "farm", "stone", "metal"].includes(current) && !idleWithFoodCapacity)
					continue;
				if (!desired && idleWithFoodCapacity)
				{
					desired = "farm";
					aiWarn("[EXPERT-CAPACITY] idle civilian=" + ent.id() + " takes newly-opened farm slot");
				}

				// Civilians remain the preferred food workforce when food production actually
				// needs workers AND a completed source has an open engine slot. The IT14.4
				// mistake was assigning dozens of civilians to food with zero capacity.
				const mustFeed = !desired && foodWorkers < requiredFoodWorkers && foodSlots > 0;
				if (mustFeed)
				{
					const d = decidePostOpeningCivilianJob({
						"food": resources.food, "wood": resources.wood, "stone": resources.stone, "metal": resources.metal,
						"civilians": civilians.length, "woodCivilians": woodCivilians, "foodWorkers": foodWorkers,
						"requiredFoodWorkers": requiredFoodWorkers, "naturalFoodAvailable": !!(foodNetwork && foodNetwork.totalRemaining > 0),
						"stoneWorkers": stoneWorkers, "metalWorkers": metalWorkers, "fields": fields, "farmWorkers": farmWorkers,
						"farmersPerField": preferredFarmersPerField, "targetWoodCivilians": policy.targetWoodCivilians, "postOpeningFoodFloor": policy.postOpeningFoodFloor,
						"postOpeningWoodFloor": policy.postOpeningWoodFloor, "postOpeningFoodWoodRatioForWood": policy.postOpeningFoodWoodRatioForWood,
						"maxDynamicWoodCivilians": policy.maxDynamicWoodCivilians, "dynamicWoodShortageBank": policy.dynamicWoodShortageBank,
						"foodSurplusRedirectThreshold": policy.foodSurplusRedirectThreshold,
						"foodSurplusNewCivilianWoodBank": policy.foodSurplusNewCivilianWoodBank, "foodSurplusNewCivilianWoodRatio": policy.foodSurplusNewCivilianWoodRatio,
						"miningStartCivilians": policy.miningStartCivilians,
						"miningMinimumCompletedFields": policy.miningMinimumCompletedFields,
						"miningFoodFloor": policy.miningFoodFloor, "miningWoodFloor": policy.miningWoodFloor,
						"miningTargetStoneWorkers": policy.miningTargetStoneWorkers, "miningTargetMetalWorkers": policy.miningTargetMetalWorkers
					});
					desired = d.job;
				}
				else if (!desired && matureFoodWoodRelease && woodCivilians < policy.maxDynamicWoodCivilians)
				{
					// Food is mature, the bank is healthy, and delivered food comfortably
					// covers current burn. Grow wood with NEW civilians only; established
					// farmers stay on food. The feedback signal turns this back off as soon
					// as food stops being genuinely surplus.
					desired = "wood";
					aiWarn("[EXPERT-FEEDBACK] new civilian=" + ent.id() + " -> wood mode=wood_release food=" +
						Math.round(resources.food) + " wood=" + Math.round(resources.wood) + " rate=" + foodWoodFeedback.rateRatio.toFixed(2));
				}
				else if (!desired && civilianBalance.active)
				{
					desired = this.resourceJobForEntity(ent, civilianBalance.target);
					aiWarn("[EXPERT-BALANCE] new civilian=" + ent.id() + " -> " + civilianBalance.target + " ratio=" + Number(civilianBalance.ratio || 1).toFixed(2));
				}
				else if (!desired)
				{
					const d = decidePostOpeningCivilianJob({
						"food": resources.food, "wood": resources.wood, "stone": resources.stone, "metal": resources.metal,
						"civilians": civilians.length, "woodCivilians": woodCivilians, "foodWorkers": foodWorkers,
						"requiredFoodWorkers": requiredFoodWorkers, "naturalFoodAvailable": !!(foodNetwork && foodNetwork.totalRemaining > 0),
						"stoneWorkers": stoneWorkers, "metalWorkers": metalWorkers, "fields": fields, "farmWorkers": farmWorkers,
						"farmersPerField": preferredFarmersPerField, "targetWoodCivilians": policy.targetWoodCivilians, "postOpeningFoodFloor": policy.postOpeningFoodFloor,
						"postOpeningWoodFloor": policy.postOpeningWoodFloor, "postOpeningFoodWoodRatioForWood": policy.postOpeningFoodWoodRatioForWood,
						"maxDynamicWoodCivilians": policy.maxDynamicWoodCivilians, "dynamicWoodShortageBank": policy.dynamicWoodShortageBank,
						"foodSurplusRedirectThreshold": policy.foodSurplusRedirectThreshold,
						"foodSurplusNewCivilianWoodBank": policy.foodSurplusNewCivilianWoodBank, "foodSurplusNewCivilianWoodRatio": policy.foodSurplusNewCivilianWoodRatio,
						"miningStartCivilians": policy.miningStartCivilians,
						"miningMinimumCompletedFields": policy.miningMinimumCompletedFields,
						"miningFoodFloor": policy.miningFoodFloor, "miningWoodFloor": policy.miningWoodFloor,
						"miningTargetStoneWorkers": policy.miningTargetStoneWorkers, "miningTargetMetalWorkers": policy.miningTargetMetalWorkers
					});
					desired = d.job;
				}

				if (["food", "food_owned", "farm"].includes(desired) && foodSlots <= 0)
				{
					// Keep permanent ownership on food. updateWorkers/assignFoodWorker will use
					// wood only as a temporary productive overflow and will pull this civilian
					// straight onto the next natural/field slot that opens.
					desired = "food_owned";
					aiWarn("[EXPERT-CAPACITY] civilian=" + ent.id() + " food-full -> temporary-wood (food-owned)");
				}
			}

			if (!desired)
				continue;
			this.setDesiredJob(gameState, ent, desired);
			if (desired === "wood")
			{
				++woodCivilians;
				// During the opening wood tranche, every newly-created civilian that is
				// assigned to wood after storehouse #2 appears helps finish that foundation.
				// Completion then commits the whole crew to the new woodsite. If the
				// foundation finished earlier this tick, primaryWoodWorksite already points
				// at the completed expansion and normal wood assignment takes over.
				if (!hadPermanentJob && entry.ordinal <= openingEnd)
					this.commitNewWoodCivilianToSecondStorehouse(gameState, ent);
			}
			else if (desired === "farm")
			{
				++farmWorkers; ++foodWorkers; foodSlots = Math.max(0, foodSlots - 1);
			}
			else if (desired === "food" || desired === "food_owned")
			{
				++foodWorkers; foodSlots = Math.max(0, foodSlots - 1);
			}
			else if (desired === "stone")
				++stoneWorkers;
			else if (desired === "metal")
				++metalWorkers;
		}

		// IT14.92: one economic authority after the protected opening. The forecast
		// chooses the shortage and donor; old food-vs-wood/mining peelers must not issue
		// contradictory cross-resource orders in the same update. Before the adaptive
		// window starts, retain the proven opening safety nets unchanged.
		if (this.resourceForecast && gameState.ai.elapsedTime >= policy.resourceBalanceStartTime)
			this.rebalanceExistingWorkers(gameState, openingEnd, genericBalance);
		else
		{
			this.applyFoodRecoveryRebalance(gameState, foodWoodFeedback);
			this.applyProFoodBankRebalance(gameState, foodWoodFeedback);
			this.applyFoodSurplusWoodRebalance(gameState, foodWoodFeedback, openingEnd);
			this.applyMiningTechBootstrap(gameState);
		}
		// The strategic mineral floor must remain active after the general forecast
		// governor starts; otherwise phase/Forge/Hoplite demand can coexist with one miner.
		this.applyStrategicMetalRebalance(gameState, openingEnd);
	}

	// Legacy cleanup only. IT15.8.9 retired the temporary citizen-soldier food exception;
	// food emergencies now preserve military/building ownership and use civilians,
	// infrastructure, or barter instead.
	applyProFoodBankRebalance(gameState, feedback)
	{
		const policy = mergePolicy();
		const bank = gameState.getResources();
		const food = Number(bank.food) || 0;
		const wood = Number(bank.wood) || 0;
		const triggerFood = Number(policy.proFoodEmergencyFoodBank) || 250;
		const triggerWood = Number(policy.proFoodEmergencyWoodBank) || 1000;
		const releaseFood = Number(policy.proFoodEmergencyReleaseFoodBank) || 500;
		const releaseWood = Number(policy.proFoodEmergencyReleaseWoodBank) || 750;
		const target = Math.max(1, Number(policy.proFoodEmergencySoldierTarget) || 6);
		const emergency = food < triggerFood && wood >= triggerWood;

		const temporary = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			if (ent.getMetadata(PlayerID, "expertTemporaryFoodWorker") === true)
				temporary.push(ent);
		}

		if (!emergency)
		{
			if (food < releaseFood && wood > releaseWood)
				return;
			for (const ent of temporary)
			{
				if (ent.getMetadata(PlayerID, "PartOfArmy") || ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
				    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined)
					continue;
				if (!this.setDesiredJob(gameState, ent, "citizenSoldierWood"))
					continue;
				ent.setMetadata(PlayerID, FARM_LOCK, undefined);
				ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
				ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
				ent.setMetadata(PlayerID, "expertTemporaryFoodWorker", undefined);
				aiWarn("[EXPERT-BANK] release temporary-food soldier=" + ent.id() +
					" bank=" + Math.round(food) + "/" + Math.round(wood));
			}
			return;
		}
		// Food emergencies are solved by civilians, infrastructure, or barter.
		// Citizen-soldiers remain on wood/building/military duty.
		return;

		let need = Math.max(0, target - temporary.length);
		if (!need)
			return;
		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry") ||
			    ent.getMetadata(PlayerID, "expertTemporaryFoodWorker") === true ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, "PartOfArmy") || ent.getMetadata(PlayerID, "transport") !== undefined ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			if (state.includes(".COMBAT."))
				continue;
			const current = ent.getMetadata(PlayerID, JOB_METADATA);
			if (current !== "citizenSoldierWood" && current !== "wood")
				continue;
			candidates.push(ent);
		}
		candidates.sort((a, b) => b.id() - a.id());
		for (const ent of candidates)
		{
			if (need <= 0) break;
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			const carried = carrying.reduce((sum, item) => sum + Math.max(0, Number(item && item.amount) || 0), 0);
			if (!this.setDesiredJob(gameState, ent, "food_owned"))
				continue;
			ent.setMetadata(PlayerID, "expertTemporaryFoodWorker", true);
			--need;
			aiWarn("[EXPERT-BANK] soldier wood->food worker=" + ent.id() +
				" bank=" + Math.round(food) + "/" + Math.round(wood) +
				(carried > 0 ? " deposit-first=" + Math.round(carried) : ""));
		}
	}

	applyFoodRecoveryRebalance(gameState, feedback)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!feedback || feedback.mode !== "food_recovery" || !(feedback.reassignCount > 0))
			return;
		if (now - this.lastFoodPressureRebalanceTime < policy.foodRecoveryReassignCooldownSeconds)
			return;

		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			const assignedJob = ent.getMetadata(PlayerID, JOB_METADATA);
			const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
			const actualResource = this.resourceGenericForSupply(supply) || ent.getMetadata(PlayerID, "gather-type");
			// IT15.0: move the worker who is ACTUALLY chopping wood, not only one whose
			// stale permanent metadata happens to say "wood".
			if (assignedJob !== "wood" && actualResource !== "wood")
				continue;
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "PartOfArmy") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined ||
			    ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK) || Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK))))
				continue;
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			if (state && state.includes(".COMBAT."))
				continue;
			const ordinal = Number(ent.getMetadata(PlayerID, CIVILIAN_ORDINAL));
			candidates.push({ ent, ordinal: Number.isFinite(ordinal) ? ordinal : 0 });
		}

		// Prefer the newest permanent civilian lumberjacks. This preserves the oldest
		// opening workers when possible while still allowing the nominal 20-worker
		// tranche to shrink when the live economy proves that 20 is temporarily too many.
		candidates.sort((a, b) => b.ordinal - a.ordinal || b.ent.id() - a.ent.id());
		const targetCount = Math.min(Number(feedback.reassignCount) || 0, candidates.length);
		if (!targetCount)
			return;
		let moved = 0;
		for (const item of candidates)
		{
			if (moved >= targetCount) break;
			if (item.productive && (!productiveWindowOpen || productiveMoved >= productiveBatch))
				continue;
			const ent = item.ent;
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			const carried = carrying.reduce((sum, item2) => sum + Math.max(0, Number(item2 && item2.amount) || 0), 0);
			if (!this.setDesiredJob(gameState, ent, "food_owned"))
				continue;
			// IT14.59: adaptive-food ownership is a consequence of an accepted transition,
			// never a side effect of a rejected lease-protected request.
			ent.setMetadata(PlayerID, EXPERT_ADAPTIVE_FOOD, true);
			++moved;
			aiWarn("[EXPERT-FEEDBACK] peel civilian=" + ent.id() + " wood->food mode=food_recovery bank=" +
				Math.round(feedback.food) + "/" + Math.round(feedback.wood) + " ratio=" + feedback.bankRatio.toFixed(2) +
				" rate=" + feedback.rateRatio.toFixed(2) + (carried > 0 ? " deposit-first=" + Math.round(carried) : ""));
		}
		if (moved)
			this.lastFoodPressureRebalanceTime = now;
	}

	applyFoodSurplusWoodRebalance(gameState, feedback, openingEnd)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!feedback || feedback.mode !== "wood_release" ||
		    now < policy.foodSurplusFarmerReleaseStartTime ||
		    feedback.food < policy.foodSurplusFarmerReleaseFoodBank ||
		    feedback.wood > policy.foodSurplusFarmerReleaseWoodBankCeiling)
			return;
		if (now - (Number(this.lastFoodSurplusWoodReleaseTime) || 0) < policy.foodSurplusFarmerReleaseCooldownSeconds)
			return;

		const fields = this.builtByClass(gameState, "Field");
		if (!fields.length)
			return;
		const extremeWoodStarvation =
			fields.length >= policy.extremeFoodWoodReleaseMinimumFields &&
			feedback.food >= policy.extremeFoodWoodReleaseFoodBank &&
			feedback.wood <= policy.extremeFoodWoodReleaseWoodBankCeiling;
		// IT14.71: the preferred four farmers are permanent. A merely healthy food
		// surplus is not permission to break farm ownership; only the existing extreme
		// wood-starvation escape hatch may release established farmers.
		if (!extremeWoodStarvation)
			return;
		const fieldIds = new Set(fields.map(field => field.id()));
		const loads = new Map(fields.map(field => [field.id(), 0]));
		// Count EVERY permanent lock first, including the protected opening civilians.
		// Candidate eligibility is evaluated separately so the overload test sees the
		// real field population rather than only the releasable subset.
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata)
				continue;
			const lockedId = Number(worker.getMetadata(PlayerID, FARM_LOCK));
			if (Number.isFinite(lockedId) && fieldIds.has(lockedId))
				loads.set(lockedId, (loads.get(lockedId) || 0) + 1);
		}

		const workers = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "PartOfArmy") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			const ordinal = Number(ent.getMetadata(PlayerID, CIVILIAN_ORDINAL));
			if (!Number.isFinite(ordinal) || ordinal <= openingEnd)
				continue;
			const lockedId = Number(ent.getMetadata(PlayerID, FARM_LOCK));
			workers.push({ ent, ordinal, lockedId });
		}

		// Release temporary overflow farmers first. Under ordinary surplus only the
		// fifth gatherer is normally eligible. Under an extreme 10-field food/wood imbalance,
		// IT14.35 may also release upper preferred farmers, but never below two per field.
		const candidates = [];
		for (const item of workers)
		{
			const current = item.ent.getMetadata(PlayerID, JOB_METADATA);
			if (current !== "farm")
				continue;
			if (!Number.isFinite(item.lockedId))
			{
				candidates.push({ ...item, overflow: 999, emergency: false });
				continue;
			}
			const load = loads.get(item.lockedId) || 0;
			if (load > policy.farmersPerField)
				candidates.push({ ...item, overflow: load - policy.farmersPerField, emergency: false });
			else if (extremeWoodStarvation && load > policy.extremeFoodWoodReleaseMinimumFarmersPerField)
				candidates.push({ ...item, overflow: load - policy.extremeFoodWoodReleaseMinimumFarmersPerField, emergency: true });
		}
		candidates.sort((a, b) => Number(a.emergency) - Number(b.emergency) ||
			b.overflow - a.overflow || b.ordinal - a.ordinal || b.ent.id() - a.ent.id());
		const releaseBatch = extremeWoodStarvation ?
			Math.max(policy.foodSurplusFarmerReleaseBatch, policy.extremeFoodWoodReleaseBatch) :
			policy.foodSurplusFarmerReleaseBatch;
		const targetCount = Math.min(releaseBatch, candidates.length);
		if (!targetCount)
			return;

		let moved = 0;
		for (const item of candidates)
		{
			if (moved >= targetCount) break;
			const ent = item.ent;
			if (!this.setDesiredJob(gameState, ent, "wood"))
				continue;
			// Only release permanent field/home ownership after the cross-resource move
			// is accepted. IT14.58 could strip FARM_LOCK even when the lease rejected it.
			if (Number.isFinite(item.lockedId))
			{
				ent.setMetadata(PlayerID, FARM_LOCK, undefined);
				loads.set(item.lockedId, Math.max(0, (loads.get(item.lockedId) || 1) - 1));
			}
			ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
			ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
			ent.setMetadata(PlayerID, EXPERT_ADAPTIVE_FOOD, undefined);
			++moved;
			aiWarn("[EXPERT-FEEDBACK] release farmer=" + ent.id() + " farm->wood mode=wood_release bank=" +
				Math.round(feedback.food) + "/" + Math.round(feedback.wood) +
				" rate=" + feedback.rateRatio.toFixed(2) +
				(Number.isFinite(item.lockedId) ? " field=" + item.lockedId : " temporary-overflow") +
				(item.emergency ? " emergency-two-per-field" : ""));
		}
		if (moved)
			this.lastFoodSurplusWoodReleaseTime = now;
	}



	applyMiningTechBootstrap(gameState)
	{
		const policy = mergePolicy();
		if (!gameState.currentPhase || gameState.currentPhase() !== 1 ||
		    gameState.getPopulation() < policy.miningTechBootstrapMinimumPopulation ||
		    this.builtByClass(gameState, "Field").length < policy.miningTechBootstrapMinimumFields)
			return;
		const bank = gameState.getResources();
		const available = new Map(gameState.findAvailableTech() || []);
		const phaseInfo = this.phaseTechInfo(gameState);
		const phaseCost = phaseInfo && phaseInfo.cost || {};
		const horizon = Math.max(10, Number(policy.miningTechBootstrapProjectionSeconds) || 35);
		let candidate;
		for (const name of P1_MINING_TECHS)
		{
			if (gameState.isResearched(name) || gameState.isResearching(name) || !available.has(name))
				continue;
			const tech = available.get(name);
			const raw = tech && tech._template && tech._template.cost || {};
			const cost = { food: Number(raw.food) || 0, wood: Number(raw.wood) || 0,
				stone: Number(raw.stone) || 0, metal: Number(raw.metal) || 0 };
			const required = {
				food: cost.food + (Number(phaseCost.food) || 0) + policy.miningTechP1FoodReserve,
				wood: cost.wood + (Number(phaseCost.wood) || 0) + policy.miningTechP1WoodReserve,
				stone: cost.stone + (Number(phaseCost.stone) || 0),
				metal: cost.metal + (Number(phaseCost.metal) || 0)
			};
			const projectedFood = (Number(bank.food) || 0) + Math.max(0, Number(this.foodIncomeEMA) || 0) * horizon;
			const projectedWood = (Number(bank.wood) || 0) + Math.max(0, Number(this.woodIncomeEMA) || 0) * horizon;
			const stoneShort = Math.max(0, required.stone - (Number(bank.stone) || 0));
			if (!stoneShort || projectedFood < required.food || projectedWood < required.wood ||
			    (Number(bank.metal) || 0) < required.metal)
				continue;
			candidate = { name, cost, required, stoneShort };
			break;
		}
		if (!candidate)
			return;
		// Food/wood remain primary. Do not peel a stressed wood line simply because a
		// mining tech will eventually be useful.
		const primaryPressure = this.expertEcoResourcePressure(gameState);
		if (primaryPressure.woodPressure >= 1.6 || (Number(bank.wood) || 0) < 300)
			return;
		let stoneWorkers = 0;
		const donors = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "stone")
				++stoneWorkers;
			else if (hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry") &&
			         (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood"))
				donors.push(ent);
		}
		const need = Math.max(0, Math.min(policy.miningTechBootstrapStoneWorkers - stoneWorkers, donors.length));
		if (!need)
			return;
		donors.sort((a,b) => b.id() - a.id());
		let moved = 0;
		for (const donor of donors)
		{
			if (moved >= need) break;
			if (!this.setDesiredJob(gameState, donor, "stone"))
				continue;
			++moved;
			aiWarn("[EXPERT-MINING] affordability-bootstrap tech=" + candidate.name + " worker=" + donor.id() +
				" stoneShort=" + Math.round(candidate.stoneShort) + " projectedPrimary=" +
				Math.round((Number(bank.food) || 0) + Math.max(0, Number(this.foodIncomeEMA) || 0) * horizon) + "/" +
				Math.round((Number(bank.wood) || 0) + Math.max(0, Number(this.woodIncomeEMA) || 0) * horizon));
		}
	}

	applyStrategicMetalRebalance(gameState, openingEnd)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < policy.strategicMetalRebalanceStartTime ||
		    now - (Number(this.lastStrategicMetalRebalanceTime) || 0) < policy.strategicMetalReassignCooldownSeconds)
			return;

		const phase = gameState.currentPhase ? Number(gameState.currentPhase()) || 1 : 1;
		const pop = Number(gameState.getPopulation()) || 0;
		const barracks = this.builtByClass(gameState, "Barracks").length;
		// IT14.38 metal floor: three miners once the two-barracks P1 economy exists,
		// six immediately in Town, and eight in a mature two-forge Town economy.
		// Forge research should not wait for a giant food bank before metal exists.
		const doctrine = this.ensureStrategicDoctrine(gameState);
		let target = 0;
		let stoneTarget = 0;
		if (phase >= 2)
		{
			target = pop >= 120 && this.builtByClass(gameState, "Forge").length >= 2 ? 8 : 6;
			stoneTarget = pop >= 100 ? 4 : 3;
		}
		else if (barracks >= 1 && pop >= 45 && doctrine &&
		         ["p2_tech_push", "p3_boom_all_in", "late_p1_rush", "early_p1_rush"].includes(doctrine.id))
		{
			target = barracks >= 2 || pop >= 60 ? 3 : 2;
			stoneTarget = 2;
		}
		const metalForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.metal;
		const criticalProductionMetal = barracks >= 1 && pop >= 45 &&
			(metalForecast && metalForecast.status === "critical" ||
			 Number(gameState.getResources().metal) < policy.strategicMetalBankFloor);
		if (criticalProductionMetal)
			target = Math.max(target, pop >= 60 ? 6 : 3);
		if (!target && !stoneTarget)
			return;

		const bank = gameState.getResources();
		let metalWorkers = 0;
		const stoneCandidates = [];
		const woodSoldiers = [];
		const woodCivilians = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !this.isExpertEconomyEntity(ent) ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined ||
			    !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "metal")
				++metalWorkers;
			else if (job === "stone")
				stoneCandidates.push(ent);
			else if (hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") &&
			         (job === "wood" || job === "food_overflow_wood" ||
			          job === "food_owned" && ent.getMetadata(PlayerID, "gather-type") === "wood") &&
			         !Number.isFinite(Number(ent.getMetadata(PlayerID, FARM_LOCK))))
				woodCivilians.push(ent);
			else if (hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry") &&
			         (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood"))
				woodSoldiers.push(ent);
		}
		const stoneWorkers = stoneCandidates.length;
		if (metalWorkers >= target && stoneWorkers >= stoneTarget && bank.metal >= policy.strategicMetalBankFloor * 0.75)
			return;

		let needed = Math.max(0, Math.min(policy.strategicMetalReassignBatch, target - metalWorkers));
		let moved = 0;
		const reassigned = new Set();

		// Stone is the first donor whenever it is ahead of metal.
		const stoneDonorFloor = phase === 1 ? Math.max(200, Number(policy.miningTechBootstrapStoneBankTarget) + 100) : 200;
		if (needed && stoneWorkers > stoneTarget && bank.stone >= Math.max(stoneDonorFloor, bank.metal * 1.10))
		{
			stoneCandidates.sort((a, b) => b.id() - a.id());
			for (const ent of stoneCandidates)
			{
				if (moved >= needed) break;
				if (!this.setDesiredJob(gameState, ent, "metal", { "force": !!criticalProductionMetal }))
					continue;
				reassigned.add(ent.id());
				++moved;
				aiWarn("[EXPERT-METAL] stone->metal worker=" + ent.id() + " target=" + target + " bank=" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
			}
		}

		if (moved < needed && (woodCivilians.length >= Math.max(18, Number(policy.targetWoodCivilians) - 2) && bank.wood >= 350 ||
		    criticalProductionMetal && woodCivilians.length + woodSoldiers.length - moved > 8))
		{
			woodCivilians.sort((a, b) => b.id() - a.id());
			const ent = woodCivilians[0];
			if (ent && this.setDesiredJob(gameState, ent, "metal", { "force": !!criticalProductionMetal }))
			{
				reassigned.add(ent.id());
				++moved;
				aiWarn("[EXPERT-METAL] wood-civilian->metal worker=" + ent.id() + " target=" + target);
			}
		}

		// If metal is critically absent, peel a small number of citizen-soldier
		// lumberjacks. Never do this wholesale: wood remains the infrastructure fuel.
		if (moved < needed && (bank.wood >= 350 || metalWorkers + moved < 2 ||
		    criticalProductionMetal && woodCivilians.length + woodSoldiers.length - moved > 8))
		{
			woodSoldiers.sort((a, b) => b.id() - a.id());
			for (const ent of woodSoldiers)
			{
				if (moved >= needed) break;
				if (criticalProductionMetal && woodCivilians.length + woodSoldiers.length - moved <= 8) break;
				if (!this.setDesiredJob(gameState, ent, "metal", { "force": !!criticalProductionMetal }))
					continue;
				reassigned.add(ent.id());
				++moved;
				aiWarn("[EXPERT-METAL] wood-soldier->metal worker=" + ent.id() + " target=" + target + " bank=" + Math.round(bank.wood) + "/" + Math.round(bank.metal));
			}
		}

		// Last resort: a mature food economy may release only the third farmer.
		if (moved < needed && bank.food >= Math.max(700, policy.strategicMetalFoodBank))
		{
			const fields = this.builtByClass(gameState, "Field");
			const fieldIds = new Set(fields.map(f => f.id()));
			const loads = new Map(fields.map(f => [f.id(), 0]));
			for (const ent of gameState.getOwnUnits().values())
			{
				if (!ent || !ent.getMetadata) continue;
				const id = Number(ent.getMetadata(PlayerID, FARM_LOCK));
				if (Number.isFinite(id) && fieldIds.has(id)) loads.set(id, (loads.get(id) || 0) + 1);
			}
			const farmers = [];
			for (const ent of gameState.getOwnUnits().values())
			{
				if (!ent || !entityPosition(ent) || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") ||
				    ent.getMetadata(PlayerID, JOB_METADATA) !== "farm" || ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
				    ent.getMetadata(PlayerID, PENDING_JOB_METADATA) || !this.attackPlanAllowsEconomicWork(gameState, ent))
					continue;
				const ordinal = Number(ent.getMetadata(PlayerID, CIVILIAN_ORDINAL));
				if (!Number.isFinite(ordinal) || ordinal <= openingEnd) continue;
				const lockedId = Number(ent.getMetadata(PlayerID, FARM_LOCK));
				if (!Number.isFinite(lockedId) || (loads.get(lockedId) || 0) <= policy.strategicMetalMinimumFarmersPerField) continue;
				farmers.push({ ent, lockedId, ordinal });
			}
			farmers.sort((a,b) => b.ordinal-a.ordinal || b.ent.id()-a.ent.id());
			for (const item of farmers)
			{
				if (moved >= needed) break;
				if ((loads.get(item.lockedId) || 0) <= policy.strategicMetalMinimumFarmersPerField) continue;
				if (!this.setDesiredJob(gameState, item.ent, "metal", { "force": !!criticalProductionMetal }))
					continue;
				item.ent.setMetadata(PlayerID, FARM_LOCK, undefined);
				item.ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
				item.ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
				loads.set(item.lockedId, (loads.get(item.lockedId) || 1) - 1);
				++moved;
				aiWarn("[EXPERT-METAL] farm->metal worker=" + item.ent.id() + " target=" + target + " field=" + item.lockedId);
			}
		}

		if (moved)
			this.lastStrategicMetalRebalanceTime = now;

		let stoneNeed = Math.max(0, stoneTarget - stoneWorkers);
		for (const ent of [...woodCivilians.slice(1), ...woodSoldiers])
		{
			if (!stoneNeed || bank.wood < 350)
				break;
			if (reassigned.has(ent.id()))
				continue;
			if (!this.setDesiredJob(gameState, ent, "stone"))
				continue;
			--stoneNeed;
			this.lastStrategicMetalRebalanceTime = now;
			aiWarn("[EXPERT-MINERALS] wood->stone worker=" + ent.id() + " target=" + stoneTarget);
		}
	}

	workerActualResource(gameState, ent)
	{
		if (!ent || !ent.getMetadata)
			return undefined;
		const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
		const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
		if (supply && ["food", "wood", "stone", "metal"].includes(this.resourceGenericForSupply(supply)) &&
		    (hasLiveGatherOrder(ent, supply.id()) || state.includes("GATHER")))
			return this.resourceGenericForSupply(supply);
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		const carriedType = carrying.find(item => item && ["food", "wood", "stone", "metal"].includes(item.type) && Number(item.amount) > 0);
		if (carriedType && (state.includes("RETURNRESOURCE") || state.includes("RETURNINGRESOURCE")))
			return carriedType.type;
		const generic = ent.getMetadata(PlayerID, "gather-type");
		return ["food", "wood", "stone", "metal"].includes(generic) && state.includes("GATHER") ? generic : undefined;
	}

	redirectWorkerToForecastResource(gameState, ent, target)
	{
		const desired = this.resourceJobForEntity(ent, target);
		const current = ent.getMetadata(PlayerID, JOB_METADATA);
		const actual = this.workerActualResource(gameState, ent);
		if (!actual || actual === target)
			return false;

		// IT14.92: if this is already a temporary fallback worker, preserve its long-
		// term ownership. In particular, a future farmer physically mining surplus
		// stone should be sent to needed wood WITHOUT becoming a permanent lumberjack.
		// The farm-crew system can then reclaim the same civilian when capacity opens.
		const metadataResource = jobResourceType(current);
		const preserveOwnership = ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true ||
			current === "food_owned" || current === "farm" || (metadataResource && metadataResource !== actual);
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		const amount = carrying.reduce((sum, item) => sum + Math.max(0, Number(item && item.amount) || 0), 0);
		if (preserveOwnership)
		{
			if (amount > 0)
			{
				returnResources(gameState, ent);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, target);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, (Number(gameState.ai.elapsedTime) || 0) + mergePolicy().temporaryFallbackLeaseSeconds);
				ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
				ent.setMetadata(PlayerID, "gather-type", undefined);
				return true;
			}
			const access = getLandAccess(gameState, ent);
			return this.assignSafeFallback(gameState, ent, access, [target]);
		}

		if (current !== desired)
			return this.setDesiredJob(gameState, ent, desired);
		ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
		ent.setMetadata(PlayerID, "gather-type", undefined);
		ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
		ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, (Number(gameState.ai.elapsedTime) || 0) + mergePolicy().resourceJobLeaseSeconds);
		ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, target);
		if (ent.stopMoving) ent.stopMoving();
		if (!hasClass(ent, "Cavalry")) ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
		return true;
	}

	forecastFallbackPreference(gameState, ent, job, preferred)
	{
		const base = [...new Set((preferred || []).filter(type => ["food", "wood", "stone", "metal"].includes(type)))];
		if (!this.resourceForecast || !base.length)
			return base;
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const permanent = jobResourceType(job);
		// Protect the scripted opening from the old "wood order missed -> everybody mines
		// stone" fallback. Before the adaptive economy starts, only food/wood overflow is
		// sensible unless a worker was explicitly assigned to a finite resource.
		if (now < (Number(policy.resourceBalanceStartTime) || 165))
		{
			if (permanent === "stone" || permanent === "metal")
				return [permanent, "wood"].filter(type => base.includes(type));
			if (permanent === "food" || ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true)
				return ["food", "wood"].filter(type => base.includes(type));
			return base.includes("wood") ? ["wood"] : base.slice(0, 1);
		}
		const maxCoverage = Math.max(1, Number(policy.resourceForecastFallbackMaximumCoverage) || 1.6);
		const useful = base.map(type => this.resourceForecast.resources[type]).filter(Boolean).filter(resource =>
			resource.status === "critical" || resource.status === "short" ||
			(resource.status !== "surplus" && resource.coverageRatio < maxCoverage));
		useful.sort((a, b) =>
			Number(b.status === "critical") - Number(a.status === "critical") ||
			Number(b.status === "short") - Number(a.status === "short") ||
			b.needScore - a.needScore || a.coverageRatio - b.coverageRatio);
		return useful.map(resource => resource.type);
	}

	resourceJobForEntity(ent, generic)
	{
		if (generic === "food")
			return "food_owned";
		if (generic === "wood")
			return hasClass(ent, "CitizenSoldier") ? "citizenSoldierWood" : "wood";
		if (generic === "stone" || generic === "metal")
			return generic;
		return "wood";
	}

	rebalanceExistingWorkers(gameState, openingEnd, balance)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!balance || !balance.active || !balance.strong || now < policy.resourceBalanceStartTime)
			return;
		const critical = !!balance.forecastCritical;
		const extreme = !!balance.extreme || Number(balance.ratio || 1) >= policy.resourceBalanceExtremeRatio;
		const cooldown = critical ? (Number(policy.resourceForecastCriticalReassignCooldownSeconds) || 3) :
			balance.forecast ? (Number(policy.resourceForecastReassignCooldownSeconds) || 6) :
			extreme ? policy.resourceBalanceExtremeCooldownSeconds : policy.resourceBalanceReassignCooldownSeconds;
		if (now - this.lastResourceRebalanceTime < cooldown)
			return;

		const donorOrder = [];
		if (balance.surplus) donorOrder.push(balance.surplus);
		if (this.resourceForecast && this.resourceForecast.rankedSurplus)
			for (const resource of this.resourceForecast.rankedSurplus)
				if (resource && resource.type !== balance.target && !donorOrder.includes(resource.type) &&
				    (resource.status === "surplus" || resource.floatAmount >= 300 || resource.coverageRatio >= 1.5))
					donorOrder.push(resource.type);
		const donorRank = new Map(donorOrder.map((type, index) => [type, index]));
		const rushFoodCivilianDoctrine = this.strategyDoctrine &&
			(this.strategyDoctrine.id === "early_p1_rush" || this.strategyDoctrine.id === "late_p1_rush");
		const candidates = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!entityPosition(ent) || !this.isExpertEconomyEntity(ent) || hasClass(ent, "Cavalry"))
				continue;
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, PENDING_JOB_METADATA) ||
			    ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "PartOfArmy") ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined ||
			    ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK))
				continue;
			const state = ent.unitAIState ? ent.unitAIState() : "";
			if (state && state.includes(".COMBAT."))
				continue;
			const soldier = hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry");
			const civilian = hasClass(ent, "Civilian") && !soldier;
			// IT15.1: generic forecast balancing may move citizen-soldiers, but it may not
			// dismantle the rush's dedicated-civilian food backbone after syncJobs built it.
			if (civilian && rushFoodCivilianDoctrine)
				continue;
			if (soldier && balance.target === "food")
				continue;
			// Permanent civilian wood ownership normally remains capped by the opening
			// tranche. IT14.51 exception: under an EXTREME live bank mismatch, post-opening
			// civilian miners may leave the surplus finite resource for wood. This is the
			// 4k-stone/50-wood escape hatch; ordinary balance still uses soldiers first.
			if (civilian && balance.target === "wood" && !extreme && !critical)
			{
				const actualNow = this.workerActualResource(gameState, ent);
				const metadataNow = jobResourceType(ent.getMetadata(PlayerID, JOB_METADATA));
				if (!actualNow || actualNow === metadataNow)
					continue;
			}
			const lockedFieldId = Number(ent.getMetadata(PlayerID, FARM_LOCK));
			// Permanent civilian farmers remain sacred. A citizen-soldier may have used a
			// field as temporary food work and is still eligible for strategic rebalance.
			if (civilian && Number.isFinite(lockedFieldId))
				continue;
			const current = ent.getMetadata(PlayerID, JOB_METADATA);
			const metadataResource = jobResourceType(current);
			const actualResource = this.workerActualResource(gameState, ent);
			const donorResource = actualResource || metadataResource;
			if (!donorRank.has(donorResource))
				continue;

			if (!soldier && !civilian)
				continue;
			const ordinal = Number(ent.getMetadata(PlayerID, CIVILIAN_ORDINAL));
			const temporaryMismatch = !!(actualResource && metadataResource && actualResource !== metadataResource);
			// IT15.3 worker inertia: do not turn around a worker who is already travelling
			// or returning a load. The previous critical-forecast path bypassed this and
			// repeatedly converted useful labor into cross-map walking.
			const travelling = state.includes("GATHER.APPROACHING") || state.includes("GATHER.WALKING") ||
				state.includes("RETURNINGRESOURCE") || state.includes("RETURNRESOURCE");
			if (travelling && !temporaryMismatch)
				continue;
			const productive = !!(actualResource && actualResource === donorResource && state.includes("GATHER.GATHERING"));
			const idle = !!(ent.isIdle && ent.isIdle());
			const lastStrategicMove = Number(ent.getMetadata(PlayerID, EXPERT_STRATEGIC_MOVE_AT));
			if (Number.isFinite(lastStrategicMove) && now - lastStrategicMove <
			    (Number(policy.resourceProductiveReassignCooldownSeconds) || 12))
				continue;
			// Opening ownership remains protected, but an opening food/wood civilian who is
			// TEMPORARILY mining a surplus is not really a mineral worker. Reclaim that
			// accidental fallback immediately instead of letting metadata hide it.
			if (civilian && (!Number.isFinite(ordinal) || ordinal <= openingEnd) && !temporaryMismatch)
				continue;
			candidates.push({ ent, soldier, ordinal: Number.isFinite(ordinal) ? ordinal : 0,
				actualResource, metadataResource, donorResource, temporaryMismatch, productive, idle });
		}

		// IT15.3: cheapest moves first: accidental fallback mismatch, truly idle workers,
		// then flexible non-gathering soldiers. Productive gatherers are LAST and capped
		// separately, so a forecast shortage cannot make 20-50 workers march together.
		candidates.sort((a, b) => Number(b.temporaryMismatch) - Number(a.temporaryMismatch) ||
			Number(b.idle) - Number(a.idle) || Number(a.productive) - Number(b.productive) ||
			(donorRank.get(a.donorResource) || 0) - (donorRank.get(b.donorResource) || 0) ||
			Number(b.soldier) - Number(a.soldier) || b.ordinal - a.ordinal || b.ent.id() - a.ent.id());
		const baseTarget = critical ? Math.min(Number(policy.resourceForecastCriticalReassignBatch) || 10,
			Number(policy.resourceCriticalTotalReassignBatch) || 5) :
			balance.forecast ? (Number(policy.resourceForecastReassignBatch) || 4) :
			extreme ? policy.resourceBalanceExtremeBatch : policy.resourceBalanceReassignBatch;
		const targetCount = Math.min(baseTarget, candidates.length);
		if (!targetCount)
			return;
		const productiveBatch = Math.max(0, Number(policy.resourceProductiveReassignBatch) || 1);
		const productiveCooldown = Math.max(1, Number(policy.resourceProductiveReassignCooldownSeconds) || 20);
		const productiveWindowOpen = now - this.lastProductiveResourceRebalanceTime >= productiveCooldown;
		// IT15.4 hard worker-uptime invariant. IT15.3 calculated these limits but
		// accidentally never enforced them inside the move loop. Productive gatherers
		// now move only during a true extreme+critical shortage, one tiny wave at a
		// time. Idle, temporary-mismatch and otherwise nonproductive labor remains
		// available immediately.
		const productiveEmergency = critical && extreme &&
			Number(balance.ratio || 1) >= (Number(policy.resourceProductiveReassignMinimumRatio) || 2.25);
		let moved = 0, productiveMoved = 0;
		for (const item of candidates)
		{
			if (moved >= targetCount) break;
			if (item.productive && (!productiveEmergency || !productiveWindowOpen || productiveMoved >= productiveBatch))
				continue;
			const ent = item.ent;
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			const carried = carrying.reduce((sum, item2) => sum + Math.max(0, Number(item2 && item2.amount) || 0), 0);
			if (!this.redirectWorkerToForecastResource(gameState, ent, balance.target))
				continue;
			ent.setMetadata(PlayerID, EXPERT_STRATEGIC_MOVE_AT, now);
			++moved;
			if (item.productive)
				++productiveMoved;
			aiWarn((balance.forecast ? "[EXPERT-FORECAST]" : "[EXPERT-BALANCE]") + " peel worker=" + ent.id() + " " + item.donorResource + "->" + balance.target +
				(item.temporaryMismatch ? " actual-over-metadata=1" : "") +
				" ratio=" + Number(balance.ratio || 1).toFixed(2) + (critical ? " critical=1" : "") +
				(carried > 0 ? " deposit-first=" + Math.round(carried) : ""));
		}
		if (moved)
			this.lastResourceRebalanceTime = now;
		if (productiveMoved)
			this.lastProductiveResourceRebalanceTime = now;
	}

	resourceJobChangeUrgent(gameState, current, desired)
	{
		const policy = mergePolicy();
		const target = jobResourceType(desired);
		const bank = gameState.getResources();
		// IT14.91: forecast-critical means the next planned purchases cannot be funded
		// by bank + accessible stock + income. That is a genuine cross-resource emergency
		// for any resource, not only the old food/wood special cases.
		if (target && this.forecastResourceCritical(target))
			return true;
		const forecastMove = this.resourceForecast ? this.forecastDirective(["food", "wood", "stone", "metal"]) : undefined;
		if (target && forecastMove && forecastMove.active && forecastMove.strong && forecastMove.target === target &&
		    jobResourceType(current) === forecastMove.surplus)
			return true;
		if (target === "food")
			// IT14.71: ordinary food-pressure feedback no longer uproots established
			// civilian lumberjacks. New civilians and temporary citizen-soldiers solve
			// normal food pressure; a permanent civilian crosses resources only in a
			// genuine emergency bank state.
			return (Number(bank.food) || 0) <= policy.resourceJobEmergencyFoodBank;
		if (target === "wood")
			return this.phaseWoodCrisis || this.woodIncomeStalled ||
				(Number(bank.wood) || 0) <= policy.resourceJobEmergencyWoodBank;
		return false;
	}

	setDesiredJob(gameState, ent, desired, options = {})
	{
		if (!ent || !ent.getMetadata || !ent.setMetadata)
			return false;
		const current = ent.getMetadata(PlayerID, JOB_METADATA);
		const pending = ent.getMetadata(PlayerID, PENDING_JOB_METADATA);
		if (current === "wood" && desired !== "wood" && this.rushWood?.active &&
		    this.rushWood.ids.includes(ent.id()) && !this.economicSafety?.active)
			return false;
		if (current === desired || pending === desired)
			return false;
		const cross = isCrossResourceJobChange(current, desired);
		const now = Number(gameState.ai.elapsedTime) || 0;
		const forced = !!(options && options.force);
		const urgent = forced || (cross && this.resourceJobChangeUrgent(gameState, current, desired));
		const permanentCivilian = hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry");
		// IT14.71 user contract: once a civilian owns a resource, that resource is
		// effectively permanent. Construction may interrupt work without changing the
		// job. Cross-resource reassignment is reserved for a true food/wood emergency.
		if (cross && permanentCivilian && current && !urgent)
			return false;
		if (cross && !urgent)
		{
			const leaseUntil = Number(ent.getMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL));
			if (Number.isFinite(leaseUntil) && now < leaseUntil)
				return false;
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			// Do not turn around a worker who is already walking to a valid gather order.
			if ((state.includes("GATHER.APPROACHING") || state.includes("GATHER.WALKING")) && Number.isFinite(currentTargetId(ent)))
				return false;
		}
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		const amount = carrying.reduce((sum, item) => sum + Math.max(0, Number(item && item.amount) || 0), 0);
		if (amount > 0)
		{
			try
			{
				executeWorkerAction(gameState, ent.id(), { "action": "RETURN_RESOURCES", "nextJob": desired }, {}, { "returnResources": returnResources }, { "playerId": PlayerID });
				if (cross)
				{
					ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, now + mergePolicy().resourceJobLeaseSeconds);
					ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, jobResourceType(desired));
				}
				return true;
			}
			catch (e) { return false; }
		}
		if (cross)
		{
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			ent.setMetadata(PlayerID, "gather-type", undefined);
			ent.setMetadata(PlayerID, FOOD_SITE, undefined);
			ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, undefined);
			ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, undefined);
			ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, now + mergePolicy().resourceJobLeaseSeconds);
			ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, jobResourceType(desired));
			// A forced doctrine transfer must also cancel the old engine gather order;
			// changing metadata alone does not make a lumberjack stop chopping.
			if (forced && ent.stopMoving)
				ent.stopMoving();
		}
		ent.setMetadata(PlayerID, JOB_METADATA, desired);
		ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
		if (ent.getMetadata(PlayerID, TASK_KEY) === undefined && !hasClass(ent, "Cavalry"))
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
		return true;
	}

	finishPendingJob(gameState, ent)
	{
		if (!ent || !ent.getMetadata || !ent.setMetadata) return;
		const pending = ent.getMetadata(PlayerID, PENDING_JOB_METADATA);
		if (!pending) return;
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		if (carrying.some(item => item && Number(item.amount) > 0)) return;
		ent.setMetadata(PlayerID, JOB_METADATA, pending);
		ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
		ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_UNTIL, (Number(gameState.ai.elapsedTime) || 0) + mergePolicy().resourceJobLeaseSeconds);
		ent.setMetadata(PlayerID, EXPERT_JOB_LEASE_RESOURCE, jobResourceType(pending));
	}

	constructionWorkers(gameState, taskId)
	{
		const out = [];
		for (const ent of gameState.getOwnUnits().values())
			if (ent.getMetadata && ent.getMetadata(PlayerID, TASK_KEY) === taskId)
				out.push(ent);
		return out;
	}

	releaseConstructionWorker(ent, taskId)
	{
		if (!ent || !ent.getMetadata || !ent.setMetadata)
			return;
		if (ent.getMetadata(PlayerID, TASK_KEY) !== taskId)
			return;
		ent.setMetadata(PlayerID, TASK_KEY, undefined);
		ent.setMetadata(PlayerID, "target-foundation", undefined);
		if (!hasClass(ent, "Cavalry"))
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
	}

	releaseConstructionTeam(gameState, taskId)
	{
		for (const ent of this.constructionWorkers(gameState, taskId))
			this.releaseConstructionWorker(ent, taskId);
	}

	commitCompletedStorehouseBuilders(gameState, taskId, storehouseId)
	{
		const store = Number.isFinite(Number(storehouseId)) ? gameState.getEntityById(Number(storehouseId)) : undefined;
		const team = this.constructionWorkers(gameState, taskId);
		const intent = this.activeTaskBuildIntent[taskId] || {};
		const openingWoodStorehouse = this.builtByClass(gameState, "Storehouse").length <= 1;
		const generic = intent.resourceGeneric || (this.pendingWoodSelectionByTask[taskId] ? "wood" :
			openingWoodStorehouse ? "wood" : undefined);
		for (const ent of team)
			this.releaseConstructionWorker(ent, taskId);
		if (!store || !entityPosition(store))
			return;
		// IT14.92: a Storehouse is not automatically a lumber camp. 14.91 converted
		// builders of mixed/mineral Storehouses into woodcutters, which both corrupted
		// worker allocation and made building placement change economic strategy.
		if (generic && generic !== "wood")
		{
			aiWarn("[EXPERT-SERVICE] completed storehouse preserves builders resource=" + generic +
				" site=" + store.id() + " workers=" + team.length);
			return;
		}
		if (!generic && !this.pendingWoodSelectionByTask[taskId])
			return;
		let committed = 0;
		for (const ent of team)
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata || hasClass(ent, "Cavalry"))
				continue;
			ent.setMetadata(PlayerID, WORKSITE_ID, store.id());
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			ent.setMetadata(PlayerID, "gather-type", "wood");
			ent.setMetadata(PlayerID, JOB_METADATA, hasClass(ent, "CitizenSoldier") ? "citizenSoldierWood" : "wood");
			ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_IDLE);
			if (ent.stopMoving) ent.stopMoving();
			++committed;
		}
		if (committed)
			aiWarn("[EXPERT-WOOD] completed storehouse crew committed site=" + store.id() + " workers=" + committed);
	}


	activeSecondStorehouseFoundation(gameState)
	{
		const taskId = this.activeTaskByKind.storehouse;
		if (!taskId || this.builtByClass(gameState, "Storehouse").length !== 1)
			return undefined;
		let observed;
		try { observed = this.foundationTracker.observeTask(gameState, taskId); }
		catch (e) { return undefined; }
		if (!observed || observed.state !== "foundation" || !Number.isFinite(observed.foundationId))
			return undefined;
		const foundation = gameState.getEntityById(observed.foundationId);
		if (!foundation || !entityPosition(foundation))
			return undefined;
		return { taskId, foundation };
	}

	commitNewWoodCivilianToSecondStorehouse(gameState, ent)
	{
		if (!ent || !ent.getMetadata || !ent.setMetadata || !hasClass(ent, "Civilian") ||
		    hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
			return false;
		const active = this.activeSecondStorehouseFoundation(gameState);
		if (!active)
			return false;
		// New civilians have empty hands. Still guard the rare case where another system
		// handed them resources before this tick; deposit first rather than deleting cargo.
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		ent.setMetadata(PlayerID, WORKSITE_ID, undefined);
		ent.setMetadata(PlayerID, TASK_KEY, active.taskId);
		ent.setMetadata(PlayerID, "target-foundation", active.foundation.id());
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_BUILDER);
		if (carrying.some(item => item && Number(item.amount) > 0))
		{
			const queued = returnResources(gameState, ent);
			this.diagnoseWorkerOrder(ent, "build:storehouse", active.foundation.id(), queued ? "RETURNING_RESOURCES" : "NO_DROPSITE");
			return true;
		}
		const order = ensureRepairOrder(ent, active.foundation, false);
		this.diagnoseWorkerOrder(ent, "build:storehouse", active.foundation.id(), order.status);
		aiWarn("[EXPERT-WOOD] new civilian=" + ent.id() + " joins second storehouse foundation=" + active.foundation.id());
		return order.status !== "FAILED";
	}

	applyOpeningBuildingPassThrough(gameState, cc, includeGatherers = false)
	{
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!cc)
			return;
		// The CC has one rally point, shared by every occupant. Process just one
		// destination at a time so a storehouse exit cannot reroute berry workers.
		let activeTargetId;
		for (const occupant of gameState.getOwnUnits().values())
			if (occupant && occupant.getMetadata &&
			    Number(occupant.getMetadata(PlayerID, "expertOpeningTeleportHolder")) === cc.id() &&
			    !Number.isFinite(Number(occupant.getMetadata(PlayerID, "expertOpeningTeleportUnloadAt"))))
			{
				activeTargetId = Number(occupant.getMetadata(PlayerID, "expertOpeningTeleportTarget"));
				break;
			}
		// Finish an already-started pass-through first. The target rally point gives the
		// engine the desired exit side; normal construction ownership reissues the repair
		// order immediately after the unit materializes outside the CC.
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || Number(ent.getMetadata(PlayerID, "expertOpeningTeleportHolder")) !== cc.id())
				continue;
			const targetId = Number(ent.getMetadata(PlayerID, "expertOpeningTeleportTarget"));
			const target = Number.isFinite(targetId) ? gameState.getEntityById(targetId) : undefined;
			const startedAt = Number(ent.getMetadata(PlayerID, "expertOpeningTeleportStartedAt"));
			const rallyAt = Number(ent.getMetadata(PlayerID, "expertOpeningTeleportRallyAt"));
			const unloadAt = Number(ent.getMetadata(PlayerID, "expertOpeningTeleportUnloadAt"));
			if (!Number.isFinite(unloadAt) && targetId !== activeTargetId)
				continue;
			if (ent.garrisonHolderID && ent.garrisonHolderID() === cc.id() && cc.unload)
			{
				if (!Number.isFinite(rallyAt))
				{
					if (target && entityPosition(target) && cc.setRallyPoint)
					{
						cc.setRallyPoint(target, ent.getMetadata(PlayerID, "expertOpeningTeleportGather") ? "gather" : "repair");
						cc.setMetadata(PlayerID, "expertPassThroughRally", true);
					}
					ent.setMetadata(PlayerID, "expertOpeningTeleportRallyAt", now);
					aiWarn("[EXPERT-TELEPORT] rally worker=" + ent.id() + " holder=" + cc.id() + " toward=" + targetId);
					continue;
				}
				if (!Number.isFinite(unloadAt) && now - rallyAt >= 1)
				{
					// Preserve the directional rally point through the actual unload. Clearing
					// it in the rally-setting turn let the engine choose its default exit side.
					cc.unload(ent.id());
					ent.setMetadata(PlayerID, "expertOpeningTeleportUnloadAt", now);
					aiWarn("[EXPERT-TELEPORT] unload worker=" + ent.id() + " holder=" + cc.id() + " toward=" + targetId);
				}
				continue;
			}
			if (Number.isFinite(unloadAt))
			{
			const exit = entityPosition(ent), destination = entityPosition(target), centre = entityPosition(cc);
			const exitSide = exit && destination && centre ?
				Math.sign((exit[0] - centre[0]) * (destination[0] - centre[0]) +
					(exit[1] - centre[1]) * (destination[1] - centre[1])) : 0;
				ent.setMetadata(PlayerID, "expertOpeningTeleportHolder", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportTarget", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportStartedAt", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportRallyAt", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportUnloadAt", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportGather", undefined);
				aiWarn("[EXPERT-TELEPORT] complete worker=" + ent.id() + " holder=" + cc.id() +
					" toward=" + targetId + " exitSide=" + exitSide);
				continue;
			}
			if (Number.isFinite(startedAt) && now - startedAt >= 4)
			{
				ent.setMetadata(PlayerID, "expertOpeningTeleportHolder", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportTarget", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportStartedAt", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportRallyAt", undefined);
				ent.setMetadata(PlayerID, "expertOpeningTeleportGather", undefined);
				aiWarn("[EXPERT-TELEPORT] abort worker=" + ent.id() + " reason=garrison-timeout");
			}
		}

		let passThroughActive = false;
		for (const ent of gameState.getOwnUnits().values())
			if (ent && ent.getMetadata && Number(ent.getMetadata(PlayerID, "expertOpeningTeleportHolder")) === cc.id())
			{
				passThroughActive = true;
				break;
			}
		if (!passThroughActive)
			this.restoreExpertCCRally(gameState, cc);
		if (passThroughActive && !Number.isFinite(activeTargetId))
			return;

		if (now > 120)
			return;
		const ccPos = entityPosition(cc);
		if (!ccPos || !cc.canGarrisonInside || !cc.canGarrisonInside())
			return;
		const obstruction = cc.obstructionRadius ? cc.obstructionRadius() : undefined;
		const holderRadius = Math.max(10, Number(obstruction && obstruction.max) || 14);
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !entityPosition(ent) || !ent.canGarrison || !ent.canGarrison() ||
			    ent.getMetadata(PlayerID, "expertOpeningTeleportUsed") === true)
				continue;
			const builder = ent.getMetadata(PlayerID, TASK_KEY) !== undefined;
			if (builder ? this.openingTeleportCount >= 6 : this.openingGatherTeleportCount >= 4)
				continue;
			if (includeGatherers === builder || !builder && (!hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") ||
			    (ent.resourceCarrying && (ent.resourceCarrying() || []).some(item => item && Number(item.amount) > 0))))
				continue;
			const targetId = Number(ent.getMetadata(PlayerID, builder ? "target-foundation" : SUPPLY_ID));
			if (Number.isFinite(activeTargetId) && activeTargetId !== targetId)
				continue;
			const target = Number.isFinite(targetId) ? gameState.getEntityById(targetId) : undefined;
			if (!builder && (!target || !target.resourceSupplyAmount || target.resourceSupplyAmount() <= 0 ||
			    hasClass(target, "Field") || hasClass(target, "Animal") ||
			    !["food", "wood"].includes(this.resourceGenericForSupply(target))))
				continue;
			const start = entityPosition(ent), finish = entityPosition(target);
			if (!finish || SquareVectorDistance(start, ccPos) > (holderRadius + 14) * (holderRadius + 14) ||
			    SquareVectorDistance(finish, ccPos) < (holderRadius + 8) * (holderRadius + 8) ||
			    pointSegmentDistanceSquared(ccPos, start, finish) > (holderRadius + 2) * (holderRadius + 2))
				continue;
			const ax = start[0] - ccPos[0], az = start[1] - ccPos[1];
			const bx = finish[0] - ccPos[0], bz = finish[1] - ccPos[1];
			const alignment = (ax * bx + az * bz) / Math.max(1, Math.hypot(ax, az) * Math.hypot(bx, bz));
			if (alignment >= 0.65)
				continue;
			// A nearly opposite-side trip saves roughly (pi - 2) * CC radius
			// compared with skirting its footprint. Short/oblique trips do not repay
			// the garrison/rally/unload delay.
			if (!builder && (alignment > -0.92 || Math.hypot(ax, az) + Math.hypot(bx, bz) > 65))
				continue;
			ent.setMetadata(PlayerID, "expertOpeningTeleportUsed", true);
			if (!builder)
				ent.setMetadata(PlayerID, "expertOpeningTeleportGather", true);
			ent.setMetadata(PlayerID, "expertOpeningTeleportHolder", cc.id());
			ent.setMetadata(PlayerID, "expertOpeningTeleportTarget", targetId);
			ent.setMetadata(PlayerID, "expertOpeningTeleportStartedAt", now);
			ent.garrison(cc);
			activeTargetId = targetId;
			if (builder)
				++this.openingTeleportCount;
			else
				++this.openingGatherTeleportCount;
			aiWarn("[EXPERT-TELEPORT] garrison worker=" + ent.id() + " holder=" + cc.id() + " target=" + targetId);
		}
	}

	commitCompletedNaturalFarmsteadBuilders(gameState, taskId, cluster)
	{
		let team = this.constructionWorkers(gameState, taskId);
		const wickerBranch = !!(cluster && this.postWickerBranchCluster && this.clustersOverlap(cluster, this.postWickerBranchCluster));
		if (wickerBranch && this.postWickerBranchWorkerIds.length)
		{
			const byId = new Map(team.map(ent => [ent.id(), ent]));
			for (const id of this.postWickerBranchWorkerIds)
			{
				const ent = gameState.getEntityById(Number(id));
				if (ent) byId.set(ent.id(), ent);
			}
			team = [...byId.values()];
		}
		for (const ent of team)
			this.releaseConstructionWorker(ent, taskId);

		if (!cluster || !Array.isArray(cluster.ids) || !cluster.ids.length)
			return;
		const site = encodeFoodSite(cluster.ids);
		const now = Number(gameState.ai.elapsedTime) || 0;
		const clusterEntities = cluster.ids.map(id => gameState.getEntityById(Number(id))).filter(ent => ent && entityPosition(ent));
		const clusterCenter = Array.isArray(cluster.center) ? cluster.center : centerOf(clusterEntities);
		let homeFarmsteadId;
		if (clusterCenter)
		{
			const farmsteads = this.builtByClass(gameState, "Farmstead").filter(ent => ent && entityPosition(ent));
			farmsteads.sort((a, b) => SquareVectorDistance(a.position(), clusterCenter) - SquareVectorDistance(b.position(), clusterCenter) || a.id() - b.id());
			if (farmsteads[0] && SquareVectorDistance(farmsteads[0].position(), clusterCenter) <= 50 * 50)
				homeFarmsteadId = farmsteads[0].id();
		}
		let committed = 0;
		for (const ent of team)
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata ||
			    !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;

			const oldSite = encodeFoodSite(decodeFoodSite(ent.getMetadata(PlayerID, FOOD_SITE)));
			if (oldSite && oldSite !== site)
				ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, oldSite);
			ent.setMetadata(PlayerID, FOOD_SITE, site);
			ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, now);
			ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, site);
			ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, undefined);
			ent.setMetadata(PlayerID, FARM_LOCK, undefined);
			if (Number.isFinite(homeFarmsteadId))
				ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, homeFarmsteadId);
			// A worker recycled from the exhausted first patch can still carry its
			// permanent-field preference. The new live berry lock must win until
			// these supplies are exhausted, even beside an existing Farmstead.
			ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			ent.setMetadata(PlayerID, "gather-type", "food");
			ent.setMetadata(PlayerID, JOB_METADATA,
				ent.getMetadata(PlayerID, JOB_METADATA) === "food_owned" ? "food_owned" : "food");
			ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
			if (ent.stopMoving)
				ent.stopMoving();
			++committed;
		}
		if (committed)
			aiWarn("[EXPERT-FOOD] natural farmstead builders committed to new cluster workers=" + committed +
				(Number.isFinite(homeFarmsteadId) ? " homeFarmstead=" + homeFarmsteadId : ""));
	}

	releaseFutureFieldReservations(gameState, taskId)
	{
		if (!taskId)
			return;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata)
				continue;
			const reserved = ent.getMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK);
			if (reserved !== undefined && String(reserved) === String(taskId))
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK, undefined);
		}
	}

	lockCompletedFieldBuilders(gameState, taskId, fieldId)
	{
		const field = Number.isFinite(Number(fieldId)) ? gameState.getEntityById(Number(fieldId)) : undefined;
		const team = this.constructionWorkers(gameState, taskId);
		for (const ent of team)
		{
			if (ent && ent.setMetadata)
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK, undefined);
			this.releaseConstructionWorker(ent, taskId);
		}
		this.releaseFutureFieldReservations(gameState, taskId);
		if (!field || !hasClass(field, "Field"))
			return;
		const policy = mergePolicy();
		const hard = field.maxGatherers ? Number(field.maxGatherers()) : policy.farmersPerField;
		const limit = Math.max(1, Math.min(policy.farmersPerField, Number.isFinite(hard) && hard > 0 ? hard : policy.farmersPerField));
		let locked = 0;
		for (const ent of team)
		{
			if (locked >= limit || !hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			ent.setMetadata(PlayerID, FARM_LOCK, field.id());
			ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, undefined);
			ent.setMetadata(PlayerID, JOB_METADATA, "farm");
			ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
			ent.setMetadata(PlayerID, SUPPLY_ID, field.id());
			ent.setMetadata(PlayerID, "gather-type", "food");
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
			if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
				this.HQ.basesManager.AddTCGatherer(field.id());
			const gather = this.ensureLegalGatherOrder(gameState, ent, field);
			this.diagnoseWorkerOrder(ent, "field-handoff", field.id(), gather.status);
			++locked;
		}
		if (locked)
			aiWarn("[EXPERT-FARM] field=" + field.id() + " builders->farmers=" + locked + "/" + limit);
	}

	cancelQueuedConstructionTask(gameState, taskId)
	{
		let removed = 0;
		for (const name of ["house", "dropsites", "field", "militaryBuilding", "economicBuilding", "defenseBuilding"])
		{
			const queue = gameState.ai.queues[name];
			if (!queue || !queue.plans)
				continue;
			const before = queue.plans.length;
			queue.plans = queue.plans.filter(plan => !(plan.metadata && plan.metadata.expertTaskId === taskId));
			removed += before - queue.plans.length;
		}
		return removed;
	}

	adoptOrphanFoundation(gameState, taskId, kind)
	{
		const task = this.foundationTracker && this.foundationTracker.get && this.foundationTracker.get(taskId);
		if (!task) return false;
		const expected = gameState.applyCiv(BUILDING_SPECS[kind] && BUILDING_SPECS[kind].template || "structures/{civ}/" + kind);
		const candidates = [...gameState.getOwnFoundations().values()].filter(ent => {
			if (!ent || !entityPosition(ent) || !ent.templateName) return false;
			const name = String(ent.templateName() || "");
			if (!(name === expected || name.endsWith("|" + expected) || name.includes("/" + kind))) return false;
			const assigned = ent.getMetadata && ent.getMetadata(PlayerID, "expertTaskId");
			return assigned === undefined || assigned === taskId;
		});
		if (!candidates.length) return false;
		candidates.sort((a,b) => task.position ? SquareVectorDistance(a.position(), task.position) - SquareVectorDistance(b.position(), task.position) : a.id()-b.id());
		const foundation = candidates[0];
		if (task.position && SquareVectorDistance(foundation.position(), task.position) > 12*12) return false;
		if (foundation.setMetadata) foundation.setMetadata(PlayerID, "expertTaskId", taskId);
		task.state = "foundation"; task.foundationId = foundation.id(); task.position = foundation.position(); task.everHadFoundation = true;
		this.foundationTracker.tasks.set(taskId, task);
		aiWarn("[EXPERT-BUILD] adopted orphan kind=" + kind + " task=" + taskId + " foundation=" + foundation.id());
		return true;
	}

	// Plan preparation, resource allocation and worker deposits all precede construct().
	// The intent and dispatch clock are serialized with the existing task state.
	recordExpertConstruction(gameState, id, builder)
	{
		const intent = this.activeTaskBuildIntent[id];
		if (!intent)
			return;
		const now = gameState.ai.elapsedTime;
		this.taskStartedAt[id] = now;
		intent.issuedBy = builder;
		if (/^expert:(gymnasium|forge|arsenal):/.test(id))
		{
			const starter = gameState.getEntityById(builder);
			if (starter && starter.owner() === PlayerID) commitBuilders([starter], id, PlayerID);
		}
		aiWarn("[EXPERT-BUILD] issued task=" + id + " builder=" + builder +
			" queueSeconds=" + Math.round(now - (intent.queuedAt ?? now)));
	}

	checkConstructionQueue(gameState, kind, id)
	{
		const intent = this.activeTaskBuildIntent[id];
		if (!intent || intent.issuedBy !== undefined)
			return false;
		const now = gameState.ai.elapsedTime;
		const name = BUILDING_SPECS[kind]?.queue;
		const queue = gameState.ai.queues[name];
		const plan = queue?.plans?.find(p => p.metadata?.expertTaskId === id);
		// Legacy saves may already have an issued command.
		if (!plan && intent.queuedAt === undefined && Number.isFinite(this.taskStartedAt[id]))
			return false;
		if (intent.queuedAt === undefined)
			intent.queuedAt = now;
		delete this.taskStartedAt[id];
		const age = now - intent.queuedAt;
		const account = gameState.ai.queueManager.accounts?.[name];
		const cost = plan?.getCost();
		const bank = gameState.getResources();
		const short = ["food", "wood", "stone", "metal"].filter(r =>
			(cost?.[r] || 0) > (bank[r] || 0));
		const reason = !plan ? "missing-plan" : queue.paused ? "paused" :
			queue.plans[0] !== plan ? "behind-plan" :
			plan.template && !plan.template.available(gameState) ? "unavailable" :
			!plan.getExplicitBuilder(gameState) ? "builder" :
			short.length ? "resources-" + short.join("-") :
			account && !account.canAfford(cost) ? "allocation" : "ready";
		if (intent.waitReason !== reason)
		{
			intent.waitReason = reason;
			intent.waitSince = now;
			if (age >= 4)
				aiWarn("[EXPERT-BUILD] waiting kind=" + kind + " task=" + id + " reason=" + reason);
		}
		if (age >= 8 && now - (intent.lastWaitLog ?? -100) >= 30)
		{
			intent.lastWaitLog = now;
			aiWarn("[EXPERT-BUILD] queued task=" + id + " reason=" + reason + " seconds=" + Math.round(age));
		}
		// Rebind every turn. A vanished plan or persistently unusable starter
		// can release the crew and replan without penalizing this site.
		if (reason === "missing-plan" && age >= 4 ||
		    ["builder", "unavailable"].includes(reason) && now - intent.waitSince >= 30)
		{
			if (this.adoptOrphanFoundation(gameState, id, kind))
			{
				this.cancelQueuedConstructionTask(gameState, id);
				return false;
			}
			this.cancelQueuedConstructionTask(gameState, id);
			this.foundationTracker.remove(id);
			aiWarn("[EXPERT-BUILD] replan task=" + id + " reason=" + reason);
			return true;
		}
		return false;
	}

	fieldSiteBlocked(gameState, position, hubId, angle)
	{
		const hub = gameState.getEntityById(hubId);
		if (!hub || !entityPosition(hub))
			return false;
		const request = this.fieldRequestAt(gameState, hub.position(), hubId);
		if (Number.isFinite(angle))
			request.angle = angle;
		const ports = createPetraPlacementPorts(gameState, "field", {
			HQ: this.HQ, createObstructionMap, accessIndex: getLandAccess(gameState, hub),
			exactOrientedFootprint: true
		});
		return this.HQ.territoryMap.getOwner(position) !== PlayerID ||
			!ports.snapToLegalPosition(position, request);
	}

	retryStalledEconomicTask(gameState, taskId, observed, kind)
	{
		if (!taskId || !observed || observed.state !== "awaiting-foundation" ||
		    (kind !== "storehouse" && kind !== "farmstead"))
			return false;
		const started = Number(this.taskStartedAt[taskId]);
		const policy = mergePolicy();
		const role = this.activeTaskBuildIntent[taskId] && this.activeTaskBuildIntent[taskId].role || "primary";
		const openingStorehouse = kind === "storehouse" && this.builtByClass(gameState, "Storehouse").length === 0;
		const wicker = kind === "farmstead" && role === "wicker_branch";
		const timeout = openingStorehouse ? policy.openingStorehouseAwaitingFoundationRetrySeconds :
			wicker ? policy.wickerFarmsteadAwaitingFoundationRetrySeconds : policy.economicAwaitingFoundationRetrySeconds;
		if (!Number.isFinite(started) || gameState.ai.elapsedTime - started < timeout)
			return false;
		if (this.adoptOrphanFoundation(gameState, taskId, kind))
			return false;
		const waited = gameState.ai.elapsedTime - started;
		const removed = this.cancelQueuedConstructionTask(gameState, taskId);
		this.releaseConstructionTeam(gameState, taskId);
		delete this.activeTaskByKind[kind];
		delete this.activeTaskBuildIntent[taskId];
		delete this.taskStartedAt[taskId];
		delete this.pendingWoodSelectionByTask[taskId];
		delete this.pendingFoodSelectionByTask[taskId];
		if (kind === "farmstead")
			delete this.pendingFarmsteadPositions[taskId];
		delete this.taskDiagnostics[taskId];
		if (this.foundationTracker && this.foundationTracker.remove)
			this.foundationTracker.remove(taskId);
		if (openingStorehouse)
			++this.openingStorehouseRecoveryCount;
		if (wicker)
		{
			const key = "farmstead:wicker_branch";
			this.placementFailureCounts[key] = Number(this.placementFailureCounts[key] || 0) + 1;
			this.placementFailureAt[key] = Number(gameState.ai.elapsedTime) || 0;
		}
		aiWarn("[EXPERT-BUILD] retry stalled economic kind=" + kind + " role=" + role + " task=" + taskId +
			" waited=" + Math.round(waited) + "s removedPlans=" + removed +
			(openingStorehouse ? " openingRecovery=" + this.openingStorehouseRecoveryCount : ""));
		return true;
	}

	retryStalledHouseTask(gameState, taskId, observed)
	{
		if (!taskId || !observed || observed.state !== "awaiting-foundation")
			return false;
		const started = Number(this.taskStartedAt[taskId]);
		const timeout = Number(mergePolicy().houseAwaitingFoundationRetrySeconds) || 10;
		if (!Number.isFinite(started) || gameState.ai.elapsedTime - started < timeout)
			return false;
		if (this.adoptOrphanFoundation(gameState, taskId, "house"))
			return false;
		const role = this.activeTaskBuildIntent[taskId] && this.activeTaskBuildIntent[taskId].role || "primary";
		const removed = this.cancelQueuedConstructionTask(gameState, taskId);
		this.releaseConstructionTeam(gameState, taskId);
		delete this.activeTaskByKind.house;
		delete this.activeTaskBuildIntent[taskId];
		delete this.taskStartedAt[taskId];
		delete this.taskDiagnostics[taskId];
		if (this.foundationTracker && this.foundationTracker.remove)
			this.foundationTracker.remove(taskId);
		const key = "house:" + role;
		this.placementFailureCounts[key] = Number(this.placementFailureCounts[key] || 0) + 1;
		this.placementFailureCounts["house:primary"] = Math.max(Number(this.placementFailureCounts["house:primary"] || 0),
			Number(this.placementFailureCounts[key] || 0));
		this.placementFailureAt[key] = Number(gameState.ai.elapsedTime) || 0;
		aiWarn("[EXPERT-HOUSING] retry stalled house task=" + taskId + " role=" + role +
			" waited=" + Math.round(gameState.ai.elapsedTime - started) + "s removedPlans=" + removed +
			" failures=" + this.placementFailureCounts[key]);
		return true;
	}

	retryStalledBarracksTask(gameState, taskId, observed, kind = "barracks")
	{
		if (!taskId || !observed || observed.state !== "awaiting-foundation")
			return false;
		const started = Number(this.taskStartedAt[taskId]);
		const policy = mergePolicy();
		const thirdBarracks = kind === "barracks" && this.builtByClass(gameState, "Barracks").length >= 2;
		let timeout = thirdBarracks ? policy.thirdBarracksAwaitingFoundationRetrySeconds : policy.barracksAwaitingFoundationRetrySeconds;
		if (["forge", "temple", "arsenal", "gymnasium", "prytaneion", "cleruchy"].includes(kind))
			timeout = Math.max(timeout, policy.strategicFoundationGraceSeconds);
		const intent = this.activeTaskBuildIntent[taskId];
		if (["forge", "gymnasium", "arsenal"].includes(kind) && intent?.issuedBy !== undefined)
		{
			const age = gameState.ai.elapsedTime - started;
			if (!Number.isFinite(age) || age < 6 || this.findQueuedTask(gameState, taskId)) return false;
			if (this.adoptOrphanFoundation(gameState, taskId, kind)) return false;
			const builder = gameState.getEntityById(intent.issuedBy);
			const task = this.foundationTracker.get(taskId);
			const pos = builder && builder.owner() === PlayerID && builder.position();
			const state = pos && builder.unitAIState?.() || "";
			const distance = pos && task?.position ? Math.sqrt(SquareVectorDistance(pos, task.position)) : Infinity;
			const building = /REPAIR|BUILD|CONSTRUCT/.test(state);
			if (Number.isFinite(distance) && (intent.closest === undefined || distance < intent.closest - 1))
			{
				intent.closest = distance;
				intent.approachedAt = gameState.ai.elapsedTime;
			}
			const moving = gameState.ai.elapsedTime - (intent.approachedAt ?? started) < 8;
			if (building && (moving || age < timeout)) return false;
			timeout = !pos ? 6 : moving ? 18 : 12;
			if (age < timeout) return false;
			aiWarn("[EXPERT-SITE] task=" + taskId + " reason=" + (!pos ? "starter-unavailable" :
				building ? "no-progress" : "no-build-order") + " state=" + state + " distance=" + Math.round(distance));
		}
		if (!Number.isFinite(started) || gameState.ai.elapsedTime - started < timeout) return false;
		if (this.adoptOrphanFoundation(gameState, taskId, kind)) return false;
		const removed = this.cancelQueuedConstructionTask(gameState, taskId);
		this.releaseConstructionTeam(gameState, taskId);
		delete this.activeTaskByKind[kind];
		delete this.activeTaskBuildIntent[taskId];
		delete this.taskStartedAt[taskId];
		delete this.pendingWoodSelectionByTask[taskId];
		delete this.taskDiagnostics[taskId];
		if (this.foundationTracker && this.foundationTracker.remove)
			this.foundationTracker.remove(taskId);
		aiWarn("[EXPERT-BUILD] retry stalled kind=" + kind + " task=" + taskId + " waited=" + Math.round(gameState.ai.elapsedTime - started) + "s removedPlans=" + removed);
		return true;
	}


	retryStalledFieldTask(gameState, taskId, observed)
	{
		if (!taskId || !observed || observed.state !== "awaiting-foundation")
			return false;
		const started = Number(this.taskStartedAt[taskId]);
		const timeout = Number(mergePolicy().fieldAwaitingFoundationRetrySeconds) || 8;
		if (!Number.isFinite(started) || gameState.ai.elapsedTime - started < timeout)
			return false;
		if (this.adoptOrphanFoundation(gameState, taskId, "field"))
			return false;

		const task = this.foundationTracker && this.foundationTracker.get && this.foundationTracker.get(taskId);
		const failedPosition = task && Array.isArray(task.position) ? [...task.position] :
			(Array.isArray(this.pendingFieldPositions[taskId]) ? [...this.pendingFieldPositions[taskId]] : undefined);
		const intent = this.activeTaskBuildIntent[taskId] || {};
		const farmsteadId = Number(intent.farmsteadId);
		const blocked = !!failedPosition && this.fieldSiteBlocked(gameState, failedPosition,
			farmsteadId, this.pendingFieldAngles[taskId]);
		const removed = this.cancelQueuedConstructionTask(gameState, taskId);
		this.releaseFutureFieldReservations(gameState, taskId);
		this.releaseConstructionTeam(gameState, taskId);
		this.activeFieldTasks = this.activeFieldTasks.filter(id => id !== taskId);
		delete this.pendingFieldPositions[taskId];
		delete this.pendingFieldAngles[taskId];
		delete this.activeTaskBuildIntent[taskId];
		delete this.taskStartedAt[taskId];
		delete this.taskDiagnostics[taskId];
		if (this.foundationTracker && this.foundationTracker.remove)
			this.foundationTracker.remove(taskId);
		if (blocked)
		{
			this.failedFieldPositions.push({ "position": failedPosition, "until": Number(gameState.ai.elapsedTime) + 45,
				"farmsteadId": Number.isFinite(farmsteadId) ? farmsteadId : undefined });
			if (this.failedFieldPositions.length > 24)
				this.failedFieldPositions.splice(0, this.failedFieldPositions.length - 24);
		}
		if (blocked && Number.isFinite(farmsteadId))
			this.fieldPlacementFailures[farmsteadId] = Number(this.fieldPlacementFailures[farmsteadId] || 0) + 1;
		aiWarn("[EXPERT-FARM] dispatch-timeout blocked=" + blocked + " task=" + taskId + " waited=" + Math.round(gameState.ai.elapsedTime - started) +
			"s removedPlans=" + removed + " hub=" + (Number.isFinite(farmsteadId) ? farmsteadId : "-") + " action=replan");
		return true;
	}

	maintainFieldConstructionCrew(gameState, taskId, observed)
	{
		if (!taskId || !observed || observed.state !== "foundation" || !Number.isFinite(Number(observed.foundationId)))
			return;
		const foundation = gameState.getEntityById(Number(observed.foundationId));
		if (!foundation || !entityPosition(foundation))
			return;
		const intent = this.activeTaskBuildIntent[taskId] || {};
		const desired = Math.max(1, Number(intent.builderCount) || Number(desiredBuilders("field")) || 4);
		const existing = this.constructionWorkers(gameState, taskId);
		const action = {
			"type": "MAINTAIN_CONSTRUCTION",
			"kind": "field",
			"builderPool": Array.isArray(intent.builderPool) ? [...intent.builderPool] : ["farm", "food_owned", "food"],
			"requiredBuilderIds": Array.isArray(intent.requiredBuilderIds) ? [...intent.requiredBuilderIds] : undefined,
			"builderCount": desired,
			"builderJobPriority": intent.builderJobPriority ? { ...intent.builderJobPriority } : { "farm": 5, "food_owned": 4, "food": 3 }
		};
		let team = [];
		try
		{
			team = selectMaintenanceTeam(gameState, "field", foundation.position(), desired, action, {
				"playerId": PlayerID,
				"taskId": taskId,
				"existingBuilderIds": existing.map(ent => ent.id())
			});
		}
		catch (e) { return; }
		if (!team.length)
			return;
		commitBuilders(team, taskId, PlayerID);
		for (const ent of team)
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata)
				continue;
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			if (carrying.some(item => item && Number(item.amount) > 0))
			{
				const queued = returnResources(gameState, ent);
				this.diagnoseWorkerOrder(ent, "field-crew", foundation.id(), queued ? "RETURNING_RESOURCES" : "NO_DROPSITE");
				continue;
			}
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_BUILDER);
			const order = ensureRepairOrder(ent, foundation, false);
			this.diagnoseWorkerOrder(ent, "field-crew", foundation.id(), order.status);
		}
		if (team.length > existing.length)
			aiWarn("[EXPERT-FARM] field-build-crew task=" + taskId + " foundation=" + foundation.id() +
				" builders=" + team.length + "/" + desired);
	}

	cleanupStaleConstructionAssignments(gameState)
	{
		const active = new Set([
			...Object.values(this.activeTaskByKind).filter(Boolean),
			...this.activeFieldTasks.filter(Boolean)
		]);
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata)
				continue;
			const taskId = ent.getMetadata(PlayerID, TASK_KEY);
			if (taskId === undefined || active.has(taskId))
				continue;
			this.releaseConstructionWorker(ent, taskId);
		}
	}

	refreshTasks(gameState)
	{
		const refreshOne = (kind, taskId, isField = false) =>
		{
			if (!taskId)
				return;
			let observed;
			try { observed = this.foundationTracker.observeTask(gameState, taskId); }
			catch (e) { return; }

			if (observed.state === "awaiting-foundation" && this.checkConstructionQueue(gameState, kind, taskId))
				observed = { state: "unissued" };

			if (!isField && kind === "house" && this.retryStalledHouseTask(gameState, taskId, observed))
				return;
			if (!isField && (kind === "storehouse" || kind === "farmstead") && this.retryStalledEconomicTask(gameState, taskId, observed, kind))
				return;
			if (!isField && (kind === "barracks" || kind === "stable" || kind === "market" || kind === "forge" || kind === "temple" || kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion" || kind === "cleruchy") && this.retryStalledBarracksTask(gameState, taskId, observed, kind))
				return;
			if (isField && this.retryStalledFieldTask(gameState, taskId, observed))
				return;

			// IT14.25 storehouse handoff contract: as soon as storehouse #2 has a real
			// foundation, that *position* becomes the primary destination for NEW wood
			// workers. Existing lumberjacks keep their explicit WORKSITE_ID and therefore
			// stay on the old line; the new cohort builds/chops at the expansion instead.
			if (!isField && kind === "storehouse" && observed.state === "foundation" &&
			    this.builtByClass(gameState, "Storehouse").length <= 1 && this.pendingWoodSelectionByTask[taskId])
			{
				const foundation = Number.isFinite(observed.foundationId) ? gameState.getEntityById(observed.foundationId) : undefined;
				if (foundation && entityPosition(foundation) &&
				    (!this.primaryWoodWorksite || this.primaryWoodWorksite.taskId !== taskId || this.primaryWoodWorksite.foundationId !== foundation.id()))
				{
					this.primaryWoodWorksite = {
						"position": foundation.position(), "taskId": taskId, "foundationId": foundation.id()
					};
					aiWarn("[EXPERT-WOOD] storehouse foundation authoritative for new workers task=" + taskId +
						" foundation=" + foundation.id() + " builtBefore=" + this.builtByClass(gameState, "Storehouse").length);
				}
			}

			// Once a Farmstead foundation exists, the real entity is included in the normal
			// farm-district reservation scan; drop the pre-foundation synthetic reservation.
			if (!isField && kind === "farmstead" && observed.state === "foundation")
				delete this.pendingFarmsteadPositions[taskId];

			// IT14.71 field crew contract: every live field foundation is topped up to
			// four food civilians immediately. Those exact workers remain task-owned until
			// completion, when lockCompletedFieldBuilders binds them to the new field.
			if (isField && observed.state === "foundation")
				this.maintainFieldConstructionCrew(gameState, taskId, observed);

			if (["completed", "missing-after-foundation", "unissued"].includes(observed.state))
			{
				const completedIntent = this.activeTaskBuildIntent[taskId] || {};
				const completedNaturalCluster = observed.state === "completed" && kind === "farmstead" ?
					this.pendingFoodSelectionByTask[taskId] : undefined;
				const completedWickerBranch = !!(completedNaturalCluster && this.postWickerBranchCluster &&
					this.clustersOverlap(completedNaturalCluster, this.postWickerBranchCluster));
				if (isField && observed.state === "completed")
					this.lockCompletedFieldBuilders(gameState, taskId, observed.completedEntityId);
				else if (isField)
				{
					this.releaseFutureFieldReservations(gameState, taskId);
					this.releaseConstructionTeam(gameState, taskId);
				}
				else if (completedNaturalCluster)
					this.commitCompletedNaturalFarmsteadBuilders(gameState, taskId, completedNaturalCluster);
				else if (observed.state === "completed" && kind === "storehouse" && this.pendingWoodSelectionByTask[taskId])
					this.commitCompletedStorehouseBuilders(gameState, taskId, observed.completedEntityId);
				else
					this.releaseConstructionTeam(gameState, taskId);
				if (completedWickerBranch)
				{
					this.postWickerBranchFarmsteadPending = false;
					this.postWickerBranchFarmsteadStartedAt = -99999;
					aiWarn("[EXPERT-BERRIES] secondary food farmstead complete; branch workers locked");
				}
				if (!isField && kind === "farmstead" && observed.state === "completed" &&
				    Number(completedIntent.committedFieldCount) > 0 && Number.isFinite(Number(observed.completedEntityId)))
				{
					this.committedFarmHubFields = {
						"farmsteadId": Number(observed.completedEntityId),
						"remaining": Number(completedIntent.committedFieldCount),
						"expiresAt": (Number(gameState.ai.elapsedTime) || 0) + 150
					};
					aiWarn("[EXPERT-FARM-COMMIT] hub-complete id=" + observed.completedEntityId +
						" fields=" + completedIntent.committedFieldCount);
				}
				if (isField && observed.state === "completed" && this.committedFarmHubFields &&
				    Number(completedIntent.committedFarmsteadId) === Number(this.committedFarmHubFields.farmsteadId))
				{
					--this.committedFarmHubFields.remaining;
					aiWarn("[EXPERT-FARM-COMMIT] field-complete hub=" + this.committedFarmHubFields.farmsteadId +
						" remaining=" + this.committedFarmHubFields.remaining);
					if (this.committedFarmHubFields.remaining <= 0)
						this.committedFarmHubFields = undefined;
				}
				delete this.taskStartedAt[taskId];
				delete this.activeTaskBuildIntent[taskId];

				if (isField)
				{
					this.activeFieldTasks = this.activeFieldTasks.filter(id => id !== taskId);
					delete this.pendingFieldPositions[taskId];
					delete this.pendingFieldAngles[taskId];
				}
				else
				{
					delete this.activeTaskByKind[kind];
					if (kind === "farmstead")
						delete this.pendingFarmsteadPositions[taskId];
					if (observed.state === "completed" && kind === "house")
					{
						for (const key of Object.keys(this.placementFailureCounts || {}))
							if (key.startsWith("house:"))
								this.placementFailureCounts[key] = 0;
					}
					if (observed.state === "completed" && kind === "storehouse")
					{
						this.lastStorehouseCompletedAt = Number(gameState.ai.elapsedTime) || 0;
						if (this.builtByClass(gameState, "Storehouse").length <= 1)
							this.openingStorehouseRecoveryCount = 0;
						const ent = gameState.getEntityById(observed.completedEntityId);
						if (ent && entityPosition(ent) && (!this.primaryWoodWorksite || this.pendingWoodSelectionByTask[taskId]))
							this.primaryWoodWorksite = { "entityId": ent.id(), "position": ent.position(), "taskId": taskId };
					}
					if (observed.state === "completed" && kind === "cleruchy")
					{
						this.lastCleruchyCompletedAt = Number(gameState.ai.elapsedTime) || 0;
						aiWarn("[EXPERT-EXPAND] cleruchy-complete count=" +
							this.structuresByTemplate(gameState, gameState.applyCiv(BUILDING_SPECS.cleruchy.template)).length);
					}
					if (observed.state === "completed" && kind === "farmstead" && this.pendingFoodSelectionByTask[taskId])
					{
						this.readyNextFoodCluster = this.pendingFoodSelectionByTask[taskId];
						this.activeNaturalExpansionCluster = this.pendingFoodSelectionByTask[taskId];
						aiWarn("[EXPERT-FOOD] sequential natural district locked remaining=" +
							Math.round(Number(this.activeNaturalExpansionCluster.remaining) || 0));
					}
				}
				delete this.pendingWoodSelectionByTask[taskId];
				delete this.pendingFoodSelectionByTask[taskId];
			}
			this.diagnoseTaskLifecycle(gameState, kind, taskId, observed);
		};

		for (const [kind, taskId] of Object.entries({ ...this.activeTaskByKind }))
			refreshOne(kind, taskId, false);
		for (const taskId of [...this.activeFieldTasks])
			refreshOne("field", taskId, true);
	}

	diagnoseTaskLifecycle(gameState, kind, taskId, observed)
	{
		const foundationId = Number.isFinite(observed.foundationId) ? observed.foundationId : "-";
		const key = observed.state + ":" + foundationId;
		if (this.taskDiagnostics[taskId] === key)
			return;
		this.taskDiagnostics[taskId] = key;
		aiWarn("[EXPERT-LIVE] task=" + taskId + " kind=" + kind + " state=" + observed.state +
			" foundation=" + foundationId + " queued=" + this.findQueuedTask(gameState, taskId));
	}

	diagnoseWorkerOrder(ent, desired, targetId, status)
	{
		const id = finiteId(ent);
		if (!Number.isFinite(id))
			return;
		// The ordinary allocator owns every worker it considered this update.  The idle
		// watchdog runs afterward and must not replace a just-issued order before the
		// simulation has had a turn to expose that order as live.
		if (this.workerOrdersTouchedThisTurn)
			this.workerOrdersTouchedThisTurn.add(id);
		const live = describeLiveOrder(ent);
		const key = desired + ":" + targetId + ":" + status + ":" + live.state + ":" + live.targets.join(",");
		if (this.orderDiagnostics[id] === key)
			return;
		this.orderDiagnostics[id] = key;
		aiWarn("[EXPERT-LIVE] worker=" + id + " desired=" + desired + " target=" + targetId +
			" status=" + status + " state=" + (live.state || "-") + " orders=" + (live.targets.join(",") || "-") +
			" idle=" + live.idle);
	}

	findQueuedTask(gameState, taskId)
	{
		for (const name of ["house", "dropsites", "field", "militaryBuilding", "economicBuilding", "defenseBuilding"])
		{
			const queue = gameState.ai.queues[name];
			if (queue && queue.plans && queue.plans.some(plan => plan.metadata && plan.metadata.expertTaskId === taskId))
				return true;
		}
		return false;
	}

	rebindQueuedStarters(gameState)
	{
		for (const name of ["house", "dropsites", "field", "militaryBuilding", "economicBuilding", "defenseBuilding"])
		{
			const queue = gameState.ai.queues[name];
			if (!queue || !queue.plans)
				continue;
			for (const plan of queue.plans)
			{
				if (!plan.metadata || !plan.metadata.expertDecisionLayer || !plan.metadata.expertTaskId || !plan.position)
					continue;
				const kind = plan.metadata.expertDecisionKind;
				if (!BUILDING_SPECS[kind])
					continue;
				const branch = kind === "farmstead" && plan.metadata.expertDecisionRole === "wicker_branch";
				const savedPool = Array.isArray(plan.metadata.expertBuilderPool) && plan.metadata.expertBuilderPool.length ?
					plan.metadata.expertBuilderPool : BUILDING_SPECS[kind].allowedBuilderJobs;
				const action = branch ? { "builderPool": ["food", "food_owned"], "requiredBuilderIds": [...this.postWickerBranchWorkerIds] } :
					{ "builderPool": savedPool };
				const options = { "playerId": PlayerID, "taskId": plan.metadata.expertTaskId };
				// A previously selected soldier may now be defending, carrying or dead.
				if (["gymnasium", "forge", "arsenal"].includes(kind))
					delete plan.metadata.expertBuilderId;
				const starter = selectFoundationStarter(gameState, kind, plan.position, action, options);
				if (starter)
				{
					plan.metadata.expertBuilderId = starter.id();
					continue;
				}
				const candidate = selectFoundationStarterCandidate(gameState, kind, plan.position, action, options);
				if (!candidate)
					continue;
				const carrying = candidate.resourceCarrying ? (candidate.resourceCarrying() || []) : [];
				if (carrying.some(item => item && Number(item.amount) > 0))
				{
					if (returnResources(gameState, candidate))
						this.diagnoseWorkerOrder(candidate, "prime-build:" + kind, plan.metadata.expertTaskId, "RETURNING_RESOURCES");
					continue;
				}
				plan.metadata.expertBuilderId = candidate.id();
			}
		}
	}

	woodTreesAt(gameState, position, accessIndex, radius = 30)
	{
		return collectWoodTrees(gameState, {
			"getLandAccess": getLandAccess,
			"isSupplyFull": isSupplyFull,
			"territoryMap": this.HQ.territoryMap,
			"worksitePosition": position,
			"accessIndex": accessIndex,
			"playerId": PlayerID,
			"radius": radius,
			// IT15.1: serviced wood must still lie inside our territory.
			"allowNeutralWood": false
		});
	}

	findHealthyAlternativeWoodWorksite(gameState, accessIndex, currentEntityId)
	{
		const policy = mergePolicy();
		let best;
		for (const store of this.builtByClass(gameState, "Storehouse"))
		{
			if (store.id() === currentEntityId || !entityPosition(store))
				continue;
			const trees = this.woodTreesAt(gameState, store.position(), accessIndex);
			const metrics = summarizeWoodTrees(trees);
			if (metrics.localWoodAmount < policy.localWoodHealthyAmount)
				continue;
			if (!best || metrics.localWoodAmount > best.metrics.localWoodAmount)
				best = { "store": store, trees, metrics };
		}
		return best;
	}

	findUsableServicedWoodWorksite(gameState, accessIndex, currentEntityId, workerPosition = undefined)
	{
		const policy = mergePolicy();
		const radius = Math.max(24, Number(policy.fallbackWoodDropsiteRadius) || 36);
		const districts = [];
		for (const store of this.builtByClass(gameState, "DropsiteWood"))
		{
			if (!entityPosition(store) || getLandAccess(gameState, store) !== accessIndex)
				continue;
			const trees = this.woodTreesAt(gameState, store.position(), accessIndex, radius);
			const metrics = summarizeWoodTrees(trees);
			districts.push({ "store": store, "storeId": store.id(), "position": store.position(), trees, metrics });
		}
		return chooseServicedWoodDistrict(districts, {
			"minimumWood": Math.max(40, Number(policy.servicedWoodRecoveryMinimum) || 100),
			"workerPosition": workerPosition,
			"currentId": currentEntityId
		});
	}

	woodWorkerCenter(gameState)
	{
		const workers = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!entityPosition(ent) || !ent.getMetadata)
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (["wood", "citizenSoldierWood", "food_overflow_wood"].includes(job))
				workers.push(ent);
		}
		return centerOf(workers);
	}

	woodWorkersForWorksite(gameState, worksiteId)
	{
		const out = [];
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!entityPosition(ent) || !ent.getMetadata || ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined)
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (!["wood", "citizenSoldierWood", "food_overflow_wood"].includes(job))
				continue;
			if (worksiteId !== undefined && ent.getMetadata(PlayerID, WORKSITE_ID) != worksiteId)
				continue;
			out.push(ent);
		}
		return out;
	}

	dominantWoodBuilderCenter(gameState)
	{
		const workers = this.woodWorkersForWorksite(gameState);
		if (!workers.length)
			return undefined;
		const soldiers = workers.filter(ent => hasClass(ent, "CitizenSoldier"));
		const pool = soldiers.length >= 2 ? soldiers : workers;
		const groups = new Map();
		for (const ent of pool)
		{
			const key = String(ent.getMetadata(PlayerID, WORKSITE_ID) ?? "unassigned");
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key).push(ent);
		}
		const best = [...groups.values()].sort((a, b) => b.length - a.length || a[0].id() - b[0].id())[0];
		return centerOf(best || pool);
	}

	connectedWoodCluster(trees, seedPosition, linkDistance)
	{
		if (!trees || !trees.length || !seedPosition)
			return [];
		let seed = 0;
		let best = Infinity;
		for (let i = 0; i < trees.length; ++i)
		{
			const d = SquareVectorDistance(trees[i].position, seedPosition);
			if (d < best)
			{
				best = d;
				seed = i;
			}
		}
		const linkSq = linkDistance * linkDistance;
		const seen = new Set([seed]);
		const queue = [seed];
		while (queue.length)
		{
			const i = queue.shift();
			for (let j = 0; j < trees.length; ++j)
			{
				if (seen.has(j) || SquareVectorDistance(trees[i].position, trees[j].position) > linkSq)
					continue;
				seen.add(j);
				queue.push(j);
			}
		}
		return [...seen].map(i => trees[i]);
	}

	woodAmount(trees)
	{
		return (trees || []).reduce((sum, tree) => sum + Math.max(0, Number(tree.remaining) || 0), 0);
	}

	weightedWoodDistance(trees, position)
	{
		const amount = this.woodAmount(trees);
		if (!amount || !position)
			return 0;
		return trees.reduce((sum, tree) => sum + Math.sqrt(SquareVectorDistance(tree.position, position)) * Math.max(0, Number(tree.remaining) || 0), 0) / amount;
	}

	// IT14.89: non-opening Storehouses are evaluated against the resource mass they
	// actually service, not just the one tree/mine that happened to be a worker target.
	resourcePlacementPoints(gameState, ids)
	{
		const points = [];
		for (const id of ids || [])
		{
			const ent = gameState.getEntityById(Number(id));
			if (!ent || !entityPosition(ent))
				continue;
			let weight = ent.resourceSupplyAmount ? Math.max(1, Number(ent.resourceSupplyAmount()) || 0) : 1;
			points.push({ "position": [...ent.position()], weight, "generic": this.resourceGenericForSupply(ent) });
		}
		return points.sort((a, b) => b.weight - a.weight).slice(0, 48);
	}

	weightedResourceCenter(points)
	{
		let total = 0, x = 0, z = 0;
		for (const point of points || [])
		{
			if (!point || !Array.isArray(point.position))
				continue;
			const weight = Math.max(0.001, Number(point.weight) || 1);
			total += weight;
			x += point.position[0] * weight;
			z += point.position[1] * weight;
		}
		return total > 0 ? [x / total, z / total] : undefined;
	}

	storehouseAverageDistanceGain(gameState, generic, points, candidate)
	{
		if (!Array.isArray(candidate) || !(points && points.length))
			return 0;
		let totalWeight = 0, oldDistance = 0, newDistance = 0;
		for (const point of points)
		{
			if (!point || !Array.isArray(point.position))
				continue;
			const pointGeneric = point.generic || generic;
			const dropsites = this.resourceDropsites(gameState, pointGeneric).filter(ent => ent && entityPosition(ent));
			if (!dropsites.length)
				continue;
			const weight = Math.max(0.001, Number(point.weight) || 1);
			let old = Infinity;
			for (const dropsite of dropsites)
				old = Math.min(old, Math.sqrt(SquareVectorDistance(point.position, dropsite.position())));
			const proposed = Math.sqrt(SquareVectorDistance(point.position, candidate));
			totalWeight += weight;
			oldDistance += old * weight;
			newDistance += Math.min(old, proposed) * weight;
		}
		return totalWeight > 0 ? oldDistance / totalWeight - newDistance / totalWeight : Infinity;
	}

	liveWoodCuttingFront(gameState, accessIndex, primaryPosition, primaryEntityId)
	{
		const policy = mergePolicy();
		const targetRecords = [];
		const targetIds = new Set();
		let workerCount = 0;
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata || !this.isExpertEconomyEntity(worker) ||
			    worker.getMetadata(PlayerID, "PartOfArmy") || worker.getMetadata(PlayerID, TASK_KEY) !== undefined)
				continue;
			const supplyId = Number(worker.getMetadata(PlayerID, SUPPLY_ID));
			const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
			if (!supply || !entityPosition(supply) || this.resourceGenericForSupply(supply) !== "wood" ||
			    !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 || getLandAccess(gameState, supply) !== accessIndex)
				continue;
			const assigned = Number(worker.getMetadata(PlayerID, WORKSITE_ID));
			if (Number.isFinite(Number(primaryEntityId)) && Number.isFinite(assigned) && assigned !== Number(primaryEntityId))
				continue;
			if (!Number.isFinite(assigned) && Array.isArray(primaryPosition) &&
			    SquareVectorDistance(primaryPosition, supply.position()) > Math.pow(Number(policy.woodCuttingFrontAssociationDistance) || 62, 2))
				continue;
			++workerCount;
			if (!targetIds.has(supply.id()))
			{
				targetIds.add(supply.id());
				targetRecords.push({ id: supply.id(), position: [...supply.position()], remaining: Math.max(0, Number(supply.resourceSupplyAmount()) || 0) });
			}
		}
		if (workerCount < Math.max(1, Number(policy.woodCuttingFrontMinimumWorkers) || 3) || !targetRecords.length)
			return undefined;
		const targetCenter = this.weightedResourceCenter(targetRecords.map(tree => ({ position: tree.position, weight: Math.max(1, tree.remaining) })));
		if (!targetCenter)
			return undefined;
		const nearby = collectInitialWoodCandidates(gameState, {
			"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
			"territoryMap": this.HQ.territoryMap, "anchorPosition": targetCenter,
			"accessIndex": accessIndex, "playerId": PlayerID,
			"searchRadius": Math.max(40, Number(policy.woodCuttingFrontSearchRadius) || 82),
			"allowNeutralWood": false
		});
		const fringe2 = Math.pow(Math.max(Number(policy.woodCuttingFrontFringeDistance) || 38,
			Number(policy.woodClusterLinkDistance) || 22), 2);
		const practical = nearby.filter(tree => targetRecords.some(target => SquareVectorDistance(tree.position, target.position) <= fringe2));
		for (const target of targetRecords)
			if (!practical.some(tree => Number(tree.id) === Number(target.id)))
				practical.push(target);
		// IT14.93: collectInitialWoodCandidates records do not carry dropDistance.
		// IT14.92 passed those records into summarizeWoodTrees(), producing NaN and
		// aborting the Expert update. Normalize every live-front tree to a finite
		// dropsite distance here; the current worksite position is a safe fallback.
		const normalized = practical.map(tree => {
			let dropDistance;
			const supply = gameState.getEntityById(Number(tree.id));
			const service = supply ? this.resourceDropsiteForSupply(gameState, supply, "wood") : undefined;
			if (service && Number.isFinite(Number(service.distance)))
				dropDistance = Math.sqrt(Math.max(0, Number(service.distance)));
			if (!Number.isFinite(dropDistance))
				dropDistance = Array.isArray(primaryPosition) ? Math.sqrt(Math.max(0, SquareVectorDistance(primaryPosition, tree.position))) : 0;
			if (!Number.isFinite(dropDistance))
				dropDistance = 0;
			return { ...tree, dropDistance };
		});
		const weightedWood = normalized.reduce((sum, tree) => sum + Math.max(0, Number(tree.remaining) || 0), 0);
		const averageDropDistance = weightedWood > 0 ? normalized.reduce((sum, tree) =>
			sum + Math.max(0, Number(tree.remaining) || 0) * Math.max(0, Number(tree.dropDistance) || 0), 0) / weightedWood : 0;
		return {
			workers: workerCount, trees: normalized, targetIds: [...targetIds],
			remaining: this.woodAmount(normalized),
			center: this.weightedResourceCenter(normalized.map(tree => ({ position: tree.position, weight: Math.max(1, Number(tree.remaining) || 0) }))) || targetCenter,
			averageDropDistance: Number.isFinite(averageDropDistance) ? averageDropDistance : 0
		};
	}

	primaryWoodDistrictHealth(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const current = this.getPrimaryWoodPosition(gameState);
		if (!current)
			return { healthy: false, remaining: 0, activeWorkers: 0, stores: 0, treeIds: [], center: undefined };
		const nearby = collectInitialWoodCandidates(gameState, {
			"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
			"territoryMap": this.HQ.territoryMap, "anchorPosition": current,
			"accessIndex": accessIndex, "playerId": PlayerID, "searchRadius": policy.woodClusterSearchRadius,
			"allowNeutralWood": false
		});
		const connected = this.connectedWoodCluster(nearby, current, Number(policy.woodClusterLinkDistance) || 22);
		const fringe2 = Math.pow(Math.max(Number(policy.woodPracticalDistrictFringeDistance) || 34,
			Number(policy.woodClusterLinkDistance) || 22), 2);
		const connectedIds = new Set(connected.map(tree => tree.id));
		let practical = connected.length ? nearby.filter(tree => connectedIds.has(tree.id) ||
			connected.some(base => SquareVectorDistance(tree.position, base.position) <= fringe2)) : connected;
		// IT14.92: the economic district follows the actual cutting front. Trees being
		// worked by lumberjacks committed to this Storehouse remain part of the district
		// even after the forest edge has receded beyond the old Storehouse-centred ring.
		const liveFront = this.liveWoodCuttingFront(gameState, accessIndex, current,
			this.primaryWoodWorksite && this.primaryWoodWorksite.entityId);
		if (liveFront && liveFront.trees && liveFront.trees.length)
		{
			const merged = new Map(practical.map(tree => [Number(tree.id), tree]));
			for (const tree of liveFront.trees) merged.set(Number(tree.id), tree);
			practical = [...merged.values()];
		}
		const ids = new Set(practical.map(tree => Number(tree.id)));
		let activeWorkers = 0;
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata || !this.isExpertEconomyEntity(worker) || worker.getMetadata(PlayerID, "PartOfArmy"))
				continue;
			const supplyId = Number(worker.getMetadata(PlayerID, SUPPLY_ID));
			if (!ids.has(supplyId))
				continue;
			const state = worker.unitAIState ? String(worker.unitAIState() || "") : "";
			if (!worker.isIdle || !worker.isIdle() || state.includes("GATHER"))
				++activeWorkers;
		}
		const remaining = this.woodAmount(practical);
		const stores = this.storehousesServingWoodCluster(gameState, practical);
		const bank = Math.max(0, Number(gameState.getResources().wood) || 0);
		const immediateCrisis = bank <= (Number(policy.woodCrisisImmediateBank) || 250) &&
			activeWorkers <= (Number(policy.woodCrisisImmediateActiveWorkers) || 2);
		const healthy = remaining >= (Number(policy.woodHealthyDistrictMinimumRemaining) || 900) &&
			activeWorkers >= (Number(policy.woodHealthyDistrictMinimumActiveWorkers) || 4) && stores >= 1 &&
			!this.woodIncomeStalled && !this.phaseWoodCrisis && !immediateCrisis;
		return { healthy, remaining, activeWorkers, stores, treeIds: [...ids], center: this.weightedResourceCenter(practical.map(tree => ({ position: tree.position, weight: tree.remaining }))) };
	}

	storehousesServingWoodCluster(gameState, trees, radius = 30)
	{
		if (!trees || !trees.length)
			return 0;
		const r2 = radius * radius;
		let count = 0;
		// IT14.62: Markets, CCs and expansion centres are wood dropsites too. Counting
		// only literal Storehouses is how Expert reached Storehouse #18 while useful
		// Markets already existed. Treat every built DropsiteWood as service coverage.
		for (const store of this.builtByClass(gameState, "DropsiteWood"))
		{
			if (!entityPosition(store))
				continue;
			if (trees.some(tree => SquareVectorDistance(store.position(), tree.position) <= r2))
				++count;
		}
		return count;
	}

	woodServiceStorehouseCount(gameState, accessIndex)
	{
		// Count only Storehouses that can service LIVE wood. A mineral Storehouse on bare
		// ground, or an exhausted former lumber camp, must not block a new forest district.
		const radius = Math.max(24, Number(mergePolicy().fallbackWoodDropsiteRadius) || 36);
		const r2 = radius * radius;
		const trees = [];
		for (const supply of gameState.getResourceSupplies("wood").values())
		{
			if (!supply || !entityPosition(supply) || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0)
				continue;
			if (getLandAccess(gameState, supply) !== accessIndex || this.HQ.territoryMap.getOwner(supply.position()) !== PlayerID)
				continue;
			trees.push(supply);
		}
		let count = 0;
		for (const store of this.builtByClass(gameState, "DropsiteWood"))
		{
			if (!entityPosition(store) || getLandAccess(gameState, store) !== accessIndex)
				continue;
			if (trees.some(tree => SquareVectorDistance(store.position(), tree.position()) <= r2))
				++count;
		}
		return count;
	}

	collectWoodsite(gameState, cc, accessIndex)
	{
		const policy = mergePolicy();
		let pos = this.getPrimaryWoodPosition(gameState) || cc.position();
		let entityId = this.primaryWoodWorksite && Number.isFinite(Number(this.primaryWoodWorksite.entityId)) ?
			Number(this.primaryWoodWorksite.entityId) : undefined;
		let trees = this.woodTreesAt(gameState, pos, accessIndex);
		let metrics = summarizeWoodTrees(trees);
		if (metrics.localWoodAmount <= policy.localWoodCriticalAmount)
		{
			// IT14.92: first ask where the committed lumberjacks are actually cutting.
			// A receding forest edge is not an exhausted district merely because it moved
			// outside the original Storehouse radius. Keep the crew here and let the
			// Storehouse planner advance the dropsite along this cutting front.
			const liveFront = this.liveWoodCuttingFront(gameState, accessIndex, pos, entityId);
			if (liveFront && liveFront.workers >= (Number(policy.woodCuttingFrontMinimumWorkers) || 3) &&
			    liveFront.remaining >= (Number(policy.woodCuttingFrontAdvanceMinimumRemaining) || 450))
			{
				trees = liveFront.trees;
				metrics = summarizeWoodTrees(trees);
			}
			else
			{
			// The tight cutting ring can be depleted while the same forest still has a
			// strong nearby front. Measure that broader committed forest before switching
			// the global primary site to a smaller/newer storehouse.
			const extendedTrees = this.woodTreesAt(gameState, pos, accessIndex, policy.woodMigrationSalvageRadius);
			const extendedMetrics = summarizeWoodTrees(extendedTrees);
			const alternative = this.findHealthyAlternativeWoodWorksite(gameState, accessIndex, entityId);
			const altWood = alternative && alternative.metrics ? Math.max(0, Number(alternative.metrics.localWoodAmount) || 0) : 0;
			const retainRichFront = extendedMetrics.localWoodAmount >= policy.localWoodHealthyAmount &&
				(!alternative || extendedMetrics.localWoodAmount >= altWood * policy.woodMigrationRetainWoodRatio);

			if (retainRichFront)
			{
				trees = extendedTrees;
				metrics = extendedMetrics;
			}
			else if (alternative)
			{
				this.primaryWoodWorksite = {
					"entityId": alternative.store.id(),
					"position": alternative.store.position(),
					"taskId": alternative.store.getMetadata ? alternative.store.getMetadata(PlayerID, "expertTaskId") : undefined
				};
				entityId = alternative.store.id();
				pos = alternative.store.position();
				trees = alternative.trees;
				metrics = alternative.metrics;
				aiWarn("[EXPERT-WOOD] switched to existing healthy storehouse=" + alternative.store.id());
			}
			else
			{
				const recovery = this.findUsableServicedWoodWorksite(gameState, accessIndex, entityId);
				if (recovery)
				{
					this.primaryWoodWorksite = {
						"entityId": recovery.store.id(),
						"position": recovery.store.position(),
						"taskId": recovery.store.getMetadata ? recovery.store.getMetadata(PlayerID, "expertTaskId") : undefined
					};
					entityId = recovery.store.id();
					pos = recovery.store.position();
					trees = recovery.trees;
					metrics = recovery.metrics;
					aiWarn("[EXPERT-WOOD] recovered existing serviced district=" + recovery.store.id() +
						" wood=" + Math.floor(metrics.localWoodAmount));
				}
			}
			}
		}
		// IT14.20 retains entityId here, defeating the same-primary
		// migration guard in workerWoodsite and allowing needless staged migrations.
		return { trees, ...metrics, "position": pos, "entityId": entityId };
	}


	finishingState(gameState)
	{
		const policy = mergePolicy();
		let targetPlayer;
		let enemyPopulation = Infinity;
		for (let i = 1; i < gameState.sharedScript.playersData.length; ++i)
		{
			if (!gameState.isPlayerEnemy(i))
				continue;
			const data = gameState.sharedScript.playersData[i];
			if (!data || data.state === "defeated")
				continue;
			const pop = Math.max(0, Number(data.popCount) || 0);
			if (pop < enemyPopulation)
			{
				enemyPopulation = pop;
				targetPlayer = i;
			}
		}
		const ownPopulation = Math.max(0, Number(gameState.getPopulation()) || 0);
		const active = Number.isFinite(enemyPopulation) && enemyPopulation >= 0 &&
			enemyPopulation <= policy.expertFinishingEnemyPopulation &&
			ownPopulation >= policy.expertFinishingMinimumOwnPopulation &&
			ownPopulation - enemyPopulation >= policy.expertFinishingMinimumPopulationLead;
		return { active, targetPlayer, enemyPopulation, ownPopulation };
	}

	townKillSwitchContext(gameState)
	{
		if (!gameState.currentPhase || gameState.currentPhase() !== 2 || !this.HQ || !this.HQ.attackManager)
			return { active: false };
		const policy = mergePolicy();
		let best;
		for (const type of Object.keys(this.HQ.attackManager.startedAttacks || {}))
			for (const plan of this.HQ.attackManager.startedAttacks[type] || [])
				if (plan && plan.targetPlayer !== undefined && plan.unitCollection &&
				    (!best || plan.unitCollection.length > best.unitCollection.length))
					best = plan;
		if (!best)
			return { active: false };
		const army = best.unitCollection.length;
		const pdata = gameState.sharedScript && gameState.sharedScript.playersData &&
			gameState.sharedScript.playersData[best.targetPlayer];
		const enemyPopulation = pdata && pdata.state !== "defeated" ? Math.max(0, Number(pdata.popCount) || 0) : 0;
		const ownPopulation = Math.max(0, Number(gameState.getPopulation()) || 0);
		const enemyCombat = this.visibleEnemyCombatCount(gameState, best.targetPlayer);
		const minimumArmy = Math.max(1, Number(policy.expertP2KillMinimumArmy) || 45);
		const popThreshold = Math.max(1, Number(policy.expertP2KillEnemyPopulation) || 70);
		const leadThreshold = Math.max(0, Number(policy.expertP2KillMinimumPopulationLead) || 35);
		const maxCombat = Math.max(0, Number(policy.expertP2KillMaxVisibleEnemyCombat) || 32);
		const ratio = Math.max(1, Number(policy.expertP2KillMinimumEscortRatio) || 1.4);
		const strategicallyAhead = enemyPopulation <= popThreshold || ownPopulation - enemyPopulation >= leadThreshold;
		const safeEscort = enemyCombat <= maxCombat && (enemyCombat === 0 || army >= Math.ceil(enemyCombat * ratio));
		if (army < minimumArmy || !strategicallyAhead || !safeEscort)
			return { active: false, targetPlayer: best.targetPlayer, enemyPopulation, ownPopulation, army, enemyCombat };
		let hardTargets = 0;
		for (const ent of gameState.getEnemyStructures(best.targetPlayer).values())
			if (ent && ent.hasClass && (ent.hasClass("CivCentre") || ent.hasClass("Fortress")))
				++hardTargets;
		const desiredSiege = hardTargets >= 2 ?
			Math.max(2, Number(policy.expertP2KillFortifiedSiegeTarget) || 3) :
			Math.max(2, Number(policy.expertP2KillSiegeTarget) || 2);
		return { active: true, p2KillSwitch: true, brokenTown: true, finishing: false,
			targetPlayer: best.targetPlayer, enemyPopulation, ownPopulation, escortArmy: army, enemyCombat,
			desiredSiege, hardTargets };
	}

	cancelCityPhaseForTownKill(gameState, queues, context)
	{
		if (!context || !context.active || !queues || !queues.majorTech || !Array.isArray(queues.majorTech.plans) ||
		    !gameState.getPhaseName)
			return 0;
		const city = gameState.getPhaseName(3);
		if (!city)
			return 0;
		const before = queues.majorTech.plans.length;
		queues.majorTech.plans = queues.majorTech.plans.filter(plan => !(plan && plan.type === city));
		const removed = before - queues.majorTech.plans.length;
		if (removed)
		{
			if (this.HQ.phasing === 3)
				this.HQ.phasing = 0;
			aiWarn("[EXPERT-P2-KILL] cancelled-city-phase enemyPop=" + context.enemyPopulation +
				" army=" + context.escortArmy + " siegeTarget=" + context.desiredSiege);
		}
		return removed;
	}

	// IT14.45: do not wait until the opponent is already below 50 population to begin
	// preparing siege.  If a healthy P3 attack is already on the field, one ram should
	// be entering the pipeline so it can arrive with the follow-up rather than after the
	// game is strategically over.
	planExpertArsenal(gameState, frame, siegeContext, siegeStatus)
	{
		// Prepare the building during the City transition when the template
		// permits it. Siege training keeps its own phase and resource checks.
		const earlyArsenal = !this.expertDefenseState.active && this.isP3BoomDoctrine(gameState) && gameState.currentPhase() >= 2 &&
			(gameState.currentPhase() >= 3 || this.HQ.phasing === 3 ||
			 gameState.isResearching(gameState.getPhaseName(3))) &&
			gameState.getPopulation() >= this.effectiveOperatingPopulationCap(gameState) - 50;
		if ((siegeContext.active || earlyArsenal) && gameState.currentPhase() >= 2)
		{
			const arsenalType = gameState.applyCiv("structures/{civ}/arsenal");
			const arsenal = gameState.getTemplate(arsenalType);
			const arsenalBuildable = !!(arsenal && arsenal.available(gameState) && this.HQ.canBuild &&
				this.HQ.canBuild(gameState, arsenalType));
			const arsenalPipeline = this.builtByClass(gameState, "Arsenal").length + this.foundationsByClass(gameState, "Arsenal").length + (this.activeTaskByKind.arsenal ? 1 : 0);
			const arsenalCost = arsenalBuildable && !siegeContext.active ? arsenal.cost() : {};
			const bank = gameState.getResources();
			const funded = ["food","wood","metal","stone"].every(r => (bank[r] || 0) >=
				(arsenalCost[r] || 0) + ({ food: 250, wood: 200, metal: 50, stone: 0 })[r]);
			if (arsenalBuildable && !arsenalPipeline && (siegeContext.active || funded) &&
			    !frame.actions.some(a => a.kind === "arsenal" && a.type === "BUILD"))
				frame = { ...frame, "actions": [...frame.actions, { "type": "BUILD", "kind": "arsenal", "role": siegeContext.finishing ? "finishing_siege" : siegeContext.p2KillSwitch ? "broken_p2_siege" : siegeContext.brokenTown ? "broken_p2_siege" : "p3_attack_siege",
					"priority": siegeContext.finishing || siegeContext.brokenTown ? (Number(mergePolicy().expertFinishingArsenalPriority) || 118) : 96,
					"builderCount": siegeContext.finishing || siegeContext.brokenTown || earlyArsenal ? 6 : 4,
					"builderPool": ["wood", "citizenSoldierWood", "food", "farm", "stone", "metal"] }] };
			if (siegeContext.active && gameState.ai.elapsedTime - this.lastFinishingDiag >= 15)
			{
				this.lastFinishingDiag = gameState.ai.elapsedTime;
				aiWarn("[EXPERT-SIEGE] active enemy=" + siegeContext.targetPlayer + " enemyPop=" + siegeContext.enemyPopulation +
					" ownPop=" + siegeContext.ownPopulation + " arsenal=" + arsenalPipeline +
					" realSiege=" + siegeStatus.total + "/" + (siegeContext.desiredSiege || mergePolicy().expertFinishingSiegeTarget) + " popReserve=" + this.expertStrategicPopulationReserve + " mode=" +
					(siegeContext.finishing ? "finish" : siegeContext.p2KillSwitch ? "p2-kill" : siegeContext.brokenTown ? "broken-p2" : "p3-push"));
			}
		}
		return frame;
	}

	p3SiegeContext(gameState, finishing)
	{
		if (!gameState.currentPhase || gameState.currentPhase() < 2)
			return { active: false };
		const policy = mergePolicy();
		const phase = gameState.currentPhase();
		const manager = this.HQ && this.HQ.attackManager;
		const p3Boom = this.isP3BoomDoctrine(gameState);
		if (p3Boom && phase >= 3)
		{
			const operating = this.effectiveOperatingPopulationCap(gameState);
			const ownPopulation = gameState.getPopulation();
			if (ownPopulation >= operating - Math.max(10, Number(policy.expertP3BoomSiegePrepPopulationSlack) || 25))
				return { active: true, finishing: false, p3BoomAllIn: true, targetPlayer: this.expertCombatTargetPlayer(gameState),
					enemyPopulation: this.lowestEnemyPopulation(gameState), ownPopulation, escortArmy: 0,
					desiredSiege: Math.max(2, Number(policy.expertP3BoomSiegeTarget) || 2) };
		}
		// P3 Boom never diverts its Town resources into the normal P2 kill package; City
		// is the doctrine unless the opponent is already in generic finishing range.
		const p2Kill = phase === 2 && !p3Boom ? this.townKillSwitchContext(gameState) : { active: false };
		if (p2Kill.active)
			return p2Kill;

		const safetyForTownSiege = (targetPlayer, escortArmy = 0) =>
		{
			const enemyCombat = this.visibleEnemyCombatCount(gameState, targetPlayer);
			const maxVisible = Math.max(0, Number(policy.expertBrokenTownSiegeMaxVisibleEnemyCombat) || 18);
			const ratio = Math.max(1, Number(policy.expertBrokenTownSiegeMinimumEscortRatio) || 2.0);
			const safe = enemyCombat <= maxVisible && (enemyCombat === 0 || escortArmy >= Math.ceil(enemyCombat * ratio));
			return { safe, enemyCombat };
		};

		// IT14.63: finishing is not a City-phase privilege.  If the opponent is already
		// strategically broken in Town, prepare two legal Town rams immediately, provided
		// the visible surviving army is modest relative to the escort.  A still-large army
		// keeps the normal infantry/tech fight and does not receive fragile P2 rams.
		if (finishing && finishing.active)
		{
			let escortArmy = 0;
			if (manager)
				for (const type of Object.keys(manager.startedAttacks || {}))
					for (const plan of manager.startedAttacks[type] || [])
						if (plan && plan.targetPlayer === finishing.targetPlayer && plan.unitCollection)
							escortArmy = Math.max(escortArmy, plan.unitCollection.length);
			if (!escortArmy)
				escortArmy = [...gameState.getOwnUnits().values()].filter(ent => ent &&
					(hasClass(ent, "Soldier") || hasClass(ent, "Champion")) &&
					(!ent.getMetadata || !ent.getMetadata(PlayerID, "expertCombatRetreatUntil"))).length;
			const safety = phase === 2 ? safetyForTownSiege(finishing.targetPlayer, escortArmy) : { safe: true, enemyCombat: 0 };
			if (phase === 2 && !safety.safe)
				return { ...finishing, active: false, blockedTownSiege: true, enemyCombat: safety.enemyCombat, escortArmy };
			return { ...finishing, active: true, finishing: true, enemyCombat: safety.enemyCombat, escortArmy,
				desiredSiege: phase >= 3 ? policy.expertFinishingSiegeTarget : policy.expertFinishingTownSiegeTarget };
		}

		if (!manager)
			return { active: false };
		let best;
		for (const type of Object.keys(manager.startedAttacks || {}))
			for (const plan of manager.startedAttacks[type] || [])
				if (plan && plan.targetPlayer !== undefined && plan.unitCollection &&
				    plan.unitCollection.length >= Math.min(policy.expertP3SiegePrepArmy, policy.expertBrokenEnemySiegeArmy) &&
				    (!best || plan.unitCollection.length > best.unitCollection.length))
					best = plan;
		// IT14.83: after a failed P2 wave, begin the next siege package while the
		// escalated follow-up is still assembling. Waiting until launch meant the ram
		// was always minutes behind the army. First-wave behavior remains unchanged.
		if (!best && Math.max(0, Number(manager.expertP2EscalationLevel) || 0) > 0)
			for (const type of [AttackPlan.TYPE_DEFAULT, AttackPlan.TYPE_HUGE_ATTACK])
				for (const plan of manager.upcomingAttacks[type] || [])
					if (plan && plan.targetPlayer !== undefined && plan.unitCollection &&
					    plan.unitCollection.length >= Math.min(policy.expertP3SiegePrepArmy, policy.expertBrokenEnemySiegeArmy) &&
					    (!best || plan.unitCollection.length > best.unitCollection.length))
						best = plan;
		if (!best)
			return { active: false };
		let enemyPopulation = 999;
		const data = gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[best.targetPlayer];
		if (data)
			enemyPopulation = Math.max(0, Number(data.popCount) || 0);
		if (phase === 2)
		{
			if (best.unitCollection.length < policy.expertBrokenEnemySiegeArmy ||
			    enemyPopulation > policy.expertBrokenEnemySiegePopulation)
				return { active: false };
			const safety = safetyForTownSiege(best.targetPlayer, best.unitCollection.length);
			if (!safety.safe)
				return { active: false, blockedTownSiege: true, targetPlayer: best.targetPlayer,
					enemyPopulation, enemyCombat: safety.enemyCombat, escortArmy: best.unitCollection.length };
			return { active: true, finishing: false, brokenTown: true, targetPlayer: best.targetPlayer, enemyPopulation,
				enemyCombat: safety.enemyCombat, escortArmy: best.unitCollection.length,
				ownPopulation: gameState.getPopulation(), desiredSiege: policy.expertFinishingTownSiegeTarget };
		}
		const escalation = manager && manager.expertP2EscalationTargetPlayer === best.targetPlayer ?
			Math.max(0, Number(manager.expertP2EscalationLevel) || 0) : 0;
		const escalatedSiege = escalation >= 2 ? Math.max(2, Number(policy.expertP2EscalationSecondSiegeTarget) || 2) :
			escalation >= 1 ? Math.max(1, Number(policy.expertP2EscalationFirstSiegeTarget) || 1) :
			Math.max(1, Number(policy.expertP3SiegePrepTarget) || 1);
		return { active: true, finishing: false, targetPlayer: best.targetPlayer, enemyPopulation,
			ownPopulation: gameState.getPopulation(), desiredSiege: escalatedSiege, p2EscalationLevel: escalation };
	}

	// Only offer sites for an already funded expansion. The trees are placement
	// hints, never worker targets. Actual ownership is checked again at gather time.
	borderWoodStorehouse(gameState, ccPos, accessIndex, emptyOpening = false)
	{
		const wood = this.resourceForecast?.resources?.wood;
		if (!emptyOpening && (!wood || !(wood.ownAccessible <= 450) || (!this.woodIncomeStalled && wood.status !== "critical")))
			return undefined;
		const type = gameState.applyCiv(BUILDING_SPECS.storehouse.template);
		const influence = gameState.getTemplate(type)?.get?.("TerritoryInfluence");
		const reach = Math.min(20, Number(influence?.Radius) - 3);
		if (!(reach >= 10 && Number(influence?.Weight) > 0))
			return undefined;
		const map = this.HQ.territoryMap;
		const trees = [];
		for (const tree of gameState.getResourceSupplies("wood").values())
		{
			const position = entityPosition(tree);
			if (!position || SquareVectorDistance(position, ccPos) > 155 * 155 ||
			    map.getOwner(position) !== 0 || getLandAccess(gameState, tree) !== accessIndex)
				continue;
			const weight = Number(tree.resourceSupplyAmount());
			if (weight > 0)
				trees.push({ position, weight, generic: "wood", distance: SquareVectorDistance(position, ccPos) });
		}
		trees.sort((a, b) => a.distance - b.distance);
		const stores = this.builtByClass(gameState, "Storehouse");
		const sampled = [];
		let best;
		for (const tree of trees)
		{
			if (sampled.some(pos => SquareVectorDistance(pos, tree.position) < 12 * 12))
				continue;
			sampled.push(tree.position);
			const nearby = trees.filter(t => SquareVectorDistance(t.position, tree.position) <= 4 * reach * reach);
			const candidates = [];
			for (let r = 10; r <= reach; r += 4)
				for (let i = 0; i < 16; ++i)
				{
					const angle = i * Math.PI / 8;
					const pos = [tree.position[0] + r * Math.cos(angle), tree.position[1] + r * Math.sin(angle)];
					if (pos.some(v => v < 0) || map.getOwner(pos) !== PlayerID ||
					    gameState.ai.accessibility.getAccessValue(pos) !== accessIndex ||
					    stores.some(store => SquareVectorDistance(store.position(), pos) < 24 * 24))
						continue;
					const amount = nearby.reduce((sum, t) => sum +
						(SquareVectorDistance(t.position, pos) <= reach * reach ? t.weight : 0), 0);
					if (amount >= 500)
						candidates.push({ pos, amount });
				}
			candidates.sort((a, b) => b.amount - a.amount);
			if (candidates.length && (!best || candidates[0].amount > best.amount))
				best = { amount: candidates[0].amount, candidates: candidates.map(c => c.pos),
					worksiteAnchor: tree.position, resourcePoints: nearby.slice(0, 48) };
			if (sampled.length >= 16)
				break;
		}
		return best;
	}

	frontierResourceAnchors(gameState, ccPos, accessIndex)
	{
		const policy = mergePolicy();
		if (!gameState.getResourceSupplies || !ccPos)
			return [];
		const anchors = [];
		for (const generic of ["food", "wood", "metal", "stone"])
		{
			for (const supply of gameState.getResourceSupplies(generic).values())
			{
				const pos = entityPosition(supply);
				if (!pos || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 ||
				    getLandAccess(gameState, supply) !== accessIndex)
					continue;
				if (generic === "food" && hasClass(supply, "Animal"))
					continue;
				// We want resources just beyond the current border, not deep enemy targets.
				const owner = this.HQ.territoryMap.getOwner(pos);
				if (owner !== 0)
					continue;
				const distance = Math.sqrt(SquareVectorDistance(pos, ccPos));
				if (distance < policy.forwardAnchorMinimumCCDistance || distance > policy.forwardAnchorMaximumCCDistance)
					continue;
				const amount = Math.max(0, Number(supply.resourceSupplyAmount()) || 0);
				const classBonus = generic === "food" ? 900 : generic === "wood" ?
					(this.woodIncomeStalled ? 6500 : 700) : 500;
				anchors.push({ position: pos, generic, score: classBonus + amount - 2 * distance });
			}
		}
		anchors.sort((a, b) => b.score - a.score);
		const out = [];
		for (const anchor of anchors)
		{
			if (out.some(existing => SquareVectorDistance(existing.position, anchor.position) < 26 * 26))
				continue;
			out.push(anchor);
			if (out.length >= 10)
				break;
		}
		return out;
	}

	scarcityExpansionContext(gameState, frame, woodsite)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const localWood = Math.max(0, Number(woodsite && woodsite.localWoodAmount) || 0);
		const natural = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.totalNaturalRemaining) || 0) : 0;
		const status = frame && frame.economy && frame.economy.derived ? String(frame.economy.derived.woodsiteStatus || "") : "";
		const storehouseFailureKeys = ["storehouse:primary", "storehouse:expansion", "storehouse:resource_service"];
		const failureCount = Math.max(0, ...storehouseFailureKeys.map(key => Number(this.placementFailureCounts[key] || 0)));
		const failureAt = Math.max(-99999, ...storehouseFailureKeys.map(key => Number(this.placementFailureAt[key] || -99999)));
		const recentFailure = failureCount >= (Number(policy.athensCleruchyScarcityPlacementFailures) || 2) &&
			now - failureAt <= (Number(policy.athensCleruchyScarcityFailureWindowSeconds) || 120);
		const actual = this.actualWorkerOrders(gameState);
		const bank = gameState.getResources();
		const fastWoodCrisis = Math.max(0, Number(bank.wood) || 0) <= (Number(policy.woodCrisisImmediateBank) || 250) &&
			Math.max(0, Number(actual.wood) || 0) <= (Number(policy.woodCrisisImmediateActiveWorkers) || 2);
		const surplusStoneMetal = Math.max(0, Number(bank.stone) || 0) + Math.max(0, Number(bank.metal) || 0);
		const fundedWoodExpansion = fastWoodCrisis && surplusStoneMetal >= (Number(policy.athensCleruchyWoodCrisisSurplusBank) || 2500);
		const criticalWood = localWood <= (Number(policy.athensCleruchyScarcityCriticalWoodThreshold) || 450);
		const lowWood = localWood <= (Number(policy.athensCleruchyScarcityWoodThreshold) || 900);
		const expansionStatus = status === "workforce_expand" || status === "prebuild_next_worksite" || status === "depleting_expand";
		const longHaul = Math.max(0, Number(woodsite && woodsite.averageDropDistance) || 0) >=
			(Number(policy.athensCleruchyLongHaulDistance) || 32) &&
			Math.max(0, Number(actual.wood) || 0) >= (Number(policy.athensCleruchyLongHaulWorkers) || 8);
		const lowNatural = natural <= (Number(policy.athensCleruchyScarcityNaturalFoodThreshold) || 250);
		// Fruit just outside our border is expansion stock, never a gathering target.
		// Claim it before committing another farm district when the owned natural
		// food stock is below 40% of what this base has discovered.
		let frontierFood = 0;
		const territoryFoodRatio = frame && frame.state && frame.state.food ?
			Number(frame.state.food.territoryNaturalRatio) : 1;
		if (territoryFoodRatio <= 0.40 && gameState.getResourceSupplies && this.HQ.territoryMap)
			for (const supply of gameState.getResourceSupplies("food").values())
			{
				const pos = entityPosition(supply);
				if (!pos || hasClass(supply, "Animal") || !supply.resourceSupplyAmount ||
				    supply.resourceSupplyAmount() < 150 || this.HQ.territoryMap.getOwner(pos) !== 0)
					continue;
				if ([0, 1, 2, 3, 4, 5, 6, 7].some(i => {
					const angle = i * Math.PI / 4;
					return this.HQ.territoryMap.getOwner([pos[0] + 30 * Math.cos(angle), pos[1] + 30 * Math.sin(angle)]) === PlayerID;
				}))
					frontierFood += Number(supply.resourceSupplyAmount()) || 0;
			}
		const woodCrisis = this.woodIncomeStalled || this.phaseWoodCrisis || fastWoodCrisis;
		const forecastNeed = this.resourceForecast && this.resourceForecast.rankedNeeds ?
			this.resourceForecast.rankedNeeds.find(item => item && item.status === "critical" &&
				item.ownAccessible + item.neutralAccessible < item.mediumDemand) : undefined;
		const forecastCritical = !!forecastNeed;
		const forecastWood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		const forecastWoodComfortable = !!(forecastWood && (forecastWood.status === "balanced" || forecastWood.status === "surplus"));
		// Local forest exhaustion is not strategic scarcity if 7k wood already covers the
		// projected economy. Conversely, a forecast-critical resource may trigger expansion
		// even before its current local bank reaches an old absolute threshold.
		const legacyWoodScarcity = !forecastWoodComfortable && (fundedWoodExpansion || criticalWood ||
			(lowWood && (lowNatural || recentFailure || expansionStatus || woodCrisis)));
		const exhausted = this.woodIncomeStalled && this.woodZeroActiveSeconds >= 30 && criticalWood;
		const active = exhausted || forecastCritical || legacyWoodScarcity || longHaul || frontierFood >= 300;
		return { active, localWood, natural, status, recentFailure, failureCount, woodCrisis, fundedWoodExpansion, forecastCritical,
			longHaul, frontierFood, primaryResource: exhausted ? "wood" : forecastNeed ? forecastNeed.type :
				lowWood || woodCrisis || longHaul ? "wood" : frontierFood >= 300 || lowNatural ? "food" : "wood" };
	}

	cleruchyFrontierCandidate(gameState, cc, accessIndex, scarcity = false, primaryResource = undefined)
	{
		if (!cc || !entityPosition(cc) || !gameState.getResourceSupplies)
			return undefined;
		const policy = mergePolicy();
		const ccPos = cc.position();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const radius2 = Math.pow(Number(policy.athensCleruchyResourceRadius) || 55, 2);
		const weights = { food: Number(policy.athensCleruchyFoodValueWeight) || 1, wood: Number(policy.athensCleruchyWoodValueWeight) || 1.5,
			stone: Number(policy.athensCleruchyStoneValueWeight) || 1.2, metal: Number(policy.athensCleruchyMetalValueWeight) || 1.2 };
		if (primaryResource && weights[primaryResource])
			weights[primaryResource] *= Math.max(1, Number(policy.athensCleruchyForecastPrimaryResourceBonus) || 1.8);
		const minimumValue = scarcity ? Math.max(1, Number(policy.athensCleruchyScarcityMinimumResourceValue) || 1400) :
			Math.max(1, Number(policy.athensCleruchyMinimumResourceValue) || 1800);

		// IT14.94: later expansions may step outward from an already-completed Cleruchy
		// instead of being forever constrained to the original CC's 165m ring.
		const type = gameState.applyCiv(BUILDING_SPECS.cleruchy.template);
		const existingCleruchies = this.structuresByTemplate(gameState, type).filter(ent => ent && entityPosition(ent));
		const origins = [ccPos, ...existingCleruchies.map(ent => ent.position())];
		const anchorMap = new Map();
		for (const origin of origins)
			for (const anchor of this.frontierResourceAnchors(gameState, origin, accessIndex))
			{
				const key = Math.round(anchor.position[0]) + ":" + Math.round(anchor.position[1]);
				if (!anchorMap.has(key) || anchor.score > anchorMap.get(key).score)
					anchorMap.set(key, anchor);
			}

		// A no-legal-position result blacklists only that resource district for a short
		// time. The next update evaluates candidate #2/#3 instead of hammering the same
		// impossible 145m anchor every frame.
		const failedCooldown = Math.max(20, Number(policy.athensCleruchyFailedAnchorCooldownSeconds) || 90);
		const failedRadius2 = Math.pow(Math.max(12, Number(policy.athensCleruchyFailedAnchorRadius) || 36), 2);
		this.failedCleruchyAnchors = (this.failedCleruchyAnchors || []).filter(item =>
			item && Array.isArray(item.position) && now - (Number(item.at) || 0) <= failedCooldown);
		const repeatSpacing2 = Math.pow(Math.max(40, Number(policy.athensCleruchyMinimumRepeatSpacing) || 72), 2);

		let best;
		for (const anchor of anchorMap.values())
		{
			if ((this.failedCleruchyAnchors || []).some(item => SquareVectorDistance(anchor.position, item.position) <= failedRadius2))
				continue;
			if (existingCleruchies.some(ent => SquareVectorDistance(anchor.position, ent.position()) < repeatSpacing2))
				continue;
			const hubDistance = Math.min(...origins.map(origin => Math.sqrt(SquareVectorDistance(anchor.position, origin))));
			if (hubDistance < policy.athensCleruchyMinimumCCDistance || hubDistance > policy.athensCleruchyMaximumCCDistance)
				continue;
			let value = 0;
			const types = new Set();
			const resources = { food: 0, wood: 0, stone: 0, metal: 0 };
			for (const generic of ["food", "wood", "stone", "metal"])
				for (const supply of gameState.getResourceSupplies(generic).values())
				{
					const pos = entityPosition(supply);
					if (!pos || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 ||
					    getLandAccess(gameState, supply) !== accessIndex || SquareVectorDistance(pos, anchor.position) > radius2)
						continue;
					const owner = this.HQ.territoryMap.getOwner(pos);
					if (owner !== 0 && owner !== PlayerID)
						continue;
					const rawAmount = Number(supply.resourceSupplyAmount());
					if (!Number.isFinite(rawAmount) || rawAmount <= 0)
						continue;
					const amount = Math.min(rawAmount, Math.max(1, Number(policy.athensCleruchyResourceSupplyCap) || 5000));
					types.add(generic);
					resources[generic] += amount;
					value += amount * weights[generic];
				}
			const woodOnlyCrisis = scarcity && resources.wood >= (Number(policy.athensCleruchyWoodOnlyMinimumAmount) || 1600);
			if ((!woodOnlyCrisis && types.size < policy.athensCleruchyMinimumResourceTypes) || value < minimumValue)
				continue;
			const ccDistance = Math.sqrt(SquareVectorDistance(anchor.position, ccPos));
			// Preserve IT14.93's exact first-expansion scoring. Only later outward hops
			// receive the small original-CC distance penalty.
			const score = value - 3 * hubDistance - (existingCleruchies.length ? 0.35 * ccDistance : 0);
			if (!best || score > best.score)
				best = { position: [...anchor.position], distance: hubDistance, ccDistance, value, resourceTypes: types.size, resources, score };
		}
		return best;
	}

	expertRecoveryExpansionCrisis(gameState)
	{
		const policy = mergePolicy();
		const actual = this.actualWorkerOrders(gameState);
		const nonproductive = Math.max(0, Number(actual.idle) || 0) + Math.max(0, Number(actual.unproductive) || 0);
		const bank = gameState.getResources();
		const reserve = Math.max(Number(bank.wood) || 0, Number(bank.stone) || 0, Number(bank.metal) || 0);
		return !!(this.woodIncomeStalled &&
			nonproductive >= (Number(policy.expertRecoveryExpansionIdleWorkers) || 18) &&
			reserve >= (Number(policy.expertRecoveryExpansionBankThreshold) || 2500));
	}

	applyRecoveryMarketInfrastructure(gameState, frame)
	{
		if (!gameState.currentPhase || gameState.currentPhase() < 2)
			return frame;
		if (this.builtByClass(gameState, "Market").length || this.foundationsByClass(gameState, "Market").length || this.activeTaskByKind.market)
			return frame;
		const policy = mergePolicy();
		const bank = gameState.getResources();
		const foodLow = Number(bank.food) < (Number(policy.expertRecoveryMarketFoodTrigger) || 1000);
		const surplus = Math.max(Number(bank.wood) || 0, Number(bank.stone) || 0, Number(bank.metal) || 0);
		const forecastNeed = this.resourceForecast && this.resourceForecast.rankedNeeds && this.resourceForecast.rankedNeeds[0];
		const forecastDonor = this.resourceForecast && this.resourceForecast.rankedSurplus && this.resourceForecast.rankedSurplus[0];
		const forecastBarterNeed = !!(forecastNeed && forecastDonor && forecastNeed.type !== forecastDonor.type &&
			(forecastNeed.status === "critical" || forecastNeed.status === "short") &&
			forecastDonor.floatAmount >= (Number(policy.resourceForecastBarterMinimumDonorFloat) || 900));
		const woodForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
		const nonWoodBank = Math.max(0, Number(bank.food) || 0) + Math.max(0, Number(bank.stone) || 0) + Math.max(0, Number(bank.metal) || 0);
		const pivotMarketNeed = this.strategyWoodPivot && woodForecast && (woodForecast.status === "critical" || woodForecast.status === "short") &&
			nonWoodBank >= (Number(policy.strategyWoodPivotMarketMinimumDonorBank) || 650);
		if ((!foodLow || surplus < (Number(policy.expertRecoveryMarketSurplusTrigger) || 2200)) && !forecastBarterNeed && !pivotMarketNeed)
			return frame;
		const actions = [...(frame.actions || [])];
		if (!actions.some(action => action && action.kind === "market"))
		{
			actions.push({ type: "BUILD", kind: "market", role: "recovery_barter", priority: Number(policy.expertRecoveryMarketPriority) || 112,
				builderCount: 4, builderPool: ["wood", "citizenSoldierWood", "stone", "metal", "food", "farm"],
				reason: pivotMarketNeed ? "wood-scarcity pivot barter valve" : forecastBarterNeed ? "forecast surplus-to-shortfall barter" : "resource-imbalance recovery barter" });
			aiWarn("[EXPERT-RECOVERY] build=market reason=" + (pivotMarketNeed ? "wood-pivot" : forecastBarterNeed ? "forecast" : "resource-imbalance") + " bank=" +
				Math.round(bank.food) + "/" + Math.round(bank.wood) + "/" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
		}
		return { ...frame, actions };
	}


	applyForecastBarter(gameState)
	{
		if (!gameState.currentPhase || gameState.currentPhase() < 2 || !this.resourceForecast)
			return false;
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now - this.lastForecastBarterAt < (Number(policy.resourceForecastBarterCooldownSeconds) || 10))
			return false;
		let target = (this.resourceForecast.rankedNeeds || []).find(item => item &&
			(item.status === "critical" || item.status === "short" || item.coverageRatio < (Number(policy.resourceForecastBarterTargetCoverage) || 1.10)));
		const bank = gameState.getResources();
		const maxPopulation = (Number(gameState.getPopulation()) || 0) >=
			(Number(gameState.getPopulationLimit()) || Infinity);
		const surplusWood = maxPopulation && (Number(bank.wood) || 0) >= 2500;
		if (!target && surplusWood)
		{
			const need = ["food", "metal", "stone"].find(type =>
				(Number(bank[type]) || 0) < (type === "food" ? 1200 : 600));
			if (need)
				target = { type: need, status: "max-pop-short", coverageRatio: 0 };
		}
		const pivotWoodBarter = this.strategyWoodPivot && target && target.type === "wood" && target.status === "critical";
		const donorFloor = pivotWoodBarter ? (Number(policy.strategyWoodPivotBarterMinimumDonorFloat) || 350) :
			(Number(policy.resourceForecastBarterMinimumDonorFloat) || 900);
		let donor = (this.resourceForecast.rankedSurplus || []).find(item => item && target && item.type !== target.type &&
			item.floatAmount >= donorFloor);
		if (target && target.status === "max-pop-short" && surplusWood)
			donor = { type: "wood", floatAmount: (Number(bank.wood) || 0) - 1500, dynamicCeiling: 1500 };
		if (!target || !donor)
			return false;
		const barterers = this.builtByClass(gameState, "Barter").length ? this.builtByClass(gameState, "Barter") : this.builtByClass(gameState, "Market");
		const barterer = barterers.find(ent => ent && ent.barter);
		if (!barterer)
			return false;
		const amount = Math.min(Number(policy.resourceForecastBarterAmount) || 500,
			Math.max(0, Math.floor((Number(bank[donor.type]) || 0) - donor.dynamicCeiling)));
		if (amount < 100)
			return false;
		try { barterer.barter(target.type, donor.type, amount); }
		catch (e) { return false; }
		this.lastForecastBarterAt = now;
		aiWarn("[EXPERT-FORECAST] barter sell=" + donor.type + " buy=" + target.type + " amount=" + Math.round(amount) +
			" donorFloat=" + Math.round(donor.floatAmount) + " target=" + target.status + ":" + target.coverageRatio.toFixed(2));
		return true;
	}

	applyAthenianFrontierCleruchy(gameState, frame, cc, accessIndex, woodsite)
	{
		if (gameState.getPlayerCiv() !== "athen" || !gameState.currentPhase || !cc)
			return frame;
		const phase = gameState.currentPhase();
		if (phase < 1)
			return frame;
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const scarcity = this.scarcityExpansionContext(gameState, frame, woodsite);
		if (scarcity.primaryResource === "food" && (frame.actions || []).some(action => action && action.kind === "farmstead" &&
		    (action.role === "natural_frontier" || action.role === "natural_expansion")))
			return frame;
		// Healthy frontier expansion remains Town-only.  A true P1 scarcity emergency may
		// use the Cleruchy earlier if the actual template/HQ says it is buildable.
		if (phase < 2 && !scarcity.active)
			return frame;
		const p1Scarcity = phase === 1 && scarcity.active;
		const forecastP1 = p1Scarcity && scarcity.forecastCritical;
		const minTime = forecastP1 ? (Number(policy.athensCleruchyForecastCriticalP1MinimumTime) || 210) : p1Scarcity ? policy.athensCleruchyScarcityP1MinimumTime :
			scarcity.active ? policy.athensCleruchyScarcityMinimumTime : policy.athensCleruchyMinimumTime;
		const minPop = forecastP1 ? (Number(policy.athensCleruchyForecastCriticalP1MinimumPopulation) || 40) : p1Scarcity ? policy.athensCleruchyScarcityP1MinimumPopulation :
			scarcity.active ? policy.athensCleruchyScarcityMinimumPopulation : policy.athensCleruchyMinimumPopulation;
		if (now < minTime || gameState.getPopulation() < minPop)
			return frame;
		const finishing = this.finishingState(gameState);
		if (finishing.active && !this.expertRecoveryExpansionCrisis(gameState))
			return frame;
		// IT14.65: the old all-in sequencing remains on healthy maps, but a genuinely
		// resource-starved base may claim a rich frontier while the field army fights.
		if (!scarcity.active && this.expertMajorAttackNearLaunch(gameState))
			return frame;
		const type = gameState.applyCiv(BUILDING_SPECS.cleruchy.template);
		const cleruchyPipeline = this.specialStructurePipeline(gameState, "cleruchy");
		if (!gameState.getTemplate(type) || !this.HQ.canBuild || !this.HQ.canBuild(gameState, type) ||
		    cleruchyPipeline >= policy.athensCleruchyMaximumCount ||
		    this.activeTaskByKind.cleruchy || this.structuresByTemplate(gameState, type, true).length)
			return frame;
		// IT14.94: healthy-map expansion #1 keeps the old behavior. Expansion #2/#3 are
		// resource responses, not decorative sprawl, and wait briefly after the previous
		// completed colony before committing another builder team.
		if (cleruchyPipeline >= 1 && !scarcity.active)
			return frame;
		// A depleted district with many idle workers cannot wait the ordinary
		// expansion cooldown before claiming another reachable resource district.
		const strandedWorkers = scarcity.active && scarcity.localWood < 900 &&
			[...gameState.getOwnUnits().values()].filter(ent => ent && this.isExpertEconomyEntity(ent) &&
				ent.isIdle && ent.isIdle() && this.attackPlanAllowsEconomicWork(gameState, ent)).length >= 20;
		const repeatCooldown = strandedWorkers ? 20 : (Number(policy.athensCleruchyRepeatCooldownSeconds) || 90);
		if (cleruchyPipeline >= 1 && now - (Number(this.lastCleruchyCompletedAt) || -99999) < repeatCooldown)
			return frame;
		const candidate = this.cleruchyFrontierCandidate(gameState, cc, accessIndex, scarcity.active, scarcity.primaryResource);
		if (!candidate)
			return frame;
		const cleruchyReserve = p1Scarcity ? {
			food: policy.athensCleruchyScarcityP1FoodReserve, wood: policy.athensCleruchyScarcityP1WoodReserve,
			stone: policy.athensCleruchyScarcityP1StoneReserve, metal: policy.athensCleruchyScarcityP1MetalReserve
		} : {
			food: policy.athensCleruchyFoodReserve, wood: policy.athensCleruchyWoodReserve,
			stone: policy.athensCleruchyStoneReserve, metal: policy.athensCleruchyMetalReserve
		};
		if (!this.specialBuildingAffordable(gameState, type, cleruchyReserve))
			return frame;
		const actions = [...(frame.actions || [])];
		if (actions.some(action => action && action.kind === "cleruchy"))
			return frame;
		const priority = scarcity.active ? Math.max(93, Number(policy.athensCleruchyScarcityPriority) || 108) : 93;
		const builders = scarcity.active ? Math.max(6, Number(policy.athensCleruchyScarcityBuilderCount) || 8) : 6;
		actions.push({ type: "BUILD", kind: "cleruchy", role: "frontier_expansion", priority,
			builderCount: builders, builderPool: ["citizenSoldierWood", "wood", "stone", "metal"],
			resourceAnchor: candidate.position,
			reason: (scarcity.active ? "scarcity resource-control expansion " : "rich neutral frontier expansion ") +
				"value=" + Math.round(candidate.value) + " types=" + candidate.resourceTypes });
		if (!Number.isFinite(this.lastCleruchyDiag) || now - this.lastCleruchyDiag >= 20)
		{
			this.lastCleruchyDiag = now;
			aiWarn("[EXPERT-EXPAND] build=cleruchy mode=" + (p1Scarcity ? "scarcity-p1" : scarcity.active ? "scarcity" : "frontier") +
				" count=" + cleruchyPipeline + "/" + policy.athensCleruchyMaximumCount +
				" distance=" + candidate.distance.toFixed(1) + " ccDistance=" + (Number(candidate.ccDistance) || candidate.distance).toFixed(1) +
				" value=" + Math.round(candidate.value) +
				" types=" + candidate.resourceTypes + " wood=" + Math.round(candidate.resources.wood || 0) +
				" primary=" + scarcity.primaryResource + " forecast=" + scarcity.forecastCritical +
				" localWood=" + Math.round(scarcity.localWood) + " natural=" + Math.round(scarcity.natural));
		}
		return { ...frame, actions };
	}

	applyScarcityBaseExpansion(gameState, queues, frame, cc, accessIndex, woodsite)
	{
		if (!gameState.currentPhase || gameState.currentPhase() < 2 || gameState.getPlayerCiv() === "athen" || !this.HQ || !this.HQ.buildNewBase ||
		    this.HQ.canExpand === false || !queues || !queues.civilCentre)
			return false;
		const scarcity = this.scarcityExpansionContext(gameState, frame, woodsite);
		const finishing = this.finishingState(gameState);
		const minimumPopulation = this.strategyWoodPivot && scarcity.primaryResource === "wood" ?
			(Number(mergePolicy().strategyWoodPivotBaseExpansionMinimumPopulation) || 55) : 75;
		if (!scarcity.active || gameState.getPopulation() < minimumPopulation ||
		    (finishing.active && !this.expertRecoveryExpansionCrisis(gameState)))
			return false;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const cooldown = Math.max(30, Number(mergePolicy().expertScarcityBaseExpansionCooldownSeconds) || 75);
		if (Number.isFinite(this.lastScarcityExpansionAttempt) && now - this.lastScarcityExpansionAttempt < cooldown)
			return false;
		this.lastScarcityExpansionAttempt = now;
		const queued = this.HQ.buildNewBase(gameState, queues, scarcity.primaryResource);
		if (queued)
			aiWarn("[EXPERT-EXPAND] build=base mode=scarcity resource=" + scarcity.primaryResource +
				" localWood=" + Math.round(scarcity.localWood) + " natural=" + Math.round(scarcity.natural) +
				" status=" + scarcity.status);
		return !!queued;
	}

	neutralFoodAnnexCandidate(gameState, ccPos, accessIndex)
	{
		// IT15.1 sovereignty: neutral food may motivate a future territorial expansion,
		// but it is never an economic gather/Farmstead target before ownership changes.
		return undefined;
	}


	// IT15.1 compatibility stub. Neutral food does not preempt Fields; territorial
	// expansion must claim the resource first.
	applyForecastNaturalFoodExpansion(gameState, frame, cc, accessIndex, foodNetwork)
	{
		return frame;
	}


	// IT15.3: restored after the IT15.1 sovereignty cleanup accidentally removed the
	// helpers while leaving applyForecastStorehouseInfrastructure() calling them.
	// Current-economy service is OWN TERRITORY ONLY; neutral stock remains expansion
	// intelligence and can never become an immediate Storehouse/gather target.
	resourceWorkersBySupply(gameState)
	{
		const counts = new Map();
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata || !this.isExpertEconomyEntity(worker) || worker.getMetadata(PlayerID, "PartOfArmy"))
				continue;
			const id = Number(worker.getMetadata(PlayerID, SUPPLY_ID));
			if (Number.isFinite(id))
				counts.set(id, (counts.get(id) || 0) + 1);
		}
		return counts;
	}

	forecastStorehouseCandidate(gameState, cc, accessIndex)
	{
		if (!cc || !entityPosition(cc) || !gameState.getResourceSupplies)
			return undefined;
		const policy = mergePolicy();
		const ccPos = cc.position();
		const maxRadius = Math.max(50, Number(policy.resourceForecastStorehouseSearchRadius) || 115);
		const maxRadius2 = maxRadius * maxRadius;
		const clusterRadius = Math.max(20, Number(policy.resourceForecastStorehouseRadius) || 42);
		const clusterRadius2 = clusterRadius * clusterRadius;
		const workers = this.resourceWorkersBySupply(gameState);
		const weights = { wood: Number(policy.resourceForecastStorehouseWoodWeight) || 1,
			stone: Number(policy.resourceForecastStorehouseStoneWeight) || 0.75,
			metal: Number(policy.resourceForecastStorehouseMetalWeight) || 0.85 };
		const workerBonus = Math.max(0, Number(policy.resourceForecastStorehouseWorkerBonus) || 120);
		const records = [];
		const existingStores = this.builtByClass(gameState, "Storehouse").filter(ent => entityPosition(ent));
		for (const generic of ["wood", "stone", "metal"])
			for (const supply of gameState.getResourceSupplies(generic).values())
			{
				const pos = entityPosition(supply);
				if (!pos || !supply.resourceSupplyAmount || getLandAccess(gameState, supply) !== accessIndex)
					continue;
				// IT15.1/15.3 sovereignty contract: proactive service can only consider
				// resources we already own.
				if (this.HQ.territoryMap.getOwner(pos) !== PlayerID)
					continue;
				let footprintDistance = SquareVectorDistance(pos, ccPos);
				for (const store of existingStores)
					footprintDistance = Math.min(footprintDistance, SquareVectorDistance(pos, store.position()));
				if (footprintDistance > maxRadius2)
					continue;
				const amount = Math.min(Number(supply.resourceSupplyAmount()) || 0,
					Math.max(100, Number(policy.resourceForecastSupplyCapPerEntity) || 5000));
				if (amount <= 0)
					continue;
				records.push({ id: supply.id(), generic, position: [...pos], amount,
					workers: workers.get(supply.id()) || 0, owner: PlayerID });
			}
		if (!records.length)
			return undefined;
		const seeds = records.slice().sort((a, b) =>
			Number(b.generic !== "wood") - Number(a.generic !== "wood") || b.workers - a.workers || b.amount - a.amount).slice(0, 96);
		let best;
		for (const seed of seeds)
		{
			const cluster = records.filter(record => SquareVectorDistance(seed.position, record.position) <= clusterRadius2);
			if (!cluster.length)
				continue;
			let value = 0, workerCount = 0;
			const types = new Set();
			for (const record of cluster)
			{
				value += record.amount * weights[record.generic] + record.workers * workerBonus;
				workerCount += record.workers;
				types.add(record.generic);
			}
			const points = cluster.map(record => ({ position: record.position,
				weight: Math.max(1, record.amount * weights[record.generic] + record.workers * workerBonus), generic: record.generic }));
			const center = this.weightedResourceCenter(points);
			if (!center)
				continue;
			const critical = cluster.some(record => this.forecastResourceCritical(record.generic));
			// Dedicated wood rollover owns wood-only camps. This routine is for mixed or
			// mineral service and must not create duplicate lumber camps.
			if (types.size === 1 && cluster[0].generic === "wood")
				continue;
			if (workerCount < 1 && !critical)
				continue;
			const minValue = critical ? Number(policy.resourceForecastStorehouseCriticalMinimumValue) || 350 :
				Number(policy.resourceForecastStorehouseMinimumValue) || 700;
			if (value < minValue)
				continue;
			const gain = this.storehouseAverageDistanceGain(gameState, "mixed", points, center);
			const minGain = critical ? Number(policy.resourceForecastStorehouseCriticalMinimumGain) || 2 :
				Number(policy.resourceForecastStorehouseMinimumGain) || 4;
			if (Number.isFinite(gain) && gain < minGain)
				continue;
			const score = value + workerCount * workerBonus + (Number.isFinite(gain) ? gain * 150 : 3000) + types.size * 180;
			if (!best || score > best.score)
				best = { center, records: cluster, value, workerCount, resourceTypes: types.size, gain, critical, score };
		}
		return best;
	}

	applyForecastStorehouseInfrastructure(gameState, frame, cc, accessIndex)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < (Number(policy.resourceForecastStorehouseStartTime) || 105) ||
		    now - this.lastForecastStorehouseAt < (Number(policy.resourceForecastStorehouseCooldownSeconds) || 24) ||
		    this.builtByClass(gameState, "Storehouse").length < 1 || this.foundationsByClass(gameState, "Storehouse").length ||
		    this.activeTaskByKind.storehouse)
			return frame;
		if ((frame.actions || []).some(action => action && action.kind === "storehouse" && (action.type === "BUILD" || action.type === "RESERVE")))
			return frame;
		// Scanning tree clusters is intentionally periodic even when no candidate wins.
		this.lastForecastStorehouseAt = now;
		const desiredFields = frame && frame.economy && frame.economy.derived ?
			Math.max(0, Number(frame.economy.derived.desiredFields) || 0) : 0;
		const fieldPipeline = this.builtByClass(gameState, "Field").length + this.foundationsByClass(gameState, "Field").length;
		const foodForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		const naturalRemaining = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.totalNaturalRemaining) || 0) : 0;
		if (fieldPipeline < desiredFields && (naturalRemaining <= 0 ||
		    foodForecast && (foodForecast.status === "critical" || foodForecast.status === "short")))
		{
			// IT15.1: do not spend the Field wood on speculative mixed/mineral service
			// while permanent food capacity is behind target. Dedicated wood rollover is
			// handled separately and may still build the Storehouse needed to reach owned wood.
			return frame;
		}
		const candidate = this.forecastStorehouseCandidate(gameState, cc, accessIndex);
		if (!candidate)
			return frame;
		const cost = Number(policy.costs && policy.costs.storehouse && policy.costs.storehouse.wood) || 100;
		if ((Number(gameState.getResources().wood) || 0) < cost && !candidate.critical)
			return frame;
		const ids = candidate.records.map(record => record.id);
		const actions = [...(frame.actions || []), {
			type: "BUILD", kind: "storehouse", role: "resource_service", priority: candidate.critical ? 124 : 103,
			builderCount: candidate.workerCount >= 4 ? 4 : 3,
			builderPool: ["wood", "citizenSoldierWood", "stone", "metal"],
			resourceGeneric: "mixed", resourceAnchor: [...candidate.center], resourceSourceIds: ids,
			resourcePlacementSourceIds: ids,
			minimumAverageDistanceGain: candidate.critical ? Number(policy.resourceForecastStorehouseCriticalMinimumGain) || 2 :
				Number(policy.resourceForecastStorehouseMinimumGain) || 4,
			reason: "forecast mixed-resource service value=" + Math.round(candidate.value) + " gain=" +
				(Number.isFinite(candidate.gain) ? candidate.gain.toFixed(1) : "inf")
		}];
		this.lastForecastStorehouseAt = now;
		aiWarn("[EXPERT-SERVICE] build=storehouse resource=mixed value=" + Math.round(candidate.value) +
			" workers=" + candidate.workerCount + " types=" + candidate.resourceTypes + " gain=" +
			(Number.isFinite(candidate.gain) ? candidate.gain.toFixed(1) : "inf") + " critical=" + candidate.critical);
		return { ...frame, actions };
	}

	nearbySafeHuntInfo(gameState, anchor)
	{
		const policy = mergePolicy();
		if (!anchor || !entityPosition(anchor) || !gameState.getResourceSupplies)
			return { "amount": 0, "supplies": [] };
		const accessIndex = getLandAccess(gameState, anchor);
		const pos = anchor.position();
		const r2 = policy.cavalryHuntSearchRadius * policy.cavalryHuntSearchRadius;
		const supplies = [];
		let amount = 0;
		for (const supply of gameState.getResourceSupplies("food").values())
		{
			const supplyPos = entityPosition(supply);
			if (!supplyPos || !hasClass(supply, "Animal") || hasClass(supply, "Domestic") ||
			    !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 ||
			    getLandAccess(gameState, supply) !== accessIndex || SquareVectorDistance(supplyPos, pos) > r2)
				continue;
			const owner = this.HQ.territoryMap.getOwner(supplyPos);
			if (owner !== PlayerID)
				continue;
			supplies.push(supply);
			amount += Math.max(0, Number(supply.resourceSupplyAmount()) || 0);
		}
		supplies.sort((a, b) => SquareVectorDistance(pos, a.position()) - SquareVectorDistance(pos, b.position()) || a.id() - b.id());
		return { amount, supplies };
	}

	huntingCavalryTarget(gameState, cc)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		if (!cc || gameState.getPopulation() < policy.huntingCavalryPopulation)
			return { "target": 1, "amount": 0, "supplies": [] };
		const hunt = this.nearbySafeHuntInfo(gameState, cc);
		// IT14.96: wild-game economics outrank doctrine labels. A rich safe hunt is worth
		// the same two-hunter pulse whether the rolled strategy was P1, P2 or P3.
		const two = policy.huntingCavalryMinimumHuntForTwo;
		const three = policy.huntingCavalryMinimumHuntForThree;
		const target = hunt.amount >= three ? 3 : hunt.amount >= two ? 2 : 1;
		return { ...hunt, target };
	}

	queuedHuntingCavalry(gameState)
	{
		let count = 0;
		for (const queue of Object.values(gameState.ai.queues || {}))
			for (const plan of queue && queue.plans || [])
				if (plan && plan.metadata && plan.metadata.expertDecisionTraining === "hunt_cavalry")
					count += Math.max(1, Number(plan.number) || 1);
		return count;
	}

	trainingRallyTarget(gameState, trainer, generic)
	{
		if (!trainer || !entityPosition(trainer)) return undefined;
		if (generic === "hunt")
		{
			const hunt = this.nearbySafeHuntInfo(gameState, trainer);
			return hunt.supplies.length ? hunt.supplies[0] : undefined;
		}
		const accessIndex = getLandAccess(gameState, trainer);
		const candidates = this.resourceCandidatesInOwnTerritory(gameState, trainer, accessIndex, generic);
		return candidates.length ? candidates[0] : undefined;
	}

	applyHuntingCavalryInfrastructure(gameState, frame, cc)
	{
		// IT14.63: never buy a Stable just to hunt.  Extra hunters are cheap Pursuit
		// cavalry trained from the Civic Centre; Stable construction is reserved for a
		// future/explicit combat-cavalry doctrine that will actually use the building.
		return frame;
	}

	selectHuntingCavalry(gameState, trainer)
	{
		const candidates = this.specialTrainableCandidates(gameState, trainer, (template, type) =>
			template.hasClasses && template.hasClasses(["Cavalry"]) &&
			!template.hasClasses(["Champion"]) && !template.hasClasses(["Hero"]));
		if (!candidates.length)
			return undefined;
		for (const c of candidates)
		{
			c.pursuit = c.template.hasClasses(["Pursuit"]) || String(c.type).toLowerCase().includes("pursuit");
			c.score = c.cost.food + c.cost.wood + 4 * c.cost.stone + 4 * c.cost.metal;
		}
		candidates.sort((a, b) => Number(b.pursuit) - Number(a.pursuit) ||
			a.score - b.score || a.type.localeCompare(b.type));
		return candidates[0];
	}

	trainExpertHuntingCavalry(gameState, cc)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		// IT14.96: hunt cavalry is an ECONOMIC exception, not ordinary military production.
		// Rich safe game around pop ~30 may justify two additional pursuit hunters, then
		// the CC immediately returns to its live civilian growth contract.
		if (!cc || gameState.getPopulation() < policy.huntingCavalryPopulation ||
		    (Number(gameState.ai.elapsedTime) || 0) < (Number(policy.huntingCavalryCCMinimumTime) || 120))
			return false;
		const hunt = this.huntingCavalryTarget(gameState, cc);
		if (hunt.target <= 1)
			return false;

		let existing = 0;
		for (const ent of gameState.getOwnUnits().values())
			if (ent && hasClass(ent, "Cavalry"))
				++existing;
		const queued = this.queuedHuntingCavalry(gameState);
		let need = Math.max(0, hunt.target - existing - queued);
		if (!need)
			return false;

		// Do not steal the CC from a phase reservation. The hunt pulse is deliberately
		// short (at most two additional hunters) and then civilian continuity resumes.
		if (gameState.ai.queues && gameState.ai.queues.majorTech && gameState.ai.queues.majorTech.hasQueuedUnits())
			return false;
		const liveQueue = cc.trainingQueue ? cc.trainingQueue() || [] : [];
		if (liveQueue.some(item => item && item.metadata && item.metadata.expertDecisionTraining === "hunt_cavalry"))
			return false;

		const selected = this.selectHuntingCavalry(gameState, cc);
		if (!selected || !selected.pursuit)
			return false;
		const bank = gameState.getResources();
		const richBatch = need >= 2 && hunt.amount >= (Number(policy.huntingCavalryRichBatchHunt) || 900);
		const foodReserve = richBatch ? (Number(policy.huntingCavalryRichBatchFoodReserve) || 60) :
			(Number(policy.huntingCavalryFoodReserve) || 120);
		const affordableFood = Math.max(0, Math.floor(((Number(bank.food) || 0) - foodReserve) / Math.max(1, selected.cost.food)));
		const affordableWood = selected.cost.wood > 0 ? Math.max(0, Math.floor((Number(bank.wood) || 0) / selected.cost.wood)) : need;
		const affordableStone = selected.cost.stone > 0 ? Math.max(0, Math.floor((Number(bank.stone) || 0) / selected.cost.stone)) : need;
		const affordableMetal = selected.cost.metal > 0 ? Math.max(0, Math.floor((Number(bank.metal) || 0) / selected.cost.metal)) : need;
		let batch = Math.min(2, need, affordableFood, affordableWood, affordableStone, affordableMetal);
		const popCost = Math.max(1, this.unitPopulationCost(gameState, selected.type));
		batch = Math.min(batch, Math.floor(this.operatingPopulationHeadroom(gameState) / popCost));
		if (batch <= 0)
			return false;

		const queueName = "expertHuntCavalry";
		gameState.ai.queueManager.addQueue(queueName, policy.huntingCavalryTrainingPriority);
		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits())
			return false;
		const target = hunt.supplies.length ? hunt.supplies[0] : undefined;
		const plan = new TrainingPlan(gameState, selected.type, {
			"role": Worker.ROLE_WORKER, "base": 0, "plan": -1, "trainer": cc.id(),
			"expertDecisionLayer": true, "expertDecisionTraining": "hunt_cavalry",
			"expertCombatOwner": "hunt", "expertCombatOwnerPlan": -1,
			"expertRallyCommand": "gather", "expertRallyJob": "hunt",
			"expertRallyTarget": target && target.id()
		}, batch, batch);
		if (!plan)
			return false;
		queue.addPlan(plan);
		gameState.ai.queueManager.changePriority(queueName, policy.huntingCavalryTrainingPriority);
		aiWarn("[EXPERT-CAV] queued cc-pursuit-hunter=" + selected.type + " trainer=" + cc.id() +
			" batch=" + batch + " hunt=" + Math.round(hunt.amount) + " target=" + hunt.target + " existing=" + existing);
		return true;
	}

	selectSiegeFinisher(gameState, trainer, preference = "ram")
	{
		if (!trainer || !trainer.trainableEntities)
			return undefined;
		const candidates = [];
		for (const type of trainer.trainableEntities(gameState.getPlayerCiv()) || [])
		{
			if (gameState.isTemplateDisabled(type))
				continue;
			const template = gameState.getTemplate(type);
			if (!template || !template.available(gameState) || !isExpertBuildingSiegeTemplate(template, type))
				continue;
			// IT14.88: Expert does not micro bolt shooters reliably. Keep them player-
			// available, but automatic finishing siege uses direct building wreckers only:
			// rams first and a stone-throwing catapult as the optional second engine.
			const siegeName = String(type).toLowerCase();
			if (siegeName.includes("oxybeles") || siegeName.includes("bolt") || siegeName.includes("ballista"))
				continue;
			const cost = template.cost(trainer);
			const resources = {
				food: Number(cost && cost.food) || 0, wood: Number(cost && cost.wood) || 0,
				stone: Number(cost && cost.stone) || 0, metal: Number(cost && cost.metal) || 0
			};
			const ram = template.hasClasses(["Ram"]) || String(type).toLowerCase().includes("ram");
			const cityRam = ram && (siegeName.includes("ram_city") || siegeName.includes("city_ram") ||
				siegeName.includes("fortified") || template.hasClasses(["City"]));
			const totalCost = resources.food + resources.wood + resources.stone + resources.metal;
			candidates.push({ type, cost: resources, ram, cityRam, totalCost,
				score: (ram ? -10000 : 0) + totalCost });
		}
		// IT15.8.37: in City phase, the fortified/city ram is the primary finisher.
		// The old cost-first ordering silently selected units/athen/siege_ram ahead of
		// units/athen/siege_ram_city, wasting the phase-three investment.
		if (preference === "ram" && gameState.currentPhase && gameState.currentPhase() >= 3)
		{
			const cityRams = candidates.filter(candidate => candidate.cityRam);
			if (cityRams.length)
			{
				cityRams.sort((a, b) => b.totalCost - a.totalCost || a.type.localeCompare(b.type));
				return cityRams[0];
			}
		}
		if (preference === "nonram")
		{
			const nonram = candidates.filter(candidate => !candidate.ram);
			if (nonram.length)
			{
				nonram.sort((a, b) => (a.cost.food + a.cost.wood + a.cost.stone + a.cost.metal) -
					(b.cost.food + b.cost.wood + b.cost.stone + b.cost.metal) || a.type.localeCompare(b.type));
				return nonram[0];
			}
		}
		candidates.sort((a, b) => a.score - b.score || a.type.localeCompare(b.type));
		return candidates[0];
	}

	pruneOrdinaryTrainingForSiege(gameState, queues)
	{
		if (!queues || !queues.citizenSoldier ||
		    !Array.isArray(queues.citizenSoldier.plans))
			return 0;
		let removed = 0;
		while (this.operatingPopulationHeadroom(gameState, false, true) < 0)
		{
			let index = -1;
			for (let i = queues.citizenSoldier.plans.length - 1; i >= 0; --i)
			{
				const plan = queues.citizenSoldier.plans[i];
				if (plan && plan.metadata && plan.metadata.expertDecisionTraining === "soldier" &&
				    !plan.metadata.expertDecisionSpecial)
				{
					index = i;
					break;
				}
			}
			if (index < 0)
				break;
			queues.citizenSoldier.plans.splice(index, 1);
			++removed;
		}
		if (removed)
			aiWarn("[EXPERT-PRODUCTION] siege-preempted ordinaryOrders=" + removed +
				" freePop=" + this.operatingPopulationHeadroom(gameState, true));
		return removed;
	}

	trainExpertSiegeFinisher(gameState, queues, siegeContext)
	{
		if (!siegeContext || !siegeContext.active || typeof gameState.currentPhase !== "function" || gameState.currentPhase() < 2 ||
		    !gameState.ai || !gameState.ai.queueManager)
			return;
		const policy = mergePolicy();
		const desiredSiege = Math.max(2, Number(siegeContext.desiredSiege) || policy.expertFinishingSiegeTarget);
		const status = this.expertBuildingSiegeStatus(gameState);
		let accounted = status.total;
		if (accounted >= desiredSiege)
			return;

		// IT14.62: siege gets its own high-priority queue. Appending a ram behind a long
		// citizen-soldier queue was one reason a broken opponent could survive for minutes.
		const queueName = "expertSiege";
		gameState.ai.queueManager.addQueue(queueName, 1120);
		const siegeQueue = gameState.ai.queues[queueName];
		if (!siegeQueue)
			return;

		for (const arsenal of this.builtByClass(gameState, "Arsenal").sort((a, b) => a.id() - b.id()))
		{
			if (accounted >= desiredSiege)
				break;
			if (this.trainerResearching(arsenal) || this.trainerHasExpertSoldierWork(queues, arsenal))
				continue;
			const selected = this.selectSiegeFinisher(gameState, arsenal,
				siegeContext.p3BoomAllIn && accounted >= 1 ? "nonram" : "ram");
			if (!selected)
				continue;
			const bank = gameState.getResources();
			if (bank.food < selected.cost.food || bank.wood < selected.cost.wood || bank.stone < selected.cost.stone || bank.metal < selected.cost.metal)
				continue;
			if (this.operatingPopulationHeadroom(gameState, true) < this.unitPopulationCost(gameState, selected.type))
				continue;
			const combatOwner = this.expertCombatOwnershipMetadata(gameState, "siege-reserve");
			const plan = new TrainingPlan(gameState, selected.type, {
				"plan": combatOwner.plan, "trainer": arsenal.id(), "expertDecisionLayer": true,
				"expertDecisionTraining": "siege", "expertDecisionMilitary": true,
				"expertCombatOwner": combatOwner.expertCombatOwner, "expertCombatOwnerPlan": combatOwner.expertCombatOwnerPlan
			}, 1, 1);
			if (!plan)
				continue;
			siegeQueue.addPlan(plan);
			gameState.ai.queueManager.changePriority(queueName, 1120);
			++accounted;
			aiWarn("[EXPERT-SIEGE] queued siege=" + selected.type + " trainer=" + arsenal.id() + " owner=" + combatOwner.expertCombatOwner + " enemyPop=" + siegeContext.enemyPopulation +
				" mode=" + (siegeContext.finishing ? "finish" : siegeContext.p2KillSwitch ? "p2-kill" : siegeContext.brokenTown ? "broken-p2" : "p3-push"));
		}
	}


	lowestEnemyPopulation(gameState)
	{
		let best = Infinity;
		if (!gameState.sharedScript || !gameState.sharedScript.playersData)
			return best;
		for (let i = 1; i < gameState.sharedScript.playersData.length; ++i)
		{
			if (!gameState.isPlayerEnemy(i))
				continue;
			const data = gameState.sharedScript.playersData[i];
			if (!data || data.state === "defeated")
				continue;
			best = Math.min(best, Math.max(0, Number(data.popCount) || 0));
		}
		return best;
	}


	applyFarmHubRetryCooldown(gameState, frame)
	{
		const policy = mergePolicy();
		const fields = this.builtByClass(gameState, "Field").length;
		if (fields < policy.farmHubRetryMinimumFields)
			return frame;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const lastFailure = Number(this.placementFailureAt["farmstead:farm_hub"] || -99999);
		if (now - lastFailure >= policy.farmHubRetryCooldownSeconds)
			return frame;
		const food = frame && frame.state && frame.state.food || {};
		const delivered = Number(food.measuredFoodIncomeRate) || Number(food.naturalIncomeRate) + Number(food.farmIncomeRate) || 0;
		const burn = Number(food.twoBarracksFoodBurnRate) || 0;
		const bank = Number(gameState.getResources().food) || 0;
		if (delivered < burn * policy.farmHubRetryFoodRateFraction && bank < policy.farmHubRetryFoodBank)
			return frame;
		let removed = 0;
		const actions = (frame.actions || []).filter(action =>
		{
			if (!action || action.kind !== "farmstead" || action.role !== "farm_hub")
				return true;
			++removed;
			return false;
		});
		if (removed && now - this.lastFarmHubCooldownDiag >= 20)
		{
			this.lastFarmHubCooldownDiag = now;
			aiWarn("[EXPERT-FARM] cooldown optional farm-hub retry fields=" + fields +
				" delivered=" + delivered.toFixed(1) + " burn=" + burn.toFixed(1) + " bank=" + Math.round(bank));
		}
		return removed ? { ...frame, actions } : frame;
	}

	researchExpertHousingCapacityTech(gameState)
	{
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() < 2 ||
		    !gameState.ai || !gameState.ai.queueManager)
			return false;
		const policy = mergePolicy();
		const techName = "pop_house_01";
		if (gameState.isResearched && gameState.isResearched(techName))
			return true;
		if (gameState.isResearching && gameState.isResearching(techName))
			return true;

		const houses = this.builtByClass(gameState, "House").length;
		const houseFoundations = this.foundationsByClass(gameState, "House").length;
		const committedHouses = houses + houseFoundations;
		const free = Math.max(0, (Number(gameState.getPopulationLimit()) || 0) - (Number(gameState.getPopulation()) || 0));
		const failures = Math.max(Number(this.placementFailureCounts["house:primary"] || 0),
			...Object.entries(this.placementFailureCounts || {}).filter(([key]) => key.startsWith("house:")).map(([, value]) => Number(value) || 0), 0);
		const strongAt = Math.max(1, Number(policy.houseCapacityTechStrongHouseCount) || 12);
		const mandatoryAt = Math.max(strongAt, Number(policy.houseCapacityTechMandatoryHouseCount) || 13);
		const crowdedFallback = free <= (Number(policy.houseEmergencyTechFreePopulation) || 6) &&
			houses >= (Number(policy.houseEmergencyTechMinimumHouses) || 6) &&
			failures >= (Number(policy.houseEmergencyTechPlacementFailures) || 2);
		if (committedHouses < strongAt && !crowdedFallback)
			return false;

		const available = new Map(gameState.findAvailableTech() || []);
		if (!available.has(techName) || !(gameState.hasResearchers && gameState.hasResearchers(techName, true)))
			return false;
		const plan = new ResearchPlan(gameState, techName, false);
		if (!plan)
			return false;
		const cost = plan.getCost();
		const res = gameState.getResources();
		const affordable = ["food", "wood", "stone", "metal"].every(r =>
			(Number(res[r]) || 0) >= (Number(cost[r]) || 0));
		const mandatory = committedHouses >= mandatoryAt;
		const strong = committedHouses >= strongAt && (affordable || free <= (Number(policy.houseCapacityTechStrongFreePopulation) || 18));
		if (!mandatory && !strong && !crowdedFallback)
			return false;

		const queueName = "expertHousingTech";
		const priority = mandatory ? (Number(policy.houseCapacityTechMandatoryPriority) || 1125) :
			strong ? (Number(policy.houseCapacityTechStrongPriority) || 1040) : 1030;
		gameState.ai.queueManager.addQueue(queueName, priority);
		const queue = gameState.ai.queues[queueName];
		if (!queue)
			return false;
		if (queue.hasQueuedUnits())
		{
			gameState.ai.queueManager.changePriority(queueName, priority);
			return true;
		}

		// At house #13 this is a real housing commitment, not an affordability hint.
		// QueueManager will reserve the 300W/100S tech ahead of house #14 rather than
		// allowing ordinary construction to consume the same resources.
		plan.metadata = { "expertDecisionLayer": true, "expertHousingCapacity": true,
			"expertHousingMandatory": mandatory, "houseCount": houses };
		queue.addPlan(plan);
		gameState.ai.queueManager.changePriority(queueName, priority);
		aiWarn("[EXPERT-HOUSING] queued=" + techName + " mode=" + (mandatory ? "mandatory-13" : strong ? "strong-12" : "crowded-fallback") +
			" free=" + free + " houses=" + houses + " cost=" + Math.round(cost.food || 0) + "/" +
			Math.round(cost.wood || 0) + "/" + Math.round(cost.stone || 0) + "/" + Math.round(cost.metal || 0));
		return true;
	}

	shouldSuppressNormalHouseConstruction(gameState)
	{
		if (!gameState || !gameState.currentPhase)
			return false;
		const policy = mergePolicy();
		const houses = this.builtByClass(gameState, "House").length;
		const houseFoundations = this.foundationsByClass(gameState, "House").length;
		const committedHouses = houses + houseFoundations;
		const strongAt = Math.max(1, Number(policy.houseCapacityTechStrongHouseCount) || 12);
		const mandatoryAt = Math.max(strongAt, Number(policy.houseCapacityTechMandatoryHouseCount) || 13);
		const phase = Number(gameState.currentPhase()) || 1;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const techDoctrine = doctrine && (doctrine.id === "p2_tech_push" || doctrine.id === "p3_boom_all_in");
		// IT15.6: a tech/boom line may reserve the 13-house breakpoint before Town.
		// 160 cap is enough to reach the phase/tech; houses 14-15 are reserved for a true
		// P1 all-in or emergency where the housing tech cannot arrive in time.
		if (phase < 2)
			return !!(techDoctrine && committedHouses >= mandatoryAt);
		if (committedHouses < strongAt)
			return false;
		const techName = "pop_house_01";
		const researched = gameState.isResearched && gameState.isResearched(techName);
		const researching = gameState.isResearching && gameState.isResearching(techName);
		const techQueue = gameState.ai && gameState.ai.queues && gameState.ai.queues.expertHousingTech;
		const queued = !!(techQueue && techQueue.hasQueuedUnits && techQueue.hasQueuedUnits());
		// IT14.71: once Home Garden is actually committed at house #12, stop queuing
		// another house behind it. At house #13 suppression is unconditional whenever
		// the tech remains available/researchable.
		if (committedHouses >= strongAt && (researched || researching || queued))
			return true;
		if (committedHouses < mandatoryAt)
			return false;
		const available = new Map(gameState.findAvailableTech() || []);
		return available.has(techName) && !!(gameState.hasResearchers && gameState.hasResearchers(techName, true));
	}

	applyHousingCapacityHouseRule(gameState, frame)
	{
		if (!this.shouldSuppressNormalHouseConstruction(gameState))
			return frame;
		const houses = this.builtByClass(gameState, "House").length;
		let removed = 0;
		const actions = (frame.actions || []).filter(action =>
		{
			if (!action || action.kind !== "house" || (action.type !== "BUILD" && action.type !== "RESERVE"))
				return true;
			++removed;
			return false;
		});
		const queue = gameState.ai && gameState.ai.queues && gameState.ai.queues.house;
		if (queue && Array.isArray(queue.plans))
		{
			const before = queue.plans.length;
			// The house queue contains house construction only. Expert owns the economy in
			// this mode, so remove Petra-origin plans too; otherwise a generic house #14 can
			// survive behind the Home Garden commitment.
			queue.plans = [];
			removed += before;
		}
		if (removed && gameState.ai.elapsedTime - (Number(this.lastHousingSuppressDiag) || -99999) >= 10)
		{
			this.lastHousingSuppressDiag = gameState.ai.elapsedTime;
			aiWarn("[EXPERT-HOUSING] suppress-normal-house houses=" + houses + " removed=" + removed + " tech=pop_house_01");
		}
		return removed ? { ...frame, actions } : frame;
	}

	athenianGymnasiumProductionPlan(gameState, gymTemplate)
	{
		if (!gymTemplate || !gymTemplate.trainableEntities)
			return undefined;
		let types = [];
		try { types = gymTemplate.trainableEntities(gameState.getPlayerCiv()) || []; }
		catch (e) { return undefined; }
		const candidates = [];
		for (const type of types)
		{
			if (gameState.isTemplateDisabled(type))
				continue;
			const template = gameState.getTemplate(type);
			if (!template || !template.available(gameState) || !template.hasClasses(["Champion+Infantry"]))
				continue;
			const cost = template.cost();
			const role = template.hasClasses(["Melee", "Spearman"]) || template.hasClasses(["Hoplite"]) ? "hoplite" :
				template.hasClasses(["Javelineer"]) ? "javelineer" :
				template.hasClasses(["Crossbowman"]) || String(type).includes("crossbow") ? "gastraphetes" : "other";
			candidates.push({ type, role, cost: { food: Number(cost && cost.food) || 0, wood: Number(cost && cost.wood) || 0,
				stone: Number(cost && cost.stone) || 0, metal: Number(cost && cost.metal) || 0 } });
		}
		if (!candidates.length)
			return undefined;
		const rolePriority = { hoplite: 0, javelineer: 1, gastraphetes: 2, other: 3 };
		candidates.sort((a, b) => (rolePriority[a.role] ?? 3) - (rolePriority[b.role] ?? 3));
		const res = gameState.getResources();
		const affordable = candidates.find(candidate => ["food", "wood", "stone", "metal"].every(r =>
			(Number(res[r]) || 0) >= (Number(candidate.cost[r]) || 0)));
		return affordable || candidates[0];
	}

	applyAthenianSpecialInfrastructure(gameState, frame)
	{
		if (gameState.getPlayerCiv() !== "athen" || !gameState.currentPhase)
			return frame;
		const phase = gameState.currentPhase();
		if (phase < 2)
			return frame;
		const policy = mergePolicy();
		const enemyPop = this.lowestEnemyPopulation(gameState);
		// When the opponent is already in finishing range, spend on the kill rather than
		// adding long-payback special infrastructure.
		if (Number.isFinite(enemyPop) && enemyPop <= policy.expertFinishingEnemyPopulation)
			return frame;
		const actions = [...(frame.actions || [])];
		const hasAction = kind => actions.some(action => action && action.kind === kind &&
			(action.type === "BUILD" || action.type === "MAINTAIN_CONSTRUCTION"));
		const pop = Number(gameState.getPopulation()) || 0;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const doctrine = this.ensureStrategicDoctrine(gameState);

		const gymType = gameState.applyCiv("structures/{civ}/gymnasium");
		const gymTemplate = gameState.getTemplate(gymType);
		const gymMinTime = doctrine.id === "p2_tech_push" ?
			policy.athensGymnasiumMinimumTime : policy.athensGymnasiumRushMinimumTime;
		const gymFailureKey = "gymnasium:athens_p2_champions";
		const gymFailures = Number(this.placementFailureCounts[gymFailureKey] || 0);
		const gymFailureAt = Number(this.placementFailureAt[gymFailureKey] || -99999);
		const gymPlacementCooling = gymFailures >= (Number(policy.athensGymnasiumPlacementFailureLimit) || 3) &&
			now - gymFailureAt < (Number(policy.athensGymnasiumRetryCooldownSeconds) || 120);
		const gymProduction = this.athenianGymnasiumProductionPlan(gameState, gymTemplate);
		const gymReady = phase >= 2 && now >= gymMinTime &&
			pop >= policy.athensGymnasiumMinimumPopulation &&
			this.builtByClass(gameState, "Barracks").length >= 2 &&
			this.builtByClass(gameState, "Forge").length >= 1 &&
			this.builtByClass(gameState, "Temple").length >= 1 &&
			!!gymProduction && !gymPlacementCooling;
		if (gymTemplate && gymReady && !hasAction("gymnasium") &&
		    this.specialStructurePipeline(gameState, "gymnasium") === 0 &&
		    this.HQ.canBuild && this.HQ.canBuild(gameState, gymType) &&
		    this.specialBuildingAffordable(gameState, gymType, {
			    // Keep enough bank to actually train the first preferred champion after
			    // paying for the Gymnasium; otherwise the building would be decorative.
			    food: policy.athensGymnasiumFoodReserve + (Number(gymProduction.cost.food) || 0),
			    wood: policy.athensGymnasiumWoodReserve + (Number(gymProduction.cost.wood) || 0),
			    stone: Number(gymProduction.cost.stone) || 0,
			    metal: policy.athensGymnasiumMetalReserve + (Number(gymProduction.cost.metal) || 0)
		    }))
		{
			actions.push({
				type: "BUILD", kind: "gymnasium", role: "athens_p2_champions", priority: 94,
				builderCount: 4,
				builderPool: ["citizenSoldierWood", "wood", "food_overflow_wood", "farm", "food_owned", "food", "stone", "metal"],
				reason: "Athens Town-phase champion production after the timing army is established"
			});
			if (now - this.lastAthenianSpecialBuildDiag >= 15)
			{
				this.lastAthenianSpecialBuildDiag = now;
				aiWarn("[EXPERT-ATHENS] build=gymnasium phase=" + phase + " pop=" + pop +
					" strategy=" + doctrine.id + " firstChampion=" + gymProduction.type + " role=" + gymProduction.role);
			}
		}

		const pryType = gameState.applyCiv("structures/{civ}/prytaneion");
		const pryTemplate = gameState.getTemplate(pryType);
		const p3PrytaneionRequired = doctrine.id === "p3_boom_all_in";
		const pryReserve = p3PrytaneionRequired ? { food: 75, wood: 75, metal: 25 } : {
			food: policy.athensPrytaneionFoodReserve,
			wood: policy.athensPrytaneionWoodReserve,
			metal: policy.athensPrytaneionMetalReserve
		};
		if (phase >= 3 && pop >= 120 && pryTemplate && !hasAction("prytaneion") &&
		    this.specialStructurePipeline(gameState, "prytaneion") === 0 &&
		    this.HQ.canBuild && this.HQ.canBuild(gameState, pryType) &&
		    this.specialBuildingAffordable(gameState, pryType, pryReserve))
		{
			actions.push({
				type: "BUILD", kind: "prytaneion", role: "athens_p3_heroes", priority: p3PrytaneionRequired ? 114 : 96,
				builderCount: p3PrytaneionRequired ? 6 : 4,
				builderPool: ["citizenSoldierWood", "wood", "food_overflow_wood", "farm", "food_owned", "food", "stone", "metal"],
				reason: p3PrytaneionRequired ? "P3 Boom mandatory Iphicrates command infrastructure" : "Athens City-phase hero/command infrastructure"
			});
			if (now - this.lastAthenianSpecialBuildDiag >= 15)
			{
				this.lastAthenianSpecialBuildDiag = now;
				aiWarn("[EXPERT-ATHENS] build=prytaneion phase=3 pop=" + pop);
			}
		}
		return { ...frame, actions };
	}

	specialTrainableCandidates(gameState, trainer, predicate)
	{
		const out = [];
		if (!trainer || !trainer.trainableEntities)
			return out;
		for (const type of trainer.trainableEntities(gameState.getPlayerCiv()) || [])
		{
			if (gameState.isTemplateDisabled(type))
				continue;
			const template = gameState.getTemplate(type);
			if (!template || !template.available(gameState) || !predicate(template, type))
				continue;
			const cost = template.cost(trainer);
			out.push({
				type, template,
				cost: {
					food: Number(cost && cost.food) || 0,
					wood: Number(cost && cost.wood) || 0,
					stone: Number(cost && cost.stone) || 0,
					metal: Number(cost && cost.metal) || 0
				}
			});
		}
		return out;
	}

	hasQueuedHero(gameState)
	{
		for (const queue of Object.values(gameState.ai.queues || {}))
		{
			if (!queue || !Array.isArray(queue.plans))
				continue;
			for (const plan of queue.plans)
			{
				if (!plan || !plan.type)
					continue;
				const template = gameState.getTemplate(plan.type);
				if (template && template.hasClasses && template.hasClasses(["Hero"]))
					return true;
			}
		}
		return false;
	}

	setExpertProductionReserves(gameState, siegeContext, siegeStatus, finishing, defenseState)
	{
		// Only missing engines reserve space. Live and planned engines already
		// count against population and never require a second replacement pocket.
		const missing = Math.max(0, 2 - siegeStatus.total);
		const strategicPopulationReserve = missing * Math.max(1, Number(mergePolicy().expertSiegePopulationReserve) || 4);
		const boom = this.isP3BoomDoctrine(gameState) && gameState.currentPhase() >= 2 &&
			!finishing.active && this.effectiveOperatingPopulationCap(gameState) >= 120;
		this.expertStrategicPopulationReserve = strategicPopulationReserve;
		this.expertChampionReserve = boom && gameState.getPlayerCiv() === "athen" &&
			(gameState.currentPhase() === 2 || this.builtByClass(gameState, "Gymnasium").length) &&
			!(defenseState && defenseState.active) ? this.missingChampionSlots(gameState) : 0;
		return strategicPopulationReserve;
	}

	missingChampionSlots(gameState)
	{
		const target = mergePolicy().athensChampionStarterTarget;
		let count = 0;
		const account = (type, n) => {
			const t = type && gameState.getTemplate(type);
			if (t && t.hasClasses && t.hasClasses(["Champion+Infantry"]))
				count += Math.max(1, Number(n) || 1);
		};
		for (const e of gameState.getOwnUnits().values())
			if (hasClass(e, "Champion") && hasClass(e, "Infantry"))
				++count;
		for (const q of Object.values(gameState.ai.queues))
			for (const plan of q.plans || [])
				if (plan.category === "unit")
					account(plan.type, plan.number);
		for (const trainer of gameState.getOwnTrainingFacilities().values())
			for (const item of trainer.trainingQueue() || [])
				account(item.unitTemplate, item.count);
		return Math.max(0, target - count);
	}

	researchAtProductionCap(gameState, queues)
	{
		if (gameState.currentPhase() < 2 || gameState.getPopulation() <
		    Math.min(gameState.getPopulationLimit(), this.effectiveOperatingPopulationCap(gameState)))
			return;
		const now = gameState.ai.elapsedTime;
		if (now < (this.nextCapReview || 0))
			return;
		this.nextCapReview = now + 10;
		const pending = new Set();
		for (const q of Object.values(queues))
			for (const plan of q.plans || [])
				if (plan.category === "technology")
					pending.add(plan.type);
		const bank = gameState.getResources();
		const lane = "expertCapResearch";
		if (queues[lane] && queues[lane].hasQueuedUnits())
			return;
		// The normal planners have first choice. Use idle trainers for remaining
		// straightforward upgrades only. Never force phase changes or tradeoffs.
		for (const [name, tech] of gameState.findAvailableTech() || [])
		{
			if (!name || pending.has(name) || gameState.isResearched(name) || gameState.isResearching(name) ||
			    !/^(?:siege_(?:cost_time|pack_unpack|health|attack|bolt_accuracy)|heal_(?:rate|range)|javelineer_range|soldier_resistance_(?:melee|ranged)_\d+)$/.test(name))
				continue;
			const cost = tech && tech._template && tech._template.cost;
			if (!cost || ["food","wood","stone","metal"].some(r =>
			    (Number(bank[r]) || 0) < (Number(cost[r]) || 0) + (r === "food" ? 250 : r === "wood" ? 100 : 0)))
				continue;
			const researchers = gameState.findResearchers(name, false);
			if (!researchers || ![...researchers.values()].some(e =>
			    e.trainingQueue && !(e.trainingQueue() || []).length))
				continue;
			const plan = new ResearchPlan(gameState, name, false);
			if (!plan || plan.category !== "technology")
				continue;
			plan.metadata = { expertDecisionLayer: true, expertCapResearch: true };
			gameState.ai.queueManager.addQueue(lane, 740);
			queues[lane].addPlan(plan);
			aiWarn("[EXPERT-CAP] research=" + name);
			return;
		}
	}

	updateExpertCapState(gameState, queues)
	{
		const max = this.effectiveOperatingPopulationCap(gameState);
		const pop = gameState.getPopulation();
		const now = gameState.ai.elapsedTime;
		// Count continuous City time without room for even one engine.
		// A temporary housing shortage below the operating cap cannot trigger a sortie.
		if (gameState.currentPhase() < 3 || !this.isP3BoomDoctrine(gameState) ||
		    max - pop >= mergePolicy().expertSiegePopulationReserve || this.expertBuildingSiegeStatus(gameState).total)
			this.expertFullSince = undefined;
		else if (!Number.isFinite(this.expertFullSince))
			this.expertFullSince = now;

		if (pop < Math.min(max, gameState.getPopulationLimit()))
			return;
		// Drop unstarted population-consuming orders only. Keep zero-pop heroes,
		// siege and specialist plans. Production will be recalculated on the next vacancy.
		for (const queue of Object.values(queues))
			if (queue && queue.plans)
				queue.plans = queue.plans.filter(p => p.category !== "unit" ||
					!p.metadata || !["soldier", "civilian", "hunt_cavalry"].includes(p.metadata.expertDecisionTraining) ||
					!this.unitPopulationCost(gameState, p.type));
		// A transient housing shortage should not destroy paid work. At the hard
		// cap a blocked batch can otherwise keep the researcher busy indefinitely.
		if (pop >= gameState.getPopulationMax())
			for (const trainer of gameState.getOwnTrainingFacilities().values())
				this.clearBlockedExpertBatch(gameState, trainer);
	}

	clearBlockedExpertBatch(gameState, trainer)
	{
		if (!trainer || !trainer.trainingQueue || !trainer.stopProduction ||
		    gameState.getPopulation() < gameState.getPopulationMax())
			return;
		for (const item of trainer.trainingQueue() || [])
		{
			const meta = item.metadata;
			if (!item.unitTemplate || item.id === undefined || !meta || meta.garrisonType ||
			    !["soldier", "civilian", "hunt_cavalry"].includes(meta.expertDecisionTraining) ||
			    !this.unitPopulationCost(gameState, item.unitTemplate))
				continue;
			trainer.stopProduction(item.id);
			aiWarn("[EXPERT-CAP] released trainer=" + trainer.id() + " type=" + item.unitTemplate);
		}
	}

	canBreakSiegeLock(gameState, siege, army, plan)
	{
		if (!Number.isFinite(this.expertFullSince) || gameState.ai.elapsedTime - this.expertFullSince < 50 ||
		    siege.total || army < 80 || gameState.currentPhase() < 3 ||
		    this.expertDefenseState && this.expertDefenseState.active ||
		    this.effectiveOperatingPopulationCap(gameState) - gameState.getPopulation() >= mergePolicy().expertSiegePopulationReserve)
			return false;
		const enemy = plan ? plan.targetPlayer : this.expertCombatTargetPlayer(gameState);
		const data = gameState.sharedScript.playersData[enemy];
		if (!data || data.state === "defeated" || !gameState.isPlayerEnemy(enemy) ||
		    !(data.popCount > 0 && data.popCount <= gameState.getPopulation() * 0.75))
			return false;
		const cc = this.findCC(gameState);
		const origin = cc && entityPosition(cc);
		if (!origin)
			return false;
		const access = getLandAccess(gameState, cc);
		const structures = [...gameState.getEnemyStructures(enemy).values()].filter(e =>
			entityPosition(e) && getLandAccess(gameState, e) === access);
		const forts = structures.filter(e => hasClass(e, "CivCentre") || hasClass(e, "Tower") ||
			hasClass(e, "Fortress") || e.hasDefensiveFire && e.hasDefensiveFire());
		let best, distance = Infinity;
		for (const e of structures)
		{
			if (!(hasClass(e, "Storehouse") || hasClass(e, "Farmstead") || hasClass(e, "Market") ||
			      hasClass(e, "Barracks") || hasClass(e, "House")) ||
			    forts.some(f => SquareVectorDistance(entityPosition(f), entityPosition(e)) < 75 * 75))
				continue;
			const d = SquareVectorDistance(origin, entityPosition(e));
			if (d < distance)
			{
				distance = d;
				best = e;
			}
		}
		// If all targets are fortified, fall back to the reachable CC.
		// Normal attack-move and capture logic still own the actual engagement.
		if (!best)
			best = structures.find(e => hasClass(e, "CivCentre"));
		if (!best)
			return false;
		if (plan)
		{
			const near = this.HQ.attackManager.expertRushLocalBalance(gameState, plan, 115, undefined, true);
			if (near.enemyCombat >= 15 && near.enemyPower > near.ownPower * 1.1)
				return false;
			plan.target = best;
			plan.targetPos = entityPosition(best);
		}
		return true;
	}

	restoreExpertCCRally(gameState, cc, startingBatch)
	{
		const temporary = cc.getMetadata(PlayerID, "expertPassThroughRally");
		const queue = cc.trainingQueue ? cc.trainingQueue() || [] : [];
		const meta = queue[0] ? queue[0].metadata : startingBatch;
		const opening = gameState.ai.elapsedTime < 45 && gameState.getPopulation() < 12;
		if (meta && meta.garrisonType)
		{
			if (temporary)
				cc.setRallyPoint(cc, "garrison");
			cc.setMetadata(PlayerID, "expertPassThroughRally", undefined);
			return;
		}
		const job = meta && meta.expertRallyCommand === "gather" ? meta.expertRallyJob :
			opening && (!queue.length || meta && meta.expertDecisionCivilian) ? "wood" : undefined;
		const previous = cc.getMetadata(PlayerID, "expertRallyActiveTarget");
		if (!job && !temporary && previous !== undefined && !queue.length)
		{
			cc.unsetRallyPoint();
			cc.setMetadata(PlayerID, "expertRallyActiveTarget", undefined);
			return;
		}
		if (job && (temporary || (startingBatch && !queue.length) || previous === undefined || !gameState.getEntityById(previous)))
		{
			const target = this.trainingRallyTarget(gameState, cc, job);
			if (target && entityPosition(target))
			{
				cc.setRallyPoint(target, "gather");
				cc.setMetadata(PlayerID, "expertRallyActiveTarget", target.id());
				cc.setMetadata(PlayerID, "expertPassThroughRally", undefined);
				aiWarn("[EXPERT-RALLY] cc=" + cc.id() + " job=" + job + " target=" + target.id());
				return;
			}
		}
		if (temporary)
		{
			cc.unsetRallyPoint();
			cc.setMetadata(PlayerID, "expertPassThroughRally", undefined);
			cc.setMetadata(PlayerID, "expertRallyActiveTarget", undefined);
		}
	}

	unitPopulationCost(gameState, type)
	{
		let template;
		try { template = gameState.getTemplate(type); } catch (e) { template = undefined; }
		if (template && template.hasClasses && template.hasClasses(["Hero"]))
			return 0;
		const raw = template && template._template && template._template.Cost ? Number(template._template.Cost.Population) : NaN;
		return Number.isFinite(raw) && raw >= 0 ? raw : 1;
	}

	expertQueuedPlanPopulation(gameState)
	{
		let population = 0;
		for (const queue of Object.values(gameState.ai && gameState.ai.queues || {}))
		{
			if (!queue || !Array.isArray(queue.plans))
				continue;
			for (const plan of queue.plans)
			{
				if (!plan || plan.category !== "unit" || !plan.type)
					continue;
				population += Math.max(0, Number(plan.number) || 0) * this.unitPopulationCost(gameState, plan.type);
			}
		}
		return population;
	}

	effectiveOperatingPopulationCap(gameState)
	{
		return Math.max(1, Number(gameState.getPopulationMax()) || 200);
	}

	operatingPopulationHeadroom(gameState, ignoreStrategicReserve = false, signed = false, champion = false)
	{
		const accounted = Math.max(0, Number(this.HQ.getAccountedPopulation(gameState)) || 0);
		const queuedPlans = this.expertQueuedPlanPopulation(gameState);
		const operating = this.effectiveOperatingPopulationCap(gameState);
		const housing = Math.max(0, Number(gameState.getPopulationLimit()) || 0);
		const reserve = ignoreStrategicReserve ? 0 : Math.max(0, Number(this.expertStrategicPopulationReserve) || 0);
		const elite = ignoreStrategicReserve || champion ? 0 : this.expertChampionReserve || 0;
		const free = Math.min(operating - reserve - elite, housing) - accounted - queuedPlans;
		return signed ? free : Math.max(0, free);
	}

	expertBuildingSiegeStatus(gameState)
	{
		let existing = 0, queued = 0, training = 0;
		for (const ent of gameState.getOwnUnits().values())
			if (isExpertBuildingSiegeEntity(ent))
				++existing;
		for (const queue of Object.values(gameState.ai.queues || {}))
			for (const plan of queue && queue.plans || [])
				if (plan && plan.category === "unit" && plan.template && isExpertBuildingSiegeTemplate(plan.template, plan.type))
					queued += Math.max(1, Number(plan.number) || 1);
		// Once a TrainingPlan starts it leaves the Petra queue but the unit does not yet
		// exist. Count live trainer items too or a second Arsenal can over-order siege.
		if (gameState.getOwnTrainingFacilities)
			for (const trainer of gameState.getOwnTrainingFacilities().values())
				for (const item of trainer.trainingQueue ? trainer.trainingQueue() || [] : [])
				{
					if (!item || !item.unitTemplate)
						continue;
					const template = gameState.getTemplate(item.unitTemplate);
					if (isExpertBuildingSiegeTemplate(template, item.unitTemplate))
						training += Math.max(1, Number(item.count) || 1);
				}
		return { existing, queued, training, total: existing + queued + training };
	}

	queueAthenianSpecialUnit(gameState, queues, trainer, selected, label, reserve = {})
	{
		if (!selected || !trainer || !queues || !queues.citizenSoldier ||
		    (trainer.trainingQueue?.() || []).some(item => item.technologyTemplate || item.techTemplate || item.technology) ||
		    this.trainerHasExpertSoldierWork(queues, trainer))
			return false;
		const bank = gameState.getResources();
		for (const resource of ["food", "wood", "stone", "metal"])
			if ((Number(bank[resource]) || 0) < (Number(selected.cost[resource]) || 0) + (Number(reserve[resource]) || 0))
				return false;
		const unitPop = this.unitPopulationCost(gameState, selected.type);
		// Count overbooked slots too. Only displace unstarted standby infantry
		// when doing so makes the entire champion fit. Never cancel engine work.
		const elite = label.startsWith("gymnasium-elite-");
		let free = this.operatingPopulationHeadroom(gameState, false, elite, elite);
		const plans = queues.citizenSoldier.plans;
		const displaced = [];
		if (elite && free < unitPop)
			for (let i = 0; i < plans.length && free < unitPop; ++i)
			{
				const old = plans[i];
				const meta = old && old.metadata;
				if (!meta || old.category !== "unit" || meta.expertDecisionTraining !== "soldier" ||
				    !meta.expertDecisionStandby || meta.expertDecisionSpecial || !old.type)
					continue;
				free += (Number(old.number) || 0) * this.unitPopulationCost(gameState, old.type);
				displaced.push(i);
			}
		if (free < unitPop)
			return false;
		const localRefill = label === "combat-refill" && selected.template?.hasClasses(["CitizenSoldier"]) &&
			this.expertCombatTrainingOwner(gameState)?.isStarted?.();
		const combatOwner = localRefill ?
			{ plan: -1, expertCombatOwner: "reserve", expertCombatOwnerPlan: -1 } :
			this.expertCombatOwnershipMetadata(gameState, "premium-reserve");
		const plan = new TrainingPlan(gameState, selected.type, {
			"role": localRefill ? Worker.ROLE_WORKER : Worker.ROLE_ATTACK, "base": 0, "plan": combatOwner.plan, "trainer": trainer.id(),
			"expertDecisionLayer": true, "expertDecisionTraining": "special",
			"expertDecisionMilitary": true, "expertDecisionSpecial": label,
			"expertCombatOwner": combatOwner.expertCombatOwner, "expertCombatOwnerPlan": combatOwner.expertCombatOwnerPlan
		}, 1, 1);
		if (!plan)
			return false;
		for (const index of displaced.reverse())
			plans.splice(index, 1);
		queues.citizenSoldier.addPlan(plan);
		if (!unitPop && label.includes("hero") && plans.length > 1 && plans[plans.length - 1] === plan)
			plans.unshift(plans.pop());
		if (elite)
			this.expertChampionReserve = Math.max(0, (this.expertChampionReserve || 0) - 1);
		gameState.ai.queueManager.changePriority("citizenSoldier",
			Math.max(this.HQ.Config.priorities.citizenSoldier || 1, label.includes("hero") ? 975 : 955));
		aiWarn("[EXPERT-ATHENS] queued " + label + "=" + selected.type + " trainer=" + trainer.id() +
			" owner=" + combatOwner.expertCombatOwner);
		return true;
	}

	expertHealerSupportStatus(gameState)
	{
		let existing = 0, queued = 0, training = 0;
		for (const ent of gameState.getOwnUnits().values())
			if (ent && hasClass(ent, "Healer"))
				++existing;
		for (const queue of Object.values(gameState.ai && gameState.ai.queues || {}))
			for (const plan of queue && queue.plans || [])
			{
				if (!plan || !plan.type)
					continue;
				const template = gameState.getTemplate(plan.type);
				if (template && template.hasClasses && template.hasClasses(["Healer"]))
					queued += Math.max(1, Number(plan.number) || 1);
			}
		if (gameState.getOwnTrainingFacilities)
			for (const trainer of gameState.getOwnTrainingFacilities().values())
				for (const item of trainer.trainingQueue ? trainer.trainingQueue() || [] : [])
				{
					if (!item || !item.unitTemplate)
						continue;
					const template = gameState.getTemplate(item.unitTemplate);
					if (template && template.hasClasses && template.hasClasses(["Healer"]))
						training += Math.max(1, Number(item.count) || 1);
				}
		return { existing, queued, training, total: existing + queued + training };
	}

	trainExpertHealerDetachment(gameState, queues)
	{
		if (!gameState || !gameState.currentPhase || gameState.currentPhase() < 2 ||
		    !gameState.ai || !gameState.ai.queueManager)
			return false;
		const policy = mergePolicy();
		const phase = gameState.currentPhase();
		const target = Math.max(0, phase >= 3 ? Number(policy.expertHealerP3Target) || 3 : Number(policy.expertHealerP2Target) || 2);
		if (!target || gameState.getPopulation() < (Number(policy.expertHealerMinimumPopulation) || 75))
			return false;
		const status = this.expertHealerSupportStatus(gameState);
		if (status.total >= target)
			return false;
		const enemyPop = this.lowestEnemyPopulation(gameState);
		if (Number.isFinite(enemyPop) && enemyPop <= (Number(policy.expertFinishingEnemyPopulation) || 28))
			return false;
		const manager = this.HQ && this.HQ.attackManager;
		const activeAttack = this.expertCombatPlans(true).some(plan => plan && plan.unitCollection && plan.unitCollection.hasEntities && plan.unitCollection.hasEntities());
		const reserve = manager && manager.expertReserveCombatCount ? manager.expertReserveCombatCount(gameState) : 0;
		if (!activeAttack && reserve < (Number(policy.expertHealerMinimumCombatReserve) || 28))
			return false;

		const queueName = "expertHealerSupport";
		gameState.ai.queueManager.addQueue(queueName, 900);
		const queue = gameState.ai.queues[queueName];
		if (!queue || queue.hasQueuedUnits && queue.hasQueuedUnits())
			return false;
		const trainerAlreadyQueued = id => Object.values(gameState.ai.queues || {}).some(q =>
			q && Array.isArray(q.plans) && q.plans.some(plan => plan && plan.metadata && Number(plan.metadata.trainer) === Number(id)));
		for (const temple of this.builtByClass(gameState, "Temple").sort((a, b) => a.id() - b.id()))
		{
			if (trainerAlreadyQueued(temple.id()))
				continue;
			const candidates = this.specialTrainableCandidates(gameState, temple, (template, type) =>
				template.hasClasses(["Healer"]) && !template.hasClasses(["Hero"]));
			if (!candidates.length)
				continue;
			candidates.sort((a, b) => (a.cost.food + a.cost.wood + a.cost.stone + a.cost.metal) -
				(b.cost.food + b.cost.wood + b.cost.stone + b.cost.metal) || a.type.localeCompare(b.type));
			const selected = candidates[0];
			const bank = gameState.getResources();
			if (bank.food < selected.cost.food + (Number(policy.expertHealerFoodReserve) || 300) ||
			    bank.wood < selected.cost.wood + (Number(policy.expertHealerWoodReserve) || 200) ||
			    bank.metal < selected.cost.metal + (Number(policy.expertHealerMetalReserve) || 100) ||
			    bank.stone < selected.cost.stone)
				continue;
			if (this.operatingPopulationHeadroom(gameState, false) < this.unitPopulationCost(gameState, selected.type))
				continue;
			const plan = new TrainingPlan(gameState, selected.type, {
				"plan": -1, "trainer": temple.id(), "expertDecisionLayer": true,
				"expertDecisionTraining": "healer_support", "expertDecisionHealerEscort": true,
				"expertCombatOwner": "healer-escort", "expertCombatOwnerPlan": -1
			}, 1, 1);
			if (!plan)
				continue;
			queue.addPlan(plan);
			gameState.ai.queueManager.changePriority(queueName, 900);
			aiWarn("[EXPERT-HEAL] queued healer=" + selected.type + " trainer=" + temple.id() +
				" support=" + status.total + "/" + target + " phase=" + phase);
			return true;
		}
		return false;
	}

	trainAthenianSpecialUnits(gameState, queues)
	{
		if (gameState.getPlayerCiv() !== "athen" || !gameState.currentPhase || !queues || !queues.citizenSoldier)
			return;
		const phase = gameState.currentPhase();
		if (phase < 2)
			return;
		const policy = mergePolicy();
		const enemyPop = this.lowestEnemyPopulation(gameState);
		if (Number.isFinite(enemyPop) && enemyPop <= policy.expertCCExecutionEnemyPopulation)
			return;
		const heroAlive = [...gameState.getOwnUnits().values()].some(ent => ent && hasClass(ent, "Hero"));
		const heroQueued = heroAlive || this.hasQueuedHero(gameState);
		const now = Number(gameState.ai.elapsedTime) || 0;

		// IT14.74: P3 Boom's named command package is not optional. Queue Iphicrates
		// before supplementary Gymnasium champions so the all-in gate cannot be starved
		// by premium-unit spending.
		if (!heroQueued && phase >= 3 && this.isP3BoomDoctrine(gameState))
		{
			const pryType = gameState.applyCiv("structures/{civ}/prytaneion");
			for (const pry of this.structuresByTemplate(gameState, pryType).sort((a, b) => a.id() - b.id()))
			{
				const heroes = this.specialTrainableCandidates(gameState, pry, (template, type) =>
					template.hasClasses(["Hero"]) && String(type).toLowerCase().includes("iphicrates"));
				if (!heroes.length)
					continue;
				heroes.sort((a, b) => a.type.localeCompare(b.type));
				if (this.queueAthenianSpecialUnit(gameState, queues, pry, heroes[0], "p3-hero-iphicrates",
					{ food: Number(policy.expertP3BoomHeroFoodReserve) || 100,
					  wood: Number(policy.expertP3BoomHeroWoodReserve) || 100,
					  metal: Number(policy.expertP3BoomHeroMetalReserve) || 25 }))
					return;
			}
		}

		// P2 Forge-Tech Push gets a deliberate Hippocrates option if the current CWA
		// Temple exposes him. This preserves the user's liked healer-support behavior
		// without inventing a trainable unit on civ versions that do not offer it.
		if (!heroQueued && phase === 2 && this.ensureStrategicDoctrine(gameState).id === "p2_tech_push" &&
		    now >= policy.athensHippocratesMinimumTime)
		{
			for (const temple of this.builtByClass(gameState, "Temple").sort((a, b) => a.id() - b.id()))
			{
				const healers = this.specialTrainableCandidates(gameState, temple, (template, type) =>
					template.hasClasses(["Hero"]) &&
					(template.hasClasses(["Healer"]) || String(type).toLowerCase().includes("hippocr")));
				if (!healers.length)
					continue;
				healers.sort((a, b) => (a.cost.food + a.cost.wood + a.cost.stone + a.cost.metal) -
					(b.cost.food + b.cost.wood + b.cost.stone + b.cost.metal));
				if (this.queueAthenianSpecialUnit(gameState, queues, temple, healers[0], "p2-healer-hero",
					{ food: 300, wood: 250, metal: 150 }))
					return;
			}
		}

		// IT14.65: do not spend the cleanup phase manufacturing premium specialists.
		if (Number.isFinite(enemyPop) && enemyPop <= (Number(policy.athensGymnasiumStopEnemyPopulation) || 28))
			return;

		// IT14.99 ELITE CORE. The rich Athens economy should convert surplus into a
		// persistent champion melee screen, not repeatedly buy ranged Gastraphetes.
		// Maintain role quotas from LIVE + AI-queued + engine-training units. Deaths
		// therefore reopen exactly the missing role while ordinary citizen-soldier
		// losses continue to be replaced by the normal Barracks/CC continuity system.
		const reportWait = reason =>
		{
			if (this.lastGymWait !== undefined && now - this.lastGymWait < 30)
				return;
			this.lastGymWait = now;
			aiWarn("[EXPERT-ELITE] waiting=" + reason + " freeAfterPlans=" +
				this.operatingPopulationHeadroom(gameState, false, true, true) + " strategicReserve=" + this.expertStrategicPopulationReserve);
		};
		const gymType = gameState.applyCiv("structures/{civ}/gymnasium");
		for (const gym of this.structuresByTemplate(gameState, gymType).sort((a, b) => a.id() - b.id()))
		{
			if (this.trainerHasExpertSoldierWork(queues, gym))
				continue;
			const candidates = this.specialTrainableCandidates(gameState, gym, template =>
				template.hasClasses(["Champion"]) && template.hasClasses(["Infantry"]));
			if (!candidates.length)
			{
				reportWait("no-available-champion-infantry");
				continue;
			}
			for (const c of candidates)
			{
				c.melee = c.template.hasClasses(["Melee"]);
				c.spear = c.template.hasClasses(["Spearman"]) || c.template.hasClasses(["Hoplite"]) ||
					/\/champion_infantry$/.test(c.type);
				c.javelineer = c.template.hasClasses(["Javelineer"]) || String(c.type).toLowerCase().includes("javelineer");
				c.crossbow = c.template.hasClasses(["Crossbowman"]) || String(c.type).toLowerCase().includes("crossbow");
			}
			const types = new Set(candidates.map(c => c.type));
			let hoplites = 0, javelineers = 0, crossbows = 0;
			const countRole = (type, template) =>
			{
				const name = String(type || "").toLowerCase();
				const cand = candidates.find(item => item.type === type);
				const melee = cand ? cand.melee : template && template.hasClasses && template.hasClasses(["Melee"]);
				const spear = cand ? cand.spear : template && template.hasClasses && (template.hasClasses(["Spearman"]) || template.hasClasses(["Hoplite"]));
				const jav = cand ? cand.javelineer : template && template.hasClasses && template.hasClasses(["Javelineer"]) || name.includes("javelineer");
				const xbow = cand ? cand.crossbow : template && template.hasClasses && template.hasClasses(["Crossbowman"]) || name.includes("crossbow");
				if (melee && (spear || /\/champion_infantry$/.test(name))) ++hoplites;
				else if (jav) ++javelineers;
				else if (xbow) ++crossbows;
			};
			for (const ent of gameState.getOwnUnits().values())
			{
				if (!ent || !ent.templateName || !hasClass(ent, "Champion") || !hasClass(ent, "Infantry"))
					continue;
				const type = ent.templateName();
				if (types.has(type) || hasClass(ent, "Melee") || hasClass(ent, "Javelineer") || hasClass(ent, "Crossbowman"))
					countRole(type, gameState.getTemplate(type));
			}
			for (const queue of Object.values(queues))
				for (const plan of queue && queue.plans || [])
					if (plan && types.has(plan.type))
						for (let n = 0; n < Math.max(1, Number(plan.number) || 1); ++n)
							countRole(plan.type, gameState.getTemplate(plan.type));
			const facilities = gameState.getOwnTrainingFacilities ? gameState.getOwnTrainingFacilities().values() : [gym];
			for (const facility of facilities)
				for (const item of facility.trainingQueue ? facility.trainingQueue() || [] : [])
					if (item && types.has(item.unitTemplate))
						for (let n = 0; n < Math.max(1, Number(item.count) || 1); ++n)
							countRole(item.unitTemplate, gameState.getTemplate(item.unitTemplate));

			const hopliteTarget = Math.max(0, phase >= 3 ? Number(policy.athensGymnasiumP3HopliteTarget) || 15 :
				Number(policy.athensGymnasiumP2HopliteTarget) || 12);
			const javTarget = Math.max(0, Number(policy.athensGymnasiumJavelineerTarget) || 5);
			if (hoplites >= hopliteTarget && javelineers >= javTarget)
				break;

			const bank = gameState.getResources();
			const starter = hoplites + javelineers < policy.athensChampionStarterTarget;
			const reserve = {
				food: starter ? policy.athensChampionStarterFood : policy.athensChampionFoodReserve,
				wood: policy.athensChampionWoodReserve, stone: 0,
				metal: starter ? policy.athensChampionStarterMetal : policy.athensChampionMetalReserve
			};
			const preferred = candidates.filter(c => !c.crossbow &&
				((hoplites < hopliteTarget && c.melee && c.spear) ||
				 (javelineers < javTarget && c.javelineer)));
			const price = c => c.cost.food + c.cost.wood + 2 * (c.cost.stone + c.cost.metal);
			preferred.sort((a, b) => Number(b.melee) - Number(a.melee) ||
				price(a) - price(b) || a.type.localeCompare(b.type));
			for (const selected of preferred)
			{
				const role = selected.melee && selected.spear ? "hoplite" : "javelineer";
				if (!this.queueAthenianSpecialUnit(gameState, queues, gym, selected, "gymnasium-elite-" + role, reserve))
					continue;
				aiWarn("[EXPERT-ELITE] maintain role=" + role + " hoplites=" + hoplites + "/" + hopliteTarget +
					" javelineers=" + javelineers + "/" + javTarget + " crossbows=" + crossbows +
					" bank=" + Math.round(bank.food) + "/" + Math.round(bank.wood) + "/" + Math.round(bank.stone) + "/" + Math.round(bank.metal));
				return;
			}
			const affordable = preferred.some(c => Object.keys(reserve).every(r =>
				(Number(bank[r]) || 0) >= c.cost[r] + reserve[r]));
			const gaps = preferred.map(c => c.type + ":" + Object.keys(reserve).filter(r =>
				(Number(bank[r]) || 0) < c.cost[r] + reserve[r]).join("+")).join(",");
			reportWait(!preferred.length ? "no-matching-role" : affordable ? "population-or-queue" : "resources short=" + gaps);
		}

		// City Phase: build/use the Prytaneion for Iphicrates when no hero is alive or
		// already queued. If Hippocrates survived the P2 push, keep him rather than
		// suiciding a useful support hero merely to switch names.
		if (phase >= 3 && ![...gameState.getOwnUnits().values()].some(ent => ent && hasClass(ent, "Hero")) &&
		    !this.hasQueuedHero(gameState))
		{
			const pryType = gameState.applyCiv("structures/{civ}/prytaneion");
			for (const pry of this.structuresByTemplate(gameState, pryType).sort((a, b) => a.id() - b.id()))
			{
				const heroes = this.specialTrainableCandidates(gameState, pry, (template, type) =>
					template.hasClasses(["Hero"]) && String(type).toLowerCase().includes("iphicrates"));
				if (!heroes.length)
					continue;
				heroes.sort((a, b) => a.type.localeCompare(b.type));
				const p3HeroReserve = this.isP3BoomDoctrine(gameState) ?
					{ food: Number(policy.expertP3BoomHeroFoodReserve) || 100, wood: Number(policy.expertP3BoomHeroWoodReserve) || 100,
					  metal: Number(policy.expertP3BoomHeroMetalReserve) || 25 } :
					{ food: 300, wood: 300, metal: 150 };
				if (this.queueAthenianSpecialUnit(gameState, queues, pry, heroes[0], "p3-hero-iphicrates", p3HeroReserve))
					return;
			}
		}
	}

	alternativeWoodWorksiteExists(gameState, accessIndex)
	{
		return !!this.findHealthyAlternativeWoodWorksite(gameState, accessIndex,
			this.primaryWoodWorksite && this.primaryWoodWorksite.entityId);
	}

	selectInfantrySoldier(gameState, trainer, source = "barracks", resourceBudget = undefined)
	{
		if (!trainer || !trainer.trainableEntities)
			return undefined;
		const policy = mergePolicy();
		const civ = gameState.getPlayerCiv();
		const operatingCap = this.effectiveOperatingPopulationCap(gameState);
		const configuredPoliceHeadroom = Number(policy.athensPoliceActivationPopulationHeadroom);
		const policeHeadroom = Math.max(0, Number.isFinite(configuredPoliceHeadroom) ? configuredPoliceHeadroom : 0);
		const policeAllowed = civ === "athen" && gameState.getPopulation() >= operatingCap - policeHeadroom;
		const candidates = [];
		for (const type of trainer.trainableEntities(civ) || [])
		{
			const typeName = String(type).toLowerCase();
			const cityPolice = civ === "athen" && typeName.includes("city_police");
			// IT14.89: Scythian civic police cost zero population, but are deliberately
			// weak support troops. Keep them out of normal composition until Athens is
			// genuinely at its operating population ceiling; then they become bonus bodies.
			if (cityPolice && !policeAllowed)
				continue;
			if (gameState.isTemplateDisabled(type))
				continue;
			const template = gameState.getTemplate(type);
			if (!template || !template.available(gameState) || !template.hasClasses(["Infantry+CitizenSoldier"]))
				continue;
			const cost = template.cost(trainer);
			const food = Number(cost && cost.food) || 0;
			const wood = Number(cost && cost.wood) || 0;
			const stone = Number(cost && cost.stone) || 0;
			const metal = Number(cost && cost.metal) || 0;
			const melee = !!template.hasClasses(["Melee"]);
			const ranged = !!template.hasClasses(["Ranged"]);
			const hoplite = !!template.hasClasses(["Hoplite"]);
			const javelineer = !!template.hasClasses(["Javelineer"]);
			const slinger = !!template.hasClasses(["Slinger"]) || String(type).includes("slinger");
			const swordsman = !!template.hasClasses(["Swordsman"]) || String(type).includes("/infantry_swordsman_");
			const speed = typeof template.walkSpeed === "function" ? Number(template.walkSpeed()) || 0 : 0;
			const costScore = (stone + metal) * 20 + food + wood;
			candidates.push({ type, template, cost: { food, wood, stone, metal }, melee, ranged, hoplite, javelineer, slinger, swordsman, cityPolice, speed, costScore });
		}
		if (!candidates.length)
			return undefined;

		const cheapest = list => [...list].sort((a, b) => a.costScore - b.costScore || b.speed - a.speed || a.type.localeCompare(b.type))[0];
		const canAffordOne = candidate => !resourceBudget ||
			((Number(resourceBudget.food) || 0) >= candidate.cost.food &&
			 (Number(resourceBudget.wood) || 0) >= candidate.cost.wood &&
			 (Number(resourceBudget.stone) || 0) >= candidate.cost.stone &&
			 (Number(resourceBudget.metal) || 0) >= candidate.cost.metal);
		const affordable = list => list.filter(canAffordOne);
		const chooseAffordable = (preferred, fallback = candidates) =>
		{
			const preferredAffordable = affordable(preferred);
			if (preferredAffordable.length)
				return cheapest(preferredAffordable);
			const fallbackAffordable = affordable(fallback);
			if (fallbackAffordable.length)
				return cheapest(fallbackAffordable);
			// The Greek melee branch can pass two metal-dependent lists.
			// Include ranged alternatives before declaring the trainer unfunded.
			const other = affordable(candidates);
			if (other.length)
				return cheapest(other);
			return preferred.length ? cheapest(preferred) : cheapest(fallback);
		};
		if (policeAllowed && source === "cc-cap")
		{
			const police = candidates.filter(candidate => candidate.cityPolice);
			if (police.length)
				return chooseAffordable(police, candidates);
		}
		const ranged = candidates.filter(c => c.ranged);
		const melee = candidates.filter(c => c.melee);
		const bankWood = Number(gameState.getResources().wood) || 0;
		const safetyWood = !!(this.economicSafety && this.economicSafety.active && this.economicSafety.resource === "wood");
		const woodPressure = gameState.getPlayerCiv() === "athen" &&
			(this.phaseWoodCrisis || this.woodIncomeStalled || safetyWood ||
			 bankWood <= (Number(mergePolicy().athensSlingerLowWood) || 300));

		// IT15.8 production substitution is part of economic survival, not composition
		// flavor. During a hard wood emergency, every civilization trains the cheapest
		// immediately affordable infantry among those with the LOWEST wood cost. Athens
		// naturally lands on unlocked Slingers (zero wood) and therefore keeps producing
		// without consuming the resource the economy is trying to restore.
		if (safetyWood)
		{
			const affordableNow = affordable(candidates);
			if (affordableNow.length)
			{
				const minWood = Math.min(...affordableNow.map(candidate => candidate.cost.wood));
				const woodLight = affordableNow.filter(candidate => candidate.cost.wood === minWood);
				const slingers = gameState.getPlayerCiv() === "athen" ? woodLight.filter(candidate => candidate.slinger) : [];
				return cheapest(slingers.length ? slingers : woodLight);
			}
		}

		// Replay preference: the first deliberate military pulse is mobile ranged infantry
		// (Athens = javeliners), useful for fast building/gathering while the army masses.
		if ((source === "cc-opening" || source === "barracks-opening") && ranged.length)
		{
			const javs = ranged.filter(c => c.javelineer);
			return chooseAffordable(javs.length ? javs : ranged, candidates);
		}

		let meleeCount = 0, rangedCount = 0, hopliteCount = 0, swordsmanCount = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !hasClass(ent, "Infantry") || !hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
				continue;
			if (hasClass(ent, "Melee"))
			{
				++meleeCount;
				if (hasClass(ent, "Hoplite"))
					++hopliteCount;
				if (hasClass(ent, "Swordsman"))
					++swordsmanCount;
			}
			if (hasClass(ent, "Ranged"))
				++rangedCount;
		}
		const targetMeleeShare = gameState.getPlayerCiv() === "athen" ?
			(Number(policy.athensMeleeShare) || 0.58) :
			(this.isCityStateCiv(gameState) ? policy.cityStateMeleeShare : policy.genericMeleeShare);
		const total = meleeCount + rangedCount;
		const currentMeleeShare = total > 0 ? meleeCount / total : 0;
		const wantMelee = melee.length && (!ranged.length || currentMeleeShare < targetMeleeShare);

		// IT14.64 resource substitution: the composition target is a preference, not a
		// production deadlock. If Athens wants another melee unit but cannot currently
		// afford any melee candidate while a zero/low-wood slinger is affordable, train
		// the slinger now and let future resource-rich batches restore the melee share.
		if (woodPressure && gameState.getPlayerCiv() === "athen" && wantMelee && !affordable(melee).length)
		{
			const slingers = ranged.filter(c => c.slinger);
			const rangedAffordable = affordable(slingers.length ? slingers : ranged);
			if (rangedAffordable.length)
				return cheapest(rangedAffordable);
		}

		if (wantMelee)
		{
			// IT14.48 Athens: keep Hoplites the majority of the melee line, but let Marines
			// appear organically when available. This is a preference, never a production gate.
			if (gameState.getPlayerCiv() === "athen" && String(source).startsWith("barracks"))
			{
				const hoplites = melee.filter(c => c.hoplite);
				const marines = melee.filter(c => c.swordsman);
				const meleeRoleTotal = hopliteCount + swordsmanCount;
				const marineShare = meleeRoleTotal > 0 ? swordsmanCount / meleeRoleTotal : 0;
				const targetMarineShare = Number(policy.athensMarineShareOfMelee) || 0.30;
				if (marines.length && marineShare < targetMarineShare)
					return chooseAffordable(marines, hoplites.length ? hoplites : melee);
				if (hoplites.length)
					return chooseAffordable(hoplites, marines.length ? marines : melee);
			}
			return chooseAffordable(melee, candidates);
		}
		if (ranged.length)
		{
			if (woodPressure)
			{
				const slingers = ranged.filter(c => c.slinger);
				const minWood = Math.min(...ranged.map(c => c.cost.wood));
				const woodLight = ranged.filter(c => c.cost.wood === minWood);
				return chooseAffordable(slingers.length ? slingers : woodLight, ranged);
			}
			return chooseAffordable(ranged, melee.length ? melee : candidates);
		}
		return chooseAffordable(candidates, candidates);
	}
	expertCivilianWorkCount(gameState, queues, trainer)
	{
		if (!trainer)
			return Infinity;
		let batches = 0, civilians = 0;
		for (const item of trainer.trainingQueue ? trainer.trainingQueue() || [] : [])
		{
			const metadata = item && item.metadata || {};
			if (metadata.expertDecisionTraining !== "civilian" && metadata.expertDecisionCivilian !== true)
				continue;
			const count = Math.max(1, Number(item.count ?? item.number ?? 1) || 1);
			civilians += count;
			++batches;
		}
		const queue = queues && queues.villager;
		for (const plan of queue && queue.plans || [])
		{
			if (!plan || !plan.metadata || Number(plan.metadata.trainer) !== trainer.id() ||
			    (plan.metadata.expertDecisionTraining !== "civilian" && plan.metadata.expertDecisionCivilian !== true))
				continue;
			civilians += Math.max(1, Number(plan.number) || 1);
			++batches;
		}
		return { batches, civilians };
	}

	trainerResearching(trainer)
	{
		return (trainer?.trainingQueue?.() || []).some(item => item.technologyTemplate || item.techTemplate || item.technology);
	}

	// Recheck buffered work against today's bank. A batch affordable when
	// planned can be too large after paying for research or construction.
	resizeIdleBatches(gameState, queues)
	{
		if (gameState.getPopulation() < 30)
			return;
		const bank = gameState.getResources();
		const seen = new Set();
		for (const name of ["villager", "citizenSoldier"])
			for (const plan of queues[name]?.plans || [])
			{
				const meta = plan.metadata;
				if (!meta?.expertDecisionLayer || !["soldier", "civilian"].includes(meta.expertDecisionTraining) ||
				    !meta.trainer || seen.has(meta.trainer))
					continue;
				seen.add(meta.trainer);
				const trainer = gameState.getEntityById(meta.trainer);
				if (!trainer || trainer.trainingQueue?.()?.length || !plan.template?.cost)
					continue;
				const cost = plan.template.cost(trainer);
				let fit = plan.number;
				for (const r of ["food", "wood", "stone", "metal"])
					if (cost[r] > 0)
						fit = Math.min(fit, Math.floor((bank[r] || 0) / cost[r]));
				if (fit > 0 && fit < plan.number)
				{
					aiWarn("[EXPERT-TRAIN] resize trainer=" + meta.trainer + " from=" + plan.number + " to=" + fit);
					plan.number = fit;
					plan.maxMerge = fit;
				}
				else if (!fit && meta.expertDecisionTraining === "soldier")
					meta.expertDecisionStandby = true;
			}
	}

	// Sample after planning and before Petra allocates funds. Planned orders
	// are distinct from work already in the simulation's trainer queue.
	reportTrainerDelays(gameState, queues, cc)
	{
		if (gameState.getPopulation() < 30)
		{
			this.trainerDelays = {};
			return;
		}
		const now = gameState.ai.elapsedTime;
		const bank = gameState.getResources();
		const accounted = this.HQ.getAccountedPopulation(gameState);
		const max = this.effectiveOperatingPopulationCap(gameState);
		const limit = gameState.getPopulationLimit();
		const reserve = this.expertStrategicPopulationReserve || 0;
		const headroom = this.operatingPopulationHeadroom(gameState);
		const pending = new Map();
		for (const [name, q] of Object.entries(queues))
			for (const p of q.plans || [])
			{
				const id = Number(p.metadata?.trainer);
				if (id && !pending.has(id))
					pending.set(id, { name, q, p });
			}
		const next = {};
		const canPay = cost => ["food","wood","stone","metal"].every(r => (bank[r] || 0) >= (cost[r] || 0));
		for (const t of gameState.getOwnTrainingFacilities().values())
		{
			const id = t.id();
			const old = this.trainerDelays?.[id];
			const kind = id === cc?.id() ? "CivCentre" :
				["CivCentre","Barracks","Stable","Gymnasium","Cleruchy"].find(k => hasClass(t, k)) ||
				(/gymnasium|cleruchy|barracks|stable|civil_centre/.exec(t.templateName?.() || "") || [])[0];
			if (!kind || t.foundationProgress?.() !== undefined)
				continue;
			let reason;
			const order = pending.get(id);
			if (this.trainerResearching(t))
				reason = "research";
			else if (t.trainingQueue?.()?.length)
				reason = "training";
			else if (accounted >= max)
				reason = "max-pop";
			else if (reserve && accounted >= max - reserve)
				reason = "siege-reserve";
			else if (accounted >= limit)
				reason = "housed";
			else if (order)
			{
				const { name, q, p } = order;
				const cost = p.getCost();
				const account = gameState.ai.queueManager.accounts?.[name];
				reason = q.paused ? "paused" : !canPay(cost) ? "resources" :
					q.plans[0] !== p ? "behind-plan" :
					account && !account.canAfford(cost) ? "allocation" : "ready";
			}
			else if (!headroom)
				reason = "planned-pop";
			else
			{
				const options = this.specialTrainableCandidates(gameState, t, template =>
					!template.hasClasses(["Hero"]) && !template.hasClasses(["Siege"]) &&
					["CitizenSoldier","Champion","Infantry","Cavalry","Civilian"].some(k => template.hasClasses([k])));
				const fit = options.filter(o => this.unitPopulationCost(gameState, o.type) <= headroom);
				reason = !options.length ? "no-eligible-unit" : !fit.length ? "unit-pop" :
					fit.some(o => canPay(o.cost)) ? "unexplained" : "resources";
			}
			const tag = "[EXPERT-IDLE] trainer=" + id + " kind=" + kind;
			if (old && reason !== old.reason && now - old.since >= 4)
				aiWarn(tag + " reason=" + old.reason + " seconds=" + Math.round(now - old.since) + " next=" + reason);
			if (reason === "training")
				continue;
			const state = next[id] = old?.reason === reason ? old : { reason, since: now };
			if (now - state.since >= 4 && now - (state.logged ?? -100) >= 60)
			{
				state.logged = now;
				aiWarn(tag + " reason=" + reason + " ongoing=" + Math.round(now - state.since));
			}
		}
		this.trainerDelays = next;
	}

	// Backstop the strategy-specific trainers. Keep a single paid-for candidate
	// per empty combat facility, including extra CCs and cavalry-only buildings.
	fillIdleCombatTrainers(gameState, queues)
	{
		if (gameState.getPopulation() < 30 || !queues.citizenSoldier)
			return;
		const busy = new Set();
		for (const q of Object.values(queues))
			for (const plan of q.plans || [])
				if (plan.metadata?.trainer)
					busy.add(Number(plan.metadata.trainer));
		const bank = gameState.getResources();
		const budget = { food: bank.food, wood: bank.wood, metal: bank.metal, stone: bank.stone };
		for (const trainer of gameState.getOwnTrainingFacilities().values())
		{
			if (busy.has(trainer.id()) || (trainer.trainingQueue?.() || []).length ||
			    trainer.foundationProgress?.() !== undefined)
				continue;
			const free = this.operatingPopulationHeadroom(gameState);
			if (!free)
				break;
			const options = this.specialTrainableCandidates(gameState, trainer, template =>
				!template.hasClasses(["Hero"]) && !template.hasClasses(["Siege"]) &&
				!template.hasClasses(["Support"]) && !template.hasClasses(["Ship"]) &&
				(template.hasClasses(["CitizenSoldier"]) || template.hasClasses(["Champion"]) ||
				 template.hasClasses(["Infantry"]) || template.hasClasses(["Cavalry"])));
			const affordable = options.filter(o => this.unitPopulationCost(gameState, o.type) > 0 &&
				this.unitPopulationCost(gameState, o.type) <= free &&
				Object.keys(budget).every(r => (budget[r] || 0) >= o.cost[r]));
			const cost = o => o.cost.food + o.cost.wood + 2 * (o.cost.stone + o.cost.metal);
			affordable.sort((a,b) => cost(a) - cost(b) || a.type.localeCompare(b.type));
			const choice = affordable[0];
			if (choice && this.queueAthenianSpecialUnit(gameState, queues, trainer, choice, "combat-refill"))
				for (const r of Object.keys(budget))
					budget[r] -= choice.cost[r];
		}
	}

	// The citizen-soldier queue is shared. An unfunded metal order or a busy
	// trainer at its head must not block an affordable order for an empty one.
	prioritizeIdleTrainers(gameState, queues)
	{
		const plans = queues.citizenSoldier?.plans;
		if (!plans || plans.length < 2)
			return;
		const bank = gameState.getResources();
		const rank = plan => {
			if (plan.category !== "unit" || !plan.metadata?.expertDecisionLayer)
				return 0;
			const trainer = gameState.getEntityById(plan.metadata.trainer);
			if (!trainer || this.trainerResearching(trainer) || !plan.template?.cost)
				return 5;
			const cost = plan.template.cost(trainer);
			if (["food", "wood", "stone", "metal"].some(r => (cost[r] || 0) * plan.number > (bank[r] || 0)))
				return 4;
			if (plan.metadata.expertDecisionSpecial && plan.metadata.expertDecisionSpecial !== "combat-refill")
				return 0;
			return (trainer.trainingQueue?.() || []).length ? 2 : 1;
		};
		const scores = new Map(plans.map(plan => [plan, rank(plan)]));
		plans.sort((a,b) => scores.get(a) - scores.get(b));
	}

	queueExpertCivilianContinuity(gameState, queues, cc)
	{
		if (!cc || !queues || !queues.villager || this.trainerResearching(cc))
			return false;
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		const cap = this.ccCivilianTrainingTarget(gameState);
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });

		// IT14.99: the late-P1 target can legitimately fall from the 55 recovery band
		// back to 48 once the economy stabilizes or the army nears launch. Do not leave
		// stale AI-side civilian plans buffered behind that handoff. Training already in
		// the engine queue is allowed to finish; only not-yet-started Expert plans are
		// trimmed/removed, preventing several extra civilian batches from stealing CC time.
		let liveCivilians = 0;
		for (const item of cc.trainingQueue ? cc.trainingQueue() || [] : [])
		{
			const metadata = item && item.metadata || {};
			if (metadata.expertDecisionTraining !== "civilian" && metadata.expertDecisionCivilian !== true)
				continue;
			liveCivilians += Math.max(1, Number(item.count ?? item.number ?? 1) || 1);
		}
		let civilianQueueRoom = Math.max(0, cap - workers.civilians - liveCivilians);
		let prunedCivilians = 0;
		const keptVillagerPlans = [];
		for (const plan of queues.villager.plans || [])
		{
			const ours = plan && plan.metadata && Number(plan.metadata.trainer) === cc.id() &&
				(plan.metadata.expertDecisionTraining === "civilian" || plan.metadata.expertDecisionCivilian === true);
			if (!ours)
			{
				keptVillagerPlans.push(plan);
				continue;
			}
			const planned = Math.max(1, Number(plan.number) || 1);
			if (!civilianQueueRoom)
			{
				prunedCivilians += planned;
				continue;
			}
			if (planned > civilianQueueRoom)
			{
				prunedCivilians += planned - civilianQueueRoom;
				plan.number = civilianQueueRoom;
			}
			civilianQueueRoom -= Math.max(1, Number(plan.number) || 1);
			keptVillagerPlans.push(plan);
		}
		if (prunedCivilians)
		{
			queues.villager.plans = keptVillagerPlans;
			aiWarn("[EXPERT-PRODUCTION] cc-prune civilians=" + workers.civilians +
				" live=" + liveCivilians + " cap=" + cap + " removed=" + prunedCivilians);
		}
		if (workers.civilians + liveCivilians >= cap)
			return false;
		const work = this.expertCivilianWorkCount(gameState, queues, cc);
		const militaryException = this.ccMilitaryExceptionReason(gameState);
		let huntPulseNeeded = false;
		if (gameState.getPopulation() >= (Number(policy.huntingCavalryPopulation) || 30) &&
		    (Number(gameState.ai.elapsedTime) || 0) >= (Number(policy.huntingCavalryCCMinimumTime) || 120))
		{
			const hunt = this.huntingCavalryTarget(gameState, cc);
			let existingCavalry = 0;
			for (const ent of gameState.getOwnUnits().values())
				if (ent && hasClass(ent, "Cavalry")) ++existingCavalry;
			huntPulseNeeded = hunt.target > existingCavalry + this.queuedHuntingCavalry(gameState);
		}
		// IT14.96: ordinary military still cannot crowd civilians before the live civilian target. Rich hunt is
		// the one economic exception: keep only one civilian batch buffered so the two-cav
		// hunt pulse can enter, then immediately restore normal civilian depth.
		const desiredDepth = ((militaryException && militaryException !== "civilian-cap") || huntPulseNeeded) ? 1 :
			(gameState.getPopulation() >= (Number(policy.expertCivilianQueueDepthStartPopulation) || 24) ?
				Math.max(1, Number(policy.expertProductionQueueDepth) || 2) : 1);
		if (work.batches >= desiredDepth)
			return false;
		const execution = this.trainingExecution(gameState, cc);
		if (!execution || !execution.template)
			return false;
		const remaining = Math.max(0, cap - workers.civilians - work.civilians);
		if (!remaining)
			return false;
		const food = Number(gameState.getResources().food) || 0;
		// IT15.8.16: use the real 50-food unit cost once the opening is stable. The old
		// 350/700 safety bands committed another batch of three even when the UI could
		// already afford a fourth or fifth civilian.
		let batch = gameState.getPopulation() < 24 ? 3 : food >= 250 ? 5 : food >= 200 ? 4 : food >= 150 ? 3 : food >= 50 ? 2 : 1;
		batch = Math.max(1, Math.min(batch, remaining));
		batch = Math.min(batch, Math.floor(this.operatingPopulationHeadroom(gameState) /
			Math.max(1, this.unitPopulationCost(gameState, execution.template))));
		if (!batch)
			return false;
		const projected = workers.civilians + work.civilians;
		const trainedOrdinal = Math.max(1, projected - 4 + 1);
		let rallyGeneric;
		if (this.rushWood?.active || trainedOrdinal <= 3) rallyGeneric = "wood";
		else if (trainedOrdinal <= 6) rallyGeneric = "food";
		else if (this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode === "wood_release") rallyGeneric = "wood";
		else rallyGeneric = "food";
		const rallyTarget = this.trainingRallyTarget(gameState, cc, rallyGeneric);
		const plan = new TrainingPlan(gameState, execution.template, {
			"role": Worker.ROLE_WORKER, "base": 0, "trainer": cc.id(),
			"expertDecisionLayer": true, "expertDecisionTraining": "civilian", "expertDecisionCivilian": true,
			"expertRallyJob": rallyGeneric, "expertRallyTarget": rallyTarget && rallyTarget.id(), "expertRallyCommand": "gather"
		}, batch, batch);
		if (!plan)
			return false;
		queues.villager.addPlan(plan);
		gameState.ai.queueManager.changePriority("villager", Math.max(this.HQ.Config.priorities.villager || 1,
			Number(policy.expertProductionVillagerPriority) || 1000));
		aiWarn("[EXPERT-PRODUCTION] cc-continuity trainer=" + cc.id() + " civilians=" + workers.civilians +
			" queued=" + (work.civilians + batch) + " cap=" + cap + " depth=" + (work.batches + 1) + "/" + desiredDepth);
		return true;
	}

	expertSoldierWorkCount(queues, trainer)
	{
		if (!trainer)
			return Infinity;
		let count = 0;
		for (const item of trainer.trainingQueue ? trainer.trainingQueue() || [] : [])
			if (item.metadata && (item.metadata.expertDecisionTraining === "soldier" || item.metadata.expertDecisionMilitary === true))
				++count;
		const queue = queues && queues.citizenSoldier;
		if (!queue || !Array.isArray(queue.plans))
			return count;
		for (const plan of queue.plans)
			if (plan && plan.metadata &&
			    (plan.metadata.expertDecisionTraining === "soldier" || plan.metadata.expertDecisionMilitary === true) &&
			    Number(plan.metadata.trainer) === trainer.id())
				++count;
		return count;
	}

	trainerHasExpertSoldierWork(queues, trainer)
	{
		return this.expertSoldierWorkCount(queues, trainer) > 0;
	}

	pruneUnfundedStandbySoldierPlans(gameState, queues, trainer)
	{
		const queue = queues && queues.citizenSoldier;
		if (!queue || !Array.isArray(queue.plans) || !trainer)
			return false;
		const bank = gameState.getResources();
		const liveBudget = {
			"food": Number(bank.food) || 0, "wood": Number(bank.wood) || 0,
			"stone": Number(bank.stone) || 0, "metal": Number(bank.metal) || 0
		};
		const fallback = this.selectInfantrySoldier(gameState, trainer, "barracks-auto", liveBudget);
		if (!fallback || liveBudget.food < fallback.cost.food || liveBudget.wood < fallback.cost.wood ||
		    liveBudget.stone < fallback.cost.stone || liveBudget.metal < fallback.cost.metal)
			return false;

		let pruned = false;
		queue.plans = queue.plans.filter(plan =>
		{
			if (!plan || !plan.metadata || Number(plan.metadata.trainer) !== trainer.id() ||
			    plan.metadata.expertDecisionStandby !== true || !plan.type)
				return true;
			const template = gameState.getTemplate(plan.type);
			const cost = template && template.cost ? template.cost(trainer) : undefined;
			if (!cost)
				return true;
			const funded = liveBudget.food >= (Number(cost.food) || 0) && liveBudget.wood >= (Number(cost.wood) || 0) &&
				liveBudget.stone >= (Number(cost.stone) || 0) && liveBudget.metal >= (Number(cost.metal) || 0);
			if (funded || plan.type === fallback.type)
				return true;
			pruned = true;
			aiWarn("[EXPERT-TRAIN] replace-standby trainer=" + trainer.id() + " old=" + plan.type +
				" substitute=" + fallback.type + " bank=" + Math.round(liveBudget.food) + "/" +
				Math.round(liveBudget.wood) + "/" + Math.round(liveBudget.stone) + "/" + Math.round(liveBudget.metal));
			return false;
		});
		return pruned;
	}

	queueExpertSoldierBatch(gameState, queues, trainer, source, requestedBatch = 2, maxWorkDepth = 1, allowStandby = false)
	{
		if (!queues || !queues.citizenSoldier || !trainer || this.trainerResearching(trainer) ||
		    this.expertSoldierWorkCount(queues, trainer) >= Math.max(1, Math.floor(Number(maxWorkDepth) || 1)))
			return false;

		const policy = mergePolicy();
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		// IT14.99: reserve food against the live CC civilian target. Late-P1 may intentionally
		// stop below the global ceiling so the CC can join Barracks production; other doctrines grow to 60 once.
		const reserve = workers.civilians >= this.ccCivilianTrainingTarget(gameState) ? 0 : policy.soldierFoodReserve;
		const resources = gameState.getResources();
		const athensResourceSlingerWindow = gameState.getPlayerCiv() === "athen" &&
			(Number(resources.wood) || 0) <= (Number(policy.athensSlingerLowWood) || 300) &&
			(Number(resources.food) || 0) >= (Number(policy.athensSlingerUnlockMinimumFoodBank) || 900) &&
			(Number(resources.stone) || 0) >= (Number(policy.athensSlingerUnlockStoneReserve) || 75);
		const protectWood = this.phaseWoodCrisis ||
			(this.strategyWoodPivot && gameState.currentPhase && gameState.currentPhase() === 1) ||
			(gameState.getPlayerCiv() === "athen" && (this.woodIncomeStalled || athensResourceSlingerWindow));
		const liveWood = Number(resources.wood) || 0;
		// IT15.0 no-idle production: protecting wood means keeping a reserve, not pretending
		// a 1k+ wood bank is zero. This prevents Barracks from waiting for metal-heavy
		// Swordsmen while affordable Hoplites/Javelineers are available.
		const protectedWoodReserve = protectWood ? Math.min(liveWood, 350) : 0;
		const doctrine = this.ensureStrategicDoctrine(gameState);
		const now = Number(gameState.ai.elapsedTime) || 0;
		const greekP1 = this.isCityStateCiv(gameState) && gameState.currentPhase && gameState.currentPhase() === 1 &&
			doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush");
		const meleeName = "citystate/city_state_attack_melee_01";
		const meleeQueue = gameState.ai.queues && gameState.ai.queues.expertAthensP1Melee;
		const meleeCommitted = !greekP1 || gameState.isResearched(meleeName) || gameState.isResearching(meleeName) ||
			!!(meleeQueue && meleeQueue.hasQueuedUnits && meleeQueue.hasQueuedUnits());
		const p1PackageReserve = { food: 0, wood: 0, stone: 0, metal: 0 };
		if (greekP1 && !meleeCommitted && now >= (Number(policy.athensP1ForgeEarlyRushStartTime) || 210))
		{
			try
			{
				const meleeTemplate = gameState.getTemplate(meleeName);
				const raw = meleeTemplate && meleeTemplate.cost ? meleeTemplate.cost() : meleeTemplate && meleeTemplate._template && meleeTemplate._template.cost || {};
				for (const resource of ["food", "wood", "stone", "metal"])
					p1PackageReserve[resource] = Math.max(0, Number(raw[resource]) || 0);
			}
			catch (e) {}
			if (!this.builtByClass(gameState, "Forge").length && !this.foundationsByClass(gameState, "Forge").length)
				try
				{
					const forge = gameState.getTemplate(gameState.applyCiv(BUILDING_SPECS.forge.template));
					const raw = forge && forge.cost ? forge.cost() : {};
					for (const resource of ["food", "wood", "stone", "metal"])
						p1PackageReserve[resource] += Math.max(0, Number(raw[resource]) || 0);
				}
				catch (e) {}
		}
		const resourceBudget = {
			"food": Math.max(0, (Number(resources.food) || 0) - reserve - p1PackageReserve.food),
			"wood": Math.max(0, liveWood - Math.max(protectedWoodReserve, p1PackageReserve.wood)),
			"stone": Math.max(0, (Number(resources.stone) || 0) - p1PackageReserve.stone),
			"metal": Math.max(0, (Number(resources.metal) || 0) - p1PackageReserve.metal)
		};
		let selected = this.selectInfantrySoldier(gameState, trainer, source, resourceBudget);
		if (!selected)
			return false;

		const unitPop = this.unitPopulationCost(gameState, selected.type);
		const headroom = Math.floor(this.operatingPopulationHeadroom(gameState) / Math.max(1, unitPop));
		const doctrineBatch = Number.isFinite(Number(selected.recommendedBatch)) ?
			Math.max(1, Math.floor(Number(selected.recommendedBatch))) : Math.floor(requestedBatch);
		let batch = Math.max(0, Math.min(Math.floor(requestedBatch), doctrineBatch, headroom));
		// Never place a standby soldier into a full or reserved population slot.
		if (batch <= 0)
			return false;

		// IT14.35: do not idle a trainer merely because the preferred 2/3/4-unit batch
		// is one unit too expensive. Shrink to the largest affordable batch first.
		while (batch > 0 && ((Number(resourceBudget.food) || 0) < selected.cost.food * batch ||
		    (Number(resourceBudget.wood) || 0) < selected.cost.wood * batch ||
		    (Number(resourceBudget.stone) || 0) < selected.cost.stone * batch ||
		    (Number(resourceBudget.metal) || 0) < selected.cost.metal * batch))
			--batch;

		// IT15.0 fundamental production rule: a preference/reserve may change WHICH unit
		// we want, but it may not leave a completed trainer empty while the live bank can
		// afford any valid citizen-soldier. Re-run selection against the unreserved bank
		// and immediately substitute one affordable Hoplite/Javelineer/etc.
		let noIdleFallback = false;
		if (batch <= 0)
		{
			// Keep the technology reserve for buffered work. An empty facility
			// may spend enough of the bank for a single affordable replacement.
			const empty = !(trainer.trainingQueue?.() || []).length && !this.expertSoldierWorkCount(queues, trainer);
			const liveBudget = !empty && greekP1 && !meleeCommitted ? resourceBudget : {
				food: Number(resources.food) || 0, wood: Number(resources.wood) || 0,
				stone: Number(resources.stone) || 0, metal: Number(resources.metal) || 0 };
			const fallback = this.selectInfantrySoldier(gameState, trainer, source, liveBudget);
			if (fallback && liveBudget.food >= fallback.cost.food && liveBudget.wood >= fallback.cost.wood &&
			    liveBudget.stone >= fallback.cost.stone && liveBudget.metal >= fallback.cost.metal)
			{
				selected = fallback;
				batch = 1;
				noIdleFallback = true;
			}
		}
		const standbyUnfunded = batch <= 0 && allowStandby && !(greekP1 && !meleeCommitted) &&
			!this.expertSoldierWorkCount(queues, trainer);
		if (standbyUnfunded)
			batch = 1;
		if (batch <= 0)
			return false;

		let rallyGeneric = "wood";
		if (gameState.currentPhase && gameState.currentPhase() >= 2 && this.lastResourceBalance && this.lastResourceBalance.active &&
		    (this.lastResourceBalance.target === "stone" || this.lastResourceBalance.target === "metal") &&
		    !this.phaseWoodCrisis && !(this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode === "food_recovery"))
			rallyGeneric = this.lastResourceBalance.target;
		const rallyTarget = this.trainingRallyTarget(gameState, trainer, rallyGeneric);
		const preparing = this.expertCombatTrainingOwner(gameState);
		const ownerPlan = preparing?.isStarted?.() ? undefined : preparing;
		const combatOwner = ownerPlan ? { "plan": ownerPlan.name, "expertCombatOwner": "plan:" + ownerPlan.name, "expertCombatOwnerPlan": ownerPlan.name } :
			{ "plan": -1, "expertCombatOwner": "reserve", "expertCombatOwnerPlan": -1 };
		const metadata = {
			// Ordinary soldiers work locally until recruited into a wave.
			"role": Worker.ROLE_WORKER, "base": 0, "plan": combatOwner.plan, "trainer": trainer.id(),
			"expertDecisionLayer": true, "expertDecisionTraining": "soldier",
			"expertDecisionCitizenSoldierWood": true, "expertDecisionSource": source,
			"expertDecisionStandby": standbyUnfunded || headroom <= 0,
			"expertCombatOwner": combatOwner.expertCombatOwner, "expertCombatOwnerPlan": combatOwner.expertCombatOwnerPlan
		};
		metadata.expertRallyJob = rallyGeneric;
		metadata.expertRallyTarget = rallyTarget && rallyTarget.id();
		metadata.expertRallyCommand = "gather";
		const plan = new TrainingPlan(gameState, selected.type, metadata, batch, batch);
		if (!plan)
			return false;
		queues.citizenSoldier.addPlan(plan);
		const attacks = this.HQ.attackManager;
		const p1RushMilitaryPriority = doctrine && (doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush") &&
			workers.civilians >= (Number(policy.expertP1CCInfantryMinimumCivilians) || 30) &&
			!(attacks && (attacks.expertRushHasLaunched || attacks.expertRushRecoveryMode));
		gameState.ai.queueManager.changePriority("citizenSoldier", Math.max(this.HQ.Config.priorities.citizenSoldier || 1,
			p1RushMilitaryPriority ? (Number(policy.expertP1CCMilitaryPriority) || 1010) :
			(Number(policy.expertProductionSoldierPriority) || 950)));
		aiWarn("[EXPERT-MIL] queued " + source + " soldiers=" + selected.type + " batch=" + batch + " trainer=" + trainer.id() +
			" owner=" + combatOwner.expertCombatOwner + " depth=" + (this.expertSoldierWorkCount(queues, trainer)) + "/" + Math.max(1, Math.floor(Number(maxWorkDepth) || 1)) +
			(protectWood && selected.slinger && selected.cost.wood <= 0 ? " mode=low-wood-slinger" : "") +
			(noIdleFallback ? " mode=no-idle-substitute" : "") +
			(standbyUnfunded || headroom <= 0 ? " standby=1" : ""));
		return true;
	}

	trainExpertMilitary(gameState, queues, cc)
	{
		const policy = mergePolicy(this.strategyPolicyOverrides(gameState));
		if (!queues || !queues.citizenSoldier || (gameState.getPopulation() < 30 && gameState.ai.elapsedTime < policy.soldierTrainingStartTime))
			return;
		// IT14.68: finishing mode no longer idles production buildings merely because the
		// current army is already large. Siege retains first claim on reserved population;
		// infantry orders may wait behind the cap as immediate casualty replacements.
		const workers = collectWorkerMetrics(gameState, { "playerId": PlayerID });
		const civilianTarget = this.ccCivilianTrainingTarget(gameState);
		const atCivilianCap = workers.civilians >= civilianTarget;
		const militaryException = atCivilianCap ? "civilian-cap" : this.ccMilitaryExceptionReason(gameState);

		// IT14.98 CC contract:
		//   * 60 is the global growth ceiling; mature replacement is food-demand driven;
		//   * below the live target, only real combat states may interrupt civilian continuity;
		//   * at the live target the CC joins ordinary citizen-soldier production.
		let ccQueued = false;
		if (cc && !atCivilianCap && militaryException &&
		    (Number(gameState.ai.elapsedTime) || 0) - this.lastP1CCSoldierQueueAt >= 20)
		{
			ccQueued = this.queueExpertSoldierBatch(gameState, queues, cc, "cc-combat", 1, 1, false);
			if (ccQueued)
			{
				this.lastP1CCSoldierQueueAt = Number(gameState.ai.elapsedTime) || 0;
				aiWarn("[EXPERT-CC] military-exception reason=" + militaryException +
					" civilians=" + workers.civilians + "/" + civilianTarget);
			}
		}
		if (cc && !ccQueued && atCivilianCap)
		{
			this.pruneUnfundedStandbySoldierPlans(gameState, queues, cc);
			this.queueExpertSoldierBatch(gameState, queues, cc, "cc-cap", 1,
				Math.max(1, Number(policy.expertProductionQueueDepth) || 2), true);
		}

		// IT14.68: every completed Barracks is a production floor. Keep current+next work
		// on all of them so AI update cadence can never create 50-200 second trainer gaps.
		// One-unit standby batches are deliberate; high-priority phase/field/siege queues
		// still receive resources first.
		const food = Number(gameState.getResources().food) || 0;
		// IT15.3: Barracks use efficient 2-3 soldier batches like a human player.
		// queueExpertSoldierBatch() still shrinks to one immediately when only one is
		// affordable, so batching can never become a new trainer-idle condition.
		const militaryBatch = food >= 900 ? 3 : Math.max(2, Math.min(3, Number(policy.soldierTrainingBatch) || 2));
		const barracksList = this.builtByClass(gameState, "Barracks").sort((a, b) => a.id() - b.id());
		const anchorId = barracksList.length ? barracksList[0].id() : undefined;
		for (const barracks of barracksList)
		{
			const now = Number(gameState.ai.elapsedTime) || 0;
			// If a standby Swordsman is waiting for metal while a Hoplite/Javelineer is
			// affordable now, delete the stale preference and refill immediately.
			this.pruneUnfundedStandbySoldierPlans(gameState, queues, barracks);
			const workDepth = this.expertSoldierWorkCount(queues, barracks);
			const busy = workDepth > 0;
			if (busy)
				delete this.trainerIdleSince[barracks.id()];
			else if (!Number.isFinite(Number(this.trainerIdleSince[barracks.id()])))
				this.trainerIdleSince[barracks.id()] = now;

			const isAnchor = barracks.id() === anchorId;
			const source = this.firstBarracksSoldierBatchQueued ? "barracks-auto" : "barracks-opening";
			const requested = militaryBatch;
			const depth = this.firstBarracksSoldierBatchQueued ? Math.max(1, Number(policy.expertProductionQueueDepth) || 2) : 1;
			// IT14.69: even the first Barracks batch may sit as an unfunded standby order.
			// This makes an empty completed trainer an explicit queue reservation rather than
			// a 30-100 second silent gap while resources fluctuate.
			if (this.queueExpertSoldierBatch(gameState, queues, barracks, source, requested, depth, true))
			{
				const since = Number(this.trainerIdleSince[barracks.id()]);
				const gap = Number.isFinite(since) ? now - since : 0;
				if (gap > 2)
					aiWarn("[EXPERT-TRAIN] trainer-gap trainer=" + barracks.id() + " seconds=" + gap.toFixed(1));
				if (this.firstBarracksSoldierBatchQueued)
					aiWarn("[EXPERT-TRAIN] auto-queue trainer=" + barracks.id() + " depth=" +
						this.expertSoldierWorkCount(queues, barracks) + "/" + depth);
				delete this.trainerIdleSince[barracks.id()];
				if (source === "barracks-opening")
					this.firstBarracksSoldierBatchQueued = true;
			}
		}

		// IT14.95: a completed Athens Cleruchy is also a forward military production
		// building, not a one-time territorial marker. Dynamically inspect its live
		// trainable CitizenSoldier roster and keep a shallow current+next queue just like
		// a Barracks. This intentionally does not alter Cleruchy placement/expansion logic.
		if (gameState.getPlayerCiv() === "athen")
		{
			const cleruchyType = gameState.applyCiv(BUILDING_SPECS.cleruchy.template);
			const cleruchies = this.structuresByTemplate(gameState, cleruchyType).sort((a, b) => a.id() - b.id());
			for (const cleruchy of cleruchies)
			{
				const depth = Math.max(2, Number(policy.expertCleruchyProductionQueueDepth) || 2);
				const batch = Math.max(2, Math.min(3, militaryBatch, Number(policy.expertCleruchyTrainingBatch) || 2));
				this.pruneUnfundedStandbySoldierPlans(gameState, queues, cleruchy);
				const now = Number(gameState.ai.elapsedTime) || 0;
				const workDepth = this.expertSoldierWorkCount(queues, cleruchy);
				if (workDepth > 0)
					delete this.trainerIdleSince[cleruchy.id()];
				else if (!Number.isFinite(Number(this.trainerIdleSince[cleruchy.id()])))
					this.trainerIdleSince[cleruchy.id()] = now;
				if (this.queueExpertSoldierBatch(gameState, queues, cleruchy, "cleruchy-auto", batch, depth, true))
				{
					const since = Number(this.trainerIdleSince[cleruchy.id()]);
					const gap = Number.isFinite(since) ? now - since : 0;
					if (gap > 2)
						aiWarn("[EXPERT-TRAIN] cleruchy-gap trainer=" + cleruchy.id() + " seconds=" + gap.toFixed(1));
					aiWarn("[EXPERT-TRAIN] cleruchy-auto trainer=" + cleruchy.id() + " batch=" + batch + " depth=" +
						this.expertSoldierWorkCount(queues, cleruchy) + "/" + depth);
					delete this.trainerIdleSince[cleruchy.id()];
				}
			}
		}
	}

	trainingExecution(gameState, cc)
	{
		const template = this.HQ.findBestTrainableUnit(gameState, ["Support+Worker"], [["costsResource", 1, "food"]]);
		if (!template || !cc) return undefined;
		const civilians = [...gameState.getOwnUnits().values()].filter(ent => ent && hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier")).length;
		const trainedOrdinal = Math.max(1, civilians - 4 + 1);
		let rallyGeneric;
		if (this.rushWood?.active || trainedOrdinal <= 3) rallyGeneric = "wood";
		else if (trainedOrdinal <= 6) rallyGeneric = "food";
		else if (this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode === "food_recovery") rallyGeneric = "food";
		else if (this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode === "wood_release") rallyGeneric = "wood";
		else rallyGeneric = "food";
		const rallyTarget = this.trainingRallyTarget(gameState, cc, rallyGeneric);
		return {
			"template": template, "trainerId": cc.id(),
			"metadata": { "role": Worker.ROLE_WORKER, "base": 0, "support": true,
				"expertRallyJob": rallyGeneric, "expertRallyTarget": rallyTarget && rallyTarget.id(), "expertRallyCommand": "gather" }
		};
	}

	newTaskId(kind)
	{
		this.taskCounters[kind] = Number(this.taskCounters[kind] || 0) + 1;
		return `expert:${kind}:${this.taskCounters[kind]}`;
	}

	fieldRequestAt(gameState, farmPosition, farmsteadId, hubKind = "farmstead")
	{
		const geometry = readTemplateGeometry(gameState, "field");
		const farmGeom = readTemplateGeometry(gameState, hubKind);
		const farm = Number.isFinite(Number(farmsteadId)) && Number(farmsteadId) >= 0 ?
			gameState.getEntityById(Number(farmsteadId)) : undefined;
		const farmAngle = farm && farm.angle && Number.isFinite(Number(farm.angle())) ? Number(farm.angle()) : EXPERT_FARM_ANGLE;
		return {
			"kind": "field",
			// IT14.81: Fields inherit their Farmstead's real rotation and all candidate
			// packing is calculated in that rotated local coordinate system.
			"angle": farmAngle,
			"anchorAngle": farmAngle,
			"anchor": farmPosition,
			"farmsteadId": farmsteadId,
			"foodHubId": farmsteadId,
			"foodHubKind": hubKind,
			"anchorHalfExtents": farmGeom.halfExtents || { "width": farmGeom.radius, "depth": farmGeom.radius },
			"templateHalfExtents": geometry.halfExtents || { "width": geometry.radius, "depth": geometry.radius },
			"templateRadius": geometry.radius,
			"gap": 0.0,
			"gaps": [0.0, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0],
			"maxBorderGap": 2.0,
			"edgeSamples": 15
		};
	}

	exhaustiveFieldCandidates(request)
	{
		if (!request || !Array.isArray(request.anchor))
			return [];
		const anchor = request.anchor;
		const farm = request.anchorHalfExtents || { "width": 5, "depth": 5 };
		const field = request.templateHalfExtents || { "width": 14, "depth": 14 };
		const angle = Number.isFinite(Number(request.angle)) ? Number(request.angle) : EXPERT_FARM_ANGLE;
		const spanU = Math.max(1, Number(farm.width) + Number(field.width));
		const spanV = Math.max(1, Number(farm.depth) + Number(field.depth));
		const maxGap = Math.max(0, Number.isFinite(Number(request.maxBorderGap)) ? Number(request.maxBorderGap) : 2.0);
		const out = [];
		const seen = new Set();
		const pushLocal = (u, v) =>
		{
			if (!Number.isFinite(u) || !Number.isFinite(v))
				return;
			const world = expertLocalToWorld(anchor, u, v, angle);
			const key = world[0].toFixed(3) + ":" + world[1].toFixed(3);
			if (seen.has(key))
				return;
			seen.add(key);
			out.push(world);
		};

		// IT14.81: dense fallback scans the four LOCAL faces of the rotated Farmstead.
		// The perpendicular edge gap never exceeds the same 2m contract; only tangential
		// alignment changes, exactly like a human sliding a Field along a Farmstead wall.
		const tangentStep = Math.max(0.75, Math.min(1.5, Math.min(Number(field.width) || 2, Number(field.depth) || 2) / 5));
		const gapStep = maxGap <= 1.0 ? 0.25 : 0.5;
		const gaps = [];
		for (let gap = 0; gap <= maxGap + 0.001; gap += gapStep)
			gaps.push(Number(gap.toFixed(2)));
		if (!gaps.length || Math.abs(gaps[gaps.length - 1] - maxGap) > 0.001)
			gaps.push(maxGap);

		const tangentValues = span =>
		{
			const values = [0];
			for (let d = tangentStep; d <= span + 0.001; d += tangentStep)
			{
				values.push(d);
				values.push(-d);
			}
			return values;
		};
		const alongV = tangentValues(spanV);
		const alongU = tangentValues(spanU);
		for (const gap of gaps)
		{
			for (const v of alongV)
			{
				pushLocal(+spanU + gap, v);
				pushLocal(-spanU - gap, v);
			}
			for (const u of alongU)
			{
				pushLocal(u, +spanV + gap);
				pushLocal(u, -spanV - gap);
			}
		}

		// Small compact corner probes, still within maxBorderGap in local edge space.
		for (let gu = 0; gu <= maxGap + 0.001; gu += 0.5)
			for (let gv = 0; gv <= maxGap + 0.001; gv += 0.5)
			{
				if (Math.hypot(gu, gv) > maxGap + 0.001)
					continue;
				for (const su of [-1, 1])
					for (const sv of [-1, 1])
						pushLocal(su * (spanU + gu), sv * (spanV + gv));
			}
		return out;
	}
	overlapsPendingField(position, angle, half)
	{
		for (const [task, pending] of Object.entries(this.pendingFieldPositions))
			if (Array.isArray(pending) && fieldIntersects(position, angle, half, pending,
			    this.pendingFieldAngles?.[task] ?? EXPERT_FARM_ANGLE, half))
				return true;
		return false;
	}

	fieldSlotsAt(gameState, farmPosition, farmsteadId, accessIndex, shared = undefined, slotLimit = undefined, maxBorderGapOverride = undefined, hubKind = "farmstead", exhaustiveSearch = false, probe = undefined)
	{
		if (!Array.isArray(farmPosition))
			return [];
		const policy = mergePolicy();
		const request = this.fieldRequestAt(gameState, farmPosition, farmsteadId, hubKind);
		if (Number.isFinite(Number(maxBorderGapOverride)))
		{
			const limit = Math.max(0, Number(maxBorderGapOverride));
			request.maxBorderGap = limit;
			request.gaps = [];
			const step = limit <= 1.5 ? 0.25 : 0.5;
			for (let gap = 0; gap <= limit + 0.001; gap += step)
				request.gaps.push(Number(gap.toFixed(2)));
			if (limit > 4.0)
				request.allowWideTangents = true;
		}
		const fieldGeom = shared && shared.fieldGeom || readTemplateGeometry(gameState, "field");
		const ports = shared && shared.ports || createPetraPlacementPorts(gameState, "field", {
			"HQ": this.HQ,
			"createObstructionMap": createObstructionMap,
			"accessIndex": accessIndex,
			"exactOrientedFootprint": true
		});
		let candidates = generatePlacementCandidates(request);
		if (exhaustiveSearch)
			candidates = candidates.concat(this.exhaustiveFieldCandidates(request));
		const fieldHalf = request.templateHalfExtents;
		const farmHalf = request.anchorHalfExtents;
		const spanU = Number(farmHalf.width) + Number(fieldHalf.width);
		const spanV = Number(farmHalf.depth) + Number(fieldHalf.depth);
		const farmAngle = Number.isFinite(Number(request.angle)) ? Number(request.angle) : EXPERT_FARM_ANGLE;
		const maxBorderGapForEnvelope = Number.isFinite(Number(request.maxBorderGap)) ? Number(request.maxBorderGap) : 2.0;

		// IT14.81: all compact Fields in a district share the Farmstead angle.  Compare
		// them in that LOCAL frame, not world X/Z.  With Static-obstruction dimensions
		// this matches the same tight packing a human construction command accepts.
		const footprintOverlap = (a, b) =>
		{
			if (!Array.isArray(a) || !Array.isArray(b))
				return false;
			const local = expertWorldToLocal(b, a, farmAngle);
			const epsilon = 0.001;
			return Math.abs(local[0]) < 2 * Number(fieldHalf.width) - epsilon &&
				Math.abs(local[1]) < 2 * Number(fieldHalf.depth) - epsilon;
		};
		// Built Fields and real foundations are already represented in Petra's live
		// obstruction map. Only unmaterialized pending slots need a manual conflict guard.
		const hasPending = Object.keys(this.pendingFieldPositions).length > 0;
		const now = Number(gameState.ai.elapsedTime) || 0;
		this.failedFieldPositions = (this.failedFieldPositions || []).filter(item => item && Array.isArray(item.position) && Number(item.until) > now);
		const failedPositions = this.failedFieldPositions.filter(item => !Number.isFinite(Number(item.farmsteadId)) || Number(item.farmsteadId) === Number(farmsteadId)).map(item => item.position);
		const selected = [];
		const legal = [];
		const limit = Math.max(1, Math.floor(Number(slotLimit) || policy.fieldsPerFarmstead));
		const reject = reason => {
			if (probe)
				probe[reason] = (probe[reason] || 0) + 1;
			return false;
		};
		const accept = (position, intent) => {
			if (hasPending && this.overlapsPendingField(position, intent.angle, fieldHalf))
				return reject("pending");
			if (failedPositions.some(pos => SquareVectorDistance(position, pos) < 9))
				return reject("cooldown");
			if (!ports.snapToLegalPosition(position, intent))
				return reject("obstruction");
			if (this.HQ.territoryMap.getOwner(position) !== PlayerID)
				return reject("territory");
			if (gameState.ai.accessibility.getAccessValue(position) !== accessIndex)
				return reject("access");
			if (ports.isDangerous && ports.isDangerous(position, fieldGeom.radius, intent))
				return reject("danger");
			return true;
		};
		for (const position of candidates)
		{
			if (!accept(position, request))
				continue;
			const [u, v] = expertWorldToLocal(farmPosition, position, farmAngle);
			const dx = Math.abs(u) - spanU, dz = Math.abs(v) - spanV;
			if ((dx < -0.001 && dz < -0.001) ||
			    Math.hypot(Math.max(0, dx), Math.max(0, dz)) > maxBorderGapForEnvelope + 0.001)
			{
				reject("spacing");
				continue;
			}
			legal.push(position);
			if (!selected.some(p => footprintOverlap(position, p)))
				selected.push(position);
			if (selected.length === limit)
				return selected;
		}
		const layout = bestFieldLayout(legal, selected, limit, footprintOverlap, farmsteadId < 0 ? 5 : 20);
		if (layout.length || !probe || farmsteadId < 0)
			return layout;

		// Only a built farmstead with no compact option gets a wider search.
		// Return one exact angle at a time, then re-evaluate after reservation.
		for (const gap of [0.5, 2, 3, 4, 5, 6])
			for (const turn of [0, Math.PI / 8, -Math.PI / 8, Math.PI / 4])
			{
				if (!turn && gap <= 2)
					continue;
				const intent = { ...request, angle: farmAngle + turn };
				const c = Math.abs(Math.cos(turn)), s = Math.abs(Math.sin(turn));
				const x = farmHalf.width + fieldHalf.width * c + fieldHalf.depth * s;
				const z = farmHalf.depth + fieldHalf.depth * c + fieldHalf.width * s;
				for (const sign of [1, -1])
					for (const fraction of [0, 0.5, -0.5, 1, -1, 0.25, -0.25, 0.75, -0.75])
						for (const [u, v] of [[sign * (x + gap), fraction * z], [fraction * x, sign * (z + gap)]])
						{
							const pos = expertLocalToWorld(farmPosition, u, v, farmAngle);
							if (!accept(pos, intent))
								continue;
							const distance = fieldEdgeGap(farmPosition, farmAngle, farmHalf, pos, intent.angle, fieldHalf);
							if (distance > 6.001)
							{
								reject("spacing");
								continue;
							}
							probe.angle = intent.angle;
							probe.gap = distance;
							return [pos];
						}
			}
		return [];
	}

	geometricFieldPackingSlotsAt(gameState, farmPosition, farmsteadId, accessIndex, hubKind = "farmstead")
	{
		if (!Array.isArray(farmPosition))
			return [];
		const request = this.fieldRequestAt(gameState, farmPosition, farmsteadId, hubKind);
		request.gaps = [0.0];
		request.maxBorderGap = 0.0;
		// generateFieldCandidates starts with one complete clockwise pinwheel. These are
		// the exact four compact positions we want to preserve for future use even when
		// berries/fruit currently occupy one of them. Do NOT run the obstruction snap: this
		// is a geometric/territory diagnostic, not a claim that the Field is buildable now.
		return generatePlacementCandidates(request).slice(0, 4).filter(position =>
			Array.isArray(position) && position.length >= 2 && position.every(Number.isFinite) &&
			this.HQ.territoryMap.getOwner(position) === PlayerID &&
			gameState.ai.accessibility.getAccessValue(position) === accessIndex);
	}

	farmCapacitySnapshot(gameState, accessIndex)
	{
		const policy = mergePolicy();
		// An update can ask several times. Reuse the snapshot only within this
		// simulation turn and invalidate immediately on reservations or retries.
		const turn = gameState.ai.playedTurn;
		const key = Number.isFinite(turn) ? JSON.stringify([turn, accessIndex, this.pendingFieldPositions,
			this.pendingFieldAngles, this.failedFieldPositions]) : undefined;
		if (key && this.fieldScanCache?.key === key)
			return this.fieldScanCache.value;
		const farms = this.builtByClass(gameState, "Farmstead");
		// IT14.46: fields belong to farmsteads. Markets may accept food, but treating them
		// as farm hubs created isolated fields with no coherent permanent-food district.
		const foodHubs = farms.map(farm => ({ "entity": farm, "kind": "farmstead" }));
		// IT14.82: only an actual foundation is pending capacity. An issued plan that the
		// simulation has not materialized must never make the farm network look healthier.
		const committedFields = this.builtByClass(gameState, "Field").length + this.foundationsByClass(gameState, "Field").length;
		if (!foodHubs.length)
			return { "known": true, "supportedFieldSlots": committedFields, "openFieldSlots": 0, "hubs": [] };
		let shared;
		try
		{
			const hubGeomByKind = { "farmstead": readTemplateGeometry(gameState, "farmstead") };
			shared = {
				"ports": createPetraPlacementPorts(gameState, "field", {
					"HQ": this.HQ,
					"createObstructionMap": createObstructionMap,
					"accessIndex": accessIndex,
					"exactOrientedFootprint": true
				}),
				"fieldGeom": readTemplateGeometry(gameState, "field"),
				"hubGeomByKind": hubGeomByKind
			};
		}
		catch (e)
		{
			return { "known": false, "supportedFieldSlots": committedFields, "openFieldSlots": 0, "hubs": [] };
		}
		const hubs = [];
		let openFieldSlots = 0;
		let maxSaturatedHubFields = 0;
		const builtFields = this.builtByClass(gameState, "Field");

		// IT14.27: a field belongs to its NEAREST farmstead for capacity accounting.
		// The old 42m-radius count could credit the same field to two nearby food districts,
		// making both hubs appear more saturated than they really were.
		const fieldHome = new Map();
		for (const field of builtFields)
		{
			if (!entityPosition(field))
				continue;
			let bestHub;
			let bestDistance = Infinity;
			for (const candidate of foodHubs)
			{
				const candidateHub = candidate.entity;
				if (!entityPosition(candidateHub))
					continue;
				const distance = SquareVectorDistance(field.position(), candidateHub.position());
				if (distance < bestDistance)
				{
					bestDistance = distance;
					bestHub = candidateHub;
				}
			}
			if (bestHub && bestDistance <= 60*60)
				fieldHome.set(field.id(), bestHub.id());
		}
		for (const descriptor of foodHubs)
		{
			const farm = descriptor.entity;
			const hubKind = descriptor.kind;
			const builtFieldCount = builtFields.filter(field => fieldHome.get(field.id()) === farm.id()).length;
			const remainingTarget = existingFarmsteadProbeBudget(builtFieldCount,
				policy.fieldsPerFarmstead, policy.existingFarmsteadProbeLimit);
			const touchGap = Math.max(0, Math.min(2.0, Number(policy.existingFarmsteadReuseMaxBorderGap) || 2.0));
			let idealSlots = remainingTarget > 0 ? this.fieldSlotsAt(gameState, farm.position(), farm.id(), accessIndex, shared,
				remainingTarget, touchGap, hubKind, false) : [];
			let slots = idealSlots;
			const probe = {};
			// IT14.79: before declaring an EXISTING Farmstead full, run the dense local
			// perimeter probe. This is deliberately separate from new-hub scoring: a built
			// dropsite may have a non-pretty but perfectly legal fourth Field that a human
			// would use, and we should use it before buying another Farmstead.
			if ((remainingTarget > idealSlots.length && builtFieldCount + idealSlots.length < policy.fieldsPerFarmstead) ||
			    (remainingTarget > 0 && !idealSlots.length))
			{
				const exhaustiveSlots = this.fieldSlotsAt(gameState, farm.position(), farm.id(), accessIndex, shared,
					remainingTarget, touchGap, hubKind, true, probe);
				if (exhaustiveSlots.length > slots.length)
					slots = exhaustiveSlots;
			}
			const fieldGapLimit = probe.angle === undefined ? touchGap : 6;
			if (remainingTarget && (!slots.length || probe.angle !== undefined))
			{
				this.fieldReportAt = this.fieldReportAt || {};
				const now = gameState.ai.elapsedTime;
				if (now - (this.fieldReportAt[farm.id()] ?? -99999) >= 45)
				{
					this.fieldReportAt[farm.id()] = now;
					aiWarn("[EXPERT-FIELD] hub=" + farm.id() + " built=" + builtFieldCount +
						" open=" + slots.length + " probe=" + JSON.stringify(probe));
				}
			}
			let homeDemand = 0;
			if (hubKind === "farmstead")
				for (const worker of gameState.getOwnUnits().values())
				{
					if (!worker || !worker.getMetadata || !hasClass(worker, "Civilian") || hasClass(worker, "CitizenSoldier"))
						continue;
					if (Number(worker.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD)) !== farm.id())
						continue;
					const lock = Number(worker.getMetadata(PlayerID, FARM_LOCK));
					if (!Number.isFinite(lock))
						++homeDemand;
				}
			const geometricPackingSlots = this.geometricFieldPackingSlotsAt(gameState, farm.position(), farm.id(), accessIndex, hubKind);
			hubs.push({ "farm": farm, "hubKind": hubKind, "slots": slots, "builtFieldCount": builtFieldCount, fieldGapLimit, fieldAngle: probe.angle, homeDemand,
				"idealSlotCount": idealSlots.length, "exhaustiveSlotCount": slots.length,
				"geometricPackingSlotCount": geometricPackingSlots.length });
			openFieldSlots += slots.length;
			if (!slots.length)
				maxSaturatedHubFields = Math.max(maxSaturatedHubFields, builtFieldCount);
		}
		const value = {
			"known": true,
			"supportedFieldSlots": committedFields + openFieldSlots,
			"openFieldSlots": openFieldSlots,
			"maxSaturatedHubFields": maxSaturatedHubFields,
			"hubs": hubs
		};
		if (key)
			this.fieldScanCache = { key, value };
		return value;
	}

	farmsteadForNextField(gameState, accessIndex, offset = 0, requiredFarmsteadId = undefined)
	{
		const snapshot = this.farmCapacitySnapshot(gameState, accessIndex);
		const usable = snapshot.hubs.filter(hub => hub.slots.length &&
			(!Number.isFinite(Number(requiredFarmsteadId)) || hub.farm.id() === Number(requiredFarmsteadId)));
		if (!usable.length)
			return undefined;
		usable.sort((a, b) => {
			// A natural-food district with stranded home workers gets first claim on the
			// next field. Otherwise distribute work across the least used hubs.
			const da = Number(a.homeDemand) || 0;
			const db = Number(b.homeDemand) || 0;
			const ca = Number(a.builtFieldCount) || 0;
			const cb = Number(b.builtFieldCount) || 0;
			const pending = hub => this.activeFieldTasks.filter(id =>
				this.activeTaskBuildIntent[id]?.farmsteadId === hub.farm.id()).length;
			return db - da || (ca + pending(a)) - (cb + pending(b)) ||
				b.slots.length - a.slots.length || a.farm.id() - b.farm.id();
		});
		// Re-evaluate after each field is prepared. pendingFieldPositions immediately
		// removes the chosen slot, so capacity_2/3 can safely keep filling the same hub
		// until it is actually full instead of artificially fanning across farmsteads.
		return usable[0];
	}

	resourceFootprints(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const out = [];
		for (const generic of ["stone", "metal", "food"])
			for (const supply of gameState.getResourceSupplies(generic).values())
			{
				const pos = entityPosition(supply);
				if (!pos || getLandAccess(gameState, supply) !== accessIndex || this.HQ.territoryMap.getOwner(pos) !== PlayerID ||
				    !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0) continue;
				if (generic === "food" && (hasClass(supply, "Field") || hasClass(supply, "Animal"))) continue;
				const amount = Number(supply.resourceSupplyAmount()) || 0;
				const min = generic === "food" ? policy.resourceFootprintMinimumFoodRemaining : policy.resourceFootprintMinimumMineralRemaining;
				if (amount < min) continue;
				out.push({ position: pos, radius: generic === "food" ? policy.resourceFootprintFoodClearance : policy.resourceFootprintMineralClearance });
			}
		return out;
	}

	placementRequest(gameState, action, cc, accessIndex, foodObservation)
	{
		const kind = action.kind;
		const placementFailureKey = kind + ":" + (action.role || "primary");
		const placementFailures = Number(this.placementFailureCounts[placementFailureKey] || 0);
		const placementDoctrine = this.ensureStrategicDoctrine(gameState);
		const p3BoomPlacement = placementDoctrine && placementDoctrine.id === "p3_boom_all_in";
		const urgentFinishingPlacement = kind === "arsenal" &&
			(action.role === "finishing_siege" || action.role === "broken_p2_siege");
		const strategicFallback = (urgentFinishingPlacement ||
			placementFailures >= mergePolicy().strategicPlacementFallbackAfterFailures) &&
			(kind === "barracks" || kind === "forge" || kind === "market" || kind === "temple" || kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion" || kind === "cleruchy");
		const taskId = kind === "field" ? this.newTaskId(kind) : (this.activeTaskByKind[kind] || this.newTaskId(kind));
		let request;
		const geometry = readTemplateGeometry(gameState, kind);
		const claim = kind === "storehouse" && action.role === "expansion" && placementFailures % 2 === 0 &&
			this.borderWoodStorehouse(gameState, cc.position(), accessIndex);
		if (kind === "storehouse" && (action.role || "primary") === "primary" &&
		    this.builtByClass(gameState, "Storehouse").length === 0)
		{
			if (!this.initialWoodSelection || !this.initialWoodSelection.position)
			{
				const opening = this.borderWoodStorehouse(gameState, cc.position(), accessIndex, true);
				if (!opening)
					return undefined;
				request = { ...opening, kind, templateRadius: geometry.radius, resourceGeneric: "wood",
					openingStorehouse: true, storehouseFarmEdgeRelax: true, ccAnchor: cc.position() };
			}
			else
			{
				const recovery = Math.max(0, Number(this.openingStorehouseRecoveryCount) || 0,
					Number(this.placementFailureCounts["storehouse:primary"]) || 0);
				const rawSites = [this.initialWoodSelection, ...(this.initialWoodSelection.ranked || [])]
					.filter(site => site && Array.isArray(site.position));
				const seenSites = new Set();
				const ranked = rawSites.filter(site => {
					const key = site.position[0].toFixed(2) + ":" + site.position[1].toFixed(2);
					if (seenSites.has(key)) return false;
					seenSites.add(key); return true;
				}).slice(0, recovery >= 2 ? 8 : recovery >= 1 ? 4 : 1);
				const distances = recovery >= 2 ? [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40] :
					recovery >= 1 ? [0, 4, 8, 12, 16, 20, 24, 28, 32, 36] : [0, 4, 8, 12, 16, 20, 24, 28, 32];
				const angleCount = recovery >= 2 ? 48 : 32;
				const candidates = [];
				const candidateWoodSites = [];
				for (const site of ranked)
				{
					if (Array.isArray(site.legalStorehousePosition))
					{
						candidates.push([...site.legalStorehousePosition]);
						candidateWoodSites.push({ ...site, "resourcePoints": this.resourcePlacementPoints(gameState, site.treeIds || []) });
					}
					const siteCandidates = initialStorehousePlacementCandidates({ "action": "SELECT_INITIAL_WOODSITE", ...site }, { distances, angleCount });
					candidates.push(...siteCandidates);
					for (let i = 0; i < siteCandidates.length; ++i)
						candidateWoodSites.push({ ...site, "resourcePoints": this.resourcePlacementPoints(gameState, site.treeIds || []) });
				}
				request = {
					kind, "templateRadius": geometry.radius, candidates, candidateWoodSites,
					"worksiteAnchor": ranked[0].position, "selectedTreeIds": [...(ranked[0].treeIds || [])],
					"resourcePoints": this.resourcePlacementPoints(gameState, ranked[0].treeIds || []),
					// IT14.72: the opening Storehouse is a wood-edge building, not a farm-
					// district building. Score legal candidates away from the berry/future-
					// field core while keeping the same selected wood patch.
					"openingStorehouse": true,
					// The opening Storehouse may use the Farmstead district edge, but the
					// exact reserved Field rectangles remain protected below.
					"storehouseFarmEdgeRelax": true,
					"foodDistrictAnchor": foodObservation && Array.isArray(foodObservation.center) ? [...foodObservation.center] : undefined,
					"ccAnchor": cc && cc.position ? [...cc.position()] : undefined
				};
				if (recovery > 0)
					aiWarn("[EXPERT-WOOD] opening storehouse recovery=" + recovery + " sites=" + ranked.length +
						" candidates=" + candidates.length);
			}
		}
		else if (kind === "storehouse" && this.builtByClass(gameState, "Storehouse").length === 1 &&
		    (Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastStorehouseCompletedAt) || -99999) <
		    (Number(mergePolicy().openingStorehouseSecondStorehouseGraceSeconds) || 45))
		{
			// IT14.93: do not finish Storehouse #1 and immediately decide the transient
			// zero-cutter handoff means the district failed. Give the selected opening
			// forest time to establish before paying for another dropsite.
			return undefined;
		}
		else if (claim)
		{
			request = { ...claim, kind, templateRadius: geometry.radius, resourceGeneric: "wood",
				minimumAverageDistanceGain: 2, storehouseFarmEdgeRelax: true };
			aiWarn("[EXPERT-WOOD] border storehouse attempt potential=" + claim.amount);
		}
		else if (kind === "storehouse" && action.role === "resource_service")
		{
			const policy = mergePolicy();
			const sourceIds = Array.isArray(action.resourceSourceIds) ? action.resourceSourceIds : [];
			const placementIds = Array.isArray(action.resourcePlacementSourceIds) && action.resourcePlacementSourceIds.length ?
				action.resourcePlacementSourceIds : sourceIds;
			const sources = sourceIds.map(id => gameState.getEntityById(Number(id))).filter(ent => ent && entityPosition(ent));
			let resourcePoints = this.resourcePlacementPoints(gameState, placementIds);
			const massCenter = this.weightedResourceCenter(resourcePoints);
			const anchor = massCenter || (Array.isArray(action.resourceAnchor) ? action.resourceAnchor : cc.position());
			const candidateAnchors = [anchor];
			for (const source of sources.slice(0, 6))
				if (source && entityPosition(source) && !candidateAnchors.some(pos => SquareVectorDistance(pos, source.position()) < 2*2))
					candidateAnchors.push(source.position());
			// An expanded forest mass center can be obstructed while the actual worker
			// edge is open. Search around current cutters as well, without relaxing the
			// final obstruction, territory or resource-corridor checks.
			if (action.resourceGeneric === "wood")
				for (const worker of gameState.getOwnUnits().values())
				{
				const pos = entityPosition(worker);
				if (!pos || !worker.getMetadata || !sourceIds.includes(Number(worker.getMetadata(PlayerID, SUPPLY_ID))) ||
				    candidateAnchors.some(candidate => SquareVectorDistance(candidate, pos) < 6*6))
					continue;
				candidateAnchors.push(pos);
				if (candidateAnchors.length >= 14) break;
				}
			const woodService = action.resourceGeneric === "wood" || action.resourceGeneric === "mixed";
			const distances = woodService ?
				[Math.max(3, geometry.radius + 0.5), geometry.radius + 2.5, geometry.radius + 5.5, geometry.radius + 9.5, geometry.radius + 14.5, geometry.radius + 20.5, geometry.radius + 26.5, geometry.radius + 32.5] :
				[Math.max(3, geometry.radius + 0.5), geometry.radius + 1.5, geometry.radius + 2.5, geometry.radius + 4.0, geometry.radius + 6.0, geometry.radius + 8.0];
			const candidates = [];
			for (const candidateAnchor of candidateAnchors)
				candidates.push(...generatePlacementCandidates({
					"kind": "storehouse", "anchor": candidateAnchor, "toward": cc.position(),
					distances, "angleCount": woodService ? 48 : 32, "templateRadius": geometry.radius
				}));
			const emergency = woodService && (this.woodIncomeStalled || this.phaseWoodCrisis ||
				((Number(gameState.getResources().wood) || 0) <= (Number(policy.woodCrisisImmediateBank) || 250) &&
				 this.actualWorkerOrders(gameState).wood <= (Number(policy.woodCrisisImmediateActiveWorkers) || 2)));
			request = {
				kind, "role": "resource_service", "templateRadius": geometry.radius, candidates,
				"resourceService": true, "resourceGeneric": action.resourceGeneric,
				"pathSources": sources.map(source => source.position()),
				"resourcePoints": resourcePoints,
				"minimumAverageDistanceGain": Number.isFinite(Number(action.minimumAverageDistanceGain)) ? Number(action.minimumAverageDistanceGain) : woodService ?
					(emergency ? Number(policy.storehouseEmergencyMinimumAverageDistanceGain) || 2 : Number(policy.storehouseMinimumAverageDistanceGain) || 5) :
					Number(policy.storehouseMineralMinimumAverageDistanceGain) || 4,
				"worksiteAnchor": anchor, "minimumCCDistance": 0,
				"resourceSourceIds": sourceIds,
				"storehouseFarmEdgeRelax": true
			};
		}
		else if (kind === "storehouse")
		{
			const policy = mergePolicy();
			const current = this.getPrimaryWoodPosition(gameState) || cc.position();
			const currentId = this.primaryWoodWorksite && this.primaryWoodWorksite.entityId;
			const localWorkers = this.woodWorkersForWorksite(gameState, currentId);
			const workerAnchor = centerOf(localWorkers) || this.dominantWoodBuilderCenter(gameState) || current;

			// Identify the actual connected forest around the current dropsite. IT14.9
			// incorrectly summed every tree in a wide circle and called it one patch.
			const liveFront = this.liveWoodCuttingFront(gameState, accessIndex, current, currentId);
			const districtAnchor = liveFront && liveFront.center ? liveFront.center : current;
			const nearby = collectInitialWoodCandidates(gameState, {
				"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
				"territoryMap": this.HQ.territoryMap, "anchorPosition": districtAnchor,
				"accessIndex": accessIndex, "playerId": PlayerID,
				"searchRadius": Math.max(Number(policy.woodClusterSearchRadius) || 0, Number(policy.woodCuttingFrontSearchRadius) || 82),
				"allowNeutralWood": false
			});
			const currentCluster = this.connectedWoodCluster(nearby, districtAnchor, policy.woodClusterLinkDistance);
			// IT14.87: graph connectivity is too literal for economic geography. Add one
			// nearby fringe hop so a small clump just across a narrow tree gap remains part
			// of the same practical district, without recursively merging distant forests.
			const fringeDistance2 = Math.pow(Math.max(Number(policy.woodPracticalDistrictFringeDistance) || 34,
				Number(policy.woodClusterLinkDistance) || 22), 2);
			const connectedIds = new Set(currentCluster.map(tree => tree.id));
			let practicalCluster = currentCluster.length ? nearby.filter(tree => connectedIds.has(tree.id) ||
				currentCluster.some(baseTree => SquareVectorDistance(tree.position, baseTree.position) <= fringeDistance2)) : currentCluster;
			if (liveFront && liveFront.trees && liveFront.trees.length)
			{
				const merged = new Map(practicalCluster.map(tree => [Number(tree.id), tree]));
				for (const tree of liveFront.trees) merged.set(Number(tree.id), tree);
				practicalCluster = [...merged.values()];
			}
			const clusterIds = new Set(practicalCluster.map(tree => tree.id));
			const samePatchAmount = this.woodAmount(practicalCluster);
			const servingStores = Math.max(1, this.storehousesServingWoodCluster(gameState, practicalCluster));
			const requiredWorkers = policy.woodDeepenMinimumWorkers + Math.max(0, servingStores - 1) * policy.woodDeepenExtraWorkersPerStorehouse;
			const requiredWood = policy.woodDeepenMinimumRemaining + Math.max(0, servingStores - 1) * policy.woodDeepenExtraRemainingPerStorehouse;
			// IT14.86: an expansion request near the end of a healthy first forest should
			// improve THAT forest before opening an unrelated second district. The older
			// 1200-wood deepen floor did the opposite of the human pattern: once the line
			// was whittled below the floor, Expert immediately jumped to another forest.
			// Allow one late same-patch helper Storehouse while useful wood remains, then
			// hold that two-dropsite district until it is genuinely close to exhausted.
			const actualWood = this.actualWorkerOrders(gameState);
			const woodBank = Math.max(0, Number(gameState.getResources().wood) || 0);
			const fastWoodCrisis = woodBank <= (Number(policy.woodCrisisImmediateBank) || 250) &&
				Math.max(0, Number(actualWood.wood) || 0) <= (Number(policy.woodCrisisImmediateActiveWorkers) || 2);
			const continuityEmergency = Number(action.priority || 0) >= (Number(policy.phaseWoodRecoveryDropsiteActionPriority) || 125) ||
				this.woodIncomeStalled || this.phaseWoodCrisis || fastWoodCrisis;
			const lateReuseWorkers = Math.max(1, Number(policy.woodSamePatchReuseMinimumWorkers) || 8);
			const lateReuseWood = Math.max(1, Number(policy.woodSamePatchReuseMinimumRemaining) || 450);
			const lateSamePatchReuse = servingStores === 1 && localWorkers.length >= lateReuseWorkers && samePatchAmount >= lateReuseWood;
			const cuttingFrontAdvance = !!(liveFront &&
				liveFront.workers >= (Number(policy.woodCuttingFrontAdvanceMinimumWorkers) || 8) &&
				liveFront.remaining >= (Number(policy.woodCuttingFrontAdvanceMinimumRemaining) || 450) &&
				liveFront.averageDropDistance >= (Number(policy.woodCuttingFrontAdvanceMinimumDropDistance) || 14));
			let ranked = [];
			let mode = "new_patch";
			let improvement = 0;

			if (practicalCluster.length && ((localWorkers.length >= requiredWorkers && samePatchAmount >= requiredWood) || lateSamePatchReuse || cuttingFrontAdvance))
			{
				const selection = selectInitialWoodWorksite(practicalCluster, workerAnchor, { "radius": 30, "approachWeight": 5 });
				if (selection && selection.position)
				{
					improvement = this.weightedWoodDistance(practicalCluster, current) - this.weightedWoodDistance(practicalCluster, selection.position);
					if (improvement >= policy.woodDeepenMinimumDistanceImprovement)
					{
						const minimumDeepenWood = lateSamePatchReuse || cuttingFrontAdvance ? lateReuseWood :
							Math.max(900, Number(policy.woodDeepenMinimumRemaining) || 1200);
						ranked = (selection.ranked && selection.ranked.length ? selection.ranked : [selection])
							.filter(site => site && site.position && this.HQ.territoryMap.getOwner(site.position) === PlayerID &&
								Math.max(0, Number(site.localWoodAmount) || 0) >= minimumDeepenWood &&
								SquareVectorDistance(site.position, current) >= policy.woodStorehouseMinimumSpacing * policy.woodStorehouseMinimumSpacing)
							.slice(0, 8);
						mode = ranked.length ? "deepen_patch" : mode;
					}
				}
			}

			if (!ranked.length)
			{
				// IT14.89: "finish this district" becomes a real hold only when LIVE evidence
				// says the current district is healthy: plenty of wood, a serving dropsite,
				// multiple active cutters, and no measured stall/crisis. This is intentionally
				// different from IT14.86's graph-connectivity veto; the moment delivery/active
				// cutters collapse, continuityEmergency/primary health releases the next forest.
				const districtHealth = this.primaryWoodDistrictHealth(gameState, accessIndex);
				if (!continuityEmergency && districtHealth.healthy)
				{
					if ((Number(gameState.ai.elapsedTime) || 0) - (Number(this.lastWoodDriftHoldDiag) || -99999) >= 8)
					{
						this.lastWoodDriftHoldDiag = Number(gameState.ai.elapsedTime) || 0;
						aiWarn("[EXPERT-WOOD] HOLD healthy serviced district wood=" + Math.round(districtHealth.remaining) +
							" active=" + districtHealth.activeWorkers + " stores=" + districtHealth.stores + " action=no-new-forest");
					}
					return undefined;
				}
				if (practicalCluster.length)
					aiWarn("[EXPERT-WOOD] release serviced district practicalWood=" + Math.round(samePatchAmount) +
						" active=" + districtHealth.activeWorkers + " emergency=" + continuityEmergency);

				// If the practical district cannot be improved AND is no longer economically
				// healthy, search a real in-territory forest. Crisis still widens the search.
				const all = collectInitialWoodCandidates(gameState, {
					"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
					"territoryMap": this.HQ.territoryMap, "anchorPosition": workerAnchor,
					"accessIndex": accessIndex, "playerId": PlayerID, "searchRadius": continuityEmergency ? 320 : 240
				}).filter(tree => !clusterIds.has(tree.id));
			const selection = selectInitialWoodWorksite(all, workerAnchor, {
				"continuationLinkDistance": Number(policy.openingWoodContinuationLinkDistance) || 28,
				"continuationReach": Number(policy.openingWoodContinuationReach) || 110,
				"continuationWeight": Number(policy.openingWoodContinuationWeight) || 0.65
			});
				if (!selection || !selection.position)
					return undefined;
				const forecastWood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
				const bridgeWood = !!(forecastWood && forecastWood.status === "critical" &&
					forecastWood.ownAccessible <= (Number(policy.resourceForecastBridgeWoodAccessibleCeiling) || 650));
				const minimumDistrictWood = bridgeWood ?
					Math.max(1, Number(policy.resourceForecastBridgeWoodMinimumAmount) || 120) : continuityEmergency ?
					Math.max(1, Number(policy.woodEmergencyNewDistrictMinimumAmount) || 350) :
					Math.max(1, Number(policy.woodNewDistrictMinimumAmount) || 600);
				ranked = (selection.ranked && selection.ranked.length ? selection.ranked : [selection])
					.filter(site => site && site.position && this.HQ.territoryMap.getOwner(site.position) === PlayerID &&
						Math.max(0, Number(site.forestWoodAmount || site.localWoodAmount) || 0) >= minimumDistrictWood)
					.slice(0, 8);
				// IT15.8.41: sparse palms and other fragmented biomes may be one useful
				// economic district even though graph connectivity divides them into several
				// sub-threshold forests. During a real wood shortage, aggregate nearby legal
				// fragments around the best site; the ordinary minimum remains unchanged.
				if (!ranked.length && forecastWood && forecastWood.status === "critical" &&
				    (Number(gameState.getResources().wood) || 0) <= (Number(policy.fragmentedWoodEmergencyBank) || 200))
				{
					const radius = Math.max(35, Number(policy.fragmentedWoodDistrictRadius) || 75);
					const nearbyFragments = all.filter(tree => tree && Array.isArray(tree.position) &&
						SquareVectorDistance(tree.position, selection.position) <= radius * radius);
					const combinedWood = nearbyFragments.reduce((sum, tree) => sum + Math.max(0, Number(tree.remaining) || 0), 0);
					const emergencyMinimum = Math.max(100, Number(policy.fragmentedWoodDistrictMinimumAmount) || 350);
					if (combinedWood >= emergencyMinimum)
					{
						ranked = [{ ...selection, treeIds: nearbyFragments.map(tree => tree.id),
							localWoodAmount: combinedWood, forestWoodAmount: combinedWood }];
						aiWarn("[EXPERT-WOOD] aggregate-fragments wood=" + Math.round(combinedWood) +
							" pieces=" + nearbyFragments.length + " bank=" + Math.round(Number(gameState.getResources().wood) || 0));
					}
				}
				if (!ranked.length)
				{
					aiWarn("[EXPERT-WOOD] reject fragment district bestWood=" + Math.round(Number(selection.localWoodAmount) || 0) +
						" forest=" + Math.round(Number(selection.forestWoodAmount || selection.localWoodAmount) || 0) +
						" minimum=" + Math.round(minimumDistrictWood) + " emergency=" + continuityEmergency + " forecastBridge=" + bridgeWood);
					return undefined;
				}
			}

			// Do not spend another 100 wood on a near-empty late forest fragment. A rich
			// neutral frontier should instead become a Cleruchy/Market expansion, and a
			// depleted map should release lumberjacks to other resources rather than build
			// Storehouse #18 for forty wood.
			if (mode === "new_patch" && this.builtByClass(gameState, "Storehouse").length >= 8)
			{
				// `ranked` comes from selectInitialWoodWorksite() and already carries the
				// live summed supply amount. Do not rehydrate tree ids into Entity objects
				// and pass those through woodAmount(), which expects collector records.
				const candidateAmount = Math.max(0, Number(ranked[0].localWoodAmount) || 0);
				if (candidateAmount < 600)
				{
					aiWarn("[EXPERT-WOOD] skip tiny late storehouse patch wood=" + Math.round(candidateAmount) +
						" stores=" + this.builtByClass(gameState, "Storehouse").length);
					return undefined;
				}
			}

			const candidates = [];
			for (const site of ranked)
			{
				const local = initialStorehousePlacementCandidates({ "action": "SELECT_INITIAL_WOODSITE", ...site },
					{ "distances": [0, 4, 6, 8, 10, 12], "angleCount": 16 });
				const outer = initialStorehousePlacementCandidates({ "action": "SELECT_INITIAL_WOODSITE", ...site },
					{ "distances": [14, 18, 22, 26, 30], "angleCount": 32 });
				for (const candidate of [...local, ...outer])
					candidates.push(candidate);
			}
			if (!candidates.length)
				return undefined;
			const resourcePoints = this.resourcePlacementPoints(gameState, ranked[0].treeIds || []);
			request = {
				kind, "templateRadius": geometry.radius, candidates,
				"worksiteAnchor": ranked[0].position, "selectedTreeIds": [...(ranked[0].treeIds || [])],
				"resourceGeneric": "wood", "resourcePoints": resourcePoints,
				"minimumAverageDistanceGain": continuityEmergency ?
					(Number(policy.storehouseEmergencyMinimumAverageDistanceGain) || 2) :
					(Number(policy.storehouseMinimumAverageDistanceGain) || 5),
				"minimumCCDistance": policy.storehouseMinimumCCDistance, "woodExpansionMode": mode,
				// Expansion Storehouses may sit on the edge of a farm district provided they
				// do not consume an actual reserved Field footprint.
				"storehouseFarmEdgeRelax": true
			};
			this.pendingWoodSelectionByTask[taskId] = { ...ranked[0], woodExpansionMode: mode };
			aiWarn("[EXPERT-WOOD] storehouse plan=" + mode + " currentWood=" + Math.round(samePatchAmount) +
				" candidateWood=" + Math.round(Number(ranked[0].localWoodAmount) || 0) +
				" workers=" + localWorkers.length + " stores=" + servingStores + " anchorImprove=" + improvement.toFixed(1));
		}

		else if (kind === "farmstead")
		{
			let anchor = foodObservation.center || cc.position();
			let sourceIds = foodObservation.ids || [];
			if (action.role === "natural_expansion" || action.role === "natural_frontier" || action.role === "wicker_branch" || action.role === "resource_service_food")
			{
				const foodContext = this.foodCaptureContext(gameState, cc, accessIndex);
				const alternative = (action.role === "resource_service_food" || action.role === "natural_frontier") && Array.isArray(action.resourceAnchor) ?
					{ "center": action.resourceAnchor, "ids": Array.isArray(action.resourceSourceIds) ? action.resourceSourceIds : [],
						"remaining": Array.isArray(action.resourceSourceIds) ? action.resourceSourceIds.reduce((sum, id) => {
							const ent = gameState.getEntityById(Number(id));
							return sum + Math.max(0, Number(ent && ent.resourceSupplyAmount && ent.resourceSupplyAmount()) || 0);
						}, 0) : 0 } :
					action.role === "wicker_branch" ? this.postWickerBranchCluster :
					this.alternativeFoodInfo(gameState, foodContext, foodObservation).next;
				if (!alternative || !alternative.center)
					return undefined;
				anchor = alternative.center;
				sourceIds = alternative.ids.filter(id => {
					const supply = gameState.getEntityById(Number(id));
					return supply && entityPosition(supply) && supply.resourceSupplyAmount?.() > 0 &&
						this.HQ.territoryMap.getOwner(supply.position()) === PlayerID &&
						getLandAccess(gameState, supply) === accessIndex;
				});
				if (!sourceIds.length)
					return undefined;
				this.pendingFoodSelectionByTask[taskId] = { ...alternative, ids: sourceIds };
				const foodSources = sourceIds.map(id => gameState.getEntityById(Number(id))).filter(ent => ent && entityPosition(ent));
				const candidates = [];
				// IT14.78: natural expansion had been retrying the SAME 384 candidates forever.
				// Every failed attempt now broadens around both the individual food supplies and
				// the cluster center. The source is already strategically approved; placement
				// must find a practical dropsite rather than demand perfect future farm geometry.
				const branchRecovery = placementFailures;
				const distances = branchRecovery >= 3 ?
					[Math.max(3, geometry.radius + 0.5), geometry.radius + 2.5, geometry.radius + 4.5, geometry.radius + 6.5, geometry.radius + 9.5, geometry.radius + 13.5, geometry.radius + 18.5, geometry.radius + 24.5] :
					branchRecovery >= 1 ?
					[Math.max(3, geometry.radius + 0.5), geometry.radius + 1.5, geometry.radius + 2.5, geometry.radius + 3.5, geometry.radius + 6.5, geometry.radius + 10.5] :
					[Math.max(3, geometry.radius + 0.5), geometry.radius + 1.5, geometry.radius + 2.5, geometry.radius + 3.5];
				for (const source of foodSources)
					candidates.push(...generatePlacementCandidates({
						"kind": "farmstead", "anchor": source.position(), "toward": cc.position(),
						distances, "angleCount": branchRecovery >= 3 ? 64 : branchRecovery >= 1 ? 48 : 24, "templateRadius": geometry.radius
					}));
				if (branchRecovery >= 1 && Array.isArray(anchor))
					candidates.push(...generatePlacementCandidates({
						"kind": "farmstead", "anchor": anchor, "toward": cc.position(),
						"distances": branchRecovery >= 3 ? [6, 10, 14, 18, 22, 26, 30, 34, 38, 44] : [8, 12, 16, 20, 24, 28, 32],
						"angleCount": branchRecovery >= 3 ? 72 : 48, "templateRadius": geometry.radius
					}));
				const naturalPolicy = mergePolicy();
				const naturalExpansionFieldSlots = Math.max(1, Number(naturalPolicy.minimumNaturalExpansionFieldSlots) || 1);
				request = {
					kind, "candidates": candidates, "templateRadius": geometry.radius,
					"fruitPositions": foodSources.map(e => e.position()),
					"pathSources": this.foodPathSources(gameState, sourceIds),
					"naturalExpansionFood": true,
					"resourceServiceFood": action.role === "resource_service_food",
					// Require real field space before buying another berry dropsite.
					"minimumLiveFieldSlots": branchRecovery >= 2 ? 1 : 2,
					"minimumFieldSlots": naturalExpansionFieldSlots,
					"preferredFieldSlots": Math.max(1, Number(naturalPolicy.preferredNaturalExpansionFieldSlots) || 3)
				};
			}
			else if (this.builtByClass(gameState, "Farmstead").length === 0)
			{
				// Completion must hand the same four opening builders directly to these
				// supplies. Without this task-to-cluster record the generic construction
				// release path forgets why they built the Farmstead and may send them to wood.
				this.pendingFoodSelectionByTask[taskId] = {
					"center": Array.isArray(foodObservation.center) ? [...foodObservation.center] : anchor,
					"ids": [...sourceIds],
					"remaining": Math.max(0, Number(foodObservation.remaining) || 0)
				};
				const openingMinimum = placementFailures >= 3 ? 2 : 3;
				// IT14.84: the geometric four-slot diagnostic deliberately ignores live
				// obstructions so berries can later become Field ground. That makes it a bad
				// hard gate by itself: a rock/metal/forest-choked site can also report g4.
				// Require at least one Field that is legal RIGHT NOW and strongly prefer two.
				// Only after repeated genuine placement failures may the opening fall back to
				// zero live slots; the permanent-hub deadlock escape below then guarantees
				// that such a constrained opening cannot poison the rest of the game.
				const openingLiveMinimum = placementFailures >= 4 ? 0 : 1;
				const openingLivePreferred = 3;
				request = {
					kind,
					anchor,
					"toward": cc.position(),
					"distances": [0, 2, 4, 6, 8, 10, 12, 15, 18, 21, 24, 28, 32],
					"angleCount": 64,
					"templateRadius": geometry.radius,
					"pathSources": this.foodPathSources(gameState, sourceIds),
					"openingNaturalFood": true,
					"minimumFieldSlots": openingMinimum,
					"minimumLiveFieldSlots": openingLiveMinimum,
					"preferredLiveFieldSlots": openingLivePreferred,
					"preferredFieldSlots": 4
				};
			}
			else
			{
				// Permanent farm hubs are not chained to the exhausted berry patch.
				// Search a broad own-territory ring around the CC and require live legal
				// field capacity before accepting the hub.
				const failures = this.farmsteadPlacementFailures;
				const policy = mergePolicy();
				// IT14.29: four-field hubs remain the ideal. The IT14.28 replay proved that
				// keeping four as an absolute requirement can deadlock permanent food forever
				// (21 fields wanted, six built, thousands of rejected hub candidates). After
				// several real placement failures, accept a still-useful three-field hub.
				const constrainedOpeningHub = action.role === "farm_hub_constrained";
				const forcedDeadlockHub = action.role === "farm_hub_deadlock";
				const secondBarracksFoodBlock = action.role === "second_barracks_food_block";
				const deadlockEmergency = forcedDeadlockHub && failures >= policy.farmHubDeadlockEmergencyFallbackAfterFailures;
				const fallbackHub = constrainedOpeningHub || forcedDeadlockHub || failures >= policy.farmHubFallbackAfterFailures;
				const requestedSecondSlots = Math.max(1, Number(action.minimumFieldSlotsNeeded) || 1);
				const secondFallbackEvery = Math.max(1, Number(policy.secondBarracksFoodBlockFallbackEveryFailures) || 3);
				const secondFallbackSteps = Math.floor(Math.max(0, failures) / secondFallbackEvery);
				// IT14.71: a DEDICATED permanent farm hub must support at least three
				// touching fields. The 14.70 "missing slots only" fallback sometimes bought
				// one-field farmsteads, wasting wood and making later field geometry worse.
				// The one-Barracks/four-field P2 recovery lane is the anti-deadlock escape;
				// permanent farm infrastructure itself stays compact and worthwhile.
				const secondSlotsAfterFallback = Math.max(3, requestedSecondSlots - secondFallbackSteps);
				const minimumFieldSlots = secondBarracksFoodBlock ?
					secondSlotsAfterFallback : deadlockEmergency ?
					Math.max(3, Number(policy.minimumFarmHubFieldSlotsEmergency) || 3) : fallbackHub ?
					Math.max(3, Number(policy.minimumFarmHubFieldSlotsFallback) || 3) : Math.max(3, Number(policy.minimumFarmHubFieldSlots) || 4);
				request = {
					kind,
					"role": action.role || "farm_hub",
					"anchor": cc.position(),
					"toward": anchor,
					// IT14.5 proved that a compact-ring-only search can deadlock permanent food.
					// Expand progressively into owned territory rather than rejecting candidates
					// forever while civilians idle. The 30m hub-spacing contract remains intact.
					"distances": secondBarracksFoodBlock ?
						(failures >= 6 ?
							[20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 104, 112, 120, 128, 136, 144, 152, 160] :
						 failures >= 3 ?
							[24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 104, 112, 120, 128, 136, 144] :
							[28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 104, 112, 120]) :
						(forcedDeadlockHub && failures >= 1) || failures >= 4 ?
						[24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 104, 112, 120, 128, 136, 144, 152] :
						[28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96],
					"angleCount": secondBarracksFoodBlock ? (failures >= 3 ? 64 : 48) :
						((forcedDeadlockHub && failures >= 1) || failures >= 4 ? 48 : 32),
					"templateRadius": geometry.radius,
					"minimumCCDistance": policy.farmHubMinimumCCDistance,
					"pathSources": [],
					"minimumFieldSlots": minimumFieldSlots,
					"preferredFieldSlots": secondBarracksFoodBlock ? Math.max(3, requestedSecondSlots) : Math.max(4, minimumFieldSlots),
					"preferredFarmsteadSpacing": secondBarracksFoodBlock ?
						(Number(policy.secondBarracksFarmHubPreferredSpacing) || 42) : 0,
					"compactFallback": fallbackHub
				};
			}
			// IT14.81: use the same 135-degree construction orientation as the compact
			// human reference layout.  Fields later inherit the ACTUAL Farmstead angle.
			if (request)
				request.angle = EXPERT_FARM_ANGLE;
		}
		else if (kind === "house")
		{
			if (this.builtByClass(gameState, "House").length === 0)
			{
				const policy = mergePolicy();
				const ccPos = cc.position();
				const woodPos = this.getPrimaryWoodPosition(gameState) || [ccPos[0] + 1, ccPos[1]];
				const foodAnchor = foodObservation && Array.isArray(foodObservation.center) ? foodObservation.center : undefined;
				const candidates = [];
				// Prefer the protected side of the opening wood dropsite: Storehouse between
				// trees and House, House toward the CC.  This shortens builder travel without
				// putting a footprint in the lumber path.
				const openingStores = [...this.builtByClass(gameState, "Storehouse"),
					...this.foundationsByClass(gameState, "Storehouse")].filter(ent => ent && entityPosition(ent));
				for (const store of openingStores.slice(0, 2))
					candidates.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": store.position(), "toward": ccPos,
						"distances": [8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 30, 34, 40], "angleCount": 48, "templateRadius": geometry.radius
					}));
				candidates.push(...generatePlacementCandidates({
					"kind": "barracks", "anchor": ccPos, "toward": woodPos,
					"distances": [28, 32, 36, 40, 44, 48, 52, 54],
					"angleCount": 72, "templateRadius": geometry.radius
				}));
				request = { kind, candidates, "templateRadius": geometry.radius, "openingHouse": true,
					"minimumCCDistance": Number(policy.openingHouseMinimumCCDistance) || 34,
					"preferredCCDistance": Number(policy.openingHousePreferredCCDistance) || 42,
					"maximumCCDistance": Number(policy.openingHouseMaximumCCDistance) || 64,
					"openingFoodDistrictAnchor": foodAnchor,
					"openingFoodDistrictReserveRadius": Number(policy.openingHouseFoodDistrictPreserveRadius) || 34,
					"woodDistrictAnchor": woodPos,
					"openingWoodStorehousePosition": openingStores.length ? [...openingStores[0].position()] : undefined,
					"minimumStorehouseDistance": Number(policy.openingHouseMinimumStorehouseDistance) || 10,
					"maximumStorehouseDistance": Number(policy.openingHouseMaximumStorehouseDistance) || 20 };
			}
			else
			{
				const policy = mergePolicy();
				const phase = typeof gameState.currentPhase === "function" ? Number(gameState.currentPhase()) || 1 : 1;
				const houses = this.builtByClass(gameState, "House").sort((a, b) => a.id() - b.id());
				const first = houses[0];
				const firstPos = first && entityPosition(first) ? first.position() : cc.position();
				const woodPos = this.getPrimaryWoodPosition(gameState) || [cc.position()[0] + 1, cc.position()[1]];

				// IT14.96 compact housing: continue a dense block instead of scattering Houses
				// into tiny three-house islands. Legal obstruction spacing still owns the final veto;
				// the snap candidates simply ask for the minimum practical edge gap.
				const houseHalf = geometry.halfExtents || { "width": geometry.radius, "depth": geometry.radius };
				const snapGap = Math.max(0.25, Number(policy.houseSnapGap) || 0.75);
				const snapU = 2 * Math.max(0.5, Number(houseHalf.width) || Number(geometry.radius) || 4) + snapGap;
				const snapV = 2 * Math.max(0.5, Number(houseHalf.depth) || Number(geometry.radius) || 4) + snapGap;
				const clusterLink = Math.max(snapU, snapV) * 1.35;
				const clusterLink2 = clusterLink * clusterLink;
				const unseen = new Set(houses.map(ent => ent.id()));
				const components = [];
				while (unseen.size)
				{
					const seedId = unseen.values().next().value;
					unseen.delete(seedId);
					const seed = houses.find(ent => ent.id() === seedId);
					if (!seed || !entityPosition(seed))
						continue;
					const component = [seed];
					for (let i = 0; i < component.length; ++i)
						for (const other of houses)
							if (unseen.has(other.id()) && entityPosition(other) &&
							    SquareVectorDistance(component[i].position(), other.position()) <= clusterLink2)
							{
								unseen.delete(other.id());
								component.push(other);
							}
					components.push(component);
				}
				// IT14.89: first try to fill a literal one-house hole between existing blocks.
				// We derive these from the same snap geometry, so this does not invent a new
				// city layout; it simply uses the missing shared-adjacent slot before spreading.
				const gapFillHouseCandidates = [];
				const adjacentProbe = [];
				for (const anchorHouse of houses)
				{
					const pos = anchorHouse.position();
					const angle = anchorHouse.angle && Number.isFinite(Number(anchorHouse.angle())) ? Number(anchorHouse.angle()) : 0;
					adjacentProbe.push(expertLocalToWorld(pos, +snapU, 0, angle));
					adjacentProbe.push(expertLocalToWorld(pos, -snapU, 0, angle));
					adjacentProbe.push(expertLocalToWorld(pos, 0, +snapV, angle));
					adjacentProbe.push(expertLocalToWorld(pos, 0, -snapV, angle));
				}
				const gapTolerance = Math.max(0.5, Number(policy.houseGapFillSnapTolerance) || 2.5);
				for (const candidate of adjacentProbe)
				{
					let adjacent = 0;
					for (const house of houses)
					{
						const d = Math.sqrt(SquareVectorDistance(candidate, house.position()));
						if (Math.abs(d - snapU) <= gapTolerance || Math.abs(d - snapV) <= gapTolerance)
							++adjacent;
					}
					if (adjacent >= 2) gapFillHouseCandidates.push(candidate);
				}
				const compactHouseCandidates = [];
				for (const component of components.filter(group => group.length < Math.max(2, Number(policy.houseClusterMaximumMembers) || 3))
					.sort((a, b) => b.length - a.length || b[b.length - 1].id() - a[a.length - 1].id()))
					for (const anchorHouse of component)
					{
						const pos = anchorHouse.position();
						const angle = anchorHouse.angle && Number.isFinite(Number(anchorHouse.angle())) ? Number(anchorHouse.angle()) : 0;
						compactHouseCandidates.push(expertLocalToWorld(pos, +snapU, 0, angle));
						compactHouseCandidates.push(expertLocalToWorld(pos, -snapU, 0, angle));
						compactHouseCandidates.push(expertLocalToWorld(pos, 0, +snapV, angle));
						compactHouseCandidates.push(expertLocalToWorld(pos, 0, -snapV, angle));
					}

				// IT14.43: when farmers are the efficient temporary crew, put the house on the
				// outside of an existing farm district first. They can build it with almost no
				// travel and immediately return to their fields.
				const farmHouseCandidates = [];
				for (const farm of this.builtByClass(gameState, "Farmstead").filter(ent => ent && entityPosition(ent)).slice(0, 6))
					{
						const pos = farm.position();
						let fdx = pos[0] - cc.position()[0], fdz = pos[1] - cc.position()[1];
						const flen = Math.hypot(fdx, fdz) || 1;
						const outwardFarm = [pos[0] + fdx / flen * 28, pos[1] + fdz / flen * 28];
						farmHouseCandidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": pos, "toward": outwardFarm,
							"distances": [30, 34, 38, 42, 46], "angleCount": 20, "templateRadius": geometry.radius }));
					}

				if (phase >= 2)
				{
					const houseFailures = Math.max(Number(this.placementFailureCounts["house:primary"] || 0),
						...Object.entries(this.placementFailureCounts || {}).filter(([key]) => key.startsWith("house:")).map(([, value]) => Number(value) || 0), 0);
					// IT14.12 P2 housing: the P1 house line is a preference, not a prison.
					// Expand from the OUTER edges of already-developed work/military districts,
					// which also naturally lets houses push territory toward nearby resources.
					const ccPos = cc.position();
					const developed = [
						...houses,
						...this.builtByClass(gameState, "Barracks"),
						...this.builtByClass(gameState, "Storehouse")
					].filter(ent => ent && entityPosition(ent));
					developed.sort((a, b) => SquareVectorDistance(b.position(), ccPos) - SquareVectorDistance(a.position(), ccPos) || a.id() - b.id());
					const candidates = [...gapFillHouseCandidates, ...compactHouseCandidates, ...farmHouseCandidates];
					for (const anchorEnt of developed.slice(0, 8))
					{
						const pos = anchorEnt.position();
						let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
						const len = Math.hypot(dx, dz) || 1;
						const outward = [pos[0] + dx / len * 20, pos[1] + dz / len * 20];
						candidates.push(...generatePlacementCandidates({
							"kind": "barracks", "anchor": pos, "toward": outward,
							"distances": [10, 14, 18, 22, 26, 30, policy.phase2HouseDistrictRadius],
							"angleCount": 24, "templateRadius": geometry.radius
						}));
					}
					const district = this.dominantWoodBuilderCenter(gameState) || woodPos;
					candidates.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": district, "toward": woodPos,
						"distances": [10, 14, 18, 22, 26, 30, 34], "angleCount": 32, "templateRadius": geometry.radius
					}));
					candidates.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": ccPos, "toward": woodPos,
						"distances": houseFailures > 0 ?
							[28, 34, 40, 46, 52, 58, 64, 70, 76, 82, 88, 96, 108, 120, 132, 144, 156, 168] :
							[28, 34, 40, 46, 52, 58, 64, 70, 76, 82, 88, policy.phase2HouseSearchMaximumDistance],
						"angleCount": houseFailures > 0 ? 64 : 48, "templateRadius": geometry.radius
					}));
					const seen = new Set();
					const unique = candidates.filter(pos => {
						const key = pos[0].toFixed(2) + ":" + pos[1].toFixed(2);
						if (seen.has(key)) return false;
						seen.add(key); return true;
					});
					request = { kind, "candidates": unique, "templateRadius": geometry.radius,
						"minimumCCDistance": policy.independentBuildingMinimumCCDistance, "phase2Housing": true };
				}
				else
				{
					// Preserve the organized P1 house line as the first choice. IT14.14's
					// supposed broad fallback accidentally called the house-specific generator,
					// which ignores distances/angleCount and searched only ~100 tiny candidates.
					// IT14.15 keeps the line but, if terrain blocks it, searches real rings around
					// the outer developed/wood district so housing can never deadlock production.
					let dx = woodPos[0] - cc.position()[0], dz = woodPos[1] - cc.position()[1];
					const len = Math.hypot(dx, dz) || 1;
					dx /= len; dz /= len;
					const tangent = [-dz, dx];
					const spacing = Math.max(10, 2 * Number(geometry.radius || 4) + 2);
					const lineCandidates = [...gapFillHouseCandidates, ...compactHouseCandidates, ...farmHouseCandidates];
					const annex = this.neutralFoodAnnexCandidate(gameState, cc.position(), accessIndex);
					if (annex)
						lineCandidates.unshift(...generatePlacementCandidates({ "kind": "barracks", "anchor": annex.position, "toward": cc.position(),
							"distances": [14, 18, 22, 26, 30, 34, 38], "angleCount": 48, "templateRadius": geometry.radius }));
					for (let step = 1; step <= 10; ++step)
					{
						lineCandidates.push([firstPos[0] + tangent[0] * spacing * step, firstPos[1] + tangent[1] * spacing * step]);
						lineCandidates.push([firstPos[0] - tangent[0] * spacing * step, firstPos[1] - tangent[1] * spacing * step]);
					}

					const fallback = [];
					// Use the generic ring generator intentionally (kind=barracks for candidate
					// generation only); the final request remains kind=house and receives all
					// normal house legality/CC-distance validation.
					fallback.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": firstPos, "toward": woodPos,
						"distances": [10, 14, 18, 22, 26, 30, 34, 38, 42, 46, 50, 54, 58],
						"angleCount": 24, "templateRadius": geometry.radius
					}));
					const district = this.dominantWoodBuilderCenter(gameState) || woodPos;
					fallback.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": district, "toward": woodPos,
						"distances": [10, 14, 18, 22, 26, 30, 34, 40],
						"angleCount": 24, "templateRadius": geometry.radius
					}));
					const developed = [
						...houses, ...this.builtByClass(gameState, "Barracks"),
						...this.builtByClass(gameState, "Storehouse")
					].filter(ent => ent && entityPosition(ent));
					developed.sort((a, b) => SquareVectorDistance(b.position(), cc.position()) - SquareVectorDistance(a.position(), cc.position()) || a.id() - b.id());
					for (const anchorEnt of developed.slice(0, 4))
					{
						const pos = anchorEnt.position();
						fallback.push(...generatePlacementCandidates({
							"kind": "barracks", "anchor": pos, "toward": woodPos,
							"distances": [10, 14, 18, 22, 26], "angleCount": 16,
							"templateRadius": geometry.radius
						}));
					}
					const seen = new Set();
					const candidates = [...lineCandidates, ...fallback].filter(pos => {
						const key = pos[0].toFixed(2) + ":" + pos[1].toFixed(2);
						if (seen.has(key)) return false;
						seen.add(key); return true;
					});
					request = { kind, "candidates": candidates, "templateRadius": geometry.radius,
						"minimumCCDistance": policy.independentBuildingMinimumCCDistance };
				}
			}
		}

		else if (kind === "field")
		{
			const roleMatch = String(action.role || "").match(/capacity_(\d+)/);
			const offset = roleMatch ? Math.max(0, Number(roleMatch[1]) - 1) : 0;
			const hub = this.farmsteadForNextField(gameState, accessIndex, offset, action.requiredFarmsteadId);
			if (!hub || !hub.farm || !hub.slots.length)
				return undefined;
			const hubKind = hub.hubKind || "farmstead";
			const fieldIntent = this.fieldRequestAt(gameState, hub.farm.position(), hub.farm.id(), hubKind);
			request = {
				kind,
				"candidates": hub.slots,
				"farmsteadId": hub.farm.id(),
				"foodHubId": hub.farm.id(),
				"foodHubKind": hubKind,
				"angle": hub.fieldAngle ?? fieldIntent.angle,
				"anchorAngle": fieldIntent.anchorAngle,
				"templateRadius": geometry.radius,
				"maxBorderGap": Number.isFinite(Number(hub.fieldGapLimit)) ? Number(hub.fieldGapLimit) : fieldIntent.maxBorderGap
			};
		}
		else if (kind === "barracks" || kind === "stable")
		{
			const policy = mergePolicy();
			const ccPos = cc.position();
			const firstBarracks = kind === "barracks" && !this.builtByClass(gameState, "Barracks").length &&
				!this.foundationsByClass(gameState, "Barracks").length;
			const woodAnchor = this.dominantWoodBuilderCenter(gameState) || this.getPrimaryWoodPosition(gameState) || ccPos;
			let builderAnchor = woodAnchor;
			if (firstBarracks)
			{
				const storehouses = this.builtByClass(gameState, "Storehouse").filter(ent => ent && entityPosition(ent));
				storehouses.sort((a, b) => SquareVectorDistance(a.position(), woodAnchor) - SquareVectorDistance(b.position(), woodAnchor) || a.id() - b.id());
				if (storehouses.length)
					builderAnchor = storehouses[0].position();
			}
			const dx = builderAnchor[0] - ccPos[0], dz = builderAnchor[1] - ccPos[1];
			const len = Math.hypot(dx, dz) || 1;
			const outward = [builderAnchor[0] + dx / len * 20, builderAnchor[1] + dz / len * 20];
			const primary = generatePlacementCandidates({
				"kind": "barracks", "anchor": builderAnchor, "toward": outward,
				"distances": [8, 12, 16, 20, 24, 28, 32, 36, 40], "angleCount": 32, "templateRadius": geometry.radius
			});
			// Robust fallback on the SAME SIDE of the settlement. This keeps the CC core
			// open but prevents one obstructed lumber district from deleting barracks all game.
			const fallbackAnchor = [ccPos[0] + dx / len * 38, ccPos[1] + dz / len * 38];
			const fallback = generatePlacementCandidates({
				"kind": "barracks", "anchor": fallbackAnchor, "toward": outward,
				"distances": [0, 6, 10, 14, 18, 22, 26], "angleCount": 32, "templateRadius": geometry.radius
			});
			let barracksCandidates = [];
			// IT14.43: Barracks #1/#2 may be economic territory tools, not just home-base
			// production boxes. If a worthwhile neutral berry/fruit/wood district sits just
			// beyond the border, first test legal inside-edge positions toward that resource.
			// This can bring the resource into territory without spending 100 wood on a
			// premature farmstead/field transition. Keep the normal lumber-side placement
			// immediately behind these candidates so bad frontier geometry cannot delay the
			// barracks timing.
			if (!firstBarracks && action.role !== "third_p2")
			{
				const earlyAnchors = this.frontierResourceAnchors(gameState, ccPos, accessIndex)
					.filter(anchor => anchor.generic === "food" || anchor.generic === "wood")
					.filter(anchor => Math.sqrt(SquareVectorDistance(anchor.position, ccPos)) <= 120)
					.slice(0, 4);
				for (const anchor of earlyAnchors)
					barracksCandidates.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": anchor.position, "toward": ccPos,
						"distances": [12, 16, 20, 24, 28, 32, 36, 40], "angleCount": 48, "templateRadius": geometry.radius
					}));
			}
			barracksCandidates.push(...primary, ...fallback);
			if (action.role === "second")
			{
				// IT14.32: the 3:50 second-barracks decision was correct, but every local
				// candidate could sit inside the 50m CC/farm exclusion. Give the second
				// barracks a true outer-settlement fallback immediately rather than retrying
				// the same 512 rejected points for five minutes.
				barracksCandidates.push(...generatePlacementCandidates({
					"kind": "barracks", "anchor": ccPos, "toward": outward,
					"distances": [52, 58, 64, 70, 76, 82, 90, 98, 108, 120], "angleCount": 64, "templateRadius": geometry.radius
				}));
			}
			if (action.role === "third_p2" || action.role === "fourth_p3" || action.role === "fifth_p3")
			{
				// IT14.41: Barracks #3 is a throughput building. Search the entire useful
				// outer settlement on the FIRST attempt, and deliberately test the inside
				// edge of neutral resource districts so the barracks can also claim territory.
				for (const anchor of this.frontierResourceAnchors(gameState, ccPos, accessIndex))
					barracksCandidates.push(...generatePlacementCandidates({
						"kind": "barracks", "anchor": anchor.position, "toward": ccPos,
						"distances": [16, 20, 24, 28, 32, 36, 40, 44], "angleCount": 48, "templateRadius": geometry.radius
					}));
				barracksCandidates.push(...generatePlacementCandidates({
					"kind": "barracks", "anchor": ccPos, "toward": outward,
					"distances": [52, 56, 60, 64, 68, 72, 76, 80, 84, 88, 92, 96, 104, 112, 120, 128, 136, 144, 152, 160, 168, 176],
					"angleCount": 128, "templateRadius": geometry.radius
				}));
			}
			request = { kind, "candidates": barracksCandidates, "templateRadius": geometry.radius,
				"minimumCCDistance": policy.independentBuildingMinimumCCDistance };
		}

		else if (kind === "forge")
		{
			const policy = mergePolicy();
			const ccPos = cc.position();
			const developed = [
				...this.builtByClass(gameState, "Barracks"),
				...this.builtByClass(gameState, "Storehouse"),
				...this.builtByClass(gameState, "House")
			].filter(ent => ent && entityPosition(ent));
			developed.sort((a, b) => SquareVectorDistance(b.position(), ccPos) - SquareVectorDistance(a.position(), ccPos) || a.id() - b.id());
			const candidates = [];
			// IT14.41: a Town-phase forge is also a cheap territory anchor. Prefer a
			// legal edge position toward useful neutral resources before falling back
			// to the developed home ring.
			if (typeof gameState.currentPhase !== "function" || gameState.currentPhase() >= 2)
				for (const anchor of this.frontierResourceAnchors(gameState, ccPos, accessIndex).slice(0, 6))
					candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": anchor.position, "toward": ccPos,
						"distances": [16, 20, 24, 28, 32, 36], "angleCount": 40, "templateRadius": geometry.radius }));
			for (const ent of developed.slice(0, 8))
			{
				const pos = ent.position();
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 24, pos[1] + dz / len * 24];
				// Use the generic ring generator; the final request remains kind=forge.
				candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": pos, "toward": outward,
					"distances": [10, 14, 18, 22, 26, 30, 34], "angleCount": 24, "templateRadius": geometry.radius }));
			}
			const toward = developed.length ? developed[0].position() :
				(this.getPrimaryWoodPosition(gameState) || [ccPos[0] + 1, ccPos[1]]);
			candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": ccPos, "toward": toward,
				"distances": [50, 56, 62, 68, 74, 80, 88, 96, 108], "angleCount": 48, "templateRadius": geometry.radius }));
			request = { kind, candidates, "templateRadius": geometry.radius,
				"minimumCCDistance": policy.independentBuildingMinimumCCDistance };
		}

		else if (kind === "market")
		{
			const policy = mergePolicy();
			const ccPos = cc.position();
			const candidates = [];

			// IT14.41: markets may intentionally push the border toward neutral food/wood
			// or mining districts. Candidate legality still requires the snapped building
			// footprint itself to remain inside our current territory.
			for (const anchor of this.frontierResourceAnchors(gameState, ccPos, accessIndex).slice(0, 8))
				candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": anchor.position, "toward": ccPos,
					"distances": [18, 22, 26, 30, 34, 38, 42], "angleCount": 48, "templateRadius": geometry.radius }));

			// IT14.29: markets are resource dropsites first. Prefer owned, same-land
			// stone/metal deposits and the active wood district, then retain the proven
			// outer-developed-settlement fallback from IT14.28.
			const resourceAnchors = [];
			if (gameState.getResourceSupplies)
			{
				for (const generic of ["metal", "stone"])
				{
					for (const supply of gameState.getResourceSupplies(generic).values())
					{
						const pos = entityPosition(supply);
						if (!pos || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 ||
						    getLandAccess(gameState, supply) !== accessIndex || this.HQ.territoryMap.getOwner(pos) !== PlayerID)
							continue;
						const amount = Math.max(0, Number(supply.resourceSupplyAmount()) || 0);
						const distance = Math.sqrt(SquareVectorDistance(pos, ccPos));
						// Mines beyond the CC core are much more valuable market anchors.
						resourceAnchors.push({ "position": pos, "score": amount + (distance >= policy.independentBuildingMinimumCCDistance ? 1200 : 0) });
					}
				}
			}
			const woodPos = this.getPrimaryWoodPosition(gameState);
			if (woodPos)
				resourceAnchors.push({ "position": woodPos, "score": 1000 });
			resourceAnchors.sort((a, b) => b.score - a.score);
			for (const anchor of resourceAnchors.slice(0, 8))
			{
				const pos = anchor.position;
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 20, pos[1] + dz / len * 20];
				candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": pos, "toward": outward,
					"distances": [8, 12, 16, 20, 24, 28], "angleCount": 24, "templateRadius": geometry.radius }));
			}

			const developed = [
				...this.builtByClass(gameState, "House"), ...this.builtByClass(gameState, "Barracks"),
				...this.builtByClass(gameState, "Storehouse")
			].filter(ent => ent && entityPosition(ent));
			developed.sort((a, b) => SquareVectorDistance(b.position(), ccPos) - SquareVectorDistance(a.position(), ccPos) || a.id() - b.id());
			for (const ent of developed.slice(0, 8))
			{
				const pos = ent.position();
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 24, pos[1] + dz / len * 24];
				candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": pos, "toward": outward,
					"distances": [14, 18, 22, 26, 30, 34, 38], "angleCount": 24, "templateRadius": geometry.radius }));
			}
			candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": ccPos,
				"toward": woodPos || [ccPos[0] + 1, ccPos[1]],
				"distances": [50, 56, 62, 68, 74, 80, 88, 96, 108], "angleCount": 48, "templateRadius": geometry.radius }));
			// IT14.35: the resource-aware anchors are still preferred, but a market is
			// too strategically important (dropsite + barter + P3 requirement) to fail
			// forever if every compact candidate is obstructed.
			candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": ccPos,
				"toward": woodPos || [ccPos[0] + 1, ccPos[1]],
				"distances": [54, 60, 66, 72, 78, 84, 90, 96, 104, 112, 120, 128, 136],
				"angleCount": 96, "templateRadius": geometry.radius }));
			request = { kind, candidates, "templateRadius": geometry.radius,
				"minimumCCDistance": policy.independentBuildingMinimumCCDistance };
			// IT14.67: after the first failed Market search, utility beats aesthetics. The
			// strategic fallback may use the inner safe settlement ring; territory and
			// engine obstruction checks remain authoritative. This prevents a 2k-wood
			// food-starved economy from losing barter because the preferred 50m ring is full.
			if (strategicFallback && action.role !== "phase3_town_support")
				request.minimumCCDistance = 12;
			if (action.role === "phase3_town_support")
			{
				const cleruchyType = gameState.applyCiv(BUILDING_SPECS.cleruchy.template);
				const cleruchies = this.structuresByTemplate(gameState, cleruchyType).filter(ent => ent && entityPosition(ent));
				for (const colony of cleruchies)
					candidates.unshift(...generatePlacementCandidates({ "kind": "market", "anchor": colony.position(),
						"toward": ccPos, "distances": [16, 22, 28, 34, 40, 48], "angleCount": 64, "templateRadius": geometry.radius }));

				if (p3BoomPlacement)
				{
					// IT14.77 P3 Boom: Market #2 is first a City-phase prerequisite and only
					// second a trade endpoint. Search the safe developed district densely and
					// accept a modest route instead of holding P3 for ideal 70m/120m geometry.
					candidates.unshift(...generatePlacementCandidates({ "kind": "market", "anchor": ccPos,
						"toward": woodPos || [ccPos[0] + 1, ccPos[1]],
						"distances": [24, 30, 36, 42, 48, 54, 60, 68, 76, 84, 92, 104, 116, 132],
						"angleCount": 128, "templateRadius": geometry.radius }));
					request.minimumCCDistance = Number(policy.p3TownSupportMarketMinimumCCDistance) || 14;
					request.minimumMarketSpacing = Number(policy.p3TownSupportMarketSpacing) || 34;
					request.preferredMarketDistance = Number(policy.p3TownSupportMarketPreferredDistance) || 68;
					request.maximumCCDistance = Number(policy.p3TownSupportMarketMaximumCCDistance) || 190;
					request.phaseUtilityPlacement = true;
				}
				else
				{
					// Other doctrines retain the IT14.62 long-route trade preference.
					candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": ccPos,
						"toward": woodPos || [ccPos[0] + 1, ccPos[1]],
						"distances": [96, 108, 120, 132, 144, 156, 168, 180, 192, 204],
						"angleCount": 128, "templateRadius": geometry.radius }));
					request.minimumMarketSpacing = policy.phase2SecondMarketSpacing;
					request.preferredMarketDistance = policy.phase2SecondMarketPreferredDistance;
					request.maximumCCDistance = policy.phase2SecondMarketMaximumCCDistance;
				}
			}
		}

		else if (kind === "temple")
		{
			const policy = mergePolicy();
			const ccPos = cc.position();
			const templeTemplate = gameState.applyCiv("structures/{civ}/temple");
			const vestaTemplate = gameState.applyCiv("structures/{civ}/temple_vesta");
			const templeTypes = [templeTemplate, vestaTemplate].filter(type => gameState.getTemplate(type));
			if (!this.HQ.canBuild || !templeTypes.some(type => this.HQ.canBuild(gameState, type)))
				return undefined;
			const candidates = [];
			const templePipeline = this.builtByClass(gameState, "Temple").length + this.foundationsByClass(gameState, "Temple").length;
			const firstTemple = templePipeline === 0;
			// IT14.34: P1 has no market yet, so choose the economic district by actual
			// worker coverage rather than structure type alone. The 75m aura should land
			// where the current farm/mining/wood workforce is densest. In P2 the market
			// remains a natural candidate because it was itself resource-placed.
			const workers = [];
			for (const ent of gameState.getOwnUnits().values())
				if (ent && entityPosition(ent) && hasClass(ent, "Worker"))
					workers.push(ent);
			const auraRadiusSquared = policy.templeAuraPlanningRadius * policy.templeAuraPlanningRadius;
			const resourceAnchorPositions = [];
			if (gameState.getResourceSupplies)
				for (const generic of ["metal", "stone"])
					for (const supply of gameState.getResourceSupplies(generic).values())
					{
						const pos = entityPosition(supply);
						if (!pos || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 ||
						    getLandAccess(gameState, supply) !== accessIndex || this.HQ.territoryMap.getOwner(pos) !== PlayerID)
							continue;
						const coverage = workers.reduce((sum, worker) =>
							sum + (SquareVectorDistance(pos, worker.position()) <= auraRadiusSquared ? 1 : 0), 0);
						resourceAnchorPositions.push({ pos, score: coverage * 1000 + Math.max(0, Number(supply.resourceSupplyAmount()) || 0) });
					}
			resourceAnchorPositions.sort((a,b) => b.score-a.score);
			for (const anchor of resourceAnchorPositions.slice(0, 6))
			{
				const pos = anchor.pos;
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 18, pos[1] + dz / len * 18];
				candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": pos, "toward": outward,
					"distances": [8, 12, 16, 20, 24, 28, 34], "angleCount": 32, "templateRadius": geometry.radius }));
			}
			const anchors = [
				...this.builtByClass(gameState, "Market"),
				...this.builtByClass(gameState, "Farmstead"),
				...this.builtByClass(gameState, "Storehouse")
			].filter(ent => ent && entityPosition(ent))
			 .map(ent => ({
				ent,
				score: workers.reduce((sum, worker) =>
					sum + (SquareVectorDistance(ent.position(), worker.position()) <= auraRadiusSquared ? 1 : 0), 0)
			 }))
			 .sort((a, b) => b.score - a.score || a.ent.id() - b.ent.id())
			 .map(entry => entry.ent);
			for (const ent of anchors)
			{
				const pos = ent.position();
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 20, pos[1] + dz / len * 20];
				candidates.push(...generatePlacementCandidates({ "kind": "market", "anchor": pos, "toward": outward,
					"distances": [8, 12, 16, 20, 24, 28, 34], "angleCount": 32, "templateRadius": geometry.radius }));
			}
			// A temple may deliberately occupy the CC-side economic core if that is where
			// its aura reaches the most active workers. This is distinct from houses/forges.
			candidates.unshift(...generatePlacementCandidates({ "kind": "market", "anchor": ccPos,
				"toward": anchors.length ? anchors[0].position() : [ccPos[0] + 1, ccPos[1]],
				"distances": [16, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72], "angleCount": 64, "templateRadius": geometry.radius }));
			request = { kind, candidates, "templateRadius": geometry.radius,
				"minimumCCDistance": policy.templeMinimumCCDistance,
				"maximumCCDistance": firstTemple ? (Number(policy.firstTempleMaximumCCDistance) || 52) : 0,
				"preferredCCDistance": firstTemple ? (Number(policy.firstTemplePreferredCCDistance) || 30) : 0,
				"firstTempleCentral": firstTemple,
				"templeAuraRadius": policy.templeAuraPlanningRadius,
				"templeMinimumWorkerCoverage": policy.templeMinimumWorkerCoverage };
		}


		else if (kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion")
		{
			const policy = mergePolicy();
			const ccPos = cc.position();
			const specialAthens = kind === "gymnasium" || kind === "prytaneion";
			const p3RequiredPrytaneion = kind === "prytaneion" && action.role === "athens_p3_heroes" && p3BoomPlacement;
			const candidates = [];
			for (const anchor of this.frontierResourceAnchors(gameState, ccPos, accessIndex).slice(0, 6))
				candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": anchor.position, "toward": ccPos,
					"distances": [18, 22, 26, 30, 34, 38], "angleCount": 40, "templateRadius": geometry.radius }));
			const developed = [
				...this.builtByClass(gameState, "Barracks"), ...this.builtByClass(gameState, "Forge"),
				...this.builtByClass(gameState, "Market"), ...this.builtByClass(gameState, "Storehouse"),
				...(p3RequiredPrytaneion ? this.builtByClass(gameState, "House") : []),
				...(p3RequiredPrytaneion ? this.builtByClass(gameState, "Temple") : []),
				...(p3RequiredPrytaneion ? this.builtByClass(gameState, "Farmstead") : [])
			].filter(ent => ent && entityPosition(ent));
			developed.sort((a, b) => SquareVectorDistance(b.position(), ccPos) - SquareVectorDistance(a.position(), ccPos) || a.id() - b.id());
			for (const ent of developed.slice(0, 8))
			{
				const pos = ent.position();
				let dx = pos[0] - ccPos[0], dz = pos[1] - ccPos[1];
				const len = Math.hypot(dx, dz) || 1;
				const outward = [pos[0] + dx / len * 24, pos[1] + dz / len * 24];
				candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": pos, "toward": outward,
					"distances": [12, 16, 20, 24, 28, 32, 36], "angleCount": 32, "templateRadius": geometry.radius }));
			}
			if (p3RequiredPrytaneion)
				candidates.unshift(...generatePlacementCandidates({ "kind": "barracks", "anchor": ccPos,
					"toward": developed.length ? developed[0].position() : [ccPos[0] + 1, ccPos[1]],
					"distances": [12, 16, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72, 84, 96, 112, 132, 156],
					"angleCount": 160, "templateRadius": geometry.radius }));
			candidates.push(...generatePlacementCandidates({ "kind": "barracks", "anchor": ccPos,
				"toward": developed.length ? developed[0].position() : [ccPos[0] + 1, ccPos[1]],
				"distances": specialAthens ? [22, 28, 34, 40, 46, 52, 60, 68, 76, 88, 100, 112] : [52, 60, 68, 76, 84, 92, 104, 116, 128],
				"angleCount": specialAthens ? 96 : 64, "templateRadius": geometry.radius }));
			request = { kind, candidates, "templateRadius": geometry.radius,
				"minimumCCDistance": p3RequiredPrytaneion ? (Number(policy.athensP3PrytaneionMinimumCCDistance) || 12) :
					specialAthens ? policy.athensSpecialMinimumCCDistance : policy.independentBuildingMinimumCCDistance,
				"p3RequiredPrytaneion": p3RequiredPrytaneion };
		}

		else if (kind === "cleruchy")
		{
			const policy = mergePolicy();
			const anchor = Array.isArray(action.resourceAnchor) ? action.resourceAnchor : cc.position();
			const toward = cc.position();
			const broad = placementFailures > 0;
			const candidates = generatePlacementCandidates({
				"kind": "cleruchy", "anchor": anchor, "toward": toward,
				"distances": broad ? [0, 4, 8, 12, 16, 20, 26, 32, 38, 44, 50] : [0, 4, 8, 12, 16, 20, 26, 32],
				"angleCount": broad ? 96 : 64, "templateRadius": geometry.radius
			});
			request = { kind, candidates, "templateRadius": geometry.radius, "allowNeutralTerritory": true,
				"minimumCCDistance": policy.athensCleruchyMinimumCCDistance,
				"minimumCleruchySpacing": Number(policy.athensCleruchyMinimumRepeatSpacing) || 72,
				"resourceAnchor": anchor };
		}

		else if (kind === "tower")
		{
			const policy = mergePolicy();
			request = {
				kind,
				// IT14.29: independent structures stay outside the 50m CC core.
				"anchor": cc.position(),
				"toward": this.expertDefenseState && this.expertDefenseState.threatPosition || [cc.position()[0] + 1, cc.position()[1]],
				"distances": [50, 56, 62, 68, 74, 80],
				"angleCount": 32,
				"templateRadius": geometry.radius,
				"minimumCCDistance": policy.independentBuildingMinimumCCDistance
			};
		}
		// IT14.43 emergency placement: after one failed strategic search, stop demanding a
		// beautiful city.  Add dense legal rings around every developed own structure;
		// engine obstruction/territory checks still decide legality.
		if (request && strategicFallback && kind !== "field" && kind !== "farmstead" && kind !== "storehouse" && kind !== "house" && kind !== "cleruchy")
		{
			const emergency = [];
			const ccPos = cc.position();
			const developed = [
				...this.builtByClass(gameState, "House"), ...this.builtByClass(gameState, "Barracks"),
				...this.builtByClass(gameState, "Storehouse"), ...this.builtByClass(gameState, "Farmstead"),
				...this.builtByClass(gameState, "Forge"), ...this.builtByClass(gameState, "Market")
			].filter(ent => ent && entityPosition(ent));
			for (const ent of developed.slice(0, 16))
			{
				const pos = ent.position();
				emergency.push(...generatePlacementCandidates({ "kind": kind === "market" ? "market" : "barracks",
					"anchor": pos, "toward": ccPos, "distances": [8, 12, 16, 20, 24, 28, 32, 36, 40],
					"angleCount": 32, "templateRadius": geometry.radius }));
			}
			emergency.push(...generatePlacementCandidates({ "kind": kind === "market" ? "market" : "barracks",
				"anchor": ccPos, "toward": this.getPrimaryWoodPosition(gameState) || [ccPos[0] + 1, ccPos[1]],
				"distances": [50, 54, 58, 62, 66, 70, 74, 78, 82, 86, 90, 96, 104], "angleCount": 72,
				"templateRadius": geometry.radius }));
			// IT14.45: the second market was still rejecting 7k-12k hand-generated
			// positions.  For phase progression, sample the territory map itself after the
			// first strategic failure.  These are only raw candidate centres; the normal
			// obstruction/access/50m-CC/market-spacing validation still has final say.
			if (kind === "market" && action.role === "phase3_town_support")
			{
				const territory = this.HQ.territoryMap;
				const firstMarket = this.builtByClass(gameState, "Market").find(ent => ent && entityPosition(ent));
				const firstPos = firstMarket && firstMarket.position();
				const marketPolicy = mergePolicy();
				const p3Utility = p3BoomPlacement;
				const spacing = p3Utility ?
					(Number(marketPolicy.p3TownSupportMarketSpacing) || 34) :
					(Number(marketPolicy.phase2SecondMarketSpacing) || 70);
				const minimumCC = p3Utility ?
					(Number(marketPolicy.p3TownSupportMarketFallbackMinimumCCDistance) || 10) :
					(Number(marketPolicy.independentBuildingMinimumCCDistance) || 50);
				const preferredMarket = p3Utility ?
					(Number(marketPolicy.p3TownSupportMarketPreferredDistance) || 68) :
					(Number(marketPolicy.phase2SecondMarketPreferredDistance) || 120);
				const maxCC = p3Utility ?
					(Number(marketPolicy.p3TownSupportMarketMaximumCCDistance) || 190) :
					(Number(marketPolicy.phase2SecondMarketMaximumCCDistance) || 210);
				const grid = [];
				if (territory && Number.isFinite(territory.width) && Number.isFinite(territory.cellSize) && territory.getOwnerIndex)
				{
					// P3 utility placement samples every owned territory cell. A second Market that
					// unlocks City is worth more than a prettier future trade line.
					const step = p3Utility ? 1 : 2;
					for (let z = 0; z < territory.width; z += step)
						for (let x = 0; x < territory.width; x += step)
						{
							const j = x + z * territory.width;
							if (territory.getOwnerIndex(j) !== PlayerID)
								continue;
							const pos = [(x + 0.5) * territory.cellSize, (z + 0.5) * territory.cellSize];
							const ccDist = Math.sqrt(SquareVectorDistance(pos, ccPos));
							if (ccDist < minimumCC || ccDist > maxCC)
								continue;
							const marketDist = firstPos ? Math.sqrt(SquareVectorDistance(pos, firstPos)) : 999;
							if (firstPos && marketDist < spacing)
								continue;
							grid.push({ pos, score: Math.abs(marketDist - preferredMarket) + 0.15 * Math.abs(ccDist - preferredMarket) });
						}
					grid.sort((a, b) => a.score - b.score);
					emergency.push(...grid.slice(0, p3Utility ? 2048 : 512).map(item => item.pos));
				}
			}

			// IT14.63: Market #1 is still a dropsite/barter hub, but a difficult base
			// must not retry ten thousand decorative candidates forever.  After one failed
			// search, sample legal own territory around a useful mid-base radius.
			if (kind === "market" && action.role !== "phase3_town_support")
			{
				const territory = this.HQ.territoryMap;
				const preferred = Number(mergePolicy().phase2FirstMarketPreferredCCDistance) || 78;
				const maximum = Number(mergePolicy().phase2FirstMarketMaximumCCDistance) || 180;
				const grid = [];
				if (territory && Number.isFinite(territory.width) && Number.isFinite(territory.cellSize) && territory.getOwnerIndex)
				{
					for (let z = 0; z < territory.width; ++z)
						for (let x = 0; x < territory.width; ++x)
						{
							const j = x + z * territory.width;
							if (territory.getOwnerIndex(j) !== PlayerID)
								continue;
							const point = [(x + 0.5) * territory.cellSize, (z + 0.5) * territory.cellSize];
							const d = Math.sqrt(SquareVectorDistance(point, ccPos));
							if (d < 12 || d > maximum)
								continue;
							grid.push({ pos: point, score: Math.abs(d - preferred) });
						}
					grid.sort((a,b) => a.score - b.score);
					emergency.push(...grid.slice(0, 1536).map(item => item.pos));
				}
			}

			// IT14.63: a finishing Arsenal is a utility building, not city decoration.
			// Once the opponent is broken, any safe legal own-territory site is acceptable.
			// Sample the territory map on the FIRST finishing attempt so terrain cannot add
			// eight minutes of repeated "no-legal-position" failures.
			if (kind === "arsenal")
			{
				const territory = this.HQ.territoryMap;
				const preferred = Number(mergePolicy().expertArsenalFallbackPreferredCCDistance) || 70;
				const maximum = Number(mergePolicy().expertArsenalFallbackMaximumCCDistance) || 230;
				const grid = [];
				if (territory && Number.isFinite(territory.width) && Number.isFinite(territory.cellSize) && territory.getOwnerIndex)
				{
					for (let z = 0; z < territory.width; ++z)
						for (let x = 0; x < territory.width; ++x)
						{
							const j = x + z * territory.width;
							if (territory.getOwnerIndex(j) !== PlayerID)
								continue;
							const point = [(x + 0.5) * territory.cellSize, (z + 0.5) * territory.cellSize];
							const d = Math.sqrt(SquareVectorDistance(point, ccPos));
							if (d < mergePolicy().independentBuildingMinimumCCDistance || d > maximum)
								continue;
							grid.push({ pos: point, score: Math.abs(d - preferred) });
						}
					grid.sort((a,b) => a.score - b.score);
					emergency.push(...grid.slice(0, 1024).map(item => item.pos));
				}
			}

			if (kind === "gymnasium" || kind === "prytaneion")
			{
				const territory = this.HQ.territoryMap;
				const specialPolicy = mergePolicy();
				const requiredP3Prytaneion = p3BoomPlacement && kind === "prytaneion" && action.role === "athens_p3_heroes";
				const minimum = requiredP3Prytaneion ?
					(Number(specialPolicy.athensP3PrytaneionFallbackMinimumCCDistance) || 8) :
					(Number(specialPolicy.athensSpecialMinimumCCDistance) || 20);
				const preferred = requiredP3Prytaneion ?
					(Number(specialPolicy.athensP3PrytaneionFallbackPreferredCCDistance) || 42) :
					(Number(specialPolicy.athensSpecialPreferredCCDistance) || 42);
				const maximum = requiredP3Prytaneion ?
					(Number(specialPolicy.athensP3PrytaneionFallbackMaximumCCDistance) || 230) :
					(Number(specialPolicy.athensSpecialFallbackMaximumCCDistance) || 120);
				const grid = [];
				if (territory && Number.isFinite(territory.width) && Number.isFinite(territory.cellSize) && territory.getOwnerIndex)
				{
					const step = 1;
					for (let z = 0; z < territory.width; z += step)
						for (let x = 0; x < territory.width; x += step)
						{
							const j = x + z * territory.width;
							if (territory.getOwnerIndex(j) !== PlayerID)
								continue;
							const point = [(x + 0.5) * territory.cellSize, (z + 0.5) * territory.cellSize];
							const d = Math.sqrt(SquareVectorDistance(point, ccPos));
							if (d < minimum || d > maximum)
								continue;
							grid.push({ pos: point, score: Math.abs(d - preferred) });
						}
					grid.sort((a,b) => a.score - b.score);
					emergency.push(...grid.slice(0, 3072).map(item => item.pos));
				}
			}

			request.candidates = [...(request.candidates || []), ...emergency];
			if (kind === "market" && action.role === "phase3_town_support")
			{
				const marketPolicy = mergePolicy();
				const fallbackSpacing = p3BoomPlacement ?
					(Number(marketPolicy.p3TownSupportMarketSpacing) || 34) :
					(Number(marketPolicy.phase2SecondMarketSpacing) || 70);
				request.minimumMarketSpacing = Math.min(Number(request.minimumMarketSpacing) || 999, fallbackSpacing);
				if (p3BoomPlacement)
					request.minimumCCDistance = Math.min(Number(request.minimumCCDistance) || 999,
						Number(marketPolicy.p3TownSupportMarketFallbackMinimumCCDistance) || 10);
			}
			request.preserveFarmDistrict = false;
		}

		if (!request)
			return undefined;
		const matureFarmDistrict = this.builtByClass(gameState, "Field").length >= mergePolicy().matureFarmDistrictRelaxFieldCount;
		// IT14.75: Storehouses are independent buildings too. They were omitted from this
		// protection and could erase future Field faces around a Farmstead before berries
		// were gone. Normal Market/Temple placement also preserves the farm block.
		if (kind === "storehouse")
		{
			// IT14.88: the old blanket 28m Farmstead exclusion could strand lumberjacks
			// on the far side of a mature farm block. Before the 10-field economy is
			// complete, preserve every real/potential Field footprint but allow a
			// Storehouse to use the district EDGE. After 10 fields, actual obstruction
			// geometry is sufficient and hypothetical future slots no longer veto wood.
			request.preserveFarmDistrict = !!request.openingStorehouse || !matureFarmDistrict;
			if (!request.openingStorehouse)
				request.storehouseFarmEdgeRelax = true;
		}
		else if (!strategicFallback && (kind === "house" || kind === "stable" || kind === "market" || kind === "forge" || kind === "temple" || kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion"))
			request.preserveFarmDistrict = true;
		else if (kind === "barracks" && (action.role === "second" || !strategicFallback))
			// IT14.69: Barracks #2 may broaden its search after placement failure, but it
			// never receives permission to consume a field slot that the six-field food
			// block explicitly reserved. Search farther out instead.
			request.preserveFarmDistrict = action.role !== "third_p2" && action.role !== "fourth_p3" && action.role !== "fifth_p3";
		else if ((kind === "market" || kind === "temple") && strategicFallback)
			request.preserveFarmDistrict = false;
		request.taskId = taskId;
		request.role = request.role || action.role || "primary";
		request.expectedTemplate = gameState.applyCiv(BUILDING_SPECS[kind].template);
		// IT14.59 hotfix: placementPorts runs in a separate method scope, so pass the
		// fallback state through the request instead of referencing this local there.
		request.strategicFallback = strategicFallback;
		return request;
	}

	placementPorts(gameState, kind, accessIndex)
	{
		const ports = createPetraPlacementPorts(gameState, kind, {
			"HQ": this.HQ,
			"createObstructionMap": createObstructionMap,
			"accessIndex": accessIndex,
			"exactOrientedFootprint": kind === "field" || kind === "farmstead"
		});
		if (kind === "tower")
		{
			const threatPosition = this.expertDefenseState && this.expertDefenseState.threatPosition;
			// Generic Petra marks threatened base cells as dangerous, which is exactly where
			// an emergency tower belongs. Only reject a tower if enemies are already on top of it.
			ports.isDangerous = position => !!(threatPosition && SquareVectorDistance(position, threatPosition) < 32 * 32);
		}
		let farmCapacityAt;
		let farmFutureCapacityAt;
		let farmDistrictReservation;
		const resourceCorridors = this.activeResourceCorridors(gameState, accessIndex);
		let prospectiveHouseWoodPads = [];
		if (kind === "house")
		{
			const coreCC = this.findCC(gameState);
			const anchor = this.dominantWoodBuilderCenter(gameState) || (coreCC && entityPosition(coreCC) ? coreCC.position() : undefined);
			if (anchor)
			{
				const trees = collectInitialWoodCandidates(gameState, {
					"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
					"territoryMap": this.HQ.territoryMap, "anchorPosition": anchor,
					"accessIndex": accessIndex, "playerId": PlayerID, "searchRadius": 200
				});
				const stores = [...this.builtByClass(gameState, "Storehouse"), ...this.foundationsByClass(gameState, "Storehouse")]
					.filter(ent => ent && entityPosition(ent));
				const servedRadius = Number(mergePolicy().fallbackWoodDropsiteRadius) || 36;
				const unservedTrees = trees.filter(tree => !stores.some(store =>
					SquareVectorDistance(tree.position, store.position()) <= servedRadius * servedRadius));
				const selection = selectInitialWoodWorksite(unservedTrees.length ? unservedTrees : trees, anchor);
				const minWood = Number(mergePolicy().houseProspectiveWoodSiteMinimumAmount) || 600;
				const limit = Math.max(1, Number(mergePolicy().houseProspectiveWoodSiteCount) || 4);
				prospectiveHouseWoodPads = (selection && selection.ranked && selection.ranked.length ? selection.ranked : selection ? [selection] : [])
					.filter(site => site && Array.isArray(site.position) && (Number(site.localWoodAmount) || 0) >= minWood)
					.slice(0, limit).map(site => site.position);
			}
		}
		if (kind === "house" || kind === "storehouse" || kind === "barracks" || kind === "stable" || kind === "market" || kind === "forge" || kind === "temple" || kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion")
		{
			const policy = mergePolicy();
			const fieldGeom = readTemplateGeometry(gameState, "field");
			const farmGeom = readTemplateGeometry(gameState, "farmstead");
			const buildingGeom = readTemplateGeometry(gameState, kind);
			const fieldPorts = createPetraPlacementPorts(gameState, "field", {
				"HQ": this.HQ,
				"createObstructionMap": createObstructionMap,
				"accessIndex": accessIndex,
				"exactOrientedFootprint": true
			});
			const shared = { "ports": fieldPorts, "fieldGeom": fieldGeom, "farmGeom": farmGeom };
			const farmsteads = [
				...this.builtByClass(gameState, "Farmstead"),
				...this.foundationsByClass(gameState, "Farmstead")
			].filter(ent => ent && entityPosition(ent));
			// IT14.85: same-frame Farmstead plans are not simulation entities yet. Represent
			// them as tiny synthetic anchors so every later independent building in this same
			// decision frame sees and preserves the future compact Field district.
			let pendingFarmOrdinal = 0;
			for (const [taskId, pending] of Object.entries(this.pendingFarmsteadPositions || {}))
			{
				if (!pending || !Array.isArray(pending.position) || pending.position.length < 2)
					continue;
				const syntheticId = -100000 - (++pendingFarmOrdinal);
				const position = [...pending.position];
				const angle = Number.isFinite(Number(pending.angle)) ? Number(pending.angle) : EXPERT_FARM_ANGLE;
				farmsteads.push({
					"id": () => syntheticId,
					"position": () => position,
					"angle": () => angle,
					"expertPendingFarmsteadTask": taskId
				});
			}
			const reservedSlots = [];
			const reservedKeys = new Set();
			const reserveSlot = (slot, farmsteadId) =>
			{
				if (!Array.isArray(slot) || slot.length < 2)
					return;
				const key = farmsteadId + ":" + Number(slot[0]).toFixed(2) + ":" + Number(slot[1]).toFixed(2);
				if (reservedKeys.has(key))
					return;
				reservedKeys.add(key);
				reservedSlots.push({ "position": slot, "farmsteadId": farmsteadId });
			};
			for (const farm of farmsteads)
			{
				// Reserve the four IDEAL N/E/S/W field footprints even if berries currently
				// occupy one of them. Houses/barracks must not steal a future canonical slot.
				const idealRequest = this.fieldRequestAt(gameState, farm.position(), farm.id());
				idealRequest.gaps = [0.0];
				idealRequest.maxBorderGap = 0.80;
				const idealSlots = generatePlacementCandidates(idealRequest).slice(0, 4);
				for (const slot of idealSlots)
					reserveSlot(slot, farm.id());

				// Also reserve any currently legal fallback slot proved by the live scanner.
				const slots = this.fieldSlotsAt(gameState, farm.position(), farm.id(), accessIndex, shared,
					policy.fieldsPerFarmstead, Math.min(2.0, Number(policy.existingFarmsteadReuseMaxBorderGap) || 2.0), "farmstead", true);
				for (const slot of slots)
					reserveSlot(slot, farm.id());
			}

			// IT14.46: markets are no longer permanent-field hubs. Reserve field faces only
			// around farmsteads so permanent food remains visually and mechanically coherent.
			farmDistrictReservation = {
				"farmsteads": farmsteads,
				"reservedSlots": reservedSlots,
				"fieldHalf": fieldGeom.halfExtents || { "width": fieldGeom.radius, "depth": fieldGeom.radius },
				"farmHalf": farmGeom.halfExtents || { "width": farmGeom.radius, "depth": farmGeom.radius },
				"buildingHalf": buildingGeom.halfExtents || { "width": buildingGeom.radius, "depth": buildingGeom.radius },
				"minimumDistance": Number(policy.farmDistrictIndependentBuildingMinimumDistance) || 28,
				"preferredDistance": Number(policy.farmDistrictIndependentBuildingPreferredDistance) || 38,
				"slotMargin": Number(policy.farmDistrictReservedSlotMargin) || 2
			};
		}
		if (kind === "farmstead")
		{
			const fieldPorts = createPetraPlacementPorts(gameState, "field", {
				"HQ": this.HQ,
				"createObstructionMap": createObstructionMap,
				"accessIndex": accessIndex,
				"exactOrientedFootprint": true
			});
			const shared = {
				"ports": fieldPorts,
				"fieldGeom": readTemplateGeometry(gameState, "field"),
				"hubGeomByKind": { "farmstead": readTemplateGeometry(gameState, "farmstead") }
			};
			const cache = new Map();
			const futureCache = new Map();
			farmCapacityAt = position =>
			{
				const key = position[0].toFixed(2) + ":" + position[1].toFixed(2);
				if (!cache.has(key))
					cache.set(key, this.fieldSlotsAt(gameState, position, -1, accessIndex, shared, mergePolicy().fieldsPerFarmstead).length);
				return cache.get(key);
			};
			// Opening/natural-food Farmsteads are chosen while berries/fruit may physically
			// occupy the exact Field ground.  Score the compact four-slot FUTURE geometry
			// separately so temporary food does not force the dropsite into a bad long-term
			// orientation.  Permanent hubs still use live legal capacity as the hard gate.
			farmFutureCapacityAt = position =>
			{
				const key = position[0].toFixed(2) + ":" + position[1].toFixed(2);
				if (!futureCache.has(key))
					futureCache.set(key, this.geometricFieldPackingSlotsAt(gameState, position, -1, accessIndex, "farmstead").length);
				return futureCache.get(key);
			};
		}
		ports.extraValidation = (position, request) =>
		{
			const strategicFallback = !!(request && request.strategicFallback);
			const territoryOwner = this.HQ.territoryMap.getOwner(position);
			const territoryAllowed = request && request.allowNeutralTerritory ? territoryOwner === 0 : territoryOwner === PlayerID;
			if (!territoryAllowed || gameState.ai.accessibility.getAccessValue(position) !== accessIndex)
				return false;
			const minimumCCDistance = Math.max(0, Number(request && request.minimumCCDistance) || 0);
			if (minimumCCDistance > 0)
			{
				const coreCC = this.findCC(gameState);
				if (coreCC && entityPosition(coreCC) && SquareVectorDistance(position, coreCC.position()) < minimumCCDistance * minimumCCDistance)
					return false;
			}
			if (!strategicFallback && kind !== "storehouse" && kind !== "farmstead" && kind !== "field" && resourceCorridors.length)
			{
				const geometry = readTemplateGeometry(gameState, kind);
				const clearance = (Number(mergePolicy().resourceCorridorClearance) || 3.5) + Math.max(1, Number(geometry.radius) || 1);
				for (const corridor of resourceCorridors)
					if (pointSegmentDistanceSquared(position, corridor.from, corridor.to) < clearance * clearance)
						return false;
			}
			if (kind === "cleruchy" && Number(request && request.minimumCleruchySpacing) > 0)
			{
				const spacing = Number(request.minimumCleruchySpacing);
				const type = gameState.applyCiv(BUILDING_SPECS.cleruchy.template);
				for (const ent of this.structuresByTemplate(gameState, type))
					if (entityPosition(ent) && SquareVectorDistance(position, ent.position()) < spacing * spacing)
						return false;
			}
			if (!strategicFallback && kind !== "storehouse" && kind !== "farmstead" && kind !== "field")
			{
				const geometry = readTemplateGeometry(gameState, kind);
				for (const footprint of this.resourceFootprints(gameState, accessIndex))
				{
					const clearance = Number(footprint.radius) + Math.max(1, Number(geometry.radius) || 1);
					if (SquareVectorDistance(position, footprint.position) < clearance * clearance) return false;
				}
			}
			if (request && Number(request.maximumCCDistance) > 0 && (kind === "house" || kind === "temple"))
			{
				const coreCC = this.findCC(gameState);
				const maxCC = Number(request.maximumCCDistance);
				if (coreCC && entityPosition(coreCC) && SquareVectorDistance(position, coreCC.position()) > maxCC * maxCC)
					return false;
			}
			if (kind === "house" && request && request.openingHouse && !request.openingHouseFallbackStage && Array.isArray(request.openingFoodDistrictAnchor))
			{
				const reserve = Math.max(0, Number(request.openingFoodDistrictReserveRadius) || 34);
				if (SquareVectorDistance(position, request.openingFoodDistrictAnchor) < reserve * reserve)
					return false;
			}
			if (kind === "house" && request && request.openingHouse &&
			    Array.isArray(request.openingWoodStorehousePosition) && Array.isArray(request.woodDistrictAnchor))
			{
				// Storehouse must remain between the opening House and its wood mass.
				const store = request.openingWoodStorehousePosition;
				const toWoodX = request.woodDistrictAnchor[0] - store[0];
				const toWoodZ = request.woodDistrictAnchor[1] - store[1];
				const toHouseX = position[0] - store[0];
				const toHouseZ = position[1] - store[1];
				if (!request.openingHouseFallbackStage && toWoodX * toHouseX + toWoodZ * toHouseZ > 0)
					return false;
				const storeDistance = Math.sqrt(SquareVectorDistance(position, store));
				if (request.openingHouseFallbackStage !== 2 &&
				    (storeDistance < (Number(request.minimumStorehouseDistance) || 10) ||
				     storeDistance > (Number(request.maximumStorehouseDistance) || 20)))
					return false;
			}
			if (kind === "temple" && request && Number(request.templeMinimumWorkerCoverage) > 0)
			{
				const radius = Number(request.templeAuraRadius) || 72;
				const r2 = radius * radius;
				let covered = 0;
				for (const worker of gameState.getOwnUnits().values())
					if (worker && entityPosition(worker) && hasClass(worker, "Worker") &&
					    !worker.getMetadata(PlayerID, "PartOfArmy") && SquareVectorDistance(position, worker.position()) <= r2)
						++covered;
				if (covered < Number(request.templeMinimumWorkerCoverage))
					return false;
			}
			if (request && request.preserveFarmDistrict && farmDistrictReservation)
			{
				const margin = farmDistrictReservation.slotMargin;
				const buildingHalf = farmDistrictReservation.buildingHalf;
				const fieldHalf = farmDistrictReservation.fieldHalf;
				const farmHalf = farmDistrictReservation.farmHalf;
				// Reserve the FUTURE farm district, not only slots that happen to be legal
				// while berries/fruit still occupy the ground. This is the key IT14.24 fix:
				// houses/barracks cannot claim the space that an exhausted natural dropsite
				// will need for its permanent fields a minute later.
				for (const farm of farmDistrictReservation.farmsteads)
				{
					const distance = Math.sqrt(SquareVectorDistance(position, farm.position()));
					const relaxedStorehouseEdge = kind === "storehouse" && request && request.storehouseFarmEdgeRelax;
					if (!relaxedStorehouseEdge && !(request.openingHouse && request.openingHouseFallbackStage > 0) && distance < farmDistrictReservation.minimumDistance)
						return false;
					const dx = Math.abs(position[0] - farm.position()[0]);
					const dz = Math.abs(position[1] - farm.position()[1]);
					if (dx < Number(farmHalf.width) + Number(buildingHalf.width) + margin &&
					    dz < Number(farmHalf.depth) + Number(buildingHalf.depth) + margin)
						return false;
				}
				// More importantly, reserve every currently legal touching-field footprint.
				// Houses/barracks/markets may live outside the farm block, but may not consume
				// a slot that the field planner can already prove is usable.
				for (const slot of farmDistrictReservation.reservedSlots)
				{
					const dx = Math.abs(position[0] - slot.position[0]);
					const dz = Math.abs(position[1] - slot.position[1]);
					if (dx < Number(fieldHalf.width) + Number(buildingHalf.width) + margin &&
					    dz < Number(fieldHalf.depth) + Number(buildingHalf.depth) + margin)
						return false;
				}
			}
			if (kind === "field")
			{
				// A field is useful only when it is genuinely adjacent to its farmstead.
				// Engine snapping is allowed, but the snapped footprint may not drift beyond
				// the selected farmstead's approved local border-gap limit.
				const farmsteadId = Number(request && (request.foodHubId !== undefined ? request.foodHubId : request.farmsteadId));
				const farmstead = Number.isFinite(farmsteadId) ? gameState.getEntityById(farmsteadId) : undefined;
				if (!farmstead || !entityPosition(farmstead))
					return false;
				const hubKind = request && request.foodHubKind || "farmstead";
				const farmGeom = readTemplateGeometry(gameState, hubKind);
				const fieldGeom = readTemplateGeometry(gameState, "field");
				const farmHalf = farmGeom.halfExtents || { "width": farmGeom.radius, "depth": farmGeom.radius };
				const fieldHalf = fieldGeom.halfExtents || { "width": fieldGeom.radius, "depth": fieldGeom.radius };
				const farmAngle = farmstead.angle && Number.isFinite(Number(farmstead.angle())) ? Number(farmstead.angle()) :
					(request.anchorAngle ?? EXPERT_FARM_ANGLE);
				const angle = request.angle ?? farmAngle;
				if (fieldEdgeGap(farmstead.position(), farmAngle, farmHalf, position, angle, fieldHalf) >
				    (request.maxBorderGap ?? 2) + 0.001 || this.overlapsPendingField(position, angle, fieldHalf))
					return false;
			}
			if (kind === "house")
			{
				// IT14.85: Houses may compact against other Houses, but never consume the pad
				// where a current or likely next wood dropsite belongs. Existing Storehouses
				// protect their work ring; dense unserved forests protect several prospective
				// Storehouse centres before the wood planner has formally requested one.
				const radius = Number(mergePolicy().houseWoodWorksiteExclusionRadius) || 24;
				for (const store of [...this.builtByClass(gameState, "Storehouse"), ...this.foundationsByClass(gameState, "Storehouse")])
					if (entityPosition(store) && SquareVectorDistance(position, store.position()) < radius * radius)
						return false;
				const futureRadius = Number(mergePolicy().houseProspectiveWoodSiteExclusionRadius) || 20;
				for (const pad of prospectiveHouseWoodPads)
					if (SquareVectorDistance(position, pad) < futureRadius * futureRadius)
						return false;
			}
			if (kind === "farmstead")
			{
				if (request.fruitPositions && !request.fruitPositions.some(pos => SquareVectorDistance(pos, position) <= 18 * 18))
					return false;
				const farmsteadSpacing = request && request.resourceServiceFood ? 14 : 30;
				for (const ent of [...this.builtByClass(gameState, "Farmstead"), ...this.foundationsByClass(gameState, "Farmstead")])
					if (entityPosition(ent) && SquareVectorDistance(position, ent.position()) < farmsteadSpacing * farmsteadSpacing)
						return false;
				const minimumFieldSlots = Number(request && request.minimumFieldSlots) || 0;
				if ((minimumFieldSlots > 0 || Number(request && request.minimumLiveFieldSlots) > 0) && farmCapacityAt)
				{
					const live = farmCapacityAt(position);
					const minimumLive = Math.max(0, Number(request && request.minimumLiveFieldSlots) || 0);
					// IT14.84: live capacity is the proof that this opening location is not
					// permanently boxed in. Future geometric capacity may forgive berries/fruit,
					// but it may never substitute for the opening's live-slot floor.
					if (minimumLive > 0 && live < minimumLive)
						return false;
					const future = farmFutureCapacityAt ? farmFutureCapacityAt(position) : live;
					const capacity = request && (request.openingNaturalFood || request.naturalExpansionFood) ? Math.max(live, future) : live;
					if (capacity < minimumFieldSlots)
						return false;
				}
			}
			if (kind === "storehouse" && this.builtByClass(gameState, "Storehouse").length)
			{
				const spacing = request && request.resourceGeneric === "mixed" ?
					(Number(mergePolicy().resourceForecastStorehouseMinimumSpacing) || 12) : request && request.resourceService ?
					(Number(mergePolicy().resourceServiceStorehouseMinimumSpacing) || 10) : mergePolicy().woodStorehouseMinimumSpacing;
				for (const ent of this.builtByClass(gameState, "Storehouse"))
					if (SquareVectorDistance(position, ent.position()) < spacing * spacing)
						return false;
				// IT14.89 unified payback gate. Every non-opening Storehouse request that
				// knows its resource mass must shorten the weighted average haul by a real
				// amount. This applies equally to wood, stone and metal request paths.
				const minimumGain = Math.max(0, Number(request && request.minimumAverageDistanceGain) || 0);
				if (minimumGain > 0 && request && Array.isArray(request.resourcePoints) && request.resourcePoints.length)
				{
					const gain = this.storehouseAverageDistanceGain(gameState, request.resourceGeneric || "wood", request.resourcePoints, position);
					if (Number.isFinite(gain) && gain < minimumGain)
						return false;
				}
			}
			if (kind === "market" && Number(request && request.minimumMarketSpacing) > 0)
			{
				const spacing = Number(request.minimumMarketSpacing);
				const markets = [...this.builtByClass(gameState, "Market"), ...this.foundationsByClass(gameState, "Market")].filter(ent => entityPosition(ent));
				for (const ent of markets)
					if (SquareVectorDistance(position, ent.position()) < spacing * spacing)
						return false;
				if (request.role === "phase3_town_support")
				{
					const coreCC = this.findCC(gameState);
					const maxCC = Number(request.maximumCCDistance) || 210;
					if (coreCC && entityPosition(coreCC) && SquareVectorDistance(position, coreCC.position()) > maxCC * maxCC)
						return false;
					const first = markets[0];
					// P3 Boom's second Market is phase utility. Both endpoints still need legal
					// own-territory/access placement, but a future trade-line aesthetic must not
					// veto the building that unlocks City.
					if (!request.phaseUtilityPlacement && first && isLineInsideEnemyTerritory(gameState, first.position(), position, 35))
						return false;
				}
			}
			if (kind === "tower")
				for (const ent of [...this.builtByClass(gameState, "Tower"), ...this.foundationsByClass(gameState, "Tower")])
					if (entityPosition(ent) && SquareVectorDistance(position, ent.position()) < 34*34)
						return false;
			return true;
		};
		if (kind === "storehouse")
			ports.scoreCandidate = (position, request, index) =>
			{
				let score = Number(index) || 0;
				if (request && request.openingStorehouse)
				{
					const policy = mergePolicy();
					const candidateSite = Array.isArray(request.candidateWoodSites) ? request.candidateWoodSites[index] : undefined;
					const points = candidateSite && Array.isArray(candidateSite.resourcePoints) ? candidateSite.resourcePoints :
						(Array.isArray(request.resourcePoints) ? request.resourcePoints : []);
					if (points.length)
					{
						let totalWeight = 0, distanceScore = 0;
						for (const point of points)
						{
							if (!point || !Array.isArray(point.position)) continue;
							const weight = Math.max(0.001, Number(point.weight) || 1);
							totalWeight += weight;
							distanceScore += Math.sqrt(SquareVectorDistance(point.position, position)) * weight;
						}
						if (totalWeight > 0)
							score += (Number(policy.openingStorehouseWoodDistanceScoreWeight) || 180) * distanceScore / totalWeight;
					}
					if (Array.isArray(request.foodDistrictAnchor))
					{
						const radius = Number(policy.openingStorehouseFoodDistrictPreserveRadius) || 42;
						const distance = Math.sqrt(SquareVectorDistance(position, request.foodDistrictAnchor));
						if (distance < radius)
							score += (Number(policy.openingStorehouseFoodDistrictPenalty) || 160) * (radius - distance);
					}
					if (Array.isArray(request.ccAnchor))
					{
						const radius = Number(policy.openingStorehouseCCCorePreserveRadius) || 30;
						const distance = Math.sqrt(SquareVectorDistance(position, request.ccAnchor));
						if (distance < radius)
							score += (Number(policy.openingStorehouseCCCorePenalty) || 1200) * (radius - distance);
					}
					// Keep the Storehouse useful as a dropsite while choosing the OUTER edge
					// of the same selected forest patch when two legal positions are similar.
					const worksiteAnchor = candidateSite && Array.isArray(candidateSite.position) ? candidateSite.position : request.worksiteAnchor;
					if (Array.isArray(worksiteAnchor))
						score += 8 * Math.sqrt(SquareVectorDistance(position, worksiteAnchor));
					return score;
				}
				if (!request)
					return score;
				// IT14.89: put the Storehouse beside the RESOURCE MASS, not beside the first
				// target in a worker list. This fixes fringe-tree lumber camps and naturally
				// centers mineral Storehouses on the mine(s) they are meant to service.
				const points = Array.isArray(request.resourcePoints) ? request.resourcePoints : [];
				if (points.length)
				{
					let totalWeight = 0, distanceScore = 0, obstructionScore = 0;
					const obstructionSample = points.slice(0, 12);
					for (const point of points)
					{
						if (!point || !Array.isArray(point.position)) continue;
						const weight = Math.max(0.001, Number(point.weight) || 1);
						totalWeight += weight;
						distanceScore += Math.sqrt(SquareVectorDistance(point.position, position)) * weight;
					}
					let obstructionWeight = 0;
					for (const point of obstructionSample)
					{
						const weight = Math.max(0.001, Number(point.weight) || 1);
						obstructionWeight += weight;
						obstructionScore += this.lineObstructionPenalty(ports.obstructionMap, point.position, position) * weight;
					}
					const policy = mergePolicy();
					if (totalWeight > 0)
						score += (Number(policy.storehouseResourceDistanceScoreWeight) || 140) * distanceScore / totalWeight;
					if (obstructionWeight > 0)
						score += (Number(policy.storehouseResourceObstructionScoreWeight) || 30) * obstructionScore / obstructionWeight;
					if (Array.isArray(request.worksiteAnchor))
						score += 8 * Math.sqrt(SquareVectorDistance(request.worksiteAnchor, position));
					return score;
				}
				// Legacy fallback for unusual requests that do not provide resource points.
				if (!request.resourceService && Array.isArray(request.worksiteAnchor))
				{
					const distance = Math.sqrt(SquareVectorDistance(request.worksiteAnchor, position));
					score += 120 * distance;
					score += 45 * this.lineObstructionPenalty(ports.obstructionMap, request.worksiteAnchor, position);
					return score;
				}
				if (!request.resourceService)
					return score;
				const sources = Array.isArray(request.pathSources) ? request.pathSources : [];
				for (const source of sources)
				{
					const distance = Math.sqrt(SquareVectorDistance(source, position));
					score += 150 * distance;
					score += 35 * this.lineObstructionPenalty(ports.obstructionMap, source, position);
				}
				return score / Math.max(1, sources.length || 1);
			};
		else if (kind === "house")
			ports.scoreCandidate = (position, request, index) =>
			{
				let score = Number(index) || 0;
				if (request && request.openingHouse)
				{
					const coreCC = this.findCC(gameState);
					if (coreCC && entityPosition(coreCC))
						score += 45 * Math.abs(Math.sqrt(SquareVectorDistance(position, coreCC.position())) - (Number(request.preferredCCDistance) || 38));
					if (Array.isArray(request.openingFoodDistrictAnchor))
					{
						const radius = Number(request.openingFoodDistrictReserveRadius) || 34;
						const distance = Math.sqrt(SquareVectorDistance(position, request.openingFoodDistrictAnchor));
						if (distance < radius + 10)
							score += (Number(mergePolicy().openingHouseFoodDistrictPenalty) || 12000) * Math.max(0, radius + 10 - distance);
					}
					if (Array.isArray(request.woodDistrictAnchor))
						score += 12 * Math.sqrt(SquareVectorDistance(position, request.woodDistrictAnchor));
					if (Array.isArray(request.openingWoodStorehousePosition))
					{
						const store = request.openingWoodStorehousePosition;
						score += 300 * Math.sqrt(SquareVectorDistance(position, store));
						if (Array.isArray(request.woodDistrictAnchor) &&
						    (position[0] - store[0]) * (request.woodDistrictAnchor[0] - store[0]) +
						    (position[1] - store[1]) * (request.woodDistrictAnchor[1] - store[1]) > 0)
							score += 10000;
					}
					return score;
				}
				if (farmDistrictReservation)
					for (const farm of farmDistrictReservation.farmsteads)
					{
						const distance = Math.sqrt(SquareVectorDistance(position, farm.position()));
						if (distance < farmDistrictReservation.preferredDistance)
							score += 100000 + 1000 * (farmDistrictReservation.preferredDistance - distance);
					}
				return score;
			};
		else if (kind === "temple")
			ports.scoreCandidate = (position, request, index) =>
			{
				const radius = Number(request && request.templeAuraRadius) || 72;
				const r2 = radius * radius;
				let covered = 0, mineralCovered = 0, farmCovered = 0;
				for (const worker of gameState.getOwnUnits().values())
					if (worker && entityPosition(worker) && hasClass(worker, "Worker") &&
					    !worker.getMetadata(PlayerID, "PartOfArmy") &&
					    SquareVectorDistance(position, worker.position()) <= r2)
					{
						++covered;
						const job = worker.getMetadata ? worker.getMetadata(PlayerID, JOB_METADATA) : undefined;
						if (job === "stone" || job === "metal") ++mineralCovered;
						if (job === "farm" || job === "food" || job === "food_owned") ++farmCovered;
					}
				let score = (Number(index) || 0) - covered * 9000 - mineralCovered * 3500 - farmCovered * 1200;
				if (request && request.firstTempleCentral)
				{
					const coreCC = this.findCC(gameState);
					if (coreCC && entityPosition(coreCC))
						score += 80 * Math.abs(Math.sqrt(SquareVectorDistance(position, coreCC.position())) - (Number(request.preferredCCDistance) || 30));
				}
				return score;
			};
		else if (kind === "market")
			ports.scoreCandidate = (position, request, index) =>
			{
				// IT14.48: IT14.47 accidentally referenced `request` while constructing
				// placement ports, before the request callback argument existed. That caused
				// the post-P2 market attempt to throw every update. `request` is only valid
				// inside this callback. Preserve the normal farm-district exclusion score for
				// Market #1, then add long-route scoring only to the Town-support Market #2.
				let score = Number(index) || 0;
				if (farmDistrictReservation)
					for (const farm of farmDistrictReservation.farmsteads)
					{
						const distance = Math.sqrt(SquareVectorDistance(position, farm.position()));
						if (distance < farmDistrictReservation.preferredDistance)
							score += 100000 + 1000 * (farmDistrictReservation.preferredDistance - distance);
					}
				if (!request || request.role !== "phase3_town_support")
					return score;

				const first = this.builtByClass(gameState, "Market").find(ent => ent && entityPosition(ent));
				const cc = this.findCC(gameState);
				const firstPos = first && first.position();
				const ccPos = cc && cc.position();
				const marketDistance = firstPos ? Math.sqrt(SquareVectorDistance(position, firstPos)) : 0;
				const ccDistance = ccPos ? Math.sqrt(SquareVectorDistance(position, ccPos)) : 0;
				const preferred = Number(request.preferredMarketDistance) || Number(mergePolicy().phase2SecondMarketPreferredDistance) || 120;
				const maximumCC = Number(request.maximumCCDistance) || Number(mergePolicy().phase2SecondMarketMaximumCCDistance) || 210;
				const tooFar = Math.max(0, ccDistance - maximumCC);
				// Route length is useful, but after the preferred length the marginal benefit
				// is smaller than the cost/risk of walking toward the map edge. This makes
				// ~120m a target rather than blindly maximizing distance.
				return score + 45 * Math.abs(marketDistance - preferred) + 2500 * tooFar;
			};
		else if (kind === "farmstead")
			ports.scoreCandidate = (position, request) =>
			{
				const sources = request && Array.isArray(request.pathSources) ? request.pathSources : [];
				let score = 0;
				let nearestSource = Infinity;
				const sourceDistances = [];
				for (const source of sources)
				{
					const distance = Math.sqrt(SquareVectorDistance(source, position));
					sourceDistances.push(distance);
					nearestSource = Math.min(nearestSource, distance);
					score += distance;
					score += 25 * this.lineObstructionPenalty(ports.obstructionMap, source, position);
				}
				// IT14.86 opening berries: score the CLUSTER, not one lucky bush. The former
				// 55x nearest-bush term could prefer a Farmstead touching one berry while two
				// neighbours sat several metres farther away. A human normally slides the
				// dropsite between the bushes so two/three of them are almost touching it.
				// Preserve the live-Field-capacity gates below; this only ranks otherwise-legal
				// opening sites more efficiently.
				if (request && request.openingNaturalFood && sourceDistances.length)
				{
					sourceDistances.sort((a, b) => a - b);
					const serviced = sourceDistances.slice(0, Math.min(3, sourceDistances.length));
					const servicedSum = serviced.reduce((sum, distance) => sum + distance, 0);
					const thirdDistance = serviced[serviced.length - 1];
					const closeRadius = Math.max(12, (Number(request.templateRadius) || 0) +
						(Number(mergePolicy().openingFarmsteadMultiBushExtraRadius) || 6));
					const closeCount = Math.min(3, sourceDistances.filter(distance => distance <= closeRadius).length);
					score += 45 * servicedSum + 90 * thirdDistance + 5 * nearestSource;
					score -= (Number(mergePolicy().openingFarmsteadMultiBushReward) || 900) * closeCount;
				}
				if (request && request.naturalExpansionFood && Number.isFinite(nearestSource))
					score += 140 * nearestSource;
				if (request.fruitPositions?.length)
				{
					const distance = Math.sqrt(Math.min(...request.fruitPositions.map(p => SquareVectorDistance(p, position))));
					score += 15000 * Math.max(0, distance - 9) + 500 * distance;
				}
				// Live field capacity is the strongest score for permanent farm hubs.
				// This prevents IT7's "three farmsteads, three fields" starvation pattern.
				const liveCapacity = farmCapacityAt ? farmCapacityAt(position) : 0;
				const futureCapacity = farmFutureCapacityAt ? farmFutureCapacityAt(position) : liveCapacity;
				// IT14.99: count FUTURE usable sides, not merely food service. A Farmstead
				// tucked against a House/Barracks may service berries perfectly but permanently
				// lose one quarter of its field ring. Strongly demote <4-side sites while
				// retaining a score (not a hard gate) so constrained maps can still recover.
				const ringPreferred = Math.max(3, Number(mergePolicy().farmsteadFutureRingPreferredSlots) || 4);
				// A projected ring can include rocks, buildings and berries.
				// Rank proven layouts ahead of hypothetical extra sides.
				score += 32000 * Math.max(0, 3 - liveCapacity) + 15000 * Math.max(0, 4 - liveCapacity);
				if (futureCapacity < ringPreferred)
					score += (Number(mergePolicy().farmsteadFutureRingMissingSlotPenalty) || 12000) * (ringPreferred - futureCapacity);
				else
					score -= 1200 * Math.min(futureCapacity, ringPreferred + 1);
				const capacity = request && (request.openingNaturalFood || request.naturalExpansionFood) ?
					Math.max(liveCapacity, futureCapacity) : liveCapacity;
				const preferredSpacing = Math.max(0, Number(request && request.preferredFarmsteadSpacing) || 0);
				if (preferredSpacing > 0)
					for (const existing of [...this.builtByClass(gameState, "Farmstead"), ...this.foundationsByClass(gameState, "Farmstead")])
					{
						if (!existing || !entityPosition(existing))
							continue;
						const distance = Math.sqrt(SquareVectorDistance(position, existing.position()));
						if (distance < preferredSpacing)
							score += 6000 * (preferredSpacing - distance);
					}
				const preferredCapacity = Number(request && request.preferredFieldSlots) || 0;
				if (preferredCapacity > 0 && capacity < preferredCapacity)
					score += (request && request.openingNaturalFood ? 900 : 300) * (preferredCapacity - capacity);
				if (request && request.openingNaturalFood)
				{
					// IT14.84: g4 was dominating the old score even when live=0, so the nearest
					// berry bush could win despite surrounding permanent obstructions. Make real
					// buildable Field space the primary opening tie-breaker; future/depleted
					// geometry remains useful, but secondary.
					const preferredLive = Math.max(0, Number(request.preferredLiveFieldSlots) || 0);
					if (liveCapacity < preferredLive)
						score += 7000 * (preferredLive - liveCapacity);
					score -= 1800 * liveCapacity;
					score -= 900 * futureCapacity;
				}
				for (let i = 0; i < 16; ++i)
				{
					const a = 2 * Math.PI * i / 16;
					const sample = [position[0] + 24 * Math.cos(a), position[1] + 24 * Math.sin(a)];
					score += 8 * this.lineObstructionPenalty(ports.obstructionMap, position, sample);
				}
				score -= (request && request.openingNaturalFood ? 220 : request && request.naturalExpansionFood ? 80 : 120) * capacity;
				return score / Math.max(1, sources.length || 1);
			};
		else if ((kind === "house" || kind === "barracks" || kind === "stable" || kind === "market" || kind === "forge" || kind === "temple" || kind === "arsenal" || kind === "gymnasium" || kind === "prytaneion") && farmDistrictReservation)
			ports.scoreCandidate = (position, request, index) =>
			{
				// Preserve each building's existing candidate ordering once it is outside the
				// food district. Candidates inside the preferred farm radius receive a large
				// penalty, so houses form the outer edge and military/economic buildings do
				// not steal the farmstead's near-field ring merely because they are legal.
				let score = Number(index) || 0;
				for (const farm of farmDistrictReservation.farmsteads)
				{
					const distance = Math.sqrt(SquareVectorDistance(position, farm.position()));
					if (distance < farmDistrictReservation.preferredDistance)
						score += 100000 + 1000 * (farmDistrictReservation.preferredDistance - distance);
				}
				return score;
			};
		return ports;
	}

	affordableNewFields(gameState)
	{
		const manager = gameState.ai.queueManager;
		const available = manager.getAvailableResources(gameState);
		const bank = gameState.getResources();
		const own = manager.accounts.field || {};
		const plans = gameState.ai.queues.field?.plans || [];
		const costs = gameState.getTemplate(gameState.applyCiv(BUILDING_SPECS.field.template)).cost();
		let count = Infinity;
		for (const r of ["food", "wood", "stone", "metal"])
		{
			if (!(costs[r] > 0))
				continue;
			const committed = plans.reduce((n, plan) => n + (plan.getCost()[r] || 0), 0);
			const remaining = (available[r] || 0) + (own[r] || 0) - committed;
			// Allow the first authorized field to compete for wood through Petra's
			// priority system. Extra parallel orders require uncommitted funds.
			const first = !plans.length && bank[r] >= costs[r] ? 1 : 0;
			count = Math.min(count, Math.max(first, Math.floor(remaining / costs[r])));
		}
		return Math.max(0, count);
	}

	prepareExecution(gameState, frame, cc, accessIndex, foodObservation)
	{
		const policy = mergePolicy();
		const merged = { "builds": {}, "maintenance": {}, "training": this.trainingExecution(gameState, cc) };
		const executableActions = [];
		const builtFields = this.builtByClass(gameState, "Field").length;
		const missingFields = Math.max(0, Number(frame.economy && frame.economy.derived && frame.economy.derived.desiredFields || 0) - builtFields);
		const phase = typeof gameState.currentPhase === "function" ? Number(gameState.currentPhase()) || 1 : 1;
		const wood = Number(gameState.getResources().wood) || 0;
		let fieldBudget;
		if (frame.actions.some(a => a.type === "BUILD" && a.kind === "field"))
			fieldBudget = this.affordableNewFields(gameState);
		const fieldTaskCap = (phase >= 2 || wood >= policy.fieldParallelExpansionWoodBank) && missingFields >= 4 ?
			policy.maxConcurrentFieldTasksSurplus : policy.maxConcurrentFieldTasks;
		// IT14.85: a dedicated permanent Farmstead must select/reserve its field district
		// before same-frame Temple/Market/Storehouse/etc. placement is evaluated. Preserve
		// every other action's original relative order.
		const permanentFarmRoles = new Set(["farm_hub", "farm_hub_constrained", "farm_hub_deadlock", "second_barracks_food_block"]);
		const orderedActions = [...frame.actions].sort((a, b) =>
		{
			const af = a && a.type === "BUILD" && a.kind === "farmstead" && permanentFarmRoles.has(a.role || "") ? 0 : 1;
			const bf = b && b.type === "BUILD" && b.kind === "farmstead" && permanentFarmRoles.has(b.role || "") ? 0 : 1;
			return af - bf;
		});
		for (const action of orderedActions)
		{
			if (action.type === "BUILD")
			{
				if (action.kind === "field")
				{
					if (fieldBudget <= 0 && gameState.ai.elapsedTime - (this.lastFieldBudgetLog ?? -100) >= 20)
					{
						this.lastFieldBudgetLog = gameState.ai.elapsedTime;
						aiWarn("[EXPERT-FARM] deferred reason=budget wood=" + Math.round(wood) +
							" queued=" + gameState.ai.queues.field.plans.length);
					}
					if (fieldBudget <= 0 || this.activeFieldTasks.length >= fieldTaskCap)
						continue;
				}
				else if (this.activeTaskByKind[action.kind])
					continue;
				else if (action.kind === "farmstead" && permanentFarmRoles.has(action.role) &&
				    this.builtByClass(gameState, "Farmstead").length &&
				    (this.activeFieldTasks.length || this.farmCapacitySnapshot(gameState, accessIndex).openFieldSlots > 0))
					continue;

				const request = this.placementRequest(gameState, action, cc, accessIndex, foodObservation);
				if (!request)
					continue;
				const oneFrame = { ...frame, "actions": [action], "training": { "action": "NONE", "batch": 0 } };
				let prepared = prepareMechanicalExecution(gameState, oneFrame, {
					"placements": { [buildKey(action)]: request }, "training": {}
				}, { "placement": this.placementPorts(gameState, action.kind, accessIndex) }, this.foundationTracker, { "playerId": PlayerID });
				let exec = prepared.execution.builds[buildKey(action)];
				// IT15.8.20: retry within this decision, not minutes later. Only opening-house
				// layout preferences relax; territory, access, obstructions, resource corridors,
				// prospective wood dropsites and explicit farm footprints retain their veto.
				if (!exec && request.openingHouse)
				{
					for (const stage of [1, 2])
					{
						if (prepared.blocked?.some(item => item.reason === "no-eligible-starter"))
							break;
						request.openingHouseFallbackStage = stage;
						request.minimumCCDistance = 0;
						request.maximumCCDistance = stage === 1 ? 96 : 0;
						request.minimumStorehouseDistance = 8;
						request.maximumStorehouseDistance = 30;
						prepared = prepareMechanicalExecution(gameState, oneFrame, {
							"placements": { [buildKey(action)]: request }, "training": {}
						}, { "placement": this.placementPorts(gameState, action.kind, accessIndex) }, this.foundationTracker, { "playerId": PlayerID });
						exec = prepared.execution.builds[buildKey(action)];
						aiWarn("[EXPERT-IT15.8.20-HOUSE] t=" + Math.round(gameState.ai.elapsedTime) +
							" stage=" + stage + " result=" + (exec ? "placed" : "no-legal-position"));
						if (exec) break;
					}
				}
				if (!exec)
				{
					const blocked = prepared.blocked && prepared.blocked.find(item => item.key === buildKey(action));
					if (blocked?.reason === "no-eligible-starter")
					{
						aiWarn("[EXPERT-BUILD] deferred kind=" + action.kind + " reason=builder");
						delete this.pendingWoodSelectionByTask[request.taskId];
						delete this.pendingFoodSelectionByTask[request.taskId];
						continue;
					}
					const rejected = prepared.diagnostics && prepared.diagnostics[buildKey(action)] || [];
					if (action.kind === "field" && Number.isFinite(Number(request.farmsteadId)))
						this.fieldPlacementFailures[request.farmsteadId] = Number(this.fieldPlacementFailures[request.farmsteadId] || 0) + 1;
					if (action.kind === "farmstead" && ["farm_hub", "farm_hub_constrained", "farm_hub_deadlock", "second_barracks_food_block"].includes(action.role || ""))
						++this.farmsteadPlacementFailures;
					const placementKey = action.kind + ":" + (action.role || "primary");
					this.placementFailureCounts[placementKey] = Number(this.placementFailureCounts[placementKey] || 0) + 1;
					this.placementFailureAt[placementKey] = Number(gameState.ai.elapsedTime) || 0;
					if (action.kind === "cleruchy" && Array.isArray(action.resourceAnchor))
					{
						const at = Number(gameState.ai.elapsedTime) || 0;
						const radius2 = Math.pow(Math.max(12, Number(mergePolicy().athensCleruchyFailedAnchorRadius) || 36), 2);
						this.failedCleruchyAnchors = (this.failedCleruchyAnchors || []).filter(item =>
							item && Array.isArray(item.position) && SquareVectorDistance(item.position, action.resourceAnchor) > radius2);
						this.failedCleruchyAnchors.push({ position: [...action.resourceAnchor], at });
						this.failedCleruchyAnchors = this.failedCleruchyAnchors.slice(-12);
						aiWarn("[EXPERT-EXPAND] blacklist cleruchy-anchor x=" + action.resourceAnchor[0].toFixed(1) +
							" z=" + action.resourceAnchor[1].toFixed(1) + " failures=" + this.placementFailureCounts[placementKey]);
					}
					const foodBlockDiag = action.kind === "farmstead" && action.role === "second_barracks_food_block" ?
						" need=" + Math.max(1, Number(action.minimumFieldSlotsNeeded) || 1) +
						" minNow=" + Math.max(1, Number(request.minimumFieldSlots) || 1) +
						" failures=" + Number(this.farmsteadPlacementFailures || 0) : "";
					const rejectionSummary = {};
					for (const item of rejected)
						rejectionSummary[item && item.reason || "unknown"] = Number(rejectionSummary[item && item.reason || "unknown"] || 0) + 1;
					aiWarn("[EXPERT-PLACE] blocked kind=" + action.kind + " role=" + (action.role || "primary") +
						" reason=" + (blocked && blocked.reason || "unknown") + " rejected=" + rejected.length +
						" rejectionTypes=" + Object.entries(rejectionSummary).map(([reason, count]) => reason + ":" + count).join(",") + foodBlockDiag);
					delete this.pendingWoodSelectionByTask[request.taskId];
					delete this.pendingFoodSelectionByTask[request.taskId];
					continue;
				}
				if (action.kind === "farmstead" && ["farm_hub", "farm_hub_constrained", "farm_hub_deadlock", "second_barracks_food_block"].includes(action.role || ""))
					this.farmsteadPlacementFailures = 0;
				if (action.kind === "tower")
				{
					this.lastEmergencyTowerTime = Number(gameState.ai.elapsedTime) || 0;
					++this.emergencyTowerCount;
					aiWarn("[EXPERT-DEF] emergency tower queued count=" + this.emergencyTowerCount +
						" foe=" + (this.expertDefenseState.foeCount || 0));
				}
				// A prepared House plan is not proof that a foundation will actually appear.
				// Keep housing recovery debt until the House itself completes.
				if (action.kind !== "house")
					this.placementFailureCounts[action.kind + ":" + (action.role || "primary")] = 0;
				if (action.kind === "storehouse" && request.openingStorehouse)
				{
					const selectedSite = Array.isArray(request.candidateWoodSites) ? request.candidateWoodSites[Number(exec.candidateIndex)] : undefined;
					const authoritative = selectedSite || {
						"position": request.worksiteAnchor,
						"treeIds": request.selectedTreeIds,
						"resourcePoints": request.resourcePoints
					};
					this.pendingWoodSelectionByTask[exec.taskId] = { ...authoritative };
					this.primaryWoodWorksite = {
						"position": [...exec.position], "taskId": exec.taskId, "pending": true,
						"treeIds": [...(authoritative.treeIds || [])]
					};
					aiWarn("[EXPERT-WOOD] authoritative opening site task=" + exec.taskId +
						" candidate=" + Number(exec.candidateIndex) + " trees=" + (authoritative.treeIds || []).length +
						" store=" + exec.position[0].toFixed(1) + "," + exec.position[1].toFixed(1));
				}
				this.activeTaskBuildIntent[exec.taskId] = {
					"builderPool": Array.isArray(action.builderPool) ? [...action.builderPool] : undefined,
					"requiredBuilderIds": Array.isArray(action.requiredBuilderIds) ? [...action.requiredBuilderIds] : undefined,
					"builderCount": Number(action.builderCount) || undefined,
					"builderJobPriority": action.builderJobPriority ? { ...action.builderJobPriority } : undefined,
					"priority": Number(action.priority) || undefined,
					"role": action.role || "primary",
					"resourceGeneric": request.resourceGeneric || action.resourceGeneric || undefined,
					"woodExpansionMode": request.woodExpansionMode || action.woodExpansionMode || undefined,
					"farmsteadId": action.kind === "field" && Number.isFinite(Number(request.farmsteadId)) ? Number(request.farmsteadId) : undefined,
					"committedFieldCount": action.kind === "farmstead" ? Number(action.committedFieldCount) || undefined : undefined,
					"committedFarmsteadId": action.kind === "field" && Number.isFinite(Number(action.requiredFarmsteadId)) ? Number(action.requiredFarmsteadId) : undefined
				};
				if (action.kind === "field" && Array.isArray(action.requiredBuilderIds))
					for (const workerId of action.requiredBuilderIds)
					{
						const worker = gameState.getEntityById(Number(workerId));
						if (worker && worker.getMetadata && worker.setMetadata &&
						    worker.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true)
							worker.setMetadata(PlayerID, EXPERT_FUTURE_FARM_TASK, exec.taskId);
					}
				if (action.kind === "house")
				{
					const houseGeom = readTemplateGeometry(gameState, "house");
					const half = houseGeom.halfExtents || { "width": houseGeom.radius, "depth": houseGeom.radius };
					const expected = 2 * Math.max(Number(half.width) || houseGeom.radius, Number(half.depth) || houseGeom.radius) +
						(Math.max(0.25, Number(mergePolicy().houseSnapGap) || 0.75));
					let nearest = Infinity, nearestId = -1;
					for (const house of this.builtByClass(gameState, "House"))
						if (house && entityPosition(house))
						{
							const distance = Math.sqrt(SquareVectorDistance(exec.position, house.position()));
							if (distance < nearest) { nearest = distance; nearestId = house.id(); }
						}
					if (nearestId >= 0 && nearest <= expected * 1.35)
					{
						const footprint = 2 * Math.max(Number(half.width) || houseGeom.radius, Number(half.depth) || houseGeom.radius);
						const edgeGap = Math.max(0, nearest - footprint);
						aiWarn("[EXPERT-HOUSE-SNAP] task=" + exec.taskId + " beside=" + nearestId +
							" center=" + nearest.toFixed(1) + " edgeGap=" + edgeGap.toFixed(2));
					}
				}
				if (action.kind === "farmstead")
				{
					this.pendingFarmsteadPositions[exec.taskId] = {
						"position": [...exec.position],
						"angle": Number.isFinite(Number(request.angle)) ? Number(request.angle) : EXPERT_FARM_ANGLE,
						"role": action.role || "primary"
					};
					aiWarn("[EXPERT-FARM-RESERVE] pending hub=" + exec.taskId + " role=" + (action.role || "primary") +
						" at=" + exec.position[0].toFixed(1) + "," + exec.position[1].toFixed(1));
				}
				if (action.kind === "field")
				{
					if (Number.isFinite(Number(request.farmsteadId)))
						this.fieldPlacementFailures[request.farmsteadId] = 0;
					--fieldBudget;
					this.activeFieldTasks.push(exec.taskId);
					this.pendingFieldPositions[exec.taskId] = [...exec.position];
					this.pendingFieldAngles[exec.taskId] = request.angle;
					const farm = Number.isFinite(Number(request.farmsteadId)) ? gameState.getEntityById(Number(request.farmsteadId)) : undefined;
					if (farm && entityPosition(farm))
					{
						const angle = farm.angle && Number.isFinite(Number(farm.angle())) ? Number(farm.angle()) : Number(request.angle) || EXPERT_FARM_ANGLE;
						const local = expertWorldToLocal(farm.position(), exec.position, angle);
						aiWarn("[EXPERT-FARM-PACK] hub=" + farm.id() + " angle=" + Math.round(request.angle * 180 / Math.PI) +
							" local=" + local[0].toFixed(1) + "," + local[1].toFixed(1) +
							" world=" + exec.position[0].toFixed(1) + "," + exec.position[1].toFixed(1));
					}
				}
				else
					this.activeTaskByKind[action.kind] = exec.taskId;
				delete this.taskStartedAt[exec.taskId];
				this.activeTaskBuildIntent[exec.taskId].queuedAt = gameState.ai.elapsedTime;
				merged.builds[buildKey(action)] = exec;
				executableActions.push(action);
			}
			else if (action.type === "MAINTAIN_CONSTRUCTION")
			{
				if (action.kind === "field")
					continue;
				const taskId = this.activeTaskByKind[action.kind];
				if (!taskId)
					continue;
				const existing = this.constructionWorkers(gameState, taskId).map(ent => ent.id());
				const oneFrame = { ...frame, "actions": [action], "training": { "action": "NONE", "batch": 0 } };
				const prepared = prepareMechanicalExecution(gameState, oneFrame, {
					"taskIds": { [buildKey(action)]: taskId, [action.kind]: taskId },
					"existingBuilderIds": { [buildKey(action)]: existing, [action.kind]: existing },
					"training": {}
				}, { "placement": {} }, this.foundationTracker, { "playerId": PlayerID });
				if (!prepared.execution.maintenance[action.kind])
					continue;
				merged.maintenance[action.kind] = prepared.execution.maintenance[action.kind];
				executableActions.push(action);
			}
			else
				executableActions.push(action);
		}
		return {
			"frame": { ...frame, "actions": executableActions },
			"execution": merged
		};
	}

	applySecondaryDepletionFieldTrigger(gameState, frame)
	{
		if (!this.secondaryNaturalDepletionFieldPending)
			return frame;
		const natural = frame && frame.state && frame.state.food ? frame.state.food : undefined;
		if (natural && Math.max(0, Number(natural.totalNaturalRemaining) || 0) > 0 &&
		    Number(natural.territoryNaturalRatio) > Number(mergePolicy().territoryNaturalFarmTransitionRatio || 0.25))
			return frame;
		if (this.builtByClass(gameState, "Field").length > 0)
		{
			this.secondaryNaturalDepletionFieldPending = false;
			return frame;
		}
		if (this.foundationsByClass(gameState, "Field").length > 0 || this.activeFieldTasks.length > 0 ||
		    (frame.actions || []).some(action => action.kind === "field" && action.type !== "RESERVE"))
			return frame;
		return { ...frame, "actions": [...(frame.actions || []), {
			"type": "BUILD", "kind": "field", "role": "secondary_depletion", "priority": 98,
			"builderPool": ["food", "food_owned", "farm"],
			"reason": "secondary natural-food branch exhausted; establish first permanent field"
		}] };
	}

	actionPorts()
	{
		return {
			"returnResources": returnResources,
			"createFixedConstructionPlan": (gameState, type, metadata, position, angle) =>
				new ExpertFixedConstructionPlan(gameState, type, metadata, position, angle),
			"createTrainingPlan": (gameState, type, metadata, number, maxMerge) =>
				new TrainingPlan(gameState, type, metadata, number, maxMerge)
		};
	}

	setFoodHomeForCluster(gameState, ent, cluster)
	{
		if (!ent || !cluster)
			return;
		const sources = (cluster.ids || []).map(id => gameState.getEntityById(Number(id))).filter(source => source && entityPosition(source));
		const clusterCenter = Array.isArray(cluster.center) ? cluster.center : centerOf(sources);
		if (!clusterCenter)
			return;
		const farms = this.builtByClass(gameState, "Farmstead").filter(farm => farm && entityPosition(farm));
		farms.sort((a, b) => SquareVectorDistance(a.position(), clusterCenter) - SquareVectorDistance(b.position(), clusterCenter) || a.id() - b.id());
		const nearest = farms[0];
		if (nearest && SquareVectorDistance(nearest.position(), clusterCenter) <= 50 * 50)
			ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, nearest.id());
		else
		{
			const oldId = Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD));
			const old = Number.isFinite(oldId) ? gameState.getEntityById(oldId) : undefined;
			if (!old || !entityPosition(old) || SquareVectorDistance(old.position(), clusterCenter) > 50 * 50)
				ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
		}
	}


	assignFoodHomeLocalWork(gameState, ent, home, accessIndex)
	{
		if (!ent || !entityPosition(ent) || !home || !entityPosition(home))
			return false;
		const radius = 20;
		const site = this.ownedFruitFor(gameState, ent);
		if (site.length)
			return this.keepFruitAssignment(gameState, ent, accessIndex);
		// IT15.1 Steven labor contract: food-home civilians are the permanent food
		// backbone. They do not become local lumberjacks/miners when a Field is missing.
		for (const generic of ["food"])
		{
			let source = gameState.getResourceSupplies ?
				[...gameState.getResourceSupplies("food").values()] : [];
			let candidates = source.filter(supply =>
			{
				const pos = entityPosition(supply);
				if (!pos || getLandAccess(gameState, supply) !== accessIndex || SquareVectorDistance(pos, home.position()) > radius * radius)
					return false;
				if (generic === "food")
				{
					if (hasClass(supply, "Animal") || hasClass(supply, "Field"))
						return false;
					const owner = this.HQ.territoryMap.getOwner(pos);
					if (owner !== PlayerID)
						return false;
				}
				return !supply.resourceSupplyAmount || supply.resourceSupplyAmount() > 0;
			});
			if (generic === "food")
				candidates = candidates.filter(supply => !isSupplyFull(gameState, supply));
			if (!candidates.length)
				continue;
			candidates.sort((a, b) =>
				SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()) ||
				a.id() - b.id());
			const target = candidates[0];
			if (this.depositBeforeResourceRetarget(gameState, ent, generic, "food-home-local"))
				return true;
			ent.setMetadata(PlayerID, JOB_METADATA, generic === "food" ? "food_owned" : "food_owned");
			ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
			ent.setMetadata(PlayerID, "gather-type", generic);
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
			const order = this.ensureLegalGatherOrder(gameState, ent, target);
			aiWarn("[EXPERT-LOCALITY] worker=" + ent.id() + " home=" + home.id() +
				" local=" + generic + " target=" + target.id() + " status=" + order.status);
			return order.status !== "FAILED";
		}
		return false;
	}

	assignFoodWorker(gameState, ent, foodNetwork, accessIndex)
	{
		if (hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
		{
			ent.setMetadata(PlayerID, FARM_LOCK, undefined);
			ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, undefined);
			ent.setMetadata(PlayerID, JOB_METADATA, "citizenSoldierWood");
			return this.assignSafeFallback(gameState, ent, accessIndex, ["wood", "metal", "stone"]);
		}
		const network = foodNetwork && Array.isArray(foodNetwork.clusters) ? foodNetwork : { clusters: [] };
		const clusters = network.clusters;
		const siteIds = decodeFoodSite(ent.getMetadata(PlayerID, FOOD_SITE));
		const previousSiteIds = decodeFoodSite(ent.getMetadata(PlayerID, FOOD_PREVIOUS_SITE));
		let lockedSiteIds = decodeFoodSite(ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK));
		let lockedCluster = matchingFoodCluster(clusters, lockedSiteIds);
		if (lockedSiteIds.length)
		{
			// IT14.29: the lock is authoritative at the SUPPLY level. IT14.27 trusted
			// the connected-cluster snapshot; when that snapshot temporarily stopped
			// reporting the covered secondary branch, workers abandoned berries that
			// were visibly still alive and started fields. Verify every locked entity
			// directly before declaring the branch exhausted.
			const lockedLive = lockedSiteIds.map(id => gameState.getEntityById(Number(id))).filter(supply =>
			{
				if (!supply || !entityPosition(supply) || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0)
					return false;
				const owner = this.HQ.territoryMap.getOwner(supply.position());
				return owner === PlayerID;
			});
			const lockedRemaining = lockedLive.reduce((sum, supply) =>
				sum + Math.max(0, Number(supply.resourceSupplyAmount()) || 0), 0);
			if (lockedRemaining > 0)
			{
				const liveIds = lockedLive.map(supply => supply.id());
				lockedCluster = {
					...(lockedCluster || {}),
					ids: liveIds,
					center: centerOf(lockedLive) || lockedCluster && lockedCluster.center,
					remaining: lockedRemaining,
					availableIds: lockedLive.filter(supply => !isSupplyFull(gameState, supply)).map(supply => supply.id())
				};
			}
			else
			{
				// Release only after the actual locked supplies are genuinely exhausted.
				if (this.builtByClass(gameState, "Field").length === 0 && !this.secondaryNaturalDepletionFieldPending)
				{
					this.secondaryNaturalDepletionFieldPending = true;
					aiWarn("[EXPERT-FARM] secondary natural branch exhausted; forcing first field");
				}
				ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, undefined);
				ent.setMetadata(PlayerID, EXPERT_WICKER_BRANCH, undefined);
				if (Number.isFinite(Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD))))
					ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, true);
				lockedSiteIds = [];
				lockedCluster = undefined;
			}
		}

		// Once a dedicated natural-food district converts to permanent farming,
		// keep its civilians local. They take/construct a nearby field first; while
		// the planner creates that capacity they may chop wood temporarily, but they
		// do not walk across the territory to another berry patch or distant farm.
		if (!lockedCluster && ent.getMetadata(PlayerID, FOOD_HOME_PERMANENT) === true)
		{
			const homeId = Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD));
			const home = Number.isFinite(homeId) ? gameState.getEntityById(homeId) : undefined;
			if (home && entityPosition(home))
			{
				// IT15.0 locality contract: a civilian that built/owns this food district
				// gathers the natural food beside it before any secondary-resource fallback.
				// This is deliberately checked BEFORE fields because the Farmstead was paid
				// for to service this natural cluster in the first place.
				if (this.assignFoodHomeLocalWork(gameState, ent, home, accessIndex))
					return true;
				if (this.assignFarmWorker(gameState, ent, accessIndex))
					return true;
				if (this.assignFoodInfrastructureWorker(gameState, ent))
					return true;

				// Locality is strong, not suicidal. Once this home district really has the
				// user's 3+ fields AND no legal local slot remains even with the modest
				// exhausted-dropsite reuse ring, release the crew to the next food district.
				const policy = mergePolicy();
				const localFields = this.builtByClass(gameState, "Field").filter(field =>
					entityPosition(field) && SquareVectorDistance(field.position(), home.position()) <= 42 * 42).length;
				const localPendingFields = this.foundationsByClass(gameState, "Field").filter(field =>
					entityPosition(field) && SquareVectorDistance(field.position(), home.position()) <= 42 * 42).length;
				const localSlots = this.fieldSlotsAt(gameState, home.position(), home.id(), accessIndex, undefined,
					Math.max(1, policy.fieldsPerFarmstead - localFields - localPendingFields), Math.min(2.0, Number(policy.existingFarmsteadReuseMaxBorderGap) || 2.0), "farmstead", true);
				const normalSaturatedHome = localFields >= policy.minimumFieldsBeforeNextFarmHub;
				const constrainedOpeningHome = this.builtByClass(gameState, "Farmstead").length === 1 &&
					localFields >= policy.minimumFieldsBeforeConstrainedOpeningFarmHub;
				if ((normalSaturatedHome || constrainedOpeningHome) && localPendingFields === 0 && !localSlots.length)
				{
					ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
					ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
					aiWarn("[EXPERT-FARM-DISTRICT] released saturated home=" + homeId + " worker=" + ent.id() + " fields=" + localFields +
						(constrainedOpeningHome && !normalSaturatedHome ? " constrained-opening=true" : ""));
				}
				else
				{
					if (ent.getMetadata(PlayerID, JOB_METADATA) !== "food_owned")
						ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
					// IT15.0: never solve a local food-capacity wait by sending this worker
					// across the map to a distant woodline. A local fallback is allowed;
					// otherwise the field/hub planner owns the next assignment.
					const local = this.assignFoodHomeLocalWork(gameState, ent, home, accessIndex);
					this.diagnoseWorkerOrder(ent, "food-home-wait", homeId,
						local ? "LOCAL_PRODUCTIVE_FALLBACK" : "LOCAL_FARM_DISTRICT_WAIT");
					if (local) return true;
					// IT15.8.22: an exhausted/unusable home is a preference, not an idle lock.
					// Continue into the normal serviced-food selector when no local job exists.
					ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
					ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
				}
			}
			ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
			ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
		}

		const metadataTargetId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		const existingTarget = Number.isFinite(metadataTargetId) ? gameState.getEntityById(metadataTargetId) : undefined;
		const existingTargetLive = !!(existingTarget && existingTarget.resourceSupplyAmount &&
			existingTarget.resourceSupplyAmount() > 0 && entityPosition(existingTarget) &&
			this.HQ.territoryMap.getOwner(existingTarget.position()) === PlayerID);
		let cluster = lockedCluster || matchingFoodCluster(clusters, siteIds);
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (!lockedCluster && cluster && !this.foodClusterAssignmentServiced(gameState, cluster) &&
		    this.foodClusterFarmsteadWorthwhile(gameState, cluster))
		{
			// A roster/site hint is not permission to long-haul to an uncovered patch.
			// Keep the civilian productive locally until the branch Farmstead foundation
			// turns that patch into a real food district.
			cluster = undefined;
			ent.setMetadata(PlayerID, FOOD_SITE, undefined);
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
		}
		const lastSwitch = Number(ent.getMetadata(PlayerID, FOOD_SITE_CHANGED_AT));
		// A worker already gathering/approaching a live source counts as having capacity
		// even when isSupplyFull() says the source is full -- that worker is part of the
		// occupancy. This is the IT14.13 oscillation fix.
		const stickyCurrentTarget = !!(cluster && existingTargetLive && cluster.ids.includes(metadataTargetId));
		const currentAllowed = !!(cluster && this.naturalFoodClusterAllowsWorker(gameState, cluster, ent));
		const currentHasCapacity = !!(cluster && (stickyCurrentTarget ||
			currentAllowed && this.naturalFoodClusterHasPreferredSlot(gameState, cluster, ent)));
		const currentRemaining = cluster ? Math.max(0, Number(cluster.remaining) || 0) : 0;

		let ranked = lockedCluster ? [lockedCluster] : clusters.filter(candidate =>
			candidate.availableIds && candidate.availableIds.length &&
			(this.foodClusterAssignmentServiced(gameState, candidate) || !this.foodClusterFarmsteadWorthwhile(gameState, candidate)) &&
			this.naturalFoodClusterAllowsWorker(gameState, candidate, ent) &&
			this.naturalFoodClusterHasPreferredSlot(gameState, candidate, ent));
		// Hard anti-A-B-A invariant: while the CURRENT committed site still contains food,
		// never switch straight back to the site this worker just abandoned. A natural-food
		// lock is even stronger: no other cluster is eligible until that branch is exhausted.
		if (!lockedCluster && cluster && currentRemaining > 0 && previousSiteIds.length)
			ranked = ranked.filter(candidate => !matchingFoodCluster([candidate], previousSiteIds));
		if (!lockedCluster)
			ranked.sort((a, b) => this.foodClusterScore(gameState, ent, b) - this.foodClusterScore(gameState, ent, a) || a.ids[0] - b.ids[0]);
		const best = ranked[0];
		if (!lockedCluster && (!cluster || !currentHasCapacity))
		{
			const canSwitch = shouldSwitchFoodSite({
				currentCluster: cluster, currentHasCapacity, currentRemaining, bestCluster: best,
				lastSwitchTime: Number.isFinite(lastSwitch) ? lastSwitch : -99999, now,
				minimumCommitSeconds: mergePolicy().foodSiteMinimumCommitSeconds
			});
			if (canSwitch || !cluster && best)
			{
				const oldSite = encodeFoodSite(siteIds);
				const newSite = encodeFoodSite(best.ids);
				if (cluster && oldSite && oldSite !== newSite)
					ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, oldSite);
				cluster = best;
				ent.setMetadata(PlayerID, FOOD_SITE, newSite);
				ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, now);
				if (oldSite && oldSite !== newSite)
					aiWarn("[EXPERT-FOOD-SITE] worker=" + ent.id() + " committed " + oldSite + " -> " + newSite);
			}
		}

		if (!cluster || (!stickyCurrentTarget && (!cluster.availableIds || !cluster.availableIds.length ||
			!this.naturalFoodClusterAllowsWorker(gameState, cluster, ent) ||
			!this.naturalFoodClusterHasPreferredSlot(gameState, cluster, ent))))
		{
			// Hysteresis is never allowed to create an idle worker. If another natural
			// cluster has capacity, commit to it immediately. Locked branch workers do not
			// enter this path while their assigned source remains live.
			if (!lockedCluster && best && best.availableIds && best.availableIds.length)
			{
				const oldSite = encodeFoodSite(siteIds);
				const newSite = encodeFoodSite(best.ids);
				if (cluster && oldSite && oldSite !== newSite)
					ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, oldSite);
				cluster = best;
				ent.setMetadata(PlayerID, FOOD_SITE, newSite);
				ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, now);
			}
		}

		if (!cluster || (!stickyCurrentTarget && (!cluster.availableIds || !cluster.availableIds.length ||
			!this.naturalFoodClusterAllowsWorker(gameState, cluster, ent) ||
			!this.naturalFoodClusterHasPreferredSlot(gameState, cluster, ent))))
		{
			// Natural food is exhausted or this connected patch has reached the preferred
			// eight-worker ceiling. Prefer a productive permanent-food slot.
			// If the preferred three-worker slots are temporarily full, assignFarmWorker
			// may use an unused hard engine slot rather than leave this civilian idle.
			if (this.assignFarmWorker(gameState, ent, accessIndex))
				return true;
			// A food civilian with no completed slot helps finish the next field/farmstead.
			// This is productive work on its own food infrastructure, not a resource shuffle.
			if (this.assignFoodInfrastructureWorker(gameState, ent))
				return true;
			if (ent.getMetadata(PlayerID, JOB_METADATA) !== "food_owned")
				ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
			const rushFoodBackbone = this.strategyDoctrine &&
				(this.strategyDoctrine.id === "early_p1_rush" || this.strategyDoctrine.id === "late_p1_rush");
			if (rushFoodBackbone)
			{
				// IT15.2: food ownership is permanent, idling is not. If the permanent-food
				// network is temporarily saturated, keep this civilian productive on an owned
				// serviced resource while the Field/Farmstead pipeline catches up. JOB_METADATA
				// remains food_owned, so food is retried every Expert update.
				const fallbackAssigned = this.assignSafeFallback(gameState, ent, accessIndex, ["wood", "stone", "metal"]);
				this.diagnoseWorkerOrder(ent, "food-capacity-miss", 0, fallbackAssigned ?
					"FOOD_CAPACITY_DEBT_TEMP_WORK" : "FOOD_CAPACITY_DEBT_NO_TARGET");
				return fallbackAssigned;
			}
			const fallbackAssigned = this.assignSafeFallback(gameState, ent, accessIndex, ["wood", "stone", "metal"]);
			this.diagnoseWorkerOrder(ent, "food-capacity-miss", 0, fallbackAssigned ?
				(currentRemaining > 0 ? "NATURAL_PATCH_CAP_PRODUCTIVE_FALLBACK" : "NO_FOOD_CAPACITY_PRODUCTIVE_FALLBACK") :
				"NO_PRODUCTIVE_FALLBACK_FOUND");
			return fallbackAssigned;
		}

		// Every civilian working a natural-food district remembers the nearby farmstead,
		// not just the two/three workers who happened to construct it. When the natural
		// source expires, that locality becomes the worker's preferred permanent farm district.
		this.setFoodHomeForCluster(gameState, ent, cluster);

		let target = Number.isFinite(metadataTargetId) && cluster.ids.includes(metadataTargetId) ? existingTarget : undefined;
		if (!(target && target.resourceSupplyAmount && target.resourceSupplyAmount() > 0))
		{
			let candidates = cluster.availableIds.map(id => gameState.getEntityById(id)).filter(s => s && entityPosition(s));
			// IT14.22: NEW natural-food assignments are one civilian per live supply.
			// When every bush/tree already has its preferred worker, the next food-owned
			// civilian starts/helps a field instead of becoming worker #2 on a berry.
			const loads = this.naturalFoodSupplyLoads(gameState, cluster, ent.id());
			candidates = candidates.filter(s => {
				const limit = this.naturalFoodSupplyWorkerLimit(gameState, s.id(), cluster);
				return !Number.isFinite(limit) || (loads.get(s.id()) || 0) < limit;
			});
			candidates.sort((a, b) =>
				(loads.get(a.id()) || 0) - (loads.get(b.id()) || 0) ||
				SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()) ||
				a.id() - b.id());
			target = candidates[0];
			if (target)
				aiWarn("[EXPERT-BERRIES] worker=" + ent.id() + " supply=" + target.id() + " priorLoad=" + (loads.get(target.id()) || 0));
			else
			{
				if (this.assignFarmWorker(gameState, ent, accessIndex))
					return true;
				if (this.assignFoodInfrastructureWorker(gameState, ent))
					return true;
				if (ent.getMetadata(PlayerID, JOB_METADATA) !== "food_owned")
					ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
				this.assignSafeFallback(gameState, ent, accessIndex, ["wood"]);
				this.diagnoseWorkerOrder(ent, "food-capacity-miss", 0, "ONE_PER_NATURAL_SUPPLY_TEMP_WOOD");
				return false;
			}
		}
		if (!target)
			return false;

		if (this.depositBeforeResourceRetarget(gameState, ent, "food", "food-site"))
			return true;
		ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
		ent.setMetadata(PlayerID, "gather-type", "food");
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
		if (hasLiveGatherOrder(ent, target.id()))
		{
			this.diagnoseWorkerOrder(ent, "food-site", target.id(), "CONFIRMED");
			return true;
		}
		if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
			this.HQ.basesManager.AddTCGatherer(target.id());
		const order = this.ensureLegalGatherOrder(gameState, ent, target);
		this.diagnoseWorkerOrder(ent, "food-site", target.id(), order.status);
		return order.status !== "FAILED";
	}

	assignFoodInfrastructureWorker(gameState, ent)
	{
		if (!ent || !entityPosition(ent))
			return false;
		const futureFarmer = ent.getMetadata && ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true;
		const foodJob = ent.getMetadata && ent.getMetadata(PlayerID, JOB_METADATA);
		const foodInfrastructureEligible = futureFarmer || ["food", "food_owned", "farm"].includes(foodJob);
		const policy = mergePolicy();
		const homeFarmsteadId = Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD));
		const homeFarmstead = Number.isFinite(homeFarmsteadId) ? gameState.getEntityById(homeFarmsteadId) : undefined;
		const homePosition = homeFarmstead && entityPosition(homeFarmstead);
		const naturalTransitionEmergency = Number(this.lastTerritoryNaturalFoodRatio) <=
			Number(policy.territoryNaturalFarmTransitionRatio || 0.25) &&
			this.builtByClass(gameState, "Field").length < Math.max(6, Number(policy.minimumCompletedFieldsBeforeSecondBarracks) || 6);
		const fieldFoundations = foodInfrastructureEligible ? this.foundationsByClass(gameState, "Field").filter(foundation =>
		{
			if (!foundation || !entityPosition(foundation)) return false;
			const taskId = foundation.getMetadata && foundation.getMetadata(PlayerID, "expertTaskId");
			if (!taskId) return false;
			const intent = this.activeTaskBuildIntent[taskId] || {};
			const required = Array.isArray(intent.requiredBuilderIds) ? intent.requiredBuilderIds.map(Number) : [];
			const localHomeFoundation = !!(homePosition &&
				SquareVectorDistance(foundation.position(), homePosition) <= Math.pow(Math.max(30, Number(policy.farmWorkerHomeRadius) || 55), 2));
			// IT15.8.13: requiredBuilderIds selects the workers that PLACE a Field; it
			// must not exclude the exhausted berry crew from helping construct that Field.
			// During the six-Field emergency, any food-owned civilian may reinforce it,
			// with the local Farmstead crew taking priority through normal roster order.
			if (required.length && !required.includes(ent.id()) && !localHomeFoundation && !naturalTransitionEmergency)
				return false;
			const desired = Math.max(1, Number(intent.builderCount) || Number(mergePolicy().futureFarmFieldBuilderTarget) || 4);
			const existing = this.constructionWorkers(gameState, taskId);
			const emergencyDesired = naturalTransitionEmergency ?
				Math.min(Math.max(desired, 8), Math.max(8, Number(policy.maxConcurrentBuilders) || 10)) : desired;
			return existing.some(worker => worker.id() === ent.id()) || existing.length < emergencyDesired;
		}) : [];
		const farmsteadFoundations = this.foundationsByClass(gameState, "Farmstead").filter(foundation =>
		{
			if (!foundation || !entityPosition(foundation) || !foodInfrastructureEligible)
				return false;
			const taskId = foundation.getMetadata && foundation.getMetadata(PlayerID, "expertTaskId");
			if (!taskId)
				return false;
			const intent = this.activeTaskBuildIntent[taskId] || {};
			const cap = Math.max(1, Math.min(Number(policy.farmsteadBuilderCap) || 4,
				Number(intent.builderCount) || Number(policy.farmsteadBuilderCap) || 4));
			const existing = this.constructionWorkers(gameState, taskId);
			return existing.some(worker => worker.id() === ent.id()) || existing.length < cap;
		});
		let foundations = [
			...fieldFoundations.map(foundation => ({ foundation, rank: 0, kind: "field" })),
			...farmsteadFoundations.map(foundation => ({ foundation, rank: 1, kind: "farmstead" }))
		].filter(item => item.foundation && entityPosition(item.foundation));
		if (!foundations.length)
			return false;
		if (homeFarmstead && entityPosition(homeFarmstead))
		{
			const radius = Math.max(30, Number(mergePolicy().farmWorkerHomeRadius) || 55);
			const local = foundations.filter(item =>
				SquareVectorDistance(item.foundation.position(), homeFarmstead.position()) <= radius * radius);
			// A natural-food crew should build its OWN district, not cross the territory
			// to finish somebody else's field. If no local foundation exists yet, stay
			// productive temporarily and let the field planner create one here.
			if (!local.length)
				return false;
			foundations = local;
		}
		else if (Number.isFinite(homeFarmsteadId))
			ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
		foundations.sort((a, b) =>
			a.rank - b.rank ||
			SquareVectorDistance(ent.position(), a.foundation.position()) - SquareVectorDistance(ent.position(), b.foundation.position()) ||
			a.foundation.id() - b.foundation.id());
		const target = foundations[0];
		const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		if (carrying.some(item => item && Number(item.amount) > 0))
		{
			const queued = returnResources(gameState, ent);
			this.diagnoseWorkerOrder(ent, "food-build:" + target.kind, target.foundation.id(), queued ? "RETURNING_RESOURCES" : "NO_DROPSITE");
			return queued;
		}
		if (hasLiveRepairOrder(ent, target.foundation.id()))
		{
			this.diagnoseWorkerOrder(ent, "food-build:" + target.kind, target.foundation.id(), "CONFIRMED");
			return true;
		}
		if (target.kind === "field")
		{
			const taskId = target.foundation.getMetadata && target.foundation.getMetadata(PlayerID, "expertTaskId");
			if (taskId)
				commitBuilders([ent], taskId, PlayerID);
		}
		else
		{
			const taskId = target.foundation.getMetadata && target.foundation.getMetadata(PlayerID, "expertTaskId");
			if (taskId)
				commitBuilders([ent], taskId, PlayerID);
			// The small crew that invests its walk/build time in a permanent food hub
			// owns the first Fields there; it must not immediately fall back to lumber.
			if (hasClass(ent, "Civilian") && !hasClass(ent, "CitizenSoldier"))
			{
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, true);
				ent.setMetadata(PlayerID, JOB_METADATA, "food_owned");
			}
		}
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_BUILDER);
		const order = ensureRepairOrder(ent, target.foundation, false);
		this.diagnoseWorkerOrder(ent, "food-build:" + target.kind, target.foundation.id(), order.status);
		return order.status !== "FAILED";
	}

	assignFarmWorker(gameState, ent, accessIndex)
	{
		if (!hasClass(ent, "Civilian") || hasClass(ent, "CitizenSoldier") || hasClass(ent, "Cavalry"))
			return false;
		const policy = mergePolicy();
		// IT14.85 hotfix: garrisoned/transitioning workers can temporarily have no
		// world position. Never feed an undefined vector into distance math or issue
		// a farm assignment until the worker is back on the map.
		const workerPos = entityPosition(ent);
		if (!workerPos)
			return false;

		const fields = this.builtByClass(gameState, "Field").filter(field =>
			entityPosition(field) && field.resourceSupplyAmount && field.resourceSupplyAmount() > 0 &&
			this.HQ.territoryMap.getOwner(field.position()) === PlayerID &&
			getLandAccess(gameState, field) === accessIndex &&
			!this.HQ.isUnderEnemyFire?.(gameState, field.position(), 2));
		if (!fields.length)
		{
			ent.setMetadata(PlayerID, "expertOverflowField", undefined);
			ent.setMetadata(PlayerID, "expertOverflowUntil", undefined);
			return false;
		}

		const now = gameState.ai.elapsedTime;
		const permanent = Number(ent.getMetadata(PlayerID, FARM_LOCK));
		const temporary = Number(ent.getMetadata(PlayerID, "expertOverflowField"));
		const live = currentTargetId(ent);
		const leased = ent.getMetadata(PlayerID, "expertOverflowUntil") > now;
		const lockedId = Number.isFinite(permanent) ? permanent :
			(leased || (live === temporary && hasLiveGatherOrder(ent, temporary)) ? temporary : NaN);
		if (Number.isFinite(lockedId))
		{
			const locked = fields.find(field => field.id() === lockedId);
			const working = locked && hasLiveGatherOrder(ent, lockedId);
			const fullOnApproach = locked && !Number.isFinite(permanent) &&
				!ent.unitAIState?.()?.includes("GATHER.GATHERING") &&
				locked.resourceSupplyNumGatherers?.() >= locked.maxGatherers?.();
			if (locked && !fullOnApproach && (working || Number.isFinite(permanent) || !isSupplyFull(gameState, locked)))
			{
				if (this.depositBeforeResourceRetarget(gameState, ent, "food", "locked-farm"))
					return true;
				ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, undefined);
				ent.setMetadata(PlayerID, JOB_METADATA, "farm");
				ent.setMetadata(PlayerID, SUPPLY_ID, lockedId);
				ent.setMetadata(PlayerID, "gather-type", "food");
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
				if (working)
				{
					if (!Number.isFinite(permanent) && !leased)
						ent.setMetadata(PlayerID, "expertOverflowUntil", now + 25);
					this.diagnoseWorkerOrder(ent, "farm-lock", lockedId, "CONFIRMED");
					return true;
				}
				const order = this.ensureLegalGatherOrder(gameState, ent, locked);
				this.diagnoseWorkerOrder(ent, "farm-lock", lockedId, order.status);
				return order.status !== "FAILED";
			}
			ent.setMetadata(PlayerID, FARM_LOCK, undefined);
		}
		if (Number.isFinite(temporary))
		{
			ent.setMetadata(PlayerID, "expertOverflowField", undefined);
			ent.setMetadata(PlayerID, "expertOverflowUntil", undefined);
		}

		// Count each worker once, including walkers and same-update reservations.
		const loads = new Map(fields.map(field => [field.id(), 0]));
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker?.getMetadata || worker.id() === ent.id())
				continue;
			let targetId = Number(worker.getMetadata(PlayerID, FARM_LOCK));
			if (!loads.has(targetId) && worker.getMetadata(PlayerID, "expertOverflowUntil") > now &&
			    worker.getMetadata(PlayerID, JOB_METADATA) === "farm")
				targetId = Number(worker.getMetadata(PlayerID, "expertOverflowField"));
			if (!loads.has(targetId) && worker.unitAIState?.()?.includes(".GATHER."))
				targetId = currentTargetId(worker);
			if (loads.has(targetId))
				loads.set(targetId, loads.get(targetId) + 1);
		}
		const preferredCapacity = field => {
			const hard = field.maxGatherers ? Number(field.maxGatherers()) : policy.farmersPerField;
			return Math.max(1, Math.min(policy.farmersPerField, Number.isFinite(hard) && hard > 0 ? hard : policy.farmersPerField));
		};

		let available = fields.filter(field => (loads.get(field.id()) || 0) < preferredCapacity(field) &&
			!isSupplyFull(gameState, field));
		let overflow = false;
		if (!available.length)
		{
			// Preferred capacity is four farmers on a standard field, but zero productivity
			// is worse than a fifth farmer. Use an unused hard engine slot as the emergency
			// no-idle fallback. The planner is simultaneously building more fields, so this
			// path should be rare in a healthy opening.
			available = fields.filter(field => {
				const hard = field.maxGatherers ? Number(field.maxGatherers()) : policy.farmersPerField;
				return Number.isFinite(hard) && hard > 0 && (loads.get(field.id()) || 0) < hard && !isSupplyFull(gameState, field);
			});
			overflow = available.length > 0;
		}
		// Revalidate positions immediately before every distance comparison. Entities
		// can disappear or transition state during the same AI update.
		available = available.filter(field => entityPosition(field));
		const homeFarmsteadId = Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD));
		const homeFarmstead = Number.isFinite(homeFarmsteadId) ? gameState.getEntityById(homeFarmsteadId) : undefined;
		const homePos = homeFarmstead && entityPosition(homeFarmstead);
		if (homePos)
		{
			const radius = Math.max(30, Number(policy.farmWorkerHomeRadius) || 55);
			const local = available.filter(field => {
				const fieldPos = entityPosition(field);
				return fieldPos && SquareVectorDistance(fieldPos, homePos) <= radius * radius;
			});
			if (!local.length)
				return false;
			available = local;
		}
		else if (Number.isFinite(homeFarmsteadId))
			ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
		if (!available.length)
			return false;
		available.sort((a, b) => {
			const loadDiff = (loads.get(a.id()) || 0) - (loads.get(b.id()) || 0);
			if (loadDiff)
				return loadDiff;
			const aPos = entityPosition(a);
			const bPos = entityPosition(b);
			if (!aPos || !bPos)
				return !aPos ? (!bPos ? a.id() - b.id() : 1) : -1;
			return SquareVectorDistance(workerPos, aPos) - SquareVectorDistance(workerPos, bPos) || a.id() - b.id();
		});
		const target = available[0];
		if (overflow)
			aiWarn("[EXPERT-NO-IDLE] worker=" + ent.id() + " using emergency hard field capacity field=" + target.id());

		if (this.depositBeforeResourceRetarget(gameState, ent, "food", "farm"))
			return true;
		// IT14.60: preferred 1st-4th farmers are permanent. Emergency 5th-slot
		// gatherers are productive overflow only and must remain releasable when wood
		// becomes the constrained resource.
		if (overflow)
		{
			ent.setMetadata(PlayerID, FARM_LOCK, undefined);
			ent.setMetadata(PlayerID, "expertOverflowField", target.id());
			ent.setMetadata(PlayerID, "expertOverflowUntil", now + 25);
		}
		else
		{
			ent.setMetadata(PlayerID, FARM_LOCK, target.id());
			ent.setMetadata(PlayerID, EXPERT_FUTURE_FARMER, undefined);
		}
		ent.setMetadata(PlayerID, FOOD_SITE, undefined);
		ent.setMetadata(PlayerID, FOOD_SITE_CHANGED_AT, undefined);
		ent.setMetadata(PlayerID, FOOD_PREVIOUS_SITE, undefined);
		ent.setMetadata(PlayerID, JOB_METADATA, "farm");
		ent.setMetadata(PlayerID, PENDING_JOB_METADATA, undefined);
		ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
		ent.setMetadata(PlayerID, "gather-type", "food");
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
		if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
			this.HQ.basesManager.AddTCGatherer(target.id());
		const order = this.ensureLegalGatherOrder(gameState, ent, target);
		this.diagnoseWorkerOrder(ent, "farm-lock", target.id(), order.status);
		return order.status !== "FAILED";
	}

	workerWoodsite(gameState, ent, primaryWoodsite, accessIndex)
	{
		if (!ent || !ent.getMetadata)
			return primaryWoodsite;
		const assigned = ent.getMetadata(PlayerID, WORKSITE_ID);
		let position;
		let entityId;
		if (assigned === "opening" && this.initialWoodSelection && this.initialWoodSelection.position)
			position = this.initialWoodSelection.position;
		else
		{
			const id = Number(assigned);
			const store = Number.isFinite(id) ? gameState.getEntityById(id) : undefined;
			if (store && entityPosition(store) && hasClass(store, "Storehouse"))
			{
				position = store.position();
				entityId = store.id();
			}
		}
		if (!position)
			return primaryWoodsite;

		const policy = mergePolicy();
		const trees = this.woodTreesAt(gameState, position, accessIndex);
		const metrics = summarizeWoodTrees(trees);
		// Keep the worker at the assigned site while any usable local wood remains.
		// A new storehouse is for NEW workers, not a reason to march the old woodline.
		if (metrics.availableTargets > 0 || metrics.localWoodAmount > policy.localWoodCriticalAmount)
			return { trees, ...metrics, position, entityId };

		// If the tight 30m ring is empty but the old cluster still has salvageable trees
		// nearby, move only a few established lumberjacks per window. This avoids the
		// IT14.6 "whole woodline marches at once" transition while new workers immediately
		// exploit the newly-built dropsite.
		// IT14.92: do not erase the Storehouse assignment simply because the live
		// cutting edge has moved beyond the old fixed-radius ring. Follow the workers'
		// real tree targets and their nearby continuation first; this is what lets the
		// dropsite advance along one forest instead of marching the crew to another.
		const liveFront = entityId !== undefined ? this.liveWoodCuttingFront(gameState, accessIndex, position, entityId) : undefined;
		if (liveFront && liveFront.trees && liveFront.trees.length && liveFront.remaining > 0)
		{
			const liveMetrics = summarizeWoodTrees(liveFront.trees);
			return { trees: liveFront.trees, ...liveMetrics, position, entityId, liveFront: true };
		}

		const salvageTrees = this.woodTreesAt(gameState, position, accessIndex, policy.woodMigrationSalvageRadius);
		const salvage = summarizeWoodTrees(salvageTrees);
		const primaryId = primaryWoodsite && Number.isFinite(Number(primaryWoodsite.entityId)) ? Number(primaryWoodsite.entityId) : undefined;
		// Do not "migrate" a worker away from a site only to assign the exact same site
		// again. IT14.9 repeatedly did this and created apparent A->B->A churn.
		if (Number.isFinite(primaryId) && Number.isFinite(Number(entityId)) && primaryId === Number(entityId))
			return { trees: salvageTrees, ...salvage, position, entityId };

		// IT15.4: if the old district still has ANY legal wood in the established salvage
		// radius, keep established workers there. New workers seed the new Storehouse.
		// We no longer peel old lumberjacks merely because a newer primary exists.
		if (salvage.availableTargets > 0 && salvage.localWoodAmount > 0)
			return { trees: salvageTrees, ...salvage, position, entityId, continuityHold: true };

		// The old district is genuinely empty. Release only a small cohort per window.
		// IT15.3 capped only the branch where salvage still existed, so an actually empty
		// site bypassed the cap and the whole crew could march at once.
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now - this.woodMigrationWindowStart >= policy.woodMigrationWindowSeconds)
		{
			this.woodMigrationWindowStart = now;
			this.woodMigrationsThisWindow = 0;
		}
		if (this.woodMigrationsThisWindow >= policy.woodMigrationBatch)
		{
			// IT15.5: staging may delay a PRODUCTIVE cutter, never an idle one.
			// If the worker still has a live wood gather/return order, let it finish that
			// useful cycle and release it in the next packet. If its tree/order is gone,
			// release immediately even if that temporarily exceeds the migration packet.
			const currentId = ent.getMetadata(PlayerID, SUPPLY_ID) ?? currentTargetId(ent);
			const current = currentId !== undefined ? gameState.getEntityById(currentId) : undefined;
			let liveWood = false;
			if (current && current.resourceSupplyAmount && current.resourceSupplyAmount() > 0 && current.resourceSupplyType)
			{
				const type = current.resourceSupplyType();
				liveWood = !!(type && type.generic === "wood");
			}
			const productive = !!(liveWood && hasLiveGatherOrder(ent, current.id())) ||
				!!(ent.resourceCarrying && (ent.resourceCarrying() || []).some(item => item && item.type === "wood" && Number(item.amount) > 0));
			if (productive)
			{
				const holdUntil = this.woodMigrationWindowStart + policy.woodMigrationWindowSeconds;
				ent.setMetadata(PlayerID, EXPERT_WOOD_MIGRATION_HOLD_UNTIL, holdUntil);
				return { trees: current ? [{ id: current.id(), entity: current }] : [], ...salvage, position, entityId, migrationHold: true, nextWoodsite: primaryWoodsite };
			}
			aiWarn("[EXPERT-WOOD] release-idle-beyond-batch worker=" + ent.id() + " oldSite=" + (entityId || assigned));
		}
		++this.woodMigrationsThisWindow;
		ent.setMetadata(PlayerID, EXPERT_WOOD_MIGRATION_HOLD_UNTIL, undefined);
		aiWarn("[EXPERT-WOOD] staged exhausted-site release worker=" + ent.id() + " oldSite=" + (entityId || assigned) +
			" batch=" + this.woodMigrationsThisWindow + "/" + policy.woodMigrationBatch);
		ent.setMetadata(PlayerID, WORKSITE_ID, undefined);
		return primaryWoodsite;
	}

	recoverWoodWorker(gameState, ent, accessIndex)
	{
		// Permanent lumberjacks stay lumberjacks. Stone/metal have their own strategic
		// worker lanes; silently turning a dead woodline into a mineral boom hid IT14.53.
		const assigned = Number(ent.getMetadata(PlayerID, WORKSITE_ID));
		const recovery = this.findUsableServicedWoodWorksite(gameState, accessIndex,
			Number.isFinite(assigned) ? assigned : undefined, entityPosition(ent) ? ent.position() : undefined);
		if (recovery)
		{
			const candidates = recovery.trees.filter(tree => !tree.saturated).sort((a, b) =>
				(Number(a.dropDistance) || 0) - (Number(b.dropDistance) || 0) || Number(a.id) - Number(b.id));
			const target = candidates.length ? gameState.getEntityById(Number(candidates[0].id)) : undefined;
			if (target)
			{
				ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
				ent.setMetadata(PlayerID, WORKSITE_ID, recovery.store.id());
				ent.setMetadata(PlayerID, "gather-type", "wood");
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
				if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
					this.HQ.basesManager.AddTCGatherer(target.id());
				const order = this.ensureLegalGatherOrder(gameState, ent, target);
				this.diagnoseWorkerOrder(ent, "wood-serviced-recovery", target.id(), order.status);
				return true;
			}
		}
		if (this.assignSafeFallback(gameState, ent, accessIndex, ["wood"]))
			return true;
		if (this.phaseWoodCrisis || this.woodIncomeStalled)
			return this.assignEmergencyWood(gameState, ent, accessIndex);
		return false;
	}

	keepLiveWood(gameState, ent, accessIndex, failedTarget)
	{
		const id = currentTargetId(ent);
		if (!Number.isFinite(id) || id === Number(failedTarget) || !ent.unitAIState?.()?.includes(".GATHER."))
			return false;
		const tree = gameState.getEntityById(id);
		if (!tree || !entityPosition(tree) || tree.resourceSupplyType?.()?.generic !== "wood" ||
		    !(tree.resourceSupplyAmount?.() > 0) || this.HQ.territoryMap.getOwner(tree.position()) !== PlayerID ||
		    getLandAccess(gameState, tree) !== accessIndex ||
		    this.HQ.isDangerousLocation?.(gameState, tree.position(), 2) ||
		    !this.resourceDropsiteForSupply(gameState, tree, "wood", Number(mergePolicy().fallbackWoodDropsiteRadius) || 36))
			return false;
		if (!ent.unitAIState().includes("GATHER.GATHERING") &&
		    tree.resourceSupplyNumGatherers?.() >= tree.maxGatherers?.())
			return false;
		ent.setMetadata(PlayerID, SUPPLY_ID, id);
		ent.setMetadata(PlayerID, "gather-type", "wood");
		this.diagnoseWorkerOrder(ent, "wood", id, "CONFIRMED");
		return true;
	}

	assignWoodWorker(gameState, ent, woodsite, accessIndex)
	{
		if (this.keepLiveWood(gameState, ent, accessIndex))
			return;
		// IT15.8 absolute safety valve: while owned wood is exhausted, a worker already
		// on the capped neutral rescue line stays on that live tree until safety clears.
		if (ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true)
		{
			const rescueId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			const rescue = Number.isFinite(rescueId) ? gameState.getEntityById(rescueId) : undefined;
			if (this.economySafetyAllowsNeutralWood(gameState) && rescue && entityPosition(rescue) &&
			    this.HQ.territoryMap.getOwner(rescue.position()) === 0 && rescue.resourceSupplyAmount &&
			    rescue.resourceSupplyAmount() > 0)
			{
				if (!hasLiveGatherOrder(ent, rescue.id()))
					this.ensureLegalGatherOrder(gameState, ent, rescue);
				this.diagnoseWorkerOrder(ent, "wood-neutral-rescue", rescue.id(), "CONFIRMED");
				return;
			}
			ent.setMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE, undefined);
		}
		woodsite = this.workerWoodsite(gameState, ent, woodsite, accessIndex) || woodsite;
		// A short migration hold is intentional sequencing, not permission for another
		// fallback subsystem to send the same worker across the map. The next cohort is
		// released within a few seconds; newly trained workers already use the new site.
		if (woodsite && woodsite.migrationHold)
		{
			if (!(ent.isIdle && ent.isIdle()))
			{
				this.diagnoseWorkerOrder(ent, "wood-migration-hold", Number(ent.getMetadata(PlayerID, WORKSITE_ID)) || 0, "PRODUCTIVE_WAIT");
				return;
			}
			// Never let migration sequencing suppress the global no-idle contract.
			ent.setMetadata(PlayerID, EXPERT_WOOD_MIGRATION_HOLD_UNTIL, undefined);
			ent.setMetadata(PlayerID, WORKSITE_ID, undefined);
			woodsite = woodsite.nextWoodsite || woodsite;
		}
		const trees = woodsite.trees || [];
		const metadataTargetId = ent.getMetadata(PlayerID, SUPPLY_ID);
		const currentId = metadataTargetId ?? currentTargetId(ent);
		const current = currentId !== undefined ? gameState.getEntityById(currentId) : undefined;
		let currentIsLiveWood = false;
		if (current && current.resourceSupplyAmount && current.resourceSupplyAmount() > 0 && current.resourceSupplyType)
		{
			const type = current.resourceSupplyType();
			currentIsLiveWood = !!(type && type.generic === "wood");
		}
		const currentTreeValid = !!(current && currentIsLiveWood && trees.some(tree => tree.id === current.id()) &&
			current.resourceSupplyAmount && current.resourceSupplyAmount() > 0);

		// Preserve a productive tree only while it belongs to THIS worker's committed
		// worksite. A live tree in an old/different forest is no longer sufficient reason
		// to send the worker back across the map.
		if (currentTreeValid && hasLiveGatherOrder(ent, current.id()))
		{
			this.diagnoseWorkerOrder(ent, "wood", current.id(), "CONFIRMED");
			return;
		}

		let target = currentTreeValid ? current : undefined;
		if (!target)
		{
			const observation = {
				"currentTreeValid": false,
				"availableLocalTargets": trees.filter(tree => !tree.saturated).length,
				"saturatedLocalTargets": trees.filter(tree => tree.saturated).length
			};
			const action = decideWoodWorkerTarget(observation);
			if (action.action !== "TAKE_LOCAL_TREE")
			{
				this.recoverWoodWorker(gameState, ent, accessIndex);
				return;
			}
			const candidates = trees.filter(tree => !tree.saturated).map(tree => ({
				...tree,
				"workerDistance": Math.sqrt(SquareVectorDistance(ent.position(), tree.position))
			}));
			candidates.sort((a, b) => (a.dropDistance*10 + a.workerDistance) - (b.dropDistance*10 + b.workerDistance) || a.id - b.id);
			if (!candidates.length)
			{
				this.recoverWoodWorker(gameState, ent, accessIndex);
				return;
			}
			target = gameState.getEntityById(candidates[0].id);
			if (!target)
			{
				this.recoverWoodWorker(gameState, ent, accessIndex);
				return;
			}
		}

		if (this.depositBeforeResourceRetarget(gameState, ent, "wood", "wood"))
			return;
		const targetChanged = metadataTargetId !== target.id();
		ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
		ent.setMetadata(PlayerID, "gather-type", "wood");
		const worksiteId = woodsite && Number.isFinite(Number(woodsite.entityId)) ? Number(woodsite.entityId) :
			(this.primaryWoodWorksite && this.primaryWoodWorksite.entityId || "opening");
		ent.setMetadata(PlayerID, WORKSITE_ID, worksiteId);
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
		if (targetChanged && this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
			this.HQ.basesManager.AddTCGatherer(target.id());
		const order = this.ensureLegalGatherOrder(gameState, ent, target);
		this.diagnoseWorkerOrder(ent, "wood", target.id(), order.status);
	}

	resourceGenericForSupply(supply)
	{
		if (!supply || !supply.resourceSupplyType)
			return undefined;
		try
		{
			const type = supply.resourceSupplyType();
			return type && type.generic;
		}
		catch (e) {}
		return undefined;
	}

	resourceDropsites(gameState, generic)
	{
		const out = [];
		for (const ent of gameState.getOwnStructures().values())
		{
			if (!ent || !entityPosition(ent) || !ent.resourceDropsiteTypes ||
			    ent.foundationProgress && ent.foundationProgress() !== undefined)
				continue;
			const types = ent.resourceDropsiteTypes();
			if (types && types.includes(generic))
				out.push(ent);
		}
		return out;
	}

	resourceDropsiteForSupply(gameState, supply, generic, radius = Infinity)
	{
		if (!supply || !entityPosition(supply))
			return undefined;
		const r2 = Number.isFinite(radius) ? radius * radius : Infinity;
		let best;
		let bestDist = Infinity;
		for (const dropsite of this.resourceDropsites(gameState, generic))
		{
			const d = SquareVectorDistance(supply.position(), dropsite.position());
			if (d <= r2 && d < bestDist)
			{
				best = dropsite;
				bestDist = d;
			}
		}
		return best ? { "dropsite": best, "distance": bestDist } : undefined;
	}

	trackResourceRoundTrip(gameState, ent)
	{
		if (!ent || !ent.getMetadata)
			return;
		const now = Number(gameState.ai.elapsedTime) || 0;
		const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
		const supplyId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
		const generic = this.resourceGenericForSupply(supply) || ent.getMetadata(PlayerID, "gather-type");

		if (state.includes("RETURNRESOURCE") || state.includes("RETURNINGRESOURCE"))
		{
			if (!Number.isFinite(Number(ent.getMetadata(PlayerID, EXPERT_RETURN_STARTED_AT))) &&
			    Number.isFinite(supplyId) && ["wood", "stone", "metal", "food"].includes(generic))
			{
				ent.setMetadata(PlayerID, EXPERT_RETURN_STARTED_AT, now);
				ent.setMetadata(PlayerID, EXPERT_RETURN_SUPPLY_ID, supplyId);
				ent.setMetadata(PlayerID, EXPERT_RETURN_GENERIC, generic);
			}
			return;
		}

		const started = Number(ent.getMetadata(PlayerID, EXPERT_RETURN_STARTED_AT));
		const measuredSupplyId = Number(ent.getMetadata(PlayerID, EXPERT_RETURN_SUPPLY_ID));
		const measuredGeneric = ent.getMetadata(PlayerID, EXPERT_RETURN_GENERIC);
		if (!Number.isFinite(started))
			return;
		if (state.includes("GATHER.GATHERING") && Number.isFinite(measuredSupplyId) && measuredSupplyId === supplyId)
		{
			const duration = Math.max(0, now - started);
			if (duration > 0.25 && duration < 60)
			{
				const old = this.resourceRoundTripBySupply[measuredSupplyId];
				const previous = old && Number(old.seconds);
				this.resourceRoundTripBySupply[measuredSupplyId] = {
					"seconds": Number.isFinite(previous) ? previous * 0.65 + duration * 0.35 : duration,
					"generic": measuredGeneric,
					"at": now
				};
			}
			ent.setMetadata(PlayerID, EXPERT_RETURN_STARTED_AT, undefined);
			ent.setMetadata(PlayerID, EXPERT_RETURN_SUPPLY_ID, undefined);
			ent.setMetadata(PlayerID, EXPERT_RETURN_GENERIC, undefined);
			return;
		}
		// After depositing, UnitAI normally walks back to the same supply before
		// gathering again. Keep the timer alive through that approach so the measured
		// value reflects the real round trip, including obstacle detours.
		if ((state.includes("GATHER.APPROACHING") || state.includes("GATHER.WALKING") || state.includes("WALKING")) &&
		    Number.isFinite(measuredSupplyId) && measuredSupplyId === supplyId && now - started < 60)
			return;
		ent.setMetadata(PlayerID, EXPERT_RETURN_STARTED_AT, undefined);
		ent.setMetadata(PlayerID, EXPERT_RETURN_SUPPLY_ID, undefined);
		ent.setMetadata(PlayerID, EXPERT_RETURN_GENERIC, undefined);
	}

	activeResourceDistricts(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const radius2 = Math.pow(Number(policy.resourceServiceClusterRadius) || 18, 2);
		const workerTargets = [];
		for (const worker of gameState.getOwnUnits().values())
		{
			if (!worker || !worker.getMetadata || !entityPosition(worker) || !this.isExpertEconomyEntity(worker))
				continue;
			if (worker.getMetadata(PlayerID, "PartOfArmy") || worker.getMetadata(PlayerID, TASK_KEY) !== undefined)
				continue;
			const supplyId = Number(worker.getMetadata(PlayerID, SUPPLY_ID));
			const supply = Number.isFinite(supplyId) ? gameState.getEntityById(supplyId) : undefined;
			if (!supply || !entityPosition(supply) || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0)
				continue;
			const generic = this.resourceGenericForSupply(supply);
			if (!["wood", "stone", "metal", "food"].includes(generic))
				continue;
			if (generic === "food" && (hasClass(supply, "Field") || hasClass(supply, "Animal")))
				continue;
			if (getLandAccess(gameState, supply) !== accessIndex || this.HQ.territoryMap.getOwner(supply.position()) !== PlayerID)
				continue;
			workerTargets.push({ worker, supply, generic });
		}

		const districts = [];
		for (const item of workerTargets)
		{
			let district = districts.find(d => d.generic === item.generic &&
				d.sources.some(source => SquareVectorDistance(source.position(), item.supply.position()) <= radius2));
			if (!district)
			{
				district = { "generic": item.generic, "workers": [], "sources": [] };
				districts.push(district);
			}
			district.workers.push(item.worker);
			if (!district.sources.some(source => source.id() === item.supply.id()))
				district.sources.push(item.supply);
		}

		for (const district of districts)
		{
			district.center = centerOf(district.sources);
			district.remaining = district.sources.reduce((sum, source) => sum + Math.max(0, Number(source.resourceSupplyAmount()) || 0), 0);
			district.sourceIds = district.sources.map(source => source.id());
			district.placementSourceIds = [...district.sourceIds];
			// IT14.89: workers usually target only a handful of trees at once. Expand the
			// ACTUAL worker district into the connected/practical forest and use that wood
			// mass for placement too. This prevents a Storehouse from anchoring on one fringe
			// tree while the real forest is several metres farther away.
			if (district.generic === "wood" && district.center)
			{
				const radius = Math.max(30, Number(policy.woodServicePlacementSearchRadius) || 48);
				const nearbyTrees = collectInitialWoodCandidates(gameState, {
					"getLandAccess": getLandAccess, "isSupplyFull": isSupplyFull,
					"territoryMap": this.HQ.territoryMap, "anchorPosition": district.center,
					"accessIndex": accessIndex, "playerId": PlayerID, "searchRadius": radius
				});
				const connected = this.connectedWoodCluster(nearbyTrees, district.center, Number(policy.woodClusterLinkDistance) || 22);
				const fringe2 = Math.pow(Math.max(Number(policy.woodPracticalDistrictFringeDistance) || 34,
					Number(policy.woodClusterLinkDistance) || 22), 2);
				const connectedIds = new Set(connected.map(tree => tree.id));
				const localTrees = connected.length ? nearbyTrees.filter(tree => connectedIds.has(tree.id) ||
					connected.some(base => SquareVectorDistance(tree.position, base.position) <= fringe2)) : connected;
				if (localTrees.length)
				{
					district.remaining = Math.max(district.remaining, this.woodAmount(localTrees));
					district.placementSourceIds = localTrees.map(tree => tree.id);
					const massCenter = this.weightedResourceCenter(localTrees.map(tree => ({ position: tree.position, weight: tree.remaining })));
					if (massCenter) district.center = massCenter;
				}
			}
			district.dropDistance = 0;
			district.roundTripSeconds = 0;
			district.dropsite = undefined;
			for (const source of district.sources)
			{
				const service = this.resourceDropsiteForSupply(gameState, source, district.generic);
				if (service)
				{
					const distance = Math.sqrt(service.distance);
					if (distance >= district.dropDistance)
					{
						district.dropDistance = distance;
						district.dropsite = service.dropsite;
					}
				}
				else
					district.dropDistance = Infinity;
				const observed = this.resourceRoundTripBySupply[source.id()];
				if (observed && Number.isFinite(Number(observed.seconds)))
					district.roundTripSeconds = Math.max(district.roundTripSeconds, Number(observed.seconds));
			}
		}
		return districts;
	}

	resourceServiceNeed(gameState, accessIndex)
	{
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		if (now < (Number(policy.resourceServiceStartTime) || 120) ||
		    now - this.lastResourceServiceBuildTime < (Number(policy.resourceServiceRetryCooldownSeconds) || 16))
			return undefined;
		const minimumWorkers = Math.max(2, Number(policy.resourceServiceMinimumWorkers) || 3);
		const hardDistance = Math.max(6, Number(policy.resourceServiceHardDropDistance) || 11);
		const slowRoundTrip = Math.max(2, Number(policy.resourceServiceObservedRoundTripSeconds) || 3.5);
		const foodHardDistance = Math.max(hardDistance, Number(policy.resourceServiceFoodHardDropDistance) || 15);
		const foodSlowRoundTrip = Math.max(slowRoundTrip, Number(policy.resourceServiceFoodObservedRoundTripSeconds) || 4.5);
		const woodHardDistance = Math.max(hardDistance, Number(policy.woodServiceHardDropDistance) || 12);
		const woodSlowRoundTrip = Math.max(slowRoundTrip, Number(policy.woodServiceObservedRoundTripSeconds) || 4.0);
		const foodSpacing = Math.max(18, Number(policy.resourceServiceFoodFarmsteadSpacing) || 30);
		const farmsteads = this.builtByClass(gameState, "Farmstead");
		const maximumFarmsteads = Math.max(1, Number(policy.maximumFarmsteads) || 3);
		const primaryWood = this.primaryWoodDistrictHealth(gameState, accessIndex);
		const primaryWoodIds = new Set(primaryWood.treeIds || []);
		const candidates = this.activeResourceDistricts(gameState, accessIndex).filter(district =>
		{
			const requiredWorkers = district.generic === "wood" ?
				Math.max(minimumWorkers, Number(policy.woodServiceMinimumWorkers) || 4) : minimumWorkers;
			const requiredRemaining = district.generic === "food" ?
				(Number(policy.resourceServiceMinimumNaturalFoodRemaining) || 300) : district.generic === "wood" ?
				(Number(policy.woodServiceMinimumRemaining) || 450) :
				(Number(policy.resourceServiceMinimumMineralRemaining) || 250);
			// A pair of miners hauling more than 25m already pays for local service.
			// Do not wait for a third miner while stone/metal is leaking travel time.
			const longMineralHaul = (district.generic === "stone" || district.generic === "metal") &&
				district.workers.length >= 2 && district.dropDistance > 25;
			if ((!longMineralHaul && district.workers.length < requiredWorkers) || district.remaining < requiredRemaining)
				return false;
			if (district.generic === "wood")
			{
				// IT14.89: do not let three wandering lumberjacks "vote" for a new forest
				// while the established district is still serviced, productive and rich.
				// This is deliberately NOT the old IT14.86 hard veto: measured stall/low
				// activity makes primaryWood.healthy false and releases the alternate immediately.
				if (primaryWood.healthy)
				{
					const placementIds = district.placementSourceIds || district.sourceIds || [];
					const sameDistrict = placementIds.some(id => primaryWoodIds.has(Number(id))) ||
						(primaryWood.center && district.center && SquareVectorDistance(primaryWood.center, district.center) <=
							Math.pow(Number(policy.woodHealthyDistrictAlternateHoldDistance) || 42, 2));
						if (!sameDistrict && district.dropDistance <= 35)
					{
						if (now - (Number(this.lastWoodDriftHoldDiag) || -99999) >= 8)
						{
							this.lastWoodDriftHoldDiag = now;
							aiWarn("[EXPERT-WOOD] hold drift district workers=" + district.workers.length +
								" alternateWood=" + Math.round(district.remaining) + " primaryWood=" + Math.round(primaryWood.remaining) +
								" primaryActive=" + primaryWood.activeWorkers);
						}
						return false;
					}
				}
			return district.dropDistance > woodHardDistance || district.dropDistance > 35 || district.roundTripSeconds > woodSlowRoundTrip;
			}
			if (district.generic !== "food")
			return district.dropDistance > hardDistance || district.dropDistance > 35 || district.roundTripSeconds > slowRoundTrip;
			if (farmsteads.length >= maximumFarmsteads)
				return false;
			// IT14.55: natural-food dropsites must represent a genuinely distinct district.
			// A nearby 12-13m carry is not worth another 100-wood Farmstead if another
			// Farmstead is already within the established 30m food-district spacing.
			if (!district.center || farmsteads.some(farm => entityPosition(farm) &&
			    SquareVectorDistance(farm.position(), district.center) < foodSpacing * foodSpacing))
				return false;
			return district.dropDistance > foodHardDistance || district.dropDistance > 35 || district.roundTripSeconds > foodSlowRoundTrip;
		});
		if (!candidates.length)
			return undefined;
		candidates.sort((a, b) =>
			(b.workers.length * Math.max(1, b.dropDistance) + b.roundTripSeconds * 8) -
			(a.workers.length * Math.max(1, a.dropDistance) + a.roundTripSeconds * 8));
		return candidates[0];
	}

	applyResourceServiceConstruction(gameState, frame, accessIndex)
	{
		// IT14.55: a zero-slot permanent-food deadlock outranks mineral convenience.
		// economyPlanner has already inserted the forced farm hub at higher priority.
		const deadlock = frame && frame.state && frame.economy && frame.economy.derived &&
			Number(frame.state.food.openFieldSlots || 0) <= 0 && Number(frame.economy.derived.desiredFields || 0) > this.builtByClass(gameState, "Field").length;
		if (deadlock)
			return frame;
		const need = this.resourceServiceNeed(gameState, accessIndex);
		if (!need || !need.center)
			return frame;
		const desiredFields = frame && frame.economy && frame.economy.derived ?
			Math.max(0, Number(frame.economy.derived.desiredFields) || 0) : 0;
		const fieldPipeline = this.builtByClass(gameState, "Field").length + this.foundationsByClass(gameState, "Field").length;
		const naturalRemaining = frame && frame.state && frame.state.food ?
			Math.max(0, Number(frame.state.food.totalNaturalRemaining) || 0) : 0;
		const foodForecast = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.food;
		const urgentMineralHaul = (need.generic === "stone" || need.generic === "metal") &&
			need.dropDistance > 25 && need.workers.length >= 2;
		if (need.generic !== "wood" && need.generic !== "food" && !urgentMineralHaul && fieldPipeline < desiredFields &&
		    (naturalRemaining <= 0 || foodForecast && (foodForecast.status === "critical" || foodForecast.status === "short")))
			return frame;
		const kind = need.generic === "food" ? "farmstead" : "storehouse";
		// Never cancel another dropsite obligation that this same planning frame has
		// already selected (for example natural-food expansion or wood rollover).
		// Service auditing will retry as soon as that same-kind structure is settled.
		if ((frame.actions || []).some(existing => existing && existing.kind === kind &&
		    (existing.type === "BUILD" || existing.type === "RESERVE")) ||
		    this.activeTaskByKind[kind] ||
		    this.foundationsByClass(gameState, kind === "farmstead" ? "Farmstead" : "Storehouse").length)
			return frame;
		const policy = mergePolicy();
		const cost = Number(policy.costs && policy.costs[kind] && policy.costs[kind].wood) || 100;
		const bank = Number(gameState.getResources().wood) || 0;
		if (bank < cost + (Number(policy.resourceServiceWoodReserve) || 100))
			return frame;
		const action = {
			"type": "BUILD", "kind": kind,
			"role": need.generic === "food" ? "resource_service_food" : "resource_service",
			"priority": 98,
			"builderCount": 3,
			"builderPool": need.generic === "food" ? ["food", "food_owned", "farm"] : [need.generic, "wood", "citizenSoldierWood"],
			"resourceGeneric": need.generic,
			"resourceAnchor": [...need.center],
			"resourceSourceIds": [...need.sourceIds],
			"resourcePlacementSourceIds": [...(need.placementSourceIds || need.sourceIds)],
			"reason": "shorten " + need.generic + " dropsite travel"
		};
		let filtered = frame.actions || [];
		let preemptedFields = 0;
		if (need.generic === "food" && (Number(gameState.getResources().food) || 0) >= policy.naturalFoodEmergencyFieldFoodBank)
		{
			filtered = filtered.filter(existing =>
			{
				if (!existing || existing.kind !== "field" || (existing.type !== "BUILD" && existing.type !== "RESERVE"))
					return true;
				++preemptedFields;
				return false;
			});
		}
		if (gameState.ai.elapsedTime - this.lastResourceServiceDiag >= 8)
		{
			this.lastResourceServiceDiag = gameState.ai.elapsedTime;
			aiWarn("[EXPERT-SERVICE] build=" + kind + " resource=" + need.generic +
				" workers=" + need.workers.length + " remaining=" + Math.round(need.remaining) +
				" drop=" + (Number.isFinite(need.dropDistance) ? need.dropDistance.toFixed(1) : "none") +
				" roundTrip=" + need.roundTripSeconds.toFixed(1) +
				(preemptedFields ? " preemptFields=" + preemptedFields : ""));
		}
		this.lastResourceServiceBuildTime = Number(gameState.ai.elapsedTime) || 0;
		return { ...frame, "actions": [action, ...filtered] };
	}

	activeResourceCorridors(gameState, accessIndex)
	{
		const minimumWorkers = Math.max(2, Number(mergePolicy().resourceServiceMinimumWorkers) || 3);
		const corridors = [];
		for (const district of this.activeResourceDistricts(gameState, accessIndex))
		{
			if (district.workers.length < minimumWorkers || !district.center || !district.dropsite || !entityPosition(district.dropsite))
				continue;
			if (SquareVectorDistance(district.center, district.dropsite.position()) < 8*8)
				continue;
			corridors.push({ "from": district.center, "to": district.dropsite.position(), "generic": district.generic });
		}
		return corridors;
	}

	woodDropsiteForSupply(gameState, supply, radius)
	{
		if (!supply || !entityPosition(supply))
			return undefined;
		const r2 = radius * radius;
		const dropsites = [
			...this.builtByClass(gameState, "Storehouse"),
			...this.builtByClass(gameState, "Market")
		].filter(ent => ent && entityPosition(ent));
		let best;
		let bestDist = Infinity;
		for (const dropsite of dropsites)
		{
			const d = SquareVectorDistance(supply.position(), dropsite.position());
			if (d <= r2 && d < bestDist)
			{
				best = dropsite;
				bestDist = d;
			}
		}
		return best ? { dropsite: best, distance: bestDist } : undefined;
	}

	emergencyWoodCandidate(gameState, ent, accessIndex)
	{
		if (!ent || !entityPosition(ent))
			return undefined;
		const dropsites = this.resourceDropsites(gameState, "wood");
		if (!dropsites.length)
			return undefined;
		const candidates = [];
		const allowNeutral = this.economySafetyAllowsNeutralWood(gameState);
		const rescueCap = Math.max(1, Number(mergePolicy().ecoSafetyNeutralWoodRescueWorkers) || 16);
		const rescueCount = this.neutralWoodRescueCount(gameState);
		for (const supply of gameState.getResourceSupplies("wood").values())
		{
			if (!supply || !entityPosition(supply) || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 || isSupplyFull(gameState, supply))
				continue;
			if (getLandAccess(gameState, supply) !== accessIndex)
				continue;
			const owner = this.HQ.territoryMap.getOwner(supply.position());
			const alreadyRescue = ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true;
			if (owner !== PlayerID && !(allowNeutral && owner === 0 && (alreadyRescue || rescueCount < rescueCap)))
				continue;
			if (owner === 0 && this.HQ.isDangerousLocation && this.HQ.isDangerousLocation(gameState, supply.position(), 8))
				continue;
			let drop = Infinity;
			for (const site of dropsites)
				drop = Math.min(drop, Math.sqrt(SquareVectorDistance(supply.position(), site.position())));
			// IT15.8 absolute escape: once owned wood is genuinely exhausted, distance may
			// make neutral rescue inefficient but may never make it impossible. The capped
			// rescue crew takes the nearest safe same-land tree and funds proper expansion.
			const walk = Math.sqrt(SquareVectorDistance(ent.position(), supply.position()));
			candidates.push({ supply, score: walk + 4 * drop, drop });
		}
		candidates.sort((a, b) => a.score - b.score || a.supply.id() - b.supply.id());
		return candidates[0];
	}

	assignEmergencyWood(gameState, ent, accessIndex)
	{
		const candidate = this.emergencyWoodCandidate(gameState, ent, accessIndex);
		if (!candidate)
			return false;
		const target = candidate.supply;
		if (this.depositBeforeResourceRetarget(gameState, ent, "wood", "emergency-wood"))
			return true;
		ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
		ent.setMetadata(PlayerID, "gather-type", "wood");
		ent.setMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE,
			this.HQ.territoryMap.getOwner(target.position()) === 0 ? true : undefined);
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
		if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
			this.HQ.basesManager.AddTCGatherer(target.id());
		const order = this.ensureLegalGatherOrder(gameState, ent, target);
		this.diagnoseWorkerOrder(ent, "wood-emergency-longhaul", target.id(), order.status);
		return order.status !== "FAILED";
	}

	resourceCandidatesInOwnTerritory(gameState, ent, accessIndex, generic)
	{
		if (generic === "food" && hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
			return [];
		const out = [];
		const emergencyWood = [];
		const serviceDistance = new Map();
		if (!ent || !entityPosition(ent) || !gameState.getResourceSupplies)
			return out;
		if (ent.canGather && !ent.canGather(generic))
			return out;
		const allowNeutralWood = generic === "wood" && this.economySafetyAllowsNeutralWood(gameState);
		const neutralRescueCap = Math.max(1, Number(mergePolicy().ecoSafetyNeutralWoodRescueWorkers) || 16);
		const neutralRescueCount = allowNeutralWood ? this.neutralWoodRescueCount(gameState) : 0;
		for (const supply of gameState.getResourceSupplies(generic).values())
		{
			const pos = entityPosition(supply);
			if (!pos || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 || isSupplyFull(gameState, supply))
				continue;
			if (generic === "food" && hasClass(supply, "Animal"))
				continue;
			if (getLandAccess(gameState, supply) !== accessIndex)
				continue;
			const owner = this.HQ.territoryMap.getOwner(pos);
			const alreadyNeutralRescue = ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true;
			if (owner !== PlayerID && !(allowNeutralWood && owner === 0 && (alreadyNeutralRescue || neutralRescueCount < neutralRescueCap)))
				continue;
			if (owner === 0 && this.HQ.isDangerousLocation && this.HQ.isDangerousLocation(gameState, pos, 8))
				continue;
			if (generic === "wood")
			{
				const normalRadius = Math.max(20, Number(mergePolicy().fallbackWoodDropsiteRadius) || 36);
				const rescueRadius = owner === 0 ? Infinity : normalRadius;
				const service = this.resourceDropsiteForSupply(gameState, supply, "wood", rescueRadius);
				if (!service)
				{
					// Neutral rescue requires a real wood dropsite somewhere on the base, but
					// distance is not a veto in the absolute emergency. Owned trees keep the
					// normal sparse-map long-haul bridge below.
					if (owner === 0)
						continue;
					// IT14.96 sparse-map bridge: remember legal in-territory trees that are not
					// yet in a formal Storehouse district. They are used ONLY if no serviced
					// wood target remains and the forecast says wood is genuinely critical.
					emergencyWood.push(supply);
					continue;
				}
				serviceDistance.set(supply.id(), service.distance);
			}
			else if (generic === "stone" || generic === "metal" || generic === "food")
			{
				const service = this.resourceDropsiteForSupply(gameState, supply, generic);
				serviceDistance.set(supply.id(), service ? service.distance : Infinity);
			}
			out.push(supply);
		}
		if (generic === "wood" && !out.length)
		{
			const forecastWood = this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood;
			const woodBank = Number(gameState.getResources().wood) || 0;
			const zeroWoodOrders = this.actualWorkerOrders(gameState).wood <= 2;
			if (this.woodIncomeStalled || forecastWood && forecastWood.status === "critical" ||
			    woodBank <= 250 && zeroWoodOrders)
			{
				const dropsites = this.resourceDropsites(gameState, "wood").filter(site => site && entityPosition(site));
				for (const supply of emergencyWood)
				{
					let best = Infinity;
					for (const site of dropsites)
						best = Math.min(best, SquareVectorDistance(supply.position(), site.position()));
					serviceDistance.set(supply.id(), best);
					out.push(supply);
				}
				// Use distant but owned trees to bridge the storehouse shortage;
				// neutral gathering remains disabled by economySafetyAllowsNeutralWood.
			}
		}
		out.sort((a, b) => {
			const workerA = Math.sqrt(SquareVectorDistance(ent.position(), a.position()));
			const workerB = Math.sqrt(SquareVectorDistance(ent.position(), b.position()));
			const da = Number(serviceDistance.get(a.id()));
			const db = Number(serviceDistance.get(b.id()));
			if (generic === "wood")
			{
				const aService = Number.isFinite(da) ? Math.sqrt(da) : Infinity;
				const bService = Number.isFinite(db) ? Math.sqrt(db) : Infinity;
				// The first trip still costs time: never send the whole crew across
				// the base for a marginally closer dropsite.
				const scoreA = workerA + 4 * aService;
				const scoreB = workerB + 4 * bService;
				if (scoreA !== scoreB) return scoreA - scoreB;
			}
			else if (Number.isFinite(da) || Number.isFinite(db))
			{
				// Minerals/food care about both one-time worker travel and every repeated
				// dropsite trip. Repeated carry distance gets a heavier weight.
				const aService = Number.isFinite(da) ? Math.sqrt(da) : 9999;
				const bService = Number.isFinite(db) ? Math.sqrt(db) : 9999;
				const scoreA = workerA + 4 * aService;
				const scoreB = workerB + 4 * bService;
				if (scoreA !== scoreB) return scoreA - scoreB;
			}
			return workerA - workerB || a.id() - b.id();
		});
		return out;
	}

	depositBeforeResourceRetarget(gameState, ent, targetGeneric, label)
	{
		const carrying = ent && ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
		if (!needsDepositBeforeRetarget(carrying, targetGeneric))
			return false;
		const queued = returnResources(gameState, ent);
		this.diagnoseWorkerOrder(ent, "deposit:" + label, 0, queued ? "ISSUED" : "NO_DROPSITE");
		// Only a REAL return order counts as productive work. If no dropsite exists,
		// continue below and issue a gather order rather than parking the worker idle.
		return !!queued;
	}

	assignSafeFallback(gameState, ent, accessIndex, preferred = ["wood", "food", "stone", "metal"], failedTargetId = undefined)
	{
		if (hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry"))
		{
			preferred = preferred.filter(resource => resource !== "food");
			if (!preferred.length) preferred = ["wood", "metal", "stone"];
		}
		// IT15.8.39: JOB_METADATA is persistent resource ownership. Construction and
		// combat are temporary interruptions, and the no-idle rescue path must resume
		// that resource before considering another one. A cross-resource fallback is
		// allowed only when the owned class has no legal target or the bank-based
		// emergency test explicitly authorizes the transfer.
		const ownedJob = ent.getMetadata && ent.getMetadata(PlayerID, JOB_METADATA);
		const ownedResource = jobResourceType(ownedJob);
		if (preferred.includes("wood") && (ownedResource === "wood" || preferred[0] === "wood") &&
		    this.keepLiveWood(gameState, ent, accessIndex, failedTargetId))
			return true;
		if (ownedResource && preferred.includes(ownedResource))
		{
			const ownedTargets = this.resourceCandidatesInOwnTerritory(gameState, ent, accessIndex, ownedResource)
				.filter(candidate => !Number.isFinite(Number(failedTargetId)) || candidate.id() !== Number(failedTargetId));
			if (ownedTargets.length)
				preferred = [ownedResource, ...preferred.filter(resource => resource !== ownedResource)];
		}
		// IT14.39: temporary fallback work is still real work. If the worker already
		// has a live, legal gather order in one of the requested resource classes,
		// finish that target instead of recomputing the nearest supply every decision
		// tick. This removes the visible A->B->A walking churn while an army is away.
		const currentId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
		const current = Number.isFinite(currentId) ? gameState.getEntityById(currentId) : undefined;
		if (current && entityPosition(current) && current.resourceSupplyAmount && current.resourceSupplyAmount() > 0 &&
		    current.resourceSupplyType && getLandAccess(gameState, current) === accessIndex &&
		    (this.HQ.territoryMap.getOwner(current.position()) === PlayerID ||
		     (this.HQ.territoryMap.getOwner(current.position()) === 0 && this.economySafetyAllowsNeutralWood(gameState) &&
		      ent.getMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE) === true)))
		{
			const type = current.resourceSupplyType();
			const generic = type && type.generic;
			const currentOwner = this.HQ.territoryMap.getOwner(current.position());
			const currentRadius = currentOwner === 0 ? Infinity :
				Math.max(20, Number(mergePolicy().fallbackWoodDropsiteRadius) || 36);
			const serviced = generic !== "wood" || !!this.resourceDropsiteForSupply(gameState, current, "wood", currentRadius);
			if (preferred.includes(generic) && serviced && hasLiveGatherOrder(ent, current.id()))
			{
				ent.setMetadata(PlayerID, "gather-type", generic);
				if (ent.getMetadata(PlayerID, JOB_METADATA) === "food_owned" && generic === "wood")
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, "wood");
					if (!Number.isFinite(Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL))))
						ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, gameState.ai.elapsedTime + mergePolicy().temporaryFallbackLeaseSeconds);
				}
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET, undefined);
				this.diagnoseWorkerOrder(ent, "fallback:" + generic, current.id(), "CONFIRMED_STICKY");
				return true;
			}
		}

		for (const generic of preferred)
		{
			let candidates = this.resourceCandidatesInOwnTerritory(gameState, ent, accessIndex, generic);
			if (Number.isFinite(Number(failedTargetId)))
				candidates = candidates.filter(candidate => candidate && candidate.id && candidate.id() !== Number(failedTargetId));
			if (!candidates.length)
				continue;
			if (this.depositBeforeResourceRetarget(gameState, ent, generic, "fallback-" + generic))
				return true;
			for (const target of candidates.slice(0, 8))
			{
				ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
				ent.setMetadata(PlayerID, "gather-type", generic);
				if (generic === "wood")
					ent.setMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE,
						this.HQ.territoryMap.getOwner(target.position()) === 0 ? true : undefined);
				else
					ent.setMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE, undefined);
				if (ent.getMetadata(PlayerID, JOB_METADATA) === "food_owned" && generic === "wood")
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, "wood");
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, gameState.ai.elapsedTime + mergePolicy().temporaryFallbackLeaseSeconds);
				}
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_GATHERER);
				if (this.HQ.basesManager && this.HQ.basesManager.AddTCGatherer)
					this.HQ.basesManager.AddTCGatherer(target.id());
				const order = this.ensureLegalGatherOrder(gameState, ent, target);
				this.diagnoseWorkerOrder(ent, "fallback:" + generic, target.id(), order.status);
				if (order.status === "FAILED")
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET, target.id());
					continue;
				}
				if (order.status === "CONFIRMED")
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, undefined);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, undefined);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET, undefined);
				}
				else
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, Number(gameState.ai.elapsedTime) || 0);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, target.id());
				}
				return true;
			}
		}
		return false;
	}

	assignIdleConstruction(gameState, ent, accessIndex)
	{
		if (!ent || !entityPosition(ent) || typeof ent.repair !== "function")
			return false;
		const kinds = ["Storehouse", "Barracks", "Forge", "Farmstead", "Field", "Market", "House", "Tower", "Temple", "Arsenal"];
		const candidates = [];
		for (const kind of kinds)
			for (const foundation of this.foundationsByClass(gameState, kind))
			{
				if (!foundation || !entityPosition(foundation) || getLandAccess(gameState, foundation) !== accessIndex ||
				    this.HQ.territoryMap.getOwner(foundation.position()) !== PlayerID)
					continue;
				const distance = SquareVectorDistance(ent.position(), foundation.position());
				if (distance > 85 * 85)
					continue;
				let workers = 0;
				for (const unit of gameState.getOwnUnits().values())
					if (unit && hasLiveRepairOrder(unit, foundation.id()))
						++workers;
				if (workers < 6)
					candidates.push({ foundation, distance, workers });
			}
		candidates.sort((a, b) => a.workers - b.workers || a.distance - b.distance ||
			a.foundation.id() - b.foundation.id());
		for (const candidate of candidates)
		{
			const order = ensureRepairOrder(ent, candidate.foundation, false);
			if (order.status === "FAILED")
				continue;
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_BUILDER);
			aiWarn("[EXPERT-NO-IDLE] construct worker=" + ent.id() +
				" foundation=" + candidate.foundation.id() + " status=" + order.status);
			return true;
		}
		return false;
	}


	enforceNoIdleEconomyWorkers(gameState, accessIndex, foodNetwork)
	{
		// IT14.76: issuing a gather command is not success.  If the unit is still idle a
		// few seconds later with no live order, count a failure, blacklist that target for
		// this retry and rotate the fallback resource order.  Excess resources beat idling.
		const policy = mergePolicy();
		const now = Number(gameState.ai.elapsedTime) || 0;
		const verifySeconds = Math.max(1, Number(policy.expertFallbackOrderVerifySeconds) || 2.5);
		const escalateAfter = Math.max(1, Number(policy.expertFallbackEscalateAfterFailures) || 2);
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !this.isExpertEconomyEntity(ent) ||
			    ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
			    ent.getMetadata(PlayerID, TASK_KEY) !== undefined ||
			    !this.attackPlanAllowsEconomicWork(gameState, ent) ||
			    !(ent.isIdle && ent.isIdle()))
				continue;
			if (this.workerOrdersTouchedThisTurn && this.workerOrdersTouchedThisTurn.has(ent.id()))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "chicken" || Number.isFinite(Number(ent.getMetadata(PlayerID, "expertScoutIssuedAt"))))
				continue;
			const migrationHoldUntil = Number(ent.getMetadata(PlayerID, EXPERT_WOOD_MIGRATION_HOLD_UNTIL));
			// IT15.5: an idle worker invalidates any migration hold immediately.
			if (Number.isFinite(migrationHoldUntil))
				ent.setMetadata(PlayerID, EXPERT_WOOD_MIGRATION_HOLD_UNTIL, undefined);
			const foundationId = Number(ent.getMetadata(PlayerID, "target-foundation"));
			if (Number.isFinite(foundationId) && hasLiveRepairOrder(ent, foundationId))
				continue;

			let failures = Math.max(0, Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_FAILURES)) || 0);
			const issuedAt = Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT));
			const issuedTarget = Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET));
			let failedTarget = Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET));
			if (Number.isFinite(issuedAt) && Number.isFinite(issuedTarget) && now - issuedAt >= verifySeconds &&
			    !hasLiveGatherOrder(ent, issuedTarget))
			{
				++failures;
				failedTarget = issuedTarget;
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, failures);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILED_TARGET, failedTarget);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, undefined);
				ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
				aiWarn("[EXPERT-RECOVERY] failed-order worker=" + ent.id() + " target=" + failedTarget +
					" failures=" + failures + " action=retarget");
			}

			if (job === "food" || job === "food_owned" || job === "farm" ||
			    ent.getMetadata(PlayerID, EXPERT_FUTURE_FARMER) === true)
			{
				if (this.keepFruitAssignment(gameState, ent, accessIndex))
					continue;
				if (this.assignFarmWorker(gameState, ent, accessIndex) ||
				    this.assignFoodInfrastructureWorker(gameState, ent))
					continue;
				const homeId = Number(ent.getMetadata(PlayerID, FOOD_HOME_FARMSTEAD));
				const home = Number.isFinite(homeId) ? gameState.getEntityById(homeId) : undefined;
				if (home && (ent.getMetadata(PlayerID, FOOD_HOME_PERMANENT) === true ||
				             decodeFoodSite(ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK)).length > 0))
				{
					if (this.assignFoodHomeLocalWork(gameState, ent, home, accessIndex))
						continue;
					this.diagnoseWorkerOrder(ent, "food-home-wait", homeId, "NO_LOCAL_PRODUCTIVE_TARGET");
					ent.setMetadata(PlayerID, FOOD_HOME_FARMSTEAD, undefined);
					ent.setMetadata(PlayerID, FOOD_HOME_PERMANENT, undefined);
					// Do not bypass the productive fallback below just because home has no job.
				}
				if (foodNetwork && this.assignFoodWorker(gameState, ent, foodNetwork, accessIndex))
					continue;
				const rushFoodBackbone = this.strategyDoctrine &&
					(this.strategyDoctrine.id === "early_p1_rush" || this.strategyDoctrine.id === "late_p1_rush");
				if (rushFoodBackbone)
				{
					// IT15.2 hard invariant: food-capacity debt may NEVER mean idle. Preserve
					// food_owned metadata but use temporary owned-territory work until a food
					// slot/foundation exists. The next Expert update retries food first.
					const tempWork = this.assignSafeFallback(gameState, ent, accessIndex, ["wood", "stone", "metal"], failedTarget);
					this.diagnoseWorkerOrder(ent, "food-capacity-debt", 0, tempWork ?
						"TEMP_PRODUCTIVE_WORK" : "NO_LEGAL_TEMP_TARGET");
					if (tempWork)
					{
						aiWarn("[EXPERT-NO-IDLE] food-capacity-debt worker=" + ent.id() +
							" temporary=productive-owned-work");
						continue;
					}
				}
			}

			let preferred = ["wood", "stone", "metal", "food"];
			if (job === "stone")
				preferred = ["stone", "wood", "metal", "food"];
			else if (job === "metal")
				preferred = ["metal", "wood", "stone", "food"];
			// After repeated failures, stop hammering the same resource class. Rotate to
			// the next legal productive resource; the planner can restore the ideal job later.
			if (failures >= escalateAfter && preferred.length > 1)
			{
				const shift = 1 + ((failures - escalateAfter) % (preferred.length - 1));
				preferred = preferred.slice(shift).concat(preferred.slice(0, shift));
			}
			const broadFallback = [...preferred];
			preferred = this.forecastFallbackPreference(gameState, ent, job, preferred);
			// IT15.8: a safety-critical resource outranks job ownership and ordinary forecast
			// preference. If wood is the emergency, always attempt it first; the neutral
			// rescue/access layer decides whether that attempt is legal.
			if (this.economicSafety && this.economicSafety.active && this.economicSafety.resource === "wood" &&
			    ent.canGather && ent.canGather("wood"))
				preferred = ["wood", ...preferred.filter(type => type !== "wood")];
			if (!preferred.length)
			{
				// IT14.96 hard invariant: surplus work is inefficient, but standing idle is worse.
				// The forecast may rank resources, never veto ALL productive work.
				preferred = broadFallback;
				if (now - (Number(this.lastUsefulWaitDiag) || -99999) >= (Number(policy.resourceForecastUsefulWaitDiagnosticSeconds) || 8))
				{
					this.lastUsefulWaitDiag = now;
					aiWarn("[EXPERT-NO-IDLE] surplus-override worker=" + ent.id() + " job=" + (job || "-") + " preferred=" + preferred.join(">"));
				}
			}
			if (this.assignSafeFallback(gameState, ent, accessIndex, preferred, failedTarget))
			{
				aiWarn("[EXPERT-NO-IDLE] hard productive fallback worker=" + ent.id() +
					" job=" + (job || "-") + " preferred=" + preferred.join(">") + " failures=" + failures);
				continue;
			}
			// Last resort: the preferred economy can be temporarily impossible on sparse
			// maps or saturated mines. Try every legal gather class before accepting idle.
			const rescue = ["wood", "food", "stone", "metal"].filter(type => !preferred.includes(type)).concat(preferred);
			if (this.assignSafeFallback(gameState, ent, accessIndex, rescue, failedTarget))
			{
				aiWarn("[EXPERT-NO-IDLE] ULTIMATE worker=" + ent.id() + " job=" + (job || "-") +
					" rescue=" + rescue.join(">") + " failures=" + failures);
				continue;
			}
			if (this.assignIdleConstruction(gameState, ent, accessIndex))
				continue;
			if (this.economicSafety && this.economicSafety.active)
			{
				// Do not let an access problem become a 93-attempt worker loop. Keep the
				// worker eligible for the next real supply/expansion update without compounding
				// failure state.
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_FAILURES, 0);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_AT, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_ORDER_TARGET, undefined);
			}
			aiWarn("[EXPERT-NO-IDLE] NO-TARGET worker=" + ent.id() + " job=" + (job || "-") +
				" access=" + accessIndex + " failures=" + failures +
				(this.economicSafety && this.economicSafety.active ? " safety=" + this.economicSafety.resource : ""));
		}
	}

	captureOpeningChickens(gameState, cc, accessIndex)
	{
		if (this.openingChickensCaptured)
			return;
		const named = [];
		const domestic = [];
		for (const supply of gameState.getResourceSupplies("food").values())
		{
			const pos = entityPosition(supply);
			if (!pos || !hasClass(supply, "Animal") || getLandAccess(gameState, supply) !== accessIndex ||
			    this.HQ.territoryMap.getOwner(pos) !== PlayerID)
				continue;
			if (SquareVectorDistance(pos, cc.position()) > 50*50)
				continue;
			const name = supply.templateName ? String(supply.templateName()) : "";
			if (name.includes("chicken"))
				named.push(supply.id());
			else if (hasClass(supply, "Domestic"))
				domestic.push(supply.id());
		}
		this.openingChickenIds = (named.length ? named : domestic).sort((a, b) => a - b);
		this.openingChickensCaptured = true;
		aiWarn("[EXPERT-CAV] captured opening chickens=" + this.openingChickenIds.length);
	}

	scoutCavalry(gameState, ent, cc, accessIndex)
	{
		const issuedAt = Number(ent.getMetadata(PlayerID, "expertScoutIssuedAt"));
		const dx = Number(ent.getMetadata(PlayerID, "expertScoutX"));
		const dz = Number(ent.getMetadata(PlayerID, "expertScoutZ"));
		if (Number.isFinite(issuedAt) && Number.isFinite(dx) && Number.isFinite(dz))
		{
			if (SquareVectorDistance(ent.position(), [dx, dz]) <= 8*8)
			{
				ent.setMetadata(PlayerID, "expertScoutIssuedAt", undefined);
			}
			else if (gameState.ai.elapsedTime - issuedAt < 12)
				return true;
		}
		const state = ent.unitAIState ? ent.unitAIState() : "";
		if (state && state.includes("WALKING") && !(ent.isIdle && ent.isIdle()))
			return true;
		const radii = [70, 100, 130, 160];
		let index = Number(ent.getMetadata(PlayerID, "expertScoutIndex")) || 0;
		for (let attempt = 0; attempt < radii.length * 16; ++attempt)
		{
			const step = index + attempt;
			const radius = radii[Math.floor(step / 16) % radii.length];
			const angle = 2 * Math.PI * (step % 16) / 16;
			const position = [cc.position()[0] + Math.cos(angle) * radius, cc.position()[1] + Math.sin(angle) * radius];
			if (gameState.ai.accessibility.getAccessValue(position) !== accessIndex)
				continue;
			const owner = this.HQ.territoryMap.getOwner(position);
			if (owner !== 0 && owner !== PlayerID)
				continue;
			if (this.HQ.isDangerousLocation && this.HQ.isDangerousLocation(gameState, position, 8))
				continue;
			ent.setMetadata(PlayerID, "expertScoutIndex", step + 1);
			ent.setMetadata(PlayerID, "expertScoutIssuedAt", gameState.ai.elapsedTime);
			ent.setMetadata(PlayerID, "expertScoutX", position[0]);
			ent.setMetadata(PlayerID, "expertScoutZ", position[1]);
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			ent.move(position[0], position[1]);
			this.diagnoseWorkerOrder(ent, "scout", step + 1, "ISSUED");
			return true;
		}
		return false;
	}

	assignChickenCavalry(gameState, ent, cc, accessIndex)
	{
		this.captureOpeningChickens(gameState, cc, accessIndex);
		const policy = mergePolicy();

		const carryingFood = (ent.resourceCarrying ? (ent.resourceCarrying() || []) : [])
			.reduce((sum, item) => sum + (item && item.type === "food" ? Math.max(0, Number(item.amount) || 0) : 0), 0);
		const isHomeChickenMeat = supply =>
		{
			const pos = entityPosition(supply);
			if (!pos || getLandAccess(gameState, supply) !== accessIndex ||
			    SquareVectorDistance(pos, cc.position()) > 55*55 ||
			    !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0)
				return false;
			const name = supply.templateName ? String(supply.templateName()).toLowerCase() : "";
			let specific = "";
			try
			{
				const type = supply.resourceSupplyType ? supply.resourceSupplyType() : undefined;
				specific = type && String(type.specific || "").toLowerCase() || "";
			}
			catch (e) {}
			const originalChicken = this.openingChickenIds.includes(supply.id()) || name.includes("chicken");
			const carcassMeat = specific === "meat" && (!hasClass(supply, "Animal") || name.includes("resource|"));
			return originalChicken || carcassMeat;
		};

		if (!this.openingChickenPhaseComplete)
		{
			const state = ent.unitAIState ? ent.unitAIState() : "";
			const liveTargetId = currentTargetId(ent);
			const liveTarget = Number.isFinite(liveTargetId) ? gameState.getEntityById(liveTargetId) : undefined;

			// Most important IT6 correction: when a chicken dies, UnitAI switches to the
			// spawned carcass entity. Do NOT choose another chicken or hunt while the horse
			// is gathering that carcass or returning its meat to the CC.
			if ((liveTarget && isHomeChickenMeat(liveTarget) &&
			     (state.includes("GATHER.GATHERING") || state.includes("GATHER.APPROACHING"))) ||
			    state.includes("GATHER.RETURNINGRESOURCE") || carryingFood > 0)
			{
				if (carryingFood > 0 && ent.isIdle && ent.isIdle())
					returnResources(gameState, ent);
				if (liveTarget && isHomeChickenMeat(liveTarget))
				{
					ent.setMetadata(PlayerID, SUPPLY_ID, liveTarget.id());
					ent.setMetadata(PlayerID, "gather-type", "food");
				}
				this.diagnoseWorkerOrder(ent, "chicken_finish", liveTargetId || 0, carryingFood > 0 ? "CARRYING_OR_RETURNING" : "CONFIRMED");
				return true;
			}

			const homeFood = [];
			for (const supply of gameState.getResourceSupplies("food").values())
				if (isHomeChickenMeat(supply))
					homeFood.push(supply);
			if (homeFood.length)
			{
				homeFood.sort((a, b) => {
					const aCarcass = !hasClass(a, "Animal") ? 0 : 1;
					const bCarcass = !hasClass(b, "Animal") ? 0 : 1;
					return aCarcass - bCarcass ||
						SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()) ||
						a.id() - b.id();
				});
				const currentMetadata = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
				let target = homeFood.find(supply => supply.id() === currentMetadata && !isSupplyFull(gameState, supply));
				if (!target)
					target = homeFood.find(supply => !isSupplyFull(gameState, supply)) || homeFood[0];
				ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
				ent.setMetadata(PlayerID, "gather-type", "food");
				ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_HUNTER);
				if (hasLiveGatherOrder(ent, target.id()))
				{
					this.diagnoseWorkerOrder(ent, "chicken", target.id(), "CONFIRMED");
					return true;
				}
				const order = this.ensureLegalGatherOrder(gameState, ent, target);
				this.diagnoseWorkerOrder(ent, "chicken", target.id(), order.status);
				return true;
			}

			this.openingChickenPhaseComplete = true;
			ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
			aiWarn("[EXPERT-CAV] opening chickens fully harvested; hunt/scout unlocked");
		}

		const hunt = [];
		for (const supply of gameState.getResourceSupplies("food").values())
		{
			const pos = entityPosition(supply);
			if (!pos || !hasClass(supply, "Animal") || !supply.resourceSupplyAmount || supply.resourceSupplyAmount() <= 0 || isSupplyFull(gameState, supply))
				continue;
			if (getLandAccess(gameState, supply) !== accessIndex || hasClass(supply, "Domestic"))
				continue;
			const owner = this.HQ.territoryMap.getOwner(pos);
			if (owner !== PlayerID)
				continue;
			if (SquareVectorDistance(pos, cc.position()) > policy.cavalryHuntSearchRadius * policy.cavalryHuntSearchRadius)
				continue;
			hunt.push(supply);
		}
		if (hunt.length)
		{
			hunt.sort((a, b) => SquareVectorDistance(ent.position(), a.position()) - SquareVectorDistance(ent.position(), b.position()) || a.id() - b.id());
			const metadataTargetId = Number(ent.getMetadata(PlayerID, SUPPLY_ID));
			let target = hunt.find(supply => supply.id() === metadataTargetId) || hunt[0];
			ent.setMetadata(PlayerID, SUPPLY_ID, target.id());
			ent.setMetadata(PlayerID, "gather-type", "food");
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_HUNTER);
			if (hasLiveGatherOrder(ent, target.id()))
			{
				this.diagnoseWorkerOrder(ent, "hunt", target.id(), "CONFIRMED");
				return true;
			}
			const order = this.ensureLegalGatherOrder(gameState, ent, target);
			this.diagnoseWorkerOrder(ent, "hunt", target.id(), order.status);
			return true;
		}
		return this.scoutCavalry(gameState, ent, cc, accessIndex);
	}

	constructionBuilderContext(gameState, kind)
	{
		const policy = mergePolicy();
		if (kind === "house")
		{
			const cc = this.findCC(gameState);
			const trigger = cc ? predictiveHouseTrigger({ "housing": this.housingMetrics(gameState, cc) }, policy) : policy.houseTriggerFreePopulation;
			const queuedVillagers = gameState.ai.queues.villager ? gameState.ai.queues.villager.countQueuedUnits() : 0;
			const queuedSoldiers = gameState.ai.queues.citizenSoldier ? gameState.ai.queues.citizenSoldier.countQueuedUnits() : 0;
			const free = gameState.getPopulationLimit() - this.HQ.getAccountedPopulation(gameState) - queuedVillagers - queuedSoldiers;
			return {
				"emergency": free <= policy.houseEmergencyFreePopulation,
				"urgent": free <= trigger,
				"comfortable": free > trigger + 3
			};
		}
		if (kind === "field")
		{
			const workers = this.economyWorkerMetrics(gameState);
			const builtFields = this.builtByClass(gameState, "Field").length;
			const capacity = builtFields * this.fieldGatherProfile(gameState).preferred;
			const freeSlots = Math.max(0, capacity - workers.farm);
			const missingFieldCapacity = Math.max(0, Number(this.lastDesiredFields || 0) - builtFields);
			return {
				// Missing permanent fields are an actual food-capacity deficit, even when
				// food-owned civilians have correctly NOT been dumped onto wood.
				"capacityDeficit": Math.max(workers.overflowWood, missingFieldCapacity),
				"transition": missingFieldCapacity > 0 || workers.overflowWood > 0 || workers.foodOwnedCivilians > 0 && freeSlots <= 2,
				"prebuild": workers.woodCivilians >= policy.farmPrebuildWoodCivilians
			};
		}
		if (kind === "farmstead")
			return { "opening": this.builtByClass(gameState, "Farmstead").length === 0 };
		if (kind === "storehouse")
			return { "opening": this.builtByClass(gameState, "Storehouse").length === 0 };
		if (kind === "barracks")
			return { "urgent": gameState.ai.elapsedTime >= policy.barracksTargetTime };
		if (kind === "stable")
			return { "urgent": false };
		if (kind === "market")
			return { "urgent": false };
		if (kind === "forge")
			return { "urgent": false };
		if (kind === "temple")
			return { "urgent": false };
		if (kind === "arsenal")
			return { "urgent": true };
		if (kind === "gymnasium")
			return { "urgent": false };
		if (kind === "prytaneion")
			return { "urgent": true };
		if (kind === "cleruchy")
			return { "urgent": false };
		if (kind === "tower")
			return { "emergency": true, "urgent": true };
		return {};
	}

	ensureConstructionOrders(gameState)
	{
		const policy = mergePolicy();
		const foundations = [];
		const activeTasks = [
			...Object.entries(this.activeTaskByKind),
			...this.activeFieldTasks.map(taskId => ["field", taskId])
		];
		for (const [kind, taskId] of activeTasks)
		{
			if (!taskId)
				continue;
			let observed;
			try { observed = this.foundationTracker.observeTask(gameState, taskId); }
			catch (e) { continue; }
			this.diagnoseTaskLifecycle(gameState, kind, taskId, observed);
			if (observed.state !== "foundation" || !Number.isFinite(observed.foundationId))
				continue;
			const foundation = gameState.getEntityById(observed.foundationId);
			if (!foundation || !entityPosition(foundation))
				continue;
			const context = this.constructionBuilderContext(gameState, kind);
			const intent = this.activeTaskBuildIntent[taskId] || {};
			foundations.push({
				key: taskId, kind, taskId, observed, foundation, context, intent,
				wanted: Math.max(1, Number(intent.builderCount) || desiredBuilders(kind, context)),
				priority: Math.max(constructionPriority(kind, context), Number(intent.priority) || 0)
			});
		}
		// EVERY construction crew is sticky now. Once a worker starts a foundation, that
		// worker finishes it. Existing commitments consume the global builder budget first;
		// only the remaining budget may add builders to those crews or start other tasks.
		const existingByTask = {};
		let committedBuilders = 0;
		const extraNeeds = [];
		for (const item of foundations)
		{
			const existing = this.constructionWorkers(gameState, item.taskId);
			existingByTask[item.taskId] = existing;
			committedBuilders += existing.length;
			const extra = Math.max(0, item.wanted - existing.length);
			if (extra > 0)
				extraNeeds.push({ ...item, wanted: extra });
		}
		const remainingBuilderBudget = Math.max(0, policy.maxConcurrentBuilders - committedBuilders);
		const extras = remainingBuilderBudget > 0 ? allocateBuilderBudget(extraNeeds, remainingBuilderBudget) : {};

		for (const item of foundations)
		{
			const { kind, taskId, observed, foundation } = item;
			const existingWorkers = existingByTask[taskId] || [];
			const wanted = existingWorkers.length + Math.max(0, extras[taskId] || 0);
			if (wanted <= 0)
				continue;

			let team = [...existingWorkers];
			if (team.length < wanted)
			{
				const candidates = selectMaintenanceTeam(gameState, kind, foundation.position(), wanted, item.intent || {}, {
					"playerId": PlayerID, "taskId": taskId, "existingBuilderIds": existingWorkers.map(ent => ent.id())
				});
				const seen = new Set(team.map(ent => ent.id()));
				for (const candidate of candidates)
				{
					if (seen.has(candidate.id()))
						continue;
					team.push(candidate);
					seen.add(candidate.id());
					if (team.length >= wanted)
						break;
				}
			}
			if (team.length)
				commitBuilders(team, taskId, PlayerID);

			for (const builder of team)
			{
				// A pending CC pass-through owns the builder until it has physically exited.
				// Reissuing repair here cancels the engine garrison command before it completes.
				if (builder.getMetadata && builder.getMetadata(PlayerID, "expertOpeningTeleportHolder") !== undefined)
					continue;
				const carrying = builder.resourceCarrying ? (builder.resourceCarrying() || []) : [];
				if (carrying.some(resource => resource && Number(resource.amount) > 0))
				{
					if (returnResources(gameState, builder))
						this.diagnoseWorkerOrder(builder, "build:" + kind, observed.foundationId, "RETURNING_RESOURCES");
					continue;
				}
				builder.setMetadata(PlayerID, "target-foundation", observed.foundationId);
				builder.setMetadata(PlayerID, "subrole", Worker.SUBROLE_BUILDER);
				if (hasLiveRepairOrder(builder, observed.foundationId))
				{
					this.diagnoseWorkerOrder(builder, "build:" + kind, observed.foundationId, "CONFIRMED");
					continue;
				}
				const order = ensureRepairOrder(builder, foundation, kind === "house");
				this.diagnoseWorkerOrder(builder, "build:" + kind, observed.foundationId, order.status);
			}
		}

	}

	updateWorkers(gameState, cc, foodNetwork, woodsite, accessIndex)
	{
		for (const ent of gameState.getOwnUnits().values())
		{
			if (ent && ent.getMetadata && ent.getMetadata(PlayerID, "expertOpeningTeleportHolder") !== undefined)
				continue;
			if (!entityPosition(ent) || !this.isExpertEconomyEntity(ent))
				continue;
			this.trackResourceRoundTrip(gameState, ent);
			// IT15.1 hard territory gate: no stale metadata/live order may preserve an
			// economic gather target after that resource lies outside our territory.
			const gatherState = ent.unitAIState ? String(ent.unitAIState()) : "";
			const observedTarget = gatherState.includes(".GATHER.") ? currentTargetId(ent) : undefined;
			const liveSupplyId = Number(Number.isFinite(observedTarget) ? observedTarget : ent.getMetadata(PlayerID, SUPPLY_ID));
			const liveSupply = Number.isFinite(liveSupplyId) ? gameState.getEntityById(liveSupplyId) : undefined;
			const liveSupplyType = liveSupply && liveSupply.resourceSupplyType && liveSupply.resourceSupplyType();
			if (liveSupply && entityPosition(liveSupply) && liveSupplyType &&
			    (this.HQ.territoryMap.getOwner(liveSupply.position()) !== PlayerID ||
			     hasClass(ent, "CitizenSoldier") && !hasClass(ent, "Cavalry") && liveSupplyType.generic === "food"))
			{
				if (gatherState.includes(".GATHER.") && ent.stopMoving) ent.stopMoving();
				ent.setMetadata(PlayerID, FARM_LOCK, undefined);
				ent.setMetadata(PlayerID, NATURAL_FOOD_LOCK, undefined);
				ent.setMetadata(PlayerID, EXPERT_NEUTRAL_WOOD_RESCUE, undefined);
				ent.setMetadata(PlayerID, SUPPLY_ID, undefined);
				ent.setMetadata(PlayerID, WORKSITE_ID, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, undefined);
				ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, undefined);
				aiWarn("[EXPERT-TERRITORY] revoke worker=" + ent.id() + " target=" + liveSupplyId +
					" owner=" + this.HQ.territoryMap.getOwner(liveSupply.position()));
			}

			if (ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined || ent.getMetadata(PlayerID, EXPERT_CIVILIAN_EVAC) !== undefined)
				continue;
			const pendingJob = ent.getMetadata(PlayerID, PENDING_JOB_METADATA);
			const carrying = ent.resourceCarrying ? (ent.resourceCarrying() || []) : [];
			const pendingDecision = pendingTransitionDecision(pendingJob, carrying);
			if (pendingDecision.action === "DEPOSIT_ONLY")
			{
				const stateNow = ent.unitAIState ? ent.unitAIState() : "";
				// Hard transition state: the OLD job is forbidden to issue another
				// gather command until the carried resource is safely deposited.
				if (!stateNow.includes("RETURNRESOURCE") && !stateNow.includes("RETURNINGRESOURCE"))
					returnResources(gameState, ent);
				this.diagnoseWorkerOrder(ent, "deposit-for:" + pendingJob, 0, "PENDING");
				continue;
			}
			if (pendingDecision.action === "COMMIT_PENDING")
				this.finishPendingJob(gameState, ent);
			if (ent.getMetadata(PlayerID, TASK_KEY) !== undefined || ent.getMetadata(PlayerID, "transport") !== undefined ||
			    !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			const state = ent.unitAIState ? ent.unitAIState() : "";
			if (state && state.includes(".COMBAT."))
				continue;
			if (this.keepFruitAssignment(gameState, ent, accessIndex))
				continue;
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			if (job === "food")
				this.assignFoodWorker(gameState, ent, foodNetwork, accessIndex);
			else if (job === "food_owned")
			{
				// IT15.0: Farmstead-district ownership outranks a stale temporary wood
				// lease. This is the exact 14.99 failure where builders were marked
				// food-home-wait while a previous fallback order kept them walking away.
				if (ent.getMetadata(PlayerID, FOOD_HOME_PERMANENT) === true ||
				    decodeFoodSite(ent.getMetadata(PlayerID, NATURAL_FOOD_LOCK)).length > 0)
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, undefined);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, undefined);
					this.assignFoodWorker(gameState, ent, foodNetwork, accessIndex);
					continue;
				}

				// IT14.41: when food capacity temporarily overflows, do not bounce this
				// civilian back and forth every time a field slot flickers open. A 30-second
				// wood lease is honored while the overall food controller is not in recovery.
				const leaseUntil = Number(ent.getMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL));
				const leaseResource = ent.getMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE);
				const foodRecoveryOverride = this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode === "food_recovery" &&
					this.lastFoodWoodFeedback.strongRecovery === true;
				const rushFoodBackbone = this.strategyDoctrine &&
					(this.strategyDoctrine.id === "early_p1_rush" || this.strategyDoctrine.id === "late_p1_rush");
				// IT15.2: rush food civilians may use temporary wood work, but the lease may
				// never delay a newly available food slot. Retry food every update.
				if (!rushFoodBackbone && !foodRecoveryOverride && leaseResource === "wood" && Number.isFinite(leaseUntil) && gameState.ai.elapsedTime < leaseUntil)
					this.assignSafeFallback(gameState, ent, accessIndex, ["wood"]);
				else
				{
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_UNTIL, undefined);
					ent.setMetadata(PlayerID, EXPERT_FALLBACK_LEASE_RESOURCE, undefined);
					// Natural food is always attempted first. assignFoodWorker performs a one-way
					// fallback to a field only when the entire in-territory natural network has no
					// available capacity. This prevents new food civilians from skipping berries.
					this.assignFoodWorker(gameState, ent, foodNetwork, accessIndex);
				}
			}
			else if (job === "farm")
			{
				if (!this.assignFarmWorker(gameState, ent, accessIndex))
					this.assignFoodWorker(gameState, ent, foodNetwork, accessIndex);
			}
			else if (job === "wood" || job === "citizenSoldierWood" || job === "food_overflow_wood")
				this.assignWoodWorker(gameState, ent, woodsite, accessIndex);
			else if (job === "stone")
				this.assignSafeFallback(gameState, ent, accessIndex, ["stone"]);
			else if (job === "metal")
				this.assignSafeFallback(gameState, ent, accessIndex, ["metal"]);
			else if (job === "chicken")
				this.assignChickenCavalry(gameState, ent, cc, accessIndex);
		}
	}

	cleanExpertQueues(gameState)
	{
		for (const name of ["house", "dropsites", "field", "militaryBuilding", "economicBuilding", "defenseBuilding", "villager", "citizenSoldier", "minorTech"])
		{
			const queue = gameState.ai.queues[name];
			if (!queue || !queue.plans)
				continue;
			queue.plans = queue.plans.filter(plan => plan.metadata && plan.metadata.expertDecisionLayer);
		}
	}


	setDecisionPriorities(gameState, frame)
	{
		const map = { house: "house", storehouse: "dropsites", farmstead: "dropsites", field: "field", barracks: "militaryBuilding", stable: "militaryBuilding", forge: "militaryBuilding", market: "economicBuilding", temple: "economicBuilding", arsenal: "militaryBuilding", gymnasium: "militaryBuilding", prytaneion: "militaryBuilding", cleruchy: "economicBuilding", tower: "defenseBuilding" };
		if (this.activeTaskByKind.barracks || this.activeTaskByKind.stable || this.activeTaskByKind.forge || this.activeTaskByKind.arsenal ||
		    this.activeTaskByKind.gymnasium || this.activeTaskByKind.prytaneion)
			gameState.ai.queueManager.changePriority("militaryBuilding", Math.max(this.HQ.Config.priorities.militaryBuilding || 1, 990));
		if (this.activeTaskByKind.cleruchy)
			gameState.ai.queueManager.changePriority("economicBuilding", Math.max(this.HQ.Config.priorities.economicBuilding || 1, 930));
		for (const action of frame.actions)
		{
			if ((action.type !== "BUILD" && action.type !== "MAINTAIN_CONSTRUCTION") || !map[action.kind])
				continue;
			const housingUrgent = action.kind === "house" &&
				gameState.getPopulationLimit() - this.HQ.getAccountedPopulation(gameState) -
				this.expertQueuedPlanPopulation(gameState) <= 6;
			const p = Math.max(this.HQ.Config.priorities[map[action.kind]] || 1,
				Number(action.priority || 1) * 10, housingUrgent ? 1150 : 0);
			gameState.ai.queueManager.changePriority(map[action.kind], p);
		}
		if (frame.training && frame.training.action === "TRAIN_CIVILIANS")
			gameState.ai.queueManager.changePriority("villager", Math.max(this.HQ.Config.priorities.villager || 1, 800));
	}

	update(gameState, queues, events)
	{
		if (!this.isExpert() || this.released)
			return false;
		if (this.lastUpdateTurn === gameState.ai.playedTurn)
			return true;
		this.lastUpdateTurn = gameState.ai.playedTurn;
		if (!this.versionLogged)
		{
			aiWarn("[EXPERT] version=15.9.2 player=" + PlayerID);
			this.versionLogged = true;
		}
		let doctrine = this.ensureStrategicDoctrine(gameState);
		if (this.normalizeRushRecoveryStrategy(gameState))
			doctrine = this.ensureStrategicDoctrine(gameState);
		if (!this.strategyP2TransitionLogged && gameState.currentPhase && gameState.currentPhase() >= 2)
		{
			this.strategyP2TransitionLogged = true;
			aiWarn("[EXPERT-STRATEGY] transition=" +
				(doctrine.id === "p2_tech_push" ? "p2_tech_push" : "p2_followup") +
				" from=" + doctrine.id + " civ=" + gameState.getPlayerCiv());
		}
		if (this.HQ.basesManager)
			this.HQ.basesManager.turnCache = {};

		const cc = this.findCC(gameState);
		if (!cc)
			return true;
		const accessIndex = this.baseAccess(gameState, cc);
		const foodContext = this.foodCaptureContext(gameState, cc, accessIndex);
		this.ensureInitialWoodSelection(gameState, cc, accessIndex);
		this.refreshTasks(gameState);
		this.cleanupStaleConstructionAssignments(gameState);
		this.ensureConstructionOrders(gameState);
		this.applyOpeningBuildingPassThrough(gameState, cc);
		this.cleanExpertQueues(gameState);
		this.rebindQueuedStarters(gameState);
		// IT14.54: read an already-queued phase BEFORE making the next economic frame.
		// This turns a stuck 298/300 wood phase into an explicit continuity emergency.
		this.refreshPhase2QueueWatchdog(gameState, queues);
		const foodObservation = this.advanceFoodTracker(gameState, foodContext);
		const foodNetwork = this.foodClusterNetwork(gameState, foodContext);
		const territoryNaturalFood = this.territoryNaturalFoodMetrics(gameState, foodNetwork);
		// Military reaction happens before economy assignment. Mobilized citizen-soldiers are
		// then invisible to worker retargeting while they deposit, retreat, assemble and fight.
		const defenseState = this.coordinateExpertDefense(gameState, cc);
		this.coordinateCivilianSafety(gameState, cc);
		// IT14.73: combat ownership/launch authority runs before production. Any military
		// queued later this same turn can therefore be born already owned by the selected
		// Expert plan (or explicitly by the reserve if no plan exists).
		this.updateExpertCapState(gameState, queues);
		this.updateRushWood(gameState, doctrine, accessIndex);
		this.tryExpertOpportunity(gameState, cc);
		this.updateExpertCombatAuthority(gameState);

		// Compute the current production burn BEFORE assigning newly-created civilians.
		// New permanent jobs are based on how many food workers the active CC/barracks
		// actually need, not on "CC is still below its live target, so make another farmer".
		const preAssignmentFoodThroughput = this.foodThroughputMetrics(gameState, cc, foodNetwork);
		// IT14.91: forecast BEFORE assigning newly trained workers.  New workers react to
		// the map/economy that exists now rather than yesterday's fixed doctrine ratios.
		this.updateResourceForecast(gameState, cc, accessIndex, preAssignmentFoodThroughput);
		// IT15.8 safety is evaluated before normal job synchronization so a strategy
		// doctrine can never reassert ownership over a resource-continuity emergency.
		this.updateEconomicSafetyState(gameState, accessIndex);
		this.syncJobs(gameState, foodNetwork, preAssignmentFoodThroughput);
		const foodAlternative = this.alternativeFoodInfo(gameState, foodContext, foodObservation);
		this.applyPostWickerBerryPeel(gameState, foodObservation, foodAlternative);
		// IT15.1: economic food planning is own-territory only. Neutral food is not
		// appended to the working cluster graph; territorial expansion must claim it first.
		const allFoodClusters = foodNetwork.clusters;
		const woodsite = this.collectWoodsite(gameState, cc, accessIndex);
		const preWoodWorkers = this.economyWorkerMetrics(gameState);
		const woodContinuity = this.updateWoodContinuityWatchdog(gameState, preWoodWorkers, woodsite);
		this.updateEconomicSafetyState(gameState, accessIndex);
		this.updateWoodScarcityStrategy(gameState, woodsite, woodContinuity);
		this.applyWoodEmergencyLevel2(gameState, accessIndex, preWoodWorkers, woodContinuity.actual);
		this.applyEconomicSafetyLaborOverride(gameState, accessIndex);
		const workers = this.economyWorkerMetrics(gameState);
		this.resetPhaseWoodRecoveryPriority(gameState, queues);
		const woodServiceStorehouses = this.woodServiceStorehouseCount(gameState, accessIndex);
		const farmCapacity = this.farmCapacitySnapshot(gameState, accessIndex);
		this.lastFarmCapacitySnapshot = farmCapacity;
		const foodThroughput = this.foodThroughputMetrics(gameState, cc, foodNetwork);
		const fieldProfile = this.fieldGatherProfile(gameState);
		const foodInfrastructureDeficitSeconds = this.updateFoodInfrastructureDeficit(gameState, foodThroughput);
		const aiPending = countPendingCivilianTraining(gameState);
		const livePending = this.countLiveCivilianTraining(gameState);
		const pendingTraining = {
			"pendingCivilians": aiPending.pendingCivilians + livePending.pendingCivilians,
			"pendingBatches": aiPending.pendingBatches + livePending.pendingBatches
		};
		// IT14.57 count exact population cost for ALL AI-planned units. The old unit-count
		// approximation undercounted multi-pop siege and could still slip civilians over
		// the operating ceiling while a ram was waiting in the citizen-soldier queue.
		const queuedPopulation = Math.max(0, this.HQ.getAccountedPopulation(gameState) - gameState.getPopulation()) +
			this.expertQueuedPlanPopulation(gameState);
		const templeCandidates = [gameState.applyCiv("structures/{civ}/temple"), gameState.applyCiv("structures/{civ}/temple_vesta")];
		const templeBuildable = !!(this.HQ.canBuild && templeCandidates.some(type =>
			gameState.getTemplate(type) && this.HQ.canBuild(gameState, type)));
		const marketType = gameState.applyCiv("structures/{civ}/market");
		const marketBuildable = !!(this.HQ.canBuild && gameState.getTemplate(marketType) && this.HQ.canBuild(gameState, marketType));
		let phase3TownRequired = 0;
		if (typeof gameState.getPhaseEntityRequirements === "function" && typeof gameState.currentPhase === "function" && gameState.currentPhase() === 2)
		{
			for (const requirement of gameState.getPhaseEntityRequirements(3) || [])
				if (requirement && requirement.class === "Town")
					phase3TownRequired = Math.max(phase3TownRequired, Number(requirement.count) || 0);
		}
		// IT14.85: a real Town-class foundation OR a live Expert construction task already
		// belongs to the projected City prerequisite pipeline. Counting only completed
		// structures caused Temple + Market #2 to be queued together even though the Temple
		// was already being built. max(foundations, activeTasks) avoids double-counting the
		// same foundation while still seeing awaiting-foundation tasks.
		const builtTownCount = this.builtByClass(gameState, "Town").length;
		const foundationTownCount = this.foundationsByClass(gameState, "Town").length;
		let activeTownTasks = 0;
		for (const [kind, taskId] of Object.entries(this.activeTaskByKind || {}))
		{
			if (!taskId || !BUILDING_SPECS[kind])
				continue;
			let template;
			try { template = gameState.getTemplate(gameState.applyCiv(BUILDING_SPECS[kind].template)); }
			catch (e) { template = undefined; }
			if (template && template.hasClasses && template.hasClasses(["Town"]))
				++activeTownTasks;
		}
		const phase3TownCount = builtTownCount + Math.max(foundationTownCount, activeTownTasks);
		const observation = observePetra(gameState, {
			"HQ": this.HQ,
			"filters": filters,
			"time": gameState.ai.elapsedTime,
			"queuedPopulation": queuedPopulation,
			"training": pendingTraining,
			"housing": this.housingMetrics(gameState, cc),
			"food": {
				"primaryRatio": foodObservation.ratio,
				"primaryRemaining": foodObservation.remaining,
				"totalNaturalRemaining": foodNetwork.totalRemaining,
				"territoryNaturalDiscovered": territoryNaturalFood.discovered,
				"territoryNaturalRatio": territoryNaturalFood.ratio,
				"immediateFoodSlots": this.lastImmediateFoodSlots,
				"targetFoodWorkers": Math.max(7, workers.food + workers.farm),
				"naturalFoodWorkers": workers.food,
				"farmWorkers": workers.farm,
				"alternativeRemaining": foodAlternative.remaining,
				"alternativeClusters": foodAlternative.clusters.length,
				"alternativeCovered": foodAlternative.covered,
				"fieldCapacityKnown": farmCapacity.known,
				"supportedFieldSlots": farmCapacity.supportedFieldSlots,
				"openFieldSlots": farmCapacity.openFieldSlots,
				"maxSaturatedHubFields": farmCapacity.maxSaturatedHubFields || 0,
				...foodThroughput,
				"preferredFarmersPerField": fieldProfile.preferred,
				"fieldDiminishingReturns": fieldProfile.diminishing,
				"foodInfrastructureDeficitSeconds": foodInfrastructureDeficitSeconds
			},
			"woodsite": {
				...summarizeWoodTrees(woodsite.trees),
				"alternativeExistingWorksite": this.alternativeWoodWorksiteExists(gameState, accessIndex)
			},
			"workers": workers,
			"flags": {
				"templeBuildable": templeBuildable,
				"marketBuildable": marketBuildable,
				"phase3TownRequired": phase3TownRequired,
				"phase3TownCount": phase3TownCount,
				"phaseWoodCrisis": this.phaseWoodCrisis,
				"woodIncomeStalled": this.woodIncomeStalled,
				"woodServiceStorehouses": woodServiceStorehouses,
				"measuredWoodIncomeRate": woodContinuity.delivered.rate,
				"measuredWoodIncomeAvailable": woodContinuity.delivered.measured,
				"woodForecastStatus": this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood ? this.resourceForecast.resources.wood.status : "balanced",
				"woodForecastAccessible": this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood ? this.resourceForecast.resources.wood.accessible : 0,
				"woodForecastCoverage": this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood ? this.resourceForecast.resources.wood.coverageRatio : 1,
				"athensWoodScarcityForge": gameState.getPlayerCiv() === "athen" && this.resourceForecast && this.resourceForecast.resources && this.resourceForecast.resources.wood ? this.resourceForecast.resources.wood.status === "critical" : false,
				"forgeSecondUseful": this.secondForgeResearchUseful(gameState),
				"forgeThirdUseful": this.thirdForgeResearchUseful(gameState),
				"p3BoomDoctrine": this.isP3BoomDoctrine(gameState),
				"p1RushDoctrine": doctrine.id === "early_p1_rush" || doctrine.id === "late_p1_rush"
			}
		});
		// Housing and training follow the match cap. Attack-size scaling stays separate.
		const operatingPopulationCap = this.effectiveOperatingPopulationCap(gameState);
		observation.population.max = operatingPopulationCap;
		observation.population.limit = Math.min(Number(observation.population.limit) || operatingPopulationCap,
			observation.population.max);
		let frame = stepDecision(this.memory, observation, this.strategyPolicyOverrides(gameState));
		this.memory = frame.memory;
		this.lastDesiredFields = Number(frame && frame.derived && frame.derived.desiredFields) || 0;
		// IT14.74: the Town safety helper may add Fields only after combined usable natural
		// food reaches the <=25% transition. It cannot bypass the hard natural-food hold.
		frame = this.applyPhase2SafetyField(gameState, frame, farmCapacity, accessIndex);
		// IT14.77: restore the opening eco-tech contract before any optional Village
		// military/phase sweep. The Wicker -> Iron Axe routine existed, but the main
		// update path stopped CALLING it in P1; that is how Athens reached 13+ minutes
		// without its first wood-cutting upgrade. Its own dropsite/housing/availability
		// guards still decide exactly when the tech can be queued.
		if (gameState.currentPhase && gameState.currentPhase() === 1)
			this.researchExpertEcoTech(gameState, queues, allFoodClusters, cc);

		// IT14.66 Greek rush doctrines first get a chance to choose Hoplite Tradition as
		// their Village production package. If that branch commits, Athens suppresses the
		// competing Forge + Melee-I package and spends the 60s CC lock on cheaper/faster
		// hoplite mass instead.
		this.researchExpertHopliteTradition(gameState, queues, frame);
		// Athens can otherwise exploit its unique Village melee upgrade. Forge construction
		// is strategy-aware and the research lane reads the live technology cost.
		frame = this.applyAthenianP1ForgeInfrastructure(gameState, frame);
		this.researchExpertAthenianP1MeleeTech(gameState, queues);
		frame = this.applyGreekP1ForgeBeforeSecondBarracks(gameState, frame);
		// Once the mature P1 economy is ready, phase reservation outranks optional eco
		// research. During the opening this returns false, so Wicker/Axe still run before
		// the first house exactly as before. IT14.55 gives the first-tier mining pair its
		// own protected lane before the broad sweep, while still preserving the full P2 cost.
		this.researchExpertMiningEcoTech(gameState, queues, frame);
		this.researchExpertP1EcoSweep(gameState, queues);
		const phasePending = this.researchExpertPhase2(gameState, queues, frame);
		const phase3Pending = !phasePending && this.researchExpertP3Commitment(gameState, queues);
		// Athens-specific pressure valve: once the Forge exposes the intended zero-wood
		// slinger unlock, surplus food/stone can keep barracks productive through a wood dip.
		// This is intentionally independent of phasePending because it consumes no wood.
		this.researchExpertAthenianSlingerUnlock(gameState, queues);
		if (phasePending)
		{
			this.researchExpertP1EcoSweep(gameState, queues);
			if (gameState.currentPhase() >= 2)
				this.researchExpertP2MilitaryTech(gameState, queues, !!defenseState?.active);
		}
		if (!phasePending)
		{
			const doctrineNow = this.ensureStrategicDoctrine(gameState);
			const p3Boom = doctrineNow.id === "p3_boom_all_in";
			const currentPhase = gameState.currentPhase ? gameState.currentPhase() : 1;
			if (p3Boom)
			{
				// IT14.74 P3 Boom spends Village/early Town on economy. Once City research is
				// committed (or a real base threat appears), begin the military package so
				// Forge research overlaps the P2->P3 transition. In City, keep consuming all
				// relevant military tiers until none remain.
				const city = gameState.getPhaseName && gameState.getPhaseName(3);
				const cityTransition = currentPhase >= 3 || this.HQ.phasing === 3 ||
					(city && gameState.isResearching && gameState.isResearching(city)) ||
					(city && queues.majorTech && Array.isArray(queues.majorTech.plans) && queues.majorTech.plans.some(plan => plan && plan.type === city));
				let coreP2Eco = false;
				if (currentPhase >= 2 && !cityTransition)
				{
					// IT15.3: boom does not postpone the entire Forge tree until the City click.
					// Food/wood/mining eco research continues in its own buildings while Forges
					// consume military tiers in parallel. This is how the Expert economy bonus is
					// converted into a genuinely max-tech ~14 minute army instead of a late queue.
					coreP2Eco = this.researchExpertP2CoreEcoTech(gameState, queues);
					this.researchExpertMiningEcoTech(gameState, queues, frame);
					if (!coreP2Eco)
						this.researchExpertEcoTech(gameState, queues, allFoodClusters, cc);
					if (!phase3Pending || gameState.getPopulation() >= this.effectiveOperatingPopulationCap(gameState))
						this.researchExpertP2MilitaryTech(gameState, queues);
				}
				if (cityTransition || (defenseState && defenseState.active))
				{
					// IT14.85: military research has first claim during the P3 package, not an
					// exclusive monopoly on the research queue. If no relevant military tech can
					// be queued right now (already researching, building-gated, unavailable, etc.),
					// immediately spend otherwise-idle research capacity on useful eco upgrades.
					this.researchExpertP2MilitaryTech(gameState, queues);
					if (queues.minorTech && !queues.minorTech.hasQueuedUnits())
					{
						coreP2Eco = this.researchExpertP2CoreEcoTech(gameState, queues);
						this.researchExpertMiningEcoTech(gameState, queues, frame);
						if (!coreP2Eco)
							this.researchExpertEcoTech(gameState, queues, allFoodClusters, cc);
					}
				}
			}
			else if (!(defenseState && defenseState.active))
			{
				// IT15.8.14: economy is not a reward for finishing the attack package. The
				// first available Town food/wood technology is evaluated immediately, even
				// while an attack is assembling; Forge research continues in its own lane.
				const p2Push = this.expertP2PushInPreparation();
				let coreP2Eco = this.researchExpertP2CoreEcoTech(gameState, queues);
				const militaryBefore = this.expertObservedTechCount(gameState, this.expertObservedP2MilitaryTechs);
				if (p2Push && militaryBefore.queued < mergePolicy().expertP2MilitaryTechsBeforeEco)
					this.researchExpertP2MilitaryTech(gameState, queues);
				this.researchExpertMiningEcoTech(gameState, queues, frame);
				const hopliteTradition = this.researchExpertHopliteTradition(gameState, queues, frame);
				this.researchExpertP2MilitaryTech(gameState, queues);
				if (!hopliteTradition && !coreP2Eco)
					this.researchExpertEcoTech(gameState, queues, allFoodClusters, cc);
			}
			else if (currentPhase >= 2)
				this.researchExpertP2MilitaryTech(gameState, queues, true);
		}
		// IT14.88 optional Athens City doctrine. This queue is explicitly excluded from
		// the P3 max-tech launch gate, so a favorable tradeoff can research in parallel
		// without turning "FINISH" back into another technology wait.
		this.researchExpertAthenianIphicrateanReforms(gameState, queues);
		this.researchExpertSurplusEcoParallel(gameState, queues);
		this.researchAtProductionCap(gameState, queues);
		frame = this.filterFrameForOpeningTech(gameState, queues, allFoodClusters, frame);
		frame = this.applyPostWickerBranchConstruction(gameState, frame);
		frame = this.applySecondaryDepletionFieldTrigger(gameState, frame);
		frame = this.applyPreThirdFarmsteadCapacityRescan(gameState, frame, accessIndex);
		frame = this.applyCommittedFarmHubFields(gameState, frame);
		frame = this.applyPermanentFieldProgressWatchdog(gameState, frame, accessIndex, foodNetwork);
		// IT15.1: neutral food never preempts permanent Fields. A neutral food district
		// becomes an economic target only after territorial expansion claims it.
		frame = this.applyFutureFarmerFieldCrews(gameState, frame);
		frame = this.applyFarmHubRetryCooldown(gameState, frame);
		// IT15.8: economic survival outranks permanent-food expansion. If wood income has
		// collapsed while the food bank is already healthy, stop spending scarce wood on
		// new Fields/Farmsteads until the safety kernel restores a usable wood reserve.
		frame = this.applyEconomicSafetyFrame(gameState, frame);
		// IT14.91: proactively service a useful mixed wood/stone/metal corridor before
		// workers have already suffered several minutes of long haul. This is separate
		// from wood-district migration and never switches the primary forest by itself.
		frame = this.applyForecastStorehouseInfrastructure(gameState, frame, cc, accessIndex);
		// IT14.52: worker-observed service remains the reactive safety net.
		frame = this.applyResourceServiceConstruction(gameState, frame, accessIndex);
		const forcedFoodHub = (frame.actions || []).find(action => action && action.kind === "farmstead" && action.role === "farm_hub_deadlock");
		if (forcedFoodHub && gameState.ai.elapsedTime - this.lastFoodCapacityDeadlockDiag >= 8)
		{
			this.lastFoodCapacityDeadlockDiag = gameState.ai.elapsedTime;
			aiWarn("[EXPERT-FOOD-CAP] FORCE FARM HUB " + forcedFoodHub.reason +
				" pop=" + gameState.getPopulation() + " bank=" + Math.round(gameState.getResources().food) + "/" + Math.round(gameState.getResources().wood));
		}
		// IT14.63: map-aware hunt investment never buys a Stable by itself. After the
		// protected opening, rich hunt may add pursuit cavalry one at a time from the CC.
		frame = this.applyHuntingCavalryInfrastructure(gameState, frame, cc);
		// IT14.65: resource scarcity is now a strategic reason to take map control. Athens
		// uses the exact-placement Cleruchy; other civs may invoke Petra's existing new-base
		// planner only for this explicit P2+ scarcity response.
		frame = this.applyAthenianFrontierCleruchy(gameState, frame, cc, accessIndex, woodsite);
		this.applyScarcityBaseExpansion(gameState, queues, frame, cc, accessIndex, woodsite);
		frame = this.applyRecoveryMarketInfrastructure(gameState, frame);
		this.applyForecastBarter(gameState);
		// IT14.53: Athens may add one Gymnasium in Town and one Prytaneion in City,
		// but only from genuine surplus after the core timing infrastructure exists.
		frame = this.applyAthenianSpecialInfrastructure(gameState, frame);
		// IT14.69 City-State housing discipline: strongly consider Home Garden at house #12,
		// make it mandatory at #13, and stop ordinary house construction there.
		this.researchExpertHousingCapacityTech(gameState);
		frame = this.applyHousingCapacityHouseRule(gameState, frame);
		if (defenseState && defenseState.shouldBuildTower)
			frame = { ...frame, "actions": [...frame.actions, { "type": "BUILD", "kind": "tower", "role": "emergency_defense",
				"builderPool": ["wood", "citizenSoldierWood"] }] };
		const finishing = this.finishingState(gameState);
		const p2Kill = this.isP3BoomDoctrine(gameState) ? { active: false } : this.townKillSwitchContext(gameState);
		if (!this.isP3BoomDoctrine(gameState))
			this.cancelCityPhaseForTownKill(gameState, queues, p2Kill);
		// IT14.63: resolve the main timing attack before opening a second strategic
		// commitment. While a P2 all-in is nearly ready/on-field, defer the P3-support
		// Market and frontier Cleruchy. Once the opponent is actually broken, suppress
		// all optional expansion/special construction until the kill is secured.
		const majorAttackNow = this.expertMajorAttackNearLaunch(gameState);
		const scarcityNow = this.scarcityExpansionContext(gameState, frame, woodsite).active;
		const recoveryExpansion = scarcityNow && this.expertRecoveryExpansionCrisis(gameState);
		if ((majorAttackNow && gameState.currentPhase && gameState.currentPhase() === 2) || finishing.active || p2Kill.active)
		{
			const actions = (frame.actions || []).filter(action =>
			{
				if (!action) return false;
				if ((action.kind === "cleruchy" || action.role === "frontier_expansion") &&
				    ((finishing.active || p2Kill.active) && !recoveryExpansion || !scarcityNow))
					return false;
				if (action.kind === "market" && action.role !== "recovery_barter" &&
				    (finishing.active || p2Kill.active || action.role === "phase3_town_support"))
					return false;
				if ((finishing.active || p2Kill.active) && (action.kind === "gymnasium" || action.kind === "prytaneion" || action.kind === "temple"))
					return false;
				return true;
			});
			frame = { ...frame, actions };
		}
		const siegeContext = this.p3SiegeContext(gameState, finishing);
		const siegeStatus = this.expertBuildingSiegeStatus(gameState);
		const strategicPopulationReserve = this.setExpertProductionReserves(gameState, siegeContext, siegeStatus, finishing, defenseState);
		if (siegeContext.blockedTownSiege && gameState.ai.elapsedTime - this.lastFinishingDiag >= 15)
		{
			this.lastFinishingDiag = gameState.ai.elapsedTime;
			aiWarn("[EXPERT-SIEGE] town-rams-held enemy=" + siegeContext.targetPlayer +
				" enemyPop=" + siegeContext.enemyPopulation + " enemyCombat=" + siegeContext.enemyCombat +
				" escort=" + siegeContext.escortArmy + " reason=surviving-army-too-strong");
		}
		frame = this.planExpertArsenal(gameState, frame, siegeContext, siegeStatus);
		// IT15.8.42 final authority: controller-side helpers above may propose work after
		// the pure economy plan. Re-run arbitration immediately before execution.
		frame = this.applyFinalEconomicSpendingArbiter(gameState, frame);
		// IT15.8.3 opening order: after the opening food/wood dropsites, Barracks #1
		// must be physically placed before any second Farmstead or Storehouse.
		frame = this.applyFirstBarracksOpeningGate(gameState, frame);
		if (frame.training && frame.training.action === "TRAIN_CIVILIANS")
		{
			const batch = this.trainerResearching(cc) ? 0 : Math.min(frame.training.batch, this.operatingPopulationHeadroom(gameState));
			frame = { ...frame, training: batch > 0 ? { ...frame.training, batch } : { action: "WAIT" } };
		}
		this.setDecisionPriorities(gameState, frame);
		const prepared = this.prepareExecution(gameState, frame, cc, accessIndex, foodObservation);
		try
		{
			executeDecisionFrame(gameState, prepared.frame, prepared.execution, this.actionPorts(), { "playerId": PlayerID });
		}
		catch (e)
		{
			aiWarn("[EXPERT-DECISION] execution blocked: " + e);
		}
		// executeDecisionFrame has now placed the exact-position Storehouse plan into the
		// dropsites queue. If Town Phase itself is holding the missing wood, move ONLY that
		// Storehouse's cost out of majorTech so the new forest district can restore income.
		this.fundPhaseWoodRecoveryStorehouse(gameState, queues);
		// Finishing siege gets first claim on its reserved population and a dedicated
		// queue before ordinary infantry can refill the cap this turn.
		this.pruneOrdinaryTrainingForSiege(gameState, queues);
		this.trainExpertSiegeFinisher(gameState, queues, siegeContext);
		// Newly queued siege now counts as planned population. Avoid reserving it twice.
		if (siegeContext.active)
			this.expertStrategicPopulationReserve = Math.max(0, strategicPopulationReserve -
				Math.max(0, this.expertBuildingSiegeStatus(gameState).total - siegeStatus.total) *
				mergePolicy().expertSiegePopulationReserve);
		// IT14.98 production continuity: keep the CC's next civilian order buffered only up to
		// the live economy-conditioned target before military production claims the CC.
		this.resizeIdleBatches(gameState, queues);
		this.queueExpertCivilianContinuity(gameState, queues, cc);
		// Let a ready Gymnasium claim one real vacancy before the Barracks refill it.
		this.trainAthenianSpecialUnits(gameState, queues);
		// Champions already had first refusal. Do not strand empty population
		// for a Gymnasium that cannot use it this turn.
		this.expertChampionReserve = 0;
		this.trainExpertMilitary(gameState, queues, cc);
		if (!this.trainerResearching(cc))
			this.trainExpertHuntingCavalry(gameState, cc);
		this.trainExpertHealerDetachment(gameState, queues);
		this.fillIdleCombatTrainers(gameState, queues);
		this.resizeIdleBatches(gameState, queues);
		this.prioritizeIdleTrainers(gameState, queues);
		this.reportTrainerDelays(gameState, queues, cc);
		this.ensureConstructionOrders(gameState);
		// Let the normal allocator distribute the opening workers first (including one
		// civilian per berry bush).  The watchdog then handles only workers the allocator
		// did not touch; the per-turn guard prevents it from replacing fresh commands.
		this.workerOrdersTouchedThisTurn = new Set();
		this.updateWorkers(gameState, cc, foodNetwork, woodsite, accessIndex);
		this.enforceNoIdleEconomyWorkers(gameState, accessIndex, foodNetwork);
		this.applyOpeningBuildingPassThrough(gameState, cc, true);
		this.workerOrdersTouchedThisTurn = undefined;
		this.diagnose(gameState, frame, foodObservation, woodsite);
		return true;
	}

	actualWorkerOrders(gameState)
	{
		const out = { "food": 0, "farm": 0, "wood": 0, "stone": 0, "metal": 0, "chicken": 0, "builders": 0, "idle": 0, "returning": 0, "approaching": 0, "unproductive": 0, "scout": 0 };
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !this.isExpertEconomyEntity(ent))
				continue;
			if (ent.getMetadata(PlayerID, EXPERT_DEFENSE) !== undefined ||
			    !this.attackPlanAllowsEconomicWork(gameState, ent))
				continue;
			if (ent.isIdle && ent.isIdle())
				++out.idle;
			const taskId = ent.getMetadata(PlayerID, TASK_KEY);
			const foundationId = ent.getMetadata(PlayerID, "target-foundation");
			if (taskId !== undefined && Number.isFinite(Number(foundationId)) && hasLiveRepairOrder(ent, Number(foundationId)))
			{
				++out.builders;
				continue;
			}
			const job = ent.getMetadata(PlayerID, JOB_METADATA);
			const supplyId = ent.getMetadata(PlayerID, SUPPLY_ID);
			const state = ent.unitAIState ? String(ent.unitAIState() || "") : "";
			if (state.includes("RETURNRESOURCE") || state.includes("RETURNINGRESOURCE"))
			{
				++out.returning;
				continue;
			}
			if (Number.isFinite(Number(supplyId)) && (state.includes("GATHER.APPROACHING") || state.includes("GATHER.WALKING")))
			{
				++out.approaching;
				continue;
			}
			if (!Number.isFinite(Number(supplyId)) || !hasLiveGatherOrder(ent, Number(supplyId)))
			{
				if (job === "chicken" && Number.isFinite(Number(ent.getMetadata(PlayerID, "expertScoutIssuedAt"))))
					++out.scout;
				else
					++out.unproductive;
				continue;
			}
			const gatherType = ent.getMetadata(PlayerID, "gather-type");
			const target = gameState.getEntityById(Number(supplyId));
			const actualGeneric = this.resourceGenericForSupply(target) || gatherType;
			if (target && hasClass(target, "Field"))
				++out.farm;
			else if (job === "chicken" && actualGeneric === "food")
				++out.chicken;
			else if (actualGeneric === "food") ++out.food;
			else if (actualGeneric === "wood") ++out.wood;
			else if (actualGeneric === "stone") ++out.stone;
			else if (actualGeneric === "metal") ++out.metal;
			else ++out.unproductive;
		}
		return out;
	}

	diagnose(gameState, frame, food, woodsite)
	{
		if (gameState.ai.elapsedTime - this.lastDiag < 15)
			return;
		this.lastDiag = gameState.ai.elapsedTime;
		const workers = this.economyWorkerMetrics(gameState);
		const reserve = this.expertMilitaryReserveMetrics(gameState);
		const actual = this.actualWorkerOrders(gameState);
		const res = gameState.getResources();
		aiWarn("[EXPERT-IT15.8.31] t=" + Math.round(gameState.ai.elapsedTime) +
			" strat=" + (this.strategyDoctrine && this.strategyDoctrine.id || "-") +
			" stage=" + frame.stage.stage + " pop=" + gameState.getPopulation() + "/" + gameState.getPopulationLimit() +
			" opCap=" + this.effectiveOperatingPopulationCap(gameState) + "/" + gameState.getPopulationMax() +
			" res=" + Math.round(res.food) + "/" + Math.round(res.wood) + "/" + Math.round(res.stone) + "/" + Math.round(res.metal) +
			" desired f=" + workers.food + " farm=" + workers.farm + " w=" + workers.wood + " woodCiv=" + workers.woodCivilians + " overflow=" + workers.overflowWood + " b=" + workers.builders + " army=" + (workers.attackCommitted || 0) +
			" civ=" + reserve.civilians + " reserveMil=" + reserve.reserveMilitary + "/" + reserve.gatheringReserve + "g committedMil=" + reserve.committedMilitary +
			" actual f=" + actual.food + " farm=" + actual.farm + " w=" + actual.wood + " s=" + actual.stone + " m=" + actual.metal + " hunt=" + actual.chicken + " scout=" + actual.scout + " b=" + actual.builders + " walk=" + actual.approaching + " ret=" + actual.returning + " idle=" + actual.idle + " unprod=" + actual.unproductive +
			" built H=" + this.builtByClass(gameState, "House").length + " F=" + this.builtByClass(gameState, "Farmstead").length +
			" fld=" + this.builtByClass(gameState, "Field").length + " S=" + this.builtByClass(gameState, "Storehouse").length +
			" B=" + this.builtByClass(gameState, "Barracks").length +
			" G=" + this.builtByClass(gameState, "Forge").length +
			" T=" + this.builtByClass(gameState, "Temple").length +
			" foundations H=" + this.foundationsByClass(gameState, "House").length + " F=" + this.foundationsByClass(gameState, "Farmstead").length +
			" fld=" + this.foundationsByClass(gameState, "Field").length + " S=" + this.foundationsByClass(gameState, "Storehouse").length +
			" fruit=" + Math.round(100 * food.ratio) + "% altFruit=" + Math.round(frame.state.food.alternativeRemaining || 0) +
			" wood=" + Math.round(woodsite.localWoodAmount) + " woodStatus=" + frame.economy.derived.woodsiteStatus +
			" woodRate=" + (this.woodIncomeMeasured ? this.woodIncomeEMA.toFixed(1) + "M" : "NA") +
			" woodCrisis=" + (this.phaseWoodCrisis ? "phase:" + Math.round(this.phase2Shortfall.wood || 0) : this.woodIncomeStalled ? "stall" : "no") +
			" houseTrig=" + frame.economy.derived.houseTriggerFreePopulation + " farmPrebuild=" + frame.economy.derived.farmPrebuild +
			" wantFld=" + frame.economy.derived.desiredFields +
			" need2B=" + frame.economy.derived.requiredSecondFields + " bridge2B=" + Math.round(frame.economy.derived.secondBarracksBridgeSeconds || 0) + "s ready2B=" + frame.economy.derived.secondBarracksFoodReady +
			" foodSlots=" + Math.round(this.lastImmediateFoodSlots || 0) + " bal=" + (this.lastResourceBalance && this.lastResourceBalance.active ? this.lastResourceBalance.surplus + ">" + this.lastResourceBalance.target + "@" + Number(this.lastResourceBalance.ratio || 1).toFixed(1) : "off") +
			" fc=" + (this.resourceForecast && this.resourceForecast.rankedNeeds && this.resourceForecast.rankedNeeds[0] ?
				this.resourceForecast.rankedNeeds[0].type + ":" + this.resourceForecast.rankedNeeds[0].status : "-") +
			" fw=" + (this.lastFoodWoodFeedback && this.lastFoodWoodFeedback.mode || "opening") +
			(this.lastFoodWoodFeedback && Number.isFinite(this.lastFoodWoodFeedback.rateRatio) ? "@" + Math.min(99, this.lastFoodWoodFeedback.rateRatio).toFixed(2) : "") +
			" p2=" + (this.lastPhase2Decision && this.lastPhase2Decision.state || "waiting") +
			" def=" + (this.expertDefenseState && this.expertDefenseState.active ? this.expertDefenseState.stage + ":" +
				(this.expertDefenseState.assembled || 0) + "/" + (this.expertDefenseState.defenderCount || 0) +
				(this.expertDefenseState.outmatched ? ":out" : "") : "idle") +
			" foodRate=" + frame.state.food.naturalIncomeRate.toFixed(1) + "+" + frame.state.food.farmIncomeRate.toFixed(1) +
			" delivered=" + frame.state.food.measuredFoodIncomeRate.toFixed(1) + (frame.state.food.measuredFoodIncomeAvailable ? "M" : "A") +
			" natRemain=" + Math.round(frame.state.food.totalNaturalRemaining) +
			" natRatio=" + Math.round((Number(frame.state.food.territoryNaturalRatio) || 0) * 100) + "%" +
			" runway=" + Math.round(frame.state.food.naturalRunwaySeconds) + "s" +
			" burn=" + frame.state.food.ccFoodBurnRate.toFixed(1) + "/" + frame.state.food.oneBarracksFoodBurnRate.toFixed(1) + "/" + frame.state.food.twoBarracksFoodBurnRate.toFixed(1) +
			" fieldCap=" + frame.state.food.supportedFieldSlots + "/" + frame.state.food.openFieldSlots +
			" farmCrew=" + frame.state.food.preferredFarmersPerField + "@" + frame.state.food.fieldDiminishingReturns.toFixed(2) +
			" foodDef=" + Math.round(frame.state.food.foodInfrastructureDeficitSeconds) + "s" +
			" hubCap=" + (this.lastFarmCapacitySnapshot && this.lastFarmCapacitySnapshot.hubs ?
				this.lastFarmCapacitySnapshot.hubs.map(hub => hub.builtFieldCount + "+" + hub.slots.length +
					"(i" + (Number(hub.idealSlotCount) || 0) + "/x" + (Number(hub.exhaustiveSlotCount) || 0) +
					"/g" + (Number(hub.geometricPackingSlotCount) || 0) + ")").join(",") : "-"));
	}

	releaseAll(gameState, reason)
	{
		if (this.released)
			return;
		this.released = true;
		this.releaseReason = reason;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent || !ent.getMetadata || !ent.setMetadata)
				continue;
			if (ent.getMetadata(PlayerID, DEFAULT_OWNERSHIP_METADATA) !== true)
				continue;
			for (const key of ["expertOverflowUntil", "expertOverflowField", DEFAULT_OWNERSHIP_METADATA, JOB_METADATA, PENDING_JOB_METADATA, TASK_KEY, CIVILIAN_ORDINAL, WORKSITE_ID, FOOD_SITE, FOOD_SITE_CHANGED_AT, FOOD_PREVIOUS_SITE, SUPPLY_ID, EXPERT_DEFENSE, EXPERT_DEFENSE_ORDER_AT, EXPERT_DEFENSE_ORDER_STAGE, EXPERT_CIVILIAN_EVAC, EXPERT_CIVILIAN_DANGER_AT, EXPERT_WICKER_PEELED, EXPERT_WICKER_BRANCH, NATURAL_FOOD_LOCK, FOOD_HOME_FARMSTEAD, FOOD_HOME_PERMANENT, EXPERT_ADAPTIVE_FOOD, EXPERT_FALLBACK_LEASE_UNTIL, EXPERT_FALLBACK_LEASE_RESOURCE, EXPERT_STRATEGIC_MOVE_AT, "target-foundation", "expertOpeningTeleportUsed", "expertOpeningTeleportHolder", "expertOpeningTeleportTarget", "expertOpeningTeleportStartedAt", "expertOpeningTeleportUnloadAt", "expertWoundedReturnUntil", "expertWoundedFromPlan", "expertCombatRetreatUntil", "expertCombatRetreatReason", "expertRegroupUntil", "expertRamAttackPlan"])
				ent.setMetadata(PlayerID, key, undefined);
		}
		for (const name of Object.keys(this.HQ.Config.priorities || {}))
			if (gameState.ai.queues[name])
				gameState.ai.queueManager.changePriority(name, this.HQ.Config.priorities[name]);
		if (!this.HQ.firstBaseConfig && this.HQ.hasPotentialBase())
			this.HQ.configFirstBase(gameState);
		aiWarn("[EXPERT-IT15.8.31] manual Expert release at t=" + Math.round(gameState.ai.elapsedTime) + " reason=" + reason);
	}

	Serialize()
	{
		return {
			"controlUntil": this.controlUntil,
			"released": this.released,
			"releaseReason": this.releaseReason,
			"memory": this.memory,
			"civilianRoster": serializeCivilianRoster(this.civilianRoster),
			"foodTracker": { "ids": [...this.foodTracker.ids], "initialAmount": this.foodTracker.initialAmount },
			"foundationTracker": this.foundationTracker.serialize(),
			"initialWoodSelection": this.initialWoodSelection,
			"openingTeleportCount": this.openingTeleportCount,
			"openingGatherTeleportCount": this.openingGatherTeleportCount,
			"expertLaunchBlockDiagnostics": { ...this.expertLaunchBlockDiagnostics },
			"primaryWoodWorksite": this.primaryWoodWorksite,
			"openingStorehouseRecoveryCount": this.openingStorehouseRecoveryCount,
			"lastStorehouseCompletedAt": this.lastStorehouseCompletedAt,
			"activeTaskByKind": { ...this.activeTaskByKind },
			"activeTaskBuildIntent": { ...this.activeTaskBuildIntent },
			"placementFailureCounts": { ...this.placementFailureCounts },
			"activeFieldTasks": [...this.activeFieldTasks],
			"pendingFieldPositions": { ...this.pendingFieldPositions },
			"pendingFieldAngles": { ...this.pendingFieldAngles },
			"pendingFarmsteadPositions": { ...this.pendingFarmsteadPositions },
			"failedFieldPositions": (this.failedFieldPositions || []).map(item => ({ ...item, position: Array.isArray(item.position) ? [...item.position] : item.position })),
			"taskCounters": { ...this.taskCounters },
			"taskStartedAt": { ...this.taskStartedAt },
			"pendingWoodSelectionByTask": { ...this.pendingWoodSelectionByTask },
			"pendingFoodSelectionByTask": { ...this.pendingFoodSelectionByTask },
			"readyNextFoodCluster": this.readyNextFoodCluster,
			"activeNaturalExpansionCluster": this.activeNaturalExpansionCluster,
			"openingChickenIds": [...this.openingChickenIds],
			"openingChickensCaptured": this.openingChickensCaptured,
			"openingChickenPhaseComplete": this.openingChickenPhaseComplete,
			"fieldPlacementFailures": { ...this.fieldPlacementFailures },
			"farmsteadPlacementFailures": this.farmsteadPlacementFailures,
			"firstCCSoldierBatchQueued": this.firstCCSoldierBatchQueued,
			"secondCCEmergencyBatchQueued": this.secondCCEmergencyBatchQueued,
			"firstBarracksSoldierBatchQueued": this.firstBarracksSoldierBatchQueued,
			"foodIncomeSample": this.foodIncomeSample,
			"foodIncomeEMA": this.foodIncomeEMA,
			"foodIncomeMeasured": this.foodIncomeMeasured,
			"foodInfrastructureDeficitSince": this.foodInfrastructureDeficitSince,
			"woodIncomeSample": this.woodIncomeSample,
			"woodIncomeEMA": this.woodIncomeEMA,
			"woodIncomeMeasured": this.woodIncomeMeasured,
			"woodLastDeliveryAt": this.woodLastDeliveryAt,
			"woodIncomeStalled": this.woodIncomeStalled,
			"woodZeroActiveSince": this.woodZeroActiveSince,
			"woodZeroActiveSeconds": this.woodZeroActiveSeconds,
			"lastWoodEmergencyLevel2At": this.lastWoodEmergencyLevel2At,
			"phaseWoodCrisis": this.phaseWoodCrisis,
			"phase2QueuedAt": this.phase2QueuedAt,
			"phase2Shortfall": { ...this.phase2Shortfall },
			"phase2FiveFieldDeadlockSince": this.phase2FiveFieldDeadlockSince,
			"lastResourceRebalanceTime": this.lastResourceRebalanceTime,
			"lastFoodPressureRebalanceTime": this.lastFoodPressureRebalanceTime,
			"lastFoodWoodFeedback": this.lastFoodWoodFeedback,
			"resourceFlowSample": this.resourceFlowSample,
			"resourceFlowIncomeEMA": { ...this.resourceFlowIncomeEMA },
			"resourceFlowSpendEMA": { ...this.resourceFlowSpendEMA },
			"resourceFlowMeasured": this.resourceFlowMeasured,
			"lastResourceForecastDiag": this.lastResourceForecastDiag,
			"lastForecastBarterAt": this.lastForecastBarterAt,
			"lastForecastStorehouseAt": this.lastForecastStorehouseAt,
			"lastForecastNaturalFoodAt": this.lastForecastNaturalFoodAt,
			"lastPhase2Decision": this.lastPhase2Decision,
			"woodMigrationWindowStart": this.woodMigrationWindowStart,
			"woodMigrationsThisWindow": this.woodMigrationsThisWindow,
			"expertFullSince": this.expertFullSince,
			"expertDefenseState": { ...this.expertDefenseState },
			"expertCounterWindow": this.expertCounterWindow,
			"nextExpertOpportunity": this.nextExpertOpportunity,
			"lastEmergencyTowerTime": this.lastEmergencyTowerTime,
			"emergencyTowerCount": this.emergencyTowerCount,
			"postWickerBerryPeelDone": this.postWickerBerryPeelDone,
			"postWickerBranchCluster": this.postWickerBranchCluster,
			"postWickerBranchWorkerIds": [...this.postWickerBranchWorkerIds],
			"postWickerBranchFarmsteadPending": this.postWickerBranchFarmsteadPending,
			"postWickerBranchFarmsteadStartedAt": this.postWickerBranchFarmsteadStartedAt,
			"lastHuntingCavalryDiag": this.lastHuntingCavalryDiag,
			"lastP1CCSoldierQueueAt": this.lastP1CCSoldierQueueAt,
			"lastCleruchyDiag": this.lastCleruchyDiag,
			"lastCleruchyCompletedAt": this.lastCleruchyCompletedAt,
			"failedCleruchyAnchors": (this.failedCleruchyAnchors || []).map(item => ({ ...item, position: Array.isArray(item.position) ? [...item.position] : item.position })),
			"lastScarcityExpansionAttempt": this.lastScarcityExpansionAttempt,
			"secondaryNaturalDepletionFieldPending": this.secondaryNaturalDepletionFieldPending,
			"naturalFoodDiscoveredAmounts": { ...this.naturalFoodDiscoveredAmounts },
			"lastTerritoryNaturalFoodRatio": this.lastTerritoryNaturalFoodRatio,
			"trainerIdleSince": { ...this.trainerIdleSince },
			"athensP2TrainingCursor": this.athensP2TrainingCursor,
			"lastStrategicMetalRebalanceTime": this.lastStrategicMetalRebalanceTime,
			"resourceRoundTripBySupply": { ...this.resourceRoundTripBySupply },
			"lastResourceServiceBuildTime": this.lastResourceServiceBuildTime,
			"lastFoodCapacityDeadlockDiag": this.lastFoodCapacityDeadlockDiag,
			"lastFieldPipeline": this.lastFieldPipeline,
			"lastFieldPipelineProgressAt": this.lastFieldPipelineProgressAt,
			"lastFieldWatchdogDiag": this.lastFieldWatchdogDiag,
			"lastFarmThirdHubRepackAt": this.lastFarmThirdHubRepackAt,
			"committedFarmHubFields": this.committedFarmHubFields ? { ...this.committedFarmHubFields } : undefined,
			"lastWoodDriftHoldDiag": this.lastWoodDriftHoldDiag,
			"lastAthenianSlingerDiag": this.lastAthenianSlingerDiag,
			"lastAthenianP1ForgeDiag": this.lastAthenianP1ForgeDiag,
			"lastAthenianP1MeleeDiag": this.lastAthenianP1MeleeDiag,
			"expertPrimaryEcoTech": this.expertPrimaryEcoTech,
			"expertPrimaryEcoTechQueuedAt": this.expertPrimaryEcoTechQueuedAt,
			"placementFailureAt": { ...this.placementFailureAt },
			"expertObservedP2MilitaryTechs": { ...this.expertObservedP2MilitaryTechs },
			"expertObservedCoreEcoTechs": { ...this.expertObservedCoreEcoTechs },
			"strategyDoctrine": this.strategyDoctrine ? { "id": this.strategyDoctrine.id } : undefined,
			"civilianGrowthCeilingReached": this.civilianGrowthCeilingReached,
			"lastMatureCivilianFoodTarget": this.lastMatureCivilianFoodTarget,
			"lastMatureCivilianDiag": this.lastMatureCivilianDiag,
			"strategyWoodPivot": this.strategyWoodPivot,
			"rushWood": this.rushWood ? { ...this.rushWood, ids: [...this.rushWood.ids] } : undefined,
			"strategyPivotedFrom": this.strategyPivotedFrom,
			"strategyP2TransitionLogged": this.strategyP2TransitionLogged,
			"lastNeutralFoodAnnexDiag": this.lastNeutralFoodAnnexDiag,
			"lastRallyDiag": this.lastRallyDiag
		};
	}

	Deserialize(gameState, data)
	{
		if (!data)
			return;
		this.controlUntil = Number.isFinite(data.controlUntil) ? data.controlUntil : CONTROL_UNTIL;
		this.released = !!data.released;
		this.releaseReason = data.releaseReason;
		this.memory = createMemory(data.memory || {});
		this.civilianRoster = deserializeCivilianRoster(data.civilianRoster || {});
		this.foodTracker = new PrimaryFoodClusterTracker(data.foodTracker || {});
		this.foundationTracker = FoundationTracker.deserialize(data.foundationTracker || {});
		this.initialWoodSelection = data.initialWoodSelection;
		this.openingTeleportCount = Math.max(0, Number(data.openingTeleportCount) || 0);
		this.openingGatherTeleportCount = Math.max(0, Number(data.openingGatherTeleportCount) || 0);
		this.expertLaunchBlockDiagnostics = { ...(data.expertLaunchBlockDiagnostics || {}) };
		this.primaryWoodWorksite = data.primaryWoodWorksite;
		this.openingStorehouseRecoveryCount = Math.max(0, Number(data.openingStorehouseRecoveryCount) || 0);
		this.lastStorehouseCompletedAt = Number.isFinite(Number(data.lastStorehouseCompletedAt)) ? Number(data.lastStorehouseCompletedAt) : -99999;
		this.activeTaskByKind = { ...(data.activeTaskByKind || {}) };
		this.activeTaskBuildIntent = { ...(data.activeTaskBuildIntent || {}) };
		this.placementFailureCounts = { ...(data.placementFailureCounts || {}) };
		this.activeFieldTasks = Array.isArray(data.activeFieldTasks) ? [...data.activeFieldTasks] : [];
		this.pendingFieldPositions = { ...(data.pendingFieldPositions || {}) };
		this.pendingFieldAngles = { ...(data.pendingFieldAngles || {}) };
		this.pendingFarmsteadPositions = { ...(data.pendingFarmsteadPositions || {}) };
		this.failedFieldPositions = Array.isArray(data.failedFieldPositions) ? data.failedFieldPositions.map(item => ({ ...item, position: Array.isArray(item.position) ? [...item.position] : item.position })) : [];
		this.taskCounters = { ...(data.taskCounters || {}) };
		this.taskStartedAt = { ...(data.taskStartedAt || {}) };
		this.pendingWoodSelectionByTask = { ...(data.pendingWoodSelectionByTask || {}) };
		this.pendingFoodSelectionByTask = { ...(data.pendingFoodSelectionByTask || {}) };
		this.readyNextFoodCluster = data.readyNextFoodCluster;
		this.activeNaturalExpansionCluster = data.activeNaturalExpansionCluster;
		this.openingChickenIds = Array.isArray(data.openingChickenIds) ? [...data.openingChickenIds] : [];
		this.openingChickensCaptured = !!data.openingChickensCaptured;
		this.openingChickenPhaseComplete = !!data.openingChickenPhaseComplete;
		this.fieldPlacementFailures = { ...(data.fieldPlacementFailures || {}) };
		this.farmsteadPlacementFailures = Number(data.farmsteadPlacementFailures) || 0;
		this.firstCCSoldierBatchQueued = !!data.firstCCSoldierBatchQueued;
		this.secondCCEmergencyBatchQueued = !!data.secondCCEmergencyBatchQueued;
		this.firstBarracksSoldierBatchQueued = !!data.firstBarracksSoldierBatchQueued;
		this.foodIncomeSample = data.foodIncomeSample;
		this.foodIncomeEMA = Number(data.foodIncomeEMA) || 0;
		this.foodIncomeMeasured = !!data.foodIncomeMeasured;
		this.foodInfrastructureDeficitSince = Number.isFinite(data.foodInfrastructureDeficitSince) ? data.foodInfrastructureDeficitSince : -99999;
		this.woodIncomeSample = data.woodIncomeSample;
		this.woodIncomeEMA = Number(data.woodIncomeEMA) || 0;
		this.woodIncomeMeasured = !!data.woodIncomeMeasured;
		this.woodLastDeliveryAt = Number.isFinite(data.woodLastDeliveryAt) ? data.woodLastDeliveryAt : -99999;
		this.woodIncomeStalled = !!data.woodIncomeStalled;
		this.woodZeroActiveSince = Number.isFinite(data.woodZeroActiveSince) ? data.woodZeroActiveSince : -99999;
		this.woodZeroActiveSeconds = Number(data.woodZeroActiveSeconds) || 0;
		this.lastWoodEmergencyLevel2At = Number.isFinite(data.lastWoodEmergencyLevel2At) ? data.lastWoodEmergencyLevel2At : -99999;
		this.phaseWoodCrisis = !!data.phaseWoodCrisis;
		this.phase2QueuedAt = Number.isFinite(data.phase2QueuedAt) ? data.phase2QueuedAt : -99999;
		this.phase2Shortfall = { food: 0, wood: 0, stone: 0, metal: 0, ...(data.phase2Shortfall || {}) };
		this.phase2FiveFieldDeadlockSince = Number.isFinite(data.phase2FiveFieldDeadlockSince) ? data.phase2FiveFieldDeadlockSince : -99999;
		this.lastPhaseStallDiag = -99999;
		this.lastWoodStallDiag = -99999;
		this.lastResourceRebalanceTime = Number.isFinite(data.lastResourceRebalanceTime) ? data.lastResourceRebalanceTime : -99999;
		this.lastFoodPressureRebalanceTime = Number.isFinite(data.lastFoodPressureRebalanceTime) ? data.lastFoodPressureRebalanceTime : -99999;
		this.lastFoodWoodFeedback = data.lastFoodWoodFeedback || { "mode": "load" };
		this.resourceFlowSample = data.resourceFlowSample;
		this.resourceFlowIncomeEMA = { food: 0, wood: 0, stone: 0, metal: 0, ...(data.resourceFlowIncomeEMA || {}) };
		this.resourceFlowSpendEMA = { food: 0, wood: 0, stone: 0, metal: 0, ...(data.resourceFlowSpendEMA || {}) };
		this.resourceFlowMeasured = !!data.resourceFlowMeasured;
		this.resourceForecast = undefined;
		this.lastResourceForecastDiag = Number.isFinite(data.lastResourceForecastDiag) ? data.lastResourceForecastDiag : -99999;
		this.lastForecastBarterAt = Number.isFinite(data.lastForecastBarterAt) ? data.lastForecastBarterAt : -99999;
		this.lastForecastStorehouseAt = Number.isFinite(data.lastForecastStorehouseAt) ? data.lastForecastStorehouseAt : -99999;
		this.lastForecastNaturalFoodAt = Number.isFinite(data.lastForecastNaturalFoodAt) ? data.lastForecastNaturalFoodAt : -99999;
		this.lastPhase2Decision = data.lastPhase2Decision || { "state": "waiting", "reason": "load" };
		this.woodMigrationWindowStart = Number.isFinite(data.woodMigrationWindowStart) ? data.woodMigrationWindowStart : -99999;
		this.woodMigrationsThisWindow = Number(data.woodMigrationsThisWindow) || 0;
		this.expertFullSince = data.expertFullSince;
		this.expertCounterWindow = data.expertCounterWindow;
		this.nextExpertOpportunity = data.nextExpertOpportunity;
		this.expertDefenseState = data.expertDefenseState ? { ...data.expertDefenseState } : { "active": false, "stage": "idle", "startedAt": -99999, "lastSeen": -99999 };
		this.lastEmergencyTowerTime = Number.isFinite(data.lastEmergencyTowerTime) ? data.lastEmergencyTowerTime : -99999;
		this.emergencyTowerCount = Number(data.emergencyTowerCount) || 0;
		this.postWickerBerryPeelDone = !!data.postWickerBerryPeelDone;
		this.postWickerBranchCluster = data.postWickerBranchCluster;
		this.postWickerBranchWorkerIds = Array.isArray(data.postWickerBranchWorkerIds) ? data.postWickerBranchWorkerIds.map(Number).filter(Number.isFinite) : [];
		this.postWickerBranchFarmsteadPending = !!data.postWickerBranchFarmsteadPending;
		this.postWickerBranchFarmsteadStartedAt = Number.isFinite(data.postWickerBranchFarmsteadStartedAt) ? data.postWickerBranchFarmsteadStartedAt : -99999;
		this.lastHuntingCavalryDiag = Number.isFinite(data.lastHuntingCavalryDiag) ? data.lastHuntingCavalryDiag : -99999;
		this.lastP1CCSoldierQueueAt = Number.isFinite(data.lastP1CCSoldierQueueAt) ? data.lastP1CCSoldierQueueAt : -99999;
		this.lastCleruchyDiag = Number.isFinite(data.lastCleruchyDiag) ? data.lastCleruchyDiag : -99999;
		this.lastCleruchyCompletedAt = Number.isFinite(data.lastCleruchyCompletedAt) ? data.lastCleruchyCompletedAt : -99999;
		this.failedCleruchyAnchors = Array.isArray(data.failedCleruchyAnchors) ?
			data.failedCleruchyAnchors.map(item => ({ ...item, position: Array.isArray(item.position) ? [...item.position] : item.position })) : [];
		this.lastScarcityExpansionAttempt = Number.isFinite(data.lastScarcityExpansionAttempt) ? data.lastScarcityExpansionAttempt : -99999;
		this.expertStrategicPopulationReserve = 0;
		this.expertChampionReserve = 0;
		this.secondaryNaturalDepletionFieldPending = !!data.secondaryNaturalDepletionFieldPending;
		this.naturalFoodDiscoveredAmounts = { ...(data.naturalFoodDiscoveredAmounts || {}) };
		this.lastTerritoryNaturalFoodRatio = Number.isFinite(data.lastTerritoryNaturalFoodRatio) ? data.lastTerritoryNaturalFoodRatio : 1;
		this.trainerIdleSince = { ...(data.trainerIdleSince || {}) };
		this.athensP2TrainingCursor = Math.max(0, Math.min(2, Number(data.athensP2TrainingCursor) || 0));
		this.lastStrategicMetalRebalanceTime = Number.isFinite(data.lastStrategicMetalRebalanceTime) ? data.lastStrategicMetalRebalanceTime : -99999;
		this.resourceRoundTripBySupply = { ...(data.resourceRoundTripBySupply || {}) };
		this.lastResourceServiceBuildTime = Number.isFinite(data.lastResourceServiceBuildTime) ? data.lastResourceServiceBuildTime : -99999;
		this.lastFoodCapacityDeadlockDiag = Number.isFinite(data.lastFoodCapacityDeadlockDiag) ? data.lastFoodCapacityDeadlockDiag : -99999;
		this.lastFieldPipeline = Math.max(0, Number(data.lastFieldPipeline) || 0);
		this.lastFieldPipelineProgressAt = Number.isFinite(data.lastFieldPipelineProgressAt) ? data.lastFieldPipelineProgressAt : -99999;
		this.lastFieldWatchdogDiag = Number.isFinite(data.lastFieldWatchdogDiag) ? data.lastFieldWatchdogDiag : -99999;
		this.lastFarmThirdHubRepackAt = Number.isFinite(data.lastFarmThirdHubRepackAt) ? data.lastFarmThirdHubRepackAt : -99999;
		this.committedFarmHubFields = data.committedFarmHubFields ? { ...data.committedFarmHubFields } : undefined;
		this.lastWoodDriftHoldDiag = Number.isFinite(data.lastWoodDriftHoldDiag) ? data.lastWoodDriftHoldDiag : -99999;
		this.lastAthenianSlingerDiag = Number.isFinite(data.lastAthenianSlingerDiag) ? data.lastAthenianSlingerDiag : -99999;
		this.lastAthenianP1ForgeDiag = Number.isFinite(data.lastAthenianP1ForgeDiag) ? data.lastAthenianP1ForgeDiag : -99999;
		this.lastAthenianP1MeleeDiag = Number.isFinite(data.lastAthenianP1MeleeDiag) ? data.lastAthenianP1MeleeDiag : -99999;
		this.expertPrimaryEcoTech = data.expertPrimaryEcoTech;
		this.expertPrimaryEcoTechQueuedAt = Number.isFinite(data.expertPrimaryEcoTechQueuedAt) ? data.expertPrimaryEcoTechQueuedAt : -99999;
		this.placementFailureAt = { ...(data.placementFailureAt || {}) };
		this.expertObservedP2MilitaryTechs = { ...(data.expertObservedP2MilitaryTechs || {}) };
		this.expertObservedCoreEcoTechs = { ...(data.expertObservedCoreEcoTechs || {}) };
		this.strategyDoctrine = data.strategyDoctrine && data.strategyDoctrine.id ? doctrineById(data.strategyDoctrine.id) : undefined;
		this.civilianGrowthCeilingReached = !!data.civilianGrowthCeilingReached;
		this.lastMatureCivilianFoodTarget = Number.isFinite(data.lastMatureCivilianFoodTarget) ? data.lastMatureCivilianFoodTarget : -1;
		this.lastMatureCivilianDiag = Number.isFinite(data.lastMatureCivilianDiag) ? data.lastMatureCivilianDiag : -99999;
		this.strategyWoodPivot = !!data.strategyWoodPivot;
		this.rushWood = data.rushWood ? { ...data.rushWood, ids: [...data.rushWood.ids] } : undefined;
		this.strategyPivotedFrom = data.strategyPivotedFrom;
		this.strategyLogged = !!this.strategyDoctrine;
		this.strategyP2TransitionLogged = !!data.strategyP2TransitionLogged;
		this.lastNeutralFoodAnnexDiag = Number.isFinite(data.lastNeutralFoodAnnexDiag) ? data.lastNeutralFoodAnnexDiag : -99999;
		this.lastRallyDiag = Number.isFinite(data.lastRallyDiag) ? data.lastRallyDiag : -99999;
		this.lastUpdateTurn = -1;
	}
}
