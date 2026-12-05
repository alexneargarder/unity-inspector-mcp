    public sealed class Part
    {
        public string Key;
        public string Op;
        public object Value;
        public ReadPath.Reader Reader;
        public ReadPath.Reader Right;
    }

    private static readonly object Uncomparable = new object();

    public static readonly Dictionary<string, object[][]> Named = new Dictionary<string, object[][]>
    {
        {
            "ready", new object[][]
            {
                new object[] { "health", "bro", "health", ">", 0 },
                new object[] { "enabled", "bro", "enabled", "==", true },
                new object[] { "trigger", "bro", "beingControlledByTriggerAction", "==", false },
                new object[] { "cutscene", "type:CutsceneController", "InCutscene", "==", false },
                new object[] { "holdStill", "type:CutsceneController", "holdPlayersStill", "==", false },
                new object[] { "paused", "type:PauseController", "Paused", "==", false },
                new object[] { "delayInput", "type:PauseController", "DelayInput", "==", false },
                new object[] { "blocked", "type:InputReader", "IsBlocked", "==", false },
                new object[] { "invulnerable", "bro", "Invulnerable", "==", false },
                new object[] { "bubbleHidden", "bro", "playerBubble.IsHidden", "==", true },
            }
        },
        {
            "rest", new object[][]
            {
                new object[] { "standingStill", "bro", "IsStandingStill", "==", true },
            }
        },
    };

    public sealed class EventLeaf
    {
        public string Method;
        public string On;
        internal ReadPath.Reader Target;
        internal Func<string, object, object> Watch;
        internal Func<int> FirstFrame;
        internal Action Release;
    }

    public sealed class Condition
    {
        internal readonly List<Part> Parts = new List<Part>();
        internal readonly List<EventLeaf> Events = new List<EventLeaf>();
        private int evaluated = -1;
        private bool holds;

        public Dictionary<string, object> Values { get; private set; }

        public void Begin()
        {
            Release();
            evaluated = -1;
            foreach (EventLeaf leaf in Events)
            {
                leaf.FirstFrame = null;
                object target = null;
                if (leaf.Target != null)
                {
                    try
                    {
                        target = leaf.Target.Root();
                    }
                    catch (Exception)
                    {
                        target = null;
                    }
                    // Watch with no instance counts every instance's calls
                    if (target == null || target is UnityEngine.Object && (UnityEngine.Object)target == null) continue;
                }
                object arm;
                try
                {
                    arm = leaf.Watch(leaf.Method, target);
                }
                catch (ReadPath.ReadPathException ex)
                {
                    throw new ArgumentException(ex.Message);
                }
                leaf.FirstFrame = (Func<int>)Delegate.CreateDelegate(typeof(Func<int>), arm, arm.GetType().GetProperty("FirstFrame").GetGetMethod());
                leaf.Release = (Action)Delegate.CreateDelegate(typeof(Action), arm, "Release");
            }
        }

        public bool Evaluate()
        {
            if (evaluated == Time.frameCount) return holds;
            evaluated = Time.frameCount;
            bool all = true;
            Dictionary<string, object> values = new Dictionary<string, object>();
            foreach (Part part in Parts)
            {
                object read = part.Reader.Read();
                values[part.Key] = read;
                string op = part.Op;
                object wanted = part.Value;
                bool failed = false;
                if (part.Right != null)
                {
                    wanted = part.Right.Read();
                    values[part.Right.Name] = wanted;
                    failed = wanted is ReadPath.Threw || ReferenceEquals(wanted, ReadPath.Absent);
                    if (IsNumber(wanted)) wanted = Convert.ToDouble(wanted, System.Globalization.CultureInfo.InvariantCulture);
                    else if (wanted != null && !(wanted is bool) && !(wanted is string)) wanted = Uncomparable;
                }
                bool met;
                if (failed || read is ReadPath.Threw || ReferenceEquals(read, ReadPath.Absent)) met = false;
                else if (wanted == null) met = op == "==" ? read == null : op == "!=" && read != null;
                else if (read == null) met = op == "!=";
                else if (ReferenceEquals(wanted, Uncomparable)) met = false;
                else if (wanted is double)
                {
                    met = false;
                    if (IsNumber(read))
                    {
                        double have = Convert.ToDouble(read, System.Globalization.CultureInfo.InvariantCulture);
                        // A float read widens with float error, so the other side is narrowed to float as the tools print it
                        // The script compiler folds a (float) cast between doubles away, so the narrowing goes through Convert.ToSingle
                        double want = read is float ? Convert.ToSingle((double)wanted) : (double)wanted;
                        if (op == "==") met = have == want;
                        else if (op == "!=") met = have != want;
                        else if (op == "<") met = have < want;
                        else if (op == "<=") met = have <= want;
                        else if (op == ">") met = have > want;
                        else if (op == ">=") met = have >= want;
                    }
                }
                else if (wanted is bool) met = read is bool && (op == "==" ? (bool)read == (bool)wanted : op == "!=" && (bool)read != (bool)wanted);
                else
                {
                    string text = read as string;
                    met = text != null && (op == "==" ? string.Equals(text, (string)wanted, StringComparison.Ordinal)
                        : op == "!=" && !string.Equals(text, (string)wanted, StringComparison.Ordinal));
                }
                if (!met) all = false;
            }
            foreach (EventLeaf leaf in Events)
            {
                int first = leaf.FirstFrame == null ? -1 : leaf.FirstFrame();
                values["value"] = first;
                if (first < 0) all = false;
            }
            Values = values;
            holds = all;
            return holds;
        }

        public void Release()
        {
            foreach (EventLeaf leaf in Events)
            {
                if (leaf.Release != null) leaf.Release();
                leaf.Release = null;
            }
        }
    }

    public class ConditionWatcher : MonoBehaviour
    {
        public Condition Condition;
        private int evaluated = -1;
        private string verdict;

        // Evaluated when first read in a frame: the server reads it in lockstep's end-of-frame hold, after every Update and LateUpdate
        public string Verdict
        {
            get
            {
                if (evaluated != Time.frameCount) Evaluate();
                return verdict;
            }
        }

        public void Evaluate()
        {
            evaluated = Time.frameCount;
            Dictionary<string, object> state = new Dictionary<string, object>();
            bool holds = Condition.Evaluate();
            state["frame"] = evaluated;
            state["holds"] = holds;
            state["values"] = Condition.Values;
            verdict = ReadPath.Json(state);
        }

        private void OnDestroy()
        {
            if (Condition != null) Condition.Release();
        }
    }

    public static ConditionWatcher Arm(string condition, string objectName, List<GameObject> tracked)
    {
        Condition compiled = Compile(condition);
        compiled.Begin();
        GameObject host = new GameObject(objectName);
        host.tag = "Unpausable";
        UnityEngine.Object.DontDestroyOnLoad(host);
        tracked.Add(host);
        ConditionWatcher watcher = host.AddComponent<ConditionWatcher>();
        watcher.Condition = compiled;
        watcher.Evaluate();
        return watcher;
    }

    public static Condition Compile(string conditionJson)
    {
        Newtonsoft.Json.Linq.JToken given = Newtonsoft.Json.Linq.JToken.Parse(conditionJson);
        Condition condition = new Condition();
        if (given.Type == Newtonsoft.Json.Linq.JTokenType.Array)
        {
            Newtonsoft.Json.Linq.JArray list = (Newtonsoft.Json.Linq.JArray)given;
            if (list.Count == 0) throw new ArgumentException("a condition list must hold at least one name or leaf");
            for (int i = 0; i < list.Count; i++)
            {
                Newtonsoft.Json.Linq.JToken element = list[i];
                string where = "element " + (i + 1);
                if (element.Type == Newtonsoft.Json.Linq.JTokenType.String) AddNamed(condition, (string)element, (string)element + ".");
                else if (element.Type != Newtonsoft.Json.Linq.JTokenType.Object) throw new ArgumentException("a condition list's " + where + " must be a name or a leaf");
                else if (((Newtonsoft.Json.Linq.JObject)element)["event"] != null) throw new ArgumentException("a condition list's " + where + " is an event condition, which a list cannot hold");
                else AddLeaf(condition, (Newtonsoft.Json.Linq.JObject)element, (i + 1).ToString(System.Globalization.CultureInfo.InvariantCulture));
            }
        }
        else if (given.Type == Newtonsoft.Json.Linq.JTokenType.String) AddNamed(condition, (string)given, "");
        else if (given.Type != Newtonsoft.Json.Linq.JTokenType.Object) throw new ArgumentException("a condition must be a name, a leaf, an event or a list");
        else if (((Newtonsoft.Json.Linq.JObject)given)["event"] != null)
        {
            EventLeaf leaf = new EventLeaf();
            leaf.Method = (string)given["event"];
            leaf.On = (string)given["on"];
            // A source holds EventHook only when its condition has an event leaf, so it is found by name
            Type outer = typeof(Conditions).DeclaringType;
            Type hook = outer != null ? outer.GetNestedType("EventHook") : typeof(Conditions).Assembly.GetType(typeof(Conditions).Namespace == null ? "EventHook" : typeof(Conditions).Namespace + ".EventHook");
            if (hook == null) throw new ArgumentException("an event condition arms through the EventHook include, which this source lacks");
            leaf.Watch = (Func<string, object, object>)Delegate.CreateDelegate(typeof(Func<string, object, object>), hook.GetMethod("Watch"));
            try
            {
                ReadPath.ResolveMethod(leaf.Method);
                if (leaf.On != null) leaf.Target = ReadPath.Resolve("on", leaf.On, "", null);
            }
            catch (ReadPath.ReadPathException ex)
            {
                throw new ArgumentException(ex.Message);
            }
            condition.Events.Add(leaf);
        }
        else AddLeaf(condition, (Newtonsoft.Json.Linq.JObject)given, "value");
        return condition;
    }

    private static void AddNamed(Condition condition, string name, string prefix)
    {
        object[][] rows;
        if (!Named.TryGetValue(name, out rows))
        {
            List<string> names = new List<string>(Named.Keys);
            throw new ArgumentException("no condition is named \"" + name + "\"; the named conditions are " + string.Join(", ", names.ToArray()));
        }
        foreach (object[] row in rows)
        {
            condition.Parts.Add(MakePart(prefix + (string)row[0], (string)row[1], (string)row[2], null, (string)row[3], row[4]));
        }
    }

    private static void AddLeaf(Condition condition, Newtonsoft.Json.Linq.JObject fields, string key)
    {
        Newtonsoft.Json.Linq.JToken literal = fields["value"];
        Newtonsoft.Json.Linq.JObject member = literal as Newtonsoft.Json.Linq.JObject;
        object value;
        if (member != null) value = null;
        else if (literal == null || literal.Type == Newtonsoft.Json.Linq.JTokenType.Null) value = null;
        else if (literal.Type == Newtonsoft.Json.Linq.JTokenType.Integer || literal.Type == Newtonsoft.Json.Linq.JTokenType.Float) value = (double)literal;
        else if (literal.Type == Newtonsoft.Json.Linq.JTokenType.Boolean) value = (bool)literal;
        else value = (string)literal;
        Part part = MakePart(key, (string)fields["of"], (string)fields["path"], (string)fields["pick"], (string)fields["op"], value);
        if (member != null)
        {
            try
            {
                part.Right = ReadPath.Resolve(key + ":right", (string)member["of"], (string)member["path"], (string)member["pick"]);
            }
            catch (ReadPath.ReadPathException ex)
            {
                throw new ArgumentException(ex.Message);
            }
        }
        condition.Parts.Add(part);
    }

    private static Part MakePart(string key, string of, string path, string pick, string op, object value)
    {
        Part part = new Part();
        part.Key = key;
        part.Op = op;
        part.Value = IsNumber(value) ? (object)Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture) : value;
        try
        {
            part.Reader = ReadPath.Resolve(key, of, path, pick);
        }
        catch (ReadPath.ReadPathException ex)
        {
            throw new ArgumentException(ex.Message);
        }
        return part;
    }

    private static bool IsNumber(object value)
    {
        return value is sbyte || value is byte || value is short || value is ushort || value is int || value is uint
            || value is long || value is ulong || value is float || value is double || value is decimal;
    }
