    public const string ResidentSlot = "UnityInspector.OpaqueOrder.Resident";
    public const string DrawingSlot = "UnityInspector.OpaqueOrder.Drawing";
    public const string SourceHash = "@source-hash@";
    private static bool held;
    private static Func<bool> stepping;
    private static Func<bool> waiting;
    private static System.Reflection.FieldInfo generation;
    private static int heldGeneration;
    private static OpaqueOrder frameOrder;
    private static int frameOrderAt = -1;
    private static readonly List<Camera> rendering = new List<Camera>();
    private static int[] drawing;

    private readonly List<Renderer> opaque = new List<Renderer>();
    private readonly List<int> ownOrders = new List<int>();
    private readonly List<long> before = new List<long>();
    private readonly List<long> after = new List<long>();
    private readonly List<int> layers = new List<int>();
    private readonly List<Vector3> centers = new List<Vector3>();
    private readonly List<Vector3> positions = new List<Vector3>();
    private readonly List<int> ranked = new List<int>();
    private string[] names;
    private string[] paths;

    public OpaqueOrder()
    {
        foreach (Renderer r in UnityEngine.Object.FindObjectsOfType<Renderer>())
        {
            Material material = r.sharedMaterial;
            if (!r.enabled || !r.gameObject.activeInHierarchy || material == null || material.renderQueue > 2500) continue;
            int order = r.sortingOrder, id = material.GetInstanceID();
            opaque.Add(r);
            ownOrders.Add(order);
            // Unity sorts the opaque queue by sorting layer and order, queue, the view depth's float exponent, shader, then the low 12 bits of the material's instance id
            // Sorting layer values and orders are 16-bit, so each key packs whole into a long that orders as the keys do
            before.Add(((long)(SortingLayer.GetLayerValueFromID(r.sortingLayerID) + 32768) << 36) + ((long)(order + 32768) << 18) + material.renderQueue);
            // A run-time material's id falls with each one made, so its whole id draws a unit's run-time materials newest first, as the game does but for the 12-bit wrap
            after.Add(((long)material.shader.GetInstanceID() << 32) + ((long)(id < 0 ? id : id & 0xFFF) - int.MinValue));
            layers.Add(r.gameObject.layer);
            centers.Add(r.bounds.center);
            positions.Add(r.transform.position);
        }
        names = new string[opaque.Count];
        paths = new string[opaque.Count];
    }

    public void Rank(Camera cam)
    {
        Vector3 eye = cam.transform.position, ahead = cam.transform.forward;
        int mask = cam.cullingMask;
        float[] depths = new float[opaque.Count];
        int[] exponents = new int[opaque.Count];
        List<int> seen = new List<int>();
        for (int i = 0; i < opaque.Count; i++)
        {
            if ((mask & (1 << layers[i])) == 0 || opaque[i] == null) continue;
            depths[i] = Vector3.Dot(centers[i] - eye, ahead);
            exponents[i] = BitConverter.ToInt32(BitConverter.GetBytes(depths[i]), 0) >> 23;
            seen.Add(i);
        }
        seen.Sort((x, y) =>
        {
            int by = before[x].CompareTo(before[y]);
            if (by == 0) by = exponents[x].CompareTo(exponents[y]);
            if (by == 0) by = after[x].CompareTo(after[y]);
            if (by == 0) by = depths[y].CompareTo(depths[x]);
            if (by == 0) by = positions[x].x.CompareTo(positions[y].x);
            if (by == 0) by = positions[x].y.CompareTo(positions[y].y);
            if (by == 0) by = string.CompareOrdinal(Name(x), Name(y));
            return by != 0 ? by : string.CompareOrdinal(Path(x), Path(y));
        });
        for (int i = 0; i < seen.Count; i++) opaque[seen[i]].sortingOrder = i + 1;
        ranked.AddRange(seen);
    }

    private string Name(int i)
    {
        if (names[i] == null) names[i] = opaque[i].name;
        return names[i];
    }

    private string Path(int i)
    {
        if (paths[i] == null) paths[i] = SiblingPath(opaque[i].transform);
        return paths[i];
    }

    public void PutBack()
    {
        foreach (int i in ranked)
        {
            if (opaque[i] != null) opaque[i].sortingOrder = ownOrders[i];
        }
        ranked.Clear();
    }

    public static string SiblingPath(Transform t)
    {
        string path = "";
        for (Transform up = t; up != null; up = up.parent) path = up.GetSiblingIndex() + "/" + path;
        return path;
    }

    public static int[] Drawing()
    {
        return AppDomain.CurrentDomain.GetData(DrawingSlot) as int[];
    }

    public static void Hold(bool on)
    {
        object[] resident = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        Type residentType = resident == null ? null : (Type)resident[1];
        if (residentType != null && residentType != typeof(OpaqueOrder) && (string)resident[0] == SourceHash)
        {
            try { residentType.GetMethod("Hold").Invoke(null, new object[] { on }); }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException; }
            return;
        }
        if (residentType != typeof(OpaqueOrder))
        {
            if (!on && resident == null) return;
            if (resident != null)
            {
                try { residentType.GetMethod("Hold").Invoke(null, new object[] { false }); }
                catch (Exception) { }
                Camera.onPreCull -= (Camera.CameraCallback)resident[2];
                Camera.onPostRender -= (Camera.CameraCallback)resident[3];
            }
            Type lockstep = null;
            foreach (System.Reflection.Assembly loaded in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (loaded is System.Reflection.Emit.AssemblyBuilder) continue;
                Type found = loaded.GetType("Unity_Inspector_Mod.Lockstep");
                if (found != null) lockstep = found;
            }
            System.Reflection.BindingFlags members = System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static;
            System.Reflection.PropertyInfo steps = lockstep == null ? null : lockstep.GetProperty("Stepping", members);
            System.Reflection.PropertyInfo waits = lockstep == null ? null : lockstep.GetProperty("Held", members);
            if (steps == null || waits == null) throw new Exception("the Unity Inspector Mod has no Lockstep.Stepping and Lockstep.Held, which a held run's draw order follows");
            stepping = (Func<bool>)Delegate.CreateDelegate(typeof(Func<bool>), steps.GetGetMethod());
            waiting = (Func<bool>)Delegate.CreateDelegate(typeof(Func<bool>), waits.GetGetMethod());
            generation = lockstep.GetField("generation", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);
            if (generation != null && generation.FieldType != typeof(int)) generation = null;
            drawing = Drawing();
            if (drawing == null)
            {
                drawing = new int[1];
                AppDomain.CurrentDomain.SetData(DrawingSlot, drawing);
            }
            Camera.CameraCallback before = BeforeCull;
            Camera.CameraCallback after = AfterRender;
            Camera.onPreCull += before;
            Camera.onPostRender += after;
            AppDomain.CurrentDomain.SetData(ResidentSlot, new object[] { SourceHash, typeof(OpaqueOrder), before, after });
        }
        held = false;
        if (frameOrder != null && rendering.Count > 0) frameOrder.PutBack();
        rendering.Clear();
        frameOrder = null;
        frameOrderAt = -1;
        if (!on) return;
        heldGeneration = generation == null ? 0 : (int)generation.GetValue(null);
        held = true;
    }

    private static void BeforeCull(Camera cam)
    {
        if (!held || drawing[0] != 0 || !stepping() || (generation != null && (int)generation.GetValue(null) != heldGeneration)) return;
        if (frameOrder == null || frameOrderAt != Time.frameCount || (rendering.Count == 0 && waiting()))
        {
            if (frameOrder != null && rendering.Count > 0) frameOrder.PutBack();
            rendering.Clear();
            frameOrder = new OpaqueOrder();
            frameOrderAt = Time.frameCount;
        }
        frameOrder.Rank(cam);
        rendering.Add(cam);
    }

    private static void AfterRender(Camera cam)
    {
        // Mono's List.LastIndexOf throws on an empty list
        int at = rendering.Count - 1;
        while (at >= 0 && rendering[at] != cam) at--;
        if (at < 0) return;
        rendering.RemoveRange(at, rendering.Count - at);
        frameOrder.PutBack();
        if (rendering.Count > 0) frameOrder.Rank(rendering[rendering.Count - 1]);
    }
