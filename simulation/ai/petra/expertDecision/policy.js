const DEFAULT_POLICY = Object.freeze({
  // Fallback housing threshold when live template timing is unavailable.
  houseTriggerFreePopulation: 8,
  houseEmergencyFreePopulation: 3,
  houseSafetyPopulation: 1,
  housePlacementBufferSeconds: 8,
  houseMinimumPredictiveHeadroom: 4,
  houseMaximumPredictiveHeadroom: 14,
  houseMilitaryExtraHeadroomPerBarracks: 4,
  houseCCSoldierExtraHeadroom: 4,
  houseMaximumMilitaryHeadroom: 20,
  houseSurplusPrebuildWood: 1400,
  houseSurplusExtraHeadroom: 4,
  openingHouseBuilders: 4,
  openingHouseTriggerFreePopulation: 6,
  // Replay-derived Athens opening sequence:
  // starting 4 civilians -> food; first trained batch of 3 -> wood;
  // second trained batch of 3 -> food; then wood until 20 civilian woodcutters.
  startingNaturalFoodCivilians: 4,
  firstTrainedWoodCivilians: 3,
  secondTrainedFoodCivilians: 3,
  openingNaturalFoodCivilians: 7,
  // After Wicker completes, preserve one civilian per live bush in the primary patch;
  // surplus berry gatherers establish a worthwhile secondary food branch, otherwise wood.
  postWickerOneWorkerPerBush: true,
  // Preferred connected-patch ceiling. This caps NEW assignments only; it must never
  // redefine whether the opening berries themselves are valid food.
  naturalFoodMaxWorkersPerCluster: 6,
  // One civilian per individual berry/fruit supply before permanent food. This is
  // intentionally stricter than the connected-patch ceiling: a five-bush patch wants
  // five civilians, not eight civilians piled onto those same five bushes.
  naturalFoodMaxWorkersPerSupply: 2,
  // IT14.37: distinguish larger single fruit trees from berry bushes. Apples may
  // support three workers; an unknown isolated fruit source uses the same safe cap.
  naturalFoodAppleTreeMaxWorkers: 2,
  naturalFoodSingleSupplyMaxWorkers: 2,
  // A serviced natural-food district remains the immediate worker target, but IT14.59
  // no longer waits for literal exhaustion before scouting/building the NEXT worthwhile
  // district. This lets a third fruit/berry source receive its Farmstead before a field
  // consumes the same 100 wood. The old depletion threshold still defines true exhaustion.
  naturalExpansionNextDistrictUnlockRemaining: 350,
  naturalExpansionDepletionThreshold: 10,
  targetWoodCivilians: 20,
  // IT14.43: humans turn a gross resource surplus into construction tempo.  Allow
  // several workers to peel off a rich resource long enough to finish the structure,
  // then the sticky construction lifecycle returns them to normal economic work.
  maxConcurrentBuilders: 10,
  surplusConstructionResourceBank: 1000,
  severeConstructionResourceBank: 2200,
  lopsidedConstructionResourceRatio: 2.25,
  firstBarracksBuilders: 4,
  normalBarracksBuilders: 4,
  surplusBarracksBuilders: 6,
  normalHouseBuilders: 3,
  surplusHouseBuilders: 4,
  emergencyHouseBuilders: 5,
  normalStrategicBuilders: 3,
  surplusStrategicBuilders: 5,
  // IT15.6: high-value structures should finish quickly once the economy can afford it.
  majorStrategicBuilders: 5,
  surplusMajorStrategicBuilders: 8,
  severeMajorStrategicBuilders: 10,
  majorStrategicBuilderBank: 1800,
  severeMajorStrategicBuilderBank: 3000,
  maxConcurrentFieldTasks: 3,
  // IT14.29: once permanent food is badly behind and wood is abundant, place more
  // fields in parallel. P1/opening behavior keeps the old three-task ceiling.
  maxConcurrentFieldTasksSurplus: 5,
  fieldParallelExpansionWoodBank: 1000,
  // IT15.8 mature-population revision: 60 is the global civilian growth ceiling.
  // After Expert reaches 60 once, casualties are replaced only when the dedicated
  // food engine needs them; citizen-soldiers inherit the released population.
  civilianCap: 50,
  matureCivilianAbsoluteFloor: 24,
  matureCivilianFoodReserveWorkers: 0,
  farmPrebuildWoodCivilians: 12,
  farmSecondPrebuildWoodCivilians: 16,
  farmFullPrebuildWoodCivilians: 20,
  // Keep roughly two fields of permanent food capacity ahead without the IT9 double-count spam.
  farmCapacityBufferWorkers: 6,
  basketsBeforeHouseExtraHeadroom: 4,
  // Human replay military transition: Athens CC soldiers ~3:06, barracks 2:42-3:53;
  // Germans 3:40, Seleucids 3:54. Expert begins military at 3:00.
  soldierTrainingStartTime: 150,
  soldierTrainingBatch: 2,
  // IT14.68 production-floor contract. After the protected opening, every CC/Barracks
  // keeps current+next work. At a hard population cap keep one replacement order waiting.
  expertProductionQueueDepth: 2,
  expertProductionBlockedQueueDepth: 1,
  expertCivilianQueueDepthStartPopulation: 24,
  expertProductionVillagerPriority: 1000,
  expertProductionSoldierPriority: 950,
  // IT15.8 CC contract: 60 is the global ceiling, while Late-P1 uses a lower
  // economy-conditioned target so the CC can become a third military trainer.
  // A short recovery allowance is permitted only when real productive labor is efficient.
  expertLateP1CivilianRecoveryCap: 42,
  expertEarlyP1CivilianRecoveryCap: 40,
  expertLateP1CivilianEfficiencyMinimum: 0.90,
  expertLateP1CivilianWalkingMaximum: 0.25,
  expertP1CCInfantryMinimumCivilians: 30, // retained for legacy priority/read compatibility
  expertCCP1AttackExceptionArmyFraction: 0.75,
  expertCCP1AttackExceptionMinimumArmy: 12,
  expertP1CCMilitaryPriority: 1010,
  expertP1ReserveAttackMinimumArmy: 45,
  expertP1ReserveAttackMinimumTime: 360,
  // IT14.69: once a primary attack is already favorable, a huge home reserve is
  // wasted combat power. Reinforce the same coherent army more aggressively while
  // retaining a modest defensive reserve.
  expertPrimaryOffensiveSurplusReserveThreshold: 18,
  expertPrimaryOffensiveSurplusTargetArmy: 68,
  expertPrimaryOffensiveFloodReserveThreshold: 30,
  expertPrimaryOffensiveFloodTargetArmy: 78,
  soldierFoodReserve: 100,
  // The CC stays on civilians until the live civilian target; barracks carry military production.
  ccOpeningSoldierStartTime: 99999,
  ccSecondEmergencySoldierTime: 99999,
  barracksReserveTime: 135,
  barracksTargetTime: 150,
  barracksHardDeadline: 180,
  farmPrepareRatio: 0.45,
  farmTransitionRatio: 0.40,
  naturalFoodExpansionRatio: 0.40,
  // IT14.74: permanent fields do not begin until the COMBINED usable natural food
  // discovered in our territory falls to 40% or less. IT15.6 restores the human opening:
  // natural fruit is the engine; temporary idle food workers overflow productively instead
  // of buying Fields that steal wood from Barracks/tech timing.
  // IT15.8.15: 25% was too late in live games: the first Field could not start until
  // 3:59 and civilian lumber overflow reached 25+ workers. Begin the handoff at 40%
  // so new CC civilians can establish Fields while the last natural food is consumed.
  territoryNaturalFarmTransitionRatio: 0.40,
  // IT14.42: natural food remains the preferred opening food engine. Do not let a
  // large wood bank or a temporarily full berry patch force early fields while the
  // combined in-territory natural-food pool is still healthy; overflow civilians can
  // work wood until the natural pool approaches the real transition threshold.
  woodSurplusFarmExpansionBank: 800,
  woodSurplusFarmExpansionPopulation: 45,
  naturalFoodEmergencyFieldFoodBank: 120,
  naturalFoodEmergencyFieldRunwaySeconds: 70,
  // Healthy natural food can substitute for an already-mature farm block when
  // deciding whether to spend wood on core military/economic infrastructure.
  // Otherwise "natural food first" would paradoxically delay the Temple/Forges/
  // Barracks that the saved field wood was supposed to accelerate.
  naturalFoodInfrastructureRemaining: 600,
  naturalFoodInfrastructureRunwaySeconds: 90,
  naturalFoodFieldPressureSlots: 2,
  minimumAlternativeNaturalFood: 60,
  wickerOpeningFruitMinimumSupplies: 4,
  wickerOpeningFruitMinimumRemaining: 500,
  foodSiteMinimumCommitSeconds: 20,
  naturalFoodDropsiteComfortDistance: 15,
  naturalFoodFarmsteadIdealDistance: 5,
  naturalFoodFarmsteadAssumedWalkSpeed: 8,
  naturalFoodFarmsteadCarryCapacity: 10,
  naturalFoodFarmsteadPaybackWorkerSeconds: 85,
  // Legacy staged-transition thresholds retained for post-transition sizing logic. IT15.6
  // hard-gates NEW permanent Fields until combined usable natural food is <=25%.
  fieldTransitionLeadSeconds: 55,
  naturalFoodRunwaySafetySeconds: 45,
  naturalFoodStageTwoRunwaySeconds: 120,
  naturalFoodStageFourRunwaySeconds: 90,
  naturalFoodStageSixRunwaySeconds: 60,
  naturalFoodStageEightRunwaySeconds: 35,
  naturalFoodStageTwoRatio: 0.40,
  naturalFoodStageFourRatio: 0.30,
  naturalFoodStageSixRatio: 0.22,
  naturalFoodStageEightRatio: 0.14,
  // IT14.60: four workers is the normal density for a standard five-slot field.
  // With the CWA 0.90 diminishing-return curve the 4th farmer still contributes
  // 72.9% of an unsaturated worker; the 5th (65.6%) is emergency overflow only.
  // Runtime code clamps this preferred crew to the field template's real MaxGatherers.
  farmersPerField: 4,
  fieldDiminishingReturns: 0.90,
  // IT14.90: after the scripted ~20-civilian wood tranche, newly trained civilians
  // become the permanent farm-expansion pipeline. Three/four of those future farmers
  // build each new Field, then those exact workers stay on it.
  futureFarmTargetFields: 10,
  futureFarmFieldBuilderTarget: 4,
  futureFarmFieldBuilderMinimum: 3,
  // One newly trained civilian may start the first emergency Field immediately.
  // Waiting for a ceremonial crew after natural food is gone creates a food/idle deadlock.
  futureFarmFieldBuilderEmergencyMinimum: 1,
  futureFarmFieldEmergencyFoodBank: 120,
  // IT14.80: compact human-like farm blocks use four footprint-derived pinwheel
  // positions around the Farmstead. Simple N/E/S/W side-centres overlap when Fields
  // are larger than the Farmstead, so the four-slot contract uses exact rectangle math.
  fieldsPerFarmstead: 4,
  // The four-field layout remains the target, but a built Farmstead is not
  // considered geometrically full until two additional legal touching slots
  // have been tested.  This avoids buying hub #3 beside an existing 4+2 block.
  existingFarmsteadProbeLimit: 6,
  // IT14.74/14.91: permanent farm hubs remain compact and capped. Natural-food
  // dropsites are a separate economic use: if a distinct safe natural-food district
  // repays the building, it may exceed the permanent-farm-hub cap.
  maximumFarmsteads: 3,
  maximumNaturalFoodFarmsteads: 5,
  minimumFarmHubFieldSlots: 4,
  // IT14.29: keep four-slot farm hubs as the normal standard, but after repeated
  // real-map placement failures accept a compact three-field hub rather than deadlock.
  minimumFarmHubFieldSlotsFallback: 3,
  minimumFarmHubFieldSlotsEmergency: 3,
  farmHubFallbackAfterFailures: 6,
  // IT14.71: permanent farm hubs never degrade below three supported fields.
  // Natural-food dropsites may be less efficient, but a dedicated farm hub must justify
  // its footprint. The separate one-Barracks/four-field P2 recovery path prevents
  // this geometry rule from becoming another infinite Village-Phase deadlock.
  farmHubDeadlockEmergencyFallbackAfterFailures: 3,
  // IT14.89: before buying Farmstead #3, forget only OLD transient failed-field
  // probes and rescan the two existing hubs. This prevents a short-lived blacklist
  // from looking like permanent farm-capacity exhaustion.
  farmThirdHubRepackCooldownSeconds: 18,
  farmThirdHubFailedSlotForgetAgeSeconds: 12,
  // If permanent-field demand is known but the field pipeline makes no progress,
  // force the next legal Field instead of sitting at five while food is collapsing.
  fieldProgressWatchdogSeconds: 24,
  fieldProgressWatchdogFoodDeficitSeconds: 12,
  fieldProgressWatchdogNaturalRemaining: 120,
  fieldProgressWatchdogPriority: 127,
  // IT14.21 user contract: a NEW permanent farmstead is not allowed merely because
  // field demand is high. The current compact block must have at least three completed
  // fields and no remaining touching slot. Natural-food dropsites are the only exception.
  minimumFieldsBeforeNextFarmHub: 3,
  // IT14.40: the opening natural-food farmstead is a dropsite first and can be
  // geometrically limited to only two permanent fields. Once its natural food is
  // exhausted and those two slots are genuinely saturated, permit a dedicated
  // permanent farm hub instead of deadlocking forever waiting for an impossible
  // third opening field. Dedicated later farm hubs still use the normal 3-field rule.
  minimumFieldsBeforeConstrainedOpeningFarmHub: 2,
  // IT14.78: a genuine second natural-food district is a DROPSITE first. Do not
  // reject 400-800 food because its best Farmstead cannot also prove three future
  // Fields. Future Field capacity is strongly preferred in scoring, but only dedicated
  // permanent farm hubs retain the hard 3-field minimum.
  minimumNaturalExpansionFieldSlots: 0,
  preferredNaturalExpansionFieldSlots: 4,
  // IT14.99: placement scoring strongly prefers a four-side future farm ring even
  // when berries temporarily occupy one side. This is a score, not a deadlock gate.
  farmsteadFutureRingPreferredSlots: 4,
  farmsteadFutureRingMissingSlotPenalty: 12000,
  maxFarmHubDistanceFromCC: 70,
  minimumPrebuildFields: 2,
  minimumMidPrebuildFields: 3,
  minimumTransitionFields: 4,
  localWoodHealthyAmount: 700,
  localWoodCriticalAmount: 300,
  // IT14.58: pre-build the next lumber district before the current line collapses.
  woodExpansionAmount: 1000,
  woodDistanceExpansionAmount: 1800,
  woodExpansionWorkerThreshold: 8,
  woodProactiveHandoffAmount: 1300,
  woodProactiveHandoffWorkers: 12,
  openingSmallWoodHandoffAmount: 1200,
  openingSmallWoodHandoffLatestTime: 240,
  targetWoodDropDistance: 24,
  requiredLowWoodObservations: 2,
  woodWorksiteRadius: 30,
  // Recovery threshold for fragments already covered by a real wood dropsite.
  // This is intentionally below localWoodHealthyAmount: it is an anti-idle
  // fallback, not permission to migrate a productive forest crew.
  servicedWoodRecoveryMinimum: 100,
  cavalryHuntSearchRadius: 220,
  // IT14.63: hunt cavalry comes from the Civic Centre, not a dedicated Stable.
  // The starting horse remains first; rich safe hunt may justify up to two additional
  // cheap pursuit cavalry after the opening civilian-only window.  A Stable is now a
  // combat-cavalry investment only and must have an actual production purpose.
  huntingCavalryPopulation: 30,
  huntingCavalryMinimumHuntForTwo: 450,
  huntingCavalryMinimumHuntForThree: 650,
  huntingCavalryEarlyRushMinimumHuntForTwo: 900,
  huntingCavalryEarlyRushMinimumHuntForThree: 1400,
  // IT14.96: rich wild-game is an economic exception to the normal CC civilian-continuity rule.
  // Around pop 30, two additional pursuit hunters may interrupt civilian production
  // briefly, then the CC immediately resumes civilians.
  huntingCavalryCCMinimumTime: 120,
  huntingCavalryFoodReserve: 120,
  huntingCavalryRichBatchFoodReserve: 60,
  huntingCavalryRichBatchHunt: 900,
  huntingCavalryTrainingPriority: 1120,
  firstBarracksPopulation: 30,
  minimumFieldsBeforeBarracks: 2,
  secondBarracksPopulation: 0,
  // IT14.4: reserve early enough that the second barracks can FINISH near 5:00.
  // The normal food gate still applies; an early capacity path may use fields already
  // in the pipeline plus a large in-territory natural-food runway.
  secondBarracksReserveTime: 210,
  secondBarracksTargetTime: 230,
  secondBarracksHardDeadline: 250,
  secondBarracksEarlyFieldPipeline: 3,
  // IT14.69 base-layout contract: Barracks #2 may not be committed until the
  // existing permanent-food network can physically support six touching fields.
  // If it cannot, establish the next dedicated farm block first.
  secondBarracksRequiredSupportedFields: 6,
  secondBarracksFoodBlockPriority: 105,
  secondBarracksFarmHubPreferredSpacing: 36,
  // IT14.71: the dedicated pre-Barracks food block remains deficit-aware, but a
  // permanent Farmstead never degrades below three supported touching fields. After
  // repeated failures broaden the search; the 1-Barracks/4-field P2 lane is the
  // anti-deadlock escape instead of buying a one-field permanent hub.
  secondBarracksFoodBlockFallbackEveryFailures: 3,
  // A true alternate build, not a relaxation of the 2-Barracks rule: if a one-
  // Barracks economy has four real fields, no open touching slots, exhausted
  // natural food, and repeated food-block failures, take P2 rather than die in P1.
  phase2OneBarracksLayoutEscapeTime: 480,
  phase2OneBarracksLayoutEscapeMinimumFields: 4,
  phase2OneBarracksLayoutEscapeMinimumPopulation: 90,
  phase2OneBarracksLayoutEscapeMinimumFailures: 6,
  phase2OneBarracksLayoutEscapeCostCoverage: 0.65,
  // IT14.72 salvage lane: if a two-Barracks base is physically trapped at four
  // fields after repeated farm-hub failures, take Town rather than die in Village
  // with a huge wood bank. This is emergency-only; the normal two-Barracks floor
  // remains six fields.
  phase2TwoBarracksFourFieldEscapeTime: 540,
  phase2TwoBarracksFourFieldEscapeMinimumFields: 4,
  phase2TwoBarracksFourFieldEscapeMinimumPopulation: 90,
  phase2TwoBarracksFourFieldEscapeMinimumFailures: 8,
  phase2TwoBarracksFourFieldEscapeNaturalFood: 200,
  phase2TwoBarracksFourFieldEscapeCostCoverage: 0.60,
  // IT14.96: no timer may force Barracks #2 ahead of the permanent food economy.
  secondBarracksHardFieldPipeline: 6,
  secondBarracksEarlyNaturalFood: 1200,
  // If natural food alone can safely bridge two production buildings, do not require
  // speculative fields merely to unlock Barracks #2.
  secondBarracksEarlyNaturalRunwaySeconds: 120,
  secondBarracksHardNaturalFood: 800,
  secondBarracksEarlyFoodBank: 350,
  minimumCompletedFieldsBeforeSecondBarracks: 6,
  // Six unlocks Barracks #2; eight is the immediate two-Barracks support floor.
  postSecondBarracksFieldFloor: 8,
  foodRateSafetyMargin: 1.12,
  foodBankBridgeForSecondBarracks: 900,
  secondBarracksMinimumFoodBridgeSeconds: 60,
  secondBarracksFoodReserve: 150,
  earlyResourceSurplusCeiling: 1000,
  // Post-opening bank governor. A 1k+ resource is allowed, but once it is far richer
  // than the weak side of the bank, NEW units repair the deficit first. Existing
  // workers move only as a slow secondary correction, one worker every 20 seconds.
  resourceBalanceStartTime: 165,
  resourceBalanceActivationBank: 650,
  resourceBalanceRatioFloor: 250,
  resourceBalanceNewWorkerRatio: 1.5,
  resourceBalanceStrongRatio: 2.5,
  resourceBalanceFoodPriorityBank: 1000,
  resourceBalanceReassignBatch: 2,
  resourceBalanceReassignCooldownSeconds: 15,
  resourceBalanceExtremeRatio: 3.5,
  // IT14.51: extreme bank mismatches need a decisive labor move, not three workers
  // every ten seconds. This is especially important when stone has become effectively
  // dead stock while a live war economy is starved for wood.
  resourceBalanceExtremeBatch: 8,
  resourceBalanceExtremeCooldownSeconds: 5,
  // IT14.92 forecast governor. All four resources separate spendable liquidity
  // (bank + current income) from nearby strategic supply that still needs workers.
  // This prevents rich local stock from hiding a zero-income problem.
  resourceForecastShortHorizonSeconds: 60,
  resourceForecastMediumHorizonSeconds: 150,
  resourceForecastFloatHorizonSeconds: 55,
  resourceForecastShortAccessibleWeight: 0.35,
  resourceForecastMediumAccessibleWeight: 0.75,
  resourceForecastOwnAccessibleRadius: 55,
  resourceForecastNeutralRadius: 72,
  resourceForecastNeutralSupplyWeight: 0.80,
  resourceForecastSupplyCapPerEntity: 5000,
  resourceForecastMinimumFloatFood: 300,
  resourceForecastMinimumFloatWood: 250,
  resourceForecastMinimumFloatStone: 120,
  resourceForecastMinimumFloatMetal: 150,
  resourceForecastP1FoodSpendPerSecond: 7.0,
  resourceForecastP1WoodSpendPerSecond: 7.0,
  resourceForecastP1StoneSpendPerSecond: 0.5,
  resourceForecastP1MetalSpendPerSecond: 0.75,
  resourceForecastP2FoodSpendPerSecond: 11.0,
  resourceForecastP2WoodSpendPerSecond: 8.0,
  resourceForecastP2StoneSpendPerSecond: 1.5,
  resourceForecastP2MetalSpendPerSecond: 2.5,
  resourceForecastP3FoodSpendPerSecond: 14.0,
  resourceForecastP3WoodSpendPerSecond: 9.0,
  resourceForecastP3StoneSpendPerSecond: 2.0,
  resourceForecastP3MetalSpendPerSecond: 4.0,
  resourceForecastReserveP1Food: 180,
  resourceForecastReserveP1Wood: 180,
  resourceForecastReserveP1Stone: 60,
  resourceForecastReserveP1Metal: 75,
  resourceForecastReserveP2Food: 300,
  resourceForecastReserveP2Wood: 250,
  resourceForecastReserveP2Stone: 100,
  resourceForecastReserveP2Metal: 150,
  resourceForecastReserveP3Food: 450,
  resourceForecastReserveP3Wood: 350,
  resourceForecastReserveP3Stone: 150,
  resourceForecastReserveP3Metal: 225,
  resourceForecastReassignBatch: 4,
  resourceForecastCriticalReassignBatch: 12,
  resourceForecastReassignCooldownSeconds: 6,
  resourceForecastCriticalReassignCooldownSeconds: 3,
  // IT14.92: the forecast is authoritative over temporary fallback work. A worker
  // physically mining a surplus counts as a donor even when its permanent metadata
  // still says food_owned/future-farmer. Surplus fallback is refused when useful work exists.
  resourceForecastFallbackMaximumCoverage: 1.60,
  resourceForecastUsefulWaitDiagnosticSeconds: 8,
  resourceForecastTemporaryWorkerPreferenceBonus: 3,
  resourceForecastFieldCrewRecoveryMaximumPerField: 4,
  resourceForecastDiagnosticSeconds: 16,
  resourceForecastBarterCooldownSeconds: 10,
  resourceForecastBarterAmount: 500,
  resourceForecastBarterMinimumDonorFloat: 900,
  resourceForecastBarterTargetCoverage: 1.10,
  // Proactive Storehouse planning: one building may service a mixed wood/stone/metal
  // corridor. This does not imply that lumberjacks must abandon a healthy woodline.
  resourceForecastStorehouseStartTime: 105,
  resourceForecastStorehouseCooldownSeconds: 24,
  resourceForecastStorehouseRadius: 42,
  resourceForecastStorehouseSearchRadius: 115,
  resourceForecastStorehouseMinimumValue: 700,
  resourceForecastStorehouseCriticalMinimumValue: 350,
  resourceForecastStorehouseWoodWeight: 1.0,
  resourceForecastStorehouseStoneWeight: 0.75,
  resourceForecastStorehouseMetalWeight: 0.85,
  resourceForecastStorehouseWorkerBonus: 120,
  resourceForecastStorehouseMinimumGain: 4.0,
  resourceForecastStorehouseCriticalMinimumGain: 2.0,
  resourceForecastStorehouseMinimumSpacing: 12,
  // A short carry bridge is cheaper than a Storehouse serving one 120-200 wood fragment.
  resourceForecastBridgeWoodMinimumAmount: 500,
  resourceForecastBridgeWoodAccessibleCeiling: 650,
  // Safe neutral fruit/berries just outside the border outrank the next Field.
  resourceForecastNaturalFoodMinimumRemaining: 350,
  resourceForecastNaturalFoodPreemptFieldRemaining: 300,
  resourceForecastNaturalFoodCooldownSeconds: 24,
  resourceForecastNaturalFoodPriority: 126,
  // P2 is readiness-driven, not a hard clock. 90-120 population and 7-11 minutes is
  // the normal corridor; exceptional economies may begin slightly earlier and an
  // overdue economy reserves the phase rather than remaining in Village forever.
  phase2ExceptionalTime: 390,
  phase2NormalTime: 420,
  phase2MatureTime: 480,
  phase2LateTime: 600,
  phase2OverdueTime: 660,
  phase2ExceptionalPopulation: 105,
  phase2NormalPopulation: 90,
  phase2MaturePopulation: 100,
  phase2LatePopulation: 110,
  phase2OverduePopulation: 120,
  // IT14.28 failsafe: once the base has two barracks, a minimally established farm
  // economy and a mature population, P2 must be reserved by 8:00 even if the
  // measured-food model is pessimistic. Queueing the phase lets the queue manager
  // reserve resources instead of allowing Village-phase spending forever.
  phase2AbsoluteTime: 420,
  phase2AbsolutePopulation: 80,
  phase2AbsoluteMinimumFields: 6,
  // IT14.66 Sahara escape: if the opening food district physically cannot fit four
  // compact fields, widen the existing farmstead search before spending another hub.
  // If even that fails, a sustained zero-slot food deadlock may reserve Town from two
  // fields so P1 military spending cannot keep the AI trapped forever.
  // IT14.68 revised: by 5:30 a two-Barracks timing build must own a six-field
  // insurance pipeline even if natural food is still being harvested. Two active
  // Barracks plus the CC need the permanent-food floor to sustain uninterrupted
  // production. A future one-Barracks fast-P2 doctrine may use a separate four-field floor.
  phase2EmergencyFieldExpansionTime: 330,
  phase2EmergencyFieldMaxBorderGap: 0.8,
  phase2SafetyFieldPriority: 125,
  phase2SafetyFieldBuilders: 2,
  phase2SafetyHubPriority: 126,
  phase2DeadlockEscapeTime: 540,
  phase2DeadlockEscapeMinimumFields: 2,
  // IT14.69 last-resort self-layout escape. Six remains the normal hard floor, but
  // if Expert itself boxed the network at exactly five fields and repeated emergency
  // farm-hub placement cannot recover it, do not remain Village forever.
  phase2FiveFieldLayoutEscapeTime: 480,
  phase2FiveFieldLayoutEscapeSeconds: 30,
  phase2FiveFieldLayoutEscapeMinimumFailures: 3,
  phase2DeadlockEscapeNaturalFood: 100,
  phase2DeadlockEscapeFoodDeficitSeconds: 180,
  phase2PreferredFields: 8,
  phase2LateMinimumFields: 7,
  phase2ExceptionalCostCoverage: 0.80,
  phase2NormalCostCoverage: 0.45,
  phase2MajorThreatUnits: 12,
  phase2MajorThreatRadius: 150,
  // IT14.12: once Town Phase is actually reached, production should scale with the
  // economy instead of remaining frozen at the two-barracks P1 footprint. This is
  // deliberately conservative so P1 timing is untouched.
  phase2ThirdBarracksPopulation: 100,
  phase2ThirdBarracksMinimumFields: 6,
  phase2ThirdBarracksFoodBank: 300,
  phase2ThirdBarracksWoodBank: 200,
  economyArbiterWoodCrisisBank: 250,
  economyArbiterFoodSurplusBank: 800,
  economyArbiterMinimumMeasuredWoodRate: 8,
  economyArbiterMinimumEffectiveWoodWorkers: 12,
  economyArbiterThirdBarracksWoodBank: 350,
  economyArbiterTrainerUtilization: 0.75,
  // IT14.59 City all-in throughput. P1 stays at two Barracks and P2 at three; the
  // fourth/fifth are explicitly City-only so the early phase/tech timing cannot regress.
  cityFourthBarracksPopulation: 140,
  cityFourthBarracksFoodBank: 500,
  cityFourthBarracksWoodBank: 600,
  cityFifthBarracksPopulation: 165,
  cityFifthBarracksFoodBank: 700,
  cityFifthBarracksWoodBank: 900,
  // IT14.39: Town-phase food/wood productivity techs are core infrastructure, not
  // late-game surplus spending. They get first reservation priority alongside the
  // first forge upgrades so the home economy keeps scaling while the army is away.
  phase2CoreEcoFoodReserve: 150,
  phase2CoreEcoWoodReserve: 100,
  phase2CoreEcoMetalReserve: 0,
  phase2MilitaryTechFoodReserve: 250,
  phase2MilitaryTechWoodReserve: 50,
  phase2MilitaryTechMetalReserve: 25,
  phase2MarketPopulation: 85,
  phase2MarketWoodReserve: 50,
  phase2SecondMarketPopulation: 115,
  phase2SecondMarketWoodReserve: 75,
  // IT14.62: Market #2 is a trade endpoint, not just a second Town-class box.
  // Keep it well clear of Market #1 and prefer a long, safe land route.
  phase2SecondMarketSpacing: 70,
  phase2SecondMarketPreferredDistance: 120,
  phase2SecondMarketMaximumCCDistance: 210,
  // IT14.77 P3 Boom: the second Market is a City-phase prerequisite first.
  // Keep ordinary doctrines on the long-route trade geometry above.
  p3TownSupportMarketMinimumCCDistance: 14,
  p3TownSupportMarketFallbackMinimumCCDistance: 10,
  // IT14.85: even a phase-utility Market must not sit on top of Market #1. If a
  // second Market is genuinely required, preserve a real trade/logistics separation.
  p3TownSupportMarketSpacing: 90,
  p3TownSupportMarketPreferredDistance: 135,
  p3TownSupportMarketMaximumCCDistance: 210,
  phase3TownSupportPriority: 91,
  phase2FirstMarketPreferredCCDistance: 78,
  phase2FirstMarketMaximumCCDistance: 180,
  // IT14.35: the worker-efficiency temple is a Village-phase economic structure.
  // Normally establish it after barracks #2, once a small permanent-food base exists.
  // IT14.52: the worker-aura Temple is core economic infrastructure, not a late
  // luxury. A non-rush/P2-tech opening may reserve it once the basic two-barracks
  // economy is established; rush doctrines still suppress it until the rush launches.
  p1TemplePopulation: 55,
  p1TempleAdaptivePopulation: 45,
  p1TempleMinimumEconomicWorkers: 30,
  p1TempleMinimumFieldPipeline: 3,
  p1TempleWoodReserve: 25,
  // Give the post-barracks P1 temple a short protected construction window before
  // Town Phase reserves the same wood.  This is a maximum hold, not a phase gate.
  // IT14.38: Temple remains a high P1 priority, but it no longer blocks Town phase.
  p1TemplePhaseHoldUntil: 0,
  // IT14.52: never deadlock the Temple behind an arbitrary eight-field count.
  // If the P1 window was missed, Town-phase Expert should still establish the aura
  // while the economy is growing, normally around the 8-10 minute window.
  phase2TemplePopulation: 75,
  phase2TempleMinimumFields: 3,
  phase2TempleWoodReserve: 75,
  // Greek City-State rush doctrines may deliberately choose Hoplite Tradition as the P1
  // production package instead of hoarding the full Town reserve. If that branch is
  // missed, Tradition remains a later doctrine tech once the core P2 attack pair is ready.
  // IT14.66: rush doctrines may deliberately choose Hoplite Tradition as the P1
  // production package instead of paying for a Forge + Melee-I package.  The tech
  // must finish early enough to repay its 60s CC lock through 8s hoplite production.
  hopliteTraditionMinimumTime: 270,
  hopliteTraditionLatestP1StartTime: 360,
  hopliteTraditionMinimumPopulation: 55,
  hopliteTraditionMinimumFieldPipeline: 4,
  hopliteTraditionRushMinimumHoplites: 8,
  hopliteTraditionRushMinimumShare: 0.35,
  hopliteTraditionFoodReserve: 125,
  hopliteTraditionWoodReserve: 125,
  hopliteTraditionMetalReserve: 0,
  // Surplus wood should become useful infrastructure instead of a 5k bank.
  // One forge may appear late P1 only under an extreme surplus. Forge #1 is part
  // of the P2 transition and forge #2 is the parallel military-research lane.
  // IT15.3: ordinary P2 play still stops at two Forges, but P3 max-tech boom may
  // build a third while a real military-tech backlog exists. Parallel research must
  // be funded by the boom rather than serially finishing the tree after the army is ready.
  lateP1ForgeTime: 330,
  lateP1ForgePopulation: 70,
  lateP1ForgeWoodBank: 1500,
  lateP1ForgeWoodFoodRatio: 3.0,
  phase2Forge1Population: 70,
  phase2Forge2Population: 80,
  // IT14.64: Forge #2 is an on-demand second research lane, not scheduled infrastructure.
  // The planner may request it only while Forge #1 is actually occupied by a useful
  // military technology and the live bank can fund the building plus another upgrade.
  phase2ForgeTransitionTime: 330,
  phase2ForgeTransitionMinimumFields: 6,
  phase2ForgeSecondMinimumFields: 4,
  phase2ForgeSecondFoodBank: 200,
  phase2Forge1WoodBank: 200,
  phase2Forge2WoodBank: 200,
  phase2Forge2MetalBank: 175,
  phase2Forge2FoodBank: 450,
  phase2Forge2UsefulWoodBank: 450,
  // IT15.3 P3 Forge schedule. These are build-enabling banks, not attack shortcuts;
  // the all-in still requires the relevant military tech tree to be complete.
  p3BoomForge1Time: 300,
  p3BoomForge1Population: 60,
  p3BoomForge2Population: 72,
  p3BoomForge2FoodBank: 300,
  p3BoomForge2WoodBank: 300,
  p3BoomForge2MetalBank: 125,
  p3BoomForge3Population: 90,
  p3BoomForge3MinimumFields: 6,
  p3BoomForge3FoodBank: 450,
  p3BoomForge3WoodBank: 350,
  p3BoomForge3MetalBank: 175,
  p3BoomMaximumRoutineForges: 2,
  forgeWoodReserve: 100,
  // Expert defense doctrine: large incoming forces trigger a deliberate retreat to the
  // base, full-army assembly, and only then a coordinated counterattack. Towers are
  // emergency force multipliers, never routine border spam.
  defenseThreatMinimumUnits: 8,
  defenseAwarenessRadius: 220,
  defenseAutomaticDangerRadius: 135,
  defenseApproachImprovement: 18,
  defenseAssemblyRadius: 24,
  defenseAssemblyFraction: 0.55,
  defenseAssemblyMaxWaitSeconds: 18,
  defenseImmediateEngageRadius: 55,
  // IT14.94: match the response to the raid instead of pulling every soldier home.
  // Existing attack-plan troops are borrowed only when nearby reserves are insufficient.
  defenseResponseMinimumUnits: 8,
  defenseResponseMinimumCountRatio: 1.25,
  defenseResponseMaximumCountRatio: 1.75,
  defenseResponseStrengthRatio: 1.35,
  defenseResponseEngageThreatRatio: 1.05,
  defenseResponseWaitThreatRatio: 0.85,
  defenseOrderRefreshSeconds: 3,
  defenseThreatReleaseSeconds: 12,
  defenseTowerOutmatchedRatio: 1.12,
  defenseTowerOutnumberedRatio: 1.20,
  defenseTowerMinWarningDistance: 42,
  defenseTowerMaxWarningDistance: 170,
  defenseTowerMaxEmergencyCount: 2,
  defenseTowerCooldownSeconds: 180,
  defenseTowerGarrisonSlots: 5,
  defenseTowerReserveWood: 125,
  // Civilians near a live fight evacuate independently of army assembly.
  civilianDangerRadius: 48,
  civilianImmediateGarrisonRadius: 22,
  civilianEvacuationReleaseSeconds: 10,
  civilianSafeResourceThreatDistance: 62,
  civilianSafeResourceCCDistance: 150,
  // IT15.4: an exhausted woodsite releases only a small cohort at a time, while any
  // remaining salvage wood keeps established cutters local. New workers seed new sites.
  woodMigrationBatch: 3,
  woodMigrationWindowSeconds: 6,
  woodMigrationSalvageRadius: 68,
  // IT15.4: productive gatherer movement is a last-resort emergency valve. The
  // 15.3 loop computed a cap but failed to enforce it; these limits are now hard.
  resourceProductiveReassignBatch: 1,
  resourceProductiveReassignCooldownSeconds: 20,
  resourceProductiveReassignMinimumRatio: 2.25,
  resourceCriticalTotalReassignBatch: 4,
  // Preserve a still-rich committed forest instead of switching the whole lumber crew
  // just because the tight ring around its storehouse has thinned out.
  woodMigrationRetainWoodRatio: 1.15,
  // Post-opening assignments are sticky, but not blind. Permanent farmers remain
  // protected; a severe food deficit may peel a tiny batch of civilian lumberjacks
  // back to food while later wood recovery is supplied by NEW civilians.
  postOpeningFoodFloor: 300,
  postOpeningWoodFloor: 180,
  postOpeningFoodWoodRatioForWood: 2.0,
  // IT15.8.15: cap dedicated civilian lumber at the intended opening target. Citizen-
  // soldiers can still supply secondary wood, and mature overflow can work wood, but
  // new civilians must establish the food base instead of growing a 25-28 civ wood blob.
  maxDynamicWoodCivilians: 20,
  matureFoodWoodReleaseFields: 7,
  matureFoodWoodReleaseBank: 900,
  matureFoodWoodReleaseRatio: 1.75,
  matureFoodWoodReleaseRateRatio: 1.30,
  matureFoodWoodReleaseWoodBankCeiling: 550,
  // IT14.60: the preferred 1st-4th farmers are permanent. The fifth engine slot
  // is emergency productivity only and remains releasable when wood becomes constrained.
  foodSurplusFarmerReleaseStartTime: 360,
  foodSurplusFarmerReleaseFoodBank: 1400,
  foodSurplusFarmerReleaseWoodBankCeiling: 550,
  foodSurplusFarmerReleaseBatch: 3,
  foodSurplusFarmerReleaseCooldownSeconds: 6,
  // IT14.35: if a ten-field economy is sitting on thousands of food while wood is
  // critically starved, temporarily release the third farmer from fields down to a
  // two-per-field floor. This is the emergency valve that prevents 3kF/100W lockups.
  extremeFoodWoodReleaseFoodBank: 2200,
  extremeFoodWoodReleaseWoodBankCeiling: 300,
  extremeFoodWoodReleaseMinimumFields: 6,
  extremeFoodWoodReleaseMinimumFarmersPerField: 2,
  extremeFoodWoodReleaseBatch: 8,
  // When the mature food engine is rich but metal has collapsed, shift a tiny
  // amount of established labor instead of waiting for a new civilian that may
  // never exist at the population cap. Stone workers are preferred, then upper
  // field workers may leave, but fields never fall below two workers.
  strategicMetalRebalanceStartTime: 300,
  strategicMetalFoodBank: 300,
  strategicMetalBankFloor: 600,
  strategicMetalMinimumWorkers: 6,
  strategicMetalStoneSurplusRatio: 1.35,
  strategicMetalMinimumFarmersPerField: 2,
  strategicMetalReassignBatch: 2,
  strategicMetalReassignCooldownSeconds: 10,
  foodWoodFeedbackStartTime: 180,
  foodRecoveryFoodBank: 500,
  foodRecoveryWoodBank: 450,
  foodRecoveryWoodFoodRatio: 1.50,
  foodRecoveryStrongWoodFoodRatio: 2.25,
  foodRecoveryRateRatio: 1.05,
  foodRecoveryMinimumCivilianWood: 0,
  foodRecoveryReassignBatch: 6,
  foodRecoveryReassignCooldownSeconds: 6,
  // IT14.67 Pro-Economy correction. When food is genuinely starving while wood is
  // overflowing, reserve citizen-soldiers may temporarily become food workers/builders.
  // This is deliberately exceptional: normal doctrine still keeps soldiers off farms.
  proFoodEmergencyFoodBank: 250,
  proFoodEmergencyWoodBank: 1000,
  proFoodEmergencyReleaseFoodBank: 500,
  proFoodEmergencyReleaseWoodBank: 750,
  proFoodEmergencySoldierTarget: 8,
  dynamicWoodShortageBank: 350,
  foodSurplusRedirectThreshold: 900,
  foodSurplusPauseFarmExpansion: 1000,
  // IT15.8.41 live bank veto for redundant permanent-food spending.
  farmExpansionFoodSurplusHold: 900,
  farmExpansionWoodCrisisHold: 250,
  // IT15.8.41 sparse-biome wood districts: nearby fragments may jointly justify one
  // emergency dropsite even when no connected sub-cluster clears the normal floor.
  fragmentedWoodEmergencyBank: 200,
  fragmentedWoodDistrictRadius: 75,
  fragmentedWoodDistrictMinimumAmount: 350,
  // IT14.43: once the required food workforce is already covered, a large food
  // bank should make NEW civilians behave like a human surplus-management choice.
  // IT14.71 deliberately raises this threshold: an early food surplus is productive
  // because it keeps civilian production continuous and lets those new civilians
  // solve later wood/stone/metal needs. Existing
  // preferred farmers stay on their fields (or may briefly build a nearby house).
  foodSurplusNewCivilianWoodBank: 1800,
  foodSurplusNewCivilianWoodRatio: 1.75,
  // Permanent-food floors: natural food and a temporary food bank may delay expansion,
  // but they may not collapse the long-term farm economy below these population-scaled floors.
  fieldFloorSixPopulation: 40,
  fieldFloorEightPopulation: 70,
  fieldFloorTenPopulation: 110,
  fieldFloorTwelvePopulation: 9999,
  preferredPermanentFields: 10,
  emergencyPermanentFieldsFoodBank: 500,
  // IT14.31: twelve permanent fields is the strategic ceiling. The live replay showed
  // that letting current food ownership recursively inflate desiredFields created a
  // 17-18 field target and a runaway food bank.
  maximumPermanentFields: 12,
  // IT14.71: do not open generic mines until the permanent food economy has at least
  // six completed fields and a healthier food bank. Food is the preferred early surplus.
  miningMinimumCompletedFields: 6,
  miningStartCivilians: 45,
  miningFoodFloor: 900,
  miningWoodFloor: 300,
  miningTargetStoneWorkers: 3,
  miningTargetMetalWorkers: 6,
  // Strategic bank shape. Equal normalized reserves produce roughly
  // food 1.56 : wood 1.25 : metal 1.00 : stone 0.80.
  resourceReserveWeightFood: 1.5625,
  resourceReserveWeightWood: 1.25,
  resourceReserveWeightMetal: 1.00,
  resourceReserveWeightStone: 0.80,
  // Keep the civic-center movement/assembly core open. Opening resource dropsites are
  // resource-driven exceptions; later housing/military/farm hubs stay outside the core.
  // IT14.28: Expert has no true city-block planner, so keep the CC movement/core area open.
  // Resource dropsites (storehouse/farmstead) remain resource-driven exceptions.
  independentBuildingMinimumCCDistance: 50,
  // IT14.46 temples are economic aura buildings, not generic edge buildings.
  templeMinimumCCDistance: 14,
  templeAuraPlanningRadius: 72,
  templeMinimumWorkerCoverage: 8,
  // IT15.6: Temple #1 is a central utility/defense aura. Later temples may specialize.
  firstTempleMaximumCCDistance: 52,
  firstTemplePreferredCCDistance: 30,
  houseWoodWorksiteExclusionRadius: 24,
  // IT14.85: compact houses should form small blocks, but never occupy a likely next
  // Storehouse pad in a healthy forest district.
  // IT14.96: keep houses genuinely compact. Continue filling an existing block
  // instead of declaring a three-house component "full" and starting another gap.
  houseSnapGap: 0.25,
  houseClusterMaximumMembers: 12,
  // IT14.89: a one-house hole between compact blocks is preferred before starting
  // another block. Economy/resource reservations still veto the candidate.
  houseGapFillSnapTolerance: 2.5,
  houseProspectiveWoodSiteExclusionRadius: 20,
  houseProspectiveWoodSiteMinimumAmount: 600,
  houseProspectiveWoodSiteCount: 4,
  // IT14.86: opening Farmstead candidate ranking rewards servicing up to three berry
  // bushes at once. Hard Field-capacity legality remains unchanged.
  openingFarmsteadMultiBushExtraRadius: 6,
  // Cardinality matters more than a tiny nearest-bush advantage: if one legal side
  // efficiently services three bushes and another only two, prefer the three-bush side.
  openingFarmsteadMultiBushReward: 6000,
  expertCleanupEnemyPopulation: 8,
  // IT14.53: when the enemy is down to a literal handful of population and still
  // owns a Civic Centre, siege and the finishing army stop cleaning side buildings
  // and execute the CC. If the CC is already gone, the prior garrison-holder/critical
  // unit cleanup logic remains authoritative.
  expertCCExecutionEnemyPopulation: 16,
  // Athens special-infrastructure timing. IT14.56 gives Athens a real Village-
  // phase Forge option so its unique P1 melee upgrade can become part of a Late-P1
  // timing or the P2-tech setup. The Town Gymnasium remains a surplus investment and
  // may not pre-empt the initial timing army.
  // IT14.66: Athens rush doctrines choose one P1 package: Hoplite Tradition mass,
  // or the Forge + Melee-I direct-combat route.
  athensP1ForgeEarlyRushStartTime: 210,
  athensP1ForgeLateRushStartTime: 250,
  // IT14.57: P2 Tech Push must make a real Village-phase attempt at Athens' unique
  // Forge advantage. Start early enough to finish the building + melee upgrade before
  // the absolute 7-minute Town click, but never hold Town beyond that absolute lane.
  athensP1ForgeTechPushStartTime: 240,
  athensP1ForgeMinimumPopulation: 45,
  athensP1ForgeFoodReserve: 250,
  athensP1ForgeWoodReserve: 180,
  athensP1ForgeMetalReserve: 0,
  athensP1MeleeTechStartTime: 250,
  greekDelayedP1UpgradeCommitTime: 360,
  athensP1MeleeFoodReserve: 225,
  athensP1MeleeWoodReserve: 150,
  athensP1MeleeMetalReserve: 0,
  // IT14.58: Late-P1 Athens keeps the Forge window open until the timing army is
  // actually ready. A ready army waits only briefly for an already-active melee-I.
  athensP1MeleeLateRushLatestHold: 455,
  athensP1MeleeReadyHoldSeconds: 20,
  athensP1MeleeAbsoluteLaunchTime: 465,
  athensGymnasiumMinimumTime: 480,
  athensGymnasiumRushMinimumTime: 540,
  athensGymnasiumMinimumPopulation: 80,
  athensGymnasiumWoodReserve: 225,
  athensGymnasiumFoodReserve: 175,
  athensGymnasiumMetalReserve: 50,
  // IT14.99 elite-core contract. A rich Athens economy converts surplus into a
  // persistent melee champion screen rather than repeatedly buying Gastraphetes.
  // Counts are LIVE + queued/training, so deaths reopen exactly the missing role.
  athensGymnasiumP2ChampionTarget: 17,
  athensGymnasiumP3ChampionTarget: 20,
  athensGymnasiumP2HopliteTarget: 12,
  athensGymnasiumP3HopliteTarget: 15,
  athensGymnasiumJavelineerTarget: 5,
  // 15.8.44a: protect the replacement economy after paying actual unit costs.
  athensChampionStarterTarget: 4,
  athensChampionStarterFood: 125,
  athensChampionStarterMetal: 15,
  athensChampionFoodReserve: 200,
  athensChampionWoodReserve: 60,
  athensChampionMetalReserve: 45,
  athensGymnasiumRangedCapWithoutMelee: 5,
  athensGymnasiumCrossbowTarget: 0,
  athensGymnasiumCrossbowMaximum: 0,
  // IT14.65: stop buying premium specialists once the opponent is already in cleanup range.
  athensGymnasiumStopEnemyPopulation: 28,
  athensGymnasiumPlacementFailureLimit: 3,
  athensGymnasiumRetryCooldownSeconds: 120,
  athensGymnasiumMinimumChampionBankMultiplier: 1,
  athensGymnasiumMeleeTargetShare: 0.60,
  athensGymnasiumJavelineerTargetShare: 0.25,
  athensHippocratesMinimumTime: 600,
  // IT14.88: ordinary healers are a small escort, not combat-count filler. Two in
  // Town and three in City are enough to recover chip damage between repeated moves.
  expertHealerP2Target: 2,
  expertHealerP3Target: 3,
  expertHealerMinimumPopulation: 75,
  expertHealerMinimumCombatReserve: 28,
  expertHealerFoodReserve: 300,
  expertHealerWoodReserve: 200,
  expertHealerMetalReserve: 100,
  expertHealerEscortBehindDistance: 14,
  expertHealerEscortUpdateSeconds: 3,
  expertHealerEscortLeashDistance: 42,
  // IT14.89: post-AttackPlan combat sweep. AttackManager periodically issues the
  // engine's attack-move command to human combat units when enemy units are ahead
  // of the formation, so soldiers clear troops before resuming building objectives.
  // IT14.90: the sweep is now a FRONT-CONTACT tool, not a whole-army order churn.
  // A tiny 1-2 unit screen cannot redirect a 100-man army; only soldiers close to
  // the contact are swept, with a capped share of the full attack.
  expertAttackMoveSweepRadius: 58,
  expertAttackMoveSweepIntervalSeconds: 1.75,
  expertAttackMoveSweepForwardDotMinimum: -0.05,
  expertAttackMoveSweepMinimumEnemyUnits: 3,
  expertAttackMoveSweepEngagementRadius: 42,
  expertAttackMoveSweepUnitsPerEnemy: 3,
  expertAttackMoveSweepMaximumArmyFraction: 0.55,
  // Once FINISH has overwhelming local control around an enemy CC, a manager-level
  // lock makes the surviving capture-capable army act as one group. A tiny defender
  // screen gets a small kill squad; everybody else captures the same CC.
  expertCCCaptureFinishMinimumArmy: 70,
  expertCCCaptureFinishMinimumCapturers: 24,
  expertCCCaptureFinishApproachRadius: 92,
  expertCCCaptureFinishScreenRadius: 68,
  expertCCCaptureFinishMaximumScreenUnits: 6,
  expertCCCaptureFinishMaximumScreenFraction: 0.15,
  expertCCCaptureFinishScreenersPerEnemy: 3,
  expertCCCaptureFinishOrderIntervalSeconds: 1.75,
  expertCCCaptureFinishStallSeconds: 18,
  expertCCCaptureFinishMeaningfulProgressPoints: 25,
  // IT15.8.41 P3 all-in owns the phase queue at the agreed ~12 minute timing.
  expertP3CommitMinimumTime: 720,
  expertP3CommitMinimumPopulation: 100,
  expertCCCaptureFinishRetryDelaySeconds: 24,
  expertCCCaptureFinishProgressPoints: 2,
  // Athens' zero-pop Scythian civic police are overflow manpower, not core army.
  athensPoliceActivationPopulationHeadroom: 0,
  // Iphicratean Reforms is deliberately OPTIONAL. It is attractive to a large
  // melee-heavy City army with a real surplus, but never delays the P3 all-in.
  athensIphicrateanMinimumMeleeInfantry: 20,
  athensIphicrateanMinimumMeleeShare: 0.45,
  athensIphicrateanFoodReserve: 900,
  athensIphicrateanWoodReserve: 700,
  athensIphicrateanStoneReserve: 0,
  athensIphicrateanMetalReserve: 350,
  athensIphicrateanStopEnemyPopulation: 40,
  athensPrytaneionWoodReserve: 250,
  athensPrytaneionFoodReserve: 250,
  athensPrytaneionMetalReserve: 125,
  // Gymnasium/Prytaneion are strategic production buildings, not edge-expansion
  // anchors. A legal safe site in the developed home district is good enough.
  athensSpecialMinimumCCDistance: 20,
  athensSpecialPreferredCCDistance: 42,
  // IT14.77 P3 Boom Prytaneion is mandatory command infrastructure, not decoration.
  athensP3PrytaneionMinimumCCDistance: 12,
  athensP3PrytaneionFallbackMinimumCCDistance: 8,
  athensP3PrytaneionFallbackPreferredCCDistance: 42,
  athensP3PrytaneionFallbackMaximumCCDistance: 230,
  athensSpecialFallbackMaximumCCDistance: 230,
  // IT14.62: Athens may replace endless frontier dropsites with one real neutral-territory
  // expansion when the visible resource district is rich enough to repay the colony.
  // IT14.65: normal rich-frontier expansion is still optional, but resource-scarcity
  // may pull the trigger earlier so a Steppe-style base does not exhaust itself first.
  athensCleruchyMinimumPopulation: 90,
  athensCleruchyMinimumTime: 480,
  athensCleruchyScarcityMinimumPopulation: 75,
  athensCleruchyScarcityMinimumTime: 420,
  // The Cleruchy template itself is not Town-gated.  On a genuine P1 scarcity
  // emergency, allow HQ.canBuild() to decide legality instead of hard-coding P2.
  athensCleruchyScarcityP1MinimumTime: 390,
  athensCleruchyScarcityP1MinimumPopulation: 70,
  // IT14.91 a forecast-proven supply crisis may acquire territory before the old
  // 6:30 scarcity clock. This remains conditional on a rich useful frontier.
  athensCleruchyForecastCriticalP1MinimumTime: 210,
  athensCleruchyForecastCriticalP1MinimumPopulation: 40,
  athensCleruchyForecastPrimaryResourceBonus: 1.80,
  athensCleruchyScarcityWoodThreshold: 900,
  athensCleruchyScarcityCriticalWoodThreshold: 450,
  athensCleruchyScarcityNaturalFoodThreshold: 250,
  athensCleruchyScarcityPlacementFailures: 2,
  athensCleruchyScarcityFailureWindowSeconds: 120,
  // IT14.94: one expansion is not a lifetime cap. The first healthy expansion remains
  // optional; additional Cleruchies require renewed scarcity and are spaced/cooldown-bound.
  athensCleruchyMaximumCount: 3,
  // A large working party hauling this far has already proved that dropsites alone are
  // no longer enough. Claim a rich frontier rather than walking half the map.
  athensCleruchyLongHaulDistance: 32,
  athensCleruchyLongHaulWorkers: 8,
  // IT14.95: completed Cleruchies contribute forward military production.
  expertCleruchyProductionQueueDepth: 2,
  expertCleruchyTrainingBatch: 2,
  athensCleruchyRepeatCooldownSeconds: 90,
  athensCleruchyMinimumRepeatSpacing: 72,
  athensCleruchyFailedAnchorCooldownSeconds: 90,
  athensCleruchyFailedAnchorRadius: 36,
  athensCleruchyMinimumResourceValue: 1800,
  athensCleruchyScarcityMinimumResourceValue: 1400,
  athensCleruchyWoodValueWeight: 1.50,
  athensCleruchyFoodValueWeight: 1.00,
  athensCleruchyStoneValueWeight: 1.20,
  athensCleruchyMetalValueWeight: 1.20,
  athensCleruchyResourceRadius: 55,
  // Infinite/renewable supplies (notably fields) are never valid frontier-value inputs.
  athensCleruchyResourceSupplyCap: 5000,
  athensCleruchyMinimumResourceTypes: 2,
  athensCleruchyMinimumCCDistance: 78,
  athensCleruchyMaximumCCDistance: 165,
  athensCleruchyFoodReserve: 500,
  athensCleruchyWoodReserve: 350,
  athensCleruchyStoneReserve: 250,
  athensCleruchyMetalReserve: 150,
  athensCleruchyScarcityP1FoodReserve: 125,
  athensCleruchyScarcityP1WoodReserve: 125,
  athensCleruchyScarcityP1StoneReserve: 0,
  athensCleruchyScarcityP1MetalReserve: 0,
  // Do not spend on a frontier colony while the main timing army is about to leave
  // or is already fighting.  Resolve the all-in first, then expand.
  athensCleruchyAttackDeferArmy: 44,
  // Scarcity is allowed to override the old "attack first, expand later" sequencing.
  athensCleruchyScarcityBuilderCount: 8,
  athensCleruchyScarcityPriority: 108,
  // IT14.87: when lumber delivery collapses, a rich wood-only frontier is a valid
  // scarcity target even if it does not also contain a second resource type.
  athensCleruchyWoodCrisisSurplusBank: 2500,
  athensCleruchyWoodOnlyMinimumAmount: 1600,
  expertScarcityBaseExpansionCooldownSeconds: 75,
  p1EcoSweepStartTime: 330,
  p1EcoSweepMaxQueued: 1,
  houseMinimumCCDistance: 50,
  // P2 houses stop extending a single P1 line forever. Search developed edges and
  // wider rings while retaining the same open CC core.
  phase2HouseSearchMaximumDistance: 96,
  phase2HouseDistrictRadius: 34,
  barracksMinimumCCDistance: 50,
  // IT14.61 economic foundations are opening invariants, not best-effort tasks.
  // A fixed construction plan that never creates a foundation is cancelled and
  // replanned quickly so one queue/builder/pathing stall cannot destroy the build.
  openingStorehouseAwaitingFoundationRetrySeconds: 10,
  // IT14.93/14.97 opening lumber economics. Prefer the best sustainable same-land
  // forest that can be legally serviced from our territory over a small CC clump. The CC approach walk
  // happens once; worker-to-dropsite walking repeats for the life of the forest.
  openingWoodSearchRadius: 180,
  openingWoodClusterRadius: 40,
  openingWoodApproachWeight: 0.35,
  openingWoodDropWeight: 6,
  openingWoodTreeCountWeight: 16,
  // Score the forest as a staged human cutting plan: Storehouse #1 services the
  // accessible edge, then cleared space permits a deeper Storehouse. Continuation
  // wood is discounted because it is not immediate, but may not disappear merely
  // because it falls outside one 40m snapshot.
  openingWoodContinuationLinkDistance: 28,
  openingWoodContinuationReach: 110,
  openingWoodContinuationWeight: 0.65,
  // IT14.97: the opening wood search sees same-land neutral forest near our border.
  // A small owned clump is a bridge, not a reason to ignore a sustainable neutral-edge
  // forest that can be serviced by a legal Storehouse in our own territory.
  // A 1,000-wood clump is only a bridge for a 12-20 worker opening.
  openingWoodMinimumSustainableAmount: 1600,
  openingWoodLegalPlacementRadius: 32,
  openingWoodLegalOffsetWeight: 6,
  // On bridge-wood maps, a 25% richer legal forest is worth the opening walk.
  openingWoodDominanceRatio: 1.25,
  openingWoodDominanceMaxExtraApproach: 90,
  openingWoodDominanceMaxApproach: 170,
  openingStorehouseSecondStorehouseGraceSeconds: 45,
  // IT14.64 housing is production-critical: an unfounded House cannot monopolize the
  // one-house task slot indefinitely.
  houseAwaitingFoundationRetrySeconds: 10,
  fieldAwaitingFoundationRetrySeconds: 8,
  houseEmergencyTechFreePopulation: 6,
  houseEmergencyTechMinimumHouses: 6,
  houseEmergencyTechPlacementFailures: 2,
  // IT14.69 City-State housing discipline. Home Garden is efficient before the old
  // crowded-base fallback: strongly consider it at house #12 and make it the housing
  // path at house #13 instead of laying house #14+.
  houseCapacityTechStrongHouseCount: 12,
  houseCapacityTechMandatoryHouseCount: 13,
  houseCapacityTechStrongFreePopulation: 18,
  houseCapacityTechStrongPriority: 1040,
  houseCapacityTechMandatoryPriority: 1125,
  wickerFarmsteadAwaitingFoundationRetrySeconds: 10,
  economicAwaitingFoundationRetrySeconds: 18,
  wickerFarmsteadPlacementFailureLimit: 4,
  wickerFarmsteadPlacementTimeoutSeconds: 14,
  barracksAwaitingFoundationRetrySeconds: 20,
  // IT14.41: Barracks #3 is throughput infrastructure. If its first exact-placement
  // attempt does not create a foundation quickly, retry with the broad frontier sweep
  // instead of burning repeated 20-second dead windows.
  thirdBarracksAwaitingFoundationRetrySeconds: 6,
  strategicPlacementFallbackAfterFailures: 1,
  // Permanent hubs need room for Fields on the CC-facing side as well as the outer
  // side.  Forty metres still allowed the second hub to consume the CC farm ring.
  farmHubMinimumCCDistance: 55,
  farmsteadBuilderCap: 4,
  // Independent buildings should live outside the food-production core. Fields keep
  // first claim on the legal ring immediately around every farmstead; houses/barracks/
  // markets prefer the outside of that district instead of consuming future field slots.
  farmDistrictIndependentBuildingMinimumDistance: 28,
  farmDistrictIndependentBuildingPreferredDistance: 38,
  farmDistrictReservedSlotMargin: 2,
  // Keep the opening wood dropsite on the forest edge instead of stealing the
  // central berry/future-field district. This is a score preference, not a hard
  // legality veto, so awkward maps can still place a Storehouse.
  openingStorehouseFoodDistrictPreserveRadius: 42,
  // Exact reserved Field footprints remain hard validation. This softer radial
  // preference must not push the opening dropsite off the selected wood mass.
  openingStorehouseFoodDistrictPenalty: 160,
  openingStorehouseWoodDistanceScoreWeight: 180,
  // IT15.6: reserve the berry/Farmstead district before House #1 is placed.
  openingHouseMinimumCCDistance: 34,
  openingHousePreferredCCDistance: 42,
  openingHouseMaximumCCDistance: 64,
  openingHouseFoodDistrictPreserveRadius: 34,
  openingHouseFoodDistrictPenalty: 12000,
  openingHouseMinimumStorehouseDistance: 10,
  openingHouseMaximumStorehouseDistance: 20,
  frontierNaturalFoodRecognitionDistance: 35,
  // Planning-only awareness: neutral frontier trees may justify a Storehouse or
  // expansion, but do not become direct gather targets before territory reaches them.
  frontierWoodRecognitionDistance: 25,
  openingStorehouseCCCorePreserveRadius: 30,
  openingStorehouseCCCorePenalty: 1200,
  // Once the normal 10-field economy is physically complete, military/civic
  // expansion no longer reserves hypothetical future field faces.  Real fields
  // remain protected by the obstruction map; 11-12 fields are emergency capacity.
  matureFarmDistrictRelaxFieldCount: 10,
  // Reuse natural-food farmsteads as permanent farm districts before buying another
  // farm hub. Dedicated hubs still prefer near-touching fields; exhausted natural
  // dropsites may use a modestly wider ring if that is what the terrain allows.
  // IT14.74 compact-block geometry: search up to a ~2m border gap so a Farmstead can
  // reliably fit 3-4 nearby Fields before another hub is considered.
  existingFarmsteadReuseMaxBorderGap: 2.0,
  existingFarmsteadFillInMaxBorderGap: 2.0,
  farmWorkerHomeRadius: 55,
  storehouseMinimumCCDistance: 18,
  // IT14.52 generic resource-district service began with stone, metal and natural
  // food. IT14.88 also lets ACTUAL lumberjack districts use this independent safety
  // net when the dedicated wood-worksite state lags behind worker migration.
  resourceServiceStartTime: 120,
  resourceServiceIdealDropDistance: 8,
  resourceServiceHardDropDistance: 11,
  resourceServiceObservedRoundTripSeconds: 3.5,
  // IT14.55: natural food uses a stricter payback/spatial rule than minerals.
  // A 12-13m berry carry is not enough reason to litter the base with farmsteads;
  // genuinely separate food districts still get local dropsites.
  resourceServiceFoodHardDropDistance: 15,
  resourceServiceFoodObservedRoundTripSeconds: 4.5,
  resourceServiceFoodFarmsteadSpacing: 30,
  resourceServiceClusterRadius: 18,
  resourceServiceMinimumWorkers: 3,
  resourceServiceMinimumMineralRemaining: 250,
  resourceServiceMinimumNaturalFoodRemaining: 300,
  // IT14.88: wood now has a SECOND logistics safety net based on the lumberjacks'
  // actual target district. This catches workers who have migrated beyond the old
  // primary Storehouse even when the primary-worksite state has not rolled over yet.
  woodServiceMinimumWorkers: 3,
  woodServiceMinimumRemaining: 450,
  woodServiceLocalAmountRadius: 30,
  woodServiceHardDropDistance: 12,
  woodServiceObservedRoundTripSeconds: 4.0,
  // IT14.89: worker drift alone must not legitimize a second forest while the
  // currently serviced district is still genuinely productive. Unlike IT14.86's
  // hard graph veto, this lock releases immediately on measured wood trouble.
  // A serviced 600-800 wood cutting front is still a productive early district.
  woodHealthyDistrictMinimumRemaining: 450,
  woodHealthyDistrictMinimumActiveWorkers: 4,
  woodHealthyDistrictAlternateHoldDistance: 42,
  // IT14.92: a forest district follows the live cutting face, not the original
  // Storehouse point. Advance the dropsite before marching an established crew away.
  woodCuttingFrontSearchRadius: 82,
  woodCuttingFrontAssociationDistance: 62,
  woodCuttingFrontFringeDistance: 38,
  woodCuttingFrontMinimumWorkers: 3,
  woodCuttingFrontAdvanceMinimumWorkers: 8,
  woodCuttingFrontAdvanceMinimumRemaining: 450,
  woodCuttingFrontAdvanceMinimumDropDistance: 14,
  // Every non-opening Storehouse must create a real average haul improvement.
  // Crisis mode may accept a smaller gain so the 14.87 wood escape remains intact.
  storehouseMinimumAverageDistanceGain: 5.0,
  storehouseEmergencyMinimumAverageDistanceGain: 2.0,
  storehouseMineralMinimumAverageDistanceGain: 4.0,
  storehouseResourceDistanceScoreWeight: 140,
  storehouseResourceObstructionScoreWeight: 30,
  woodServicePlacementSearchRadius: 48,
  resourceServiceStorehouseMinimumSpacing: 10,
  resourceServiceWoodReserve: 100,
  resourceServiceRetryCooldownSeconds: 16,
  resourceCorridorClearance: 3.5,
  // IT14.60 food-capacity invariant. If permanent fields are missing and the measured
  // farm network has no legal field-placement slot, a dedicated farm hub is mandatory
  // immediately. Natural-food remaining no longer postpones solving impossible geometry.
  foodCapacityDeadlockNaturalRemaining: 30, // legacy diagnostic threshold; not a build gate
  foodInfrastructureEmergencySustainSeconds: 15,
  foodCapacityDeadlockPauseOverflow: 8,
  foodCapacityDeadlockFoodBank: 500,
  foodCapacityDeadlockWoodSurplus: 1000,
  // IT14.55 dedicated first-tier mining-tech lane. Food/wood remain primary, so the
  // Village pair only spends genuine surplus after preserving Town Phase and operating
  // reserves; any missed Village mining upgrades are deliberately caught early in P2.
  miningTechP1StartTime: 300,
  miningTechP1MinimumPopulation: 45,
  miningTechP1MinimumFields: 2,
  miningTechP1FoodReserve: 225,
  miningTechP1WoodReserve: 200,
  miningTechP2FoodReserve: 300,
  miningTechP2WoodReserve: 200,
  // Any first-tier mining upgrade still missing in City is tech debt, not a luxury.
  miningTechP3FoodReserve: 200,
  miningTechP3WoodReserve: 150,
  miningTechPriority: 805,
  miningTechP3DebtPriority: 900,
  // IT14.56: bootstrap mining only when the actual first-tier tech is plausibly
  // affordable soon. The controller projects the primary-resource bank over this
  // short horizon instead of moving miners just because the clock reached 4:30.
  miningTechBootstrapProjectionSeconds: 35,
  miningTechBootstrapMinimumPopulation: 45,
  miningTechBootstrapMinimumFields: 2,
  miningTechBootstrapStoneWorkers: 2,
  miningTechBootstrapStoneBankTarget: 300,
  // Temporary/fallback lumberjacks may only use trees actually serviced by a
  // completed storehouse or market. This prevents remote no-dropsite wood camps.
  fallbackWoodDropsiteRadius: 36,
  // IT15.1 sovereignty invariant: Expert never gathers resources outside owned
  // territory. Retained only as a compatibility constant; operational code ignores it.
  emergencyNeutralWoodMaximumDropDistance: 0,
  // IT14.41: temporary overflow work should be genuinely productive, not a one-tick
  // waypoint between food capacity checks. Keep a temporary wood assignment for this
  // long unless food has entered explicit recovery mode.
  temporaryFallbackLeaseSeconds: 36,
  // IT14.41 finishing doctrine. Once the opponent has been broken, convert the lead
  // into a victory instead of dissolving pressure and assembling another full wave.
  expertFinishingEnemyPopulation: 28,
  expertFinishingMinimumOwnPopulation: 80,
  expertFinishingMinimumPopulationLead: 30,
  expertFinishingHomeCitizenSoldierReserve: 12,
  expertFinishingReinforcementBatch: 6,
  expertFinishingForceStartSize: 8,
  // Once the opponent is broken, a 100-man blob is not smarter than a 45-man
  // cleanup army. Cap reinforcement and use watchdog retargets instead.
  expertFinishingMinimumArmy: 36,
  expertFinishingMaximumArmy: 50,
  expertFinishingArmyPerEnemy: 3,
  expertFinishingStallSeconds: 24,
  expertFinishingRetargetCooldownSeconds: 12,
  expertFinishingSiegeTarget: 2,
  // Keep enough population headroom for one real ram/catapult once the finishing
  // pipeline is active. Rams are 2 pop in the current CWA templates; four gives room
  // for the weapon plus one queued replacement without filling to 180/180 first.
  expertSiegePopulationReserve: 4,
  // IT14.44: a depleted Town-phase push should not donate its last infantry to a CC/tower.
  // If the field army falls to this size while standing in enemy territory and no siege
  // finisher is present, withdraw and spend a short window rebuilding economy/army.
  expertDepletedAttackRetreatArmy: 22,
  expertDepletedAttackDefendedRadius: 155,
  expertDepletedAttackReboomSeconds: 60,
  expertDepletedAttackResumePopulation: 130,
  // IT14.49 P1 combat discipline. A rush is allowed to fail, but it may not feed
  // the same bad fight indefinitely. Attrition is compared with the opponent's
  // population damage, then local force/static-defense pressure can force a retreat.
  expertRushAbortLossFraction: 0.35,
  expertRushAbortPressureLossFraction: 0.20,
  expertRushAbortEnemyDamageCredit: 0.75,
  expertRushAbortMinimumOwnLosses: 4,
  expertRushAbortMinimumFightSeconds: 10,
  expertRushAbortLocalOutnumberRatio: 1.15,
  // IT14.65 P1 rushes are opportunities, not obligations. Before mobilizing, compare
  // the ready army with the visible defending military around the chosen target.
  expertP1RushDefenderRadius: 95,
  expertP1RushLaunchAdvantageRatio: 1.15,
  expertP1RushLaunchMinimumLead: 2,
  expertP1RushStaticDefenseEquivalent: 3,
  // IT14.66: both the selected Rush plan and the separate "Town is researching"
  // timing-window plan account for the opponent's known mobile army.  A defended
  // main-base dive also gets a conservative total-population risk cap, while a truly
  // exposed economic target can still be raided with a smaller force.
  expertP1TimingKnownArmyRatio: 1.05,
  expertP1TimingMainBaseEnemyPopPerAttacker: 1.60,
  // IT15.5: visible defenders are not the whole fight, but IT15.4 priced hypothetical
  // reinforcement far too aggressively and killed the timing attack. Count only a
  // moderate share of genuinely nearby mobile units, a small distant reserve share,
  // and nearby production without allowing theory-crafting to outweigh the real fight.
  expertP1ReinforcementRadius: 155,
  expertP1ReinforcementNearbyWeight: 0.50,
  expertP1ReinforcementDistantWeight: 0.10,
  expertP1ReinforcementProductionRadius: 145,
  expertP1ReinforcementProductionEquivalent: 1,
  expertP1DefendedEnemyPopPerAttacker: 2.15,
  expertP1TimingExposedDefenderRatio: 0.25,
  expertP1TimingExposedDefenseRadius: 75,
  expertP1TimingTargetDefenderRadius: 95,
  expertP1TimingStaticDefenseEquivalent: 3,
  expertP1TimingLogSeconds: 10,
  // IT14.68: a clearly superior 60+ Town army does not wait for the first upgrade
  // merely to satisfy a doctrine label. The same battlefield-strength gate still applies.
  expertP2OpportunityNoTechArmy: 60,
  // IT14.83: 60 is the floor for an ordinary P2 timing, not a forever-wave size.
  // Healthy near-max opponents require a larger first commitment, and each strategic
  // P2 retreat raises the next army target instead of replaying the same failed push.
  expertP2HealthyEnemyPopulation: 120,
  expertP2StrongEnemyPopulation: 150,
  expertP2HealthyEnemyArmyTarget: 70,
  expertP2StrongEnemyArmyTarget: 80,
  expertP2EscalationFirstArmyTarget: 75,
  expertP2EscalationSecondArmyTarget: 90,
  expertP2EscalationMaximumArmyTarget: 94,
  expertEarlyP1RushOpportunityDeadline: 450,
  // IT14.99: in the last 25s of the Early-P1 window, sufficient mass + a favorable
  // battlefield may launch even if the preferred P1 upgrade package is unfinished.
  expertEarlyP1RushMassFallbackSeconds: 25,
  // IT14.98: the late timing now masses a real army before Town. 52 is the hard
  // launch package inside the 64-soldier preferred composition; the window stays
  // open through 9:30 before the doctrine yields to P2.
  // A 36-unit launch sent only part of the 52 available infantry into a 60-unit
  // defense, then caused a lethal retreat before contact. Commit the actual army.
  expertLateP1RushMinimumLaunchArmy: 52,
  expertLateP1RushOpportunityDeadline: 570,
  expertP1RushGateLogSeconds: 12,
  // IT14.64 pre-engagement sanity check. This does not alter Petra movement; it only
  // refuses a clearly losing head-on commitment before the casualty detector has time to fire.
  expertSmartAttackMinimumOwnCombat: 12,
  expertSmartAttackOutnumberRatio: 1.35,
  expertSmartAttackDefendedOutnumberRatio: 1.15,
  expertSmartAttackMaximumAgeSeconds: 22,
  expertRushLocalBalanceRadius: 80,
  expertRushDefensiveThreatRadius: 90,
  // IT15.7: Late-P1 often needs >22s merely to cross the map, so the generic
  // launch-age sanity window can expire before the real defending army is revealed.
  // Recheck ONLY Late-P1 on approach/contact using a wider local picture. A marginal
  // newly revealed fight regroups once to cohere; a clearly losing fight withdraws
  // before donating the timing army. P2/P3 opportunity logic is intentionally untouched.
  expertLateP1PreEngagementMinimumAgeSeconds: 18,
  expertLateP1PreEngagementMaximumAgeSeconds: 80,
  expertLateP1PreEngagementRadius: 118,
  expertLateP1PreEngagementDefenseRadius: 105,
  expertLateP1PreEngagementMinimumOwnCombat: 20,
  expertLateP1PreEngagementMinimumEnemyCombat: 8,
  expertLateP1PreEngagementAdvantageRatio: 1.10,
  expertLateP1PreEngagementMinimumLead: 4,
  expertLateP1PreEngagementHardOutnumberRatio: 1.10,
  expertLateP1PreEngagementHardOutnumberMargin: 5,
  expertLateP1PreEngagementMaximumRegroups: 1,
  expertLateP1PreEngagementLogSeconds: 4,
  expertRushRetreatCooldownSeconds: 105,
  // IT14.50: a broken melee screen is first a tactical-regroup signal, not an
  // automatic strategic surrender. Only true local pressure / bad exchange should
  // send the whole army home.
  expertRushTacticalRegroupSeconds: 7,
  expertRushTacticalRegroupCooldownSeconds: 25,
  expertRushTacticalRegroupDistance: 24,
  // IT14.51: normal P2 attacks also need to preserve the ranged body once their
  // melee screen has genuinely collapsed under local pressure. This is a strategic
  // retreat only after the army has already fallen below the healthy attack size.
  expertCombatScreenRetreatArmyCeiling: 48,
  expertCombatScreenRetreatRangedMinimum: 12,
  expertCombatScreenRetreatMeleeToRanged: 0.38,
  expertCombatScreenRetreatEnemyMinimum: 4,
  expertCombatScreenReboomSeconds: 45,
  // IT14.62: normal P2/P3 pushes also abandon sustained losing exchanges rather
  // than letting the stronger economy feed the same defended position indefinitely.
  expertCombatBadExchangeMinimumOwnLosses: 12,
  expertCombatBadExchangeEnemyDamageCredit: 0.70,
  expertCombatBadExchangeMinimumFightSeconds: 28,
  expertCombatBadExchangeReboomSeconds: 55,
  expertCombatBadExchangeCooldownSeconds: 35,
  expertCombatCatastrophicMinimumOwnLosses: 20,
  expertCombatCatastrophicLossFraction: 0.25,
  expertCombatCatastrophicEnemyDamageCredit: 0.35,
  expertCombatCatastrophicMinimumEnemyCombat: 12,
  expertCombatCatastrophicGlobalThreatRatio: 0.35,
  expertCombatDominanceCheckpointEnemyDamageCredit: 0.60,
  expertP2GlobalArmyAdvantageRatio: 1.05,
  // IT14.99 hard attrition budget. Local numerical control is not permission to feed
  // replacements forever into a tower/CC or a poor exchange. Once a normal P2/P3
  // attack has burned ~75% of its launch size while earning <50% casualty credit,
  // break the attack and reboom even if the latest local snapshot looks favorable.
  expertCombatHardAttritionMinimumOwnLosses: 36,
  expertCombatHardAttritionLossFraction: 0.75,
  expertCombatHardAttritionEnemyDamageCredit: 0.50,
  // IT14.94: casualty history is not permission to abandon a battlefield we currently own.
  // A large local force with a decisive numerical edge holds pressure; if static defenses
  // are present it may use the existing short tactical regroup instead of full reboom.
  expertCombatPressureHoldMinimumArmy: 40,
  expertCombatPressureHoldMinimumLocalOwn: 24,
  expertCombatPressureHoldMinimumLead: 12,
  expertCombatPressureHoldMaximumEnemyRatio: 0.55,
  expertCombatPressureHoldMaximumDefenses: 3,
  expertCombatPressureHoldLogSeconds: 12,
  // Keep enough population headroom to replace a ram/catapult that dies during an
  // active siege push. Without this, ordinary infantry instantly refilled 180/180
  // and the Arsenal could no longer replace the lost engine.
  expertSiegeReplacementPopulationReserve: 4,
  expertP2EscalationFirstSiegeTarget: 1,
  expertP2EscalationSecondSiegeTarget: 2,
  // IT14.63: a strategic retreat carries an explicit relaunch obligation.  Once the
  // short reboom window ends and enough healthy reserve soldiers exist, create the
  // follow-up plan directly instead of waiting for generic Petra plan creation.
  expertReboomRelaunchMinimumReserve: 40,
  expertReboomRelaunchMinimumPopulation: 0,
  expertRecentGarrisonThreatSeconds: 25,
  // Keep ranged infantry behind the melee centroid instead of letting pathing put
  // javeliners/archers on the front edge of a mixed infantry army.
  expertRangedScreenBehindMeleeDistance: 8,
  expertRangedScreenTolerance: 4,
  expertRangedScreenUpdateSeconds: 3,
  // IT14.45: preserve veteran manpower.  Badly wounded citizen-soldiers peel out of
  // an active attack, run home, and return to economic work while fresh soldiers
  // replace them.  The full-army retreat remains the fallback when the whole push
  // has actually collapsed.
  expertWoundedRetreatHealth: 0.25,
  // IT14.50: do not constantly dismantle an army in the middle of combat. During
  // contact only critically wounded troops peel; in a lull we may rotate a few more.
  expertWoundedRetreatHealthCombat: 0.18,
  expertWoundedRetreatHealthLull: 0.30,
  expertWoundedRetreatBatchCombat: 2,
  expertWoundedRetreatBatchLull: 6,
  expertWoundedReturnSeconds: 90,
  expertWoundedReplacementBatch: 8,
  expertWoundedReplacementWaveMinimum: 6,
  expertWoundedReplacementWaveCooldownSeconds: 14,
  expertWoundedReplacementHomeReserve: 12,
  // One coherent Town-phase offensive. Fresh troops leave in waves instead of
  // spawning a second independent attack plan or dribbling forward one at a time.
  expertPrimaryOffensiveTargetArmy: 58,
  expertPrimaryReinforcementWaveMinimum: 6,
  expertPrimaryReinforcementWaveMaximum: 8,
  expertPrimaryReinforcementWaveCooldownSeconds: 16,
  // IT14.65 premium units do not sit at home while a primary army is already fighting.
  expertPremiumReinforcementBatch: 8,
  expertPremiumReinforcementHealth: 0.75,
  // IT15.3 Iphicrates support doctrine: keep the ~30m aura embedded in the infantry
  // mass, but withdraw early because the aura is worth more than hero DPS.
  expertIphicratesEscortUpdateSeconds: 2,
  expertIphicratesBehindDistance: 5,
  expertIphicratesLeashDistance: 24,
  expertIphicratesEscortRange: 10,
  expertIphicratesWithdrawHealth: 0.62,
  expertIphicratesResumeHealth: 0.85,
  // Rams are the finishing tool. Fill a modest number of seats so their movement/damage
  // bonus matters without hiding the whole infantry army inside them.
  expertRamGarrisonTarget: 5,
  expertRamGarrisonSearchRadius: 90,
  expertRamActiveArmySearchRadius: 180,
  expertRamCavalryThreatCount: 4,
  expertRamCavalryReleaseRadius: 48,
  // Once a ram is physically part of the attack, infantry work the perimeter rather
  // than diving under the CC.  When a ram reaches this arrival radius the whole army
  // pivots inward.  The hold has a safety timeout so a stuck ram cannot freeze a win.
  expertRamArrivalRadius: 65,
  expertRamStagingDistance: 88,
  expertRamStagingMaxHoldSeconds: 75,
  // Build one siege finisher as soon as a healthy P3 attack exists; finishing mode
  // still raises the desired total to expertFinishingSiegeTarget.
  expertP3SiegePrepArmy: 40,
  expertP3SiegePrepTarget: 1,
  // IT14.74 P3 Boom: reach City economically, fill the 180-ish operating cap,
  // finish relevant military techs, field Iphicrates (Athens), prepare two siege, then commit.
  expertP3BoomAllInPopulationSlack: 5,
  expertP3BoomAllInMinimumArmy: 84,
  expertP3BoomAllInAssignmentTarget: 100,
  expertP3BoomAllInHomeReserve: 6,
  expertP3BoomSiegePrepPopulationSlack: 25,
  expertP3BoomSiegeTarget: 2,
  // IT14.85: two siege remain the preferred package. One real engine may break a
  // max-pop circular wait when the opponent is already substantially weaker or the
  // rest of the package is complete.
  expertP3BoomMinimumLaunchSiege: 1,
  expertP3BoomMaxPopOvermatchEnemyPopulation: 60,
  expertP3BoomMaxPopOvermatchRatio: 0.65,
  // Heroes cost no population. Normal launch still wants the full
  // package; the deadlines only prevent an impossible hero/tech prerequisite from
  // turning a dominant P3 army into permanent base decoration.
  expertP3BoomHeroFoodReserve: 100,
  expertP3BoomHeroWoodReserve: 100,
  expertP3BoomHeroMetalReserve: 25,
  expertP3BoomHeroPlacementFailureWaive: 3,
  expertP3BoomHardLaunchTime: 930,
  expertP3BoomAbsoluteLaunchTime: 1020,
  expertP3BoomAdvantageLaunchTime: 780,
  expertP3BoomAdvantageMinimumArmy: 84,
  expertP3BoomAdvantageRequiredCompletedTechs: 2,
  expertP3BoomAdvantageEnemyPopulationRatio: 0.75,
  // IT14.47: if the opponent is already strategically broken in Town Phase, begin
  // the siege-finisher pipeline as soon as the civ's own tech tree actually permits
  // an arsenal/ram. Availability checks remain authoritative, so this cannot invent
  // P2 siege for civs that only receive it in City Phase.
  // IT14.57: once the opponent is already in finishing range, prepare the ram while
  // the winning army is still on the field instead of waiting until enemy pop is ~9.
  expertBrokenEnemySiegePopulation: 28,
  expertBrokenEnemySiegeArmy: 40,
  // IT14.63: a broken Town-phase opponent gets two legal Town rams.  Do not use this
  // shortcut into a still-large army; visible enemy combat must be modest relative to
  // the escort.  If the fight is still dangerous, keep fighting/teching instead.
  expertFinishingTownSiegeTarget: 2,
  expertBrokenTownSiegeMaxVisibleEnemyCombat: 18,
  expertBrokenTownSiegeMinimumEscortRatio: 2.0,
  // IT14.68 P2 kill switch: when Town already has a decisive field lead, stop saving
  // the game for City. Build the legal Siege Workshop/Arsenal and end it with 2-3 rams.
  expertP2KillEnemyPopulation: 70,
  expertP2KillMinimumArmy: 45,
  expertP2KillMinimumPopulationLead: 35,
  expertP2KillMaxVisibleEnemyCombat: 32,
  expertP2KillMinimumEscortRatio: 1.40,
  expertP2KillSiegeTarget: 2,
  expertP2KillFortifiedSiegeTarget: 3,
  expertFinishingArsenalPriority: 118,
  expertArsenalFallbackPreferredCCDistance: 70,
  expertArsenalFallbackMaximumCCDistance: 230,
  // Below this population, finishing retargets use strategic objectives rather than
  // ordinary nearest-target cleanup: CC -> ConquestCritical -> military production.
  expertBrokenEnemyObjectivePopulation: 20,
  // Zero-pop traders are a small passive multiplier, not a new boom strategy.
  expertTradeInitialTraders: 2,
  expertTradeStrongRouteTraders: 4,
  expertTradeStrongRouteGain: 8,
  // The CWA trader is zero-pop, so even a short legal land route is worth using.
  expertTradeMinimumGain: 2,
  // IT14.51 emergency war-economy barter. Generic Petra barter remains available,
  // but a 4k-stone/50-wood bank needs an explicit wood rescue before queue needs
  // happen to expose the deficit. One transaction per cooldown keeps market price
  // feedback authoritative while restoring a usable production reserve quickly.
  expertEmergencyWoodBarterStartTime: 0,
  expertEmergencyWoodBarterTrigger: 250,
  expertEmergencyWoodBarterCritical: 100,
  expertEmergencyWoodBarterTarget: 700,
  expertEmergencyWoodBarterCooldownSeconds: 4,
  expertEmergencyWoodBarterBatch: 500,
  expertEmergencyWoodBarterStoneFloor: 800,
  expertEmergencyWoodBarterFoodFloor: 1400,
  expertEmergencyWoodBarterMetalFloor: 800,
  // IT14.67: inverse emergency. A 1k-2k wood bank is not "wealth" if food is too
  // low to keep production moving. Once a Market exists, convert the most disposable
  // surplus (wood first, then stone/metal) into a usable food reserve.
  expertEmergencyFoodBarterStartTime: 300,
  expertEmergencyFoodBarterTrigger: 250,
  expertEmergencyFoodBarterCritical: 120,
  expertEmergencyFoodBarterTarget: 650,
  expertEmergencyFoodBarterCooldownSeconds: 4,
  expertEmergencyFoodBarterBatch: 500,
  expertEmergencyFoodBarterWoodTrigger: 1000,
  expertEmergencyFoodBarterWoodFloor: 700,
  expertEmergencyFoodBarterStoneFloor: 500,
  expertEmergencyFoodBarterMetalFloor: 400,
  // IT14.76 recovery layer.  Emergency barter is no longer only an absolute <250F
  // panic button.  In Town/City, a food-limited military economy with huge disposable
  // stockpiles converts surplus into a usable food reserve before production/idles stall.
  expertAdaptiveFoodBarterStartTime: 420,
  expertAdaptiveFoodBarterTarget: 1400,
  expertAdaptiveFoodBarterFinishingTarget: 1800,
  expertAdaptiveFoodBarterSurplusTrigger: 1800,
  expertAdaptiveFoodBarterIdleWorkers: 10,
  expertAdaptiveFoodBarterStoneFloor: 900,
  expertAdaptiveFoodBarterMetalFloor: 1000,
  expertAdaptiveFoodBarterWoodFloor: 1200,
  // A broken opponent is a kill obligation.  Normal casualty/reboom heuristics are
  // suppressed while the finishing army remains viable; only catastrophic collapse
  // may restore the ordinary retreat path.
  expertFinishingPersistMinimumArmy: 14,
  expertFinishingCatastrophicOutnumberRatio: 2.20,
  expertFinishingCatastrophicOutnumberMargin: 10,
  expertFinishingRecoveryOverrideMinimumReserve: 24,
  expertFinishingPersistenceLogSeconds: 12,
  // If local resources are exhausted and many workers are nonproductive, scarcity
  // expansion/Market construction is allowed even during a nominal finishing state.
  expertRecoveryExpansionIdleWorkers: 18,
  expertRecoveryExpansionBankThreshold: 2500,
  expertRecoveryMarketFoodTrigger: 1000,
  expertRecoveryMarketSurplusTrigger: 2200,
  expertRecoveryMarketPriority: 112,
  // Worker-order escalation: a gather command that remains idle is a failed solution.
  // Blacklist that immediate target for the worker and rotate to another resource.
  // IT14.96: failed gather orders are corrected quickly; sustained economic idles
  // are never an acceptable steady state.
  expertFallbackOrderVerifySeconds: 1.25,
  expertFallbackEscalateAfterFailures: 1,
  // Attack-plan champions are specialists, not a substitute for siege and citizen
  // infantry. These caps apply to Petra's normal AttackPlan production path too.
  // IT14.99: strategic champion composition is owned by the Athens elite-core
  // maintainer. Generic AttackPlan may supplement it, but never manufacture
  // champion crossbows; those repeatedly consumed premium resources in 14.98.
  expertAttackPlanChampionGlobalCap: 20,
  expertAttackPlanRangedChampionCap: 5,
  expertAttackPlanCrossbowChampionCap: 0,
  // P2 Tech Push may take a clearly favorable fight with one active core tech instead
  // of idling a 50+ army until both upgrades have fully completed.
  expertP2OpportunityMinimumArmy: 45,
  expertP2OpportunityMinimumActiveTechs: 1,
  // Expert timing doctrines are benchmarked around a normal 200-pop operating
  // economy. IT14.57 makes this a HARD production ceiling: civilian, citizen-soldier,
  // champion/hero and siege queues all count current + engine-training + AI-planned
  // population before another batch is authorized.

  // IT14.58 worker stability / neutral-food annexing. Primary food/wood emergencies
  // may override a lease; ordinary balancing may not turn a worker around mid-walk.
  resourceJobLeaseSeconds: 30,
  resourceJobEmergencyFoodBank: 250,
  resourceJobEmergencyWoodBank: 250,
  neutralFoodAnnexMinimumRemaining: 300,
  neutralFoodAnnexMinimumCCDistance: 32,
  neutralFoodAnnexMaximumCCDistance: 125,
  neutralFoodAnnexClusterRadius: 18,
  neutralFoodAnnexOwnFoodThreshold: 1000,
  neutralFoodAnnexWickerBonus: 1,
  strategicFoundationGraceSeconds: 45,
  resourceFootprintMineralClearance: 14,
  resourceFootprintFoodClearance: 11,
  resourceFootprintMinimumMineralRemaining: 250,
  resourceFootprintMinimumFoodRemaining: 120,
  expertOperatingPopulationCap: 200,
  // IT14.44 P2 research package: during an actual P2 push, buy the first two broad
  // military upgrades before spending deeper into the forge tree, then immediately
  // establish the food+wood eco pair. Higher military tiers wait for eco continuity.
  expertP2MilitaryTechsBeforeEco: 2,
  expertP2MilitaryTechsBeforeSecondEcoPair: 2,
  // IT14.50: after the first Town food+wood eco pair is protected, a live push may
  // keep converting genuine surplus into useful military techs. IT14.49's six-tech
  // ceiling left Melee Attack II unresearched while >1k metal sat idle, so there is
  // deliberately no military-tech count cap here.
  expertP2WarTechFoodReserve: 500,
  expertP2WarTechWoodReserve: 250,
  expertP2WarTechStoneReserve: 0,
  expertP2WarTechMetalReserve: 150,
  // IT14.42: a Town-phase default/huge attack may assemble while techs research, but
  // once P2 is complete it waits for two completed Expert forge upgrades before
  // launching. If the same plan reaches launch strength while Town is still
  // researching, it may go early as a P1 timing attack.
  expertP2AttackRequiredMilitaryTechs: 2,
  // A rush-doctrine follow-up normally preserves momentum with one completed
  // upgrade plus a second active. IT14.56 adds an opportunity exception: a clearly
  // damaged/low-pop opponent may be hit with a smaller active-tech package while the
  // citizen-soldier reserve is still economically productive at home.
  expertP2RushFollowupCompletedMilitaryTechs: 1,
  expertP2RushFollowupActiveMilitaryTechs: 2,
  expertP2RushFollowupOpportunityActiveTechs: 1,
  expertP2RushFollowupWeakEnemyPopulation: 42,
  expertP2RushFollowupCriticalEnemyPopulation: 30,
  expertP2RushFollowupDamageFraction: 0.20,
  expertP1TimingAttackMinimumUnits: 28,
  // Forward infrastructure may deliberately claim territory toward useful neutral
  // resources. Buildings must still pass the normal own-territory legality test.
  forwardAnchorMinimumCCDistance: 58,
  forwardAnchorMaximumCCDistance: 155,
  // A forest is a work district, but repeated dropsites require a genuinely large,
  // actively-worked CONNECTED forest and a meaningful drop-distance improvement.
  woodClusterSearchRadius: 110,
  woodClusterLinkDistance: 22,
  woodDeepenMinimumWorkers: 14,
  woodDeepenExtraWorkersPerStorehouse: 8,
  woodDeepenMinimumRemaining: 1200,
  woodDeepenExtraRemainingPerStorehouse: 300,
  // IT14.69 second-stage lumber emergency. The eight-second watchdog remains the
  // detector; after a sustained hard-zero line, forcibly convert idle/uncommitted
  // economic bodies into long-haul lumberjacks instead of merely recording demand.
  woodEmergencyLevel2Seconds: 12,
  woodEmergencyLevel2TargetWorkers: 20,
  woodEmergencyLevel2ReassignBatch: 12,
  woodDeepenMinimumDistanceImprovement: 3.5,
  woodStorehouseMinimumSpacing: 20,
  // IT14.86: prefer one additional Storehouse on the CURRENT serviced forest as it
  // recedes, then keep working that district before opening a fresh woodline. These
  // gates are intentionally modest and are bypassed by a measured wood-income crisis.
  woodSamePatchReuseMinimumWorkers: 8,
  woodSamePatchReuseMinimumRemaining: 450,
  woodNewDistrictReleaseRemaining: 450,
  // IT14.87: a human wood district is slightly broader than graph-connected trees.
  // Admit one nearby fringe hop so a small clump separated by a narrow gap is not
  // mistaken for a wholly different forest. Continuity remains a preference, never a veto.
  woodPracticalDistrictFringeDistance: 34,
  woodCrisisImmediateBank: 250,
  woodCrisisImmediateActiveWorkers: 2,
  // IT15.8 economic safety kernel. These are emergency invariants, not strategy
  // targets. Once triggered they temporarily outrank rush labor ownership, worker
  // inertia and hard sovereignty until actual resource flow is restored.
  ecoSafetyMinimumTime: 150,
  ecoSafetyCriticalWoodBank: 300,
  ecoSafetyEarlyWarningWoodBank: 250,
  ecoSafetyCriticalFoodBank: 220,
  ecoSafetyMaximumActiveWood: 1,
  ecoSafetyLowActiveWoodWorkers: 6,
  ecoSafetyMaximumActiveFood: 1,
  ecoSafetyExtremeSurplusBank: 1800,
  ecoSafetyExtremeSurplusRatio: 6,
  ecoSafetyOwnedWoodFloor: 80,
  ecoSafetyMinimumWoodWorkers: 12,
  ecoSafetyMaximumWoodWorkers: 24,
  ecoSafetyReassignBatch: 12,
  ecoSafetyMinimumFoodWorkers: 12,
  ecoSafetyFoodSurplusForWoodPeel: 1200,
  ecoSafetyNeutralWoodRescueWorkers: 16,
  ecoSafetyNeutralWoodReleaseBank: 700,
  ecoSafetyEarlyRushRecoveryCivilianCap: 40,
  ecoSafetyLateRushRecoveryCivilianCap: 42,
  ecoSafetyDiagnosticSeconds: 8,
  // IT14.96 adaptive wood-scarcity escape. A P1 rush is an opportunity, not a suicide
  // pact; P2/P3 plans also adapt to the map. If the opening cannot fund sustained wood
  // production, keep one Barracks, accelerate Town, then use Market/barter and/or
  // territorial expansion. Unlaunched P1 rushes are cancelled into the P2 recovery lane.
  strategyWoodPivotMinimumTime: 120,
  strategyWoodPivotMaximumWoodBank: 350,
  strategyWoodPivotMaximumAccessibleWood: 900,
  strategyWoodPivotMaximumLocalWood: 500,
  strategyWoodPivotMaximumIncomeRate: 9,
  strategyWoodPivotPhase2MinimumTime: 300,
  strategyWoodPivotPhase2MinimumPopulation: 55,
  strategyWoodPivotPhase2MinimumFields: 4,
  strategyWoodPivotPhase2CostCoverage: 0.65,
  strategyWoodPivotMarketMinimumDonorBank: 650,
  strategyWoodPivotBarterMinimumDonorFloat: 350,
  strategyWoodPivotBaseExpansionMinimumPopulation: 55,
  woodNewDistrictMinimumAmount: 600,
  woodEmergencyNewDistrictMinimumAmount: 350,
  // IT14.54: these are SOFT caps on LIVE WOOD-SERVICE DISTRICTS, not global
  // Storehouse counts. Mineral-service Storehouses and exhausted old wood dropsites do
  // not consume the wood cap. A phase/wood-income continuity emergency may bypass it.
  maximumVillageWoodStorehouses: 5,
  maximumTownWoodStorehouses: 7,
  woodIncomeWatchMinimumWorkers: 8,
  woodIncomeStallSeconds: 12,
  phase2QueueStallSeconds: 8,
  // Tiny phase shortfalls are cheaper to bridge with one/two emergency wood deliveries
  // than by spending another 100 wood before the phase can start.
  phaseWoodBridgeShortfall: 25,
  phaseWoodRecoveryDropsiteActionPriority: 125,
  // Athens can turn a food/stone surplus into zero-wood ranged production once the
  // Forge exposes unlock_slingers. Costs are read LIVE; these are only strategic floors.
  athensSlingerLowWood: 300,
  athensSlingerUnlockFoodReserve: 600,
  athensSlingerUnlockStoneReserve: 75,
  athensSlingerUnlockMinimumFoodBank: 900,
  ecoTechFoodReserve: 600,
  ecoTechWoodReserve: 300,
  ecoTechSurplusFood: 900,
  ecoTechSurplusWood: 500,
  // IT14.55 smart eco-tech ordering. Research priorities react to the current primary-
  // resource bank rather than following a fixed farm-before-lumber list. These are
  // operating targets, not hard reservations; phase costs and explicit queue reserves
  // still decide whether a technology is actually affordable.
  ecoSmartFoodBankTargetP1: 650,
  ecoSmartWoodBankTargetP1: 550,
  ecoSmartFoodBankTargetP2: 900,
  ecoSmartWoodBankTargetP2: 750,
  ecoSmartAbundanceRatio: 1.6,
  ecoSmartBottleneckPressureBonus: 0.9,
  ecoSmartBottleneckScoreBonus: 110,
  // IT14.56: food/wood productivity research is sequential. One primary eco tech is
  // allowed to enter research, then the economy is re-evaluated before buying the
  // other lane. This prevents "smart ordering" from immediately reserving both techs.
  ecoSequentialMissingPlanGraceSeconds: 30,
  // Once 7-8 productive fields are carrying the war economy, a failed optional farm-
  // hub placement is cooled down instead of retrying every decision tick. A true
  // zero-slot food-capacity deadlock always bypasses this cooldown.
  farmHubRetryCooldownSeconds: 45,
  farmHubRetryMinimumFields: 7,
  farmHubRetryFoodRateFraction: 0.90,
  farmHubRetryFoodBank: 300,
  // IT14.48: Athens uses a broad army-composition target instead of a rigid
  // 2 Hoplite : 1 Marine : 1 Javeliner sequence. Leave other civ defaults alone
  // until their own rosters/doctrines are audited.
  athensMeleeShare: 0.58,
  athensMarineShareOfMelee: 0.30,
  cityStateMeleeShare: 0.67,
  genericMeleeShare: 0.50,
  costs: Object.freeze({
    house: { wood: 100 },
    storehouse: { wood: 100 },
    farmstead: { wood: 100 },
    field: { wood: 100 },
    barracks: { wood: 200 },
    market: { wood: 200, stone: 25, metal: 25 },
    forge: { wood: 200, metal: 50 },
    temple: { food: 50, wood: 200 }
  })
});

function mergePolicy(overrides = {}) {
  return {
    ...DEFAULT_POLICY,
    ...overrides,
    costs: {
      ...DEFAULT_POLICY.costs,
      ...(overrides.costs || {})
    }
  };
}

export { DEFAULT_POLICY, mergePolicy };
