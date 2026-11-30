    public const string HookId = "unity-inspector-mcp.level-seed";
    public const string RestoreSlot = "unity-inspector-mcp.level-seed.restore";
    public const string StartSlot = "unity-inspector-mcp.level-seed.start";
    public const string SeededSlot = "unity-inspector-mcp.level-seed.seeded";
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
    private static bool[] savedPlaying;
    private static int[] savedControllers;
    private static string[] savedNames;
    private static PID[] savedPids;
    private static bool[] clearedSlots;
    private static System.Collections.IDictionary cachedMaterials;
    // Each reads Time.time as an interval from a time it stored, and that float difference rounds by how long the game has run
    private static readonly string[] IntervalReaders = { "ParticleCollisionAnimator:Update:2" };
    private static readonly System.Reflection.MethodInfo TimeGetter = AccessTools.PropertyGetter(typeof(Time), "time");
    private static readonly System.Reflection.FieldInfo Pools = AccessTools.Field(typeof(Effects.EffectsControllerPool), "_effectPools");
    private static readonly System.Reflection.FieldInfo PoolBank = AccessTools.Field(typeof(Effects.EffectPool), "_bank");
    // Never a closed generic Instantiate<T>: Mono shares its code across reference types, so the patch breaks every other T
    public static readonly Type[][] InstantiateOverloads = {
        new[] { typeof(UnityEngine.Object) },
        new[] { typeof(UnityEngine.Object), typeof(Vector3), typeof(Quaternion) },
        new[] { typeof(UnityEngine.Object), typeof(Vector3), typeof(Quaternion), typeof(Transform) },
        new[] { typeof(UnityEngine.Object), typeof(Transform), typeof(bool) },
    };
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

    public static void Set(int seed)
    {
        launchFields.Clear();
        launchValues.Clear();
        rogueforceFields.Clear();
        rogueforceValues.Clear();
        ResolveStatics(LaunchStatics, false, launchFields, launchValues);
        ResolveStatics(ModStatics, true, launchFields, launchValues);
        ResolveStatics(RogueforceStatics, false, rogueforceFields, rogueforceValues);
        if (ChosenHeroes == null || ShrapnelCounter == null) throw new Exception("HeroController.heroAlreadyChosenTypes or ShrapnelManager._counter is gone");
        Type materials = LoadedType("BroMakerLib.ResourcesController");
        cachedMaterials = materials == null ? null : (System.Collections.IDictionary)AccessTools.Field(materials, "_materials").GetValue(null);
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
        hook.UnpatchAll(HookId);
        hook.Patch(AccessTools.Method(typeof(PlayerProgress), "Save"), prefix: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SkipSave")));
        SeedSpawns(hook, seed, true);
        StartLevelClock();
        replayPending = true;
        hook.Patch(AccessTools.Method(typeof(Map), "Awake"), prefix: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeededLevelAwake")));
        hook.Patch(AccessTools.Method(typeof(Map), "Start"), prefix: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedLevelParticles")));
        HarmonyMethod toLevelClock = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "ToLevelClock"));
        foreach (string entry in IntervalReaders)
        {
            string[] part = entry.Split(':');
            System.Reflection.MethodInfo method = AccessTools.DeclaredMethod(typeof(Map).Assembly.GetType(part[0]), part[1]);
            int reads = PatchProcessor.GetOriginalInstructions(method).Count(i => i.operand as System.Reflection.MethodInfo == TimeGetter);
            if (reads != int.Parse(part[2])) throw new Exception(part[0] + "." + part[1] + " reads Time.time " + reads + " times, expected " + part[2]);
            hook.Patch(method, transpiler: toLevelClock);
        }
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
        int[] selection = SwapSelection();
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

    private static int[] SwapSelection()
    {
        Type swap = LoadedType("Swap_Bros_Mod.Main");
        if (swap == null) return null;
        object settings = AccessTools.Field(swap, "settings").GetValue(null);
        return (int[])AccessTools.Field(settings.GetType(), "selGridInt").GetValue(settings);
    }

    public static void SeedSpawns(Harmony hook, int salt, bool byPosition)
    {
        levelSeed = salt;
        keyByPosition = byPosition;
        spawns.Clear();
        heroSpawns.Clear();
        heroSpawn = null;
        awakeKeys.Clear();
        seeding.Clear();
        ownStreams.Clear();
        HarmonyMethod own = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "OwnDraws"));
        HarmonyMethod seed = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedSpawn"));
        HarmonyMethod end = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndSpawn"));
        foreach (Type type in LoadedTypes())
        {
            if (!typeof(TestVanDammeAnim).IsAssignableFrom(type)) continue;
            foreach (string name in new[] { "Awake", "Start" })
            {
                System.Reflection.MethodInfo method = type.GetMethod(name, Declared, null, Type.EmptyTypes, null);
                if (method == null || method.IsAbstract) continue;
                try { hook.Patch(method, prefix: seed, finalizer: end, transpiler: own); }
                catch (Exception) { }
            }
        }
        HarmonyMethod isolate = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "IsolateCreation"));
        HarmonyMethod restore = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndCreation"));
        foreach (Type[] overload in InstantiateOverloads)
        {
            hook.Patch(AccessTools.Method(typeof(UnityEngine.Object), "Instantiate", overload), prefix: isolate, finalizer: restore);
        }
        hook.Patch(AccessTools.Method(typeof(GameObject), "AddComponent", new[] { typeof(Type) }), prefix: isolate, finalizer: restore);
        HarmonyMethod flex = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeedFlex"));
        HarmonyMethod endFlex = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EndFlex"));
        hook.Patch(AccessTools.Method(typeof(Player), "InstantiateHero"), prefix: flex, finalizer: endFlex, transpiler: own);
        Type loadHero = LoadedType("BroMakerLib.Loaders.LoadHero");
        System.Reflection.MethodInfo assign = loadHero == null ? null : AccessTools.Method(loadHero, "AssignFlexPower");
        if (assign != null) hook.Patch(assign, prefix: flex, finalizer: endFlex, transpiler: own);
        if (byPosition)
        {
            hook.Patch(AccessTools.Method(typeof(Player), "SpawnHero"), prefix: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "EnterHeroSpawn")),
                finalizer: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "LeaveHeroSpawn")));
        }
    }

    public static void PinVariant(Harmony hook, int variant)
    {
        pinnedVariant = variant;
        Type hero = LoadedType("BroMakerLib.CustomObjects.Bros.CustomHero");
        if (hero == null) return;
        HarmonyMethod pinned = new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "PinnedVariant"));
        foreach (Type type in LoadedTypes())
        {
            if (!hero.IsAssignableFrom(type)) continue;
            System.Reflection.MethodInfo method = type.GetMethod("GetVariant", Declared, null, Type.EmptyTypes, null);
            if (method == null || method.IsAbstract || method.ReturnType != typeof(int)) continue;
            hook.Patch(method, prefix: pinned);
        }
    }

    private static bool PinnedVariant(ref int __result)
    {
        __result = pinnedVariant;
        return false;
    }

    private static List<Type> LoadedTypes()
    {
        List<Type> loaded = new List<Type>();
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            Type[] types;
            try { types = assembly.GetTypes(); }
            catch (System.Reflection.ReflectionTypeLoadException ex) { types = ex.Types; }
            catch (Exception) { continue; }
            foreach (Type type in types)
            {
                if (type != null && !type.ContainsGenericParameters) loaded.Add(type);
            }
        }
        return loaded;
    }

    private static Type LoadedType(string name)
    {
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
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

    private static bool SkipSave()
    {
        return false;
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
        if (savedSwapSelection != null) Array.Copy(savedSwapSelection, SwapSelection(), savedSwapSelection.Length);
        ReturnSeeds();
    }

    private static void StartLevelClock()
    {
        levelClock = 0.0;
        levelClockFrame = Time.frameCount;
    }

    private static void SeededLevelAwake()
    {
        StartLevelClock();
        levelParticles.Clear();
        particlesKeyed = true;
        if (!replayPending) return;
        replayPending = false;
        Type replay = AccessTools.TypeByName("Utility_Mod.HarmonyPatches");
        System.Reflection.FieldInfo key = replay == null ? null : AccessTools.Field(replay, "lastReplayedLevelKey");
        if (key != null) key.SetValue(null, "");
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
        if (cachedMaterials != null) cachedMaterials.Clear();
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

    private static void EnterHeroSpawn(Player __instance, out string __state)
    {
        __state = heroSpawn;
        int earlier;
        heroSpawns.TryGetValue(__instance.playerNum, out earlier);
        heroSpawns[__instance.playerNum] = earlier + 1;
        heroSpawn = "P" + __instance.playerNum + "/" + earlier;
    }

    private static void LeaveHeroSpawn(string __state)
    {
        heroSpawn = __state;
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
        if (ownStreams.Count == 0 || drawingOwn) return;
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
        __state = seeding.Count > 0 ? (object)UnityEngine.Random.state : null;
    }

    private static void EndCreation(object __state, UnityEngine.Object __result)
    {
        if (__state != null) UnityEngine.Random.state = (UnityEngine.Random.State)__state;
        if (particlesKeyed) SeedParticles(__result, system => LevelParticleSeed("made:" + system.name));
    }

    private static void SeedLevelParticles(Map __instance)
    {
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
