    public sealed class ReadPathException : Exception
    {
        public ReadPathException(string message) : base(message)
        {
        }
    }

    public sealed class Threw
    {
        public readonly string Type;

        public Threw(string type)
        {
            Type = type;
        }
    }

    private sealed class AbsentValue
    {
    }

    public sealed class RendererState
    {
        public RendererPart body;
        public RendererPart gun;
    }

    public sealed class RendererPart
    {
        public Renderer renderer;
        public Material material;
        public Color? tint;
    }

    public sealed class TakeIssue
    {
        public object Severity;
        public string ModName;
        public string BroName;
        public string Message;
        public int OccurrenceCount;
    }

    public static readonly object Absent = new AbsentValue();
    private const int FromRoot = 0;
    private const int FromThis = 1;
    private const int FromFindAll = 2;
    private const int FromArg = 3;
    private const string Unvalued = " (there was no value here at resolve, so the declared type was checked)";
    private const System.Reflection.BindingFlags MemberFlags = System.Reflection.BindingFlags.DeclaredOnly | System.Reflection.BindingFlags.Public
        | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static;
    private static readonly System.Globalization.CultureInfo Invariant = System.Globalization.CultureInfo.InvariantCulture;
    private static readonly Func<object, object> Missing = o => Absent;
    private static readonly Dictionary<Type, Dictionary<string, Func<object, object>>> compiled = new Dictionary<Type, Dictionary<string, Func<object, object>>>();
    private static readonly Dictionary<Type, Shape> shapes = new Dictionary<Type, Shape>();
    private static Type issueType;
    private static Func<object, object>[] issueGets;
    private static readonly Dictionary<Type, object> presetDefaults = new Dictionary<Type, object>();
    private static readonly Dictionary<string, List<Type>> typesByName = new Dictionary<string, List<Type>>();
    private static readonly HashSet<System.Reflection.Assembly> indexed = new HashSet<System.Reflection.Assembly>();
    private static readonly Dictionary<System.Reflection.Assembly, string> assemblyNames = new Dictionary<System.Reflection.Assembly, string>();
    private static readonly string[] PresetKinds = { "hero", "special", "melee", "passive", "customObject" };
    private const string HeldAudioSlot = "UnityInspector.HeldAudio.Resident";
    private static readonly string[] HeldAudioReads = { "get_isPlaying", "get_time", "get_timeSamples" };
    private static Dictionary<Type, UnityEngine.Object[]> batch;
    private static int mainThread;
    private static readonly Dictionary<Type, TrackedSet> tracked = new Dictionary<Type, TrackedSet>();

    public sealed class Reader
    {
        internal int Source;
        internal Func<object> Root;
        internal Type FindType;
        internal Segment[] Chain;
        internal int Start;

        public string Name { get; internal set; }
        public int Arg { get; internal set; }

        public object Read()
        {
            if (Source == FromThis || Source == FromArg) throw new ReadPathException("Declared read \"" + Name + "\" is of a call's instance or argument, which reads only through ReadOn");
            try
            {
                if (Source != FromFindAll) return Snapshot(Walk(Root(), Chain, Start));
                UnityEngine.Object[] live = Live(FindType);
                List<object> values = new List<object>(live.Length);
                foreach (UnityEngine.Object each in live) values.Add(Snapshot(Walk(each, Chain, 0)));
                return values;
            }
            catch (Exception ex)
            {
                return new Threw(Unwrap(ex).GetType().Name);
            }
        }

        public object ReadOn(object self)
        {
            try
            {
                return Snapshot(Walk(self, Chain, 0));
            }
            catch (Exception ex)
            {
                return new Threw(Unwrap(ex).GetType().Name);
            }
        }
    }

    internal sealed class Segment
    {
        public string Name;
        public string Member;
        public bool Call;
        public int Index;
        public bool Grid;
        public int Row;
        public int Column;
        public bool Keyed;
        public string Key;
        public string Tail;
        public string Slot;
        public Type SeenType;
        public Func<object, object> SeenGet;
    }

    internal sealed class Shape
    {
        public string[] Names;
        public Func<object, object>[] Gets;
    }

    private sealed class TrackedSet
    {
        public readonly List<UnityEngine.Object> Incoming = new List<UnityEngine.Object>();
        public readonly List<UnityEngine.Object> Known = new List<UnityEngine.Object>();
        public readonly List<int> Ids = new List<int>();
        public readonly HashSet<int> Seen = new HashSet<int>();
    }

    public static Reader Resolve(string name, string of, string path, string pick)
    {
        return Resolve(name, of, path, pick, null, null, false);
    }

    public static Reader Resolve(string name, string of, string path, string pick, Type thisType, System.Reflection.MethodBase eventMethod, bool after)
    {
        of = of ?? "";
        path = path ?? "";
        string at = null;
        try
        {
            bool findRoot = of.StartsWith("find:", StringComparison.Ordinal);
            bool all = false;
            if (!string.IsNullOrEmpty(pick))
            {
                if (!findRoot) throw Fail(name, of, path, "pick applies only to a find: root");
                if (pick == "all") all = true;
                else if (pick != "first") throw Fail(name, of, path, "pick must be first or all, not \"" + pick + "\"");
            }
            List<Segment> parsed = new List<Segment>();
            int pos = 0;
            while (path.Length > 0)
            {
                int first = pos;
                while (pos < path.Length && path[pos] != '.' && path[pos] != '[') pos++;
                int count = 0;
                if (pos > first)
                {
                    string part = path.Substring(first, pos - first);
                    Func<string, bool> digits = text => text.Length > 0 && text.All(c => c >= '0' && c <= '9');
                    int index = -1;
                    if (digits(part) && !int.TryParse(part, out index)) throw Fail(name, of, path, "index " + part + " is too large");
                    string[] halves = part.Split(',');
                    bool grid = halves.Length == 2 && digits(halves[0]) && digits(halves[1]);
                    int row = 0;
                    int column = 0;
                    if (grid && !int.TryParse(halves[0], out row)) throw Fail(name, of, path, "index " + halves[0] + " is too large");
                    if (grid && !int.TryParse(halves[1], out column)) throw Fail(name, of, path, "index " + halves[1] + " is too large");
                    int open = part.IndexOf('(');
                    bool call = open > 0 && part.IndexOf('(', open + 1) < 0 && part.IndexOf(')') == part.Length - 1;
                    if (call && open != part.Length - 2) throw Fail(name, of, path, "\"" + part + "\" passes arguments, which a method segment never takes: write " + part.Substring(0, open) + "()");
                    if (!call && part.IndexOfAny(new[] { '(', ')' }) >= 0 || !grid && part.IndexOfAny(new[] { ',', ']' }) >= 0)
                    {
                        throw Fail(name, of, path, "segment \"" + part + "\" must be a member, an index i or i,j, a method call Name() with no arguments or a key [\"key\"]");
                    }
                    parsed.Add(new Segment { Name = part, Member = call ? part.Substring(0, open) : part, Call = call, Index = index, Grid = grid, Row = row, Column = column, Slot = part });
                    count++;
                }
                while (pos < path.Length && path[pos] == '[')
                {
                    int open = pos;
                    bool suffix = pos + 1 < path.Length && path[pos + 1] == '*';
                    int quote = open + (suffix ? 2 : 1);
                    string key = null;
                    int end = -1;
                    if (quote < path.Length && path[quote] == '"')
                    {
                        System.Text.StringBuilder built = new System.Text.StringBuilder();
                        for (int i = quote + 1; i < path.Length; i++)
                        {
                            char c = path[i];
                            if (c == '"')
                            {
                                key = built.ToString();
                                end = i + 1;
                                break;
                            }
                            if (c < ' ') break;
                            if (c != '\\')
                            {
                                built.Append(c);
                                continue;
                            }
                            if (++i >= path.Length) break;
                            char escape = path[i];
                            ushort code;
                            if (escape == '"' || escape == '\\' || escape == '/') built.Append(escape);
                            else if (escape == 'b') built.Append('\b');
                            else if (escape == 'f') built.Append('\f');
                            else if (escape == 'n') built.Append('\n');
                            else if (escape == 'r') built.Append('\r');
                            else if (escape == 't') built.Append('\t');
                            else if (escape == 'u' && i + 4 < path.Length && ushort.TryParse(path.Substring(i + 1, 4), System.Globalization.NumberStyles.AllowHexSpecifier, Invariant, out code))
                            {
                                built.Append((char)code);
                                i += 4;
                            }
                            else break;
                        }
                    }
                    if (key == null || end >= path.Length || path[end] != ']')
                    {
                        throw Fail(name, of, path, "key at character " + (open + 1) + " must be [\"key\"] or [*\"tail\"], a JSON string in brackets");
                    }
                    pos = end + 1;
                    string text = path.Substring(open, pos - open);
                    if (suffix && key.Length == 0) throw Fail(name, of, path, "key " + text + " names no tail");
                    parsed.Add(new Segment { Name = text, Keyed = true, Key = suffix ? null : key, Tail = suffix ? key : null, Slot = suffix ? null : "[" + Quoted(key) + "]", Index = -1 });
                    count++;
                    if (pos < path.Length && path[pos] != '.' && path[pos] != '[') throw Fail(name, of, path, "key " + text + " must be followed by ., another [key] or the path's end");
                }
                if (count == 0) throw Fail(name, of, path, "the path has an empty segment");
                if (pos >= path.Length) break;
                pos++;
            }
            Segment[] chain = parsed.ToArray();
            int source = FromRoot;
            Func<object> root = null;
            Type findType = null;
            Type declared;
            int start = 0;
            int arg = -1;
            if (of.StartsWith("arg:", StringComparison.Ordinal) && of.Length > 4 && of.Substring(4).All(digit => digit >= '0' && digit <= '9'))
            {
                System.Reflection.ParameterInfo parameter = ArgParameter(name, of, path, eventMethod, after);
                source = FromArg;
                arg = parameter.Position;
                declared = parameter.ParameterType.IsByRef ? parameter.ParameterType.GetElementType() : parameter.ParameterType;
            }
            else if (of == "bro")
            {
                root = Bro;
                declared = typeof(TestVanDammeAnim);
            }
            else if (of == "renderer")
            {
                root = () =>
                {
                    TestVanDammeAnim bro = Bro() as TestVanDammeAnim;
                    if (bro == null) return null;
                    Func<Renderer, RendererPart> partOf = renderer =>
                    {
                        if (renderer == null) return null;
                        RendererPart made = new RendererPart();
                        made.renderer = renderer;
                        made.material = renderer.sharedMaterial;
                        if (made.material != null && made.material.HasProperty("_TintColor")) made.tint = made.material.GetColor("_TintColor");
                        return made;
                    };
                    RendererState state = new RendererState();
                    state.body = partOf(bro.Renderer);
                    state.gun = bro.gunSprite == null ? null : partOf(bro.gunSprite.meshRender);
                    return state;
                };
                declared = typeof(RendererState);
            }
            else if (of == "this")
            {
                if (thisType == null) throw Fail(name, of, path, "the this root needs the instance's type: resolve it with thisType");
                source = FromThis;
                declared = thisType;
            }
            else if (of == "issues")
            {
                System.Collections.IList issues = BroMakerIssues.Entries();
                if (issues == null) throw Fail(name, of, path, BroMakerIssues.Note);
                Action flush = BroMakerIssues.Flusher();
                Dictionary<object, int> baseline = System.AppDomain.CurrentDomain.GetData(BroMakerIssues.BaselineSlot) as Dictionary<object, int>;
                root = () =>
                {
                    if (flush != null) flush();
                    List<TakeIssue> taken = new List<TakeIssue>();
                    for (int i = 0; i < issues.Count; i++)
                    {
                        int before;
                        if (baseline == null || !baseline.TryGetValue(issues[i], out before)) before = 0;
                        TakeIssue issue = IssueOf(issues[i], before);
                        if (issue.OccurrenceCount > 0) taken.Add(issue);
                    }
                    return taken;
                };
                declared = typeof(System.Collections.IList);
            }
            else if (of.StartsWith("type:", StringComparison.Ordinal))
            {
                Type type = RootType(name, of, path);
                if (chain.Length == 0 || chain[0].Index >= 0 || chain[0].Grid || chain[0].Keyed) throw Fail(name, of, path, "a type: root needs a static field, property or method as the path's first segment");
                at = chain[0].Name;
                System.Reflection.MemberInfo member;
                if (chain[0].Call)
                {
                    bool absent;
                    string problem;
                    member = CallTarget(type, chain[0].Member, "", true, true, out absent, out problem);
                    if (member == null) throw Fail(name, of, path, problem);
                }
                else
                {
                    member = FindMember(type, chain[0].Name);
                    if (member == null) throw Fail(name, of, path, NotFound(type, chain[0].Name, MemberNames(type, true), ""));
                    if (!IsStatic(member)) throw Fail(name, of, path, type.Name + "." + member.Name + " is an instance member; a type: root reads statics");
                }
                Func<object, object> get = Prepare(name, of, path, type, member);
                root = () => get(null);
                declared = MemberType(member);
                start = 1;
            }
            else if (findRoot)
            {
                Type type = RootType(name, of, path);
                int hash = of.IndexOf('#');
                if (hash >= 0)
                {
                    if (all) throw Fail(name, of, path, "pick must be first on a find:<Type>#<id> root, which names one object, not \"all\"");
                    int id = int.Parse(of.Substring(hash + 1), Invariant);
                    UnityEngine.Object found = null;
                    foreach (UnityEngine.Object each in UnityEngine.Resources.FindObjectsOfTypeAll(type))
                    {
                        GameObject holder = each is Component ? ((Component)each).gameObject : each as GameObject;
                        // A prefab or other asset belongs to no scene, and a scene search never finds it
                        if (each == null || holder == null || !holder.scene.IsValid()) continue;
                        if (each.GetInstanceID() == id)
                        {
                            found = each;
                            break;
                        }
                        if (holder.GetInstanceID() == id && (found == null || each.GetInstanceID() < found.GetInstanceID())) found = each;
                    }
                    if (found == null) throw Fail(name, of, path, "no live " + type.Name + " answers to instance id " + id + ", as its own id or its GameObject's");
                    root = () => found != null ? found : null;
                }
                else
                {
                    findType = type;
                    if (all) source = FromFindAll;
                    else root = () => FirstLive(type);
                }
                declared = type;
            }
            else if (of == "presets")
            {
                Type manager = BroMakerType(name, of, path, "BroMakerLib.PresetManager");
                if (chain.Length < 2) throw Fail(name, of, path, "a presets path is kind.preset, then the preset's fields; the kinds are " + string.Join(", ", PresetKinds));
                string kind = chain[0].Name;
                if (Array.IndexOf(PresetKinds, kind) < 0) throw Fail(name, of, path, "no preset kind \"" + kind + "\"; the kinds are " + string.Join(", ", PresetKinds));
                string kindName = char.ToUpperInvariant(kind[0]) + kind.Substring(1);
                System.Reflection.BindingFlags flags = System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static;
                System.Reflection.MethodInfo getter = manager.GetMethod("Get" + kindName + "Preset", flags, null, new[] { typeof(string) }, null);
                if (getter == null) throw Fail(name, of, path, "BroMakerLib's PresetManager has no Get" + kindName + "Preset(string)");
                System.Reflection.Emit.DynamicMethod call = new System.Reflection.Emit.DynamicMethod("ReadPath_" + getter.Name, typeof(object), new[] { typeof(object) }, manager, true);
                System.Reflection.Emit.ILGenerator il = call.GetILGenerator();
                il.Emit(System.Reflection.Emit.OpCodes.Ldarg_0);
                il.Emit(System.Reflection.Emit.OpCodes.Castclass, typeof(string));
                il.Emit(System.Reflection.Emit.OpCodes.Call, getter);
                il.Emit(System.Reflection.Emit.OpCodes.Ret);
                Func<object, object> lookup = (Func<object, object>)call.CreateDelegate(typeof(Func<object, object>));
                string preset = chain[1].Name;
                Type presetType = lookup(preset) as Type;
                if (presetType == null)
                {
                    List<string> names = new List<string>();
                    try
                    {
                        object registry = kind == "hero" ? manager.GetProperty("heroesPreset", flags).GetValue(null, null)
                            : kind == "customObject" ? manager.GetProperty("customObjectsPreset", flags).GetValue(null, null)
                            : manager.GetMethod("GetAll" + kindName + "Presets", flags).Invoke(null, null);
                        foreach (object pair in (System.Collections.IEnumerable)registry) names.Add(((KeyValuePair<string, Type>)pair).Key);
                    }
                    catch (Exception)
                    {
                    }
                    throw Fail(name, of, path, "no " + kind + " preset named \"" + preset + "\"; closest: " + string.Join(", ", Closest(names, preset)));
                }
                start = 2;
                if (chain.Length == 2)
                {
                    declared = typeof(Type);
                    root = () => lookup(preset);
                }
                else
                {
                    if (kind == "hero" || kind == "customObject")
                    {
                        throw Fail(name, of, path, "a " + kind + " preset is a component type, so it has no fields to read here; read them on a live object through bro or find:");
                    }
                    try
                    {
                        PresetDefault(presetType);
                    }
                    catch (Exception ex)
                    {
                        throw Fail(name, of, path, "could not make the " + preset + " preset's default instance: " + Unwrap(ex).Message);
                    }
                    declared = presetType;
                    root = () =>
                    {
                        Type current = lookup(preset) as Type;
                        return current == null ? null : PresetDefault(current);
                    };
                }
            }
            else if (of.StartsWith("ability:", StringComparison.Ordinal))
            {
                string kind = of.Substring(8);
                string property = kind == "special" ? "SpecialAbility" : kind == "melee" ? "MeleeAbility" : kind == "passives" ? "Passives" : null;
                if (property == null) throw Fail(name, of, path, "unknown ability \"" + kind + "\"; the ability roots are ability:special, ability:melee and ability:passives");
                Type owner = BroMakerType(name, of, path, "BroMakerLib.CustomObjects.IAbilityOwner");
                System.Reflection.PropertyInfo getter = owner.GetProperty(property);
                if (getter == null) throw Fail(name, of, path, "BroMakerLib's IAbilityOwner has no " + property);
                Func<object, object> get = Prepare(name, of, path, owner, getter);
                Type seen = null;
                bool owns = false;
                root = () =>
                {
                    object bro = Bro();
                    if (bro == null) return null;
                    Type broType = bro.GetType();
                    if (!ReferenceEquals(broType, seen))
                    {
                        owns = owner.IsAssignableFrom(broType);
                        seen = broType;
                    }
                    return owns ? get(bro) : Absent;
                };
                declared = getter.PropertyType;
            }
            else
            {
                throw Fail(name, of, path, "unknown root \"" + of + "\"; the roots are bro, type:Type, find:Type, find:Type#id, issues, presets, ability:special, ability:melee, ability:passives, renderer, this and arg:<i>");
            }

            object value = null;
            if (source == FromFindAll) value = FirstLive(findType);
            else if (root != null)
            {
                try
                {
                    value = root();
                }
                catch (Exception)
                {
                }
            }
            bool unvalued = source == FromArg || source == FromThis;
            List<Type> candidates = new List<Type> { declared };
            HashSet<Type> universe = null;
            for (int i = start; i < chain.Length; i++)
            {
                Segment segment = chain[i];
                at = segment.Name;
                if (ReferenceEquals(value, Absent) || value is Threw || value is UnityEngine.Object && (UnityEngine.Object)value == null) value = null;
                Type type = value != null ? value.GetType() : declared;
                bool absent;
                string problem;
                if (value != null || !unvalued)
                {
                    declared = Check(segment, type, value, value == null ? Unvalued : "", true, out absent, out problem);
                    if (declared == null) throw Fail(name, of, path, problem);
                }
                else
                {
                    List<Type> found = new List<Type>();
                    List<Type> lacking = new List<Type>();
                    string first = null;
                    bool firstAbsent = false;
                    foreach (Type candidate in candidates)
                    {
                        Type next = Check(segment, candidate, null, Unvalued, true, out absent, out problem);
                        if (next != null)
                        {
                            if (!found.Contains(next)) found.Add(next);
                            continue;
                        }
                        if (first == null)
                        {
                            first = problem;
                            firstAbsent = absent;
                        }
                        if (absent && !candidate.IsSealed) lacking.Add(candidate);
                    }
                    string derivedProblem = null;
                    if (found.Count == 0 && lacking.Count > 0)
                    {
                        if (universe == null)
                        {
                            universe = new HashSet<Type>();
                            foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
                            {
                                if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
                                foreach (Type each in TypesOf(assembly)) universe.Add(each);
                            }
                            foreach (Type each in ScriptTypes()) universe.Add(each);
                        }
                        foreach (Type candidate in lacking)
                        {
                            foreach (Type derived in universe)
                            {
                                Type next;
                                try
                                {
                                    if (derived == candidate || derived.ContainsGenericParameters || !candidate.IsAssignableFrom(derived)) continue;
                                    bool declares = false;
                                    for (Type level = derived; level != null && !declares; level = candidate.IsInterface ? level.BaseType : null)
                                    {
                                        declares = segment.Call ? level.GetMember(segment.Member, System.Reflection.MemberTypes.Method, MemberFlags).Length > 0 : DeclaredMember(level, segment.Name) != null;
                                    }
                                    if (!declares) continue;
                                    next = Check(segment, derived, null, "", false, out absent, out problem);
                                }
                                catch (Exception)
                                {
                                    continue;
                                }
                                if (next != null && !found.Contains(next)) found.Add(next);
                                else if (next == null && derivedProblem == null) derivedProblem = problem;
                            }
                        }
                    }
                    if (found.Count == 0 && firstAbsent)
                    {
                        first = derivedProblem;
                        if (first == null)
                        {
                            Type shown = candidates[0];
                            Check(segment, shown, null, Unvalued + ", and no loaded type " + (shown.IsInterface ? "implementing" : "deriving from") + " it has one either", true, out absent, out first);
                        }
                    }
                    if (found.Count == 0) throw Fail(name, of, path, first);
                    candidates = found;
                    continue;
                }
                if (value == null) continue;
                Func<object, object> step;
                try
                {
                    step = Accessor(type, segment, true);
                }
                catch (Exception ex)
                {
                    throw Fail(name, of, path, "could not compile a reader of " + type.Name + "." + segment.Name + ": " + Unwrap(ex).Message);
                }
                try
                {
                    value = step(value);
                }
                catch (Exception)
                {
                    value = null;
                }
            }
            return new Reader { Name = name, Source = source, Root = root, FindType = findType, Chain = chain, Start = start, Arg = arg };
        }
        catch (ReadPathException)
        {
            throw;
        }
        catch (Exception ex)
        {
            Exception inner = Unwrap(ex);
            throw Fail(name, of, path, (at == null ? "" : "reading \"" + at + "\": ") + inner.GetType().Name + ": " + inner.Message);
        }
    }

    public static System.Reflection.MethodBase ResolveMethod(string typeDotMethod)
    {
        string text = typeDotMethod ?? "";
        string head = text;
        string[] wanted = null;
        int open = text.IndexOf('(');
        if (open >= 0)
        {
            if (!text.EndsWith(")", StringComparison.Ordinal)) throw new ReadPathException("Event method \"" + text + "\" must be Type.Method or Type.Method(P1,P2)");
            head = text.Substring(0, open);
            string list = text.Substring(open + 1, text.Length - open - 2).Trim();
            wanted = list.Length == 0 ? new string[0] : list.Split(',').Select(p => p.Trim()).ToArray();
        }
        int dot = head.LastIndexOf('.');
        if (dot <= 0 || dot == head.Length - 1) throw new ReadPathException("Event method \"" + text + "\" must be Type.Method or Type.Method(P1,P2)");
        string typeName = head.Substring(0, dot);
        string methodName = head.Substring(dot + 1);
        string error;
        Type type = FindType(typeName, out error);
        if (type == null) throw new ReadPathException("Event method \"" + text + "\": " + error);
        List<System.Reflection.MethodInfo> found = new List<System.Reflection.MethodInfo>();
        List<string> signatures = new List<string>();
        List<string> names = new List<string>();
        for (Type level = type; level != null; level = level.BaseType)
        {
            System.Reflection.MethodInfo[] methods;
            try
            {
                methods = level.GetMethods(MemberFlags);
            }
            catch (Exception)
            {
                continue;
            }
            foreach (System.Reflection.MethodInfo method in methods)
            {
                try
                {
                    names.Add(method.Name);
                    if (method.Name != methodName) continue;
                    string signature = Signature(method, true);
                    if (signatures.Contains(signature)) continue;
                    signatures.Add(signature);
                    found.Add(method);
                }
                catch (Exception)
                {
                }
            }
        }
        if (found.Count == 0)
        {
            throw new ReadPathException("Event method \"" + text + "\": " + type.Name + " has no method " + methodName + "; closest: "
                + string.Join(", ", Closest(names, methodName)));
        }
        List<string> overloads = new List<string>();
        foreach (System.Reflection.MethodInfo method in found) overloads.Add(typeName + "." + methodName + "(" + Signature(method, false) + ")");
        if (wanted != null)
        {
            found = found.Where(m =>
            {
                System.Reflection.ParameterInfo[] parameters = m.GetParameters();
                if (parameters.Length != wanted.Length) return false;
                for (int i = 0; i < parameters.Length; i++)
                {
                    Type parameterType = parameters[i].ParameterType;
                    if (wanted[i] != parameterType.Name && wanted[i] != Keyword(parameterType)) return false;
                }
                return true;
            }).ToList();
            if (found.Count == 0)
            {
                throw new ReadPathException("Event method \"" + text + "\" matches no overload; the overloads are " + string.Join(", ", overloads.ToArray()));
            }
        }
        if (found.Count > 1)
        {
            throw new ReadPathException("Event method \"" + text + "\" is ambiguous; name one overload: " + string.Join(", ", overloads.ToArray()));
        }
        System.Reflection.MethodInfo only = found[0];
        Type owner = only.DeclaringType;
        // Patching an open generic method ends the game natively
        // Mono compiles one body for every instantiation whose type arguments are all reference types
        string compiled = only.ContainsGenericParameters ? "whose code is compiled per instantiation of type parameters the name leaves open, so no patch sees the named form alone"
            : type.ContainsGenericParameters ? "named on " + GenericName(type) + " with its type parameters left open, which no instance is"
            : owner.IsGenericType && owner.GetGenericArguments().All(argument => !argument.IsValueType) ? "whose code is compiled once for every instantiation of " + GenericName(owner) + " with reference-type arguments, so no patch sees the named form alone"
            : null;
        if (compiled != null)
        {
            throw new ReadPathException("Event method \"" + text + "\" is " + owner + "." + only.Name + ", " + compiled
                + "; an event records a method of a non-generic type, or of a closed generic type with a value-type argument, named on that type or on a type deriving from it");
        }
        if (only.IsAbstract) throw new ReadPathException("Event method \"" + text + "\" is abstract, so it cannot be patched");
        bool bodyless;
        try
        {
            bodyless = only.GetMethodBody() == null;
        }
        catch (Exception)
        {
            bodyless = true;
        }
        if (bodyless) throw new ReadPathException("Event method \"" + text + "\" has no body, so it cannot be patched");
        return only;
    }

    public static Type EventType(string typeDotMethod, System.Reflection.MethodBase method)
    {
        string head = typeDotMethod.Split('(')[0];
        string error;
        Type named = FindType(head.Substring(0, head.LastIndexOf('.')), out error);
        return named == null || !method.DeclaringType.IsAssignableFrom(named) ? method.DeclaringType : named;
    }

    public static Type EventFilter(System.Reflection.MethodBase method, Type named)
    {
        return method.IsStatic || named == method.DeclaringType ? null : named;
    }

    public static object Snapshot(object raw)
    {
        return Snap(raw, true);
    }

    public static bool HoldsThrew(object snapshot)
    {
        if (snapshot is Threw) return true;
        List<object> each = snapshot as List<object>;
        return each != null && each.Any(item => item is Threw);
    }

    public static string Cell(object snapshot)
    {
        if (snapshot == null) return "";
        Threw threw = snapshot as Threw;
        if (threw != null) return "!" + threw.Type;
        if (ReferenceEquals(snapshot, Absent)) return "!absent";
        if (snapshot is bool) return (bool)snapshot ? "true" : "false";
        string number = Number(snapshot);
        if (number != null) return number;
        string text = snapshot is string || snapshot is char ? snapshot.ToString() : Json(snapshot);
        if (text.IndexOfAny(new[] { '\\', '\t', '\n', '\r' }) < 0) return text;
        return text.Replace("\\", "\\\\").Replace("\t", "\\t").Replace("\n", "\\n").Replace("\r", "\\r");
    }

    public static string Json(object snapshot)
    {
        System.Text.StringBuilder text = new System.Text.StringBuilder();
        WriteJson(text, snapshot);
        return text.ToString();
    }

    private static object Bro()
    {
        if (HeroController.players == null || HeroController.players.Length == 0) return null;
        Player slot = HeroController.players[0];
        if (slot == null || slot.character == null) return null;
        return slot.character;
    }

    private static object PresetDefault(Type preset)
    {
        object instance;
        if (presetDefaults.TryGetValue(preset, out instance)) return instance;
        instance = Activator.CreateInstance(preset, true);
        presetDefaults[preset] = instance;
        return instance;
    }

    private static Type BroMakerType(string name, string of, string path, string typeName)
    {
        System.Reflection.Assembly library = null;
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
            if (assembly.GetName().Name == "BroMakerLib") library = assembly;
        }
        if (library == null) throw Fail(name, of, path, "the " + of + " root reads BroMakerLib, which is not loaded");
        Type type = library.GetType(typeName, false);
        if (type == null) throw Fail(name, of, path, "the loaded BroMakerLib has no type " + typeName);
        return type;
    }

    public static Type RootType(string name, string of, string path)
    {
        string typeName = of.Substring(5);
        int hash = typeName.IndexOf('#');
        if (hash >= 0)
        {
            string id = typeName.Substring(hash + 1);
            int parsed;
            if (!of.StartsWith("find:", StringComparison.Ordinal)) throw Fail(name, of, path, "an instance id (#<id>) applies only to a find: root");
            if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^-?[0-9]+$") || !int.TryParse(id, System.Globalization.NumberStyles.AllowLeadingSign, Invariant, out parsed))
            {
                throw Fail(name, of, path, "the id after # must be a whole number from -2147483648 to 2147483647, got " + Quoted(id));
            }
            typeName = typeName.Substring(0, hash);
        }
        string error;
        Type type = FindType(typeName, out error);
        if (type == null) throw Fail(name, of, path, error);
        if (type.ContainsGenericParameters)
        {
            string generic = GenericName(type);
            throw Fail(name, of, path, generic + " is a generic type with no type arguments: name a closed one, " + generic + "["
                + string.Join(",", Enumerable.Repeat("<type argument>", type.GetGenericArguments().Length).ToArray()) + "], each argument a full type name from mscorlib or " + generic + "'s assembly");
        }
        if (of.StartsWith("find:", StringComparison.Ordinal) && !typeof(UnityEngine.Object).IsAssignableFrom(type)) throw Fail(name, of, path, type.FullName + " is not a UnityEngine.Object type, so it has no live objects to find");
        return type;
    }

    private static string GenericName(Type type)
    {
        Type definition = type.IsGenericType ? type.GetGenericTypeDefinition() : type;
        return definition.FullName ?? definition.Name;
    }

    private static Type FindType(string typeName, out string error)
    {
        error = null;
        List<Type> dynamicTypes = ScriptTypes();
        List<Type> matches = new List<Type>();
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
            Type exact = null;
            try
            {
                exact = assembly.GetType(typeName, false);
            }
            catch (Exception)
            {
            }
            if (exact != null && !matches.Contains(exact)) matches.Add(exact);
        }
        foreach (Type type in dynamicTypes)
        {
            if (type.FullName == typeName && !matches.Contains(type)) matches.Add(type);
        }
        if (matches.Count == 0) matches.AddRange(TypesNamed(typeName, dynamicTypes));
        if (matches.Count == 1) return matches[0];
        if (matches.Count == 0)
        {
            error = "no loaded type is named " + typeName;
            return null;
        }
        List<string> listed = new List<string>();
        foreach (Type match in matches) listed.Add(match.FullName + " in " + match.Assembly.GetName().Name);
        error = typeName + " names more than one type: " + string.Join(", ", listed.ToArray());
        return null;
    }

    private static List<Type> ScriptTypes()
    {
        List<Type> dynamicTypes = new List<Type>();
        IEnumerable<System.Reflection.Assembly> scripts = null;
        try
        {
            System.Reflection.MethodInfo latest = null;
            System.Reflection.MethodInfo loaded = null;
            const System.Reflection.BindingFlags flags = System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
            foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
                Type compiler = assembly.GetType("Unity_Inspector_Mod.ScriptCompiler", false);
                Type manager = assembly.GetType("Unity_Inspector_Mod.ScriptManager", false);
                if (compiler != null) latest = compiler.GetMethod("LatestEvalTypes", flags, null, Type.EmptyTypes, null);
                if (manager != null) loaded = manager.GetMethod("LoadedScriptAssemblies", flags, null, new[] { typeof(string) }, null);
            }
            if (latest != null && loaded != null)
            {
                scripts = (IEnumerable<System.Reflection.Assembly>)loaded.Invoke(null, new object[] { null });
                Stack<Type> pending = new Stack<Type>(((Type[])latest.Invoke(null, null)).Where(type => type != null));
                while (pending.Count > 0)
                {
                    Type type = pending.Pop();
                    dynamicTypes.Add(type);
                    foreach (Type nested in type.GetNestedTypes(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic)) pending.Push(nested);
                }
            }
        }
        catch (Exception)
        {
            dynamicTypes.Clear();
            scripts = null;
        }
        if (scripts == null) scripts = AppDomain.CurrentDomain.GetAssemblies().Where(assembly => assembly is System.Reflection.Emit.AssemblyBuilder);
        foreach (System.Reflection.Assembly assembly in scripts) dynamicTypes.AddRange(TypesOf(assembly));
        return dynamicTypes;
    }

    private static List<Type> TypesNamed(string name, List<Type> dynamicTypes)
    {
        foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (assembly is System.Reflection.Emit.AssemblyBuilder || !indexed.Add(assembly)) continue;
            foreach (Type type in TypesOf(assembly))
            {
                List<Type> sameName;
                if (!typesByName.TryGetValue(type.Name, out sameName))
                {
                    sameName = new List<Type>();
                    typesByName[type.Name] = sameName;
                }
                sameName.Add(type);
            }
        }
        List<Type> matches = new List<Type>();
        List<Type> named;
        if (typesByName.TryGetValue(name, out named)) matches.AddRange(named);
        foreach (Type type in dynamicTypes)
        {
            if (type.Name == name && !matches.Contains(type)) matches.Add(type);
        }
        return matches;
    }

    // An iterator's MoveNext lives on a nested <X>c__IteratorN or <X>d__N, a lambda is <X>m__N or <X>b__N, possibly on a nested display class
    public static string CallerFrame(System.Reflection.MethodBase method)
    {
        Type type = method.DeclaringType;
        string source = GeneratedFrom(method.Name);
        while (type.DeclaringType != null && type.Name.StartsWith("<", StringComparison.Ordinal))
        {
            if (string.IsNullOrEmpty(source)) source = GeneratedFrom(type.Name);
            type = type.DeclaringType;
        }
        string name = string.IsNullOrEmpty(source) ? method.Name : source;
        name = name.Substring(name.LastIndexOf('>') + 1);
        return CallerType(type) + "." + name.Substring(name.LastIndexOf('.') + 1).Replace("<", "");
    }

    // A script's assembly is named per compile, so a script type goes by its full name alone
    private static string CallerType(Type type)
    {
        if (type.IsGenericType && !type.IsGenericTypeDefinition) type = type.GetGenericTypeDefinition();
        string name = type.Name;
        Type outer = type;
        while (outer.DeclaringType != null)
        {
            outer = outer.DeclaringType;
            name = outer.Name + "+" + name;
        }
        if (!string.IsNullOrEmpty(outer.Namespace)) name = outer.Namespace + "." + name;
        name = name.Replace("<", "").Replace(">", "");
        if (type.Assembly is System.Reflection.Emit.AssemblyBuilder) return name;
        string assembly;
        if (!assemblyNames.TryGetValue(type.Assembly, out assembly))
        {
            assembly = type.Assembly.GetName().Name;
            assemblyNames[type.Assembly] = assembly;
        }
        return assembly + ":" + name;
    }

    private static string GeneratedFrom(string name)
    {
        int close = name.IndexOf('>');
        return name.StartsWith("<", StringComparison.Ordinal) && close > 0 ? name.Substring(1, close - 1) : null;
    }

    public static void ResolveCaller(string frame)
    {
        string text = frame ?? "";
        int colon = text.IndexOf(':');
        string body = text.Substring(colon + 1);
        int dot = body.LastIndexOf('.');
        if (colon == 0 || dot <= 0 || dot == body.Length - 1) throw new ReadPathException("Caller \"" + text + "\" must be Assembly:Namespace.Type.Method, or Namespace.Type.Method for a type a script compiled");
        string typeName = body.Substring(0, dot);
        List<Type> dynamicTypes = ScriptTypes();
        List<Type> types = new List<Type>();
        if (colon > 0)
        {
            string assemblyName = text.Substring(0, colon);
            foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (assembly is System.Reflection.Emit.AssemblyBuilder || assembly.GetName().Name != assemblyName) continue;
                try
                {
                    Type found = assembly.GetType(typeName, false);
                    if (found != null) types.Add(found);
                }
                catch (Exception)
                {
                }
            }
        }
        else types.AddRange(dynamicTypes.Where(type => type.FullName == typeName));
        if (types.Count == 0)
        {
            string shortName = typeName.Substring(System.Math.Max(typeName.LastIndexOf('.'), typeName.LastIndexOf('+')) + 1);
            List<string> named = TypesNamed(shortName, dynamicTypes).Where(type => !type.Name.StartsWith("<", StringComparison.Ordinal)).Select(type => CallerType(type)).ToList();
            throw new ReadPathException("Caller \"" + text + "\": " + (colon > 0 ? "no loaded assembly named " + text.Substring(0, colon) + " has a type " : "no type a script compiled is named ") + typeName + "; "
                + (named.Count > 0 ? "types of that name: " + string.Join(", ", named.Distinct().ToArray())
                    : "closest types: " + string.Join(", ", Closest(typesByName.Keys.Concat(dynamicTypes.Select(type => type.Name)), shortName))));
        }
        List<string> frames = new List<string>();
        Stack<Type> pending = new Stack<Type>(types);
        while (pending.Count > 0)
        {
            Type type = pending.Pop();
            try
            {
                foreach (System.Reflection.MethodBase method in type.GetMethods(MemberFlags).Cast<System.Reflection.MethodBase>().Concat(type.GetConstructors(MemberFlags).Cast<System.Reflection.MethodBase>()))
                {
                    string name = CallerFrame(method);
                    if (name == text) return;
                    frames.Add(name);
                }
                foreach (Type nested in type.GetNestedTypes(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic))
                {
                    if (nested.Name.StartsWith("<", StringComparison.Ordinal)) pending.Push(nested);
                }
            }
            catch (Exception)
            {
            }
        }
        string closest = frames.Count > 0 ? "closest: " + string.Join(", ", Closest(frames, text)) : typeName + " declares no methods";
        throw new ReadPathException("Caller \"" + text + "\": " + typeName + " declares no method, coroutine or lambda the recorder names " + body.Substring(dot + 1) + "; " + closest);
    }

    private static IEnumerable<Type> TypesOf(System.Reflection.Assembly assembly)
    {
        Type[] types;
        try
        {
            types = assembly.GetTypes();
        }
        catch (System.Reflection.ReflectionTypeLoadException ex)
        {
            types = ex.Types;
        }
        catch (Exception)
        {
            return new Type[0];
        }
        return types.Where(type => type != null);
    }

    private static Func<object, object> Prepare(string name, string of, string path, Type type, System.Reflection.MemberInfo member)
    {
        string refusal = Refusal(member);
        if (refusal != null) throw Fail(name, of, path, refusal);
        try
        {
            return Compile(type, member);
        }
        catch (Exception ex)
        {
            throw Fail(name, of, path, "could not compile a reader of " + type.Name + "." + member.Name + ": " + Unwrap(ex).Message);
        }
    }

    private static string NotFound(Type type, string segment, IEnumerable<string> names, string note)
    {
        return type.Name + " has no field or property \"" + segment + "\"" + note + (names == null ? "" : "; closest: " + string.Join(", ", Closest(names, segment)));
    }

    private static Type Check(Segment segment, Type type, object value, string note, bool closest, out bool absent, out string problem)
    {
        absent = false;
        problem = null;
        if (segment.Keyed)
        {
            string keyType;
            Type entry = DictionaryValue(type, out keyType);
            if (entry == null && keyType == null) problem = "key " + segment.Name + " reads a dictionary, and " + Shown(type) + " is not one";
            else if (entry == null) problem = Shown(type) + " has " + keyType + " keys, and a key segment reads only string keys";
            else if (segment.Tail != null && value == null) problem = "key " + segment.Name + " finds its key in the dictionary when the read is declared, and there was none here";
            else if (segment.Tail != null)
            {
                System.Collections.IEnumerable held = value is System.Collections.IDictionary
                    ? ((System.Collections.IDictionary)value).Keys
                    : (System.Collections.IEnumerable)StringKeyed(type).GetProperty("Keys").GetValue(value, null);
                List<string> keys = new List<string>();
                foreach (object each in held)
                {
                    string text = each as string;
                    if (text != null) keys.Add(text);
                }
                string tail = segment.Tail.Replace('\\', '/');
                List<string> matches = keys.Where(key =>
                {
                    string whole = key.Replace('\\', '/');
                    return whole == tail || whole.Length > tail.Length && whole.EndsWith(tail, StringComparison.Ordinal) && (tail[0] == '/' || whole[whole.Length - tail.Length - 1] == '/');
                }).OrderBy(key => key, StringComparer.Ordinal).ToList();
                if (matches.Count == 0)
                {
                    string[] near = keys.Distinct().OrderBy(key =>
                    {
                        string whole = key.Replace('\\', '/');
                        return Distance(whole.Length > tail.Length ? whole.Substring(whole.Length - tail.Length) : whole, tail);
                    }).ThenBy(key => key, StringComparer.Ordinal).Take(5).Select(key => Quoted(key)).ToArray();
                    problem = "no key of " + Shown(type) + " ends with " + Quoted(segment.Tail) + (near.Length == 0 ? ", which holds no keys" : "; closest: " + string.Join(", ", near));
                }
                else if (matches.Count > 1)
                {
                    problem = matches.Count + " keys of " + Shown(type) + " end with " + Quoted(segment.Tail) + ", and a suffix key must match one: "
                        + string.Join(", ", matches.Take(5).Select(key => Quoted(key)).ToArray()) + (matches.Count > 5 ? " and " + (matches.Count - 5) + " more" : "");
                }
                else segment.Key = matches[0];
            }
            if (problem != null) return null;
            segment.Slot = "[" + Quoted(segment.Key) + "]";
            return entry;
        }
        if (segment.Grid)
        {
            if (type.IsArray && type.GetArrayRank() == 2) return type.GetElementType();
            problem = "segment \"" + segment.Name + "\" indexes a rank-2 array, and " + Shown(type) + " is " + (type.IsArray ? "a rank-" + type.GetArrayRank() + " array" : "not an array");
            return null;
        }
        if (segment.Index >= 0 && type.IsArray && type.GetArrayRank() > 1)
        {
            problem = "segment \"" + segment.Name + "\" indexes a list or a rank-1 array, and " + Shown(type) + " is a rank-" + type.GetArrayRank() + " array"
                + (type.GetArrayRank() == 2 ? ", which an i,j segment indexes" : "");
            return null;
        }
        if (segment.Index >= 0 && typeof(System.Collections.IList).IsAssignableFrom(type))
        {
            if (type.IsArray) return type.GetElementType();
            Type element = typeof(object);
            foreach (Type face in type.GetInterfaces())
            {
                if (face.IsGenericType && face.GetGenericTypeDefinition() == typeof(IList<>)) element = face.GetGenericArguments()[0];
            }
            return element;
        }
        if (segment.Call)
        {
            System.Reflection.MethodInfo method = CallTarget(type, segment.Member, note, false, closest, out absent, out problem);
            return method == null ? null : MemberType(method);
        }
        System.Reflection.MemberInfo member = FindMember(type, segment.Name);
        if (member == null)
        {
            absent = segment.Index < 0;
            problem = NotFound(type, segment.Name, closest ? MemberNames(type, false) : null, note);
            return null;
        }
        problem = Refusal(member);
        return problem == null ? MemberType(member) : null;
    }

    // Harmony writes __args back through by-ref arguments after each patch taking it, so the postfix never sees what the call wrote
    public static System.Reflection.ParameterInfo ArgParameter(string name, string of, string path, System.Reflection.MethodBase call, bool after)
    {
        if (call == null) throw Fail(name, of, path, "\"of\" cannot be " + of + " here: only an event's values read the call's arguments");
        System.Reflection.ParameterInfo[] parameters = call.GetParameters();
        string method = call.DeclaringType.Name + "." + call.Name + "(" + Signature(call, false) + ")";
        int index;
        if (!int.TryParse(of.Substring(4), out index) || index >= parameters.Length)
        {
            throw Fail(name, of, path, of + " is past the last argument of " + method + ", which takes " + (parameters.Length == 0 ? "none" : parameters.Length.ToString(Invariant)));
        }
        System.Reflection.ParameterInfo parameter = parameters[index];
        if (parameter.ParameterType.IsByRef && parameter.IsOut) throw Fail(name, of, path, of + " of " + method + " is an out argument, which an event value cannot read");
        if (parameter.ParameterType.IsByRef && after) throw Fail(name, of, path, of + " of " + method + " is by-ref, which an event value reads only before the call: set \"when\" to before");
        return parameter;
    }

    private static Type DictionaryValue(Type type, out string keyType)
    {
        keyType = null;
        List<Type> faces = new List<Type>(type.GetInterfaces());
        if (type.IsInterface) faces.Add(type);
        foreach (Type face in faces)
        {
            if (!face.IsGenericType || face.GetGenericTypeDefinition() != typeof(IDictionary<,>)) continue;
            Type[] pair = face.GetGenericArguments();
            if (pair[0] == typeof(string)) return pair[1];
            keyType = Shown(pair[0]);
        }
        if (keyType == null && typeof(System.Collections.IDictionary).IsAssignableFrom(type)) return typeof(object);
        return null;
    }

    private static Type StringKeyed(Type type)
    {
        List<Type> faces = new List<Type>(type.GetInterfaces());
        if (type.IsInterface) faces.Add(type);
        return faces.First(face => face.IsGenericType && face.GetGenericTypeDefinition() == typeof(IDictionary<,>) && face.GetGenericArguments()[0] == typeof(string));
    }

    private static string Shown(Type type)
    {
        if (type.IsArray) return Shown(type.GetElementType()) + "[" + new string(',', type.GetArrayRank() - 1) + "]";
        if (!type.IsGenericType) return Keyword(type);
        string bare = type.Name;
        int tick = bare.IndexOf('`');
        if (tick > 0) bare = bare.Substring(0, tick);
        return bare + "<" + string.Join(",", type.GetGenericArguments().Select(each => Shown(each)).ToArray()) + ">";
    }

    private static string Quoted(string text)
    {
        System.Text.StringBuilder built = new System.Text.StringBuilder();
        WriteString(built, text);
        return built.ToString();
    }

    private static object Walk(object value, Segment[] chain, int start)
    {
        try
        {
            for (int i = start; i < chain.Length; i++)
            {
                if (value == null || ReferenceEquals(value, Absent) || value is Threw) return value;
                if (value is UnityEngine.Object && (UnityEngine.Object)value == null) return null;
                Segment segment = chain[i];
                Type type = value.GetType();
                if (!ReferenceEquals(type, segment.SeenType))
                {
                    segment.SeenGet = Accessor(type, segment, false);
                    segment.SeenType = type;
                }
                value = segment.SeenGet(value);
            }
            return value;
        }
        catch (Exception ex)
        {
            return new Threw(Unwrap(ex).GetType().Name);
        }
    }

    private static Func<object, object> Accessor(Type type, Segment segment, bool strict)
    {
        Dictionary<string, Func<object, object>> members;
        if (!compiled.TryGetValue(type, out members))
        {
            members = new Dictionary<string, Func<object, object>>();
            compiled[type] = members;
        }
        Func<object, object> get;
        if (members.TryGetValue(segment.Slot, out get)) return get;
        try
        {
            if (segment.Keyed)
            {
                string keyType;
                if (DictionaryValue(type, out keyType) == null) get = Missing;
                else if (typeof(System.Collections.IDictionary).IsAssignableFrom(type))
                {
                    string key = segment.Key;
                    get = o => ((System.Collections.IDictionary)o)[key];
                }
                else
                {
                    string key = segment.Key;
                    Type face = StringKeyed(type);
                    Type entry = face.GetGenericArguments()[1];
                    System.Reflection.Emit.DynamicMethod method = new System.Reflection.Emit.DynamicMethod("ReadPath_Key", typeof(object), new[] { typeof(object), typeof(string) }, typeof(ReadPath), true);
                    System.Reflection.Emit.ILGenerator il = method.GetILGenerator();
                    il.DeclareLocal(entry);
                    System.Reflection.Emit.Label miss = il.DefineLabel();
                    il.Emit(System.Reflection.Emit.OpCodes.Ldarg_0);
                    il.Emit(System.Reflection.Emit.OpCodes.Castclass, face);
                    il.Emit(System.Reflection.Emit.OpCodes.Ldarg_1);
                    il.Emit(System.Reflection.Emit.OpCodes.Ldloca_S, (byte)0);
                    il.Emit(System.Reflection.Emit.OpCodes.Callvirt, face.GetMethod("TryGetValue"));
                    il.Emit(System.Reflection.Emit.OpCodes.Brfalse_S, miss);
                    il.Emit(System.Reflection.Emit.OpCodes.Ldloc_0);
                    if (entry.IsValueType) il.Emit(System.Reflection.Emit.OpCodes.Box, entry);
                    il.Emit(System.Reflection.Emit.OpCodes.Ret);
                    il.MarkLabel(miss);
                    il.Emit(System.Reflection.Emit.OpCodes.Ldnull);
                    il.Emit(System.Reflection.Emit.OpCodes.Ret);
                    Func<object, string, object> read = (Func<object, string, object>)method.CreateDelegate(typeof(Func<object, string, object>));
                    get = o => read(o, key);
                }
            }
            else if (segment.Grid)
            {
                int row = segment.Row;
                int column = segment.Column;
                if (type.IsArray && type.GetArrayRank() == 2) get = o => row < ((Array)o).GetLength(0) && column < ((Array)o).GetLength(1) ? ((Array)o).GetValue(row, column) : null;
                else get = Missing;
            }
            else if (segment.Index >= 0 && typeof(System.Collections.IList).IsAssignableFrom(type))
            {
                int index = segment.Index;
                get = o => index < ((System.Collections.IList)o).Count ? ((System.Collections.IList)o)[index] : null;
            }
            else if (segment.Call)
            {
                bool absent;
                string problem;
                System.Reflection.MethodInfo method = CallTarget(type, segment.Member, "", false, strict, out absent, out problem);
                if (method != null) get = Compile(type, method);
                else if (absent) get = Missing;
                else throw new ReadPathException(problem);
            }
            else
            {
                System.Reflection.MemberInfo member = FindMember(type, segment.Name);
                if (member == null) get = Missing;
                else
                {
                    string refusal = Refusal(member);
                    if (refusal != null) throw new ReadPathException(refusal);
                    get = Compile(type, member);
                }
            }
        }
        catch (Exception ex)
        {
            if (strict) throw;
            Threw failed = new Threw(Unwrap(ex).GetType().Name);
            get = o => failed;
        }
        members[segment.Slot] = get;
        return get;
    }

    private static Func<object, object> Compile(Type type, System.Reflection.MemberInfo member)
    {
        System.Reflection.FieldInfo field = member as System.Reflection.FieldInfo;
        System.Reflection.PropertyInfo property = member as System.Reflection.PropertyInfo;
        if (field != null && field.IsLiteral)
        {
            // A script's null const has no default recorded, and GetValue on it aborts the runtime
            object constant = (field.Attributes & System.Reflection.FieldAttributes.HasDefault) == 0 ? null : field.GetValue(null);
            return o => constant;
        }
        System.Reflection.MethodInfo call = member as System.Reflection.MethodInfo;
        System.Reflection.MethodInfo getter = call ?? (property == null ? null : property.GetGetMethod(true));
        bool isStatic = field != null ? field.IsStatic : getter.IsStatic;
        Type result = field != null ? field.FieldType : getter.ReturnType;
        Type owner = member.DeclaringType;
        Type host = owner.IsInterface || owner.IsArray ? typeof(ReadPath) : owner;
        System.Reflection.Emit.DynamicMethod method = new System.Reflection.Emit.DynamicMethod("ReadPath_" + member.Name, typeof(object), new[] { typeof(object) }, host, true);
        System.Reflection.Emit.ILGenerator il = method.GetILGenerator();
        if (!isStatic)
        {
            il.Emit(System.Reflection.Emit.OpCodes.Ldarg_0);
            if (type.IsValueType) il.Emit(System.Reflection.Emit.OpCodes.Unbox, type);
            else il.Emit(System.Reflection.Emit.OpCodes.Castclass, owner);
        }
        if (field != null) il.Emit(isStatic ? System.Reflection.Emit.OpCodes.Ldsfld : System.Reflection.Emit.OpCodes.Ldfld, field);
        else if (call != null && call.IsStatic) il.Emit(System.Reflection.Emit.OpCodes.Call, call);
        else if (call != null && type.IsValueType)
        {
            il.Emit(System.Reflection.Emit.OpCodes.Constrained, type);
            il.Emit(System.Reflection.Emit.OpCodes.Callvirt, call);
        }
        else if (call != null) il.Emit(System.Reflection.Emit.OpCodes.Callvirt, call);
        else il.Emit(isStatic || type.IsValueType ? System.Reflection.Emit.OpCodes.Call : System.Reflection.Emit.OpCodes.Callvirt, getter);
        if (result.IsValueType) il.Emit(System.Reflection.Emit.OpCodes.Box, result);
        il.Emit(System.Reflection.Emit.OpCodes.Ret);
        Func<object, object> native = (Func<object, object>)method.CreateDelegate(typeof(Func<object, object>));
        int held = getter != null && getter.DeclaringType == typeof(AudioSource) ? Array.IndexOf(HeldAudioReads, getter.Name) : -1;
        if (held < 0) return native;
        return o =>
        {
            object[] state = System.AppDomain.CurrentDomain.GetData(HeldAudioSlot) as object[];
            Func<object, object>[] readers = state != null && state.Length > 3 ? state[3] as Func<object, object>[] : null;
            return readers == null ? native(o) : readers[held](o);
        };
    }

    private static System.Reflection.MemberInfo FindMember(Type type, string name)
    {
        for (Type level = type; level != null; level = level.BaseType)
        {
            System.Reflection.MemberInfo found = DeclaredMember(level, name);
            if (found != null) return found;
        }
        if (!type.IsInterface) return null;
        foreach (Type face in type.GetInterfaces())
        {
            System.Reflection.MemberInfo found = DeclaredMember(face, name);
            if (found != null) return found;
        }
        return null;
    }

    private static System.Reflection.MemberInfo DeclaredMember(Type level, string name)
    {
        try
        {
            System.Reflection.FieldInfo field = level.GetField(name, MemberFlags);
            if (field != null) return field;
            System.Reflection.PropertyInfo property = level.GetProperty(name, MemberFlags);
            if (property != null && Readable(property)) return property;
        }
        catch (Exception)
        {
        }
        return null;
    }

    private static System.Reflection.MethodInfo CallTarget(Type type, string name, string note, bool statics, bool closest, out bool absent, out string problem)
    {
        List<Type> levels = new List<Type>();
        for (Type level = type; level != null; level = level.BaseType) levels.Add(level);
        if (type.IsInterface) levels.AddRange(type.GetInterfaces());
        List<System.Reflection.MethodInfo> bare = new List<System.Reflection.MethodInfo>();
        List<System.Reflection.MethodInfo> bases = new List<System.Reflection.MethodInfo>();
        List<string> overloads = new List<string>();
        bool generic = false;
        absent = true;
        foreach (Type level in levels)
        {
            System.Reflection.MethodInfo[] methods;
            try
            {
                methods = level.GetMethods(MemberFlags);
            }
            catch (Exception)
            {
                continue;
            }
            foreach (System.Reflection.MethodInfo method in methods)
            {
                if (method.Name != name) continue;
                absent = false;
                try
                {
                    string overload = name + "(" + Signature(method, false) + ")";
                    if (method.GetParameters().Length > 0)
                    {
                        if (!overloads.Contains(overload)) overloads.Add(overload);
                    }
                    else if (method.IsGenericMethodDefinition) generic = true;
                    else
                    {
                        System.Reflection.MethodInfo origin = method.GetBaseDefinition();
                        if (bases.Contains(origin) || method.IsPrivate && bare.Count > 0) continue;
                        bases.Add(origin);
                        bare.Add(method);
                    }
                }
                catch (Exception)
                {
                }
            }
        }
        string at = type.Name + "." + name;
        System.Reflection.MethodInfo found = bare.Count == 1 ? bare[0] : null;
        if (absent) problem = type.Name + " has no method \"" + name + "\"" + note;
        else if (bare.Count > 1) problem = at + "() is ambiguous: " + string.Join(" and ", bare.Select(m => m.DeclaringType.Name + "." + name + "()").ToArray()) + " both take no parameters, one hiding the other";
        else if (found == null) problem = generic ? at + "() is generic, and a method segment names no type arguments" : at + " takes parameters, and a method segment calls only a parameterless method: " + string.Join(", ", overloads.ToArray());
        else if (found.IsStatic && !statics) problem = at + "() is static; a method segment after the root calls an instance method";
        else if (!found.IsStatic && statics) problem = at + "() is an instance method; a type: root reads statics";
        else if (found.ReturnType == typeof(void)) problem = at + "() returns void, so it has no value to read";
        else if (found.IsSpecialName && name.StartsWith("get_", StringComparison.Ordinal)) problem = at + "() is the getter of the property " + name.Substring(4) + ": read " + name.Substring(4) + " instead";
        else problem = Refusal(found);
        if (problem == null || !closest) return problem == null ? found : null;
        List<string> names = new List<string>();
        foreach (Type level in levels)
        {
            System.Reflection.MethodInfo[] methods;
            try
            {
                methods = level.GetMethods(MemberFlags);
            }
            catch (Exception)
            {
                continue;
            }
            foreach (System.Reflection.MethodInfo method in methods)
            {
                try
                {
                    if (method.IsStatic != statics || method.IsSpecialName || method.IsGenericMethodDefinition || method.ReturnType == typeof(void) || method.GetParameters().Length > 0) continue;
                    names.Add(method.Name + "()");
                }
                catch (Exception)
                {
                }
            }
        }
        problem += "; closest: " + string.Join(", ", Closest(names, name + "()"));
        return null;
    }

    private static bool Readable(System.Reflection.PropertyInfo property)
    {
        try
        {
            return property.GetGetMethod(true) != null && property.GetIndexParameters().Length == 0;
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static string Refusal(System.Reflection.MemberInfo member)
    {
        Type result = MemberType(member);
        if (result.IsByRef) return member.DeclaringType.Name + "." + member.Name + " is by-ref, which cannot be read";
        if (result.IsPointer) return member.DeclaringType.Name + "." + member.Name + " is a pointer, which cannot be read";
        System.Reflection.MethodInfo call = member as System.Reflection.MethodInfo;
        if (call != null)
        {
            string shared = call.Name.StartsWith("Get", StringComparison.Ordinal) ? "GetShared" + call.Name.Substring(3) : "Shared" + call.Name;
            foreach (System.Reflection.MethodInfo other in call.DeclaringType.GetMethods(MemberFlags))
            {
                if (string.Equals(other.Name, shared, StringComparison.OrdinalIgnoreCase) && other.ReturnType == call.ReturnType && other.GetParameters().Length == 0)
                {
                    return "reading " + call.DeclaringType.Name + "." + call.Name + "() makes a copy of the " + call.ReturnType.Name + "; read " + other.Name + "() instead";
                }
            }
            return null;
        }
        System.Reflection.PropertyInfo property = member as System.Reflection.PropertyInfo;
        if (property == null || property.GetGetMethod() == null) return null;
        string twin = "shared" + char.ToUpperInvariant(property.Name[0]) + property.Name.Substring(1);
        foreach (System.Reflection.PropertyInfo other in property.DeclaringType.GetProperties())
        {
            if (string.Equals(other.Name, twin, StringComparison.OrdinalIgnoreCase) && other.PropertyType == property.PropertyType)
            {
                return "reading " + property.DeclaringType.Name + "." + property.Name + " makes a copy of the " + property.PropertyType.Name + "; read " + other.Name + " instead";
            }
        }
        return null;
    }

    private static bool IsStatic(System.Reflection.MemberInfo member)
    {
        System.Reflection.FieldInfo field = member as System.Reflection.FieldInfo;
        if (field != null) return field.IsStatic;
        System.Reflection.MethodInfo getter = ((System.Reflection.PropertyInfo)member).GetGetMethod(true);
        return getter != null && getter.IsStatic;
    }

    private static Type MemberType(System.Reflection.MemberInfo member)
    {
        System.Reflection.FieldInfo field = member as System.Reflection.FieldInfo;
        System.Reflection.MethodInfo method = member as System.Reflection.MethodInfo;
        Type type = field != null ? field.FieldType : method != null ? method.ReturnType : ((System.Reflection.PropertyInfo)member).PropertyType;
        return Nullable.GetUnderlyingType(type) ?? type;
    }

    private static List<string> MemberNames(Type type, bool staticOnly)
    {
        List<string> names = new List<string>();
        List<Type> levels = new List<Type>();
        for (Type level = type; level != null; level = level.BaseType) levels.Add(level);
        if (type.IsInterface) levels.AddRange(type.GetInterfaces());
        foreach (Type level in levels)
        {
            System.Reflection.MemberInfo[] members;
            try
            {
                members = level.GetMembers(MemberFlags);
            }
            catch (Exception)
            {
                continue;
            }
            foreach (System.Reflection.MemberInfo member in members)
            {
                try
                {
                    System.Reflection.PropertyInfo property = member as System.Reflection.PropertyInfo;
                    if (!(member is System.Reflection.FieldInfo) && (property == null || !Readable(property))) continue;
                    if (staticOnly && !IsStatic(member)) continue;
                    names.Add(member.Name);
                }
                catch (Exception)
                {
                }
            }
        }
        return names;
    }

    private static string[] Closest(IEnumerable<string> names, string target)
    {
        string lowered = target.ToLowerInvariant();
        List<string> unique = names.Where(n => !string.IsNullOrEmpty(n) && n.IndexOf('<') < 0).Distinct().ToList();
        return unique.Select(n => new KeyValuePair<string, int>(n, Distance(n, lowered)))
            .OrderBy(p => p.Key.ToLowerInvariant().StartsWith(lowered, StringComparison.Ordinal) ? 0 : p.Value)
            .ThenBy(p => p.Value)
            .ThenBy(p => p.Key, StringComparer.Ordinal)
            .Take(5)
            .Select(p => p.Key)
            .ToArray();
    }

    private static int Distance(string a, string b)
    {
        a = a.ToLowerInvariant();
        b = b.ToLowerInvariant();
        int[] previous = new int[b.Length + 1];
        int[] current = new int[b.Length + 1];
        for (int j = 0; j <= b.Length; j++) previous[j] = j;
        for (int i = 1; i <= a.Length; i++)
        {
            current[0] = i;
            for (int j = 1; j <= b.Length; j++)
            {
                int cost = a[i - 1] == b[j - 1] ? 0 : 1;
                current[j] = System.Math.Min(System.Math.Min(previous[j] + 1, current[j - 1] + 1), previous[j - 1] + cost);
            }
            int[] swap = previous;
            previous = current;
            current = swap;
        }
        return previous[b.Length];
    }

    private static string Signature(System.Reflection.MethodBase method, bool full)
    {
        System.Reflection.ParameterInfo[] parameters = method.GetParameters();
        string[] types = new string[parameters.Length];
        for (int i = 0; i < parameters.Length; i++) types[i] = full ? parameters[i].ParameterType.FullName ?? parameters[i].ParameterType.Name : Keyword(parameters[i].ParameterType);
        return string.Join(full ? ", " : ",", types);
    }

    private static string Keyword(Type type)
    {
        if (type.IsByRef) return Keyword(type.GetElementType()) + "&";
        if (type.IsArray) return Keyword(type.GetElementType()) + "[" + new string(',', type.GetArrayRank() - 1) + "]";
        if (type == typeof(int)) return "int";
        if (type == typeof(float)) return "float";
        if (type == typeof(double)) return "double";
        if (type == typeof(bool)) return "bool";
        if (type == typeof(string)) return "string";
        if (type == typeof(object)) return "object";
        if (type == typeof(long)) return "long";
        if (type == typeof(short)) return "short";
        if (type == typeof(byte)) return "byte";
        if (type == typeof(char)) return "char";
        if (type == typeof(uint)) return "uint";
        if (type == typeof(ulong)) return "ulong";
        if (type == typeof(ushort)) return "ushort";
        if (type == typeof(sbyte)) return "sbyte";
        if (type == typeof(decimal)) return "decimal";
        return type.Name;
    }

    public static object[] ReadAll(Reader[] readers)
    {
        bool outer = batch == null;
        if (outer) batch = new Dictionary<Type, UnityEngine.Object[]>();
        try
        {
            object[] values = new object[readers.Length];
            for (int i = 0; i < readers.Length; i++) values[i] = readers[i].Read();
            return values;
        }
        finally
        {
            if (outer) batch = null;
        }
    }

    public static void Track(Type type)
    {
        TrackedSet set = new TrackedSet();
        tracked[type] = set;
        mainThread = System.Threading.Thread.CurrentThread.ManagedThreadId;
        UnityEngine.SceneManagement.SceneManager.sceneLoaded -= Refill;
        UnityEngine.SceneManagement.SceneManager.sceneLoaded += Refill;
        foreach (UnityEngine.Object each in UnityEngine.Resources.FindObjectsOfTypeAll(type)) Admit(set, each);
    }

    public static void Untrack()
    {
        UnityEngine.SceneManagement.SceneManager.sceneLoaded -= Refill;
        tracked.Clear();
    }

    private static void Refill(UnityEngine.SceneManagement.Scene scene, UnityEngine.SceneManagement.LoadSceneMode mode)
    {
        foreach (KeyValuePair<Type, TrackedSet> each in tracked)
        {
            foreach (UnityEngine.Object found in UnityEngine.Resources.FindObjectsOfTypeAll(each.Key)) Admit(each.Value, found);
        }
    }

    // A scene load constructs its objects on a loading thread, and reading one before the load completes races its build
    public static void Constructed(object __instance)
    {
        if (System.Threading.Thread.CurrentThread.ManagedThreadId != mainThread) return;
        foreach (KeyValuePair<Type, TrackedSet> each in tracked)
        {
            if (each.Key.IsInstanceOfType(__instance)) each.Value.Incoming.Add((UnityEngine.Object)__instance);
        }
    }

    private static void Admit(TrackedSet set, UnityEngine.Object each)
    {
        Component component = each as Component;
        // A prefab asset belongs to no scene, and a scene search never finds it
        if (component == null || !component.gameObject.scene.IsValid()) return;
        int id = each.GetInstanceID();
        if (!set.Seen.Add(id)) return;
        set.Known.Add(each);
        set.Ids.Add(id);
    }

    private static object FirstLive(Type type)
    {
        UnityEngine.Object[] live = Live(type);
        return live.Length == 0 ? null : live[0];
    }

    private static UnityEngine.Object[] Live(Type type)
    {
        UnityEngine.Object[] live;
        if (batch != null && batch.TryGetValue(type, out live)) return live;
        if (typeof(Mook).IsAssignableFrom(type))
        {
            List<UnityEngine.Object> found = new List<UnityEngine.Object>();
            HashSet<int> seen = new HashSet<int>();
            // Map.units misses recalled bros and holds no projectiles: read it only for Mook types
            if (Map.units != null)
            {
                foreach (Unit unit in Map.units)
                {
                    if (unit != null && type.IsInstanceOfType(unit) && unit.gameObject.activeInHierarchy && seen.Add(unit.GetInstanceID())) found.Add(unit);
                }
            }
            live = found.ToArray();
        }
        else
        {
            TrackedSet set;
            if (!tracked.TryGetValue(type, out set)) live = UnityEngine.Object.FindObjectsOfType(type);
            else
            {
                foreach (UnityEngine.Object each in set.Incoming) Admit(set, each);
                set.Incoming.Clear();
                List<UnityEngine.Object> found = new List<UnityEngine.Object>(set.Known.Count);
                int kept = 0;
                for (int i = 0; i < set.Known.Count; i++)
                {
                    UnityEngine.Object each = set.Known[i];
                    if (each == null)
                    {
                        set.Seen.Remove(set.Ids[i]);
                        continue;
                    }
                    set.Known[kept] = each;
                    set.Ids[kept] = set.Ids[i];
                    kept++;
                    if (((Component)each).gameObject.activeInHierarchy) found.Add(each);
                }
                set.Known.RemoveRange(kept, set.Known.Count - kept);
                set.Ids.RemoveRange(kept, set.Ids.Count - kept);
                live = found.ToArray();
            }
        }
        Array.Sort<UnityEngine.Object>(live, (a, b) => a.GetInstanceID().CompareTo(b.GetInstanceID()));
        if (batch != null) batch[type] = live;
        return live;
    }

    private static Exception Unwrap(Exception ex)
    {
        while (ex is System.Reflection.TargetInvocationException && ex.InnerException != null) ex = ex.InnerException;
        return ex;
    }

    private static ReadPathException Fail(string name, string of, string path, string detail)
    {
        return new ReadPathException("Declared read \"" + name + "\" (of " + of + ", path \"" + path + "\"): " + detail);
    }

    private static object Snap(object raw, bool top)
    {
        if (raw == null || raw is string || raw is bool || raw is Threw || ReferenceEquals(raw, Absent)) return raw;
        Type type = raw.GetType();
        if (type.IsPrimitive || raw is decimal) return raw;
        if (type.IsEnum) return raw.ToString();
        if (raw is UnityEngine.Object)
        {
            UnityEngine.Object unity = (UnityEngine.Object)raw;
            return unity == null ? null : type.Name + "#" + unity.GetInstanceID().ToString(Invariant);
        }
        if (raw is Type) return ((Type)raw).FullName;
        // Its fields hold the game instance's own mod folder and config paths
        UnityModManagerNet.UnityModManager.ModEntry mod = raw as UnityModManagerNet.UnityModManager.ModEntry;
        if (mod != null) return "ModEntry:" + (mod.Info == null ? "" : mod.Info.Id);
        if (type.FullName == "BroMakerLib.Loggers.IssueEntry") raw = IssueOf(raw, 0);
        if (raw is TakeIssue)
        {
            TakeIssue taken = (TakeIssue)raw;
            Dictionary<string, object> issue = new Dictionary<string, object>();
            issue["severity"] = Convert.ToString(taken.Severity, Invariant).ToLowerInvariant();
            issue["mod"] = string.IsNullOrEmpty(taken.ModName) ? null : taken.ModName;
            issue["bro"] = string.IsNullOrEmpty(taken.BroName) ? null : taken.BroName;
            issue["message"] = taken.Message;
            issue["count"] = taken.OccurrenceCount;
            return issue;
        }
        if (!top) return type.Name;
        System.Collections.IDictionary dictionary = raw as System.Collections.IDictionary;
        if (dictionary != null)
        {
            Dictionary<string, object> entries = new Dictionary<string, object>();
            foreach (System.Collections.DictionaryEntry entry in dictionary) entries[Convert.ToString(entry.Key, Invariant)] = Snap(entry.Value, false);
            return entries;
        }
        System.Collections.IEnumerable sequence = raw as System.Collections.IEnumerable;
        if (sequence != null)
        {
            List<object> items = new List<object>();
            foreach (object item in sequence) items.Add(Snap(item, false));
            return items;
        }
        Shape shape;
        if (!shapes.TryGetValue(type, out shape))
        {
            List<string> names = new List<string>();
            List<Func<object, object>> gets = new List<Func<object, object>>();
            foreach (System.Reflection.FieldInfo field in type.GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance))
            {
                try
                {
                    if (field.FieldType.IsPointer) continue;
                    gets.Add(Compile(type, field));
                    names.Add(field.Name);
                }
                catch (Exception)
                {
                }
            }
            shape = new Shape { Names = names.ToArray(), Gets = gets.ToArray() };
            shapes[type] = shape;
        }
        Dictionary<string, object> fields = new Dictionary<string, object>();
        for (int i = 0; i < shape.Names.Length; i++) fields[shape.Names[i]] = Snap(shape.Gets[i](raw), false);
        return fields;
    }

    private static TakeIssue IssueOf(object entry, int before)
    {
        Type type = entry.GetType();
        if (!ReferenceEquals(type, issueType))
        {
            issueGets = new[] { "Severity", "ModName", "BroName", "Message", "OccurrenceCount" }.Select(name => Compile(type, type.GetProperty(name))).ToArray();
            issueType = type;
        }
        TakeIssue issue = new TakeIssue();
        issue.OccurrenceCount = (int)issueGets[4](entry) - before;
        issue.Severity = issueGets[0](entry);
        issue.ModName = issueGets[1](entry) as string;
        issue.BroName = issueGets[2](entry) as string;
        issue.Message = issueGets[3](entry) as string;
        return issue;
    }

    private static string Number(object value)
    {
        if (value is float)
        {
            float single = (float)value;
            if (float.IsNaN(single)) return "NaN";
            if (float.IsInfinity(single)) return single > 0 ? "Infinity" : "-Infinity";
            return single.ToString("R", Invariant);
        }
        if (value is double)
        {
            double wide = (double)value;
            if (double.IsNaN(wide)) return "NaN";
            if (double.IsInfinity(wide)) return wide > 0 ? "Infinity" : "-Infinity";
            return wide.ToString("R", Invariant);
        }
        if (value is int || value is long || value is short || value is sbyte || value is byte || value is ushort || value is uint || value is ulong || value is decimal)
        {
            return ((IFormattable)value).ToString(null, Invariant);
        }
        if (value is IntPtr || value is UIntPtr) return value.ToString();
        return null;
    }

    private static void WriteJson(System.Text.StringBuilder text, object value)
    {
        if (value == null)
        {
            text.Append("null");
            return;
        }
        if (value is bool)
        {
            text.Append((bool)value ? "true" : "false");
            return;
        }
        Threw threw = value as Threw;
        if (threw != null)
        {
            WriteString(text, "!" + threw.Type);
            return;
        }
        if (ReferenceEquals(value, Absent))
        {
            WriteString(text, "!absent");
            return;
        }
        string number = Number(value);
        if (number != null)
        {
            if (number == "NaN" || number == "Infinity" || number == "-Infinity") WriteString(text, number);
            else text.Append(number);
            return;
        }
        if (value is string || value is char)
        {
            WriteString(text, value.ToString());
            return;
        }
        Dictionary<string, object> entries = value as Dictionary<string, object>;
        if (entries != null)
        {
            text.Append('{');
            bool rest = false;
            foreach (KeyValuePair<string, object> entry in entries)
            {
                if (rest) text.Append(',');
                rest = true;
                WriteString(text, entry.Key);
                text.Append(':');
                WriteJson(text, entry.Value);
            }
            text.Append('}');
            return;
        }
        List<object> items = value as List<object>;
        if (items != null)
        {
            text.Append('[');
            for (int i = 0; i < items.Count; i++)
            {
                if (i > 0) text.Append(',');
                WriteJson(text, items[i]);
            }
            text.Append(']');
            return;
        }
        WriteJson(text, Snap(value, false));
    }

    private static void WriteString(System.Text.StringBuilder text, string value)
    {
        text.Append('"');
        foreach (char c in value)
        {
            if (c == '"') text.Append("\\\"");
            else if (c == '\\') text.Append("\\\\");
            else if (c == '\n') text.Append("\\n");
            else if (c == '\r') text.Append("\\r");
            else if (c == '\t') text.Append("\\t");
            else if (c == '\b') text.Append("\\b");
            else if (c == '\f') text.Append("\\f");
            else if (c < ' ') text.Append("\\u").Append(((int)c).ToString("x4", Invariant));
            else text.Append(c);
        }
        text.Append('"');
    }
