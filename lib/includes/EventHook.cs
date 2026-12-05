    public const string HarmonyId = "unity-inspector-mcp.event-hook";
    public const string ResidentSlot = "UnityInspector.EventHook.Resident";
    public const string SourceHash = "@source-hash@";
    private static readonly Harmony hook = new Harmony(HarmonyId);
    private static Dictionary<IntPtr, List<object[]>> live;
    private static int mainThread;

    public class Arm
    {
        internal IntPtr Method;
        internal object[] Entry;

        public Arm()
        {
            FirstFrame = -1;
        }

        public int FirstFrame { get; internal set; }

        public void Release()
        {
            if (Entry == null) return;
            object[] slot = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
            List<object[]> entries;
            if (slot != null && slot.Length == 4 && ((Dictionary<IntPtr, List<object[]>>)slot[2]).TryGetValue(Method, out entries))
            {
                entries.Remove(Entry);
                if (entries.Count == 0) ((Dictionary<IntPtr, List<object[]>>)slot[2]).Remove(Method);
            }
            Entry = null;
        }
    }

    public static Arm Watch(string methodString, object instanceOrNull)
    {
        System.Reflection.MethodBase method = ReadPath.ResolveMethod(methodString);
        Type named = ReadPath.EventType(methodString, method);
        if (instanceOrNull != null && method.IsStatic) throw new ReadPath.ReadPathException("Event method \"" + methodString + "\" is static, so no call of it is on an instance");
        if (instanceOrNull != null && !named.IsInstanceOfType(instanceOrNull))
            throw new ReadPath.ReadPathException("Event method \"" + methodString + "\" is never called on a " + instanceOrNull.GetType().FullName + ", which is not a " + named.FullName);

        List<System.Reflection.MethodBase> targets = new List<System.Reflection.MethodBase>();
        object[] slot = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        if (slot == null || slot.Length != 4 || (string)slot[0] != SourceHash)
        {
            bool replacing = slot != null && slot.Length == 4;
            Dictionary<IntPtr, List<object[]>> kept = replacing ? (Dictionary<IntPtr, List<object[]>>)slot[2] : new Dictionary<IntPtr, List<object[]>>();
            Dictionary<IntPtr, System.Reflection.MethodBase> earlier = replacing ? (Dictionary<IntPtr, System.Reflection.MethodBase>)slot[1] : new Dictionary<IntPtr, System.Reflection.MethodBase>();
            if (slot != null)
            {
                foreach (System.Reflection.MethodBase original in hook.GetPatchedMethods().ToList()) hook.Unpatch(original, HarmonyPatchType.All, HarmonyId);
                LevelSeed.ForgetCallers(HarmonyId);
            }
            foreach (IntPtr armed in kept.Keys)
            {
                System.Reflection.MethodBase original;
                if (earlier.TryGetValue(armed, out original)) targets.Add(original);
            }
            slot = new object[] { SourceHash, new Dictionary<IntPtr, System.Reflection.MethodBase>(), kept, new List<System.Reflection.MethodBase>() };
            AppDomain.CurrentDomain.SetData(ResidentSlot, slot);
        }
        Dictionary<IntPtr, System.Reflection.MethodBase> patched = (Dictionary<IntPtr, System.Reflection.MethodBase>)slot[1];
        live = (Dictionary<IntPtr, List<object[]>>)slot[2];
        mainThread = System.Threading.Thread.CurrentThread.ManagedThreadId;
        List<System.Reflection.MethodBase> unrebuilt = (List<System.Reflection.MethodBase>)slot[3];

        IntPtr key = method.MethodHandle.Value;
        if (!patched.ContainsKey(key) && !targets.Contains(method)) targets.Add(method);
        HarmonyMethod prefix = new HarmonyMethod(AccessTools.Method(typeof(EventHook), "Called")) { priority = int.MaxValue };
        foreach (System.Reflection.MethodBase target in targets)
        {
            try
            {
                hook.Patch(target, prefix: prefix);
            }
            catch (Exception ex)
            {
                throw new Exception("Event method \"" + methodString + "\": could not patch " + target.DeclaringType.FullName + "." + target.Name + ": " + ex.Message);
            }
            patched[target.MethodHandle.Value] = target;
            if (!unrebuilt.Contains(target)) unrebuilt.Add(target);
        }
        List<string> failed = new List<string>();
        foreach (System.Reflection.MethodBase target in unrebuilt.ToList())
        {
            List<string> missed = LevelSeed.PatchCallers(hook, new[] { target });
            if (missed.Count == 0) unrebuilt.Remove(target);
            else if (target.MethodHandle.Value == key || targets.Contains(target)) failed.AddRange(missed);
        }
        if (failed.Count > 0) throw new Exception("Event method \"" + methodString + "\": could not patch a caller that inlines it, so the calls from it go unseen: " + string.Join("; ", failed.ToArray()));

        Arm arm = new Arm();
        arm.Method = key;
        arm.Entry = new object[] { method.IsStatic || named == method.DeclaringType ? null : named, instanceOrNull, (Action<int>)(frame => arm.FirstFrame = frame) };
        List<object[]> list;
        if (!live.TryGetValue(key, out list)) live[key] = list = new List<object[]>();
        list.Add(arm.Entry);
        return arm;
    }

    private static void Called(object __instance, System.Reflection.MethodBase __originalMethod)
    {
        // Time.frameCount throws off the main thread, and a level's loading thread runs game constructors
        if (System.Threading.Thread.CurrentThread.ManagedThreadId != mainThread || live.Count == 0) return;
        IntPtr key = __originalMethod.MethodHandle.Value;
        List<object[]> entries;
        if (!live.TryGetValue(key, out entries)) return;
        int frame = Time.frameCount;
        for (int i = entries.Count - 1; i >= 0; i--)
        {
            object[] entry = entries[i];
            if (entry[0] != null && !((Type)entry[0]).IsInstanceOfType(__instance) || entry[1] != null && !ReferenceEquals(entry[1], __instance)) continue;
            entries.RemoveAt(i);
            ((Action<int>)entry[2])(frame);
        }
        if (entries.Count == 0) live.Remove(key);
    }
