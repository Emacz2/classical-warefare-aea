import { EntityCollection } from "simulation/ai/common-api/entitycollection.js";
import * as filters from "simulation/ai/common-api/filters.js";
import { SquareVectorDistance, VectorDistance, aiWarn } from "simulation/ai/common-api/utils.js";
import { Config } from "simulation/ai/petra/config.js";
import * as difficulty from "simulation/ai/petra/difficultyLevel.js";
import { allowCapture, dumpEntity, getHolder, getLandAccess, isSiegeUnit, returnResources } from
	"simulation/ai/petra/entityExtend.js";
import { mergePolicy } from "simulation/ai/petra/expertDecision/policy.js";
import { TrainingPlan } from "simulation/ai/petra/queueplanTraining.js";
import { Worker } from "simulation/ai/petra/worker.js";

const EXPERT_COMBAT_COMMAND_OWNER = "expertCombatCommandOwner";
const EXPERT_COMBAT_COMMAND_UNTIL = "expertCombatCommandUntil";

function hasActiveExpertCombatCommand(ent, now)
{
	return !!(ent && ent.getMetadata && ent.getMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER) &&
		Number(ent.getMetadata(PlayerID, EXPERT_COMBAT_COMMAND_UNTIL)) > now);
}

function ownExpertCombatCommand(ent, owner, now, seconds = 6)
{
	if (!ent || !ent.setMetadata)
		return;
	ent.setMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER, owner);
	ent.setMetadata(PlayerID, EXPERT_COMBAT_COMMAND_UNTIL, now + seconds);
}

// IT14.62: Expert distinguishes true mechanical building wreckers from the broad
// Siege class. Human/Infantry units carrying a special weapon are combat troops, not
// rams/catapults for attack planning purposes.
function isExpertBuildingSiegeEntity(ent)
{
	if (!ent || !ent.hasClass || !ent.hasClass("Siege") || ent.hasClass("SiegeTower"))
		return false;
	if (ent.hasClass("Ram"))
		return true;
	return !ent.hasClass("Human") && !ent.hasClass("Infantry") &&
		!ent.hasClass("Cavalry") && !ent.hasClass("Organic");
}

/**
 * This is an attack plan:
 * It deals with everything in an attack, from picking a target to picking a path to it
 * To making sure units are built, and pushing elements to the queue manager otherwise
 * It also handles the actual attack, though much work is needed on that.
 */
export function AttackPlan(gameState, config, uniqueID, type = AttackPlan.TYPE_DEFAULT, data)
{
	this.Config = config;
	this.name = uniqueID;
	this.type = type;
	this.state = AttackPlan.STATE_UNEXECUTED;
	this.forced = false;  // true when this attacked has been forced to help an ally

	// IT14.73 authority cutover.  On Expert, an authority-owned AttackPlan is only an
	// executor.  It may regroup/path/move units, but it may not recruit, train or cross
	// the launch boundary unless ExpertDecisionController explicitly authorizes it.
	this.expertAuthorityOwned = !!(data && data.expertAuthorityOwned);
	this.expertAuthorityState = this.expertAuthorityOwned ? "ASSEMBLING" : undefined;
	this.expertLaunchAuthorized = false;
	this.expertLaunchReason = undefined;

	if (data && data.target)
	{
		this.target = data.target;
		this.targetPos = this.target.position();
		this.targetPlayer = this.target.owner();
	}
	else
	{
		this.target = undefined;
		this.targetPos = undefined;
		this.targetPlayer = undefined;
	}

	this.uniqueTargetId = data && data.uniqueTargetId || undefined;

	// get a starting rallyPoint ... will be improved later
	let rallyPoint;
	let rallyAccess;
	const allAccesses = {};
	for (const base of gameState.ai.HQ.baseManagers())
	{
		if (!base.anchor || !base.anchor.position())
			continue;
		const access = getLandAccess(gameState, base.anchor);
		if (!rallyPoint)
		{
			rallyPoint = base.anchor.position();
			rallyAccess = access;
		}
		if (!allAccesses[access])
			allAccesses[access] = base.anchor.position();
	}
	if (!rallyPoint)	// no base ?  take the position of any of our entities
	{
		for (const ent of gameState.getOwnEntities().values())
		{
			if (!ent.position())
				continue;
			const access = getLandAccess(gameState, ent);
			rallyPoint = ent.position();
			rallyAccess = access;
			allAccesses[access] = rallyPoint;
			break;
		}
		if (!rallyPoint)
		{
			this.failed = true;
			return false;
		}
	}
	this.rallyPoint = rallyPoint;
	this.overseas = 0;
	if (gameState.ai.HQ.navalMap)
	{
		for (const structure of gameState.getEnemyStructures().values())
		{
			if (this.target && structure.id() != this.target.id())
				continue;
			if (!structure.position())
				continue;
			const access = getLandAccess(gameState, structure);
			if (access in allAccesses)
			{
				this.overseas = 0;
				this.rallyPoint = allAccesses[access];
				break;
			}
			else if (!this.overseas)
			{
				const sea = gameState.ai.HQ.getSeaBetweenIndices(gameState, rallyAccess, access);
				if (!sea)
				{
					if (this.target)
					{
						aiWarn("Petra: " + this.type + " " + this.name + " has an inaccessible target " +
						          this.target.templateName() + " indices " + rallyAccess + " " + access);
						this.failed = true;
						return false;
					}
					continue;
				}
				this.overseas = sea;
				gameState.ai.HQ.navalManager.setMinimalTransportShips(gameState, sea, 1);
			}
		}
	}
	this.paused = false;
	this.maxCompletingTime = 0;

	// priority of the queues we'll create.
	let priority;

	// unitStat priority is relative. If all are 0, the only relevant criteria is "currentsize/targetsize".
	// if not, this is a "bonus". The higher the priority, the faster this unit will get built.
	// Should really be clamped to [0.1-1.5] (assuming 1 is default/the norm)
	// Eg: if all are priority 1, and the siege is 0.5, the siege units will get built
	// only once every other category is at least 50% of its target size.
	// note: siege build order is currently added by the military manager if a fortress is there.
	this.unitStat = {};

	// neededShips is the minimal number of ships which should be available for transport
	if (type === AttackPlan.TYPE_RUSH)
	{
		priority = 250;
		this.unitStat.Infantry = { "priority": 1, "minSize": 10, "targetSize": 20, "batchSize": 2, "classes": ["Infantry"],
			"interests": [["strength", 1], ["costsResource", 0.5, "stone"], ["costsResource", 0.6, "metal"]] };
		this.unitStat.FastMoving = { "priority": 1, "minSize": 2, "targetSize": 4, "batchSize": 2, "classes": ["FastMoving+CitizenSoldier"],
			"interests": [["strength", 1]] };
		if (data && data.targetSize)
			this.unitStat.Infantry.targetSize = data.targetSize;
		this.neededShips = 1;
	}
	else if (type === AttackPlan.TYPE_RAID)
	{
		priority = 150;
		this.unitStat.FastMoving = { "priority": 1, "minSize": 3, "targetSize": 4, "batchSize": 2, "classes": ["FastMoving+CitizenSoldier"],
			"interests": [ ["strength", 1] ] };
		this.neededShips = 1;
	}
	else if (type === AttackPlan.TYPE_HUGE_ATTACK)
	{
		priority = 90;
		// basically we want a mix of citizen soldiers so our barracks have a purpose, and champion units.
		this.unitStat.RangedInfantry = { "priority": 0.7, "minSize": 5, "targetSize": 20, "batchSize": 5, "classes": ["Infantry+Ranged+CitizenSoldier"],
			"interests": [["strength", 3]] };
		this.unitStat.MeleeInfantry = { "priority": 0.7, "minSize": 5, "targetSize": 20, "batchSize": 5, "classes": ["Infantry+Melee+CitizenSoldier"],
			"interests": [["strength", 3]] };
		this.unitStat.ChampRangedInfantry = { "priority": 1, "minSize": 3, "targetSize": 18, "batchSize": 3, "classes": ["Infantry+Ranged+Champion"],
			"interests": [["strength", 3]] };
		this.unitStat.ChampMeleeInfantry = { "priority": 1, "minSize": 3, "targetSize": 18, "batchSize": 3, "classes": ["Infantry+Melee+Champion"],
			"interests": [["strength", 3]] };
		this.unitStat.RangedFastMoving = { "priority": 0.7, "minSize": 4, "targetSize": 20, "batchSize": 4, "classes": ["FastMoving+Ranged+CitizenSoldier"],
			"interests": [["strength", 2]] };
		this.unitStat.MeleeFastMoving = { "priority": 0.7, "minSize": 4, "targetSize": 20, "batchSize": 4, "classes": ["FastMoving+Melee+CitizenSoldier"],
			"interests": [["strength", 2]] };
		this.unitStat.ChampRangedFastMoving = { "priority": 1, "minSize": 3, "targetSize": 15, "batchSize": 3, "classes": ["FastMoving+Ranged+Champion"],
			"interests": [["strength", 3]] };
		this.unitStat.ChampMeleeFastMoving = { "priority": 1, "minSize": 3, "targetSize": 15, "batchSize": 3, "classes": ["FastMoving+Melee+Champion"],
			"interests": [["strength", 2]] };
		this.unitStat.Hero = { "priority": 1, "minSize": 0, "targetSize": 1, "batchSize": 1, "classes": ["Hero"],
			"interests": [["strength", 2]] };
		this.neededShips = 5;
	}
	else
	{
		priority = 70;
		this.unitStat.RangedInfantry = { "priority": 1, "minSize": 6, "targetSize": 16, "batchSize": 3, "classes": ["Infantry+Ranged"],
			"interests": [["canGather", 1], ["strength", 1.6], ["costsResource", 0.3, "stone"], ["costsResource", 0.3, "metal"]] };
		this.unitStat.MeleeInfantry = { "priority": 1, "minSize": 6, "targetSize": 16, "batchSize": 3, "classes": ["Infantry+Melee"],
			"interests": [["canGather", 1], ["strength", 1.6], ["costsResource", 0.3, "stone"], ["costsResource", 0.3, "metal"]] };
		this.unitStat.FastMoving = { "priority": 1, "minSize": 2, "targetSize": 6, "batchSize": 2, "classes": ["FastMoving+CitizenSoldier"],
			"interests": [["strength", 1]] };
		this.neededShips = 3;
	}

	// Put some randomness on the attack size
	let variation = randFloat(0.8, 1.2);
	// and lower priority and smaller sizes for easier difficulty levels
	if (this.Config.difficulty < difficulty.EASY)
	{
		priority *= 0.4;
		variation *= 0.2;
	}
	else if (this.Config.difficulty < difficulty.MEDIUM)
	{
		priority *= 0.8;
		variation *= 0.6;
	}

	if (this.Config.difficulty < difficulty.EASY)
	{
		for (const cat in this.unitStat)
		{
			this.unitStat[cat].targetSize = Math.ceil(variation * this.unitStat[cat].targetSize);
			this.unitStat[cat].minSize = Math.min(this.unitStat[cat].targetSize, Math.min(this.unitStat[cat].minSize, 2));
			this.unitStat[cat].batchSize = this.unitStat[cat].minSize;
		}
	}
	else
	{
		for (const cat in this.unitStat)
		{
			this.unitStat[cat].targetSize = Math.ceil(variation * this.unitStat[cat].targetSize);
			this.unitStat[cat].minSize = Math.min(this.unitStat[cat].minSize, this.unitStat[cat].targetSize);
		}
	}

	// change the sizes according to max population. IT14.51 caps Expert's timing-plan
	// scaling at the normal 200-pop operating economy, so an accidental 300-pop lobby
	// cannot silently demand a larger first/second attack before the same strategy fires.
	const expertOperatingScale = this.Config.difficulty >= difficulty.EXPERT ?
		Math.sqrt(Math.min(300, Number(mergePolicy().expertOperatingPopulationCap) || 200) / 300) : this.Config.popScaling;
	const attackPopScale = this.Config.difficulty >= difficulty.EXPERT ? Math.min(this.Config.popScaling, expertOperatingScale) : this.Config.popScaling;
	this.neededShips = Math.ceil(attackPopScale * this.neededShips);
	for (const cat in this.unitStat)
	{
		this.unitStat[cat].targetSize = Math.ceil(attackPopScale * this.unitStat[cat].targetSize);
		this.unitStat[cat].minSize = Math.ceil(attackPopScale * this.unitStat[cat].minSize);
	}

	// TODO: there should probably be one queue per type of training building
	gameState.ai.queueManager.addQueue("plan_" + this.name, priority);
	gameState.ai.queueManager.addQueue("plan_" + this.name +"_champ", priority+1);
	gameState.ai.queueManager.addQueue("plan_" + this.name +"_siege", priority);

	// each array is [ratio, [associated classes], associated EntityColl, associated unitStat, name ]
	this.buildOrders = [];
	this.canBuildUnits = gameState.ai.HQ.canBuildUnits;
	this.siegeState = AttackPlan.SIEGE_NOT_TESTED;

	// some variables used during the attack
	this.position5TurnsAgo = [0, 0];
	this.lastPosition = [0, 0];
	this.position = [0, 0];
	this.isBlocked = false;	     // true when this attack faces walls

	return true;
}

AttackPlan.PREPARATION_FAILED = 0;
AttackPlan.PREPARATION_KEEP_GOING = 1;
AttackPlan.PREPARATION_START = 2;

AttackPlan.SIEGE_NOT_TESTED = 0;
AttackPlan.SIEGE_NO_TRAINER = 1;

/**
 * Siege added in build orders
 */
AttackPlan.SIEGE_ADDED = 2;

AttackPlan.STATE_UNEXECUTED = "unexecuted";
AttackPlan.STATE_COMPLETING = "completing";
AttackPlan.STATE_ARRIVED = "arrived";

AttackPlan.TYPE_DEFAULT = "Attack";
AttackPlan.TYPE_HUGE_ATTACK = "HugeAttack";
AttackPlan.TYPE_RAID = "Raid";
AttackPlan.TYPE_RUSH = "Rush";

AttackPlan.prototype.init = function(gameState)
{
	this.queue = gameState.ai.queues["plan_" + this.name];
	this.queueChamp = gameState.ai.queues["plan_" + this.name +"_champ"];
	this.queueSiege = gameState.ai.queues["plan_" + this.name +"_siege"];

	this.unitCollection = gameState.getOwnUnits().filter(
		filters.byMetadata(PlayerID, "plan", this.name));
	this.unitCollection.registerUpdates();

	this.unit = {};

	// defining the entity collections. Will look for units I own, that are part of this plan.
	// Also defining the buildOrders.
	for (const cat in this.unitStat)
	{
		const Unit = this.unitStat[cat];
		this.unit[cat] = this.unitCollection.filter(filters.byClasses(Unit.classes));
		this.unit[cat].registerUpdates();
		if (this.canBuildUnits)
			this.buildOrders.push([0, Unit.classes, this.unit[cat], Unit, cat]);
	}
};

AttackPlan.prototype.getName = function()
{
	return this.name;
};

AttackPlan.prototype.getType = function()
{
	return this.type;
};

AttackPlan.prototype.isStarted = function()
{
	return this.state !== AttackPlan.STATE_UNEXECUTED && this.state !== AttackPlan.STATE_COMPLETING;
};

AttackPlan.prototype.isPaused = function()
{
	return this.paused;
};

AttackPlan.prototype.setPaused = function(boolValue)
{
	this.paused = boolValue;
};

/**
 * Returns true if the attack can be executed at the current time
 * Basically it checks we have enough units.
 */
AttackPlan.prototype.canStart = function()
{
	if (!this.canBuildUnits)
		return true;

	for (const unitCat in this.unitStat)
		if (this.unit[unitCat].length < this.unitStat[unitCat].minSize)
			return false;

	return true;
};

AttackPlan.prototype.mustStart = function()
{
	if (this.isPaused())
		return false;

	if (!this.canBuildUnits)
		return this.unitCollection.hasEntities();

	let MaxReachedEverywhere = true;
	let MinReachedEverywhere = true;
	for (const unitCat in this.unitStat)
	{
		const Unit = this.unitStat[unitCat];
		if (this.unit[unitCat].length < Unit.targetSize)
			MaxReachedEverywhere = false;
		if (this.unit[unitCat].length < Unit.minSize)
		{
			MinReachedEverywhere = false;
			break;
		}
	}

	if (MaxReachedEverywhere)
		return true;
	if (MinReachedEverywhere)
		return this.type === AttackPlan.TYPE_RAID && this.target && this.target.foundationProgress() &&
		                                             this.target.foundationProgress() > 50;
	return false;
};

AttackPlan.prototype.forceStart = function()
{
	// IT14.73: legacy Petra callers may still *request* a force-start, but they cannot
	// authorize an Expert authority plan.  This closes max-pop, siege, ally-request and
	// finish-force bypasses without having to hunt each caller forever.
	if (this.expertAuthorityOwned && !this.expertLaunchAuthorized)
		return false;
	for (const unitCat in this.unitStat)
	{
		const Unit = this.unitStat[unitCat];
		Unit.targetSize = 0;
		Unit.minSize = 0;
	}
	this.forced = true;
	return true;
};

AttackPlan.prototype.authorizeExpertLaunch = function(reason)
{
	if (!this.expertAuthorityOwned || this.state !== AttackPlan.STATE_UNEXECUTED || this.expertLaunchAuthorized)
		return false;
	this.expertLaunchAuthorized = true;
	this.expertAuthorityState = "LAUNCH_AUTHORIZED";
	this.expertLaunchReason = reason || "expert-authority";
	// IT15.8.35: authorization closes this plan's recruitment queues.  Leaving the
	// queues open allowed the controller to keep adding plan-tagged trainees while
	// updatePreparation waited for those same trainees forever.
	this.emptyQueues();
	// Now, and only now, make the mechanical preparation path immediately startable.
	return this.forceStart();
};

AttackPlan.prototype.emptyQueues = function()
{
	this.queue.empty();
	this.queueChamp.empty();
	this.queueSiege.empty();
};

AttackPlan.prototype.removeQueues = function(gameState)
{
	gameState.ai.queueManager.removeQueue("plan_" + this.name);
	gameState.ai.queueManager.removeQueue("plan_" + this.name + "_champ");
	gameState.ai.queueManager.removeQueue("plan_" + this.name + "_siege");
};

/** Adds a build order. If resetQueue is true, this will reset the queue. */
AttackPlan.prototype.addBuildOrder = function(gameState, name, unitStats, resetQueue)
{
	if (!this.isStarted())
	{
		// no minsize as we don't want the plan to fail at the last minute though.
		this.unitStat[name] = unitStats;
		const Unit = this.unitStat[name];
		this.unit[name] = this.unitCollection.filter(filters.byClasses(Unit.classes));
		this.unit[name].registerUpdates();
		this.buildOrders.push([0, Unit.classes, this.unit[name], Unit, name]);
		if (resetQueue)
			this.emptyQueues();
	}
};

AttackPlan.prototype.addSiegeUnits = function(gameState)
{
	if (this.siegeState === AttackPlan.SIEGE_ADDED || this.state !== AttackPlan.STATE_UNEXECUTED)
		return false;

	const civ = gameState.getPlayerCiv();
	const classes = [["Siege+Melee"], ["Siege+Ranged"], ["Elephant+Melee"]];
	const hasTrainer = [false, false, false];
	for (const ent of gameState.getOwnTrainingFacilities().values())
	{
		const trainables = ent.trainableEntities(civ);
		if (!trainables)
			continue;
		for (const trainable of trainables)
		{
			if (gameState.isTemplateDisabled(trainable))
				continue;
			const template = gameState.getTemplate(trainable);
			if (!template || !template.available(gameState))
				continue;
			for (let i = 0; i < classes.length; ++i)
				if (template.hasClasses(classes[i]))
					hasTrainer[i] = true;
		}
	}
	if (hasTrainer.every(e => !e))
	{
		this.siegeState = AttackPlan.SIEGE_NO_TRAINER;
		return false;
	}
	let i = this.name % classes.length;
	for (let k = 0; k < classes.length; ++k)
	{
		if (hasTrainer[i])
			break;
		i = (i + 1) % classes.length;
	}

	this.siegeState = AttackPlan.SIEGE_ADDED;
	let targetSize;
	if (this.Config.difficulty >= difficulty.EXPERT)
	{
		// IT14.62: the dedicated Expert siege-finisher controller selects exact
		// mechanical templates and caps them at 2 normally / 3 max. Legacy Petra's
		// class-only build order cannot express "Siege but not Human", which is how the
		// Gastraphate was mistaken for siege. Let the exact-template controller own it.
		return true;
	}
	if (this.Config.difficulty < difficulty.MEDIUM)
		targetSize = this.type === AttackPlan.TYPE_HUGE_ATTACK ? Math.max(this.Config.difficulty, 1) : Math.max(this.Config.difficulty - 1, 0);
	else
		targetSize = this.type === AttackPlan.TYPE_HUGE_ATTACK ? this.Config.difficulty + 1 : this.Config.difficulty - 1;
	targetSize = Math.max(Math.round(this.Config.popScaling * targetSize), this.type === AttackPlan.TYPE_HUGE_ATTACK ? 1 : 0);
	if (!targetSize)
		return true;
	// no minsize as we don't want the plan to fail at the last minute though.
	const stat = { "priority": 1, "minSize": 0, "targetSize": targetSize, "batchSize": Math.min(targetSize, 2),
		"classes": classes[i], "interests": [ ["siegeStrength", 3] ] };
	this.addBuildOrder(gameState, "Siege", stat, true);
	return true;
};

/** Three returns possible: 1 is "keep going", 0 is "failed plan", 2 is "start". */
AttackPlan.prototype.updatePreparation = function(gameState)
{
	// the completing step is used to return resources and regroup the units
	// so we check that we have no more forced order before starting the attack
	if (this.state === AttackPlan.STATE_COMPLETING)
	{
		// if our target was destroyed, go back to "unexecuted" state
		if (this.targetPlayer === undefined || !this.target || !gameState.getEntityById(this.target.id()))
		{
			this.state = AttackPlan.STATE_UNEXECUTED;
			this.target = undefined;
		}
		else
		{
			// check that all units have finished with their transport if needed
			if (this.waitingForTransport())
				return AttackPlan.PREPARATION_KEEP_GOING;
			// bloqued units which cannot finish their order should not stop the attack
			if (gameState.ai.elapsedTime < this.maxCompletingTime && this.hasForceOrder())
				return AttackPlan.PREPARATION_KEEP_GOING;
			return AttackPlan.PREPARATION_START;
		}
	}

	if (this.Config.difficulty >= difficulty.EXPERT && this.expertAuthorityOwned &&
	    this.state === AttackPlan.STATE_UNEXECUTED && !this.expertLaunchAuthorized)
		return AttackPlan.PREPARATION_KEEP_GOING;

	if (this.Config.debug > 3 && gameState.ai.playedTurn % 50 === 0)
		this.debugAttack();

	// if we need a transport, wait for some transport ships
	if (this.overseas && !gameState.ai.HQ.navalManager.seaTransportShips[this.overseas].length)
		return AttackPlan.PREPARATION_KEEP_GOING;

	if (!this.expertAuthorityOwned && (this.type !== AttackPlan.TYPE_RAID || !this.forced))    // Expert authority assigns its own units.
		this.assignUnits(gameState);
	if (this.type !== AttackPlan.TYPE_RAID && gameState.ai.HQ.attackManager.getAttackInPreparation(AttackPlan.TYPE_RAID) !== undefined)
		this.reassignFastUnit(gameState);    // reassign some fast units (if any) to fasten raid preparations

	// IT14.42: distinguish a genuine P1 timing attack from a Town-phase attack.
	// While Town is only RESEARCHING this returns ready, so a P1 army that reaches
	// launch strength can still hit early. Once phase 2 is complete, ordinary/huge
	// attacks keep their soldiers working/recruiting until two forge upgrades finish.
	const expertP2TechGate = this.Config.difficulty >= difficulty.EXPERT &&
		(this.type === AttackPlan.TYPE_DEFAULT || this.type === AttackPlan.TYPE_HUGE_ATTACK) &&
		gameState.ai.HQ.attackManager.getExpertP2AttackTechGate ?
		gameState.ai.HQ.attackManager.getExpertP2AttackTechGate(gameState) : { ready: true, completed: 0, required: 0 };
	let expertP2TechBlocked = !expertP2TechGate.ready;
	if (this.expertAuthorityOwned && this.expertLaunchAuthorized)
		expertP2TechBlocked = false;
	// IT14.67: P2 Tech Push is still a tech-oriented strategy, but not a ritual. If
	// one core upgrade is already active and a 45+ army has a clearly favorable fight,
	// use the same local/global strength test as the P1 timing window instead of idling
	// for several minutes waiting for 2/2 completed techs.
	if (expertP2TechBlocked && this.Config.difficulty >= difficulty.EXPERT && !this.forced &&
	    (this.type === AttackPlan.TYPE_DEFAULT || this.type === AttackPlan.TYPE_HUGE_ATTACK) &&
	    gameState.currentPhase && gameState.currentPhase() === 2 &&
	    this.unitCollection.length >= (Number(mergePolicy().expertP2OpportunityMinimumArmy) || 45) &&
	    ((Number(expertP2TechGate.active) || 0) >= (Number(mergePolicy().expertP2OpportunityMinimumActiveTechs) || 1) ||
	     this.unitCollection.length >= (Number(mergePolicy().expertP2OpportunityNoTechArmy) || 60)))
	{
		const opportunity = gameState.ai.HQ.attackManager.expertP1TimingWindowDecision ?
			gameState.ai.HQ.attackManager.expertP1TimingWindowDecision(gameState, this) : { launch: false };
		if (opportunity.launch)
		{
			expertP2TechBlocked = false;
			aiWarn("[EXPERT-ATTACK] P2 opportunity override plan=" + this.name +
				" army=" + this.unitCollection.length + " activeTechs=" + (expertP2TechGate.active || 0) +
				" completed=" + expertP2TechGate.completed + " reason=" + opportunity.reason +
				(this.unitCollection.length >= (Number(mergePolicy().expertP2OpportunityNoTechArmy) || 60) &&
				 (Number(expertP2TechGate.active) || 0) === 0 ? " mode=mass-no-tech" : ""));
			this.forceStart();
		}
	}
	// If the minimum army is already assembled while Town Phase is still researching,
	// take the timing window instead of idling until the phase completes and then
	// pretending the same un-upgraded army is a P2 attack. If the army misses this
	// window, the completed-P2 tech gate above applies.
	if (this.Config.difficulty >= difficulty.EXPERT && !this.forced &&
		(this.type === AttackPlan.TYPE_DEFAULT || this.type === AttackPlan.TYPE_HUGE_ATTACK) &&
		gameState.currentPhase && gameState.currentPhase() === 1 && gameState.getPhaseName &&
		gameState.isResearching && gameState.isResearching(gameState.getPhaseName(2)) &&
		this.canStart() && this.unitCollection.length >= mergePolicy().expertP1TimingAttackMinimumUnits)
	{
		const timing = gameState.ai.HQ.attackManager.expertP1TimingWindowDecision ?
			gameState.ai.HQ.attackManager.expertP1TimingWindowDecision(gameState, this) : { launch: true, reason: "legacy" };
		if (timing.launch)
		{
			aiWarn("[EXPERT-ATTACK] taking P1 timing window plan=" + this.name + " army=" + this.unitCollection.length +
				" reason=" + timing.reason);
			this.forceStart();
		}
	}

	// IT14.68: if Town is mechanically delayed but a huge healthy P1 reserve already
	// exists, the strategy may not park it indefinitely. Evaluate the same strength gate
	// and use the army when favorable even before the Town research order exists.
	if (this.Config.difficulty >= difficulty.EXPERT && !this.forced &&
	    (this.type === AttackPlan.TYPE_DEFAULT || this.type === AttackPlan.TYPE_HUGE_ATTACK) &&
	    gameState.currentPhase && gameState.currentPhase() === 1 &&
	    (Number(gameState.ai.elapsedTime) || 0) >= (Number(mergePolicy().expertP1ReserveAttackMinimumTime) || 360) &&
	    this.unitCollection.length >= (Number(mergePolicy().expertP1ReserveAttackMinimumArmy) || 45))
	{
		const timing = gameState.ai.HQ.attackManager.expertP1TimingWindowDecision ?
			gameState.ai.HQ.attackManager.expertP1TimingWindowDecision(gameState, this) : { launch: false };
		if (timing.launch)
		{
			aiWarn("[EXPERT-ATTACK] P1 reserve release plan=" + this.name + " army=" + this.unitCollection.length +
				" reason=" + timing.reason);
			this.forceStart();
		}
	}

	// Fasten the end game.
	if (gameState.ai.playedTurn % 5 == 0 && (this.Config.difficulty >= difficulty.EXPERT ? this.hasExpertBuildingSiegeUnits() : this.hasSiegeUnits()))
	{
		let totEnemies = 0;
		let hasEnemies = false;
		for (let i = 1; i < gameState.sharedScript.playersData.length; ++i)
		{
			if (!gameState.isPlayerEnemy(i) || gameState.ai.HQ.attackManager.defeated[i])
				continue;
			hasEnemies = true;
			totEnemies += gameState.getEnemyUnits(i).length;
		}
		if (hasEnemies && this.unitCollection.length > 20 + 2 * totEnemies)
			this.forceStart();
	}

	// special case: if we've reached max pop, and we can start the plan, start it.
	if (gameState.getPopulationMax() - gameState.getPopulation() < 5)
	{
		let lengthMin = 16;
		if (gameState.getPopulationMax() < 300)
			lengthMin -= Math.floor(8 * (300 - gameState.getPopulationMax()) / 300);
		if (this.canStart() || this.unitCollection.length > lengthMin)
		{
			if (expertP2TechBlocked)
			{
				const am = gameState.ai.HQ.attackManager;
				if (!am.expertLastTechGateLog || gameState.ai.elapsedTime >= am.expertLastTechGateLog + 20)
				{
					am.expertLastTechGateLog = gameState.ai.elapsedTime;
					aiWarn("[EXPERT-ATTACK] P2 tech gate holding plan=" + this.name +
						" completed=" + expertP2TechGate.completed + " researching=" + (expertP2TechGate.researching || 0) +
						" active=" + (expertP2TechGate.active || expertP2TechGate.completed) + "/" + expertP2TechGate.required +
						" mode=" + (expertP2TechGate.mode || "standard") + " opportunity=" + (expertP2TechGate.opportunity || "-") + " army=" + this.unitCollection.length);
				}
				return AttackPlan.PREPARATION_KEEP_GOING;
			}
			this.emptyQueues();
		}
		else	// Abort the plan so that its units will be reassigned to other plans.
		{
			if (this.Config.debug > 1)
			{
				const am = gameState.ai.HQ.attackManager;
				aiWarn(" attacks upcoming: raid " +
						am.upcomingAttacks[AttackPlan.TYPE_RAID].length +
					  " rush " + am.upcomingAttacks[AttackPlan.TYPE_RUSH].length +
					  " attack " + am.upcomingAttacks[AttackPlan.TYPE_DEFAULT].length +
					  " huge " + am.upcomingAttacks[AttackPlan.TYPE_HUGE_ATTACK].length);
				aiWarn(" attacks started: raid " + am.startedAttacks[AttackPlan.TYPE_RAID].length +
					  " rush " + am.startedAttacks[AttackPlan.TYPE_RUSH].length +
					  " attack " + am.startedAttacks[AttackPlan.TYPE_DEFAULT].length +
					  " huge " + am.startedAttacks[AttackPlan.TYPE_HUGE_ATTACK].length);
			}
			return AttackPlan.PREPARATION_FAILED;
		}
	}
	else if (this.mustStart())
	{
		if (expertP2TechBlocked)
		{
			const am = gameState.ai.HQ.attackManager;
			if (!am.expertLastTechGateLog || gameState.ai.elapsedTime >= am.expertLastTechGateLog + 20)
			{
				am.expertLastTechGateLog = gameState.ai.elapsedTime;
				aiWarn("[EXPERT-ATTACK] P2 tech gate holding plan=" + this.name +
					" completed=" + expertP2TechGate.completed + " researching=" + (expertP2TechGate.researching || 0) +
					" active=" + (expertP2TechGate.active || expertP2TechGate.completed) + "/" + expertP2TechGate.required +
					" mode=" + (expertP2TechGate.mode || "standard") + " opportunity=" + (expertP2TechGate.opportunity || "-") + " army=" + this.unitCollection.length);
			}
			return AttackPlan.PREPARATION_KEEP_GOING;
		}
		// An Expert-authorized army launches with the units it actually has.  Units
		// already in a trainer finish into reserve; they may not hold the field army
		// behind an endlessly renewed queue.
		if (!(this.expertAuthorityOwned && this.expertLaunchAuthorized) &&
		    gameState.countOwnQueuedEntitiesWithMetadata("plan", +this.name) > 0)
		{
			// keep on while the units finish being trained, then we'll start
			this.emptyQueues();
			return AttackPlan.PREPARATION_KEEP_GOING;
		}
	}
	else
	{
		if (this.canBuildUnits)
		{
			// We still have time left to recruit units and do stuffs.
			if (this.siegeState === AttackPlan.SIEGE_NOT_TESTED ||
				this.siegeState === AttackPlan.SIEGE_NO_TRAINER && gameState.ai.playedTurn % 5 == 0)
				this.addSiegeUnits(gameState);
			this.trainMoreUnits(gameState);
			// may happen if we have no more training facilities and build orders are canceled
			if (!this.buildOrders.length)
				return AttackPlan.PREPARATION_FAILED;	// will abort the plan
		}
		return AttackPlan.PREPARATION_KEEP_GOING;
	}

	// if we're here, it means we must start
	if (expertP2TechBlocked)
		return AttackPlan.PREPARATION_KEEP_GOING;

	// Raids have their predefined target. Expert P1 rushes also choose the target before
	// mobilization so Expert can compare the ready army to the defenders around it while
	// citizen-soldiers are still allowed to keep gathering.
	if ((this.targetPlayer === undefined || !this.target || !gameState.getEntityById(this.target.id())) && !this.chooseTarget(gameState))
		return AttackPlan.PREPARATION_FAILED;
	if (this.Config.difficulty >= difficulty.EXPERT && !this.expertAuthorityOwned && this.type === AttackPlan.TYPE_RUSH &&
	    gameState.ai.HQ.attackManager.expertP1RushLaunchDecision)
	{
		const decision = gameState.ai.HQ.attackManager.expertP1RushLaunchDecision(gameState, this);
		if (!decision.launch)
			return decision.cancel ? AttackPlan.PREPARATION_FAILED : AttackPlan.PREPARATION_KEEP_GOING;
	}
	this.state = AttackPlan.STATE_COMPLETING;
	if (this.expertAuthorityOwned)
		this.expertAuthorityState = "COMPLETING";
	if (!this.overseas)
		this.getPathToTarget(gameState);

	const expertFastAssembly = this.Config.difficulty >= difficulty.EXPERT;
	if (this.type === AttackPlan.TYPE_RAID)
		this.maxCompletingTime = this.forced ? 0 : gameState.ai.elapsedTime + (expertFastAssembly ? 8 : 20);
	else
	{
		if (this.type === AttackPlan.TYPE_RUSH || this.forced)
			this.maxCompletingTime = gameState.ai.elapsedTime + (expertFastAssembly ? 10 : 40);
		else
			this.maxCompletingTime = gameState.ai.elapsedTime + (expertFastAssembly ? 15 : 60);
		// warn our allies so that they can help if possible
		if (!this.requested)
			Engine.PostCommand(PlayerID, { "type": "attack-request", "source": PlayerID, "player": this.targetPlayer });
	}

	// Remove those units which were in a temporary bombing attack
	for (const unitIds of gameState.ai.HQ.attackManager.bombingAttacks.values())
	{
		for (const entId of unitIds.values())
		{
			const ent = gameState.getEntityById(entId);
			if (!ent || ent.getMetadata(PlayerID, "plan") != this.name)
				continue;
			unitIds.delete(entId);
			ent.stopMoving();
		}
	}

	const rallyPoint = this.rallyPoint;
	const rallyIndex = gameState.ai.accessibility.getAccessValue(rallyPoint);
	for (const ent of this.unitCollection.values())
	{
		// For the time being, if occupied in a transport, remove the unit from this plan   TODO improve that
		if (ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "transporter") !== undefined)
		{
			ent.setMetadata(PlayerID, "plan", -1);
			continue;
		}
		ent.setMetadata(PlayerID, "role", Worker.ROLE_ATTACK);
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_COMPLETING);
		let queued = false;
		if (ent.resourceCarrying() && ent.resourceCarrying().length)
			queued = returnResources(gameState, ent);
		const index = getLandAccess(gameState, ent);
		if (index == rallyIndex)
			ent.moveToRange(rallyPoint[0], rallyPoint[1], 0, 15, queued);
		else
			gameState.ai.HQ.navalManager.requireTransport(gameState, ent, index, rallyIndex, rallyPoint);
	}

	// reset all queued units
	this.removeQueues(gameState);
	return AttackPlan.PREPARATION_KEEP_GOING;
};

// IT14.67: count the global Champion pipeline across live units, AI plans and
// engine training. Normal Petra HugeAttack production previously queued 3-at-a-time
// Champion crossbows toward an 18-unit category target, bypassing Expert's specialist
// cap and delaying siege.
AttackPlan.prototype.expertChampionPipeline = function(gameState)
{
	const out = { total: 0, ranged: 0, crossbow: 0 };
	const add = (template, type, count) =>
	{
		if (!template || !template.hasClasses || !template.hasClasses(["Champion"]) || template.hasClasses(["Hero"]))
			return;
		const n = Math.max(1, Number(count) || 1);
		out.total += n;
		if (template.hasClasses(["Ranged"])) out.ranged += n;
		if (template.hasClasses(["Crossbowman"]) || String(type || "").toLowerCase().includes("crossbow")) out.crossbow += n;
	};
	for (const ent of gameState.getOwnUnits().values())
		if (ent && ent.hasClass && ent.hasClass("Champion") && !ent.hasClass("Hero"))
		{
			++out.total;
			if (ent.hasClass("Ranged")) ++out.ranged;
			if (ent.hasClass("Crossbowman") || String(ent.templateName && ent.templateName() || "").toLowerCase().includes("crossbow")) ++out.crossbow;
		}
	for (const queue of Object.values(gameState.ai.queues || {}))
		for (const plan of queue && queue.plans || [])
			if (plan && plan.type)
				add(gameState.getTemplate(plan.type), plan.type, plan.number);
	if (gameState.getOwnTrainingFacilities)
		for (const trainer of gameState.getOwnTrainingFacilities().values())
			for (const item of trainer.trainingQueue ? trainer.trainingQueue() || [] : [])
				if (item && item.unitTemplate)
					add(gameState.getTemplate(item.unitTemplate), item.unitTemplate, item.count);
	return out;
};

AttackPlan.prototype.trainMoreUnits = function(gameState)
{
	// let's sort by training advancement, ie 'current size / target size'
	// count the number of queued units too.
	// substract priority.
	for (const order of this.buildOrders)
	{
		const special = "Plan_" + this.name + "_" + order[4];
		let aQueued = gameState.countOwnQueuedEntitiesWithMetadata("special", special);
		aQueued += this.queue.countQueuedUnitsWithMetadata("special", special);
		aQueued += this.queueChamp.countQueuedUnitsWithMetadata("special", special);
		aQueued += this.queueSiege.countQueuedUnitsWithMetadata("special", special);
		order[0] = order[2].length + aQueued;
	}
	this.buildOrders.sort((a, b) => {
		let va = a[0]/a[3].targetSize - a[3].priority;
		if (a[0] >= a[3].targetSize)
			va += 1000;
		let vb = b[0]/b[3].targetSize - b[3].priority;
		if (b[0] >= b[3].targetSize)
			vb += 1000;
		return va - vb;
	});

	if (this.Config.debug > 1 && gameState.ai.playedTurn%50 === 0)
	{
		aiWarn("====================================");
		aiWarn("======== build order for plan " + this.name);
		for (const order of this.buildOrders)
		{
			const specialData = "Plan_"+this.name+"_"+order[4];
			const inTraining = gameState.countOwnQueuedEntitiesWithMetadata("special", specialData);
			const queue1 = this.queue.countQueuedUnitsWithMetadata("special", specialData);
			const queue2 = this.queueChamp.countQueuedUnitsWithMetadata("special", specialData);
			const queue3 = this.queueSiege.countQueuedUnitsWithMetadata("special", specialData);
			aiWarn(" >>> " + order[4] + " done " + order[2].length + " training " + inTraining +
				  " queue " + queue1 + " champ " + queue2 + " siege " + queue3 + " >> need " + order[3].targetSize);
		}
		aiWarn("====================================");
	}

	const firstOrder = this.buildOrders[0];
	if (firstOrder[0] < firstOrder[3].targetSize)
	{
		// find the actual queue we want
		let queue = this.queue;
		if (firstOrder[4] == "Siege")
			queue = this.queueSiege;
		else if (firstOrder[3].classes.indexOf("Hero") != -1)
			queue = this.queueSiege;
		else if (firstOrder[3].classes.indexOf("Champion") != -1)
			queue = this.queueChamp;

		if (queue.length() <= 5)
		{
			const template = gameState.ai.HQ.findBestTrainableUnit(gameState, firstOrder[1], firstOrder[3].interests);
			// HACK (TODO replace) : if we have no trainable template... Then we'll simply remove the buildOrder,
			// effectively removing the unit from the plan.
			if (template === undefined)
			{
				if (this.Config.debug > 1)
					aiWarn("attack no template found " + firstOrder[1]);
				delete this.unitStat[firstOrder[4]];	// deleting the associated unitstat.
				this.buildOrders.splice(0, 1);
			}
			else
			{
				if (this.Config.debug > 2)
					aiWarn("attack template " + template + " added for plan " + this.name);
				let max = firstOrder[3].batchSize;
				const selectedTemplate = gameState.getTemplate(template);
				if (this.Config.difficulty >= difficulty.EXPERT && selectedTemplate && selectedTemplate.hasClasses(["Champion"]) && !selectedTemplate.hasClasses(["Hero"]))
				{
					const caps = mergePolicy();
					const pipeline = this.expertChampionPipeline(gameState);
					const globalCap = Number.isFinite(Number(caps.expertAttackPlanChampionGlobalCap)) ? Number(caps.expertAttackPlanChampionGlobalCap) : 6;
					const rangedCap = Number.isFinite(Number(caps.expertAttackPlanRangedChampionCap)) ? Number(caps.expertAttackPlanRangedChampionCap) : 4;
					const crossbowCap = Number.isFinite(Number(caps.expertAttackPlanCrossbowChampionCap)) ? Number(caps.expertAttackPlanCrossbowChampionCap) : 3;
					let remaining = Math.max(0, globalCap - pipeline.total);
					if (selectedTemplate.hasClasses(["Ranged"]))
						remaining = Math.min(remaining, Math.max(0, rangedCap - pipeline.ranged));
					if (selectedTemplate.hasClasses(["Crossbowman"]) || String(template).toLowerCase().includes("crossbow"))
						remaining = Math.min(remaining, Math.max(0, crossbowCap - pipeline.crossbow));
					if (remaining <= 0)
					{
						aiWarn("[EXPERT-CHAMPION] cap blocks attack-plan production plan=" + this.name +
							" type=" + template + " total=" + pipeline.total + " ranged=" + pipeline.ranged + " crossbow=" + pipeline.crossbow);
						delete this.unitStat[firstOrder[4]];
						this.buildOrders.splice(0, 1);
						return;
					}
					max = Math.max(1, Math.min(max, remaining));
				}
				const specialData = "Plan_" + this.name + "_" + firstOrder[4];
				const data = { "plan": this.name, "special": specialData, "base": 0 };
				data.role = gameState.getTemplate(template).hasClass("CitizenSoldier") ?
					Worker.ROLE_WORKER : Worker.ROLE_ATTACK;
				const trainingPlan = new TrainingPlan(gameState, template, data, max, max);
				if (trainingPlan.template)
					queue.addPlan(trainingPlan);
				else if (this.Config.debug > 1)
				{
					aiWarn("training plan canceled because no template for " + template +
						"   build1 " + uneval(firstOrder[1]) +
						" build3 " + uneval(firstOrder[3].interests));
				}
			}
		}
	}
};

AttackPlan.prototype.assignUnits = function(gameState)
{
	const plan = this.name;
	let added = false;
	// If we can not build units, assign all available except those affected to allied defense to the current attack.
	if (!this.canBuildUnits)
	{
		for (const ent of gameState.getOwnUnits().values())
		{
			if (ent.getMetadata(PlayerID, "allied") || !this.isAvailableUnit(gameState, ent))
				continue;
			ent.setMetadata(PlayerID, "plan", plan);
			this.unitCollection.updateEnt(ent);
			added = true;
		}
		return added;
	}

	if (this.type === AttackPlan.TYPE_RAID)
	{
		// Raids are quick attacks: assign all FastMoving soldiers except some for hunting.
		let num = 0;
		for (const ent of gameState.getOwnUnits().values())
		{
			if (!ent.hasClass("FastMoving") || !this.isAvailableUnit(gameState, ent))
				continue;
			if (num++ < 2)
				continue;
			ent.setMetadata(PlayerID, "plan", plan);
			this.unitCollection.updateEnt(ent);
			added = true;
		}
		return added;
	}

	// Assign all units without specific role.
	for (const ent of gameState.getOwnEntitiesByRole(undefined, true).values())
	{
		if (ent.hasClasses(["!Unit", "Ship", "Support"]) ||
			!this.isAvailableUnit(gameState, ent) ||
			ent.attackTypes() === undefined)
			continue;
		ent.setMetadata(PlayerID, "plan", plan);
		this.unitCollection.updateEnt(ent);
		added = true;
	}
	// Add units previously in a plan, but which left it because needed for defense or attack finished.
	for (const ent of gameState.ai.HQ.attackManager.outOfPlan.values())
	{
		if (!this.isAvailableUnit(gameState, ent))
			continue;
		ent.setMetadata(PlayerID, "plan", plan);
		this.unitCollection.updateEnt(ent);
		added = true;
	}

	// Finally add also some workers for the higher difficulties,
	// If Rush, assign all kind of workers, keeping only a minimum number of defenders
	// Otherwise, assign only some idle workers if too much of them
	if (this.Config.difficulty <= difficulty.EASY)
		return added;

	let num = 0;
	const numbase = {};
	let keep = this.type !== AttackPlan.TYPE_RUSH ?
		6 + 4 * gameState.getNumPlayerEnemies() + 8 * this.Config.personality.defensive : 8;
	keep = Math.round(this.Config.popScaling * keep);
	const expertProductiveAssembly = this.Config.difficulty >= difficulty.EXPERT && this.type !== AttackPlan.TYPE_RUSH;
	let expertProductiveAdded = 0;
	// IT14.38: Expert citizen-soldiers are deliberately productive workers. Petra's
	// stock attack planner only recruited ROLE_WORKER units whose subrole was IDLE,
	// so the better Expert economy paradoxically meant its existing army was never
	// organized. Keep a home reserve of ~12 soldiers, then claim productive gatherers
	// for the attack plan. The Expert controller keeps them gathering while the plan
	// remains UNEXECUTED and releases them only for the short final rally.
	if (expertProductiveAssembly)
		keep = Math.min(keep, Math.round(this.Config.popScaling * 12));
	for (const ent of gameState.getOwnEntitiesByRole(Worker.ROLE_WORKER, true).values())
	{
		if (!ent.hasClass("CitizenSoldier") || !this.isAvailableUnit(gameState, ent))
			continue;
		if (expertProductiveAssembly &&
		    (ent.getMetadata(PlayerID, "expertDecisionTaskId") !== undefined ||
		     ent.getMetadata(PlayerID, "expertDefenseMobilized") !== undefined ||
		     ent.getMetadata(PlayerID, "garrisonHolder") !== undefined))
			continue;
		const baseID = ent.getMetadata(PlayerID, "base");
		if (baseID)
			numbase[baseID] = numbase[baseID] ? ++numbase[baseID] : 1;
		else
		{
			aiWarn("Petra problem ent without base ");
			dumpEntity(ent);
			continue;
		}
		if (num++ < keep || numbase[baseID] < 5)
			continue;
		if (!expertProductiveAssembly && this.type !== AttackPlan.TYPE_RUSH &&
		    ent.getMetadata(PlayerID, "subrole") !== Worker.SUBROLE_IDLE)
			continue;
		ent.setMetadata(PlayerID, "plan", plan);
		this.unitCollection.updateEnt(ent);
		if (expertProductiveAssembly)
			++expertProductiveAdded;
		added = true;
	}
	if (expertProductiveAdded)
		aiWarn("[EXPERT-ATTACK] plan=" + plan + " claimed-working-soldiers=" + expertProductiveAdded +
			" total=" + this.unitCollection.length + " homeReserve=" + keep);
	return added;
};

AttackPlan.prototype.isAvailableUnit = function(gameState, ent)
{
	if (!ent.position())
		return false;
	if (ent.getMetadata(PlayerID, "plan") !== undefined && ent.getMetadata(PlayerID, "plan") !== -1 ||
	    ent.getMetadata(PlayerID, "transport") !== undefined || ent.getMetadata(PlayerID, "transporter") !== undefined)
		return false;
	if (gameState.ai.HQ.victoryManager.criticalEnts.has(ent.id()) && (this.overseas || ent.healthLevel() < 0.8))
		return false;
	return true;
};


AttackPlan.prototype.expertExposedTower = function(gameState, enemyUnits, enemyStructures, executeCC)
{
	if (this.Config.difficulty < difficulty.EXPERT || executeCC ||
	    this.unitCollection.length < 30 || !this.position)
		return undefined;
	const towers = [];
	for (const structure of enemyStructures.values())
		if (structure && structure.position() &&
		    (structure.hasClass("Tower") || structure.hasClass("WallTower")) &&
		    SquareVectorDistance(structure.position(), this.position) <= 80 * 80)
			towers.push(structure);
	towers.sort((a, b) => SquareVectorDistance(a.position(), this.position) -
		SquareVectorDistance(b.position(), this.position) || a.id() - b.id());
	for (const tower of towers)
	{
		let defenders = 0;
		for (const enemy of enemyUnits.values())
			if (enemy && enemy.position() && enemy.attackTypes && enemy.attackTypes() &&
			    SquareVectorDistance(enemy.position(), tower.position()) <= 50 * 50)
				++defenders;
		if (defenders <= Math.floor(this.unitCollection.length / 4))
			return tower;
	}
	return undefined;
};

// IT15.8.36: suppress a firing tower with a bounded detachment. The old order
// redirected the whole army, so a won attack orbited one tower instead of ending
// the game at the CC.
AttackPlan.prototype.expertTowerSuppressionSquad = function(gameState, tower, enemyUnits)
{
	this.expertDecisiveTowerCapture = false;
	this.expertTowerScreenIds = new Set();
	if (!tower || !tower.position())
	{
		this.expertTowerCaptureTarget = undefined;
		return new Set();
	}
	const defenders = [];
	for (const enemy of enemyUnits.values())
		if (enemy && enemy.position && enemy.position() && enemy.attackTypes && enemy.attackTypes() &&
		    SquareVectorDistance(enemy.position(), tower.position()) <= 50 * 50)
			defenders.push(enemy);
	const now = Number(gameState.ai.elapsedTime) || 0;
	const candidates = this.unitCollection.toEntityArray().filter(ent => ent && ent.position && ent.position() &&
		!ent.hasClass("Ship") && !ent.hasClass("Siege") && !ent.hasClass("Support") &&
		!(hasActiveExpertCombatCommand(ent, now) &&
		  ent.getMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER) === "cc-capture") &&
		ent.canAttackTarget(tower, allowCapture(gameState, ent, tower)));
	candidates.sort((a, b) => {
		const am = a.hasClass("Melee") ? 0 : 1;
		const bm = b.hasClass("Melee") ? 0 : 1;
		return am - bm || SquareVectorDistance(a.position(), tower.position()) -
			SquareVectorDistance(b.position(), tower.position()) || a.id() - b.id();
	});
	// IT15.8.40: once a large army decisively overmatches the local defenders, the
	// tower becomes a short capture objective, not a permanent 24-unit side mission.
	// Reserve only a small combat screen; every other eligible nearby soldier captures.
	const continuingCapture = Number(this.expertTowerCaptureTarget) === Number(tower.id());
	const decisive = candidates.length >= 36 && candidates.length >= defenders.length * 2 + 18 ||
		continuingCapture && candidates.length >= 24 && candidates.length >= defenders.length * 1.25 + 8;
	if (decisive)
	{
		this.expertDecisiveTowerCapture = true;
		this.expertTowerCaptureTarget = tower.id();
		const screenCount = Math.min(Math.max(0, candidates.length - 24), defenders.length * 2, 18);
		if (screenCount)
		{
			const screen = [...candidates].sort((a, b) => {
				const nearest = ent => defenders.reduce((best, enemy) =>
					Math.min(best, SquareVectorDistance(ent.position(), enemy.position())), Infinity);
				return nearest(a) - nearest(b) || a.id() - b.id();
			});
			this.expertTowerScreenIds = new Set(screen.slice(0, screenCount).map(ent => ent.id()));
		}
		return new Set(candidates.filter(ent => !this.expertTowerScreenIds.has(ent.id())).map(ent => ent.id()));
	}
	this.expertTowerCaptureTarget = undefined;
	const desired = Math.max(10, Math.min(24, defenders.length * 3 + 8,
		Math.floor(this.unitCollection.length * 0.30)));
	return new Set(candidates.slice(0, desired).map(ent => ent.id()));
};

// A launch advantage is reevaluated at the objective: losing the melee screen or
// discovering garrisoned defenders cancels the infantry shortcut automatically.
AttackPlan.prototype.expertOvermatchCaptureReady = function(gameState)
{
	return this.expertOvermatchCaptureStatus(gameState).ready;
};

// Report the same safety inputs used by the launch gate, without relaxing it.
AttackPlan.prototype.expertOvermatchCaptureStatus = function(gameState)
{
	if (this.Config.difficulty < difficulty.EXPERT || this.targetPlayer === undefined || !this.unitCollection)
		return { ready: false, blocker: "target-or-army-unavailable" };
	const own = this.unitCollection.toEntityArray ? this.unitCollection.toEntityArray() : [...this.unitCollection.values()];
	const infantry = own.filter(ent => ent && ent.position && ent.position() && ent.hasClass && ent.hasClass("Infantry"));
	const melee = infantry.filter(ent => ent.hasClass("Melee"));
	if (infantry.length < 65 || melee.length < 18)
		return { ready: false, blocker: "infantry-or-melee", infantry: infantry.length, melee: melee.length };
	const pdata = gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[this.targetPlayer];
	const enemyPop = pdata && Number(pdata.popCount);
	if (!Number.isFinite(enemyPop) || enemyPop > infantry.length / 2)
		return { ready: false, blocker: "enemy-population", infantry: infantry.length, melee: melee.length, enemyPop };
	let cc;
	for (const structure of gameState.getEnemyStructures(this.targetPlayer).values())
		if (structure && structure.position && structure.position() && structure.hasClass("CivCentre"))
		{ cc = structure; break; }
	if (!cc)
		return { ready: false, blocker: "enemy-cc-unavailable", infantry: infantry.length, melee: melee.length, enemyPop };
	const radius2 = 80 * 80;
	let defenders = 0, garrison = 0, firing = 0;
	for (const enemy of gameState.getEnemyUnits(this.targetPlayer).values())
		if (enemy && enemy.position && enemy.position() && enemy.attackTypes && enemy.attackTypes() &&
		    SquareVectorDistance(enemy.position(), cc.position()) <= radius2)
			++defenders;
	for (const structure of gameState.getEnemyStructures(this.targetPlayer).values())
		if (structure && structure.position && structure.position() &&
		    SquareVectorDistance(structure.position(), cc.position()) <= radius2)
		{
			if (structure.garrisoned)
				garrison += (structure.garrisoned() || []).length;
			if (structure.hasDefensiveFire && structure.hasDefensiveFire())
				++firing;
		}
	const blocker = firing > 3 ? "firing-structures" : defenders > Math.floor(melee.length / 4) ?
		"cc-defenders" : garrison > Math.floor(melee.length / 6) ? "cc-garrison" : "ready";
	return { ready: blocker === "ready", blocker, infantry: infantry.length, melee: melee.length,
		enemyPop, defenders, defenderLimit: Math.floor(melee.length / 4),
		garrison, garrisonLimit: Math.floor(melee.length / 6), firing };
};

// IT14.45 ram assault state.  Once a ram has actually joined this attack, the CC is
// the strategic objective.  Infantry pressure the perimeter until a ram is close
// enough to participate, then the plan releases the whole army inward.
AttackPlan.prototype.expertRamAssaultState = function(gameState)
{
	const out = { active: false, waiting: false, ready: false, executeCC: false, objective: undefined, objectivePos: undefined, stagingPos: undefined };
	if (this.Config.difficulty < difficulty.EXPERT || !this.isStarted() || this.targetPlayer === undefined)
		return out;
	let cc;
	let ccDist = Infinity;
	const centre = this.unitCollection.getCentrePosition() || this.position || this.rallyPoint || this.targetPos;
	const pdata = gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[this.targetPlayer];
	const enemyPop = pdata ? Math.max(0, Number(pdata.popCount) || 0) : 999;
	const policy = mergePolicy();
	const executeCC = enemyPop > 0 && enemyPop <= policy.expertCCExecutionEnemyPopulation;
	const infantryOvermatch = this.expertInfantryOvermatch && this.expertOvermatchCaptureReady(gameState);
	const decisiveOvermatch = this.unitCollection.length >= 90 && enemyPop > 0 &&
		enemyPop <= Math.floor(this.unitCollection.length * 0.75);
	// IT14.53: a living CC becomes the hard execution objective once the opponent is
	// down to a literal handful of population. IT14.46's garrison-holder cleanup is
	// still valuable, but only AFTER the CC is gone. This prevents rams from spending
	// the final minute on a storehouse/barracks/tower while conquest can be ended now.
	if (executeCC || infantryOvermatch || decisiveOvermatch)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !struct.hasClass("CivCentre") || !this.isValidTarget(struct))
				continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < ccDist) { ccDist = dist; cc = struct; }
		}
	if (!cc && enemyPop > 0 && enemyPop <= policy.expertCleanupEnemyPopulation)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !this.isValidTarget(struct) || !struct.isGarrisonHolder ||
			    !struct.isGarrisonHolder() || !struct.garrisoned || !(struct.garrisoned() || []).length)
				continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < ccDist) { ccDist = dist; cc = struct; }
		}
	if (!cc)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !struct.hasClass("CivCentre") || !this.isValidTarget(struct))
				continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < ccDist) { ccDist = dist; cc = struct; }
		}
	if (!cc)
	{
		this.expertRamHoldSince = undefined;
		this.expertRamHoldLogged = false;
		return out;
	}
	const rams = [];
	for (const ent of gameState.getOwnUnits().values())
	{
		if (!ent || !ent.position() || !ent.hasClass("Siege") ||
		    !(ent.hasClass("Ram") || String(ent.genericName && ent.genericName() || "").toLowerCase().includes("ram")))
			continue;
		const plan = ent.getMetadata(PlayerID, "plan");
		if (plan === this.name)
			rams.push(ent);
	}
	if (!rams.length)
	{
		this.expertRamHoldSince = undefined;
		this.expertRamHoldLogged = false;
		if (infantryOvermatch || decisiveOvermatch)
		{
			this.target = cc;
			this.targetPos = cc.position();
			out.active = true;
			out.ready = true;
			out.executeCC = true;
			out.objective = cc;
			out.objectivePos = cc.position();
		}
		return out;
	}
	// A ram in the plan turns the CC into the shared strategic objective.  The
	// infantry-side update below prevents the foot army from diving too soon.
	this.target = cc;
	this.targetPlayer = cc.owner();
	this.targetPos = cc.position();
	out.active = true;
	out.objective = cc;
	out.objectivePos = cc.position();
	// At execution population there is no reason to wait on the old perimeter staging
	// choreography. Rams and infantry commit to the CC together immediately.
	if (executeCC || infantryOvermatch || decisiveOvermatch)
	{
		out.ready = true;
		out.executeCC = true;
		this.expertRamHoldSince = undefined;
		this.expertRamHoldLogged = false;
		if (this.expertRamExecutionObjective !== cc.id())
		{
			this.expertRamExecutionObjective = cc.id();
			aiWarn("[EXPERT-RAM] execute-cc plan=" + this.name + " rams=" + rams.length +
				" enemyPop=" + enemyPop + " objective=" + cc.id());
		}
		return out;
	}
	this.expertRamExecutionObjective = undefined;
	const arrival2 = Math.pow(Number(policy.expertRamArrivalRadius) || 65, 2);
	let nearest = Infinity;
	for (const ram of rams)
		nearest = Math.min(nearest, SquareVectorDistance(ram.position(), out.objectivePos));
	out.ready = nearest <= arrival2;
	const now = Number(gameState.ai.elapsedTime) || 0;
	if (out.ready)
	{
		if (this.expertRamHoldLogged)
			aiWarn("[EXPERT-RAM] assault-ready plan=" + this.name + " rams=" + rams.length + " objective=" + cc.id());
		this.expertRamHoldSince = undefined;
		this.expertRamHoldLogged = false;
		return out;
	}
	if (!Number.isFinite(this.expertRamHoldSince))
		this.expertRamHoldSince = now;
	const maxHold = Math.max(20, Number(policy.expertRamStagingMaxHoldSeconds) || 75);
	if (now - this.expertRamHoldSince > maxHold)
	{
		out.waiting = false;
		return out;
	}
	out.waiting = true;
	const stageDistance = Math.max(50, Number(policy.expertRamStagingDistance) || 88);
	let dx = centre ? centre[0] - out.objectivePos[0] : 1;
	let dz = centre ? centre[1] - out.objectivePos[1] : 0;
	let len = Math.hypot(dx, dz);
	if (!len && this.rallyPoint)
	{
		dx = this.rallyPoint[0] - out.objectivePos[0];
		dz = this.rallyPoint[1] - out.objectivePos[1];
		len = Math.hypot(dx, dz);
	}
	if (!len) { dx = 1; dz = 0; len = 1; }
	out.stagingPos = [out.objectivePos[0] + dx / len * stageDistance,
		out.objectivePos[1] + dz / len * stageDistance];
	if (!this.expertRamHoldLogged)
	{
		this.expertRamHoldLogged = true;
		aiWarn("[EXPERT-RAM] perimeter-hold plan=" + this.name + " rams=" + rams.length +
			" objective=" + cc.id() + " stage=" + Math.round(out.stagingPos[0]) + "," + Math.round(out.stagingPos[1]));
	}
	return out;
};

// IT14.49: remember defended CC/tower zones even while garrisoned units briefly
// pop out and duck back in. Infantry should fight those units outside the umbrella,
// not immediately resume attacking the holder.
AttackPlan.prototype.expertDefensiveThreatState = function(gameState)
{
	const out = { active: false, recent: false, structure: undefined, nearbyCombat: 0 };
	if (this.Config.difficulty < difficulty.EXPERT || !this.isStarted() || this.targetPlayer === undefined)
		return out;
	const centre = this.unitCollection.getCentrePosition() || this.position || this.targetPos;
	if (!centre)
		return out;
	const policy = mergePolicy();
	const radius2 = Math.pow(Number(policy.expertRushDefensiveThreatRadius) || 90, 2);
	const dangerousStructures = [];
	for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
	{
		if (!struct || !struct.position() || SquareVectorDistance(struct.position(), centre) > radius2)
			continue;
		const dangerous = struct.hasClass("CivCentre") || struct.hasClass("Tower") || struct.hasClass("WallTower") ||
			struct.hasClass("Fortress") || struct.hasDefensiveFire && struct.hasDefensiveFire();
		if (!dangerous)
			continue;
		dangerousStructures.push(struct);
		const garrisoned = struct.isGarrisonHolder && struct.isGarrisonHolder() && struct.garrisoned ? (struct.garrisoned() || []).length : 0;
		if (garrisoned > 0)
		{
			out.active = true;
			out.structure = struct;
		}
	}
	const combatNearDefense = new Set();
	if (dangerousStructures.length)
		for (const enemy of gameState.getEnemyUnits(this.targetPlayer).values())
		{
			if (!enemy || !enemy.position() || !(enemy.attackTypes && enemy.attackTypes()))
				continue;
			for (const struct of dangerousStructures)
				if (SquareVectorDistance(enemy.position(), struct.position()) <= 45 * 45)
				{
					combatNearDefense.add(enemy.id());
					if (!out.structure) out.structure = struct;
					out.active = true;
					break;
				}
		}
	out.nearbyCombat = combatNearDefense.size;
	const now = Number(gameState.ai.elapsedTime) || 0;
	if (out.active)
		this.expertDefensiveThreatUntil = now + (Number(policy.expertRecentGarrisonThreatSeconds) || 25);
	out.recent = out.active || now < (Number(this.expertDefensiveThreatUntil) || -99999);
	return out;
};

AttackPlan.prototype.maintainExpertInfantryScreen = function(gameState)
{
	if (this.Config.difficulty < difficulty.EXPERT || !this.isStarted() || !this.targetPos || this.hasExpertBuildingSiegeUnits())
		return 0;
	const policy = mergePolicy();
	const now = Number(gameState.ai.elapsedTime) || 0;
	if (now - (Number(this.expertLastScreenUpdate) || -99999) < (Number(policy.expertRangedScreenUpdateSeconds) || 3))
		return 0;
	this.expertLastScreenUpdate = now;
	// IT15.8.39: screening is formation maintenance, not an objective.  When the
	// local enemy combat screen is negligible it must not pull dozens of ranged
	// units backward from a CC/tower finish.
	const localCentre = this.unitCollection.getCentrePosition && this.unitCollection.getCentrePosition() || this.position;
	let localEnemyCombat = 0;
	if (localCentre && this.targetPlayer !== undefined)
		for (const enemy of gameState.getEnemyUnits(this.targetPlayer).values())
			if (enemy && enemy.position && enemy.position() && enemy.attackTypes && enemy.attackTypes() &&
			    SquareVectorDistance(enemy.position(), localCentre) <= 70 * 70)
				++localEnemyCombat;
	if (localEnemyCombat < 3)
		return 0;
	const melee = [], ranged = [];
	for (const ent of this.unitCollection.values())
	{
		if (!ent || !ent.position() || isExpertBuildingSiegeEntity(ent))
			continue;
		if (ent.hasClass("Melee")) melee.push(ent);
		else if (ent.hasClass("Ranged")) ranged.push(ent);
	}
	if (melee.length < 4 || ranged.length < 2)
		return 0;
	const centre = list => [list.reduce((s,e) => s + e.position()[0], 0) / list.length,
		list.reduce((s,e) => s + e.position()[1], 0) / list.length];
	const mc = centre(melee);
	let dx = mc[0] - this.targetPos[0], dz = mc[1] - this.targetPos[1];
	const len = Math.hypot(dx, dz) || 1;
	dx /= len; dz /= len;
	const behind = Number(policy.expertRangedScreenBehindMeleeDistance) || 8;
	const guard = [mc[0] + dx * behind, mc[1] + dz * behind];
	const meleeDistance = Math.sqrt(SquareVectorDistance(mc, this.targetPos));
	const tolerance = Number(policy.expertRangedScreenTolerance) || 4;
	let moved = 0;
	for (const ent of ranged)
	{
		if (hasActiveExpertCombatCommand(ent, now))
			continue;
		const rangedDistance = Math.sqrt(SquareVectorDistance(ent.position(), this.targetPos));
		if (rangedDistance + tolerance >= meleeDistance)
			continue;
		ent.moveToRange(guard[0], guard[1], 0, 5);
		ent.setMetadata(PlayerID, "lastAttackPlanUpdateTime", now);
		++moved;
	}
	if (moved && now - (Number(this.expertLastScreenLog) || -99999) >= 15)
	{
		this.expertLastScreenLog = now;
		aiWarn("[EXPERT-SCREEN] plan=" + this.name + " pulled-ranged=" + moved +
			" melee=" + melee.length + " ranged=" + ranged.length);
	}
	return moved;
};

// IT14.41: add a newly-trained/working unit directly to a battle that is already
// underway. This is intentionally separate from preparation recruitment: once the
// opponent is broken, reinforcements stream forward instead of waiting for another
// full army to assemble at home.
// IT14.43: a broken opponent should not survive because a 50-man blob keeps
// pathing toward one stale/blocked target. Choose another legal conquest target if
// possible; otherwise reissue direct orders to the current target to wake the plan up.
AttackPlan.prototype.forceExpertFinishingRetarget = function(gameState)
{
	if (!this.isStarted() || this.targetPlayer === undefined)
		return false;
	const oldId = this.target && this.target.id();
	this.gameState = gameState;
	this.sameLand = false;
	const candidates = this.defaultTargetFinder(gameState, this.targetPlayer);
	let best;
	let bestDist = Infinity;
	const centre = this.unitCollection.getCentrePosition() || this.position || this.rallyPoint;
	const pdata = gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[this.targetPlayer];
	const enemyPop = pdata ? Math.max(0, Number(pdata.popCount) || 0) : 999;
	const policy = mergePolicy();
	const cleanup = enemyPop > 0 && enemyPop <= policy.expertCleanupEnemyPopulation;
	const executeCC = enemyPop > 0 && enemyPop <= policy.expertCCExecutionEnemyPopulation;
	const brokenObjective = enemyPop > 0 && enemyPop <= (Number(policy.expertBrokenEnemyObjectivePopulation) || 20);
	// IT14.57 strategic finishing objectives. Once the enemy is down around twenty pop,
	// stop spending watchdog retargets on incidental side buildings: kill the CC first,
	// then other ConquestCritical structures, then structures that can actually produce
	// soldiers/champions/siege. The <=8 execution rule remains the hard ram commit.
	if (brokenObjective || executeCC)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !struct.hasClass("CivCentre") || !this.isValidTarget(struct)) continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < bestDist) { bestDist = dist; best = struct; }
		}
	if (brokenObjective && !best)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !struct.hasClass("ConquestCritical") || !this.isValidTarget(struct)) continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < bestDist) { bestDist = dist; best = struct; }
		}
	if (brokenObjective && !best)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !this.isValidTarget(struct) || !struct.trainableEntities) continue;
			let militaryProducer = false;
			try
			{
				for (const type of struct.trainableEntities(gameState.getPlayerCiv(this.targetPlayer)) || [])
				{
					const template = gameState.getTemplate(type);
					if (template && template.hasClasses &&
					    (template.hasClasses(["CitizenSoldier"]) || template.hasClasses(["Champion"]) || template.hasClasses(["Siege"])))
					{ militaryProducer = true; break; }
				}
			}
			catch (e) { militaryProducer = false; }
			if (!militaryProducer) continue;
			const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
			if (dist < bestDist) { bestDist = dist; best = struct; }
		}
	if (cleanup && !best)
	{
		// Visible conquest-critical humans first. If the final humans are hidden, destroy
		// their garrison holder next. This target remains sticky until it dies.
		for (const ent of gameState.getEnemyUnits(this.targetPlayer).values())
		{
			if (!ent || !ent.position() || !ent.hasClass("ConquestCritical") || !this.isValidTarget(ent)) continue;
			const dist = centre ? SquareVectorDistance(ent.position(), centre) : 0;
			if (dist < bestDist) { bestDist = dist; best = ent; }
		}
		if (!best)
			for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
			{
				if (!struct || !struct.position() || !this.isValidTarget(struct) || !struct.isGarrisonHolder ||
				    !struct.isGarrisonHolder() || !struct.garrisoned || !(struct.garrisoned() || []).length) continue;
				const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
				if (dist < bestDist) { bestDist = dist; best = struct; }
			}
		if (!best)
			for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
			{
				if (!struct || !struct.position() || !struct.hasClass("ConquestCritical") || !this.isValidTarget(struct)) continue;
				const dist = centre ? SquareVectorDistance(struct.position(), centre) : 0;
				if (dist < bestDist) { bestDist = dist; best = struct; }
			}
	}
	if (!best)
		for (const struct of gameState.getEnemyStructures(this.targetPlayer).values())
		{
			if (!struct || !struct.position() || !struct.hasClass("CivCentre") || !this.isValidTarget(struct)) continue;
			best = struct; bestDist = -1; break;
		}
	if (!best && candidates && candidates.hasEntities())
		for (const ent of candidates.values())
		{
			if (!ent || !ent.position() || ent.id() === oldId || !this.isValidTarget(ent)) continue;
			const dist = SquareVectorDistance(ent.position(), centre);
			if (dist < bestDist) { bestDist = dist; best = ent; }
		}
	if (best)
	{
		if (brokenObjective && best.id() !== oldId)
			aiWarn("[EXPERT-FINISH] objective-mode plan=" + this.name + " enemyPop=" + enemyPop +
				" target=" + best.id() + (best.hasClass("CivCentre") ? " class=CC" : best.hasClass("ConquestCritical") ? " class=ConquestCritical" : " class=MilitaryProduction"));
		this.target = best;
		this.targetPlayer = best.owner();
		this.targetPos = best.position();
	}
	const target = this.target && gameState.getEntityById(this.target.id()) ? this.target : undefined;
	if (!target || !target.position())
		return false;
	this.targetPos = target.position();
	for (const ent of this.unitCollection.values())
	{
		if (!ent || !ent.position()) continue;
		const capture = allowCapture(gameState, ent, target);
		if (ent.canAttackTarget && ent.canAttackTarget(target, capture))
			ent.attack(target.id(), capture);
		else
			ent.moveToRange(this.targetPos[0], this.targetPos[1], 0, 12);
	}
	return !!best;
};

AttackPlan.prototype.activateExpertOwnedUnit = function(gameState, ent)
{
	if (!this.expertAuthorityOwned || !ent || !ent.position || !ent.position() || !ent.getMetadata ||
	    Number(ent.getMetadata(PlayerID, "plan")) !== Number(this.name))
		return false;
	if (this.unitCollection && this.unitCollection.updateEnt)
		this.unitCollection.updateEnt(ent);
	for (const cat in this.unit || {})
		if (this.unit[cat] && this.unit[cat].updateEnt)
			this.unit[cat].updateEnt(ent);

	const citizenWorker = ent.hasClass && ent.hasClass("CitizenSoldier") && !ent.hasClass("Champion") && !this.isStarted();
	if (citizenWorker)
		return true;

	ent.setMetadata(PlayerID, "role", Worker.ROLE_ATTACK);
	if (this.isStarted())
		ent.setMetadata(PlayerID, "subrole", this.state === "walking" ? Worker.SUBROLE_WALKING : Worker.SUBROLE_ATTACKING);
	else
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_COMPLETING);
	const stance = ent.isPackable && ent.isPackable() ? "standground" : "aggressive";
	if (ent.getStance && ent.setStance && ent.getStance() != stance)
		ent.setStance(stance);
	const rendezvous = this.isStarted() && this.position && Number.isFinite(this.position[0]) && Number.isFinite(this.position[1]) &&
		(this.position[0] !== 0 || this.position[1] !== 0) ? this.position : this.rallyPoint || this.targetPos;
	if (rendezvous && Number.isFinite(rendezvous[0]) && Number.isFinite(rendezvous[1]) && ent.moveToRange)
		ent.moveToRange(rendezvous[0], rendezvous[1], 0, this.isStarted() ? 18 : 12);
	ent.setMetadata(PlayerID, "expertCombatActivatedPlan", this.name);
	return true;
};

AttackPlan.prototype.addExpertReinforcement = function(gameState, ent)
{
	if (!ent || !ent.position() || !this.isStarted() || !this.isAvailableUnit(gameState, ent))
		return false;
	ent.setMetadata(PlayerID, "expertCombatOwnerPlan", this.name);
	ent.setMetadata(PlayerID, "expertCombatOwner", "plan:" + this.name);
	ent.setMetadata(PlayerID, "expertCombatActivatedPlan", this.name);
	ent.setMetadata(PlayerID, "plan", this.name);
	ent.setMetadata(PlayerID, "role", Worker.ROLE_ATTACK);
	ent.setMetadata(PlayerID, "subrole", this.state === "walking" ? Worker.SUBROLE_WALKING : Worker.SUBROLE_ATTACKING);
	const stance = ent.isPackable && ent.isPackable() ? "standground" : "aggressive";
	if (ent.getStance && ent.setStance && ent.getStance() != stance)
		ent.setStance(stance);
	this.unitCollection.updateEnt(ent);
	if (Array.isArray(this.unitCollUpdateArray) && !this.unitCollUpdateArray.includes(ent.id()))
		this.unitCollUpdateArray.push(ent.id());
	const rendezvous = this.position && Number.isFinite(this.position[0]) && Number.isFinite(this.position[1]) &&
		(this.position[0] !== 0 || this.position[1] !== 0) ? this.position : this.targetPos;
	if (rendezvous && Number.isFinite(rendezvous[0]) && Number.isFinite(rendezvous[1]))
		ent.moveToRange(rendezvous[0], rendezvous[1], 0, 18);
	return true;
};

/** Reassign one (at each turn) FastMoving unit to fasten raid preparation. */
AttackPlan.prototype.reassignFastUnit = function(gameState)
{
	for (const ent of this.unitCollection.values())
	{
		if (!ent.position() || ent.getMetadata(PlayerID, "transport") !== undefined)
			continue;
		if (!ent.hasClasses(["FastMoving", "CitizenSoldier"]))
			continue;
		const raid = gameState.ai.HQ.attackManager.getAttackInPreparation(AttackPlan.TYPE_RAID);
		ent.setMetadata(PlayerID, "plan", raid.name);
		this.unitCollection.updateEnt(ent);
		raid.unitCollection.updateEnt(ent);
		return;
	}
};

AttackPlan.prototype.chooseTarget = function(gameState)
{
	if (this.targetPlayer === undefined)
	{
		this.targetPlayer = gameState.ai.HQ.attackManager.getEnemyPlayer(gameState, this);
		if (this.targetPlayer === undefined)
			return false;
	}

	this.target = this.getNearestTarget(gameState, this.rallyPoint);
	if (!this.target)
	{
		if (this.uniqueTargetId)
			return false;

		// may-be all our previous enemey target (if not recomputed here) have been destroyed ?
		this.targetPlayer = gameState.ai.HQ.attackManager.getEnemyPlayer(gameState, this);
		if (this.targetPlayer !== undefined)
			this.target = this.getNearestTarget(gameState, this.rallyPoint);
		if (!this.target)
			return false;
	}
	this.targetPos = this.target.position();
	// redefine a new rally point for this target if we have a base on the same land
	// find a new one on the pseudo-nearest base (dist weighted by the size of the island)
	const targetIndex = getLandAccess(gameState, this.target);
	let rallyIndex = gameState.ai.accessibility.getAccessValue(this.rallyPoint);
	if (targetIndex != rallyIndex)
	{
		let distminSame = Math.min();
		let rallySame;
		let distminDiff = Math.min();
		let rallyDiff;
		for (const base of gameState.ai.HQ.baseManagers())
		{
			const anchor = base.anchor;
			if (!anchor || !anchor.position())
				continue;
			let dist = SquareVectorDistance(anchor.position(), this.targetPos);
			if (base.accessIndex == targetIndex)
			{
				if (dist >= distminSame)
					continue;
				distminSame = dist;
				rallySame = anchor.position();
			}
			else
			{
				dist /= Math.sqrt(gameState.ai.accessibility.regionSize[base.accessIndex]);
				if (dist >= distminDiff)
					continue;
				distminDiff = dist;
				rallyDiff = anchor.position();
			}
		}

		if (rallySame)
		{
			this.rallyPoint = rallySame;
			this.overseas = 0;
		}
		else if (rallyDiff)
		{
			rallyIndex = gameState.ai.accessibility.getAccessValue(rallyDiff);
			this.rallyPoint = rallyDiff;
			const sea = gameState.ai.HQ.getSeaBetweenIndices(gameState, rallyIndex, targetIndex);
			if (sea)
			{
				this.overseas = sea;
				gameState.ai.HQ.navalManager.setMinimalTransportShips(gameState, this.overseas, this.neededShips);
			}
			else
			{
				aiWarn("Petra: " + this.type + " " + this.name + " has an inaccessible target" +
				          " with indices " + rallyIndex + " " + targetIndex + " from " + this.target.templateName());
				return false;
			}
		}
	}
	else if (this.overseas)
		this.overseas = 0;

	return true;
};
/**
 * sameLand true means that we look for a target for which we do not need to take a transport
 */
AttackPlan.prototype.getNearestTarget = function(gameState, position, sameLand)
{
	this.isBlocked = false;
	// Temporary variables needed by isValidTarget
	this.gameState = gameState;
	this.sameLand = sameLand && sameLand > 1 ? sameLand : false;

	let targets;
	if (this.uniqueTargetId)
	{
		targets = new EntityCollection(gameState.sharedScript);
		const ent = gameState.getEntityById(this.uniqueTargetId);
		if (ent)
			targets.addEnt(ent);
	}
	else
	{
		if (this.type === AttackPlan.TYPE_RAID)
			targets = this.raidTargetFinder(gameState);
		else if (this.type === AttackPlan.TYPE_RUSH || this.type === AttackPlan.TYPE_DEFAULT)
		{
			targets = this.rushTargetFinder(gameState, this.targetPlayer);
			if (!targets.hasEntities() && ((this.Config.difficulty >= difficulty.EXPERT ? this.hasExpertBuildingSiegeUnits() : this.hasSiegeUnits()) || this.forced))
				targets = this.defaultTargetFinder(gameState, this.targetPlayer);
		}
		else
			targets = this.defaultTargetFinder(gameState, this.targetPlayer);
	}
	if (!targets.hasEntities())
		return undefined;

	// picking the nearest target
	let target;
	let minDist = Math.min();
	for (const ent of targets.values())
	{
		if (this.targetPlayer == 0 && gameState.getVictoryConditions().has("capture_the_relic") &&
		   (!ent.hasClass("Relic") || gameState.ai.HQ.victoryManager.targetedGaiaRelics.has(ent.id())))
			continue;
		// Do not bother with some pointless targets
		if (!this.isValidTarget(ent))
			continue;
		let dist = SquareVectorDistance(ent.position(), position);
		// In normal attacks, disfavor fields
		if (this.type !== AttackPlan.TYPE_RUSH && this.type !== AttackPlan.TYPE_RAID && ent.hasClass("Field"))
			dist += 100000;
		if (dist < minDist)
		{
			minDist = dist;
			target = ent;
		}
	}
	if (!target)
		return undefined;

	// Check that we can reach this target
	target = this.checkTargetObstruction(gameState, target, position);

	if (!target)
		return undefined;
	if (this.targetPlayer == 0 && gameState.getVictoryConditions().has("capture_the_relic") && target.hasClass("Relic"))
		gameState.ai.HQ.victoryManager.targetedGaiaRelics.set(target.id(), [this.name]);
	// Rushes can change their enemy target if nothing found with the preferred enemy
	// Obstruction also can change the enemy target
	this.targetPlayer = target.owner();
	return target;
};

/**
 * Default target finder aims for conquest critical targets
 * We must apply the *same* selection (isValidTarget) as done in getNearestTarget
 */
AttackPlan.prototype.defaultTargetFinder = function(gameState, playerEnemy)
{
	let targets = new EntityCollection(gameState.sharedScript);
	if (gameState.getVictoryConditions().has("wonder"))
	{
		for (const ent of
			gameState.getEnemyStructures(playerEnemy).filter(filters.byClass("Wonder")).values())
		{
			targets.addEnt(ent);
		}
	}
	if (gameState.getVictoryConditions().has("regicide"))
	{
		for (const ent of gameState.getEnemyUnits(playerEnemy).filter(filters.byClass("Hero"))
			.values())
		{
			targets.addEnt(ent);
		}
	}
	if (gameState.getVictoryConditions().has("capture_the_relic"))
	{
		for (const ent of gameState.updatingGlobalCollection("allRelics",
			filters.byClass("Relic")).filter(relic => relic.owner() == playerEnemy).values())
		{
			targets.addEnt(ent);
		}
	}
	targets = targets.filter(this.isValidTarget, this);
	if (targets.hasEntities())
		return targets;

	const validTargets = gameState.getEnemyStructures(playerEnemy).filter(this.isValidTarget, this);
	targets = validTargets.filter(filters.byClass("CivCentre"));
	if (!targets.hasEntities())
		targets = validTargets.filter(filters.byClass("ConquestCritical"));
	// If there's nothing, attack anything else that's less critical
	if (!targets.hasEntities())
		targets = validTargets.filter(filters.byClass("Town"));
	if (!targets.hasEntities())
		targets = validTargets.filter(filters.byClass("Village"));
	// No buildings, attack anything conquest critical, units included.
	// TODO Should add naval attacks against the last remaining ships.
	if (!targets.hasEntities())
	{
		targets = gameState.getEntities(playerEnemy).filter(filters.byClass("ConquestCritical"))
			.filter(filters.not(filters.byClass("Ship")));
	}
	return targets;
};

AttackPlan.prototype.isValidTarget = function(ent)
{
	if (!ent.position())
		return false;
	if (this.sameLand && getLandAccess(this.gameState, ent) != this.sameLand)
		return false;
	return !ent.decaying() || ent.getDefaultArrow() || ent.isGarrisonHolder() && (ent.garrisoned() || []).length;
};

/** Rush target finder aims at isolated non-defended buildings */
AttackPlan.prototype.rushTargetFinder = function(gameState, playerEnemy)
{
	let targets = new EntityCollection(gameState.sharedScript);
	let buildings;
	if (playerEnemy !== undefined)
		buildings = gameState.getEnemyStructures(playerEnemy).toEntityArray();
	else
		buildings = gameState.getEnemyStructures().toEntityArray();
	if (!buildings.length)
		return targets;

	this.position = this.unitCollection.getCentrePosition();
	if (!this.position)
		this.position = this.rallyPoint;

	// IT14.47: an Expert doctrine rush is economic harassment, not a house-burning
	// expedition.  Take exposed workers first, but do not chase them under a CC/tower.
	// If no safe worker is visible, fall through to exposed production/economic
	// structures below. Stock Petra behavior is unchanged for non-Expert rushes.
	const expertDoctrine = gameState.ai.HQ && gameState.ai.HQ.expertDoctrine;
	if (this.Config.difficulty >= difficulty.EXPERT && expertDoctrine && Number(expertDoctrine.rushes) > 0)
	{
		let workerTarget;
		let workerDist = Infinity;
		const enemyUnits = playerEnemy !== undefined ? gameState.getEnemyUnits(playerEnemy) : gameState.getEnemyUnits();
		for (const worker of enemyUnits.values())
		{
			if (!worker || !worker.position() || !worker.hasClass("Worker") || !this.isValidTarget(worker))
				continue;
			let defended = false;
			for (const defense of buildings)
			{
				if (!defense || !defense.position() || !defense.hasDefensiveFire())
					continue;
				const safeRadius = Math.max(80, Number(mergePolicy().expertRushDefensiveThreatRadius) || 90);
				if (SquareVectorDistance(worker.position(), defense.position()) < safeRadius * safeRadius)
				{
					defended = true;
					break;
				}
			}
			if (defended)
				continue;
			const dist = SquareVectorDistance(worker.position(), this.position);
			if (dist < workerDist)
			{
				workerDist = dist;
				workerTarget = worker;
			}
		}
		if (workerTarget)
		{
			targets.addEnt(workerTarget);
			return targets;
		}
	}

	let target;
	let minDist = Infinity;
	for (const building of buildings)
	{
		if (building.owner() == 0)
			continue;
		if (building.hasDefensiveFire())
			continue;
		if (!this.isValidTarget(building))
			continue;
		const pos = building.position();
		let defended = false;
		for (const defense of buildings)
		{
			if (!defense.hasDefensiveFire())
				continue;
			const dist = SquareVectorDistance(pos, defense.position());
			const safeRadius = Math.max(90, Number(mergePolicy().expertRushDefensiveThreatRadius) || 90);
			if (dist < safeRadius * safeRadius)
			{
				defended = true;
				break;
			}
		}
		if (defended)
			continue;
		let dist = SquareVectorDistance(pos, this.position);
		const expertP1SoftTargetMode = this.Config.difficulty >= difficulty.EXPERT &&
			((expertDoctrine && Number(expertDoctrine.rushes) > 0) ||
			 (gameState.currentPhase && gameState.currentPhase() === 1));
		if (expertP1SoftTargetMode)
		{
			// IT14.69: this applies to the P2-Tech-Push P1 reserve failsafe too. Without
			// siege, a superior infantry army should erase exposed production/dropsites
			// rather than wasting its winning window on a Civic Centre strongpoint.
			// Prefer production and economic infrastructure to arbitrary housing.
			if (building.hasClass("Barracks") || building.hasClass("Stable") || building.hasClass("Market") ||
			    building.hasClass("Farmstead") || building.hasClass("Storehouse"))
				dist -= 12000;
			else if (building.hasClass("House"))
				dist += 18000;
			else if (building.hasClass("Field"))
				dist += 26000;
		}
		if (dist > minDist)
			continue;
		minDist = dist;
		target = building;
	}
	if (target)
		targets.addEnt(target);

	if (!targets.hasEntities() && this.type === AttackPlan.TYPE_RUSH && playerEnemy)
		targets = this.rushTargetFinder(gameState);

	return targets;
};

/** Raid target finder aims at destructing foundations from which our defenseManager has attacked the builders */
AttackPlan.prototype.raidTargetFinder = function(gameState)
{
	const targets = new EntityCollection(gameState.sharedScript);
	for (const targetId of gameState.ai.HQ.defenseManager.targetList)
	{
		const target = gameState.getEntityById(targetId);
		if (target && target.position())
			targets.addEnt(target);
	}
	return targets;
};

/**
 * Check that we can have a path to this target
 * otherwise we may be blocked by walls and try to react accordingly
 * This is done only when attacker and target are on the same land
 */
AttackPlan.prototype.checkTargetObstruction = function(gameState, target, position)
{
	if (getLandAccess(gameState, target) != gameState.ai.accessibility.getAccessValue(position))
		return target;

	const targetPos = target.position();
	const startPos = { "x": position[0], "y": position[1] };
	const endPos = { "x": targetPos[0], "y": targetPos[1] };
	let blocker;
	const path = Engine.ComputePath(startPos, endPos, gameState.getPassabilityClassMask("default"));
	if (!path.length)
		return undefined;

	const pathPos = [path[0].x, path[0].y];
	const dist = VectorDistance(pathPos, targetPos);
	const radius = target.obstructionRadius().max;
	for (const struct of gameState.getEnemyStructures().values())
	{
		if (!struct.position() || !struct.get("Obstruction") || struct.hasClass("Field"))
			continue;
		// we consider that we can reach the target, but nonetheless check that we did not cross any enemy gate
		if (dist < radius + 10 && !struct.hasClass("Gate"))
			continue;
		// Check that we are really blocked by this structure, i.e. advancing by 1+0.8(clearance)m
		// in the target direction would bring us inside its obstruction.
		const structPos = struct.position();
		const x = pathPos[0] - structPos[0] + 1.8 * (targetPos[0] - pathPos[0]) / dist;
		const y = pathPos[1] - structPos[1] + 1.8 * (targetPos[1] - pathPos[1]) / dist;

		if (struct.get("Obstruction/Static"))
		{
			if (!struct.angle())
				continue;
			const angle = struct.angle();
			const width = +struct.get("Obstruction/Static/@width");
			const depth = +struct.get("Obstruction/Static/@depth");
			const cosa = Math.cos(angle);
			const sina = Math.sin(angle);
			const u = x * cosa - y * sina;
			const v = x * sina + y * cosa;
			if (Math.abs(u) < width/2 && Math.abs(v) < depth/2)
			{
				blocker = struct;
				break;
			}
		}
		else if (struct.get("Obstruction/Obstructions"))
		{
			if (!struct.angle())
				continue;
			const angle = struct.angle();
			let width = +struct.get("Obstruction/Obstructions/Door/@width");
			let depth = +struct.get("Obstruction/Obstructions/Door/@depth");
			const doorHalfWidth = width / 2;
			width += +struct.get("Obstruction/Obstructions/Left/@width");
			depth = Math.max(depth, +struct.get("Obstruction/Obstructions/Left/@depth"));
			width += +struct.get("Obstruction/Obstructions/Right/@width");
			depth = Math.max(depth, +struct.get("Obstruction/Obstructions/Right/@depth"));
			const cosa = Math.cos(angle);
			const sina = Math.sin(angle);
			const u = x * cosa - y * sina;
			const v = x * sina + y * cosa;
			if (Math.abs(u) < width/2 && Math.abs(v) < depth/2)
			{
				blocker = struct;
				break;
			}
			// check that the path does not cross this gate (could happen if not locked)
			for (let i = 1; i < path.length; ++i)
			{
				const u1 = (path[i-1].x - structPos[0]) * cosa - (path[i-1].y - structPos[1]) * sina;
				const v1 = (path[i-1].x - structPos[0]) * sina + (path[i-1].y - structPos[1]) * cosa;
				const u2 = (path[i].x - structPos[0]) * cosa - (path[i].y - structPos[1]) * sina;
				const v2 = (path[i].x - structPos[0]) * sina + (path[i].y - structPos[1]) * cosa;
				if (v1 * v2 < 0)
				{
					const u0 = (u1*v2 - u2*v1) / (v2-v1);
					if (Math.abs(u0) > doorHalfWidth)
						continue;
					blocker = struct;
					break;
				}
			}
			if (blocker)
				break;
		}
		else if (struct.get("Obstruction/Unit"))
		{
			const r = +struct.get("Obstruction/Unit/@radius");
			if (x*x + y*y < r*r)
			{
				blocker = struct;
				break;
			}
		}
	}

	if (blocker)
	{
		this.isBlocked = true;
		return blocker;
	}

	return target;
};

AttackPlan.prototype.getPathToTarget = function(gameState, fixedRallyPoint = false)
{
	const startAccess = gameState.ai.accessibility.getAccessValue(this.rallyPoint);
	const endAccess = getLandAccess(gameState, this.target);
	if (startAccess != endAccess)
		return false;

	Engine.ProfileStart("AI Compute path");
	const startPos = { "x": this.rallyPoint[0], "y": this.rallyPoint[1] };
	const endPos = { "x": this.targetPos[0], "y": this.targetPos[1] };
	const path = Engine.ComputePath(startPos, endPos, gameState.getPassabilityClassMask("large"));
	this.path = [];
	this.path.push(this.targetPos);
	for (const p in path)
		this.path.push([path[p].x, path[p].y]);
	this.path.push(this.rallyPoint);
	this.path.reverse();
	// Change the rally point to something useful
	if (!fixedRallyPoint)
		this.setRallyPoint(gameState);
	Engine.ProfileStop();

	return true;
};

/** Set rally point at the border of our territory */
AttackPlan.prototype.setRallyPoint = function(gameState)
{
	for (let i = 0; i < this.path.length; ++i)
	{
		if (gameState.ai.HQ.territoryMap.getOwner(this.path[i]) === PlayerID)
			continue;

		if (i === 0)
			this.rallyPoint = this.path[0];
		else if (i > 1 && gameState.ai.HQ.isDangerousLocation(gameState, this.path[i-1], 20))
		{
			this.rallyPoint = this.path[i-2];
			this.path.splice(0, i-2);
		}
		else
		{
			this.rallyPoint = this.path[i-1];
			this.path.splice(0, i-1);
		}
		break;
	}
};

/**
 * Executes the attack plan, after this is executed the update function will be run every turn
 * If we're here, it's because we have enough units.
 */
AttackPlan.prototype.StartAttack = function(gameState)
{
	if (this.expertAuthorityOwned && !this.expertLaunchAuthorized)
	{
		aiWarn("[EXPERT-AUTH-INVARIANT] blocked unauthorized StartAttack plan=" + this.name);
		return false;
	}
	if (this.Config.debug > 1)
		aiWarn("start attack " + this.name + " with type " + this.type);

	// if our target was destroyed during preparation, choose a new one
	if ((this.targetPlayer === undefined || !this.target || !gameState.getEntityById(this.target.id())) &&
	    !this.chooseTarget(gameState))
		return false;

	// erase our queue. This will stop any leftover unit from being trained.
	this.removeQueues(gameState);

	for (const ent of this.unitCollection.values())
	{
		ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_WALKING);
		const stance = ent.isPackable() ? "standground" : "aggressive";
		if (ent.getStance() != stance)
			ent.setStance(stance);
	}

	const rallyAccess = gameState.ai.accessibility.getAccessValue(this.rallyPoint);
	const targetAccess = getLandAccess(gameState, this.target);
	if (this.expertAuthorityOwned)
		this.expertAuthorityState = "LAUNCHED";
	if (rallyAccess == targetAccess)
	{
		if (!this.path)
			this.getPathToTarget(gameState, true);
		if (!this.path || !this.path[0][0] || !this.path[0][1])
			return false;
		this.overseas = 0;
		this.state = "walking";
		this.unitCollection.moveToRange(this.path[0][0], this.path[0][1], 0, 15);
	}
	else
	{
		this.overseas = gameState.ai.HQ.getSeaBetweenIndices(gameState, rallyAccess, targetAccess);
		if (!this.overseas)
			return false;
		this.state = "transporting";
		// TODO require a global transport for the collection,
		// and put back its state to "walking" when the transport is finished
		for (const ent of this.unitCollection.values())
			gameState.ai.HQ.navalManager.requireTransport(gameState, ent, rallyAccess, targetAccess, this.targetPos);
	}
	return true;
};

/** Runs every turn after the attack is executed */
AttackPlan.prototype.update = function(gameState, events)
{
	if (!this.unitCollection.hasEntities())
		return 0;

	Engine.ProfileStart("Update Attack");

	this.position = this.unitCollection.getCentrePosition();

	// we are transporting our units, let's wait
	// TODO instead of state "arrived", made a state "walking" with a new path
	if (this.state == "transporting")
		this.UpdateTransporting(gameState, events);

	if (!this.position)
	{
		Engine.ProfileStop();
		return this.unitCollection.length;
	}

	if (this.state == "walking" && !this.UpdateWalking(gameState, events))
	{
		Engine.ProfileStop();
		return 0;
	}

	if (this.state === AttackPlan.STATE_ARRIVED)
	{
		// let's proceed on with whatever happens now.
		this.state = "";
		this.startingAttack = true;
		this.unitCollection.forEach(ent => {
			ent.stopMoving();
			ent.setMetadata(PlayerID, "subrole", Worker.SUBROLE_ATTACKING);
		});
		if (this.type === AttackPlan.TYPE_RUSH)   // try to find a better target for rush
		{
			const newtarget = this.getNearestTarget(gameState, this.position);
			if (newtarget)
			{
				this.target = newtarget;
				this.targetPos = this.target.position();
			}
		}
	}

	// basic state of attacking.
	if (this.state == "")
	{
		// First update the target and/or its position if needed
		if (!this.UpdateTarget(gameState))
		{
			Engine.ProfileStop();
			return false;
		}

		const time = gameState.ai.elapsedTime;
		const attackedByStructure = {};
		const threateningStructures = {};
		for (const evt of events.Attacked)
		{
			if (!this.unitCollection.hasEntId(evt.target))
				continue;
			const attacker = gameState.getEntityById(evt.attacker);
			const ourUnit = gameState.getEntityById(evt.target);
			if (!ourUnit || !ourUnit.position() || !attacker || !attacker.position())
				continue;
			if (!attacker.hasClass("Unit"))
			{
				attackedByStructure[evt.target] = true;
				threateningStructures[attacker.id()] = true;
				continue;
			}
			if (this.Config.difficulty >= difficulty.EXPERT ? isExpertBuildingSiegeEntity(ourUnit) : isSiegeUnit(ourUnit))
			{	// if our actual building-siege units are attacked, we'll send some units to deal with enemies.
				const collec = this.unitCollection.filter(filters.not(filters.byClass("Siege")))
					.filterNearest(ourUnit.position(), 5);
				for (const ent of collec.values())
				{
					if (this.Config.difficulty >= difficulty.EXPERT ? isExpertBuildingSiegeEntity(ent) : isSiegeUnit(ent))
						continue;

					const shouldCapture = allowCapture(gameState, ent, attacker);
					if (!ent.canAttackTarget(attacker, shouldCapture))
						continue;
					ent.attack(attacker.id(), shouldCapture);
					ent.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
				}
				// And if this attacker is a non-ranged siege unit and our unit also, attack it
				if (isSiegeUnit(attacker) && attacker.hasClass("Melee") &&
					ourUnit.hasClass("Melee") && ourUnit.canAttackTarget(attacker,
					allowCapture(gameState, ourUnit, attacker)))
				{
					ourUnit.attack(attacker.id(), allowCapture(gameState, ourUnit, attacker));
					ourUnit.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
				}
			}
			else
			{
				if (this.isBlocked && !ourUnit.hasClass("Ranged") && attacker.hasClass("Ranged"))
				{
					// do not react if our melee units are attacked by ranged one and we are blocked by walls
					// TODO check that the attacker is from behind the wall
					continue;
				}
				else if (isSiegeUnit(attacker))
				{	// if our unit is attacked by a siege unit, we'll send some melee units to help it.
					const collec = this.unitCollection.filter(filters.byClass("Melee"))
						.filterNearest(ourUnit.position(), 5);
					for (const ent of collec.values())
					{
						const shouldCapture = allowCapture(gameState, ent, attacker);
						if (!ent.canAttackTarget(attacker, shouldCapture))
							continue;
						ent.attack(attacker.id(), shouldCapture);
						ent.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
					}
				}
				else
				{
					// Look first for nearby units to help us if possible
					const collec = this.unitCollection.filterNearest(ourUnit.position(), 2);
					for (const ent of collec.values())
					{
						const shouldCapture = allowCapture(gameState, ent, attacker);
						if ((this.Config.difficulty >= difficulty.EXPERT ? isExpertBuildingSiegeEntity(ent) : isSiegeUnit(ent)) ||
							!ent.canAttackTarget(attacker, shouldCapture))
							continue;
						const orderData = ent.unitAIOrderData();
						if (orderData && orderData.length && orderData[0].target)
						{
							if (orderData[0].target === attacker.id())
								continue;
							const target = gameState.getEntityById(orderData[0].target);
							if (target && !target.hasClasses(["Structure", "Support"]))
								continue;
						}
						ent.attack(attacker.id(), shouldCapture);
						ent.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
					}
					// Then the unit under attack: abandon its target (if it was a structure or a support) and retaliate
					// also if our unit is attacking a range unit and the attacker is a melee unit, retaliate
					const orderData = ourUnit.unitAIOrderData();
					if (orderData && orderData.length && orderData[0].target)
					{
						if (orderData[0].target === attacker.id())
							continue;
						const target = gameState.getEntityById(orderData[0].target);
						if (target && !target.hasClasses(["Structure", "Support"]))
						{
							if (!target.hasClass("Ranged") || !attacker.hasClass("Melee"))
								continue;
						}
					}
					const shouldCapture = allowCapture(gameState, ourUnit, attacker);
					if (ourUnit.canAttackTarget(attacker, shouldCapture))
					{
						ourUnit.attack(attacker.id(), shouldCapture);
						ourUnit.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
					}
				}
			}
		}

		const expertRamAssault = this.expertRamAssaultState(gameState);
		const enemyUnits = gameState.getEnemyUnits(this.targetPlayer);
		const enemyStructures = gameState.getEnemyStructures(this.targetPlayer);
		const expertDefenseThreat = this.expertDefensiveThreatState(gameState);
		if (this.expertInfantryOvermatch && expertRamAssault.active &&
		    this.expertOvermatchCaptureReady(gameState))
			expertDefenseThreat.recent = false;
		// An uncontested firing tower is a combat objective, not terrain to wait beside.
		// Commit the existing army to one tower at a time while keeping the CC execution
		// order and nearby enemy units ahead of it. A thin army still uses the perimeter.
		// Keep expertExposedTower's established "CC execution overrides tower" contract;
		// the explicit false here only discovers a target for the bounded suppression squad.
		const exposedTower = this.expertExposedTower(gameState, enemyUnits, enemyStructures, false);
		const towerSuppressionIds = this.expertTowerSuppressionSquad(gameState, exposedTower, enemyUnits);
		if (!this.expertDecisiveTowerCapture)
			this.maintainExpertInfantryScreen(gameState);
		if (exposedTower)
			for (const ent of this.unitCollection.values())
				if (towerSuppressionIds.has(ent.id()))
					ownExpertCombatCommand(ent, this.expertDecisiveTowerCapture ? "tower-capture" : "tower-suppression", time);
		else
			for (const ent of this.unitCollection.values())
				if (ent.getMetadata && String(ent.getMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER) || "").startsWith("tower-"))
				{
					ent.setMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER, undefined);
					ent.setMetadata(PlayerID, EXPERT_COMBAT_COMMAND_UNTIL, undefined);
				}
		if (exposedTower && this.expertLastTowerSuppressionTarget !== exposedTower.id())
		{
			this.expertLastTowerSuppressionTarget = exposedTower.id();
			aiWarn("[EXPERT-TOWER] " + (this.expertDecisiveTowerCapture ? "capture-lock" : "suppress") +
				" plan=" + this.name + " tower=" + exposedTower.id() + " capturers=" + towerSuppressionIds.size +
				" screen=" + this.expertTowerScreenIds.size + " army=" + this.unitCollection.length);
		}
		// If a no-siege infantry plan somehow inherited a defended CC/tower as its
		// strategic target, immediately look again for exposed workers/production.
		if (!this.expertDecisiveTowerCapture && expertDefenseThreat.recent && !expertRamAssault.active && this.target && this.target.hasClass("Structure") &&
		    (this.target.hasClass("CivCentre") || this.target.hasClass("Tower") || this.target.hasClass("WallTower") ||
		     this.target.hasClass("Fortress") || this.target.hasDefensiveFire && this.target.hasDefensiveFire()))
		{
			const safer = this.getNearestTarget(gameState, this.position);
			if (safer && !(safer.hasClass("CivCentre") || safer.hasClass("Tower") || safer.hasClass("WallTower") || safer.hasClass("Fortress")))
			{
				this.target = safer;
				this.targetPlayer = safer.owner();
				this.targetPos = safer.position();
			}
			else if (expertDefenseThreat.structure && expertDefenseThreat.structure.position())
			{
				const danger = expertDefenseThreat.structure.position();
				let dx = this.position[0] - danger[0], dz = this.position[1] - danger[1];
				const len = Math.hypot(dx, dz) || 1;
				const hold = (Number(mergePolicy().expertRushDefensiveThreatRadius) || 90) + 8;
				this.targetPos = [danger[0] + dx / len * hold, danger[1] + dz / len * hold];
				const now = Number(gameState.ai.elapsedTime) || 0;
				if (now - (Number(this.expertLastDefenseHoldLog) || -99999) >= 15)
				{
					this.expertLastDefenseHoldLog = now;
					aiWarn("[EXPERT-THREAT] perimeter-hold plan=" + this.name +
						" structure=" + expertDefenseThreat.structure.id() +
						" nearbyCombat=" + expertDefenseThreat.nearbyCombat);
				}
			}
		}

		// Count the number of times an enemy is targeted, to prevent all units to follow the same target
		const unitTargets = {};
		for (const ent of this.unitCollection.values())
		{
			if (ent.hasClass("Ship"))	// TODO What to do with ships
				continue;
			const orderData = ent.unitAIOrderData();
			if (!orderData || !orderData.length || !orderData[0].target)
				continue;
			const targetId = orderData[0].target;
			const target = gameState.getEntityById(targetId);
			if (!target || target.hasClass("Structure"))
				continue;
			if (!(targetId in unitTargets))
			{
				if (isSiegeUnit(target) || target.hasClass("Hero"))
					unitTargets[targetId] = -8;
				else if (target.hasClasses(["Champion", "Ship"]))
					unitTargets[targetId] = -5;
				else
					unitTargets[targetId] = -3;
			}
			++unitTargets[targetId];
		}
		const veto = {};
		for (const target in unitTargets)
			if (unitTargets[target] > 0)
				veto[target] = true;

		let targetClassesUnit;
		let targetClassesSiege;
		if (this.type === AttackPlan.TYPE_RUSH)
			targetClassesUnit = { "attack": ["Unit", "Structure"], "avoid": ["Palisade", "Wall", "Tower", "Fortress"], "vetoEntities": veto };
		else
		{
			if (this.target.hasClass("Fortress"))
				targetClassesUnit = { "attack": ["Unit", "Structure"], "avoid": ["Palisade", "Wall"], "vetoEntities": veto };
			else if (this.target.hasClasses(["Palisade", "Wall"]))
				targetClassesUnit = { "attack": ["Unit", "Structure"], "avoid": ["Fortress"], "vetoEntities": veto };
			else
				targetClassesUnit = { "attack": ["Unit", "Structure"], "avoid": ["Palisade", "Wall", "Fortress"], "vetoEntities": veto };
		}
		if (this.target.hasClass("Structure"))
			targetClassesSiege = { "attack": ["Structure"], "avoid": [], "vetoEntities": veto };
		else
			targetClassesSiege = { "attack": ["Unit", "Structure"], "avoid": [], "vetoEntities": veto };

		// do not loose time destroying buildings which do not help enemy's defense and can be easily captured later
		if (this.target.hasDefensiveFire())
		{
			targetClassesUnit.avoid = targetClassesUnit.avoid.concat("House", "Storehouse", "Farmstead", "Field", "Forge");
			targetClassesSiege.avoid = targetClassesSiege.avoid.concat("House", "Storehouse", "Farmstead", "Field", "Forge");
		}
		if (expertRamAssault.waiting || expertDefenseThreat.recent)
			targetClassesUnit.avoid = targetClassesUnit.avoid.concat("CivCentre", "Tower", "WallTower", "Fortress");
		if (this.Config.difficulty >= difficulty.EXPERT && !expertRamAssault.active)
		{
			const pdata = gameState.sharedScript && gameState.sharedScript.playersData && gameState.sharedScript.playersData[this.targetPlayer];
			const enemyPop = pdata ? Math.max(0, Number(pdata.popCount) || 0) : 999;
			if (enemyPop > mergePolicy().expertCleanupEnemyPopulation)
				targetClassesUnit.avoid = targetClassesUnit.avoid.concat("CivCentre", "Tower", "WallTower", "Fortress");
		}

		if (this.unitCollUpdateArray === undefined || !this.unitCollUpdateArray.length)
			this.unitCollUpdateArray = this.unitCollection.toIdArray();

		// Let's check a few units each time we update (currently 10) except when attack starts
		const lgth = this.unitCollUpdateArray.length < 15 || this.startingAttack ? this.unitCollUpdateArray.length : 10;
		for (let check = 0; check < lgth; check++)
		{
			const ent = gameState.getEntityById(this.unitCollUpdateArray[check]);
			if (!ent || !ent.position())
				continue;
			const commandOwner = ent.getMetadata && ent.getMetadata(PlayerID, EXPERT_COMBAT_COMMAND_OWNER);
			const commandActive = hasActiveExpertCombatCommand(ent, time);
			// Objective ownership is exclusive.  Refresh the tower squad directly here;
			// capture/enemy-combat orders come from AttackManager and survive this pass.
			if (commandActive && (commandOwner === "tower-suppression" || commandOwner === "tower-capture") && exposedTower &&
			    towerSuppressionIds.has(ent.id()) && ent.canAttackTarget(exposedTower, allowCapture(gameState, ent, exposedTower)))
			{
				const orders = ent.unitAIOrderData ? ent.unitAIOrderData() || [] : [];
				if (!orders.length || Number(orders[0].target) !== Number(exposedTower.id()))
					ent.attack(exposedTower.id(), allowCapture(gameState, ent, exposedTower));
				ownExpertCombatCommand(ent, commandOwner, time);
				continue;
			}
			if (commandActive)
				continue;
			// Do not reassign units which have reacted to an attack in that same turn
			if (ent.getMetadata(PlayerID, "lastAttackPlanUpdateTime") == time)
				continue;

			let targetId;
			const orderData = ent.unitAIOrderData();
			if (orderData && orderData.length && orderData[0].target)
				targetId = orderData[0].target;

			// update the order if needed
			let needsUpdate = false;
			let maybeUpdate = false;
			const siegeUnit = this.Config.difficulty >= difficulty.EXPERT ? isExpertBuildingSiegeEntity(ent) : isSiegeUnit(ent);
			if (ent.isIdle())
				needsUpdate = true;
			else if (siegeUnit && targetId)
			{
				const target = gameState.getEntityById(targetId);
				if (!target || gameState.isPlayerAlly(target.owner()))
					needsUpdate = true;
				else if (unitTargets[targetId] && unitTargets[targetId] > 0)
				{
					needsUpdate = true;
					--unitTargets[targetId];
				}
				else if (!target.hasClass("Structure"))
					maybeUpdate = true;
			}
			else if (targetId)
			{
				const target = gameState.getEntityById(targetId);
				if (!target || gameState.isPlayerAlly(target.owner()))
					needsUpdate = true;
				else if (exposedTower && towerSuppressionIds.has(ent.id()) &&
				    target.hasClass("Structure") && target.id() !== exposedTower.id())
					needsUpdate = true;
				else if (expertRamAssault.executeCC && target.hasClass("Structure") &&
				    (!expertRamAssault.objective || target.id() !== expertRamAssault.objective.id()))
					needsUpdate = true;
				else if (unitTargets[targetId] && unitTargets[targetId] > 0)
				{
					needsUpdate = true;
					--unitTargets[targetId];
				}
				else if ((expertRamAssault.waiting || expertDefenseThreat.recent) && target.hasClass("Structure") &&
				    (target.hasClass("CivCentre") || target.hasClass("Fortress") || target.hasClass("Tower") ||
				     target.hasClass("WallTower") || target.hasDefensiveFire && target.hasDefensiveFire()))
					maybeUpdate = true;
				else if (target.hasClass("Ship") && !ent.hasClass("Ship"))
					maybeUpdate = true;
				else if (attackedByStructure[ent.id()] && target.hasClass("Field"))
					maybeUpdate = true;
				else if (!ent.hasClass("FastMoving") && !ent.hasClass("Ranged") &&
					target.hasClass("Civilian") && target.unitAIState().split(".")[1] == "FLEEING")
					maybeUpdate = true;
			}
			else if (exposedTower && towerSuppressionIds.has(ent.id()) && ent.position() &&
			    SquareVectorDistance(ent.position(), exposedTower.position()) <= 75 * 75 &&
			    !(ent.unitAIState && String(ent.unitAIState()).includes(".COMBAT.")))
				maybeUpdate = true;

			// don't update too soon if not necessary
			if (!needsUpdate)
			{
				if (!maybeUpdate)
					continue;
				const deltat = ent.unitAIState() === "INDIVIDUAL.COMBAT.APPROACHING" ? 10 : 5;
				const lastAttackPlanUpdateTime = ent.getMetadata(PlayerID, "lastAttackPlanUpdateTime");
				if (lastAttackPlanUpdateTime && time - lastAttackPlanUpdateTime < deltat)
					continue;
			}
			ent.setMetadata(PlayerID, "lastAttackPlanUpdateTime", time);
			let range = 60;
			const attackTypes = ent.attackTypes();
			if (this.isBlocked)
			{
				if (attackTypes && attackTypes.indexOf("Ranged") !== -1)
					range = ent.attackRange("Ranged").max;
				else if (attackTypes && attackTypes.indexOf("Melee") !== -1)
					range = ent.attackRange("Melee").max;
				else
					range = 10;
			}
			else if (attackTypes && attackTypes.indexOf("Ranged") !== -1)
				range = 30 + ent.attackRange("Ranged").max;
			else if (ent.hasClass("FastMoving"))
				range += 30;
			range *= range;
			const entAccess = getLandAccess(gameState, ent);
			// Checking for gates if we're a siege unit.
			if (siegeUnit)
			{
				if (expertRamAssault.executeCC && expertRamAssault.objective &&
				    ent.canAttackTarget(expertRamAssault.objective, false))
				{
					ent.attack(expertRamAssault.objective.id(), false);
					continue;
				}
				const mStruct = enemyStructures.filter(enemy => {
					if (!enemy.position() || !ent.canAttackTarget(enemy, allowCapture(gameState, ent, enemy)))
						return false;
					if (SquareVectorDistance(enemy.position(), ent.position()) > range)
						return false;
					if (enemy.foundationProgress() == 0)
						return false;
					if (getLandAccess(gameState, enemy) != entAccess)
						return false;
					return true;
				}).toEntityArray();
				if (mStruct.length)
				{
					mStruct.sort((structa, structb) => {
						const score = struct => {
							let val = struct.costSum();
							if (struct.hasClass("Gate") && ent.canAttackClass("Wall"))
								val += 1000000;
							// Expert ram doctrine: CC first, except a tower/fortress that is
							// actively firing on this army gets immediate suppression priority.
							else if (this.Config.difficulty >= difficulty.EXPERT && threateningStructures[struct.id()] &&
								(struct.hasClass("Fortress") || struct.hasClass("Tower") || struct.hasClass("WallTower") || struct.hasDefensiveFire()))
								val += 900000;
							else if (this.Config.difficulty >= difficulty.EXPERT && struct.hasClass("CivCentre"))
								val += 800000;
							else if (this.Config.difficulty >= difficulty.EXPERT && struct.hasClass("ConquestCritical"))
								val += 600000;
							else if (struct.hasDefensiveFire())
								val += 1000;
							else if (struct.hasClass("ConquestCritical"))
								val += 200;
							return val;
						};
						return score(structb) - score(structa);
					});
					if (mStruct[0].hasClass("Gate"))
						ent.attack(mStruct[0].id(), allowCapture(gameState, ent, mStruct[0]));
					else
					{
						const rand = randIntExclusive(0, mStruct.length * 0.2);
						ent.attack(mStruct[rand].id(), allowCapture(gameState, ent, mStruct[rand]));
					}
				}
				else
				{
					const siegeDestination = expertRamAssault.active && expertRamAssault.objectivePos ?
						expertRamAssault.objectivePos : this.targetPos;
					if (!ent.hasClass("Ranged"))
					{
						const targetClasses = { "attack": targetClassesSiege.attack, "avoid": targetClassesSiege.avoid.concat("Ship"), "vetoEntities": veto };
						ent.attackMove(siegeDestination[0], siegeDestination[1], targetClasses);
					}
					else
						ent.attackMove(siegeDestination[0], siegeDestination[1], targetClassesSiege);
				}
			}
			else
			{
				const nearby = !ent.hasClasses(["FastMoving", "Ranged"]);
				const mUnit = enemyUnits.filter(enemy => {
					if (!enemy.position() || !ent.canAttackTarget(enemy, allowCapture(gameState, ent, enemy)))
						return false;
					if (enemy.hasClass("Animal"))
						return false;
					// While the ram is still approaching, do not chase defenders deep under
					// the CC/tower umbrella.  Fight enemies that come out to the perimeter,
					// but preserve the infantry mass for the coordinated ram arrival.
					if (expertRamAssault.waiting && expertRamAssault.objectivePos &&
					    SquareVectorDistance(enemy.position(), expertRamAssault.objectivePos) < 65 * 65)
						return false;
					if (nearby && enemy.hasClass("Civilian") && enemy.unitAIState().split(".")[1] == "FLEEING")
						return false;
					const dist = SquareVectorDistance(enemy.position(), ent.position());
					if (dist > range)
						return false;
					if (getLandAccess(gameState, enemy) != entAccess)
						return false;
					// if already too much units targeting this enemy, let's continue towards our main target
					if (veto[enemy.id()] &&
						SquareVectorDistance(this.targetPos, ent.position()) > 2500)
					{
						return false;
					}
					enemy.setMetadata(PlayerID, "distance", Math.sqrt(dist));
					return true;
				}, this).toEntityArray();
				if (mUnit.length)
				{
					mUnit.sort((unitA, unitB) => {
						let vala = unitA.hasClass("Support") ? 50 : 0;
						if (ent.counters(unitA))
							vala += 100;
						let valb = unitB.hasClass("Support") ? 50 : 0;
						if (ent.counters(unitB))
							valb += 100;
						const distA = unitA.getMetadata(PlayerID, "distance");
						const distB = unitB.getMetadata(PlayerID, "distance");
						if (distA && distB)
						{
							vala -= distA;
							valb -= distB;
						}
						if (veto[unitA.id()])
							vala -= 20000;
						if (veto[unitB.id()])
							valb -= 20000;
						return valb - vala;
					});
					const rand = randIntExclusive(0, mUnit.length * 0.1);
					ent.attack(mUnit[rand].id(), allowCapture(gameState, ent, mUnit[rand]));
				}
				// IT14.72 FINISH OBJECTIVE LOCK. During literal CC execution, nearby
				// enemy units remain the first priority; when no defender is in range,
				// every capture-capable foot soldier works the CC with the rams instead
				// of wandering off to capture houses under defensive fire.
				else if (exposedTower && towerSuppressionIds.has(ent.id()) &&
				    ent.canAttackTarget(exposedTower, allowCapture(gameState, ent, exposedTower)))
				{
					ent.attack(exposedTower.id(), allowCapture(gameState, ent, exposedTower));
					continue;
				}
				else if (expertRamAssault.executeCC && expertRamAssault.objective &&
				    ent.canAttackTarget(expertRamAssault.objective, allowCapture(gameState, ent, expertRamAssault.objective)))
				{
					ent.attack(expertRamAssault.objective.id(), allowCapture(gameState, ent, expertRamAssault.objective));
					continue;
				}
				// This may prove dangerous as we may be blocked by something we
				// cannot attack. See similar behaviour at #5741.
				else if (!expertRamAssault.waiting && this.isBlocked && ent.canAttackTarget(this.target, false))
					ent.attack(this.target.id(), false);
				else
				{
					const infantryDestination = expertRamAssault.waiting && expertRamAssault.stagingPos ?
						expertRamAssault.stagingPos : this.targetPos;
					const moveThreshold = expertRamAssault.waiting ? 18 * 18 : 2500;
					if (SquareVectorDistance(infantryDestination, ent.position()) > moveThreshold)
					{
						let targetClasses = targetClassesUnit;
						if (!expertRamAssault.waiting && maybeUpdate && ent.unitAIState() === "INDIVIDUAL.COMBAT.APPROACHING")	// we may be blocked by walls, attack everything
						{
							if (!ent.hasClasses(["Ranged", "Ship"]))
								targetClasses = { "attack": ["Unit", "Structure"], "avoid": ["Ship"], "vetoEntities": veto };
							else
								targetClasses = { "attack": ["Unit", "Structure"], "vetoEntities": veto };
						}
						else if (!ent.hasClasses(["Ranged", "Ship"]))
							targetClasses = { "attack": targetClassesUnit.attack, "avoid": targetClassesUnit.avoid.concat("Ship"), "vetoEntities": veto };
						ent.attackMove(infantryDestination[0], infantryDestination[1], targetClasses);
						continue;
					}
					const mStruct = enemyStructures.filter(enemy => {
						if (!expertRamAssault.waiting && this.isBlocked && enemy.id() != this.target.id())
							return false;
						if (!enemy.position() || !ent.canAttackTarget(enemy, allowCapture(gameState, ent, enemy)))
							return false;
						// Perimeter doctrine: before the ram arrives, infantry may burn down
						// exposed economic/military buildings, but not the CC or defensive
						// strongpoints and not anything buried inside the CC kill zone.
						if (expertRamAssault.waiting &&
						    (enemy.hasClass("CivCentre") || enemy.hasClass("Fortress") || enemy.hasClass("Tower") ||
						     enemy.hasClass("WallTower") || enemy.hasDefensiveFire && enemy.hasDefensiveFire()))
							return false;
						if (expertRamAssault.waiting && expertRamAssault.objectivePos &&
						    SquareVectorDistance(enemy.position(), expertRamAssault.objectivePos) < 68 * 68)
							return false;
						if (SquareVectorDistance(enemy.position(), ent.position()) > range)
							return false;
						if (getLandAccess(gameState, enemy) != entAccess)
							return false;
						return true;
					}, this).toEntityArray();
					if (mStruct.length)
					{
						mStruct.sort((structa, structb) => {
							let vala = structa.costSum();
							if (structa.hasClass("Gate") && ent.canAttackClass("Wall"))
								vala += 10000;
							else if (structa.hasClass("ConquestCritical"))
								vala += 100;
							let valb = structb.costSum();
							if (structb.hasClass("Gate") && ent.canAttackClass("Wall"))
								valb += 10000;
							else if (structb.hasClass("ConquestCritical"))
								valb += 100;
							return valb - vala;
						});
						if (mStruct[0].hasClass("Gate"))
							ent.attack(mStruct[0].id(), false);
						else
						{
							const rand = randIntExclusive(0, mStruct.length * 0.2);
							ent.attack(mStruct[rand].id(), allowCapture(gameState, ent, mStruct[rand]));
						}
					}
					else if (expertRamAssault.waiting && expertRamAssault.stagingPos)
					{
						// Nothing useful is exposed on the perimeter.  Hold the staging ring
						// instead of following a friendly unit that may already be under the CC.
						ent.moveToRange(expertRamAssault.stagingPos[0], expertRamAssault.stagingPos[1], 0, 12);
					}
					else if (needsUpdate)  // really nothing   let's try to help our nearest unit
					{
						let distmin = Math.min();
						let attacker;
						this.unitCollection.forEach(unit => {
							if (!unit.position())
								return;
							if (unit.unitAIState().split(".")[1] != "COMBAT" || !unit.unitAIOrderData().length ||
								!unit.unitAIOrderData()[0].target)
								return;
							const target = gameState.getEntityById(unit.unitAIOrderData()[0].target);
							if (!target)
								return;
							const dist = SquareVectorDistance(unit.position(), ent.position());
							if (dist > distmin)
								return;
							distmin = dist;
							if (!ent.canAttackTarget(target, allowCapture(gameState, ent, target)))
								return;
							attacker = target;
						});
						if (attacker)
							ent.attack(attacker.id(), allowCapture(gameState, ent, attacker));
					}
				}
			}
		}
		this.unitCollUpdateArray.splice(0, lgth);
		this.startingAttack = false;

		// check if this enemy has resigned
		if (this.target && this.target.owner() === 0 && this.targetPlayer !== 0)
			this.target = undefined;
	}
	this.lastPosition = this.position;
	Engine.ProfileStop();

	return this.unitCollection.length;
};

AttackPlan.prototype.UpdateTransporting = function(gameState, events)
{
	let done = true;
	for (const ent of this.unitCollection.values())
	{
		if (this.Config.debug > 1 && ent.getMetadata(PlayerID, "transport") !== undefined)
			Engine.PostCommand(PlayerID, { "type": "set-shading-color", "entities": [ent.id()], "rgb": [2, 2, 0] });
		else if (this.Config.debug > 1)
			Engine.PostCommand(PlayerID, { "type": "set-shading-color", "entities": [ent.id()], "rgb": [1, 1, 1] });
		if (!done)
			continue;
		if (ent.getMetadata(PlayerID, "transport") !== undefined)
			done = false;
	}

	if (done)
	{
		this.state = AttackPlan.STATE_ARRIVED;
		return;
	}

	// if we are attacked while waiting the rest of the army, retaliate
	for (const evt of events.Attacked)
	{
		if (!this.unitCollection.hasEntId(evt.target))
			continue;
		const attacker = gameState.getEntityById(evt.attacker);
		if (!attacker || !gameState.getEntityById(evt.target))
			continue;
		for (const ent of this.unitCollection.values())
		{
			if (ent.getMetadata(PlayerID, "transport") !== undefined)
				continue;

			const shouldCapture = allowCapture(gameState, ent, attacker);
			if (!ent.isIdle() || !ent.canAttackTarget(attacker, shouldCapture))
				continue;
			ent.attack(attacker.id(), shouldCapture);
		}
		break;
	}
};

AttackPlan.prototype.UpdateWalking = function(gameState, events)
{
	// we're marching towards the target
	// Let's check if any of our unit has been attacked.
	// In case yes, we'll determine if we're simply off against an enemy army, a lone unit/building
	// or if we reached the enemy base. Different plans may react differently.
	let attackedNB = 0;
	let attackedUnitNB = 0;
	for (const evt of events.Attacked)
	{
		if (!this.unitCollection.hasEntId(evt.target))
			continue;
		const attacker = gameState.getEntityById(evt.attacker);
		if (attacker && (attacker.owner() !== 0 || this.targetPlayer === 0))
		{
			attackedNB++;
			if (attacker.hasClass("Unit"))
				attackedUnitNB++;
		}
	}
	// Are we arrived at destination ?
	if (attackedNB > 1 && (attackedUnitNB || (this.Config.difficulty >= difficulty.EXPERT ? this.hasExpertBuildingSiegeUnits() : this.hasSiegeUnits())))
	{
		if (gameState.ai.HQ.territoryMap.getOwner(this.position) === this.targetPlayer || attackedNB > 3)
		{
			this.state = AttackPlan.STATE_ARRIVED;
			return true;
		}
	}

	// basically haven't moved an inch: very likely stuck)
	if (SquareVectorDistance(this.position, this.position5TurnsAgo) < 10 &&
		this.path.length > 0 && gameState.ai.playedTurn % 5 === 0)
	{
		// check for stuck siege units
		let farthest = 0;
		let farthestEnt;
		for (const ent of this.unitCollection.filter(filters.byClass("Siege")).values())
		{
			if (this.Config.difficulty >= difficulty.EXPERT && !isExpertBuildingSiegeEntity(ent))
				continue;
			const dist = SquareVectorDistance(ent.position(), this.position);
			if (dist < farthest)
				continue;
			farthest = dist;
			farthestEnt = ent;
		}
		if (farthestEnt)
			farthestEnt.destroy();
	}
	if (gameState.ai.playedTurn % 5 === 0)
		this.position5TurnsAgo = this.position;

	if (this.lastPosition && SquareVectorDistance(this.position, this.lastPosition) < 16 &&
		this.path.length > 0)
	{
		if (!this.path[0][0] || !this.path[0][1])
			aiWarn("Start: Problem with path " + uneval(this.path));
		// We're stuck, presumably. Check if there are no walls just close to us.
		for (const ent of gameState.getEnemyStructures().filter(filters.byClass(["Palisade", "Wall"]))
			.values())
		{
			if (SquareVectorDistance(this.position, ent.position()) > 800)
				continue;
			const enemyClass = ent.hasClass("Wall") ? "Wall" : "Palisade";
			// there are walls, so check if we can attack
			if (this.unitCollection.filter(filters.byCanAttackClass(enemyClass)).hasEntities())
			{
				if (this.Config.debug > 1)
				{
					aiWarn("Attack Plan " + this.type + " " + this.name +
						" has met walls and is not happy.");
				}
				this.state = AttackPlan.STATE_ARRIVED;
				return true;
			}
			// abort plan
			if (this.Config.debug > 1)
			{
				aiWarn("Attack Plan " + this.type + " " + this.name +
					" has met walls and gives up.");
			}
			return false;
		}

		// this.unitCollection.move(this.path[0][0], this.path[0][1]);
		this.unitCollection.moveIndiv(this.path[0][0], this.path[0][1]);
	}

	// check if our units are close enough from the next waypoint.
	if (SquareVectorDistance(this.position, this.targetPos) < 10000)
	{
		if (this.Config.debug > 1)
			aiWarn("Attack Plan " + this.type + " " + this.name + " has arrived to destination.");
		this.state = AttackPlan.STATE_ARRIVED;
		return true;
	}
	else if (this.path.length && SquareVectorDistance(this.position, this.path[0]) < 1600)
	{
		this.path.shift();
		if (this.path.length)
			this.unitCollection.moveToRange(this.path[0][0], this.path[0][1], 0, 15);
		else
		{
			if (this.Config.debug > 1)
			{
				aiWarn("Attack Plan " + this.type + " " + this.name +
					" has arrived to destination.");
			}
			this.state = AttackPlan.STATE_ARRIVED;
			return true;
		}
	}

	// IT15.8.14: a moving army is not a parking lot. Formation/path updates can leave a
	// minority of reinforcements idle around an intermediate rally point while the main
	// collection keeps moving (and therefore prevents the centre-based stuck test above).
	// Reissue only to genuinely idle, non-garrisoned members; active combat and the rest
	// of the formation are untouched.
	if (this.Config.difficulty >= difficulty.EXPERT && gameState.ai.playedTurn % 5 === 0)
	{
		const waypoint = this.path && this.path.length ? this.path[0] : this.targetPos;
		if (waypoint)
		{
			let recovered = 0;
			for (const ent of this.unitCollection.values())
			{
				if (!ent || !ent.position || !ent.position() || !ent.isIdle || !ent.isIdle() ||
				    ent.getMetadata(PlayerID, "transport") !== undefined ||
				    ent.getMetadata(PlayerID, "garrisonHolder") !== undefined)
					continue;
				ent.move(waypoint[0], waypoint[1]);
				++recovered;
			}
			if (recovered)
				aiWarn("[EXPERT-ATTACK-MOVE] recovered-idle plan=" + this.name +
					" units=" + recovered + " waypoint=" + Math.round(waypoint[0]) + "," + Math.round(waypoint[1]));
		}
	}

	return true;
};

AttackPlan.prototype.UpdateTarget = function(gameState)
{
	// First update the target position in case it's a unit (and check if it has garrisoned)
	if (this.target && this.target.hasClass("Unit"))
	{
		this.targetPos = this.target.position();
		if (!this.targetPos)
		{
			const holder = getHolder(gameState, this.target);
			if (holder && gameState.isPlayerEnemy(holder.owner()))
			{
				this.target = holder;
				this.targetPos = holder.position();
			}
			else
				this.target = undefined;
		}
	}
	// Then update the target if needed:
	if (this.targetPlayer === undefined || !gameState.isPlayerEnemy(this.targetPlayer))
	{
		this.targetPlayer = gameState.ai.HQ.attackManager.getEnemyPlayer(gameState, this);
		if (this.targetPlayer === undefined)
			return false;

		if (this.target && this.target.owner() !== this.targetPlayer)
			this.target = undefined;
	}
	if (this.target && this.target.owner() === 0 && this.targetPlayer !== 0)  // this enemy has resigned
		this.target = undefined;

	if (!this.target || !gameState.getEntityById(this.target.id()))
	{
		if (this.Config.debug > 1)
		{
			aiWarn("Seems like our target for plan " + this.name +
				" has been destroyed or captured. Switching.");
		}
		const accessIndex = this.getAttackAccess(gameState);
		this.target = this.getNearestTarget(gameState, this.position, accessIndex);
		if (!this.target)
		{
			if (this.uniqueTargetId)
				return false;

			// Check if we could help any current attack
			const attackManager = gameState.ai.HQ.attackManager;
			for (const attackType in attackManager.startedAttacks)
			{
				for (const attack of attackManager.startedAttacks[attackType])
				{
					if (attack.name == this.name)
						continue;
					if (!attack.target || !gameState.getEntityById(attack.target.id()) ||
					    !gameState.isPlayerEnemy(attack.target.owner()))
						continue;
					if (accessIndex != getLandAccess(gameState, attack.target))
						continue;
					if (attack.target.owner() == 0 && attack.targetPlayer != 0)	// looks like it has resigned
						continue;
					if (!gameState.isPlayerEnemy(attack.targetPlayer))
						continue;
					this.target = attack.target;
					this.targetPlayer = attack.targetPlayer;
					this.targetPos = this.target.position();
					return true;
				}
			}

			// If not, let's look for another enemy
			if (!this.target)
			{
				this.targetPlayer = gameState.ai.HQ.attackManager.getEnemyPlayer(gameState, this);
				if (this.targetPlayer !== undefined)
					this.target = this.getNearestTarget(gameState, this.position, accessIndex);
				if (!this.target)
				{
					if (this.Config.debug > 1)
					{
						aiWarn("No new target found. Remaining units " +
							this.unitCollection.length);
					}
					return false;
				}
			}
			if (this.Config.debug > 1)
				aiWarn("We will help one of our other attacks");
		}
		this.targetPos = this.target.position();
	}
	return true;
};

/** reset any units */
AttackPlan.prototype.Abort = function(gameState)
{
	this.unitCollection.unregister();
	if (this.unitCollection.hasEntities())
	{
		// If the attack was started, look for a good rallyPoint to withdraw
		let rallyPoint;
		if (this.isStarted())
		{
			const access = this.getAttackAccess(gameState);
			let dist = Math.min();
			const regroup = Array.from(this.unitCollection.values()).some(ent =>
				Number(ent.getMetadata(PlayerID, "expertRegroupUntil")) > gameState.ai.elapsedTime);
			if (this.rallyPoint && gameState.ai.accessibility.getAccessValue(this.rallyPoint) == access)
			{
				rallyPoint = this.rallyPoint;
				// Failed field fights should fall back to a reachable base, even if
				// the old staging point is closer but still inside the fight.
				dist = regroup ? Infinity : SquareVectorDistance(this.position, rallyPoint);
			}
			// Then check if we have a nearer base (in case this attack has captured one)
			for (const base of gameState.ai.HQ.baseManagers())
			{
				if (!base.anchor || !base.anchor.position())
					continue;
				if (getLandAccess(gameState, base.anchor) != access)
					continue;
				const newdist = SquareVectorDistance(this.position, base.anchor.position());
				if (newdist > dist)
					continue;
				dist = newdist;
				rallyPoint = base.anchor.position();
			}
		}

		for (const ent of this.unitCollection.values())
		{
			if (ent.getMetadata(PlayerID, "role") === Worker.ROLE_ATTACK)
				ent.stopMoving();
			if (rallyPoint)
				ent.moveToRange(rallyPoint[0], rallyPoint[1], 0, 15);
			this.removeUnit(ent);
		}
	}

	for (const unitCat in this.unitStat)
		this.unit[unitCat].unregister();

	this.removeQueues(gameState);
};

AttackPlan.prototype.removeUnit = function(ent, update)
{
	if (ent.getMetadata(PlayerID, "role") === Worker.ROLE_ATTACK)
	{
		if (ent.hasClass("CitizenSoldier"))
			ent.setMetadata(PlayerID, "role", Worker.ROLE_WORKER);
		else
			ent.setMetadata(PlayerID, "role", undefined);
		ent.setMetadata(PlayerID, "subrole", undefined);
	}
	if (ent.getMetadata(PlayerID, "expertCombatOwnerPlan") === this.name)
	{
		ent.setMetadata(PlayerID, "expertCombatOwnerPlan", -1);
		ent.setMetadata(PlayerID, "expertCombatOwner", "reserve");
		ent.setMetadata(PlayerID, "expertCombatActivatedPlan", undefined);
	}
	ent.setMetadata(PlayerID, "plan", -1);
	if (update)
		this.unitCollection.updateEnt(ent);
};

AttackPlan.prototype.checkEvents = function(gameState, events)
{
	for (const evt of events.EntityRenamed)
	{
		if (!this.target || this.target.id() != evt.entity)
			continue;
		if (this.type === AttackPlan.TYPE_RAID && !this.isStarted())
			this.target = undefined;
		else
			this.target = gameState.getEntityById(evt.newentity);
		if (this.target)
			this.targetPos = this.target.position();
	}

	for (const evt of events.OwnershipChanged)	// capture event
		if (this.target && this.target.id() == evt.entity && gameState.isPlayerAlly(evt.to))
			this.target = undefined;

	for (const evt of events.PlayerDefeated)
	{
		if (this.targetPlayer !== evt.playerId)
			continue;
		this.targetPlayer = gameState.ai.HQ.attackManager.getEnemyPlayer(gameState, this);
		this.target = undefined;
	}

	if (!this.overseas || this.state !== AttackPlan.STATE_UNEXECUTED)
		return;
	// let's check if an enemy has built a structure at our access
	for (const evt of events.Create)
	{
		const ent = gameState.getEntityById(evt.entity);
		if (!ent || !ent.position() || !ent.hasClass("Structure"))
			continue;
		if (!gameState.isPlayerEnemy(ent.owner()))
			continue;
		const access = getLandAccess(gameState, ent);
		for (const base of gameState.ai.HQ.baseManagers())
		{
			if (!base.anchor || !base.anchor.position())
				continue;
			if (base.accessIndex != access)
				continue;
			this.overseas = 0;
			this.rallyPoint = base.anchor.position();
		}
	}
};

AttackPlan.prototype.waitingForTransport = function()
{
	for (const ent of this.unitCollection.values())
		if (ent.getMetadata(PlayerID, "transport") !== undefined)
			return true;
	return false;
};

AttackPlan.prototype.hasExpertBuildingSiegeUnits = function()
{
	for (const ent of this.unitCollection.values())
		if (isExpertBuildingSiegeEntity(ent))
			return true;
	return false;
};

AttackPlan.prototype.hasSiegeUnits = function()
{
	for (const ent of this.unitCollection.values())
		if (isSiegeUnit(ent))
			return true;
	return false;
};

AttackPlan.prototype.hasForceOrder = function(data, value)
{
	for (const ent of this.unitCollection.values())
	{
		if (data && +ent.getMetadata(PlayerID, data) !== value)
			continue;
		const orders = ent.unitAIOrderData();
		for (const order of orders)
			if (order.force)
				return true;
	}
	return false;
};

/**
 * The center position of this attack may be in an inaccessible area. So we use the access
 * of the unit nearest to this center position.
 */
AttackPlan.prototype.getAttackAccess = function(gameState)
{
	for (const ent of this.unitCollection.filterNearest(this.position, 1).values())
		return getLandAccess(gameState, ent);

	return 0;
};

AttackPlan.prototype.debugAttack = function()
{
	aiWarn("---------- attack " + this.name);
	for (const unitCat in this.unitStat)
	{
		const Unit = this.unitStat[unitCat];
		aiWarn(unitCat + " num=" + this.unit[unitCat].length + " min=" + Unit.minSize + " need=" +
			Unit.targetSize);
	}
	aiWarn("------------------------------");
};

AttackPlan.prototype.Serialize = function()
{
	const properties = {
		"name": this.name,
		"type": this.type,
		"state": this.state,
		"forced": this.forced,
		"rallyPoint": this.rallyPoint,
		"overseas": this.overseas,
		"paused": this.paused,
		"maxCompletingTime": this.maxCompletingTime,
		"neededShips": this.neededShips,
		"unitStat": this.unitStat,
		"siegeState": this.siegeState,
		"position5TurnsAgo": this.position5TurnsAgo,
		"lastPosition": this.lastPosition,
		"position": this.position,
		"isBlocked": this.isBlocked,
		"targetPlayer": this.targetPlayer,
		"target": this.target !== undefined ? this.target.id() : undefined,
		"targetPos": this.targetPos,
		"uniqueTargetId": this.uniqueTargetId,
		"path": this.path,
		"expertLaunchSize": this.expertLaunchSize,
		"expertLaunchTime": this.expertLaunchTime,
		"expertLaunchEnemyPopulation": this.expertLaunchEnemyPopulation,
		"expertLowestEnemyPopulation": this.expertLowestEnemyPopulation,
		"expertOwnLosses": this.expertOwnLosses,
		"expertTradeSamples": this.expertTradeSamples,
		"expertWaveAfter": this.expertWaveAfter,
		"expertDefensiveThreatUntil": this.expertDefensiveThreatUntil,
		"expertLastScreenUpdate": this.expertLastScreenUpdate,
		"expertLastScreenLog": this.expertLastScreenLog,
		"expertLastDefenseHoldLog": this.expertLastDefenseHoldLog,
		"expertLastTacticalRegroup": this.expertLastTacticalRegroup,
		"expertTacticalRegroupUntil": this.expertTacticalRegroupUntil,
		"expertWoundedReplacementDemand": this.expertWoundedReplacementDemand,
		"expertLastWoundedReplacementWave": this.expertLastWoundedReplacementWave,
		"expertLastPrimaryReinforcementWave": this.expertLastPrimaryReinforcementWave,
		"expertAuthorityOwned": this.expertAuthorityOwned,
		"expertInfantryOvermatch": this.expertInfantryOvermatch,
		"expertAuthorityState": this.expertAuthorityState,
		"expertLaunchAuthorized": this.expertLaunchAuthorized,
		"expertLaunchReason": this.expertLaunchReason
	};

	return { "properties": properties };
};

AttackPlan.prototype.Deserialize = function(gameState, data)
{
	for (const key in data.properties)
		this[key] = data.properties[key];

	if (this.target)
		this.target = gameState.getEntityById(this.target);

	this.failed = undefined;
};
