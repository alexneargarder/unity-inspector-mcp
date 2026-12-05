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
    // Each reads Time.time as an interval from a time it stored, and that float difference rounds by how long the game has run
    private static readonly string[] IntervalReaders = { "ParticleCollisionAnimator:Update:2" };
    public const string AudioId = "unity-inspector-mcp.held-audio";
    public const string AudioSlot = "UnityInspector.HeldAudio.Resident";
    public const int RecorderAudio = 0;
    public const int SeededAudio = 1;
    // Each draws from Random only to choose audio, when real-time playback ends, as Type:Method:draws
    private static readonly string[] AudioDraws = { "Sound:LateUpdate:3", "SoundLooper:TryPlay:2", "Sound:PlaySoundEffectAt(AudioClip[],Single,Vector3,Single,Boolean,Boolean,Boolean,Single):1" };
    // Each reads an AudioSource's playback position, which real time moves, as Type:Method:reads
    private static readonly string[] AudioTimeReaders = { "MookSuicide:Update:1", "BossSatanFloatingHead:RunLaughing:1" };
    private static readonly System.Reflection.MethodInfo SourceTimeGetter = AccessTools.PropertyGetter(typeof(AudioSource), "time");
    private static object[] audioState;
    private static bool[] audioGates;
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
    private static readonly List<System.Reflection.MethodInfo> intervalReaders = new List<System.Reflection.MethodInfo>();
    private static System.Reflection.Assembly unitsAssembly;
    private static readonly List<System.Reflection.MethodInfo> unitsPending = new List<System.Reflection.MethodInfo>();
    private static readonly HashSet<System.Reflection.MethodBase> audioPatched = new HashSet<System.Reflection.MethodBase>();
    public const string AudioInstallSlot = "UnityInspector.HeldAudio.Installing";
    private static readonly Func<Func<bool>, bool>[] InstallStages = { ResolveInstall, WalkAssemblies, InstallAudio, InstallUnits, InstallHooks, InstallCallers };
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
        StartLevelClock();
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
        intervalReaders.Clear();
        foreach (string entry in IntervalReaders)
        {
            string[] part = entry.Split(':');
            System.Reflection.MethodInfo method = AccessTools.DeclaredMethod(typeof(Map).Assembly.GetType(part[0]), part[1]);
            int reads = PatchProcessor.GetOriginalInstructions(method).Count(i => i.operand as System.Reflection.MethodInfo == TimeGetter);
            if (reads != int.Parse(part[2])) throw new Exception(part[0] + "." + part[1] + " reads Time.time " + reads + " times, expected " + part[2]);
            intervalReaders.Add(method);
        }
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
        HarmonyMethod toLevelClock = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "ToLevelClock"), Priority.Last);
        foreach (System.Reflection.MethodInfo method in intervalReaders)
        {
            if (PatchOnce(hook, spawnTargets, unrebuiltUnits, method, null, null, toLevelClock) && tick()) return false;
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
        levelClock = 0.0;
        levelClockFrame = 0;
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
                    int limit = InlineLimit();
                    HashSet<IntPtr> seen = new HashSet<IntPtr> { target.MethodHandle.Value };
                    Queue<System.Reflection.MethodBase> pending = new Queue<System.Reflection.MethodBase>();
                    pending.Enqueue(target);
                    while (pending.Count > 0)
                    {
                        System.Reflection.MethodBase callee = pending.Dequeue();
                        Type declaring = callee.DeclaringType.IsGenericType ? callee.DeclaringType.GetGenericTypeDefinition() : callee.DeclaringType;
                        List<int> at;
                        if (!sites.TryGetValue(declaring.FullName + "::" + callee.Name + "(" + string.Join(",", callee.GetParameters().Select(p => p.ParameterType.Name).ToArray()) + ")", out at)) continue;
                        bool dispatched = callee.IsVirtual && !callee.IsFinal && !callee.DeclaringType.IsSealed;
                        for (int i = 0; i < at.Count; i += SiteInts)
                        {
                            if (dispatched && at[i + 2] == 0) continue;
                            System.Reflection.MethodBase caller;
                            try { caller = modules[at[i]].ResolveMethod(at[i + 1]); }
                            catch (Exception) { continue; }
                            if (caller == null || caller.ContainsGenericParameters || !seen.Add(caller.MethodHandle.Value)) continue;
                            callers[caller.MethodHandle.Value] = caller;
                            if ((at[i + 3] < limit || ((int)caller.GetMethodImplementationFlags() & 0x100) != 0) && Inlinable(caller)) pending.Enqueue(caller);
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
                failed.Add(caller.DeclaringType.FullName + "." + caller.Name + ": " + ex.Message);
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

    // A visitor: its result slot, its empty results made from the walk's modules, and its visit of one method body (results, module index, method)
    private static readonly object[][] WalkVisitors = {
        new object[]
        {
            CallerIndexSlot,
            (Func<System.Reflection.Module[], object>)(modules =>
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
                    for (int i = 0; i < parameters.Length; i++) parameters[i] = called.Parameters[i].ParameterType.Name;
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
    };

    // Read from the files: GetMethodBody over every loaded method can end the game
    private static bool WalkAssemblies(Func<bool> tick)
    {
        while (true)
        {
            object[] walk = AppDomain.CurrentDomain.GetData(WalkSlot) as object[];
            if (walk == null)
            {
                List<object[]> visitors = WalkVisitors.Where(visitor => AppDomain.CurrentDomain.GetData((string)visitor[0]) == null).ToList();
                if (visitors.Count == 0) return true;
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
                System.Reflection.Module[] found = modules.ToArray();
                // files, cursor (file, type), the file's types, the visitors walked, their results
                walk = new object[] { files.ToArray(), new int[2], null, visitors.ToArray(), visitors.Select(visitor => ((Func<System.Reflection.Module[], object>)visitor[1])(found)).ToArray() };
                AppDomain.CurrentDomain.SetData(WalkSlot, walk);
            }
            string[] paths = (string[])walk[0];
            int[] at = (int[])walk[1];
            object[][] walked = (object[][])walk[3];
            object[] results = (object[])walk[4];
            while (at[0] < paths.Length)
            {
                Mono.Cecil.TypeDefinition[] types = (Mono.Cecil.TypeDefinition[])walk[2];
                if (types == null)
                {
                    walk[2] = Mono.Cecil.ModuleDefinition.ReadModule(new System.IO.MemoryStream(System.IO.File.ReadAllBytes(paths[at[0]]))).GetTypes().ToArray();
                    if (tick != null && tick()) return false;
                }
                else if (at[1] < types.Length)
                {
                    foreach (Mono.Cecil.MethodDefinition method in types[at[1]].Methods)
                    {
                        if (!method.HasBody) continue;
                        for (int i = 0; i < walked.Length; i++) ((Action<object, int, Mono.Cecil.MethodDefinition>)walked[i][2])(results[i], at[0], method);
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
            for (int i = 0; i < walked.Length; i++) AppDomain.CurrentDomain.SetData((string)walked[i][0], results[i]);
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
        if (installed != null && installed.Length == 6 && installed[0] as string == SourceHash) return true;
        Func<string[], Func<CodeInstruction, bool>, string, List<System.Reflection.MethodInfo>> counted = (entries, reads, readName) =>
        {
            List<System.Reflection.MethodInfo> found = new List<System.Reflection.MethodInfo>();
            foreach (string entry in entries)
            {
                string[] part = entry.Split(':');
                Type type = typeof(Map).Assembly.GetType(part[0]);
                int open = part[1].IndexOf('(');
                string name = open < 0 ? part[1] : part[1].Substring(0, open);
                System.Reflection.MethodInfo method = type == null ? null : open < 0 ? AccessTools.DeclaredMethod(type, name)
                    : AccessTools.GetDeclaredMethods(type).FirstOrDefault(m => m.Name == name
                        && "(" + string.Join(",", m.GetParameters().Select(parameter => parameter.ParameterType.Name).ToArray()) + ")" == part[1].Substring(open));
                int count = method == null ? 0 : PatchProcessor.GetOriginalInstructions(method).Count(reads);
                if (count != int.Parse(part[2]))
                {
                    refuse(part[0] + "." + part[1] + " reads " + readName + " " + count + " times, expected " + part[2]);
                    continue;
                }
                found.Add(method);
            }
            return found;
        };
        List<System.Reflection.MethodInfo> draws = counted(AudioDraws, i => (i.opcode == System.Reflection.Emit.OpCodes.Call || i.opcode == System.Reflection.Emit.OpCodes.Callvirt)
            && i.operand is System.Reflection.MethodInfo && ((System.Reflection.MethodInfo)i.operand).DeclaringType == typeof(UnityEngine.Random), "UnityEngine.Random");
        List<System.Reflection.MethodInfo> readers = counted(AudioTimeReaders, ReadsSourceTime, "AudioSource.time");
        System.Reflection.MethodInfo play = AccessTools.Method(typeof(Map).Assembly.GetType("Sound"), "PlaySoundEffectAt",
            new[] { typeof(AudioClip), typeof(float), typeof(Vector3), typeof(float), typeof(bool), typeof(bool), typeof(bool), typeof(float) });
        if (play == null) refuse("Sound.PlaySoundEffectAt(AudioClip, ...) is gone, so no sound's start is followed");
        Harmony audio = new Harmony(AudioId);
        object installing = AppDomain.CurrentDomain.GetData(AudioInstallSlot);
        if (installing as Type != typeof(LevelSeed) || audioState == null)
        {
            object[] state = installed != null && installed.Length == 6 ? installed
                : new object[] { null, new bool[2], new Dictionary<AudioSource, double>(), new Dictionary<AudioSource, double>(), null, 0 };
            if (installed != null || installing != null)
            {
                foreach (System.Reflection.MethodBase original in audio.GetPatchedMethods().ToList()) audio.Unpatch(original, HarmonyPatchType.All, AudioId);
                ForgetCallers(AudioId);
            }
            audioPatched.Clear();
            audioState = state;
            audioGates = (bool[])state[1];
            AppDomain.CurrentDomain.SetData(AudioInstallSlot, typeof(LevelSeed));
        }
        List<System.Reflection.MethodBase> added = new List<System.Reflection.MethodBase>();
        HarmonyMethod save = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SaveAudioDraw"), Priority.Last);
        HarmonyMethod restore = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "RestoreAudioDraw"), Priority.First);
        foreach (System.Reflection.MethodInfo method in draws)
        {
            if (PatchOnce(audio, audioPatched, added, method, save, restore, null) && tick != null && tick()) return false;
        }
        HarmonyMethod toSourceClock = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "ToSourceClock"), Priority.Last);
        foreach (System.Reflection.MethodInfo method in readers)
        {
            if (PatchOnce(audio, audioPatched, added, method, null, null, toSourceClock) && tick != null && tick()) return false;
        }
        List<System.Reflection.MethodBase> targets = draws.Concat(readers).Cast<System.Reflection.MethodBase>().ToList();
        if (play != null)
        {
            if (PatchOnce(audio, audioPatched, added, play, null, null, null, new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SourcePlayed"))) && tick != null && tick()) return false;
            targets.Add(play);
        }
        List<string> failed = PatchCallers(audio, targets, tick);
        if (failed == null) return false;
        foreach (string failure in failed) refuse("Could not patch a caller that inlines an audio method: " + failure);
        audioState[0] = SourceHash;
        AppDomain.CurrentDomain.SetData(AudioSlot, audioState);
        AppDomain.CurrentDomain.SetData(AudioInstallSlot, null);
        return true;
    }

    public static void GateAudio(int by, bool on, Func<double> now = null, int from = 0)
    {
        object[] state = AppDomain.CurrentDomain.GetData(AudioSlot) as object[];
        if (state == null || state.Length != 6) return;
        if (now != null)
        {
            state[4] = now;
            state[5] = from;
        }
        ((bool[])state[1])[by] = on;
        ((Dictionary<AudioSource, double>)state[2 + by]).Clear();
    }

    private static void SaveAudioDraw(out object __state)
    {
        __state = audioGates[RecorderAudio] || audioGates[SeededAudio] ? (object)UnityEngine.Random.state : null;
    }

    private static void RestoreAudioDraw(object __state)
    {
        if (__state != null) UnityEngine.Random.state = (UnityEngine.Random.State)__state;
    }

    private static bool ReadsSourceTime(CodeInstruction instruction)
    {
        return (instruction.opcode == System.Reflection.Emit.OpCodes.Call || instruction.opcode == System.Reflection.Emit.OpCodes.Callvirt)
               && instruction.operand as System.Reflection.MethodInfo == SourceTimeGetter;
    }

    private static IEnumerable<CodeInstruction> ToSourceClock(IEnumerable<CodeInstruction> instructions)
    {
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            if (!ReadsSourceTime(instruction)) continue;
            instruction.opcode = System.Reflection.Emit.OpCodes.Call;
            instruction.operand = AccessTools.Method(typeof(LevelSeed), "SourceTime");
        }
        return list;
    }

    private static void SourcePlayed(AudioSource __result)
    {
        if (__result == null) return;
        if (audioGates[RecorderAudio]) ((Dictionary<AudioSource, double>)audioState[2])[__result] = ((Func<double>)audioState[4])();
        if (audioGates[SeededAudio]) ((Dictionary<AudioSource, double>)audioState[3])[__result] = Time.timeSinceLevelLoad;
    }

    public static float SourceTime(AudioSource source)
    {
        double played;
        if (audioGates[RecorderAudio])
        {
            if (Time.frameCount < (int)audioState[5] || source.clip == null || !((Dictionary<AudioSource, double>)audioState[2]).TryGetValue(source, out played)) return source.time;
            return Mathf.Clamp((float)(((Func<double>)audioState[4])() - played) * source.pitch, 0f, source.clip.length);
        }
        if (!audioGates[SeededAudio] || source.clip == null || !((Dictionary<AudioSource, double>)audioState[3]).TryGetValue(source, out played)) return source.time;
        return Mathf.Clamp((float)(Time.timeSinceLevelLoad - played) * source.pitch, 0f, source.clip.length);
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

    private static void StartLevelClock()
    {
        levelClock = 0.0;
        levelClockFrame = Time.frameCount;
    }

    private static void SeededLevelAwake()
    {
        if (!active) return;
        StartLevelClock();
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
        Effects.EffectsControllerPool owner = SingletonMono<Effects.EffectsControllerPool>.Instance;
        Dictionary<UnityEngine.Object, Effects.EffectPool> pools = owner == null ? null : Pools.GetValue(owner) as Dictionary<UnityEngine.Object, Effects.EffectPool>;
        if (pools == null) return;
        foreach (Effects.EffectPool pool in pools.Values)
        {
            List<Effects.IPoolableEffect> bank = PoolBank.GetValue(pool) as List<Effects.IPoolableEffect>;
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
        if (!active) return Time.time;
        if (Time.frameCount != levelClockFrame)
        {
            levelClock += (double)Time.deltaTime * (Time.frameCount - levelClockFrame);
            levelClockFrame = Time.frameCount;
        }
        return (float)levelClock;
    }

    private static IEnumerable<CodeInstruction> ToLevelClock(IEnumerable<CodeInstruction> instructions)
    {
        System.Reflection.MethodInfo clock = AccessTools.Method(typeof(LevelSeed), "LevelTime");
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            if (instruction.operand as System.Reflection.MethodInfo == TimeGetter) instruction.operand = clock;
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
