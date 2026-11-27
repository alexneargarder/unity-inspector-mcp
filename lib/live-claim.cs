    // Every compile is its own assembly with its own statics
    public const string Slot = "UnityInspector.AnimationCapture.Live";

    public static string Holder(string ownClaim)
    {
        object[] live = AppDomain.CurrentDomain.GetData(Slot) as object[];
        string held = null;
        if (live != null && live.Length == 2 && (live[0] as GameObject) != null) held = "" + live[1];
        if (live != null && live.Length == 3 && live[0] is string && live[2] is float && (string)live[0] != ownClaim
            && (float)live[2] > Time.realtimeSinceStartup) held = "" + live[1];
        return held;
    }

    public static void Take(GameObject owner, string outDir)
    {
        AppDomain.CurrentDomain.SetData(Slot, new object[] { owner, outDir });
    }

    public static void Release(GameObject owner)
    {
        object[] live = AppDomain.CurrentDomain.GetData(Slot) as object[];
        if (live != null && live.Length == 2 && live[0] as GameObject == owner) AppDomain.CurrentDomain.SetData(Slot, null);
    }

    public static void Hold(GameObject owner, string claimToken, string outDir, float holdSeconds)
    {
        object[] live = AppDomain.CurrentDomain.GetData(Slot) as object[];
        if (live == null || live.Length != 2 || live[0] as GameObject != owner) return;
        AppDomain.CurrentDomain.SetData(Slot, holdSeconds > 0f && claimToken != ""
            ? new object[] { claimToken, outDir, Time.realtimeSinceStartup + holdSeconds }
            : null);
    }
