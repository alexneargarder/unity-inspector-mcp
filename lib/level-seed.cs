    public const string HookId = "unity-inspector-mcp.level-seed";
    public const string RestoreSlot = "unity-inspector-mcp.level-seed.restore";
    public const string StartSlot = "unity-inspector-mcp.level-seed.start";
    public const string SeededSlot = "unity-inspector-mcp.level-seed.seeded";
    public const string ResidentSlot = "UnityInspector.LevelSeed.Resident";
    public const string SweepId = "unity-inspector-mcp.level-seed.sweep";
    public const string SweepSlot = "UnityInspector.LevelSeed.SweepResident";
    public const string SweepGateSlot = "UnityInspector.LevelSeed.SweepGate";
    public const string SourceHash = "@source-hash@";
    private static readonly System.Reflection.FieldInfo RandomSlot = AccessTools.Field(typeof(NonDeterministicRandom), "random");
    // Game statics no level load resets, as Type:field:launch value
    private static readonly string[] LaunchStatics = {
        "Doodad:flipCount:0", "PolymorphicAI:laughIndex:0", "EffectsController:meleeStrikeYScale:1", "EffectsController:stunnedStarsCount:0",
        "HeatWaveSpawner:heatWaveSpawnerCount:0", "Map:unitOffsetCount:0", "SometimesSpawn:sometimesIndex:-1", "DoodadCrate:_crateWithPotentialFlexCount:0",
        "BulletRambro:fireCount:0", "BulletBroniversalSoldier:fireCount:0", "DreddBullet:bulletCount:0", "MookMiniGunBullet:miniGunBulletCount:0",
        "PlasmaBullet:upsideDownCount:0", "RocketBombardment:redWhiteAndBlueCount:0", "RocketLaunch:offsetAmount:0", "RocketLaunch:offsetSide:1",
        "HelicopterBossChaingun:introPlayedCount:0", "SortOfFollow:sinXCounter:0", "SortOfFollow:sinYCounter:0", "SortOfFollow:sinXRate:0",
        "SortOfFollow:sinYRate:0", "SortOfFollow:shakeM:0", "SortOfFollow:zoomLevel:1", "MapController:currentDeadMooksInScene:0",
        "MapController:currentActiveMooksInScene:0", "MapController:currentActiveDeadMooksInScene:0", "WeatherController:currentRainM:0",
        "WeatherController:oldRainM:0", "WeatherController:targetRainM:0", "WeatherController:rainEmission:650", "WeatherController:rainTransitioning:False",
        "JungleSeagull:soundFlapDelay:0", "JungleSeagullSmart:soundFlapDelay:0", "ColorShiftController:slowTimeEffectTime:0",
        "ColorShiftController:slowTimeEffectCounter:0", "Map:cagesSinceLastHardcoreCage:3", "Map:havePlacedCageForHardcore:False",
        "Map:deathMatchHelicopterCount:0", "BossSatanSummoner:seenPlayerNum:0", "HeroController:currentCheckPointID:-1", "HeroController:timeBoostTime:0",
        "HeroController:doubleBroSevenAvatarCount:0", "TriggerManager:destroyOffscreenPlayers:False", "TriggerManager:destroyOffscreenFlipDelay:0",
        "AltEnding:killedPresident:False",
    };
    private static readonly string[] RogueforceStatics = {
        "World.Generation.MapGenV4.ProcGenGameMode:isEnabled:False", "Rogueforce.ValueOrchestrator:broDamageRoundingCutOffAccumulation:0",
        "Rogueforce.ValueOrchestrator:currentBroDamageMultiplier:1", "Rogueforce.ValueOrchestrator:depletedUraniumRoundingCutOffAccumulation:0",
        "Rogueforce.ValueOrchestrator:currentDepletedUranium:0", "Rogueforce.ValueOrchestrator:currentMoneyMultiplier:1",
        "Rogueforce.ValueOrchestrator:currentBombardmentValue:30",
    };
    private static readonly string[] ModStatics = {
        "Brostbuster.Slimer:overrideBloodColor:0", "Drunken_Broster.HarmonyPatches+AlienXenomorph_Start_Patch:nextAlienFriendly:False",
        "Swap_Bros_Mod.Main:cooldown:0",
    };
    private static readonly System.Reflection.FieldInfo ChosenHeroes = AccessTools.Field(typeof(HeroController), "heroAlreadyChosenTypes");
    private static readonly System.Reflection.FieldInfo ShrapnelCounter = AccessTools.Field(typeof(Effects.ShrapnelManager), "_counter");
    private static readonly List<System.Reflection.FieldInfo> launchFields = new List<System.Reflection.FieldInfo>();
    private static readonly List<object> launchValues = new List<object>();
    private static readonly List<System.Reflection.FieldInfo> rogueforceFields = new List<System.Reflection.FieldInfo>();
    private static readonly List<object> rogueforceValues = new List<object>();
    private static int savedFreedBros;
    private static List<HeroType> savedUnlocked;
    private static List<HeroType> savedYetToBePlayed;
    private static HeroType savedNextHero;
    private static int savedTruckBlood;
    private static string savedTruckMission;
    private static int[] savedSwapSelection;
    private static Type swapMain;
    private static bool[] savedPlaying;
    private static int[] savedControllers;
    private static string[] savedNames;
    private static PID[] savedPids;
    private static bool[] clearedSlots;
    private static System.Collections.IDictionary cachedMaterials;
    private static System.Reflection.FieldInfo materialsCache;
    private static System.Reflection.PropertyInfo cutoutShader;
    private static System.Reflection.FieldInfo replayKey;
    private static Shader builtShader;
    private static Color builtTint;
    // A float difference of two Time.time values rounds by uptime
    private static readonly string[] IntervalReaders = {
        "EnemyAI:alertTime:15", "XenomorphAI:lastSuspiciousSoundHearTime:3", "XenomorphAI:lastForcedAttackTime:9", "Mook:lastHidingTime:4",
        "SkinnedMook:onBackMurmurTime:3", "MookGrenadier:deathGrenadeDropTime:2", "MookArmouredGuy:lastIdleShing:3", "MookGeneral:lastSpawnTime:2",
        "MookTrooper:lastFireTime:2", "MookopterPolyAI:lastTurnTime:2", "Unit:deathTime:24", "TestVanDammeAnim:lastRecoveredFromAcidTime:2",
        "TestVanDammeAnim:_lastLaughterSoundTime:2", "TestVanDammeAnim:_lastResurectionSoundTime:2", "TestVanDammeAnim:lastHighFiveTime:2:0",
        "TestVanDammeAnim:lastBassTime:3:0", "TestVanDammeAnim:lastJumpTime:13", "TestVanDammeAnim:lastButtonJumpTime:11", "TestVanDammeAnim:leftTapTime:12",
        "TestVanDammeAnim:rightTapTime:12", "TestVanDammeAnim:dashTime:10", "TestVanDammeAnim:lastPathingTime:2", "TestVanDammeAnim:lastHitSoundTime:5",
        "BroBase:lastJumpSoundTime:2", "BroBase:lastClimbSoundTime:2", "BroBase:lastLandSoundTime:2", "BroBase:lastPushSoundTime:2", "BroBase:lastTeleportFlexJumpTime:4",
        "BroBase:lastAirFlexJumpTime:2", "BroLee:lastBroceLeeSoundTime:2", "Broden:specialAttackStartTime:3", "BrondleFly:wasPressingLeftOrRightWhileHanging:2",
        "Desperabro:finishSerenadeTime:7", "Desperabro:lastAttackTime:7", "Desperabro:lastIdleSerenadePlayTime:6", "Desperabro:idleSerenadeStartTime:6",
        "IndianaBrones:jumpIntoSwingTime:7", "IndianaBrones:lastStartFiringTime:2", "IndianaBrones:extendRopeTime:7", "IndianaBrones:lastSwingWithGravityTime:6",
        "IndianaBrones:lastWhipTime:7", "TheBrode:lastPressedFireTime:2", "Xebro:_lastXebroFlipAttackPressTime:2", "Bouncy:lastStepTimeStamp:2",
        "ChainLink:lastDamageTime:2", "DoodadSkullPile:lastPopTime:2", "DoorDoodad:openTime:2", "Flag:lastForceTimeStamp:2", "JigglyBit:lastForceTimeStamp:4",
        "HeroLevelExitPortal:lastLightningSound:4", "Worm:creationTime:3", "CameraMoveAction:timeStart:2", "Announcer:lastAnnouncementTime:2:0",
        "AshBrolliams:lastChainSawMeleeDamageTimeStamp:2", "AlienMosquito:lastBeingStoodOnTime:3", "AssMouthOrifice:recentlyExpelledObjects:2",
        "StatisticsController:lastKillTime:4", "AnimatedSprite:lastAnimFrameTime:3", "MookHellBoomer:warningStartTime:2", "FlashBangExplosion:startTime:4",
        "FlameWallExplosion:startTime:2", "LetterBoxController:tweenStartTime:3", "SkippableCutsceneControl:startTime:2", "CustomLineRenderer+TronTrailSection:time:2",
        "CollapsingDeathmatchLevel:lastFallTime:4", "ParticleCollisionAnimator:lastBloodTrailTime:2", "Doodad:lastDamageTime:2", "DamageableScenery:lastHitTime:2",
        "DreddBullet:fireTime:2", "Animal:spawnTime:1", "AnimatedSprite_test+AnimtionClass:lastAnimFrameTime:3", "AnimatedSprite_test+MovementClass:timeLastGrounded:3",
        "AudioMenu:lastSliderInputTime:15", "AudioMenu:lastToggleInputTime:9", "Blade:specialAttackStartTime:2", "BossBlockPieceFlesh:lastStoodOnTime:2",
        "BossSatanFloatingHead:_stabbedEyeballTime:2", "BroCeasar:lastArnieTime:1", "BrocSnipes:lastAttackingTime:7", "BrocSnipes:specialAttackStartTime:2",
        "Brominator:smashingTime:3", "BronanTheBrobarian:lastArnieTime:1", "BronanTheBrobarian:smashingTime:3", "CaptureTheGIF1+<CaptureRoutine>c__Iterator1:<t>__0:2",
        "Chakram:lastHitUnitTime:2", "ClonePod:lastDoodadHurtTime:2", "ExpendabrosVictoryMenu:lastGoTime:4",
        "GoliathMechAI:lastGrenadeDropTime:1", "HatchDoodad:openTime:1", "HeroController:lastFollowTimeSwitch:2:0", "HeroController:lastFollowTimeSwitchBack:2:0",
        "InGameOptionsMenu:cameraShakeCounter:6", "IndianaBrones:whipReleaseTime:4", "LevelTimer:startTime:3", "Lobby:scrollInputCounter:6", "MainMenu:explanationTime:1",
        "Mech:lastDamageTime:3", "MechWeapon:lastDamageTime:3", "Menu:lastInputTime:42:0", "Menu:toggleTimer:8", "Mook:spawnTime:1", "OptionsMenu:cameraShakeCounter:6",
        "Pickupable:lastPickupTime:2:0", "PlayerHUD:fuelWarningTime:3", "PolymorphicAI:lastAlertedTime:2", "Rewired.Demos.Bullet:deathTime:2",
        "Rewired.Demos.FallbackJoystickIdentificationDemo:nextInputAllowedTime:2", "Rogueforce.PerkSystem.Perks.AddReviveAfterCloseRangeKill:lastKillTime:3",
        "StatisticsController:pauseTime:1", "TFBGames.Logging.RateMeter:sampleStartTime:2", "TakeLargeScreenshot:lastLargeScreenShotTime:2",
        "TakeScreenshot:lastScreenShotTime:2", "Tank:lastDamageTime:3", "TankBro:smashingTime:3", "TankWeapon:lastDamageTime:3", "TestVanDammeAnim:downTapTime:1",
        "TestVanDammeAnim:lastAlertTime:3", "TestVanDammeAnim:projectileTime:6", "TheBrofessional:_lastTeleportTime:2", "VictoryScreen:startTime:1",
        "Villager:spawnTime:1", "WorldMapBird:lastEffortSoundTime:4", "WorldMapBird:lastSquawkSoundTime:4", "WorkshopCustomCampaignBrowser:lastListTime:0|3",
    };
    private const string StoredTimeSlot = "unity-inspector-mcp.stored-times";
    private const double LevelClockOrigin = 256.0;
    public static readonly string[] ClockReaders = {
        "InvulnerabilityFlash:LateUpdate:1", "BoondockBro:Update:1", "Brobocop:RunFiring:1", "BloodWaterfall:RunAnimation:1",
        "Flag:RunJiggle:3", "JigglyBit:RunJiggle:1", "DoodadPiece:Update:1", "StarGrow:Update:3", "AnimatedTextureSynced:Update:1",
        "Rogueforce.PerkSystem.Perks.AddValueModifierOnBroFlex:PerkUpdate:1",
        "Helicopter:Update:1", "AlienWormFacehuggerLauncher:SetCurrentAngle:1", "BotBrain:GetInput:3", "BillyConnolly:CheckInput:2",
        "RobrocopTargetingSystem:Update:1", "Rogueforce.InGamePerkItem:Update:1", "LevelOverScreen:Update:1",
        "BroMakerLib.Vanilla.Specials.BoondockBroSpecial:HandleUpdate:1",
    };
    private static readonly string[] RealClockReaders = {
        "TestVanDammeAnim:Land:1", "TestVanDammeAnim:Jump:1", "Broden:CheckInput:2", "PathfindingController:FindPath:2", "Player:Update:1", "WeepingController:Update:1",
        "Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:HasFired:1", "Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:CanRevive:1", "TimeBroVanDamme:Start:1",
        "GifController:Update:2", "GifController:AddSnapshotToList:1", "GifController:ClearOutdatedSnapshots:1", "Helicopter3D:InputContributionFromOtherPlayers:1",
        "Helicopter3D:RunInput:1", "Helicopter3D:SendInput:2", "Interface.PersistentOverlayUI:HideOverlayMessage:1", "Interface.PersistentOverlayUI:HideSystemDialogOverlay:1",
        "Interface.PersistentOverlayUI:set_BlockOverlayHiding:1", "LevelEditorGUI:OnChunkTagsChanged:1", "LevelEditorGUI:ShowChunksMenu:1",
        "Networking.Networking:set_PauseStream:1", "PingController:Pong:2", "PingController:Update:2", "PingController+PingSampler:InitializeDeltaTime:1",
        "PingController+PingSampler:ShouldPrintWarning:2", "Rewired.Demos.ControlRemappingDemo1+DialogHelper:get_busyTimer:1",
        "Rewired.Demos.ControlRemappingDemo1+DialogHelper:StartBusyTimer:1", "Rewired.Integration.UnityUI.RewiredStandaloneInputModule:SendMoveEventToSelectedObject:1",
        "Rewired.UI.ControlMapper.Window+Timer:get_finished:1", "Rewired.UI.ControlMapper.Window+Timer:get_remaining:1", "Rewired.UI.ControlMapper.Window+Timer:Start:1", "SpriteAnimationPump+<AnimationPump>c__Iterator0:MoveNext:2",
    };
    private static readonly System.Reflection.MethodInfo[] RealGetters = {
        AccessTools.PropertyGetter(typeof(Time), "realtimeSinceStartup"), AccessTools.PropertyGetter(typeof(Time), "unscaledTime"), AccessTools.PropertyGetter(typeof(Time), "unscaledDeltaTime"),
    };
    private static readonly string[] HeldRealClocks = { "HeldRealtime", "HeldUnscaledTime", "HeldUnscaledDelta" };
    // Every held real clock value is a multiple of 1/512 s, exact in float below 2^15 s, so a difference of two never rounds by how long the game has run
    private const double RealStep = 17.0 / 512;
    public const string SetAsideSlot = "UnityInspector.FreshPool.SetAside";
    public const string AudioId = "unity-inspector-mcp.held-audio";
    public const string AudioSlot = "UnityInspector.HeldAudio.Resident";
    public const int RecorderAudio = 0;
    public const int SeededAudio = 1;
    // Each draws from Random only to choose audio, when real-time playback ends, as Type:Method:draws
    private static readonly string[] AudioDraws = { "Sound:LateUpdate:3", "SoundLooper:TryPlay:2", "Sound:PlaySoundEffectAt(AudioClip[],Single,Vector3,Single,Boolean,Boolean,Boolean,Single):1" };
    // Each AudioSource member whose calls follow the held frame clock, as Name(parameter types) and the LevelSeed member a held method calls in its place
    private static readonly string[] HeldAudioCalls = {
        "get_isPlaying() HeldIsPlaying", "get_time() HeldTime", "get_timeSamples() HeldTimeSamples", "Play() HeldPlay", "Play(UInt64) HeldPlaySamples",
        "PlayDelayed(Single) HeldPlayDelayed", "PlayScheduled(Double) HeldPlayScheduled", "PlayOneShot(AudioClip) HeldPlayOneShot",
        "PlayOneShot(AudioClip,Single) HeldPlayOneShotScaled", "Stop() HeldStop", "Pause() HeldPause", "UnPause() HeldUnPause", "set_clip(AudioClip) HeldSetClip",
        "set_time(Single) HeldSetTime", "set_timeSamples(Int32) HeldSetTimeSamples", "set_pitch(Single) HeldSetPitch", "set_loop(Boolean) HeldSetLoop",
    };
    private const int DrawsMask = 1;
    private const int PhaseMask = 2;
    private const int RealMask = 4;
    private const int AudioMask = 8;
    private static object[] audioState;
    private static bool[] audioGates;
    private static List<System.Reflection.MethodBase> audioTargets;
    private static readonly Dictionary<IntPtr, int> audioMasks = new Dictionary<IntPtr, int>();
    private static Dictionary<System.Reflection.MethodInfo, System.Reflection.MethodInfo> heldCalls;
    private static readonly Dictionary<int, bool> heldPrefabs = new Dictionary<int, bool>();
    private static readonly List<string> audioProblems = new List<string>();
    private const int AudioFields = 10;
    public const string AlignSlot = "UnityInspector.FixedStep.Align";
    public const int RecorderAlign = 1;
    public const int WindowAlign = 2;
    // The game's 0.0167 s fixed step runs 0.0333 s a frame, so one frame in 250 runs one step
    public const float FixedLag = 0.9f;
    private static double[] alignCell;
    private static int windowFrame = -1;
    private static readonly System.Reflection.MethodInfo TimeGetter = AccessTools.PropertyGetter(typeof(Time), "time");
    private static readonly System.Reflection.MethodInfo ValueGetter = AccessTools.PropertyGetter(typeof(UnityEngine.Random), "value");
    private static readonly System.Reflection.FieldInfo Pools = AccessTools.Field(typeof(Effects.EffectsControllerPool), "_effectPools");
    private static readonly System.Reflection.FieldInfo PoolBank = AccessTools.Field(typeof(Effects.EffectPool), "_bank");
    // Never a closed generic Instantiate<T>: Mono shares its code across reference types, so the patch breaks every other T
    public static readonly Type[][] InstantiateOverloads = {
        new[] { typeof(UnityEngine.Object) },
        new[] { typeof(UnityEngine.Object), typeof(Vector3), typeof(Quaternion) },
        new[] { typeof(UnityEngine.Object), typeof(Vector3), typeof(Quaternion), typeof(Transform) },
        new[] { typeof(UnityEngine.Object), typeof(Transform), typeof(bool) },
    };
    public const string CallerIndexSlot = "unity-inspector-mcp.inline-callers";
    public const string PendingSlot = "unity-inspector-mcp.inline-callers.pending";
    public const string RecompiledSlot = "unity-inspector-mcp.inline-callers.recompiled";
    public const string WalkSlot = "unity-inspector-mcp.assembly-walk";
    public const string ValueInstancesSlot = "unity-inspector-mcp.value-instantiations";
    private const int SiteInts = 4;
    private static readonly System.Reflection.BindingFlags Declared = System.Reflection.BindingFlags.DeclaredOnly | System.Reflection.BindingFlags.Instance
        | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
    private static int levelSeed;
    private static int pinnedVariant;
    private static bool keyByPosition;
    private static readonly Dictionary<string, int> spawns = new Dictionary<string, int>();
    private static readonly Dictionary<int, int> heroSpawns = new Dictionary<int, int>();
    private static string heroSpawn;
    private static readonly Dictionary<int, string> awakeKeys = new Dictionary<int, string>();
    private static readonly HashSet<int> seeding = new HashSet<int>();
    private static readonly List<UnityEngine.Random.State> ownStreams = new List<UnityEngine.Random.State>();
    private static UnityEngine.Random.State outsideStream;
    private static bool drawingOwn;
    private static double levelClock;
    private static int levelClockFrame;
    private static double levelClockMark = double.NaN;
    private static bool replayPending;
    private static readonly List<ParticleSystem> heldParticles = new List<ParticleSystem>();
    private static readonly List<uint> heldSeeds = new List<uint>();
    private static readonly List<bool> heldAuto = new List<bool>();
    private static readonly Dictionary<string, int> levelParticles = new Dictionary<string, int>();
    private static bool particlesKeyed;
    private static bool active;
    private static bool seedsSweep;
    private static bool[] sweepGate;
    private static readonly HashSet<System.Reflection.MethodBase> seededUnits = new HashSet<System.Reflection.MethodBase>();
    private static readonly List<System.Reflection.MethodBase> unrebuiltUnits = new List<System.Reflection.MethodBase>();
    private static readonly HashSet<System.Reflection.Assembly> scannedAssemblies = new HashSet<System.Reflection.Assembly>();
    private static readonly HashSet<System.Reflection.MethodBase> spawnTargets = new HashSet<System.Reflection.MethodBase>();
    private static System.Reflection.MethodBase patching;
    private static bool sweepInstalled;
    private static System.Reflection.MethodInfo release;
    private static readonly List<System.Reflection.FieldInfo> stampFields = new List<System.Reflection.FieldInfo>();
    private static readonly List<object> stampValues = new List<object>();
    private static readonly List<System.Reflection.FieldInfo> clearFields = new List<System.Reflection.FieldInfo>();
    private static readonly List<System.Reflection.MethodBase> intervalMoves = new List<System.Reflection.MethodBase>();
    private static readonly List<System.Reflection.MethodBase> realMoves = new List<System.Reflection.MethodBase>();
    private static bool intervalsResolved;
    private static bool switched;
    private static bool switchOffPending;
    private const string ClockHostName = "UnityInspector.LevelSeed.Clock";
    private static GameObject clockHost;
    private static System.Reflection.Assembly unitsAssembly;
    private static readonly List<System.Reflection.MethodInfo> unitsPending = new List<System.Reflection.MethodInfo>();
    private static readonly HashSet<System.Reflection.MethodBase> audioPatched = new HashSet<System.Reflection.MethodBase>();
    public const string AudioInstallSlot = "UnityInspector.HeldAudio.Installing";
    private static readonly Func<Func<bool>, bool>[] InstallStages = { ResolveInstall, WalkAssemblies, InstallAudio, InstallUnits, InstallHooks, MoveIntervals, InstallCallers };
    private static int installStage;
    private static int installProgress;
    private static readonly System.Diagnostics.Stopwatch sliceClock = new System.Diagnostics.Stopwatch();

    public static void Set(int seed)
    {
        object[] resident = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        Type residentType = resident == null ? null : (Type)resident[1];
        if (residentType != null && residentType != typeof(LevelSeed) && (string)resident[0] == SourceHash)
        {
            try { residentType.GetMethod("Set").Invoke(null, new object[] { seed }); }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException; }
            return;
        }
        object[] sweep = AppDomain.CurrentDomain.GetData(SweepSlot) as object[];
        if (sweep != null && (Type)sweep[1] == typeof(LevelSeed)) throw new Exception("This copy of LevelSeed holds a sweep's spawn seeding: run Set from another copy");
        sweepGate = SweepGate();
        Deactivate();
        if (ChosenHeroes == null || ShrapnelCounter == null) throw new Exception("HeroController.heroAlreadyChosenTypes or ShrapnelManager._counter is gone");
        if (residentType != typeof(LevelSeed)) BeginInstall();
        if (!RunInstall(-1)) throw new Exception("the level seed install did not finish");
        cachedMaterials = materialsCache == null ? null : (System.Collections.IDictionary)materialsCache.GetValue(null);
        if (builtShader == null && cutoutShader != null)
        {
            builtShader = (Shader)cutoutShader.GetValue(null, null);
            if (builtShader != null)
            {
                Material built = new Material(builtShader);
                builtTint = built.GetColor("_TintColor");
                UnityEngine.Object.DestroyImmediate(built);
            }
        }
        Hold();
        object[] start = (object[])AppDomain.CurrentDomain.GetData(StartSlot);
        savedPlaying = (bool[])start[0];
        savedControllers = (int[])start[1];
        savedNames = (string[])start[2];
        savedPids = (PID[])start[3];
        clearedSlots = (bool[])start[4];
        global::Networking.Networking.SetSeed(seed);
        RandomSlot.SetValue(null, new Randomf(seed ^ 0x5bd1e995));
        Harmony hook = new Harmony(HookId);
        PatchUnits(hook, seededUnits, scannedAssemblies, unrebuiltUnits);
        List<string> failed = PatchCallers(hook, unrebuiltUnits);
        if (failed.Count > 0) throw new Exception("Could not patch the callers that inline a patched method: " + string.Join("; ", failed.ToArray()));
        unrebuiltUnits.Clear();
        ResetSpawns(seed, true);
        switchOffPending = false;
        replayPending = true;
        active = true;
        GateAudio(SeededAudio, true);
    }

    public static string InstallStep(int budgetMs)
    {
        object[] resident = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        Type residentType = resident == null ? null : (Type)resident[1];
        if (residentType != null && residentType != typeof(LevelSeed) && (string)resident[0] == SourceHash)
        {
            try { return (string)residentType.GetMethod("InstallStep").Invoke(null, new object[] { budgetMs }); }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException; }
        }
        object[] sweep = AppDomain.CurrentDomain.GetData(SweepSlot) as object[];
        if (sweep != null && (Type)sweep[1] == typeof(LevelSeed)) throw new Exception("This copy of LevelSeed holds a sweep's spawn seeding: install from another copy");
        if (residentType != typeof(LevelSeed)) BeginInstall();
        bool done = RunInstall(budgetMs);
        return "{\"done\": " + (done ? "true" : "false") + ", \"stage\": \"" + (done ? "done" : InstallStages[installStage].Method.Name) + "\", \"progress\": " + installProgress + "}";
    }

    private static void BeginInstall()
    {
        Harmony hook = new Harmony(HookId);
        if (AppDomain.CurrentDomain.GetData(ResidentSlot) != null)
        {
            foreach (System.Reflection.MethodBase original in hook.GetPatchedMethods().ToList()) hook.Unpatch(original, HarmonyPatchType.All, HookId);
            ForgetCallers(HookId);
        }
        unrebuiltUnits.Clear();
        scannedAssemblies.Clear();
        seededUnits.Clear();
        spawnTargets.Clear();
        patching = null;
        unitsAssembly = null;
        intervalMoves.Clear();
        realMoves.Clear();
        intervalsResolved = false;
        GameObject clock = GameObject.Find(ClockHostName);
        if (clock != null) UnityEngine.Object.DestroyImmediate(clock);
        DropAlignment(0);
        object[] audio = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
        if (audio != null && audio.Length == AudioFields) audio[7] = audio[8] = null;
        installStage = 0;
        AppDomain.CurrentDomain.SetData(ResidentSlot, new object[] { SourceHash, typeof(LevelSeed) });
    }

    private static bool RunInstall(long budgetMs)
    {
        sliceClock.Reset();
        sliceClock.Start();
        Func<bool> tick = () =>
        {
            installProgress++;
            return budgetMs >= 0 && sliceClock.ElapsedMilliseconds >= budgetMs;
        };
        while (installStage < InstallStages.Length)
        {
            if (!InstallStages[installStage](tick)) return false;
            installStage++;
        }
        return true;
    }

    private static bool ResolveInstall(Func<bool> tick)
    {
        launchFields.Clear();
        launchValues.Clear();
        rogueforceFields.Clear();
        rogueforceValues.Clear();
        ResolveStatics(LaunchStatics, false, launchFields, launchValues);
        ResolveStatics(ModStatics, true, launchFields, launchValues);
        ResolveStatics(RogueforceStatics, false, rogueforceFields, rogueforceValues);
        release = AccessTools.DeclaredMethod(typeof(HeroTransport), "ReleaseBros");
        if (release == null) throw new Exception("HeroTransport.ReleaseBros is gone");
        List<CodeInstruction> releaseCode = PatchProcessor.GetOriginalInstructions(release);
        int draws = releaseCode.Count(i => i.operand as System.Reflection.MethodInfo == ValueGetter);
        if (draws != 1) throw new Exception("HeroTransport.ReleaseBros reads Random.value " + draws + " times, expected 1");
        int draw = releaseCode.FindIndex(i => i.operand as System.Reflection.MethodInfo == ValueGetter);
        CodeInstruction load = draw < 2 ? null : releaseCode[draw - 2];
        System.Reflection.Emit.OpCode op = load == null ? System.Reflection.Emit.OpCodes.Nop : load.opcode;
        int slot = op == System.Reflection.Emit.OpCodes.Ldloc_0 ? 0 : op == System.Reflection.Emit.OpCodes.Ldloc_1 ? 1
            : op == System.Reflection.Emit.OpCodes.Ldloc_2 ? 2 : op == System.Reflection.Emit.OpCodes.Ldloc_3 ? 3 : -1;
        Type loaded = slot >= 0 ? release.GetMethodBody().LocalVariables[slot].LocalType
            : (op == System.Reflection.Emit.OpCodes.Ldloc_S || op == System.Reflection.Emit.OpCodes.Ldloc) && load.operand is System.Reflection.LocalVariableInfo
            ? ((System.Reflection.LocalVariableInfo)load.operand).LocalType : null;
        CodeInstruction constant = draw < 1 ? null : releaseCode[draw - 1];
        if (loaded != typeof(TestVanDammeAnim) || constant.opcode != System.Reflection.Emit.OpCodes.Ldc_R4 || !(constant.operand is float) || (float)constant.operand != 360f)
        {
            throw new Exception("HeroTransport.ReleaseBros reads Random.value after " + (load == null ? "nothing" : load + ", " + constant)
                + ", expected a TestVanDammeAnim local's load and ldc.r4 360");
        }
        stampFields.Clear();
        stampValues.Clear();
        clearFields.Clear();
        List<string> statics = new List<string>();
        foreach (string entry in IntervalReaders)
        {
            string[] part = entry.Split(':');
            System.Reflection.FieldInfo field = IntervalField(part);
            if (field == null && part[2].Split('|').Contains("0")) continue;
            if (field == null) throw new Exception("IntervalReaders names " + part[0] + "." + part[1] + ", which the game no longer has");
            if (field.IsStatic != (part.Length > 3)) throw new Exception("IntervalReaders' " + entry + " must name a launch value exactly when the field is static");
            if (field.IsStatic) statics.Add(part[0] + ":" + part[1] + ":" + part[3]);
        }
        ResolveStatics(statics.ToArray(), false, stampFields, stampValues);
        Type materials = LoadedType("BroMakerLib.ResourcesController");
        materialsCache = materials == null ? null : AccessTools.Field(materials, "_materials");
        cutoutShader = materials == null ? null : AccessTools.Property(materials, "Unlit_DepthCutoutColouredImage");
        Type replay = LoadedType("Utility_Mod.HarmonyPatches");
        replayKey = replay == null ? null : AccessTools.Field(replay, "lastReplayedLevelKey");
        tick();
        return true;
    }

    private static bool InstallAudio(Func<bool> tick)
    {
        return PatchAudio(problem => { throw new Exception(problem); }, tick);
    }

    private static bool InstallUnits(Func<bool> tick)
    {
        return PatchUnits(new Harmony(HookId), seededUnits, scannedAssemblies, unrebuiltUnits, tick);
    }

    private static bool InstallHooks(Func<bool> tick)
    {
        Harmony hook = new Harmony(HookId);
        int before = unrebuiltUnits.Count;
        PatchSpawns(hook, true, unrebuiltUnits);
        if (unrebuiltUnits.Count > before && tick()) return false;
        if (PatchOnce(hook, spawnTargets, unrebuiltUnits, AccessTools.Method(typeof(PlayerProgress), "Save"), new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SkipSave")), null, null)
            && tick()) return false;
        if (PatchOnce(hook, spawnTargets, unrebuiltUnits, release, null, null, new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedArrival"), Priority.Last)) && tick()) return false;
        if (PatchOnce(hook, spawnTargets, unrebuiltUnits, AccessTools.Method(typeof(Map), "Awake"), new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeededLevelAwake")), null, null)
            && tick()) return false;
        if (PatchOnce(hook, spawnTargets, unrebuiltUnits, AccessTools.Method(typeof(Map), "Start"), new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedLevelParticles")), null, null)
            && tick()) return false;
        return true;
    }

    private static bool MoveIntervals(Func<bool> tick)
    {
        if (!intervalsResolved)
        {
            object[] scan = (object[])AppDomain.CurrentDomain.GetData(StoredTimeSlot);
            object[] settled = (object[])scan[8];
            Dictionary<string, object[]> found = (Dictionary<string, object[]>)settled[0];
            string game = typeof(Map).Assembly.GetName().Name;
            Dictionary<string, object[]> times = (Dictionary<string, object[]>)settled[1];
            string[][] known = IntervalReaders.Select(entry => entry.Split(':')).Where(part => IntervalField(part) != null).ToArray();
            HashSet<string> listed = new HashSet<string>(known.Select(part => part[0].Replace('+', '/') + "::" + part[1]));
            Func<string, string> named = key => key.Replace('/', '+').Replace("::", ".");
            string[] unlisted = times.Where(time => (bool)time.Value[2] && (string)time.Value[0] == game && !listed.Contains(time.Key)).Select(time => named(time.Key)).ToArray();
            string[] lost = listed.Where(key => !times.ContainsKey(key) || !(bool)times[key][2]).Select(named).ToArray();
            if (unlisted.Length > 0 || lost.Length > 0)
            {
                throw new Exception("IntervalReaders differs from the game's stored times: " + (unlisted.Length > 0 ? "the game stores a time in " + string.Join(", ", unlisted) + ", which it lacks" : "")
                    + (unlisted.Length > 0 && lost.Length > 0 ? "; " : "") + (lost.Length > 0 ? "it lists " + string.Join(", ", lost) + ", where the game stores none" : ""));
            }
            Dictionary<string, int> reads = new Dictionary<string, int>();
            Dictionary<string, string> phase = new Dictionary<string, string>();
            foreach (string entry in ClockReaders)
            {
                string[] part = entry.Split(':');
                phase[part[0] + "." + part[1]] = entry;
            }
            HashSet<string> heldByAudio = new HashSet<string>(RealClockReaders.Select(entry => entry.Split(':')[0] + "." + entry.Split(':')[1]));
            List<string> leveled = new List<string>();
            List<string> held = new List<string>();
            List<string> skipped = new List<string>();
            List<string> unheld = new List<string>();
            foreach (object[] method in found.Values)
            {
                System.Reflection.Module module = (System.Reflection.Module)method[0];
                bool inGame = module.Assembly == typeof(Map).Assembly;
                if (inGame)
                {
                    foreach (string field in (string[])method[3])
                    {
                        int earlier;
                        reads.TryGetValue(field, out earlier);
                        reads[field] = earlier + (int)method[2];
                    }
                }
                bool level = (int)method[2] > 0 && ((string[])method[3]).Length > 0;
                bool real = (int)method[4] > 0 && ((string[])method[5]).Length > 0;
                if (!level && !real) continue;
                System.Reflection.MethodBase resolved;
                try { resolved = module.ResolveMethod((int)method[1]); }
                catch (Exception ex)
                {
                    if (inGame) throw;
                    skipped.Add(module.Name + " 0x" + ((int)method[1]).ToString("x8") + " (unresolved: " + ex.Message + ")");
                    continue;
                }
                if (resolved.ContainsGenericParameters || resolved.IsAbstract)
                {
                    skipped.Add(resolved.DeclaringType.FullName + "." + resolved.Name + " (generic)");
                    continue;
                }
                string name = resolved.DeclaringType.FullName + "." + resolved.Name;
                string clock;
                if (level && phase.TryGetValue(name, out clock))
                {
                    throw new Exception(name + " differences a stored time and reads a phase as ClockReaders' " + clock
                        + ": the level clock and the phase clock each rewrite its Time.time reads, so take it off ClockReaders and keep its phase read out of a stored time's method");
                }
                if (real && inGame && !heldByAudio.Contains(name) && !unheld.Contains(name)) unheld.Add(name);
                if (real && heldByAudio.Contains(name)) real = false;
                if (level && !intervalMoves.Contains(resolved)) intervalMoves.Add(resolved);
                if (real && !realMoves.Contains(resolved)) realMoves.Add(resolved);
                if (!inGame && level && !leveled.Contains(name)) leveled.Add(name);
                if (!inGame && real && !held.Contains(name)) held.Add(name);
            }
            if (unheld.Count > 0) throw new Exception("RealClockReaders lacks the game's " + string.Join(", ", unheld.ToArray()) + ", which compare real time with a stored real time");
            foreach (string[] part in known)
            {
                int count;
                reads.TryGetValue(part[0].Replace('+', '/') + "::" + part[1], out count);
                if (!part[2].Split('|').Contains(count.ToString()))
                {
                    throw new Exception("the game's methods touching " + part[0] + "." + part[1] + " read Time.time " + count + " times, IntervalReaders expects " + part[2].Replace("|", " or "));
                }
            }
            List<string> unreset = new List<string>();
            foreach (KeyValuePair<string, object[]> time in times.Concat((Dictionary<string, object[]>)settled[2]))
            {
                if (!(bool)time.Value[1]) continue;
                System.Reflection.Module owner = ((System.Reflection.Module[])scan[0]).FirstOrDefault(walked => walked.Assembly.GetName().Name == (string)time.Value[0]);
                int split = time.Key.LastIndexOf("::", StringComparison.Ordinal);
                Type type = owner == null ? null : owner.Assembly.GetType(time.Key.Substring(0, split).Replace('/', '+'));
                System.Reflection.FieldInfo field = type == null ? null : AccessTools.DeclaredField(type, time.Key.Substring(split + 2));
                if (field == null || !field.IsStatic) throw new Exception("no static field " + named(time.Key) + " to put back at the seeded load");
                if (stampFields.Any(reset => reset.DeclaringType == field.DeclaringType && reset.Name == field.Name)) continue;
                if (type.ContainsGenericParameters)
                {
                    if (!unreset.Contains(named(time.Key))) unreset.Add(named(time.Key));
                    continue;
                }
                if (time.Value[3] == null)
                {
                    if (!clearFields.Contains(field)) clearFields.Add(field);
                    continue;
                }
                stampFields.Add(field);
                stampValues.Add(Convert.ChangeType(time.Value[3], field.FieldType, System.Globalization.CultureInfo.InvariantCulture));
            }
            if (leveled.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + leveled.Count + " mod methods read the level clock: " + string.Join(", ", leveled.ToArray()));
            if (held.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + held.Count + " mod methods read the held real clock: " + string.Join(", ", held.ToArray()));
            if (skipped.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + skipped.Count + " mod methods touching a stored time stay on the game's clocks: " + string.Join(", ", skipped.ToArray()));
            if (unreset.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + unreset.Count + " static stored times of a generic type keep their value at a seeded load: " + string.Join(", ", unreset.ToArray()));
            if (realMoves.Count > 0 && audioState == null)
            {
                audioState = (object[])AppDomain.CurrentDomain.GetData(AudioSlot);
                audioGates = (bool[])audioState[1];
            }
            intervalsResolved = true;
        }
        Harmony hook = new Harmony(HookId);
        HarmonyMethod toStoredClocks = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "ToStoredClocks"), Priority.Last);
        foreach (System.Reflection.MethodBase method in intervalMoves.Concat(realMoves))
        {
            if (PatchOnce(hook, spawnTargets, unrebuiltUnits, method, null, null, toStoredClocks) && tick()) return false;
        }
        return true;
    }

    private static bool InstallCallers(Func<bool> tick)
    {
        List<string> failed = PatchCallers(new Harmony(HookId), unrebuiltUnits, tick);
        if (failed == null) return false;
        if (failed.Count > 0) throw new Exception("Could not patch the callers that inline a patched method: " + string.Join("; ", failed.ToArray()));
        unrebuiltUnits.Clear();
        return true;
    }

    public static void Deactivate()
    {
        active = false;
        GateAudio(SeededAudio, false);
        ResetSpawns(0, false);
        drawingOwn = false;
        switchOffPending = switched;
        replayPending = false;
        levelParticles.Clear();
        particlesKeyed = false;
    }

    public static void Hold(bool pin = true)
    {
        if (AppDomain.CurrentDomain.GetData(RestoreSlot) is Action) return;
        Type swap = LoadedType("Swap_Bros_Mod.Main");
        int rambro = swap == null || !pin ? 0 : ((List<string>)AccessTools.Field(swap, "currentBroList").GetValue(null)).IndexOf("Rambro");
        if (rambro < 0)
        {
            throw new Exception("Swap Bros Mod's bro list holds no Rambro, whom a seeded run starts every player as. Put Rambro back in Swap Bros Mod's bro list: "
                + "enable him in its bro filter, or in IronBro turn on its \"Ignore currently unlocked bros in IronBro\". Nothing was changed.");
        }
        PlayerProgress progress = PlayerProgress.Instance;
        savedFreedBros = progress.freedBros;
        savedUnlocked = new List<HeroType>(progress.unlockedHeroes);
        savedYetToBePlayed = new List<HeroType>(progress.yetToBePlayedUnlockedHeroes);
        savedNextHero = HeroController.nextHeroType;
        savedTruckBlood = progress.truckBloodSplatter;
        savedTruckMission = progress.lastMissionThatBloodiedTheTruck;
        swapMain = swap;
        int[] selection = SwapSelection(swap);
        savedSwapSelection = selection == null ? null : (int[])selection.Clone();
        int players = HeroController.PIDS.Length;
        savedPlaying = new bool[players];
        savedNames = new string[players];
        for (int i = 0; i < players; i++)
        {
            savedPlaying[i] = HeroController.IsPlayerPlaying(i);
            savedNames[i] = HeroController.GetPlayerName(i);
        }
        savedControllers = (int[])HeroController.playerControllerIDs.Clone();
        savedPids = (PID[])HeroController.PIDS.Clone();
        clearedSlots = new bool[players];
        AppDomain.CurrentDomain.SetData(StartSlot, new object[] { savedPlaying, savedControllers, savedNames, savedPids, clearedSlots });
        AppDomain.CurrentDomain.SetData(RestoreSlot, (Action)RestoreProgress);
        if (pin && selection != null)
        {
            for (int i = 0; i < selection.Length; i++) selection[i] = rambro;
        }
    }

    private static int[] SwapSelection(Type swap)
    {
        if (swap == null) return null;
        object settings = AccessTools.Field(swap, "settings").GetValue(null);
        return (int[])AccessTools.Field(settings.GetType(), "selGridInt").GetValue(settings);
    }

    public static void SeedSpawns(bool on, int salt, int variant)
    {
        object[] resident = AppDomain.CurrentDomain.GetData(SweepSlot) as object[];
        Type residentType = resident == null ? null : (Type)resident[1];
        if (residentType != null && residentType != typeof(LevelSeed) && (string)resident[0] == SourceHash)
        {
            try { residentType.GetMethod("SeedSpawns").Invoke(null, new object[] { on, salt, variant }); }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException; }
            return;
        }
        if (!on)
        {
            if (residentType != typeof(LevelSeed)) return;
            active = false;
            sweepGate[0] = false;
            drawingOwn = false;
            ResetSpawns(0, false);
            return;
        }
        object[] seeded = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        if (seeded != null && (Type)seeded[1] == typeof(LevelSeed)) throw new Exception("This copy of LevelSeed is Set's resident: gate a sweep's spawn seeding from a copy nested in a script of its own");
        Harmony hook = new Harmony(SweepId);
        seedsSweep = true;
        sweepGate = SweepGate();
        if (residentType != typeof(LevelSeed))
        {
            if (resident != null)
            {
                foreach (System.Reflection.MethodBase original in hook.GetPatchedMethods().ToList()) hook.Unpatch(original, HarmonyPatchType.All, SweepId);
                ForgetCallers(SweepId);
            }
            unrebuiltUnits.Clear();
            scannedAssemblies.Clear();
            seededUnits.Clear();
            spawnTargets.Clear();
            patching = null;
            unitsAssembly = null;
            sweepInstalled = false;
            AppDomain.CurrentDomain.SetData(SweepSlot, new object[] { SourceHash, typeof(LevelSeed) });
        }
        PatchUnits(hook, seededUnits, scannedAssemblies, unrebuiltUnits);
        if (!sweepInstalled)
        {
            PatchSpawns(hook, false, unrebuiltUnits);
            PinVariant(hook, unrebuiltUnits);
            sweepInstalled = true;
        }
        List<string> failed = PatchCallers(hook, unrebuiltUnits);
        if (failed.Count > 0) throw new Exception("Could not patch the callers that inline a patched method: " + string.Join("; ", failed.ToArray()));
        unrebuiltUnits.Clear();
        ResetSpawns(salt, false);
        pinnedVariant = variant;
        active = true;
        sweepGate[0] = true;
    }

    private static bool[] SweepGate()
    {
        bool[] gate = AppDomain.CurrentDomain.GetData(SweepGateSlot) as bool[];
        if (gate == null) AppDomain.CurrentDomain.SetData(SweepGateSlot, gate = new bool[1]);
        return gate;
    }

    // Harmony orders the two residents' handlers on a method by install order, so Set's pass while the sweep's gate is on
    private static bool SweepSeeds()
    {
        return !seedsSweep && sweepGate != null && sweepGate[0];
    }

    private static void ResetSpawns(int salt, bool byPosition)
    {
        levelSeed = salt;
        keyByPosition = byPosition;
        spawns.Clear();
        heroSpawns.Clear();
        heroSpawn = null;
        awakeKeys.Clear();
        seeding.Clear();
        ownStreams.Clear();
    }

    private static bool PatchUnits(Harmony hook, HashSet<System.Reflection.MethodBase> patched, HashSet<System.Reflection.Assembly> scanned, List<System.Reflection.MethodBase> added,
        Func<bool> tick = null)
    {
        HarmonyMethod own = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "OwnDraws"), Priority.Last);
        HarmonyMethod seed = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedSpawn"));
        HarmonyMethod end = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndSpawn"));
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (scanned.Contains(assembly)) continue;
            if (assembly != unitsAssembly)
            {
                unitsPending.Clear();
                foreach (Type type in TypesOf(assembly))
                {
                    if (!typeof(TestVanDammeAnim).IsAssignableFrom(type)) continue;
                    foreach (string name in new[] { "Awake", "Start" })
                    {
                        System.Reflection.MethodInfo method = type.GetMethod(name, Declared, null, Type.EmptyTypes, null);
                        if (method != null && !method.IsAbstract) unitsPending.Add(method);
                    }
                }
                unitsAssembly = assembly;
            }
            foreach (System.Reflection.MethodInfo method in unitsPending)
            {
                bool done = true;
                try { done = PatchOnce(hook, patched, added, method, seed, end, own); }
                catch (Exception ex)
                {
                    if (!Aborting(ex)) patched.Add(method);
                }
                if (done && tick != null && tick()) return false;
            }
            scanned.Add(assembly);
        }
        return true;
    }

    // A Main() stopped inside a Patch leaves its method in patching: only the method's patch info tells whether the patch landed
    private static bool PatchOnce(Harmony hook, HashSet<System.Reflection.MethodBase> patched, List<System.Reflection.MethodBase> added, System.Reflection.MethodBase method,
        HarmonyMethod prefix, HarmonyMethod finalizer, HarmonyMethod transpiler, HarmonyMethod postfix = null)
    {
        if (method == patching)
        {
            Patches info = Harmony.GetPatchInfo(method);
            if (info != null && info.Prefixes.Concat(info.Postfixes).Concat(info.Transpilers).Concat(info.Finalizers).Any(p => p.owner == hook.Id))
            {
                added.Add(method);
                patching = null;
                return true;
            }
            patched.Remove(method);
        }
        if (patched.Contains(method)) return false;
        patching = method;
        patched.Add(method);
        try { hook.Patch(method, prefix: prefix, postfix: postfix, transpiler: transpiler, finalizer: finalizer); }
        catch (Exception ex)
        {
            if (!Aborting(ex))
            {
                patching = null;
                patched.Remove(method);
            }
            throw;
        }
        added.Add(method);
        patching = null;
        return true;
    }

    // Harmony wraps a stop landing in its detour in a HarmonyException
    private static bool Aborting(Exception ex)
    {
        if ((System.Threading.Thread.CurrentThread.ThreadState & System.Threading.ThreadState.AbortRequested) != 0) return true;
        for (; ex != null; ex = ex.InnerException)
        {
            if (ex is System.Threading.ThreadAbortException) return true;
        }
        return false;
    }

    private static void PatchSpawns(Harmony hook, bool byPosition, List<System.Reflection.MethodBase> added)
    {
        HarmonyMethod own = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "OwnDraws"), Priority.Last);
        HarmonyMethod isolate = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "IsolateCreation"));
        HarmonyMethod restore = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndCreation"));
        foreach (Type[] overload in InstantiateOverloads)
        {
            PatchOnce(hook, spawnTargets, added, AccessTools.Method(typeof(UnityEngine.Object), "Instantiate", overload), isolate, restore, null);
        }
        PatchOnce(hook, spawnTargets, added, AccessTools.Method(typeof(GameObject), "AddComponent", new[] { typeof(Type) }), isolate, restore, null);
        HarmonyMethod flex = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedFlex"));
        HarmonyMethod endFlex = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndFlex"));
        PatchOnce(hook, spawnTargets, added, AccessTools.Method(typeof(Player), "InstantiateHero"), flex, endFlex, own);
        Type loadHero = LoadedType("BroMakerLib.Loaders.LoadHero");
        System.Reflection.MethodInfo assign = loadHero == null ? null : AccessTools.Method(loadHero, "AssignFlexPower");
        if (assign != null) PatchOnce(hook, spawnTargets, added, assign, flex, endFlex, own);
        if (byPosition)
        {
            PatchOnce(hook, spawnTargets, added, AccessTools.Method(typeof(Player), "SpawnHero"), new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EnterHeroSpawn")),
                new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "LeaveHeroSpawn")), null);
        }
    }

    private static void PinVariant(Harmony hook, List<System.Reflection.MethodBase> added)
    {
        Type hero = LoadedType("BroMakerLib.CustomObjects.Bros.CustomHero");
        if (hero == null) return;
        HarmonyMethod pinned = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "PinnedVariant"));
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            foreach (Type type in TypesOf(assembly))
            {
                if (!hero.IsAssignableFrom(type)) continue;
                System.Reflection.MethodInfo method = type.GetMethod("GetVariant", Declared, null, Type.EmptyTypes, null);
                if (method == null || method.IsAbstract || method.ReturnType != typeof(int)) continue;
                PatchOnce(hook, spawnTargets, added, method, pinned, null, null);
            }
        }
    }

    private static bool PinnedVariant(ref int __result)
    {
        if (!active) return true;
        __result = pinnedVariant;
        return false;
    }

    // Mono's mono_method_check_inlining: a caller compiled before a patch on such a method keeps an inlined copy of its original body
    public static bool Inlinable(System.Reflection.MethodBase method)
    {
        if (method.DeclaringType == null || typeof(MarshalByRefObject).IsAssignableFrom(method.DeclaringType)) return false;
        System.Reflection.MethodBody body;
        try { body = method.GetMethodBody(); }
        catch (Exception) { return false; }
        if (body == null || body.ExceptionHandlingClauses.Count > 0) return false;
        System.Reflection.MethodImplAttributes flags = method.GetMethodImplementationFlags();
        if ((flags & System.Reflection.MethodImplAttributes.Synchronized) != 0) return false;
        if (body.GetILAsByteArray().Length >= InlineLimit() && ((int)flags & 0x100) == 0) return false;
        if ((flags & System.Reflection.MethodImplAttributes.NoInlining) == 0) return true;
        // A Harmony patch sets NoInlining in the runtime's flags, so only the assembly file tells whether the method declares it
        HashSet<int> declared;
        return ((Dictionary<string, HashSet<int>>)CallerIndex()[2]).TryGetValue(method.Module.FullyQualifiedName, out declared) && !declared.Contains(method.MetadataToken);
    }

    private static int InlineLimit()
    {
        int limit = 20;
        string set = Environment.GetEnvironmentVariable("MONO_INLINELIMIT");
        if (set != null) int.TryParse(set, out limit);
        return limit;
    }

    // Patch every target first: a caller rebuilt before a short target's patch inlines that target again
    public static List<string> PatchCallers(Harmony hook, IEnumerable<System.Reflection.MethodBase> targets, Func<bool> tick = null)
    {
        Dictionary<string, Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>> byId
            = AppDomain.CurrentDomain.GetData(PendingSlot) as Dictionary<string, Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>>;
        if (byId == null) AppDomain.CurrentDomain.SetData(PendingSlot, byId = new Dictionary<string, Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>>());
        Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>> pendingByTarget;
        if (!byId.TryGetValue(hook.Id, out pendingByTarget)) byId[hook.Id] = pendingByTarget = new Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>();
        Dictionary<string, HashSet<IntPtr>> rebuiltById = AppDomain.CurrentDomain.GetData(RecompiledSlot) as Dictionary<string, HashSet<IntPtr>>;
        if (rebuiltById == null) AppDomain.CurrentDomain.SetData(RecompiledSlot, rebuiltById = new Dictionary<string, HashSet<IntPtr>>());
        HashSet<IntPtr> recompiled;
        if (!rebuiltById.TryGetValue(hook.Id, out recompiled)) rebuiltById[hook.Id] = recompiled = new HashSet<IntPtr>();
        List<System.Reflection.MethodBase> rebuild = new List<System.Reflection.MethodBase>();
        HashSet<IntPtr> queued = new HashSet<IntPtr>();
        foreach (System.Reflection.MethodBase target in targets)
        {
            Dictionary<IntPtr, System.Reflection.MethodBase> callers;
            if (!pendingByTarget.TryGetValue(target.MethodHandle.Value, out callers))
            {
                callers = new Dictionary<IntPtr, System.Reflection.MethodBase>();
                if (Inlinable(target))
                {
                    object[] index = CallerIndex();
                    System.Reflection.Module[] modules = (System.Reflection.Module[])index[0];
                    Dictionary<string, List<int>> sites = (Dictionary<string, List<int>>)index[1];
                    object[] found = AppDomain.CurrentDomain.GetData(ValueInstancesSlot) as object[];
                    if (found == null)
                    {
                        WalkAssemblies(null);
                        found = (object[])AppDomain.CurrentDomain.GetData(ValueInstancesSlot);
                    }
                    if (found[3] == null)
                    {
                        Dictionary<string, List<object[]>> templates = (Dictionary<string, List<object[]>>)found[1];
                        Dictionary<string, List<string[]>> closed = new Dictionary<string, List<string[]>>();
                        HashSet<string> done = new HashSet<string>();
                        Queue<object[]> work = new Queue<object[]>((List<object[]>)found[0]);
                        while (work.Count > 0 && done.Count < 200000)
                        {
                            object[] entry = work.Dequeue();
                            string[] typeArgs = (string[])entry[2];
                            string[] methodArgs = (string[])entry[4] ?? new string[0];
                            string key = (string)entry[1];
                            if (!done.Add(entry[0] + " " + key + "[" + string.Join(",", typeArgs) + "|" + string.Join(",", methodArgs) + "]")) continue;
                            if (((bool[])entry[3]).Concat((bool[])entry[5] ?? new bool[0]).Any(value => value))
                            {
                                string type = (string)entry[0] == "M" ? key.Substring(0, key.IndexOf("::", StringComparison.Ordinal)) : key;
                                if (typeArgs.Length > 0) type = type.Insert(type.IndexOf(", ", StringComparison.Ordinal), "[" + string.Join(",", typeArgs.Select(argument => "[" + argument + "]").ToArray()) + "]");
                                List<string[]> list;
                                if (!closed.TryGetValue(key, out list)) closed[key] = list = new List<string[]>();
                                list.Add(new[] { type }.Concat(methodArgs).ToArray());
                            }
                            List<object[]> owned;
                            if (!templates.TryGetValue(key, out owned)) continue;
                            foreach (object[] template in owned)
                            {
                                object[] filled = new object[template.Length];
                                filled[0] = template[0];
                                filled[1] = template[1];
                                bool open = false;
                                for (int part = 2; part < 6; part += 2)
                                {
                                    string[] parameters = (string[])template[part];
                                    if (parameters == null) continue;
                                    bool[] values = (bool[])template[part + 1];
                                    string[] bound = new string[parameters.Length];
                                    bool[] boundValues = new bool[parameters.Length];
                                    for (int j = 0; j < parameters.Length; j++)
                                    {
                                        string name = parameters[j];
                                        boundValues[j] = values[j];
                                        for (int p = 0; p < typeArgs.Length; p++)
                                        {
                                            if (name == "{T" + p + "}") boundValues[j] = ((bool[])entry[3])[p];
                                            name = name.Replace("{T" + p + "}", typeArgs[p]);
                                        }
                                        for (int p = 0; p < methodArgs.Length; p++)
                                        {
                                            if (name == "{M" + p + "}") boundValues[j] = ((bool[])entry[5])[p];
                                            name = name.Replace("{M" + p + "}", methodArgs[p]);
                                        }
                                        if (name.Contains("{") || name.Length > 2000) open = true;
                                        bound[j] = name;
                                    }
                                    filled[part] = bound;
                                    filled[part + 1] = boundValues;
                                }
                                if (!open) work.Enqueue(filled);
                            }
                        }
                        found[3] = closed;
                    }
                    Dictionary<string, List<string[]>> instances = (Dictionary<string, List<string[]>>)found[3];
                    int limit = InlineLimit();
                    HashSet<IntPtr> seen = new HashSet<IntPtr> { target.MethodHandle.Value };
                    Queue<System.Reflection.MethodBase> pending = new Queue<System.Reflection.MethodBase>();
                    pending.Enqueue(target);
                    while (pending.Count > 0)
                    {
                        System.Reflection.MethodBase callee = pending.Dequeue();
                        Type declaring = callee.DeclaringType.IsGenericType ? callee.DeclaringType.GetGenericTypeDefinition() : callee.DeclaringType;
                        System.Reflection.MethodBase defined = callee.IsGenericMethod ? ((System.Reflection.MethodInfo)callee).GetGenericMethodDefinition() : callee;
                        if (declaring != callee.DeclaringType) defined = System.Reflection.MethodBase.GetMethodFromHandle(defined.MethodHandle, declaring.TypeHandle);
                        List<int> at;
                        if (!sites.TryGetValue(declaring.FullName + "::" + callee.Name + "(" + string.Join(",", defined.GetParameters().Select(p => ParameterName(p.ParameterType)).ToArray()) + ")", out at)) continue;
                        bool dispatched = callee.IsVirtual && !callee.IsFinal && !callee.DeclaringType.IsSealed;
                        for (int i = 0; i < at.Count; i += SiteInts)
                        {
                            if (dispatched && at[i + 2] == 0) continue;
                            System.Reflection.MethodBase caller;
                            try { caller = modules[at[i]].ResolveMethod(at[i + 1]); }
                            catch (Exception) { continue; }
                            // A type initializer runs once, compiled only then, so no compiled copy of it outlives a patch
                            if (caller == null || caller.IsStatic && caller is System.Reflection.ConstructorInfo || !seen.Add(caller.MethodHandle.Value)) continue;
                            bool deeper = (at[i + 3] < limit || ((int)caller.GetMethodImplementationFlags() & 0x100) != 0) && Inlinable(caller);
                            List<System.Reflection.MethodBase> copies = new List<System.Reflection.MethodBase>();
                            Type owner = caller.DeclaringType;
                            List<string[]> names;
                            if (!caller.ContainsGenericParameters) copies.Add(caller);
                            // Shared generic code inlines nothing, but each value-type instantiation of generic code compiles a copy of its own that does
                            else if (instances.TryGetValue(owner.FullName + ", " + owner.Assembly.GetName().Name
                                + (caller.IsGenericMethodDefinition ? "::" + caller.Name + "/" + caller.GetParameters().Length + "/" + caller.GetGenericArguments().Length : ""), out names))
                            {
                                foreach (string[] name in names)
                                {
                                    // An instantiation naming a type no loaded assembly holds never ran, so it has no compiled copy
                                    try
                                    {
                                        Type closed = Resolve(name[0]);
                                        Type[] arguments = name.Skip(1).Select(argument => Resolve(argument)).ToArray();
                                        if (closed == null || arguments.Contains(null)) continue;
                                        System.Reflection.MethodBase copy = closed == owner ? caller : System.Reflection.MethodBase.GetMethodFromHandle(caller.MethodHandle, closed.TypeHandle);
                                        copies.Add(caller.IsGenericMethodDefinition ? ((System.Reflection.MethodInfo)copy).MakeGenericMethod(arguments) : copy);
                                    }
                                    catch (ArgumentException)
                                    {
                                    }
                                }
                            }
                            foreach (System.Reflection.MethodBase copy in copies)
                            {
                                if (copy != caller && !seen.Add(copy.MethodHandle.Value)) continue;
                                callers[copy.MethodHandle.Value] = copy;
                                if (deeper) pending.Enqueue(copy);
                            }
                        }
                    }
                }
                pendingByTarget[target.MethodHandle.Value] = callers;
                if (tick != null && tick()) return null;
            }
            // A target's caller stays pending until a rebuild begun after the target's patch succeeds: an earlier rebuild of it inlined the target
            foreach (System.Reflection.MethodBase caller in callers.Values)
            {
                if (queued.Add(caller.MethodHandle.Value)) rebuild.Add(caller);
            }
        }
        HarmonyMethod recompile = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "Recompile"), Priority.Last);
        List<string> failed = new List<string>();
        foreach (System.Reflection.MethodBase caller in rebuild)
        {
            try
            {
                // A Patch adding nothing rebuilds the replacement once and leaves the caller its one Recompile
                if (recompiled.Contains(caller.MethodHandle.Value)) hook.CreateProcessor(caller).Patch();
                else
                {
                    hook.Patch(caller, transpiler: recompile);
                    recompiled.Add(caller.MethodHandle.Value);
                }
            }
            catch (Exception ex)
            {
                Exception cause = ex;
                while (cause is System.Reflection.TargetInvocationException && cause.InnerException != null) cause = cause.InnerException;
                failed.Add(caller.DeclaringType.FullName + "." + caller.Name + ": " + cause.Message);
                continue;
            }
            // Every target with an entry was patched before this rebuild began
            foreach (Dictionary<IntPtr, System.Reflection.MethodBase> callers in pendingByTarget.Values) callers.Remove(caller.MethodHandle.Value);
            if (tick != null && tick()) return null;
        }
        return failed;
    }

    public static void ForgetCallers(string id)
    {
        Dictionary<string, Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>> byId
            = AppDomain.CurrentDomain.GetData(PendingSlot) as Dictionary<string, Dictionary<IntPtr, Dictionary<IntPtr, System.Reflection.MethodBase>>>;
        if (byId != null) byId.Remove(id);
        Dictionary<string, HashSet<IntPtr>> rebuiltById = AppDomain.CurrentDomain.GetData(RecompiledSlot) as Dictionary<string, HashSet<IntPtr>>;
        if (rebuiltById != null) rebuiltById.Remove(id);
    }

    private static object[] CallerIndex()
    {
        object[] index = AppDomain.CurrentDomain.GetData(CallerIndexSlot) as object[];
        if (index != null) return index;
        WalkAssemblies(null);
        return (object[])AppDomain.CurrentDomain.GetData(CallerIndexSlot);
    }

    // A visitor: its result slot, whether it needs a file given its published results, its results made from the walk's modules, its files and those results, its visit of one method body (results, module index, method)
    // and optionally what it publishes from its complete results
    private static readonly object[][] WalkVisitors = {
        new object[]
        {
            CallerIndexSlot,
            (Func<object, string, bool>)((published, file) => published == null),
            (Func<System.Reflection.Module[], string[], object, object>)((modules, files, published) =>
            {
                Dictionary<string, HashSet<int>> noInlining = new Dictionary<string, HashSet<int>>();
                foreach (System.Reflection.Module module in modules) noInlining[module.FullyQualifiedName] = new HashSet<int>();
                return new object[] { modules, new Dictionary<string, List<int>>(), noInlining };
            }),
            (Action<object, int, Mono.Cecil.MethodDefinition>)((results, module, method) =>
            {
                object[] index = (object[])results;
                Dictionary<string, List<int>> sites = (Dictionary<string, List<int>>)index[1];
                if ((method.ImplAttributes & Mono.Cecil.MethodImplAttributes.NoInlining) != 0)
                {
                    ((Dictionary<string, HashSet<int>>)index[2])[((System.Reflection.Module[])index[0])[module].FullyQualifiedName].Add(method.MetadataToken.ToInt32());
                }
                int size = method.Body.CodeSize;
                foreach (Mono.Cecil.Cil.Instruction instruction in method.Body.Instructions)
                {
                    Mono.Cecil.Cil.Code code = instruction.OpCode.Code;
                    if (code != Mono.Cecil.Cil.Code.Call && code != Mono.Cecil.Cil.Code.Callvirt && code != Mono.Cecil.Cil.Code.Newobj) continue;
                    Mono.Cecil.MethodReference called = instruction.Operand as Mono.Cecil.MethodReference;
                    if (called == null) continue;
                    string[] parameters = new string[called.Parameters.Count];
                    for (int i = 0; i < parameters.Length; i++) parameters[i] = ParameterName(called.Parameters[i].ParameterType);
                    string key = called.DeclaringType.GetElementType().FullName.Replace('/', '+') + "::" + called.Name + "(" + string.Join(",", parameters) + ")";
                    List<int> list;
                    if (!sites.TryGetValue(key, out list)) sites[key] = list = new List<int>();
                    list.Add(module);
                    list.Add(method.MetadataToken.ToInt32());
                    list.Add(code == Mono.Cecil.Cil.Code.Callvirt ? 0 : 1);
                    list.Add(size);
                }
            }),
        },
        new object[]
        {
            ValueInstancesSlot,
            // closed instantiations, templates by the generic type or method whose parameters they hold, ids seen, the closure once built
            (Func<object, string, bool>)((published, file) => published == null),
            (Func<System.Reflection.Module[], string[], object, object>)((modules, files, published) => new object[] { new List<object[]>(), new Dictionary<string, List<object[]>>(), new HashSet<string>(), null }),
            (Action<object, int, Mono.Cecil.MethodDefinition>)((results, module, method) =>
            {
                object[] found = (object[])results;
                Mono.Cecil.TypeDefinition owner = method.DeclaringType;
                string typeSeen = "type " + owner.FullName + ", " + owner.Module.Assembly.Name.Name;
                if (!((HashSet<string>)found[2]).Contains(typeSeen))
                {
                    if (owner.BaseType != null) Instantiations(found, owner.BaseType, method);
                    foreach (Mono.Cecil.InterfaceImplementation implemented in owner.Interfaces) Instantiations(found, implemented.InterfaceType, method);
                    ((HashSet<string>)found[2]).Add(typeSeen);
                }
                foreach (Mono.Cecil.Cil.Instruction instruction in method.Body.Instructions)
                {
                    Mono.Cecil.MethodReference called = instruction.Operand as Mono.Cecil.MethodReference;
                    Mono.Cecil.FieldReference field = instruction.Operand as Mono.Cecil.FieldReference;
                    Mono.Cecil.TypeReference type = instruction.Operand as Mono.Cecil.TypeReference;
                    if (field != null) type = field.DeclaringType;
                    if (called != null)
                    {
                        type = called.DeclaringType;
                        Mono.Cecil.GenericInstanceMethod generic = called as Mono.Cecil.GenericInstanceMethod;
                        if (generic != null)
                        {
                            foreach (Mono.Cecil.TypeReference argument in generic.GenericArguments) Instantiations(found, argument, method);
                            Mono.Cecil.GenericInstanceType declaring = generic.DeclaringType as Mono.Cecil.GenericInstanceType;
                            object[] typeArgs = declaring == null ? new object[] { new string[0], new bool[0] } : Arguments(declaring.GenericArguments);
                            object[] methodArgs = Arguments(generic.GenericArguments);
                            if (typeArgs != null && methodArgs != null)
                            {
                                Mono.Cecil.TypeReference element = generic.DeclaringType.GetElementType();
                                Record(found, method, new object[] { "M", TypeKey(element) + "::" + generic.ElementMethod.Name + "/" + generic.ElementMethod.Parameters.Count + "/" + generic.GenericArguments.Count, typeArgs[0], typeArgs[1], methodArgs[0], methodArgs[1] });
                            }
                        }
                    }
                    if (type != null) Instantiations(found, type, method);
                }
            }),
        },
        new object[]
        {
            StoredTimeSlot,
            (Func<object, string, bool>)((published, file) =>
            {
                string game = typeof(Map).Assembly.Location;
                string managed = System.IO.Path.GetDirectoryName(game), folder = System.IO.Path.GetDirectoryName(file);
                if (file != game && (folder == managed || folder.StartsWith(managed + System.IO.Path.DirectorySeparatorChar, StringComparison.Ordinal))) return false;
                object[] scan = published as object[];
                return scan == null || scan.Length != 11 || scan[1] as string != SourceHash || !((HashSet<string>)scan[2]).Contains(file);
            }),
            (Func<System.Reflection.Module[], string[], object, object>)((modules, files, published) =>
            {
                object[] earlier = published as object[];
                if (earlier != null && (earlier.Length != 11 || earlier[1] as string != SourceHash)) earlier = null;
                HashSet<string> seen = earlier == null ? new HashSet<string>() : new HashSet<string>((HashSet<string>)earlier[2]);
                seen.UnionWith(files);
                Func<int, Dictionary<string, object[]>> copy = at => earlier == null ? new Dictionary<string, object[]>() : new Dictionary<string, object[]>((Dictionary<string, object[]>)earlier[at]);
                return new object[] { modules, SourceHash, seen, copy(3), copy(4), copy(5), copy(6), copy(7), null, copy(9), copy(10) };
            }),
            // A stored time is a float field, or a collection's, stored directly or through a setter with Time.time or real time plus or minus other values,
            // followed through the evaluation stack, locals and branches; an alias is a static a static constructor sets in an expression holding a ldstr
            (Action<object, int, Mono.Cecil.MethodDefinition>)((results, module, method) =>
            {
                object[] scan = (object[])results;
                Func<Mono.Cecil.TypeReference, bool> floating = of => of.MetadataType == Mono.Cecil.MetadataType.Single || of.MetadataType == Mono.Cecil.MetadataType.Double;
                Func<Mono.Cecil.TypeReference, bool> holds = of => of.IsArray ? floating(((Mono.Cecil.ArrayType)of).ElementType)
                    : of.IsGenericInstance && ((Mono.Cecil.GenericInstanceType)of).GenericArguments.Any(floating);
                Func<Mono.Cecil.TypeReference, string> assemblyOf = of => of.Scope is Mono.Cecil.ModuleDefinition ? ((Mono.Cecil.ModuleDefinition)of.Scope).Assembly.Name.Name
                    : of.Scope == null ? "" : of.Scope.Name;
                Dictionary<string, object[]> fields = (Dictionary<string, object[]>)scan[7];
                List<string>[] lists = new List<string>[9];
                Action<int, string> add = (at, value) =>
                {
                    if (lists[at] == null) lists[at] = new List<string>();
                    if (!lists[at].Contains(value)) lists[at].Add(value);
                };
                Dictionary<Mono.Cecil.Cil.Instruction, List<object[]>> stackAt = new Dictionary<Mono.Cecil.Cil.Instruction, List<object[]>>();
                foreach (Mono.Cecil.Cil.ExceptionHandler handler in method.Body.ExceptionHandlers)
                {
                    bool caught = handler.HandlerType == Mono.Cecil.Cil.ExceptionHandlerType.Catch || handler.HandlerType == Mono.Cecil.Cil.ExceptionHandlerType.Filter;
                    if (handler.HandlerStart != null) stackAt[handler.HandlerStart] = caught ? new List<object[]> { new object[] { 0, null } } : new List<object[]>();
                    if (handler.FilterStart != null) stackAt[handler.FilterStart] = new List<object[]> { new object[] { 0, null } };
                }
                bool initializer = method.IsConstructor && method.IsStatic;
                int reads = 0, realReads = 0;
                List<object[]> stack = new List<object[]>();
                Dictionary<int, object[]> locals = new Dictionary<int, object[]>();
                List<string> texts = null;
                bool keeps = false, keepsSelf = false;
                List<Mono.Cecil.TypeReference> components = new List<Mono.Cecil.TypeReference>();
                Action<int, object[]> stored = (kind, field) =>
                {
                    if ((kind & 1) != 0) add(4, (string)field[0]);
                    if ((kind & 2) != 0) add(5, (string)field[0]);
                    if (kind != 0) fields[(string)field[0]] = new object[] { field[1], field[2], field[3] };
                };
                foreach (Mono.Cecil.Cil.Instruction instruction in method.Body.Instructions)
                {
                    List<object[]> saved;
                    if (stackAt.TryGetValue(instruction, out saved))
                    {
                        if (stack == null || stack.Count != saved.Count) stack = saved.Select(slot => (object[])slot.Clone()).ToList();
                        else for (int i = 0; i < stack.Count; i++) stack[i] = new object[] { (int)stack[i][0] | (int)saved[i][0], stack[i][1] ?? saved[i][1] };
                    }
                    if (stack == null) stack = new List<object[]>();
                    if (stack.Count == 0) texts = null;
                    Mono.Cecil.Cil.Code code = instruction.OpCode.Code;
                    Mono.Cecil.MethodReference called = instruction.Operand as Mono.Cecil.MethodReference;
                    Mono.Cecil.FieldReference field = instruction.Operand as Mono.Cecil.FieldReference;
                    Mono.Cecil.IMethodSignature signature = instruction.Operand as Mono.Cecil.IMethodSignature;
                    // A type is persistent when one of its methods keeps itself or its own GameObject with DontDestroyOnLoad, or a keeping method adds it as a component it drops or holds in a static of its own
                    Mono.Cecil.Cil.Instruction token = instruction.Previous != null && instruction.Previous.Previous != null && instruction.Previous.Previous.OpCode.Code == Mono.Cecil.Cil.Code.Ldtoken
                        && instruction.Previous.Previous.Operand is Mono.Cecil.TypeReference && instruction.Previous.Operand is Mono.Cecil.MethodReference
                        && ((Mono.Cecil.MethodReference)instruction.Previous.Operand).Name == "GetTypeFromHandle" ? instruction.Previous.Previous : null;
                    Mono.Cecil.TypeReference typed = token == null ? null : ((Mono.Cecil.TypeReference)token.Operand).GetElementType();
                    if (called != null && called.DeclaringType.FullName == "UnityEngine.Object" && called.Name == "DontDestroyOnLoad")
                    {
                        keeps = true;
                        Mono.Cecil.Cil.Instruction kept = instruction.Previous;
                        while (kept != null && kept.Operand is Mono.Cecil.MethodReference && (((Mono.Cecil.MethodReference)kept.Operand).Name == "get_gameObject" || ((Mono.Cecil.MethodReference)kept.Operand).Name == "get_transform")) kept = kept.Previous;
                        if (method.HasThis && kept != null && kept.OpCode.Code == Mono.Cecil.Cil.Code.Ldarg_0) keepsSelf = true;
                    }
                    else if (called != null && called.DeclaringType.FullName == "UnityEngine.GameObject")
                    {
                        Mono.Cecil.TypeReference added = called.Name != "AddComponent" ? null : called is Mono.Cecil.GenericInstanceMethod ? ((Mono.Cecil.GenericInstanceMethod)called).GenericArguments[0].GetElementType() : typed;
                        Mono.Cecil.Cil.Instruction next = instruction.Next;
                        if (next != null && next.OpCode.Code == Mono.Cecil.Cil.Code.Castclass) next = next.Next;
                        if (added != null && next != null && (next.OpCode.Code == Mono.Cecil.Cil.Code.Pop
                            || next.OpCode.Code == Mono.Cecil.Cil.Code.Stsfld && ((Mono.Cecil.FieldReference)next.Operand).DeclaringType.GetElementType().FullName == added.FullName)) components.Add(added);
                    }
                    Mono.Cecil.Cil.StackBehaviour pop = instruction.OpCode.StackBehaviourPop;
                    Mono.Cecil.Cil.StackBehaviour push = instruction.OpCode.StackBehaviourPush;
                    int popped = pop == Mono.Cecil.Cil.StackBehaviour.Pop0 ? 0
                        : pop == Mono.Cecil.Cil.StackBehaviour.Pop1 || pop == Mono.Cecil.Cil.StackBehaviour.Popi || pop == Mono.Cecil.Cil.StackBehaviour.Popref ? 1
                        : pop == Mono.Cecil.Cil.StackBehaviour.Popi_popi_popi || pop == Mono.Cecil.Cil.StackBehaviour.Popref_popi_popi || pop == Mono.Cecil.Cil.StackBehaviour.Popref_popi_popi8
                            || pop == Mono.Cecil.Cil.StackBehaviour.Popref_popi_popr4 || pop == Mono.Cecil.Cil.StackBehaviour.Popref_popi_popr8 || pop == Mono.Cecil.Cil.StackBehaviour.Popref_popi_popref ? 3
                        : pop == Mono.Cecil.Cil.StackBehaviour.PopAll ? stack.Count
                        : pop != Mono.Cecil.Cil.StackBehaviour.Varpop ? 2
                        : code == Mono.Cecil.Cil.Code.Ret ? (method.ReturnType.MetadataType == Mono.Cecil.MetadataType.Void ? 0 : 1)
                        : signature == null ? 0
                        : signature.Parameters.Count + (signature.HasThis && !signature.ExplicitThis && code != Mono.Cecil.Cil.Code.Newobj ? 1 : 0) + (code == Mono.Cecil.Cil.Code.Calli ? 1 : 0);
                    int pushed = push == Mono.Cecil.Cil.StackBehaviour.Push0 ? 0 : push == Mono.Cecil.Cil.StackBehaviour.Push1_push1 ? 2
                        : push != Mono.Cecil.Cil.StackBehaviour.Varpush ? 1
                        : code == Mono.Cecil.Cil.Code.Newobj || signature != null && signature.ReturnType.MetadataType != Mono.Cecil.MetadataType.Void ? 1 : 0;
                    List<object[]> args = new List<object[]>();
                    for (int i = System.Math.Max(0, stack.Count - popped); i < stack.Count; i++) args.Add(stack[i]);
                    while (args.Count < popped) args.Insert(0, new object[] { 0, null });
                    stack.RemoveRange(System.Math.Max(0, stack.Count - popped), System.Math.Min(popped, stack.Count));
                    object[] result = { 0, null };
                    if (called != null && (code == Mono.Cecil.Cil.Code.Call || code == Mono.Cecil.Cil.Code.Callvirt))
                    {
                        if (called.DeclaringType.FullName == "UnityEngine.Time")
                        {
                            if (called.Name == "get_time") reads++;
                            else if (called.Name == "get_realtimeSinceStartup" || called.Name == "get_unscaledTime" || called.Name == "get_unscaledDeltaTime") realReads++;
                            result[0] = called.Name == "get_time" ? 1 : called.Name == "get_realtimeSinceStartup" || called.Name == "get_unscaledTime" ? 2 : 0;
                        }
                        else
                        {
                            string scope = called.DeclaringType.Scope == null ? "" : called.DeclaringType.Scope.Name;
                            int kind = args.Count == 0 ? 0 : (int)args[args.Count - 1][0];
                            if (scope == "mscorlib" || scope.StartsWith("System", StringComparison.Ordinal) || scope.StartsWith("UnityEngine", StringComparison.Ordinal))
                            {
                                if (args.Count > 1 && args[0][1] != null && (called.Name == "set_Item" || called.Name == "Add") && holds(called.DeclaringType)) stored(kind, (object[])args[0][1]);
                            }
                            else if (called.Name.StartsWith("get_", StringComparison.Ordinal) || called.Name.StartsWith("set_", StringComparison.Ordinal))
                            {
                                string key = called.DeclaringType.GetElementType().FullName + "::" + called.Name;
                                add(3, key);
                                if ((kind & 1) != 0 && called.Name[0] == 's') add(6, key);
                                if ((kind & 2) != 0 && called.Name[0] == 's') add(7, key);
                            }
                        }
                    }
                    else if (field != null)
                    {
                        string key = field.DeclaringType.GetElementType().FullName + "::" + field.Name;
                        object[] stamp = { key, assemblyOf(field.DeclaringType), code == Mono.Cecil.Cil.Code.Ldsfld || code == Mono.Cecil.Cil.Code.Stsfld || code == Mono.Cecil.Cil.Code.Ldsflda, floating(field.FieldType) };
                        bool store = code == Mono.Cecil.Cil.Code.Stfld || code == Mono.Cecil.Cil.Code.Stsfld;
                        if (code == Mono.Cecil.Cil.Code.Stsfld && initializer && texts != null) ((Dictionary<string, object[]>)scan[6])[key] = new object[] { texts.ToArray() };
                        if (code == Mono.Cecil.Cil.Code.Stsfld && initializer && field.DeclaringType.GetElementType().FullName == method.DeclaringType.FullName)
                        {
                            Mono.Cecil.Cil.Code constant = instruction.Previous == null ? Mono.Cecil.Cil.Code.Nop : instruction.Previous.OpCode.Code;
                            if (constant == Mono.Cecil.Cil.Code.Ldc_R4 || constant == Mono.Cecil.Cil.Code.Ldc_R8) ((Dictionary<string, object[]>)scan[9])[key] = new object[] { Convert.ToDouble(instruction.Previous.Operand) };
                            else ((Dictionary<string, object[]>)scan[9]).Remove(key);
                        }
                        if (floating(field.FieldType))
                        {
                            add(0, key);
                            if (store) stored((int)args[args.Count - 1][0], stamp);
                            if (store && method.IsSetter)
                            {
                                add(8, key);
                                fields[key] = new object[] { stamp[1], stamp[2], stamp[3] };
                            }
                        }
                        else
                        {
                            if (code == Mono.Cecil.Cil.Code.Ldsfld) add(1, key);
                            if (holds(field.FieldType))
                            {
                                add(0, key);
                                if (code == Mono.Cecil.Cil.Code.Ldfld || code == Mono.Cecil.Cil.Code.Ldsfld) result[1] = stamp;
                            }
                        }
                    }
                    else if (code == Mono.Cecil.Cil.Code.Ldstr)
                    {
                        string text = (string)instruction.Operand;
                        if (text.Length > 0 && text.Length <= 64 && (char.IsLetter(text[0]) || text[0] == '_') && text.All(c => char.IsLetterOrDigit(c) || c == '_')) add(2, text);
                        if (texts == null) texts = new List<string>();
                        texts.Add(text);
                    }
                    else if (code == Mono.Cecil.Cil.Code.Stelem_R4 || code == Mono.Cecil.Cil.Code.Stelem_R8 || code == Mono.Cecil.Cil.Code.Stelem_Any && floating((Mono.Cecil.TypeReference)instruction.Operand))
                    {
                        if (args[0][1] != null) stored((int)args[2][0], (object[])args[0][1]);
                    }
                    else if (code == Mono.Cecil.Cil.Code.Conv_R4 || code == Mono.Cecil.Cil.Code.Conv_R8 || code == Mono.Cecil.Cil.Code.Conv_R_Un) result = args[0];
                    else if (code == Mono.Cecil.Cil.Code.Add || code == Mono.Cecil.Cil.Code.Add_Ovf || code == Mono.Cecil.Cil.Code.Add_Ovf_Un)
                    {
                        result[0] = ((int)args[0][0] == 0) != ((int)args[1][0] == 0) ? (int)args[0][0] | (int)args[1][0] : 0;
                    }
                    else if (code == Mono.Cecil.Cil.Code.Sub || code == Mono.Cecil.Cil.Code.Sub_Ovf || code == Mono.Cecil.Cil.Code.Sub_Ovf_Un)
                    {
                        result[0] = (int)args[1][0] == 0 ? args[0][0] : 0;
                    }
                    else if (instruction.OpCode.Name.StartsWith("ldloc", StringComparison.Ordinal) && code != Mono.Cecil.Cil.Code.Ldloca && code != Mono.Cecil.Cil.Code.Ldloca_S)
                    {
                        object[] local;
                        if (locals.TryGetValue(code == Mono.Cecil.Cil.Code.Ldloc_S || code == Mono.Cecil.Cil.Code.Ldloc ? ((Mono.Cecil.Cil.VariableDefinition)instruction.Operand).Index
                            : code - Mono.Cecil.Cil.Code.Ldloc_0, out local)) result = local;
                    }
                    else if (instruction.OpCode.Name.StartsWith("stloc", StringComparison.Ordinal))
                    {
                        locals[code == Mono.Cecil.Cil.Code.Stloc_S || code == Mono.Cecil.Cil.Code.Stloc ? ((Mono.Cecil.Cil.VariableDefinition)instruction.Operand).Index : code - Mono.Cecil.Cil.Code.Stloc_0] = args[0];
                    }
                    if (code == Mono.Cecil.Cil.Code.Dup) stack.AddRange(new[] { args[0], args[0] });
                    else
                    {
                        for (int i = 0; i < pushed; i++) stack.Add(i == 0 ? result : new object[] { 0, null });
                    }
                    Mono.Cecil.Cil.Instruction[] targets = instruction.Operand is Mono.Cecil.Cil.Instruction ? new[] { (Mono.Cecil.Cil.Instruction)instruction.Operand }
                        : instruction.Operand as Mono.Cecil.Cil.Instruction[];
                    if (targets != null)
                    {
                        List<object[]> leaving = code == Mono.Cecil.Cil.Code.Leave || code == Mono.Cecil.Cil.Code.Leave_S ? new List<object[]>() : stack;
                        foreach (Mono.Cecil.Cil.Instruction target in targets)
                        {
                            if (!stackAt.ContainsKey(target)) stackAt[target] = leaving.Select(slot => (object[])slot.Clone()).ToList();
                        }
                    }
                    Mono.Cecil.Cil.FlowControl flow = instruction.OpCode.FlowControl;
                    if (flow == Mono.Cecil.Cil.FlowControl.Branch || flow == Mono.Cecil.Cil.FlowControl.Return || flow == Mono.Cecil.Cil.FlowControl.Throw) stack = null;
                }
                System.Reflection.Module[] modules = (System.Reflection.Module[])scan[0];
                Dictionary<string, object[]> persistent = (Dictionary<string, object[]>)scan[10];
                if (keepsSelf) persistent[method.DeclaringType.FullName] = new object[] { modules[module].Assembly.GetName().Name };
                if (keeps)
                {
                    foreach (Mono.Cecil.TypeReference component in components) persistent[component.FullName] = new object[] { assemblyOf(component) };
                }
                string id = modules[module].FullyQualifiedName + "#" + method.MetadataToken.ToInt32();
                Mono.Cecil.TypeDefinition type = method.DeclaringType;
                Dictionary<string, object[]> types = (Dictionary<string, object[]>)scan[5];
                if (!types.ContainsKey(type.FullName))
                {
                    types[type.FullName] = new object[] { type.BaseType == null ? null : type.BaseType.GetElementType().FullName,
                        type.Interfaces.Select(face => face.InterfaceType.GetElementType().FullName).ToArray() };
                }
                Func<int, string[]> listed = at => lists[at] == null ? new string[0] : lists[at].ToArray();
                bool accessor = method.IsGetter || method.IsSetter;
                bool touches = lists[0] != null || lists[1] != null || lists[2] != null || lists[3] != null;
                bool stores = lists[4] != null || lists[5] != null || lists[6] != null || lists[7] != null;
                Dictionary<string, object[]> methods = (Dictionary<string, object[]>)scan[3];
                if (stores || touches && (reads > 0 || realReads > 0 || accessor))
                {
                    methods[id] = new object[] { modules[module], method.MetadataToken.ToInt32(), reads, realReads, listed(0), listed(1), listed(2), listed(3), listed(4), listed(5),
                        listed(6), listed(7), modules[module].Assembly == typeof(Map).Assembly };
                }
                else methods.Remove(id);
                if (!accessor || !touches) return;
                ((Dictionary<string, object[]>)scan[4])[id] = new object[] { type.FullName, method.Name, method.IsPublic, method.IsVirtual && !method.IsNewSlot,
                    method.Overrides.Select(face => face.DeclaringType.GetElementType().FullName + "::" + face.Name).ToArray(), listed(8) };
            }),
            // A setter call, a ldstr naming a stored time, a load of a static a static constructor set from a ldstr naming one, or a call to an accessor touching one,
            // itself or through another accessor, as called, as an interface's implementation or as a virtual override, touches it too
            (Func<object, object>)(results =>
            {
                object[] scan = (object[])results;
                Dictionary<string, object[]> methods = (Dictionary<string, object[]>)scan[3];
                Dictionary<string, object[]> accessors = (Dictionary<string, object[]>)scan[4];
                Dictionary<string, object[]> types = (Dictionary<string, object[]>)scan[5];
                Dictionary<string, object[]> aliases = (Dictionary<string, object[]>)scan[6];
                Dictionary<string, object[]> fields = (Dictionary<string, object[]>)scan[7];
                Func<string, string> baseOf = name =>
                {
                    object[] type;
                    return types.TryGetValue(name, out type) ? (string)type[0] : null;
                };
                Dictionary<string, List<string>> keysOf = new Dictionary<string, List<string>>();
                Dictionary<string, List<string>> publicByType = new Dictionary<string, List<string>>();
                foreach (KeyValuePair<string, object[]> accessor in accessors)
                {
                    object[] info = accessor.Value;
                    List<string> keys = new List<string> { info[0] + "::" + info[1] };
                    keys.AddRange((string[])info[4]);
                    if ((bool)info[3])
                    {
                        for (string up = baseOf((string)info[0]); up != null; up = baseOf(up)) keys.Add(up + "::" + info[1]);
                    }
                    keysOf[accessor.Key] = keys;
                    if (!(bool)info[2]) continue;
                    List<string> declared;
                    if (!publicByType.TryGetValue((string)info[0], out declared)) publicByType[(string)info[0]] = declared = new List<string>();
                    declared.Add(accessor.Key);
                }
                foreach (string type in types.Keys)
                {
                    List<string> faces = new List<string>();
                    List<string> inherited = new List<string>();
                    for (string at = type; at != null && types.ContainsKey(at); at = baseOf(at))
                    {
                        faces.AddRange((string[])types[at][1]);
                        List<string> declared;
                        if (publicByType.TryGetValue(at, out declared)) inherited.AddRange(declared);
                    }
                    foreach (string face in faces)
                    {
                        foreach (string accessor in inherited) keysOf[accessor].Add(face + "::" + accessors[accessor][1]);
                    }
                }
                Dictionary<string, List<string>> byKey = new Dictionary<string, List<string>>();
                foreach (KeyValuePair<string, List<string>> accessor in keysOf)
                {
                    foreach (string key in accessor.Value)
                    {
                        List<string> ids;
                        if (!byKey.TryGetValue(key, out ids)) byKey[key] = ids = new List<string>();
                        ids.Add(accessor.Key);
                    }
                }
                HashSet<string>[] stored = { new HashSet<string>(), new HashSet<string>() };
                HashSet<string> gameStored = new HashSet<string>();
                foreach (object[] entry in methods.Values)
                {
                    for (int kind = 0; kind < 2; kind++)
                    {
                        List<string> found = new List<string>((string[])entry[8 + kind]);
                        foreach (string setter in (string[])entry[10 + kind])
                        {
                            List<string> ids;
                            if (!byKey.TryGetValue(setter, out ids)) continue;
                            foreach (string at in ids) found.AddRange((string[])accessors[at][5]);
                        }
                        stored[kind].UnionWith(found);
                        if ((bool)entry[12]) gameStored.UnionWith(found.Select(key => kind + key));
                    }
                }
                Dictionary<string, object[]> persistent = (Dictionary<string, object[]>)scan[10];
                foreach (HashSet<string> kept in stored)
                {
                    kept.RemoveWhere(key =>
                    {
                        object[] info;
                        return persistent.ContainsKey(key.Substring(0, key.LastIndexOf("::", StringComparison.Ordinal))) && !(fields.TryGetValue(key, out info) && (bool)info[1]);
                    });
                }
                Dictionary<string, List<string>> named = new Dictionary<string, List<string>>();
                for (int kind = 0; kind < 2; kind++)
                {
                    foreach (string key in stored[kind])
                    {
                        string name = key.Substring(key.LastIndexOf("::", StringComparison.Ordinal) + 2);
                        List<string> keys;
                        if (!named.TryGetValue(name, out keys)) named[name] = keys = new List<string>();
                        keys.Add(kind + key);
                    }
                }
                Dictionary<string, HashSet<string>> own = new Dictionary<string, HashSet<string>>();
                foreach (KeyValuePair<string, object[]> entry in methods)
                {
                    HashSet<string> touched = new HashSet<string>();
                    foreach (string key in (string[])entry.Value[4])
                    {
                        for (int kind = 0; kind < 2; kind++)
                        {
                            if (stored[kind].Contains(key)) touched.Add(kind + key);
                        }
                    }
                    List<string> names = new List<string>((string[])entry.Value[6]);
                    foreach (string loaded in (string[])entry.Value[5])
                    {
                        object[] alias;
                        if (aliases.TryGetValue(loaded, out alias)) names.AddRange((string[])alias[0]);
                    }
                    foreach (string name in names)
                    {
                        List<string> keys;
                        if (named.TryGetValue(name, out keys)) touched.UnionWith(keys);
                    }
                    own[entry.Key] = touched;
                }
                Dictionary<string, HashSet<string>> answers = new Dictionary<string, HashSet<string>>();
                Func<string, HashSet<string>> touches = id =>
                {
                    HashSet<string> touched = new HashSet<string>(own[id]);
                    foreach (string key in (string[])methods[id][7])
                    {
                        HashSet<string> answered;
                        if (answers.TryGetValue(key, out answered)) touched.UnionWith(answered);
                    }
                    return touched;
                };
                for (bool grew = true; grew;)
                {
                    grew = false;
                    foreach (KeyValuePair<string, List<string>> accessor in keysOf)
                    {
                        HashSet<string> touched = touches(accessor.Key);
                        if (touched.Count == 0) continue;
                        foreach (string key in accessor.Value)
                        {
                            HashSet<string> answered;
                            if (!answers.TryGetValue(key, out answered)) answers[key] = answered = new HashSet<string>();
                            if (answered.IsSupersetOf(touched)) continue;
                            answered.UnionWith(touched);
                            grew = true;
                        }
                    }
                }
                Dictionary<string, object[]> moved = new Dictionary<string, object[]>();
                foreach (KeyValuePair<string, object[]> entry in methods)
                {
                    int reads = (int)entry.Value[2], realReads = (int)entry.Value[3];
                    if (reads == 0 && realReads == 0) continue;
                    HashSet<string> touched = touches(entry.Key);
                    string[] time = touched.Where(key => key[0] == '0').Select(key => key.Substring(1)).ToArray();
                    string[] realTime = touched.Where(key => key[0] == '1').Select(key => key.Substring(1)).ToArray();
                    if (reads > 0 && time.Length > 0 || realReads > 0 && realTime.Length > 0) moved[entry.Key] = new object[] { entry.Value[0], entry.Value[1], reads, time, realReads, realTime };
                }
                Dictionary<string, object[]> launches = (Dictionary<string, object[]>)scan[9];
                Func<int, Dictionary<string, object[]>> described = kind => stored[kind].ToDictionary(key => key, key =>
                {
                    object[] info, launch;
                    if (!fields.TryGetValue(key, out info)) info = new object[] { "", false, true };
                    return new object[] { info[0], info[1], gameStored.Contains(kind + key), !(bool)info[2] ? null : launches.TryGetValue(key, out launch) ? launch[0] : 0.0 };
                });
                scan[8] = new object[] { moved, described(0), described(1) };
                return scan;
            }),
        },
    };

    // A call site names a generic parameter by position (!0, !!0), its definition by name (T)
    private static string ParameterName(Mono.Cecil.TypeReference type)
    {
        Mono.Cecil.GenericParameter parameter = type as Mono.Cecil.GenericParameter;
        if (parameter != null) return (parameter.Type == Mono.Cecil.GenericParameterType.Method ? "!!" : "!") + parameter.Position;
        Mono.Cecil.TypeSpecification wrapped = type as Mono.Cecil.TypeSpecification;
        if (wrapped == null || type is Mono.Cecil.GenericInstanceType) return type.Name;
        return ParameterName(wrapped.ElementType) + type.Name.Substring(wrapped.ElementType.Name.Length);
    }

    private static string ParameterName(Type type)
    {
        if (type.IsGenericParameter) return (type.DeclaringMethod != null ? "!!" : "!") + type.GenericParameterPosition;
        if (!type.HasElementType) return type.Name;
        return ParameterName(type.GetElementType()) + type.Name.Substring(type.GetElementType().Name.Length);
    }

    private static string TypeKey(Mono.Cecil.TypeReference type)
    {
        Mono.Cecil.IMetadataScope scope = type.Scope;
        Mono.Cecil.ModuleDefinition module = scope as Mono.Cecil.ModuleDefinition;
        return type.FullName.Replace('/', '+') + ", " + (module != null ? module.Assembly.Name.Name : scope.Name);
    }

    // An assembly-qualified name, with {T<n>} and {M<n>} standing for the generic parameters of the type or method it occurs in
    private static string Qualified(Mono.Cecil.TypeReference type)
    {
        Mono.Cecil.GenericParameter parameter = type as Mono.Cecil.GenericParameter;
        if (parameter != null) return "{" + (parameter.Type == Mono.Cecil.GenericParameterType.Method ? "M" : "T") + parameter.Position + "}";
        Mono.Cecil.GenericInstanceType generic = type as Mono.Cecil.GenericInstanceType;
        if (generic != null)
        {
            string key = TypeKey(generic.ElementType);
            string[] parts = generic.GenericArguments.Select(argument => Qualified(argument)).ToArray();
            if (parts.Any(part => part == null)) return null;
            return key.Insert(key.IndexOf(", ", StringComparison.Ordinal), "[" + string.Join(",", parts.Select(part => "[" + part + "]").ToArray()) + "]");
        }
        Mono.Cecil.ArrayType array = type as Mono.Cecil.ArrayType;
        if (array != null && !(array.ElementType is Mono.Cecil.TypeSpecification) && !(array.ElementType is Mono.Cecil.GenericParameter))
        {
            string element = TypeKey(array.ElementType);
            return element.Insert(element.IndexOf(", ", StringComparison.Ordinal), "[" + new string(',', array.Rank - 1) + "]");
        }
        if (type is Mono.Cecil.TypeSpecification) return null;
        return TypeKey(type);
    }

    private static object[] Arguments(IEnumerable<Mono.Cecil.TypeReference> arguments)
    {
        string[] names = arguments.Select(argument => Qualified(argument)).ToArray();
        if (names.Any(name => name == null)) return null;
        return new object[] { names, arguments.Select(argument => !(argument is Mono.Cecil.GenericParameter) && argument.IsValueType).ToArray() };
    }

    private static void Instantiations(object[] found, Mono.Cecil.TypeReference type, Mono.Cecil.MethodDefinition context)
    {
        Mono.Cecil.GenericInstanceType generic = type as Mono.Cecil.GenericInstanceType;
        if (generic == null)
        {
            Mono.Cecil.TypeSpecification wrapped = type as Mono.Cecil.TypeSpecification;
            if (wrapped != null) Instantiations(found, wrapped.ElementType, context);
            return;
        }
        foreach (Mono.Cecil.TypeReference argument in generic.GenericArguments) Instantiations(found, argument, context);
        object[] typeArgs = Arguments(generic.GenericArguments);
        if (typeArgs != null) Record(found, context, new object[] { "T", TypeKey(generic.ElementType), typeArgs[0], typeArgs[1], null, null });
    }

    private static void Record(object[] found, Mono.Cecil.MethodDefinition context, object[] entry)
    {
        string arguments = string.Join(",", (string[])entry[2]) + "|" + (entry[4] == null ? "" : string.Join(",", (string[])entry[4]));
        string owner = arguments.Contains("{M") ? TypeKey(context.DeclaringType) + "::" + context.Name + "/" + context.Parameters.Count + "/" + context.GenericParameters.Count
            : arguments.Contains("{T") ? TypeKey(context.DeclaringType) : null;
        string seen = owner + " " + entry[0] + " " + entry[1] + "[" + arguments + "]";
        if (((HashSet<string>)found[2]).Contains(seen)) return;
        if (owner == null) ((List<object[]>)found[0]).Add(entry);
        else
        {
            Dictionary<string, List<object[]>> templates = (Dictionary<string, List<object[]>>)found[1];
            List<object[]> list;
            if (!templates.TryGetValue(owner, out list)) templates[owner] = list = new List<object[]>();
            list.Add(entry);
        }
        ((HashSet<string>)found[2]).Add(seen);
    }

    // Type.GetType misses the assemblies Unity Mod Manager loads from a file, so each name is looked up in the loaded assembly it names
    private static Type Resolve(string qualified)
    {
        int depth = 0, split = -1;
        for (int i = 0; i < qualified.Length; i++)
        {
            if (qualified[i] == '[') depth++;
            else if (qualified[i] == ']') depth--;
            else if (depth == 0 && qualified[i] == ',') split = i;
        }
        if (split < 0) return null;
        string name = qualified.Substring(0, split);
        string assemblyName = qualified.Substring(split + 1).Trim();
        System.Reflection.Assembly[] loaded = AppDomain.CurrentDomain.GetAssemblies().Where(each => !(each is System.Reflection.Emit.AssemblyBuilder)).ToArray();
        // A reference through a type-forwarding facade names the facade, which Assembly.GetType does not follow
        Func<string, Type> find = typeName => loaded.Where(each => each.GetName().Name == assemblyName).Select(each => each.GetType(typeName, false)).FirstOrDefault(type => type != null)
            ?? loaded.Select(each => each.GetType(typeName, false)).FirstOrDefault(type => type != null);
        int open = name.IndexOf("[[", StringComparison.Ordinal);
        if (open < 0)
        {
            int bracket = name.IndexOf('[');
            if (bracket < 0) return find(name);
            Type element = find(name.Substring(0, bracket));
            int rank = name.Length - bracket - 1;
            return element == null ? null : rank == 1 ? element.MakeArrayType() : element.MakeArrayType(rank);
        }
        Type definition = find(name.Substring(0, open));
        if (definition == null) return null;
        List<Type> arguments = new List<Type>();
        depth = 0;
        int start = open + 1;
        for (int i = open + 1; i < name.Length - 1; i++)
        {
            if (name[i] == '[') { if (depth++ == 0) start = i + 1; }
            else if (name[i] == ']' && --depth == 0)
            {
                Type argument = Resolve(name.Substring(start, i - start));
                if (argument == null) return null;
                arguments.Add(argument);
            }
        }
        return definition.MakeGenericType(arguments.ToArray());
    }

    // Read from the files: GetMethodBody over every loaded method can end the game
    private static bool WalkAssemblies(Func<bool> tick)
    {
        while (true)
        {
            object[] walk = AppDomain.CurrentDomain.GetData(WalkSlot) as object[];
            if (walk != null && walk.Length != 6)
            {
                AppDomain.CurrentDomain.SetData(WalkSlot, null);
                walk = null;
            }
            if (walk != null && tick == null && ((object[][])walk[3]).Any(visitor => (string)visitor[0] == StoredTimeSlot))
            {
                object[] sliced = walk;
                int[] kept = Enumerable.Range(0, ((object[][])sliced[3]).Length).Where(i => (string)((object[][])sliced[3])[i][0] != StoredTimeSlot).ToArray();
                walk = kept.Length == 0 ? null : new object[] { sliced[0], sliced[1], sliced[2], kept.Select(i => ((object[][])sliced[3])[i]).ToArray(),
                    kept.Select(i => ((object[])sliced[4])[i]).ToArray(), kept.Select(i => ((bool[][])sliced[5])[i]).ToArray() };
                AppDomain.CurrentDomain.SetData(WalkSlot, walk);
            }
            if (walk == null)
            {
                List<System.Reflection.Module> modules = new List<System.Reflection.Module>();
                List<string> files = new List<string>();
                foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
                {
                    if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
                    string name = assembly.GetName().Name;
                    if (name == "mscorlib" || name.StartsWith("System", StringComparison.Ordinal) || name.StartsWith("Mono.", StringComparison.Ordinal) || name == "0Harmony" || name == "mcs") continue;
                    string file;
                    try { file = assembly.Location; }
                    catch (Exception) { continue; }
                    if (string.IsNullOrEmpty(file) || !System.IO.File.Exists(file)) continue;
                    modules.Add(assembly.ManifestModule);
                    files.Add(file);
                }
                List<object[]> visitors = new List<object[]>();
                List<bool[]> wanted = new List<bool[]>();
                foreach (object[] visitor in WalkVisitors)
                {
                    if (tick == null && (string)visitor[0] == StoredTimeSlot) continue;
                    object published = AppDomain.CurrentDomain.GetData((string)visitor[0]);
                    bool[] needs = files.Select(file => ((Func<object, string, bool>)visitor[1])(published, file)).ToArray();
                    if (!needs.Any(need => need)) continue;
                    visitors.Add(visitor);
                    wanted.Add(needs);
                }
                if (visitors.Count == 0) return true;
                System.Reflection.Module[] found = modules.ToArray();
                // files, cursor (file, type), the file's types, the visitors walked, their results, which files each wants
                walk = new object[] { files.ToArray(), new int[2], null, visitors.ToArray(),
                    visitors.Select((visitor, v) => ((Func<System.Reflection.Module[], string[], object, object>)visitor[2])(found, files.Where((file, f) => wanted[v][f]).ToArray(),
                        AppDomain.CurrentDomain.GetData((string)visitor[0]))).ToArray(), wanted.ToArray() };
                AppDomain.CurrentDomain.SetData(WalkSlot, walk);
            }
            string[] paths = (string[])walk[0];
            int[] at = (int[])walk[1];
            object[][] walked = (object[][])walk[3];
            object[] results = (object[])walk[4];
            bool[][] wants = (bool[][])walk[5];
            while (at[0] < paths.Length)
            {
                Mono.Cecil.TypeDefinition[] types = (Mono.Cecil.TypeDefinition[])walk[2];
                if (!wants.Any(want => want[at[0]]))
                {
                    at[0]++;
                }
                else if (types == null)
                {
                    walk[2] = Mono.Cecil.ModuleDefinition.ReadModule(new System.IO.MemoryStream(System.IO.File.ReadAllBytes(paths[at[0]]))).GetTypes().ToArray();
                    if (tick != null && tick()) return false;
                }
                else if (at[1] < types.Length)
                {
                    foreach (Mono.Cecil.MethodDefinition method in types[at[1]].Methods)
                    {
                        if (!method.HasBody) continue;
                        for (int i = 0; i < walked.Length; i++)
                        {
                            if (wants[i][at[0]]) ((Action<object, int, Mono.Cecil.MethodDefinition>)walked[i][3])(results[i], at[0], method);
                        }
                    }
                    at[1]++;
                    if (tick != null && tick()) return false;
                }
                else
                {
                    walk[2] = null;
                    at[1] = 0;
                    at[0]++;
                }
            }
            for (int i = 0; i < walked.Length; i++) AppDomain.CurrentDomain.SetData((string)walked[i][0], walked[i].Length > 4 ? ((Func<object, object>)walked[i][4])(results[i]) : results[i]);
            AppDomain.CurrentDomain.SetData(WalkSlot, null);
        }
    }

    private static IEnumerable<CodeInstruction> Recompile(IEnumerable<CodeInstruction> instructions)
    {
        return instructions;
    }

    private static List<Type> TypesOf(System.Reflection.Assembly assembly)
    {
        List<Type> loaded = new List<Type>();
        Type[] types;
        try { types = assembly.GetTypes(); }
        catch (System.Reflection.ReflectionTypeLoadException ex) { types = ex.Types; }
        catch (Exception) { return loaded; }
        foreach (Type type in types)
        {
            if (type != null && !type.ContainsGenericParameters) loaded.Add(type);
        }
        return loaded;
    }

    private static System.Reflection.FieldInfo IntervalField(string[] part)
    {
        Type type = typeof(Map).Assembly.GetType(part[0]);
        return type == null ? null : AccessTools.DeclaredField(type, part[1]);
    }

    private static Type LoadedType(string name)
    {
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            // A mod is never in a script assembly, and each compile adds one
            if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
            Type type = assembly.GetType(name, false);
            if (type != null) return type;
        }
        return null;
    }

    private static void ResolveStatics(string[] entries, bool mods, List<System.Reflection.FieldInfo> fields, List<object> values)
    {
        foreach (string entry in entries)
        {
            string[] part = entry.Split(':');
            Type type = mods ? LoadedType(part[0]) : typeof(Map).Assembly.GetType(part[0]);
            if (type == null && mods) continue;
            System.Reflection.FieldInfo field = type == null ? null : AccessTools.DeclaredField(type, part[1]);
            if (field == null || !field.IsStatic) throw new Exception("no static field " + part[0] + "." + part[1] + " to put back at the seeded load");
            fields.Add(field);
            values.Add(Convert.ChangeType(part[2], field.FieldType, System.Globalization.CultureInfo.InvariantCulture));
        }
    }

    public static bool PatchAudio(Action<string> refuse, Func<bool> tick = null)
    {
        object[] installed = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
        if (installed != null && installed.Length == AudioFields && installed[0] as string == SourceHash) return true;
        object installing = AppDomain.CurrentDomain.GetData(AudioInstallSlot);
        bool takeOver = installing as Type != typeof(LevelSeed) || audioState == null;
        if (takeOver || audioTargets == null)
        {
            audioProblems.Clear();
            audioTargets = new List<System.Reflection.MethodBase>();
            audioMasks.Clear();
            Action<System.Reflection.MethodBase, int> mark = (method, bit) =>
            {
                int mask;
                if (!audioMasks.TryGetValue(method.MethodHandle.Value, out mask)) audioTargets.Add(method);
                audioMasks[method.MethodHandle.Value] = mask | bit;
            };
            List<string> absent = new List<string>();
            Action<string[], Func<CodeInstruction, bool>, string, int> counted = (entries, reads, readName, bit) =>
            {
                foreach (string entry in entries)
                {
                    string[] part = entry.Split(':');
                    Type type = typeof(Map).Assembly.GetType(part[0]) ?? LoadedType(part[0]);
                    bool game = type == null ? part[0].IndexOf('.') < 0 : type.Assembly == typeof(Map).Assembly;
                    int open = part[1].IndexOf('(');
                    string name = open < 0 ? part[1] : part[1].Substring(0, open);
                    System.Reflection.MethodInfo method = type == null ? null : open < 0 ? AccessTools.DeclaredMethod(type, name)
                        : AccessTools.GetDeclaredMethods(type).FirstOrDefault(m => m.Name == name
                            && "(" + string.Join(",", m.GetParameters().Select(parameter => parameter.ParameterType.Name).ToArray()) + ")" == part[1].Substring(open));
                    if (method == null && !game)
                    {
                        absent.Add(part[0] + "." + part[1]);
                        continue;
                    }
                    int count = method == null ? 0 : PatchProcessor.GetOriginalInstructions(method).Count(reads);
                    if (!part[2].Split('|').Contains(count.ToString()))
                    {
                        audioProblems.Add(part[0] + "." + part[1] + " reads " + readName + " " + count + " times, expected " + part[2].Replace("|", " or "));
                        continue;
                    }
                    mark(method, bit);
                }
            };
            Func<Func<System.Reflection.MethodInfo, bool>, Func<CodeInstruction, bool>> calls = getter => i => (i.opcode == System.Reflection.Emit.OpCodes.Call
                || i.opcode == System.Reflection.Emit.OpCodes.Callvirt) && i.operand is System.Reflection.MethodInfo && getter((System.Reflection.MethodInfo)i.operand);
            counted(AudioDraws, calls(method => method.DeclaringType == typeof(UnityEngine.Random)), "UnityEngine.Random", DrawsMask);
            counted(ClockReaders, calls(method => method == TimeGetter), "Time.time", PhaseMask);
            counted(RealClockReaders, calls(method => Array.IndexOf(RealGetters, method) >= 0), "real time", RealMask);
            if (absent.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + absent.Count + " clock readers are in no loaded mod, so they keep the game's clocks: " + string.Join(", ", absent.ToArray()));
            List<string> skipped = new List<string>();
            foreach (System.Reflection.MethodBase site in HeldAudioSites(CallerIndex(), skipped)) mark(site, AudioMask);
            if (skipped.Count > 0) Console.WriteLine("[Unity Inspector level seed] " + skipped.Count + " methods keep real-time AudioSource playback: " + string.Join(", ", skipped.ToArray()));
        }
        foreach (string problem in audioProblems) refuse(problem);
        Harmony audio = new Harmony(AudioId);
        if (takeOver)
        {
            object[] state = installed != null && installed.Length == AudioFields ? installed
                : new object[] { null, new bool[2], new Dictionary<AudioSource, object[]>(), null, null, 0, new double[2], null, null, new[] { double.NaN, double.NaN } };
            if (installed != null || installing != null)
            {
                foreach (System.Reflection.MethodBase original in audio.GetPatchedMethods().ToList()) audio.Unpatch(original, HarmonyPatchType.All, AudioId);
                ForgetCallers(AudioId);
            }
            audioPatched.Clear();
            heldPrefabs.Clear();
            audioState = state;
            audioGates = (bool[])state[1];
            AppDomain.CurrentDomain.SetData(AudioInstallSlot, typeof(LevelSeed));
        }
        List<System.Reflection.MethodBase> added = new List<System.Reflection.MethodBase>();
        HarmonyMethod save = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SaveAudioDraw"), Priority.Last);
        HarmonyMethod restore = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "RestoreAudioDraw"), Priority.First);
        HarmonyMethod held = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "ToHeld"), Priority.Last);
        foreach (System.Reflection.MethodBase method in audioTargets)
        {
            int mask = audioMasks[method.MethodHandle.Value];
            bool draws = (mask & DrawsMask) != 0;
            bool done = true;
            try { done = PatchOnce(audio, audioPatched, added, method, draws ? save : null, draws ? restore : null, mask != DrawsMask ? held : null); }
            catch (Exception ex)
            {
                if (mask != AudioMask || method.Module.Assembly == typeof(Map).Assembly || Aborting(ex)) throw;
                audioPatched.Add(method);
                Console.WriteLine("[Unity Inspector level seed] " + method.DeclaringType.FullName + "." + method.Name + " keeps real-time AudioSource playback: " + ex.Message);
            }
            if (done && tick != null && tick()) return false;
        }
        List<System.Reflection.MethodBase> targets = new List<System.Reflection.MethodBase>(audioTargets);
        HarmonyMethod clone = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "HeldClone"));
        foreach (Type[] overload in InstantiateOverloads)
        {
            System.Reflection.MethodInfo instantiate = AccessTools.Method(typeof(UnityEngine.Object), "Instantiate", overload);
            targets.Add(instantiate);
            if (PatchOnce(audio, audioPatched, added, instantiate, null, null, null, clone) && tick != null && tick()) return false;
        }
        System.Reflection.MethodInfo awake = AccessTools.Method(typeof(Map), "Awake");
        if (PatchOnce(audio, audioPatched, added, awake, new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "HeldLevelAwake")), null, null) && tick != null && tick()) return false;
        targets.Add(awake);
        List<string> failed = PatchCallers(audio, targets, tick);
        if (failed == null) return false;
        foreach (string failure in failed) refuse("Could not patch a caller that inlines an audio or clock method: " + failure);
        audioState[3] = new Func<object, object>[] { source => HeldIsPlaying((AudioSource)source), source => HeldTime((AudioSource)source), source => HeldTimeSamples((AudioSource)source) };
        audioState[0] = SourceHash;
        AppDomain.CurrentDomain.SetData(AudioSlot, audioState);
        AppDomain.CurrentDomain.SetData(AudioInstallSlot, null);
        return true;
    }

    private static List<System.Reflection.MethodBase> HeldAudioSites(object[] index, List<string> skipped)
    {
        heldCalls = new Dictionary<System.Reflection.MethodInfo, System.Reflection.MethodInfo>();
        System.Reflection.MethodInfo[] members = typeof(AudioSource).GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);
        foreach (string call in HeldAudioCalls)
        {
            string[] part = call.Split(' ');
            System.Reflection.MethodInfo native = members.FirstOrDefault(member => member.Name + "(" + string.Join(",", member.GetParameters().Select(p => p.ParameterType.Name).ToArray()) + ")" == part[0]);
            System.Reflection.MethodInfo held = typeof(LevelSeed).GetMethod(part[1], System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
            if (native == null || held == null || held.ReturnType != native.ReturnType
                || !held.GetParameters().Select(p => p.ParameterType).SequenceEqual(new[] { typeof(AudioSource) }.Concat(native.GetParameters().Select(p => p.ParameterType))))
            {
                audioProblems.Add("LevelSeed." + part[1] + " does not take AudioSource." + part[0] + "'s receiver and arguments and give its result");
                continue;
            }
            heldCalls[native] = held;
        }
        System.Reflection.Module[] modules = (System.Reflection.Module[])index[0];
        Dictionary<string, List<int>> sites = (Dictionary<string, List<int>>)index[1];
        string managed = System.IO.Path.GetDirectoryName(typeof(Map).Assembly.Location);
        List<System.Reflection.MethodBase> found = new List<System.Reflection.MethodBase>();
        HashSet<IntPtr> seen = new HashSet<IntPtr>();
        foreach (string call in HeldAudioCalls)
        {
            List<int> at;
            if (!sites.TryGetValue("UnityEngine.AudioSource::" + call.Substring(0, call.IndexOf(' ')), out at)) continue;
            for (int i = 0; i < at.Count; i += SiteInts)
            {
                System.Reflection.Module module = modules[at[i]];
                string folder = System.IO.Path.GetDirectoryName(module.FullyQualifiedName);
                if (module.Assembly != typeof(Map).Assembly && (folder == managed || folder.StartsWith(managed + System.IO.Path.DirectorySeparatorChar, StringComparison.Ordinal))) continue;
                System.Reflection.MethodBase caller;
                try { caller = module.ResolveMethod(at[i + 1]); }
                catch (Exception ex)
                {
                    string unresolved = module.Name + " 0x" + at[i + 1].ToString("x8") + " (unresolved: " + ex.Message + ")";
                    if (!skipped.Contains(unresolved)) skipped.Add(unresolved);
                    continue;
                }
                if (caller.ContainsGenericParameters)
                {
                    string generic = caller.DeclaringType.FullName + "." + caller.Name + " (generic)";
                    if (!skipped.Contains(generic)) skipped.Add(generic);
                    continue;
                }
                if (seen.Add(caller.MethodHandle.Value)) found.Add(caller);
            }
        }
        return found;
    }

    public static void GateAudio(int by, bool on, Func<double> now = null, int from = 0)
    {
        object[] state = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
        if (state == null || state.Length != AudioFields) return;
        bool[] gates = (bool[])state[1];
        if (by == SeededAudio)
        {
            if (on)
            {
                state[7] = (Func<int>)HeldWindow;
                state[8] = (Func<float>)LevelClockTime;
            }
        }
        else if (now != null)
        {
            state[4] = now;
            state[5] = from;
            state[6] = new[] { System.Math.Ceiling(Time.realtimeSinceStartup * 512.0) / 512.0, System.Math.Ceiling(Time.unscaledTime * 512.0) / 512.0 };
            ((Dictionary<AudioSource, object[]>)state[2]).Clear();
        }
        else if (!on && gates[RecorderAudio] && Time.frameCount >= (int)state[5] && HeldWindowFrame(state) < 0)
        {
            double[] bases = (double[])state[6];
            double held = (Time.frameCount - (int)state[5]) * RealStep;
            CarryRealClock(state, bases[0] + held, bases[1] + held);
        }
        gates[by] = on;
    }

    private static int HeldWindowFrame(object[] state)
    {
        Func<int> window = state[7] as Func<int>;
        return window == null ? -1 : window();
    }

    private static void CarryRealClock(object[] state, double real, double unscaled)
    {
        double[] carried = (double[])state[9];
        carried[0] = real - Time.realtimeSinceStartup;
        carried[1] = unscaled - Time.unscaledTime;
    }

    private static void HeldLevelAwake()
    {
        double[] carried = (double[])audioState[9];
        carried[0] = carried[1] = double.NaN;
    }

    private static bool AudioHeld()
    {
        return HeldWindowFrame(audioState) >= 0 || audioGates[RecorderAudio] && Time.frameCount >= (int)audioState[5];
    }

    private static float HeldPhaseTime()
    {
        if (audioGates[RecorderAudio] && Time.frameCount >= (int)audioState[5]) return (float)((Func<double>)audioState[4])();
        return HeldWindowFrame(audioState) >= 0 ? ((Func<float>)audioState[8])() : Time.time;
    }

    private static float HeldReal(int kind, float raw)
    {
        int frame = Time.frameCount;
        int window = HeldWindowFrame(audioState);
        if (window >= 0) return (float)(LevelClockOrigin + (frame - window) * RealStep);
        if (audioGates[RecorderAudio] && frame >= (int)audioState[5]) return (float)(((double[])audioState[6])[kind] + (frame - (int)audioState[5]) * RealStep);
        double carried = ((double[])audioState[9])[kind];
        return double.IsNaN(carried) ? raw : (float)(raw + carried);
    }

    private static float HeldRealtime()
    {
        return HeldReal(0, Time.realtimeSinceStartup);
    }

    private static float HeldUnscaledTime()
    {
        return HeldReal(1, Time.unscaledTime);
    }

    private static float HeldUnscaledDelta()
    {
        return AudioHeld() ? (float)RealStep : Time.unscaledDeltaTime;
    }

    private static IEnumerable<CodeInstruction> ToHeld(IEnumerable<CodeInstruction> instructions, System.Reflection.MethodBase original)
    {
        int mask;
        audioMasks.TryGetValue(original.MethodHandle.Value, out mask);
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            System.Reflection.MethodInfo called = instruction.operand as System.Reflection.MethodInfo;
            System.Reflection.MethodInfo held;
            int getter = Array.IndexOf(RealGetters, called);
            if ((mask & PhaseMask) != 0 && called == TimeGetter) instruction.operand = AccessTools.Method(typeof(LevelSeed), "HeldPhaseTime");
            else if ((mask & RealMask) != 0 && getter >= 0) instruction.operand = AccessTools.Method(typeof(LevelSeed), HeldRealClocks[getter]);
            else if ((mask & AudioMask) != 0 && called != null && (instruction.opcode == System.Reflection.Emit.OpCodes.Call || instruction.opcode == System.Reflection.Emit.OpCodes.Callvirt)
                && heldCalls.TryGetValue(called, out held))
            {
                instruction.opcode = System.Reflection.Emit.OpCodes.Call;
                instruction.operand = held;
            }
        }
        return list;
    }

    private static double[] AlignCell()
    {
        if (alignCell != null) return alignCell;
        alignCell = AppDomain.CurrentDomain.GetData(AlignSlot) as double[];
        if (alignCell == null) AppDomain.CurrentDomain.SetData(AlignSlot, alignCell = new double[6]);
        return alignCell;
    }

    // Unity runs fixed steps, and the Invoke calls due in them, by where the fixed clock stands against the frame's, which the game's history leaves anywhere
    public static float AlignFixedStep(float frame, int by)
    {
        double[] cell = AlignCell();
        float step = cell[0] != 0 ? (float)cell[3] : Time.fixedDeltaTime;
        cell[0] = 1;
        cell[2] = Time.timeSinceLevelLoad + frame - step * FixedLag;
        cell[3] = step;
        cell[5] = by;
        Time.fixedDeltaTime = (Time.time - Time.fixedTime + frame - step * FixedLag) / 2f;
        return step;
    }

    // Time.timeSinceLevelLoad reads the fixed clock in a fixed step and holds precision that Time.time and Time.fixedTime lose to the game's uptime
    public static void FixedAlignStep()
    {
        double[] cell = AlignCell();
        if (cell[0] <= 0 || cell[4] == Time.fixedTime) return;
        cell[4] = Time.fixedTime;
        if (cell[0] == 1)
        {
            cell[0] = 2;
            float rest = (float)cell[2] - Time.timeSinceLevelLoad;
            if (rest > 1e-4f) Time.fixedDeltaTime = rest;
        }
        else
        {
            cell[0] = 0;
            Time.fixedDeltaTime = (float)cell[3];
        }
    }

    public static void DropAlignment(int by)
    {
        double[] cell = AlignCell();
        if (cell[0] == 0 || by != 0 && cell[5] != by) return;
        if (cell[0] > 0) Time.fixedDeltaTime = (float)cell[3];
        cell[0] = 0;
    }

    private static void SaveAudioDraw(out object __state)
    {
        __state = audioGates[RecorderAudio] || audioGates[SeededAudio] ? (object)UnityEngine.Random.state : null;
    }

    private static void RestoreAudioDraw(object __state)
    {
        if (__state != null) UnityEngine.Random.state = (UnityEngine.Random.State)__state;
    }

    // A held source's entry: { anchor frame, samples played at it, pitch, loop, playing, paused frame or -1, frame of its last start or seek, stored start }, its clip, its one-shots
    private static object[] HeldSource(AudioSource source)
    {
        Dictionary<AudioSource, object[]> sources = (Dictionary<AudioSource, object[]>)audioState[2];
        object[] entry;
        int frame = Time.frameCount;
        if (!sources.TryGetValue(source, out entry))
        {
            bool playing = source.loop && source.isPlaying;
            entry = new object[] { new double[] { frame, 0, source.pitch, source.loop ? 1 : 0, playing ? 1 : 0, -1, frame, 0 }, source.clip, new List<double[]>() };
            sources[source] = entry;
            return entry;
        }
        double[] at = (double[])entry[0];
        if ((entry[1] as AudioClip) != source.clip)
        {
            at[1] = at[4] = 0;
            at[5] = -1;
            entry[1] = source.clip;
        }
        return entry;
    }

    private static int HeldVoice(object[] entry, int frame, out double samples)
    {
        double[] at = (double[])entry[0];
        AudioClip clip = entry[1] as AudioClip;
        samples = at[7];
        if (at[4] == 0 || clip == null) return 0;
        double now = at[5] >= 0 ? at[5] : frame;
        double rate = at[2] * clip.frequency / Time.captureFramerate;
        double position = at[1] + System.Math.Max(0.0, now - at[0]) * rate;
        if (at[3] != 0 && clip.samples > 0)
        {
            samples = position % clip.samples;
            return 1;
        }
        samples = position;
        if (System.Math.Floor(position) < clip.samples || now <= at[6]) return 1;
        double before = at[1] + System.Math.Max(0.0, now - 1 - at[0]) * rate;
        if (now - 1 <= at[6] || System.Math.Floor(before) < clip.samples)
        {
            samples = clip.samples;
            return -1;
        }
        at[1] = at[4] = 0;
        at[5] = -1;
        samples = at[7];
        return 0;
    }

    private static bool HeldShotPlays(object[] entry, double[] shot, int frame)
    {
        double[] at = (double[])entry[0];
        double now = at[5] >= 0 ? at[5] : frame;
        return now <= shot[3] || shot[1] + (now - shot[0]) * at[2] / Time.captureFramerate < shot[2];
    }

    // A voice still in its delay keeps its anchor
    private static void HeldAnchor(object[] entry, int frame)
    {
        double[] at = (double[])entry[0];
        double now = at[5] >= 0 ? at[5] : frame;
        double samples;
        int voice = HeldVoice(entry, frame, out samples);
        if (voice == -1) at[1] = at[4] = 0;
        if (voice == 1 && now >= at[0])
        {
            at[1] = samples;
            at[0] = now;
        }
        foreach (double[] shot in (List<double[]>)entry[2])
        {
            shot[1] += (now - shot[0]) * at[2] / Time.captureFramerate;
            shot[0] = now;
        }
    }

    private static void HeldHalt(object[] entry)
    {
        double[] at = (double[])entry[0];
        at[1] = at[4] = 0;
        at[5] = -1;
        ((List<double[]>)entry[2]).Clear();
    }

    public static bool HeldIsPlaying(AudioSource source)
    {
        if (source == null || !AudioHeld()) return source.isPlaying;
        object[] entry = HeldSource(source);
        if (!source.isActiveAndEnabled)
        {
            HeldHalt(entry);
            return false;
        }
        int frame = Time.frameCount;
        double samples;
        if (((double[])entry[0])[5] >= 0) return false;
        return HeldVoice(entry, frame, out samples) == 1 || ((List<double[]>)entry[2]).Any(shot => HeldShotPlays(entry, shot, frame));
    }

    public static int HeldTimeSamples(AudioSource source)
    {
        if (source == null || !AudioHeld()) return source.timeSamples;
        object[] entry = HeldSource(source);
        if (!source.isActiveAndEnabled) HeldHalt(entry);
        double samples;
        HeldVoice(entry, Time.frameCount, out samples);
        return (int)System.Math.Floor(samples);
    }

    public static float HeldTime(AudioSource source)
    {
        if (source == null || !AudioHeld()) return source.time;
        object[] entry = HeldSource(source);
        if (!source.isActiveAndEnabled) HeldHalt(entry);
        double samples;
        AudioClip clip = entry[1] as AudioClip;
        return HeldVoice(entry, Time.frameCount, out samples) == 0 || clip == null ? 0f : (float)System.Math.Floor(samples) / clip.frequency;
    }

    private static void HeldStart(AudioSource source, double delay)
    {
        if (!AudioHeld() || !source.isActiveAndEnabled || source.clip == null) return;
        object[] entry = HeldSource(source);
        double[] at = (double[])entry[0];
        int frame = Time.frameCount;
        if (at[5] >= 0)
        {
            HeldResume(entry, frame);
            return;
        }
        if (at[7] < 0 || at[7] >= source.clip.samples) at[7] = 0;
        at[0] = frame + System.Math.Max(0.0, delay) * Time.captureFramerate;
        at[1] = at[7];
        at[2] = source.pitch;
        at[3] = source.loop ? 1 : 0;
        at[4] = 1;
        at[6] = frame;
    }

    private static void HeldResume(object[] entry, int frame)
    {
        double[] at = (double[])entry[0];
        if (at[5] < 0) return;
        double paused = frame - at[5];
        at[0] += paused;
        at[6] += paused;
        foreach (double[] shot in (List<double[]>)entry[2])
        {
            shot[0] += paused;
            shot[3] += paused;
        }
        at[5] = -1;
    }

    private static void HeldSeek(AudioSource source, double samples)
    {
        if (!AudioHeld()) return;
        object[] entry = HeldSource(source);
        double[] at = (double[])entry[0];
        AudioClip clip = entry[1] as AudioClip;
        double position;
        at[7] = samples;
        int voice = HeldVoice(entry, Time.frameCount, out position);
        if (voice == -1) at[1] = at[4] = 0;
        if (voice != 1 || samples < 0 || samples >= clip.samples) return;
        at[0] = at[6] = at[5] >= 0 ? at[5] : Time.frameCount;
        at[1] = samples;
    }

    public static void HeldPlay(AudioSource source)
    {
        source.Play();
        HeldStart(source, 0);
    }

    public static void HeldPlaySamples(AudioSource source, ulong delay)
    {
        source.Play(delay);
        HeldStart(source, delay / 44100.0);
    }

    public static void HeldPlayDelayed(AudioSource source, float delay)
    {
        source.PlayDelayed(delay);
        HeldStart(source, delay);
    }

    public static void HeldPlayScheduled(AudioSource source, double time)
    {
        source.PlayScheduled(time);
        HeldStart(source, time - AudioSettings.dspTime);
    }

    public static void HeldPlayOneShot(AudioSource source, AudioClip clip)
    {
        source.PlayOneShot(clip);
        HeldShot(source, clip);
    }

    public static void HeldPlayOneShotScaled(AudioSource source, AudioClip clip, float volumeScale)
    {
        source.PlayOneShot(clip, volumeScale);
        HeldShot(source, clip);
    }

    private static void HeldShot(AudioSource source, AudioClip clip)
    {
        if (!AudioHeld() || !source.isActiveAndEnabled || clip == null) return;
        object[] entry = HeldSource(source);
        double[] at = (double[])entry[0];
        int frame = Time.frameCount;
        List<double[]> shots = (List<double[]>)entry[2];
        shots.RemoveAll(shot => !HeldShotPlays(entry, shot, frame));
        double now = at[5] >= 0 ? at[5] : frame;
        shots.Add(new[] { now, 0, clip.length, now });
    }

    public static void HeldStop(AudioSource source)
    {
        source.Stop();
        if (AudioHeld()) HeldHalt(HeldSource(source));
    }

    public static void HeldPause(AudioSource source)
    {
        source.Pause();
        if (!AudioHeld()) return;
        object[] entry = HeldSource(source);
        double[] at = (double[])entry[0];
        int frame = Time.frameCount;
        double samples;
        if (at[5] < 0 && (HeldVoice(entry, frame, out samples) == 1 || ((List<double[]>)entry[2]).Any(shot => HeldShotPlays(entry, shot, frame)))) at[5] = frame;
    }

    public static void HeldUnPause(AudioSource source)
    {
        source.UnPause();
        if (AudioHeld()) HeldResume(HeldSource(source), Time.frameCount);
    }

    public static void HeldSetClip(AudioSource source, AudioClip clip)
    {
        source.clip = clip;
        if (AudioHeld()) HeldSource(source);
    }

    public static void HeldSetTime(AudioSource source, float time)
    {
        source.time = time;
        AudioClip clip = source.clip;
        if (clip != null) HeldSeek(source, (int)(float)(time * clip.frequency));
    }

    public static void HeldSetTimeSamples(AudioSource source, int samples)
    {
        source.timeSamples = samples;
        HeldSeek(source, samples);
    }

    public static void HeldSetPitch(AudioSource source, float pitch)
    {
        source.pitch = pitch;
        if (!AudioHeld()) return;
        object[] entry = HeldSource(source);
        HeldAnchor(entry, Time.frameCount);
        ((double[])entry[0])[2] = source.pitch;
    }

    public static void HeldSetLoop(AudioSource source, bool loop)
    {
        source.loop = loop;
        if (!AudioHeld()) return;
        object[] entry = HeldSource(source);
        HeldAnchor(entry, Time.frameCount);
        ((double[])entry[0])[3] = source.loop ? 1 : 0;
    }

    // Unity starts a clone's enabled play-on-awake sources inside Instantiate
    private static void HeldClone(UnityEngine.Object original, UnityEngine.Object __result)
    {
        if (__result == null || !AudioHeld()) return;
        bool plays;
        if (heldPrefabs.TryGetValue(original.GetInstanceID(), out plays) && !plays) return;
        GameObject made = __result as GameObject ?? (__result is Component ? ((Component)__result).gameObject : null);
        if (made == null) return;
        AudioSource[] sources = made.GetComponentsInChildren<AudioSource>(true);
        heldPrefabs[original.GetInstanceID()] = sources.Any(source => source.playOnAwake && source.clip != null);
        int frame = Time.frameCount;
        Dictionary<AudioSource, object[]> held = (Dictionary<AudioSource, object[]>)audioState[2];
        foreach (AudioSource source in sources)
        {
            if (!source.playOnAwake || source.clip == null || !source.isActiveAndEnabled || held.ContainsKey(source)) continue;
            held[source] = new object[] { new double[] { frame, 0, source.pitch, source.loop ? 1 : 0, 1, -1, frame, 0 }, source.clip, new List<double[]>() };
        }
    }

    private static bool SkipSave()
    {
        return !active;
    }

    private static void RestoreProgress()
    {
        PlayerProgress progress = PlayerProgress.Instance;
        progress.freedBros = savedFreedBros;
        progress.unlockedHeroes.Clear();
        progress.unlockedHeroes.AddRange(savedUnlocked);
        progress.yetToBePlayedUnlockedHeroes.Clear();
        progress.yetToBePlayedUnlockedHeroes.AddRange(savedYetToBePlayed);
        HeroController.nextHeroType = savedNextHero;
        progress.truckBloodSplatter = savedTruckBlood;
        progress.lastMissionThatBloodiedTheTruck = savedTruckMission;
        for (int i = 1; i < clearedSlots.Length; i++)
        {
            if (!clearedSlots[i] || HeroController.IsPlayerPlaying(i) || HeroController.players[i] != null) continue;
            HeroController.PIDS[i] = savedPids[i];
            HeroController.playerControllerIDs[i] = savedControllers[i];
            HeroController.SetPlayerName(i, savedNames[i]);
            HeroController.SetIsPlaying(i, savedPlaying[i]);
        }
        if (savedSwapSelection != null) Array.Copy(savedSwapSelection, SwapSelection(swapMain), savedSwapSelection.Length);
        ReturnSeeds();
    }

    public class ClockTick : MonoBehaviour
    {
        private void LateUpdate()
        {
            LevelSeconds();
            HeldWindow();
            double[] cell = AlignCell();
            if (cell[0] == 0) return;
            if (Time.captureFramerate <= 0) DropAlignment(0);
            else if (cell[0] < 0 && Time.frameCount > cell[1] && Time.timeScale > 0f) AlignFixedStep(Time.timeScale / Time.captureFramerate, WindowAlign);
        }

        private void FixedUpdate()
        {
            FixedAlignStep();
        }
    }

    private static int HeldWindow()
    {
        if (windowFrame < 0 || Time.captureFramerate > 0) return windowFrame;
        object[] state = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
        double held = LevelClockOrigin + (Time.frameCount - windowFrame) * RealStep;
        if (state != null && state.Length == AudioFields) CarryRealClock(state, held, held);
        windowFrame = -1;
        return -1;
    }

    // In a fixed step Time.deltaTime reads the fixed step, so only a read outside one advances the clock to its frame
    private static double LevelSeconds()
    {
        int frame = Time.frameCount;
        if (frame != levelClockFrame && !Time.inFixedTimeStep)
        {
            levelClock += (double)Time.deltaTime * (frame - levelClockFrame);
            levelClockFrame = frame;
            levelClockMark = Time.timeSinceLevelLoad;
        }
        return levelClock;
    }

    private static void SeededLevelAwake()
    {
        windowFrame = -1;
        if (!active)
        {
            if (!switchOffPending) return;
            switchOffPending = false;
            switched = false;
            ResetStamps();
            return;
        }
        levelClock = 0.0;
        levelClockFrame = Time.frameCount;
        levelClockMark = double.NaN;
        if (clockHost == null)
        {
            clockHost = new GameObject(ClockHostName);
            UnityEngine.Object.DontDestroyOnLoad(clockHost);
            clockHost.AddComponent<ClockTick>();
        }
        if (Time.captureFramerate > 0)
        {
            windowFrame = Time.frameCount;
            object[] audio = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
            if (audio != null && audio.Length == AudioFields) ((Dictionary<AudioSource, object[]>)audio[2]).Clear();
            double[] cell = AlignCell();
            if (cell[0] == 0) cell[3] = Time.fixedDeltaTime;
            cell[0] = -1;
            cell[1] = windowFrame;
            cell[5] = WindowAlign;
        }
        switched = true;
        ResetStamps();
        levelParticles.Clear();
        particlesKeyed = true;
        if (!replayPending) return;
        replayPending = false;
        if (replayKey != null) replayKey.SetValue(null, "");
        for (int i = 0; i < launchFields.Count; i++) launchFields[i].SetValue(null, launchValues[i]);
        if (!World.Generation.MapGenV4.ProcGenGameMode.isEnabled || GameState.Instance.loadMode != MapLoadMode.Generated)
        {
            for (int i = 0; i < rogueforceFields.Count; i++) rogueforceFields[i].SetValue(null, rogueforceValues[i]);
        }
        Map.ClearSuperCheckpointStatus();
        GameState.Instance.ClearSuperCheckPointStatus();
        ((List<HeroType>)ChosenHeroes.GetValue(null)).Clear();
        for (int i = 1; i < HeroController.PIDS.Length; i++)
        {
            if (HeroController.IsPlayerPlaying(i) != savedPlaying[i] || HeroController.playerControllerIDs[i] != savedControllers[i]
                || HeroController.GetPlayerName(i) != savedNames[i] || HeroController.PIDS[i] != savedPids[i]) continue;
            clearedSlots[i] = true;
            HeroController.SetIsPlaying(i, false);
            HeroController.SetPlayerName(i, string.Empty);
            HeroController.playerControllerIDs[i] = -1;
            HeroController.PIDS[i] = PID.NoID;
        }
        Effects.ShrapnelManager shrapnel = SingletonMono<Effects.ShrapnelManager>.Instance;
        if (shrapnel != null)
        {
            shrapnel.FrameCounter = int.MinValue;
            ShrapnelCounter.SetValue(shrapnel, int.MinValue);
        }
        Shader.SetGlobalVector("lightDir", Vector4.zero);
        PlayerProgress progress = PlayerProgress.Instance;
        progress.freedBros = HeroUnlockController.heroUnlockIntervals.Keys.Max() + 1;
        progress.unlockedHeroes.Clear();
        progress.unlockedHeroes.AddRange(HeroUnlockController.heroUnlockIntervals.Values.Distinct());
        progress.yetToBePlayedUnlockedHeroes.Clear();
        HeroController.nextHeroType = HeroType.None;
        progress.truckBloodSplatter = 0;
        progress.lastMissionThatBloodiedTheTruck = string.Empty;
        if (cachedMaterials != null && builtShader != null)
        {
            foreach (System.Collections.DictionaryEntry entry in cachedMaterials)
            {
                string file = (string)entry.Key;
                Material cached = entry.Value as Material;
                if (cached != null && cached.shader == builtShader && !(file.Contains(":") && file[1] != ':')) cached.SetColor("_TintColor", builtTint);
            }
        }
    }

    // A pooled effect keeps the stored times its last use wrote
    private static void ResetStamps()
    {
        for (int i = 0; i < stampFields.Count; i++) stampFields[i].SetValue(null, stampValues[i]);
        foreach (System.Reflection.FieldInfo field in clearFields)
        {
            object held = field.GetValue(null);
            if (held is Array) Array.Clear((Array)held, 0, ((Array)held).Length);
            else if (held is System.Collections.IDictionary) ((System.Collections.IDictionary)held).Clear();
            else if (held is System.Collections.IList) ((System.Collections.IList)held).Clear();
        }
        List<List<Effects.IPoolableEffect>> banks = new List<List<Effects.IPoolableEffect>>();
        Effects.EffectsControllerPool owner = SingletonMono<Effects.EffectsControllerPool>.Instance;
        Dictionary<UnityEngine.Object, Effects.EffectPool> pools = owner == null ? null : Pools.GetValue(owner) as Dictionary<UnityEngine.Object, Effects.EffectPool>;
        if (pools != null)
        {
            foreach (Effects.EffectPool pool in pools.Values) banks.Add(PoolBank.GetValue(pool) as List<Effects.IPoolableEffect>);
        }
        Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>> setAside = AppDomain.CurrentDomain.GetData(SetAsideSlot) as Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>>;
        if (setAside != null) banks.AddRange(setAside.Values);
        foreach (List<Effects.IPoolableEffect> bank in banks)
        {
            if (bank == null) continue;
            foreach (Effects.IPoolableEffect effect in bank)
            {
                Component banked = effect as Component;
                if (banked != null) UnityEngine.Object.Destroy(banked.gameObject);
            }
            bank.Clear();
        }
    }

    public static float LevelTime()
    {
        object[] resident = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        Type residentType = resident == null ? null : (Type)resident[1];
        if (residentType != null && residentType != typeof(LevelSeed) && (string)resident[0] == SourceHash)
        {
            try { return (float)residentType.GetMethod("LevelTime").Invoke(null, null); }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException; }
        }
        return LevelClockTime();
    }

    // Time.time reads the fixed clock in a fixed step: timeSinceLevelLoad gives its offset from the last marked frame without the uptime's rounding
    private static float LevelClockTime()
    {
        if (!switched) return Time.time;
        double seconds = LevelSeconds();
        if (Time.inFixedTimeStep && !double.IsNaN(levelClockMark)) seconds += Time.timeSinceLevelLoad - levelClockMark;
        return (float)(LevelClockOrigin + seconds);
    }

    private static IEnumerable<CodeInstruction> ToStoredClocks(IEnumerable<CodeInstruction> instructions, System.Reflection.MethodBase original)
    {
        bool level = intervalMoves.Contains(original);
        bool real = realMoves.Contains(original);
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            int getter = Array.IndexOf(RealGetters, instruction.operand as System.Reflection.MethodInfo);
            if (level && instruction.operand as System.Reflection.MethodInfo == TimeGetter) instruction.operand = AccessTools.Method(typeof(LevelSeed), "LevelClockTime");
            else if (real && getter >= 0) instruction.operand = AccessTools.Method(typeof(LevelSeed), HeldRealClocks[getter]);
        }
        return list;
    }

    private static void SeedSpawn(TestVanDammeAnim __instance, System.Reflection.MethodBase __originalMethod, out object __state)
    {
        __state = null;
        if (!active || SweepSeeds()) return;
        int id = __instance.GetInstanceID();
        if (!seeding.Add(id)) return;
        __state = UnityEngine.Random.state;
        string seedKey;
        if (__originalMethod.Name == "Start" && awakeKeys.TryGetValue(id, out seedKey))
        {
            seedKey += "#Start";
        }
        else
        {
            Vector3 at = __instance.transform.position;
            string key = (__originalMethod.Name == "Awake" ? "" : __originalMethod.Name + ":") + __instance.GetType().FullName
                + (heroSpawn != null ? ":" + heroSpawn : keyByPosition ? "@" + Mathf.RoundToInt(at.x) + "," + Mathf.RoundToInt(at.y) : "");
            seedKey = CountedKey(key);
            if (__originalMethod.Name == "Awake") awakeKeys[id] = seedKey;
        }
        UnityEngine.Random.InitState(Hash(seedKey));
        ownStreams.Add(UnityEngine.Random.state);
    }

    private static string CountedKey(string key)
    {
        int earlier;
        spawns.TryGetValue(key, out earlier);
        spawns[key] = earlier + 1;
        return key + "#" + earlier + "#" + levelSeed;
    }

    private static int Hash(string key)
    {
        uint hash = 2166136261u;
        foreach (char c in key) hash = unchecked((hash ^ c) * 16777619u);
        return unchecked((int)hash);
    }

    private static void EndSpawn(TestVanDammeAnim __instance, object __state)
    {
        if (__state == null) return;
        seeding.Remove(__instance.GetInstanceID());
        ownStreams.RemoveAt(ownStreams.Count - 1);
        UnityEngine.Random.state = (UnityEngine.Random.State)__state;
    }

    // A spawn draws its flex power outside the unit's own Awake and Start: in InstantiateHero, and in BroMaker's AssignFlexPower for a custom bro
    // Never seed the game's stream for the whole call: a level-start custom bro would then move the level's draws
    private static void SeedFlex(object[] __args, System.Reflection.MethodBase __originalMethod, out bool __state)
    {
        __state = false;
        if (!active || SweepSeeds()) return;
        TestVanDammeAnim hero = __args[0] as TestVanDammeAnim;
        string key = CountedKey(__originalMethod.Name + ":" + (heroSpawn ?? "P" + (hero != null ? hero.playerNum : (int)__args[1])));
        UnityEngine.Random.State outside = UnityEngine.Random.state;
        UnityEngine.Random.InitState(Hash(key));
        ownStreams.Add(UnityEngine.Random.state);
        UnityEngine.Random.state = outside;
        __state = true;
    }

    private static void EndFlex(bool __state)
    {
        if (__state) ownStreams.RemoveAt(ownStreams.Count - 1);
    }

    private static IEnumerable<CodeInstruction> SeedArrival(IEnumerable<CodeInstruction> instructions)
    {
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        int draw = list.FindIndex(i => i.operand as System.Reflection.MethodInfo == ValueGetter);
        list[draw].operand = AccessTools.Method(typeof(LevelSeed), "ArrivalDraw");
        list.Insert(draw, list[draw - 2].Clone());
        return list;
    }

    private static float ArrivalDraw(TestVanDammeAnim bro)
    {
        if (!active) return UnityEngine.Random.value;
        UnityEngine.Random.State outside = UnityEngine.Random.state;
        UnityEngine.Random.InitState(Hash(CountedKey("ReleaseBros:" + (heroSpawn ?? "P" + bro.playerNum))));
        float draw = UnityEngine.Random.value;
        UnityEngine.Random.state = outside;
        return draw;
    }

    private static void EnterHeroSpawn(Player __instance, out string __state)
    {
        __state = heroSpawn;
        if (!active) return;
        int earlier;
        heroSpawns.TryGetValue(__instance.playerNum, out earlier);
        heroSpawns[__instance.playerNum] = earlier + 1;
        heroSpawn = "P" + __instance.playerNum + "/" + earlier;
    }

    private static void LeaveHeroSpawn(string __state)
    {
        if (active) heroSpawn = __state;
    }

    // Nested work that draws only on a launch's first spawn (Furibrosa's flare prefab Setup) would shift the spawn's own draws
    private static IEnumerable<CodeInstruction> OwnDraws(IEnumerable<CodeInstruction> instructions)
    {
        System.Reflection.MethodInfo enter = AccessTools.Method(typeof(LevelSeed), "EnterOwnStream");
        System.Reflection.MethodInfo leave = AccessTools.Method(typeof(LevelSeed), "LeaveOwnStream");
        List<CodeInstruction> list = new List<CodeInstruction>();
        foreach (CodeInstruction instruction in instructions)
        {
            System.Reflection.MethodInfo called = instruction.operand as System.Reflection.MethodInfo;
            if (called == null || called.DeclaringType != typeof(UnityEngine.Random) || called.Name.Contains("state") || called.Name.Contains("seed") || called.Name == "InitState")
            {
                list.Add(instruction);
                continue;
            }
            CodeInstruction before = new CodeInstruction(System.Reflection.Emit.OpCodes.Call, enter);
            before.labels.AddRange(instruction.labels);
            instruction.labels.Clear();
            before.blocks.AddRange(instruction.blocks);
            instruction.blocks.Clear();
            list.Add(before);
            list.Add(instruction);
            list.Add(new CodeInstruction(System.Reflection.Emit.OpCodes.Call, leave));
        }
        return list;
    }

    private static void EnterOwnStream()
    {
        if (!active || ownStreams.Count == 0 || drawingOwn || SweepSeeds()) return;
        drawingOwn = true;
        outsideStream = UnityEngine.Random.state;
        UnityEngine.Random.state = ownStreams[ownStreams.Count - 1];
    }

    private static void LeaveOwnStream()
    {
        if (!drawingOwn) return;
        drawingOwn = false;
        ownStreams[ownStreams.Count - 1] = UnityEngine.Random.state;
        UnityEngine.Random.state = outsideStream;
    }

    // A prefab created only on a launch's first spawn (Furibrosa's bolts) draws from the stream
    private static void IsolateCreation(out object __state)
    {
        __state = active && seeding.Count > 0 && !SweepSeeds() ? (object)UnityEngine.Random.state : null;
    }

    private static void EndCreation(object __state, UnityEngine.Object __result)
    {
        if (__state != null) UnityEngine.Random.state = (UnityEngine.Random.State)__state;
        if (active && particlesKeyed) SeedParticles(__result, system => LevelParticleSeed("made:" + system.name));
    }

    private static void SeedLevelParticles(Map __instance)
    {
        if (!active) return;
        UnityEngine.SceneManagement.Scene level = __instance.gameObject.scene;
        foreach (ParticleSystem system in Resources.FindObjectsOfTypeAll<ParticleSystem>())
        {
            if (system.gameObject.scene == level && system.useAutoRandomSeed) Reseed(system, LevelParticleSeed("scene:" + ParticlePath(system.transform)));
        }
    }

    private static uint LevelParticleSeed(string key)
    {
        int earlier;
        levelParticles.TryGetValue(key, out earlier);
        levelParticles[key] = earlier + 1;
        return unchecked((uint)Hash(key + "#" + earlier + "#" + levelSeed));
    }

    public static void SeedParticles(UnityEngine.Object made, Func<ParticleSystem, uint> seedOf)
    {
        Component component = made as Component;
        GameObject root = component != null ? component.gameObject : made as GameObject;
        if (root == null) return;
        foreach (ParticleSystem system in root.GetComponentsInChildren<ParticleSystem>(true))
        {
            if (system.useAutoRandomSeed) Reseed(system, seedOf(system));
        }
    }

    public static void HoldParticles(int salt)
    {
        foreach (ParticleSystem system in Resources.FindObjectsOfTypeAll<ParticleSystem>())
        {
            // A restart replays a system's rate and bursts; one the game drives only through Emit restarts unseen
            if (!system.gameObject.scene.IsValid() || system.isPlaying && system.emission.enabled) continue;
            heldParticles.Add(system);
            heldSeeds.Add(system.randomSeed);
            heldAuto.Add(system.useAutoRandomSeed);
            Reseed(system, unchecked((uint)Hash(ParticlePath(system.transform) + "#" + salt)));
        }
    }

    public static void ReleaseParticles()
    {
        for (int i = 0; i < heldParticles.Count; i++)
        {
            ParticleSystem system = heldParticles[i];
            if (system == null) continue;
            system.randomSeed = heldSeeds[i];
            if (heldAuto[i]) system.useAutoRandomSeed = true;
        }
        heldParticles.Clear();
        heldSeeds.Clear();
        heldAuto.Clear();
        ReturnSeeds();
    }

    public static void ReturnSeeds()
    {
        HashSet<ParticleSystem> seeded = AppDomain.CurrentDomain.GetData(SeededSlot) as HashSet<ParticleSystem>;
        if (seeded == null) return;
        foreach (ParticleSystem system in seeded)
        {
            if (system != null && !system.useAutoRandomSeed) Restart(system, true, 0u);
        }
        seeded.Clear();
    }

    private static void Reseed(ParticleSystem system, uint seed)
    {
        if (system.useAutoRandomSeed)
        {
            HashSet<ParticleSystem> seeded = AppDomain.CurrentDomain.GetData(SeededSlot) as HashSet<ParticleSystem>;
            if (seeded == null) AppDomain.CurrentDomain.SetData(SeededSlot, seeded = new HashSet<ParticleSystem>());
            seeded.Add(system);
        }
        Restart(system, false, seed);
    }

    // Unity draws a system's own seed whenever it starts playing, which one set to play on awake does inside Instantiate; a restart keeps its live particles
    private static void Restart(ParticleSystem system, bool autoSeed, uint seed)
    {
        bool playing = system.isPlaying;
        if (playing) system.Stop(false, ParticleSystemStopBehavior.StopEmitting);
        system.useAutoRandomSeed = autoSeed;
        if (!autoSeed) system.randomSeed = seed;
        if (playing) system.Play(false);
    }

    private static string ParticlePath(Transform at)
    {
        string path = at.gameObject.scene.name;
        for (Transform up = at; up != null; up = up.parent) path += "/" + up.GetSiblingIndex() + ":" + up.name;
        return path;
    }
