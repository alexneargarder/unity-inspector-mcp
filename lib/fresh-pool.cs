    private static readonly System.Reflection.FieldInfo Bank = AccessTools.Field(typeof(Effects.EffectPool), "_bank");
    private static readonly System.Reflection.FieldInfo BankRoot = AccessTools.Field(typeof(Effects.EffectPool), "_bankRoot");
    private static Func<bool> held;
    private static Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>> setAside;

    public static void Patch(Harmony harmony, Func<bool> whileHeld)
    {
        held = whileHeld;
        HarmonyMethod setBankAside = new HarmonyMethod(AccessTools.Method(typeof(FreshPool), "SetBankAside"));
        harmony.Patch(AccessTools.Method(typeof(Effects.EffectPool), "Request"), prefix: setBankAside);
        harmony.Patch(AccessTools.Method(typeof(Effects.EffectPool), "Return"), prefix: setBankAside);
    }

    private static Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>> SetAside()
    {
        if (setAside != null) return setAside;
        setAside = AppDomain.CurrentDomain.GetData(LevelSeed.SetAsideSlot) as Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>>;
        if (setAside == null) AppDomain.CurrentDomain.SetData(LevelSeed.SetAsideSlot, setAside = new Dictionary<Effects.EffectPool, List<Effects.IPoolableEffect>>());
        return setAside;
    }

    public static void Release(Action<string> log)
    {
        foreach (KeyValuePair<Effects.EffectPool, List<Effects.IPoolableEffect>> pool in SetAside())
        {
            try
            {
                Transform root = BankRoot.GetValue(pool.Key) as Transform;
                if ((object)root != null && root == null) continue;
                List<Effects.IPoolableEffect> bank = new List<Effects.IPoolableEffect>(pool.Value);
                List<Effects.IPoolableEffect> heldBank = Bank.GetValue(pool.Key) as List<Effects.IPoolableEffect>;
                if (heldBank != null) bank.AddRange(heldBank);
                Bank.SetValue(pool.Key, bank);
            }
            catch (Exception ex)
            {
                log("Could not put a pool's earlier bank back: " + ex.Message);
            }
        }
        SetAside().Clear();
    }

    // A banked instance keeps whatever its last use left in the fields its reuse does not reset (a landing poof's flip)
    private static void SetBankAside(Effects.EffectPool __instance)
    {
        if (held == null || !held() || SetAside().ContainsKey(__instance)) return;
        setAside[__instance] = Bank.GetValue(__instance) as List<Effects.IPoolableEffect> ?? new List<Effects.IPoolableEffect>();
        Bank.SetValue(__instance, new List<Effects.IPoolableEffect>());
    }
