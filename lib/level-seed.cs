    public const string HookId = "unity-inspector-mcp.level-seed";
    private static readonly System.Reflection.FieldInfo RandomSlot = AccessTools.Field(typeof(NonDeterministicRandom), "random");
    // Every flipping doodad's Start bumps this count, never reset since launch, and its parity picks each one's side and scaffold frame
    private static readonly System.Reflection.FieldInfo FlipCount = AccessTools.Field(typeof(Doodad), "flipCount");
    // Every mook that laughs at a dead bro bumps this, never reset since launch, and its remainder by 4 delays each one's laugh
    private static readonly System.Reflection.FieldInfo LaughIndex = AccessTools.Field(typeof(PolymorphicAI), "laughIndex");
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

    public static void Set(int seed)
    {
        global::Networking.Networking.SetSeed(seed);
        RandomSlot.SetValue(null, new Randomf(seed ^ 0x5bd1e995));
        FlipCount.SetValue(null, 0);
        LaughIndex.SetValue(null, 0);
        Harmony hook = new Harmony(HookId);
        hook.UnpatchAll(HookId);
        SeedSpawns(hook, seed, true);
        StartLevelClock();
        replayPending = true;
        hook.Patch(AccessTools.Method(typeof(Map), "Awake"), prefix: new HarmonyMethod(AccessTools.Method(typeof(LevelSeed), "SeededLevelAwake")));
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

    private static void StartLevelClock()
    {
        levelClock = 0.0;
        levelClockFrame = Time.frameCount;
    }

    private static void SeededLevelAwake()
    {
        StartLevelClock();
        if (!replayPending) return;
        replayPending = false;
        Type replay = AccessTools.TypeByName("Utility_Mod.HarmonyPatches");
        System.Reflection.FieldInfo key = replay == null ? null : AccessTools.Field(replay, "lastReplayedLevelKey");
        if (key != null) key.SetValue(null, "");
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

    private static void EndCreation(object __state)
    {
        if (__state != null) UnityEngine.Random.state = (UnityEngine.Random.State)__state;
    }
