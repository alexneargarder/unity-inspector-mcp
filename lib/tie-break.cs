    // Two steps of the crop texture's depth where it is 24-bit unorm, 5.96e-5 over the cameras' 0.3-1000 range: equal-depth cutout effects closer than one step tie
    private const float TieStep = 1.2e-4f;
    // Depth Cutout With ColouredImage blends at texel alpha x 2 x _TintColor alpha while writing depth, so below this tint alpha every texel it draws blends
    private const float SeeThroughTint = 0.5f;

    // Opaque-queue renderers at one depth draw in an order that follows the game's history
    public static void Move(List<KeyValuePair<Transform, Vector3>> moved, IEnumerable<KeyValuePair<Renderer, int>> planned, IEnumerable<KeyValuePair<Renderer, Vector3>> scenery, Vector3 center, int width, int height)
    {
        Dictionary<Transform, int> shifts = new Dictionary<Transform, int>();
        List<Renderer> plan = planned.Where(e => e.Key != null && e.Key.enabled && e.Key.gameObject.activeInHierarchy && !SeeThrough(e.Key)).OrderBy(e => e.Value).Select(e => e.Key).ToList();
        int[] planRanks = Ranks(plan, (a, b) => a.bounds.min.z <= b.bounds.max.z && b.bounds.min.z <= a.bounds.max.z);
        for (int i = 0; i < plan.Count; i++)
        {
            int had;
            if (!shifts.TryGetValue(plan[i].transform, out had) || planRanks[i] > had) shifts[plan[i].transform] = planRanks[i];
        }
        // Flat renderers alive before the plan at one depth draw in an order that differs between takes
        int[] seenBy = new int[32];
        Camera[] cameras = Camera.allCameras.Where(c => c.targetTexture == null).ToArray();
        for (int c = 0; c < cameras.Length && c < 32; c++)
        {
            for (int layer = 0; layer < 32; layer++)
            {
                if ((cameras[c].cullingMask & (1 << layer)) != 0) seenBy[layer] |= 1 << c;
            }
        }
        float boxLeft = center.x - width * 0.5f, boxRight = center.x + width * 0.5f, boxBottom = center.y - height * 0.5f, boxTop = center.y + height * 0.5f;
        foreach (IGrouping<float, KeyValuePair<Renderer, Vector3>> level in scenery.Where(e =>
        {
            if (e.Key == null || !e.Key.enabled || !e.Key.gameObject.activeInHierarchy || seenBy[e.Key.gameObject.layer] == 0) return false;
            Bounds b = e.Key.bounds;
            return b.min.z == b.max.z && b.min.x < boxRight && b.max.x > boxLeft && b.min.y < boxTop && b.max.y > boxBottom && !SeeThrough(e.Key);
        }).GroupBy(e => e.Key.bounds.min.z))
        {
            List<Renderer> tied = level.OrderBy(e => e.Value.x).ThenBy(e => e.Value.y).ThenBy(e => e.Key.name, StringComparer.Ordinal).ThenBy(e => OpaqueOrder.SiblingPath(e.Key.transform), StringComparer.Ordinal).Select(e => e.Key).ToList();
            if (tied.Count < 2) continue;
            int[] ranks = Ranks(tied, (a, b) => (seenBy[a.gameObject.layer] & seenBy[b.gameObject.layer]) != 0);
            for (int i = 0; i < tied.Count; i++)
            {
                if (ranks[i] > 0) shifts[tied[i].transform] = -ranks[i];
            }
        }
        // A moved transform carries its children, so each moves only by what its nearest moved ancestor has not already given it
        Dictionary<Transform, int> given = new Dictionary<Transform, int>();
        foreach (KeyValuePair<Transform, int> shift in shifts.OrderBy(s =>
        {
            int depth = 0;
            for (Transform above = s.Key.parent; above != null; above = above.parent) depth++;
            return depth;
        }))
        {
            int inherited = 0;
            for (Transform up = shift.Key.parent; up != null; up = up.parent)
            {
                if (given.TryGetValue(up, out inherited)) break;
            }
            given[shift.Key] = shift.Value;
            if (shift.Value == inherited) continue;
            moved.Add(new KeyValuePair<Transform, Vector3>(shift.Key, shift.Key.localPosition));
            shift.Key.position -= new Vector3(0f, 0f, (shift.Value - inherited) * TieStep);
        }
    }

    // Opaque-queue renderers linked through overlaps with different run-time materials share one rank
    private static int[] Ranks(List<Renderer> drawn, Func<Renderer, Renderer, bool> related)
    {
        int n = drawn.Count;
        Bounds[] bounds = drawn.Select(r => r.bounds).ToArray();
        int[] root = new int[n];
        for (int i = 0; i < n; i++) root[i] = i;
        Func<int, int> find = x =>
        {
            while (root[x] != x) x = root[x];
            return x;
        };
        List<int[]> above = new List<int[]>();
        for (int i = 0; i < n; i++)
        {
            for (int k = 0; k < i; k++)
            {
                Bounds a = bounds[i], b = bounds[k];
                if (!(a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y) || !related(drawn[i], drawn[k])) continue;
                Material ma = drawn[i].sharedMaterial, mb = drawn[k].sharedMaterial;
                if (ma == null || mb == null || ma.renderQueue > 2500 || mb.renderQueue > 2500 || ma.GetInstanceID() >= 0 || mb.GetInstanceID() >= 0 || ma == mb)
                {
                    above.Add(new[] { i, k });
                    continue;
                }
                int ri = find(i), rk = find(k);
                if (ri != rk) root[Mathf.Max(ri, rk)] = Mathf.Min(ri, rk);
            }
        }
        // A group ranks where its first member comes, so every constraint points from an earlier group to a later one
        int[] ranks = new int[n];
        foreach (int[] edge in above.Select(p => new[] { Mathf.Min(find(p[0]), find(p[1])), Mathf.Max(find(p[0]), find(p[1])) }).Where(e => e[0] != e[1]).OrderBy(e => e[1]).ToList())
        {
            ranks[edge[1]] = Mathf.Max(ranks[edge[1]], ranks[edge[0]] + 1);
        }
        return Enumerable.Range(0, n).Select(i => ranks[find(i)]).ToArray();
    }

    // Setting a parented transform's world position rounds its local position
    public static void PutBack(List<KeyValuePair<Transform, Vector3>> moved)
    {
        foreach (KeyValuePair<Transform, Vector3> put in moved) put.Key.localPosition = put.Value;
    }

    // At equal depth a see-through renderer that writes depth shows one layer where it overlaps its own material
    private static bool SeeThrough(Renderer drawn)
    {
        Material[] materials = drawn.sharedMaterials;
        return materials.Length > 0 && materials.All(m => m != null && m.shader != null && m.shader.name == "Unlit/Depth Cutout With ColouredImage"
                                                         && m.HasProperty("_TintColor") && m.GetColor("_TintColor").a < SeeThroughTint);
    }
