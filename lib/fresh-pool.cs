    private static readonly System.Reflection.FieldInfo Bank = AccessTools.Field(typeof(Effects.EffectPool), "_bank");
    private static readonly System.Reflection.FieldInfo Alive = AccessTools.Field(typeof(Effects.EffectPool), "_alive");
    private static readonly System.Reflection.MethodInfo RemoveAt = AccessTools.Method(typeof(Effects.EffectPool), "RemoveFromListAtIndex");
    private static readonly HashSet<Effects.IPoolableEffect> fresh = new HashSet<Effects.IPoolableEffect>();
    private static Func<bool> held;

    public static void Patch(Harmony harmony, Func<bool> whileHeld)
    {
        held = whileHeld;
        harmony.Patch(AccessTools.Method(typeof(Effects.EffectPool), "Request"), prefix: new HarmonyMethod(AccessTools.Method(typeof(FreshPool), "EmptyBank")),
            postfix: new HarmonyMethod(AccessTools.Method(typeof(FreshPool), "FreshTaken")), finalizer: new HarmonyMethod(AccessTools.Method(typeof(FreshPool), "RefillBank")));
        harmony.Patch(AccessTools.Method(typeof(Effects.EffectPool), "Return"), postfix: new HarmonyMethod(AccessTools.Method(typeof(FreshPool), "FreshReturned")));
    }

    // An effect out of its pool is destroyed at its end by the code that would have returned it; a DoodadPiece deactivates instead
    public static void Release(Action<string> log)
    {
        foreach (Effects.IPoolableEffect effect in fresh)
        {
            if ((effect as Component) == null || effect.ParentPool == null) continue;
            if (effect.PoolIndex != -1)
            {
                try
                {
                    RemoveAt.Invoke(effect.ParentPool, new object[] { Alive.GetValue(effect.ParentPool), effect.PoolIndex });
                }
                catch (Exception ex)
                {
                    log("Could not take a fresh effect out of its pool: " + ex.Message);
                    continue;
                }
            }
            effect.PoolIndex = -1;
            effect.ParentPool = null;
        }
        fresh.Clear();
    }

    // A banked instance keeps whatever its last use left in the fields its reuse does not reset (a landing poof's flip)
    private static void EmptyBank(Effects.EffectPool __instance, out List<Effects.IPoolableEffect> __state)
    {
        __state = null;
        if (held == null || !held()) return;
        __state = Bank.GetValue(__instance) as List<Effects.IPoolableEffect>;
        Bank.SetValue(__instance, new List<Effects.IPoolableEffect>());
    }

    private static void FreshTaken(Effects.IPoolableEffect __result, List<Effects.IPoolableEffect> __state)
    {
        if (__state != null && __result != null) fresh.Add(__result);
    }

    private static void RefillBank(Effects.EffectPool __instance, List<Effects.IPoolableEffect> __state)
    {
        if (__state != null) Bank.SetValue(__instance, __state);
    }

    private static void FreshReturned(Effects.EffectPool __instance, Effects.IPoolableEffect effect)
    {
        if (!fresh.Remove(effect)) return;
        List<Effects.IPoolableEffect> bank = Bank.GetValue(__instance) as List<Effects.IPoolableEffect>;
        if (bank != null) bank.Remove(effect);
        Component returned = effect as Component;
        if (returned != null) UnityEngine.Object.Destroy(returned.gameObject);
    }
