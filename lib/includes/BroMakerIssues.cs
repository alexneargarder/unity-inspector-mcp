    public const string ModId = "BroMaker";
    public const string BaselineSlot = "UnityInspector.Issues.Baseline";
    public static string Note;
    public static bool Absent;

    private static System.Reflection.Assembly Library()
    {
        System.Reflection.Assembly library = null;
        foreach (System.Reflection.Assembly loaded in System.AppDomain.CurrentDomain.GetAssemblies())
        {
            if (loaded is System.Reflection.Emit.AssemblyBuilder) continue;
            if (loaded.GetName().Name == "BroMakerLib") library = loaded;
        }
        return library;
    }

    public static System.Collections.IList Entries()
    {
        Note = null;
        Absent = false;
        try
        {
            System.Reflection.Assembly library = Library();
            if (library == null)
            {
                Note = "BroMakerLib is not loaded";
                Absent = true;
                return null;
            }
            System.Type logger = library.GetType("BroMakerLib.Loggers.BMLogger");
            System.Reflection.MethodInfo getIssues = logger == null ? null
                : logger.GetMethod("GetIssues", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static, null, System.Type.EmptyTypes, null);
            if (getIssues == null)
            {
                Note = "this BroMakerLib has no BMLogger.GetIssues";
                Absent = true;
                return null;
            }
            System.Collections.IList issues = getIssues.Invoke(null, null) as System.Collections.IList;
            if (issues == null) Note = "BMLogger.GetIssues returned no list";
            return issues;
        }
        catch (System.Exception ex)
        {
            System.Exception cause = ex is System.Reflection.TargetInvocationException && ex.InnerException != null ? ex.InnerException : ex;
            Note = "BroMaker's Issues could not be read: " + cause.GetType().Name + ": " + cause.Message;
            return null;
        }
    }

    public static System.Action Flusher()
    {
        try
        {
            System.Reflection.Assembly library = Library();
            System.Type logger = library == null ? null : library.GetType("BroMakerLib.Loggers.BMLogger");
            System.Reflection.MethodInfo flush = logger == null ? null
                : logger.GetMethod("Flush", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static, null, System.Type.EmptyTypes, null);
            return flush == null ? null : (System.Action)System.Delegate.CreateDelegate(typeof(System.Action), flush);
        }
        catch (System.Exception)
        {
            return null;
        }
    }

    public static string TakeBaseline()
    {
        System.AppDomain.CurrentDomain.SetData(BaselineSlot, null);
        System.Collections.IList issues = Entries();
        if (issues == null) return Absent ? null : Note;
        try
        {
            System.Action flush = Flusher();
            if (flush != null) flush();
            System.Collections.Generic.Dictionary<object, int> counts = new System.Collections.Generic.Dictionary<object, int>();
            foreach (object entry in issues) counts[entry] = (int)entry.GetType().GetProperty("OccurrenceCount").GetValue(entry, null);
            System.AppDomain.CurrentDomain.SetData(BaselineSlot, counts);
            return null;
        }
        catch (System.Exception ex)
        {
            System.Exception cause = ex is System.Reflection.TargetInvocationException && ex.InnerException != null ? ex.InnerException : ex;
            return "BroMaker's Issues could not be counted at the run's start: " + cause.GetType().Name + ": " + cause.Message;
        }
    }

    public static int Frame()
    {
        return UnityEngine.Time.frameCount;
    }

    public static string Read(int since)
    {
        int frame = UnityEngine.Time.frameCount;
        System.Collections.IList issues = Entries();
        string note = Note;
        if (issues != null)
        {
            UnityModManagerNet.UnityModManager.ModEntry mod = UnityModManagerNet.UnityModManager.FindMod(ModId);
            if (mod == null) note = "BroMaker's mod entry is not loaded, so no queued Issue is ever committed";
            else if (!mod.Active) note = "BroMaker's mod is not active, so no queued Issue is ever committed";
        }
        // BMLogger.Flush commits queued Issues only from BroMaker's OnUpdate, which UMM runs only for an active mod
        if (issues != null && note == null && frame <= since) return "{\"pending\":true,\"frame\":" + frame + "}";

        System.Text.StringBuilder json = new System.Text.StringBuilder();
        json.Append("{\"frame\":").Append(frame).Append(",\"issues\":");
        if (issues == null)
        {
            json.Append("null");
        }
        else
        {
            try
            {
                System.Text.StringBuilder list = new System.Text.StringBuilder("[");
                for (int i = 0; i < issues.Count; i++)
                {
                    object entry = issues[i];
                    System.Type type = entry.GetType();
                    if (i > 0) list.Append(',');
                    list.Append("{\"severity\":");
                    AppendString(list, ("" + type.GetProperty("Severity").GetValue(entry, null)).ToLowerInvariant());
                    list.Append(",\"mod\":");
                    AppendString(list, NullIfEmpty(type.GetProperty("ModName").GetValue(entry, null) as string));
                    list.Append(",\"bro\":");
                    AppendString(list, NullIfEmpty(type.GetProperty("BroName").GetValue(entry, null) as string));
                    list.Append(",\"message\":");
                    AppendString(list, type.GetProperty("Message").GetValue(entry, null) as string);
                    list.Append(",\"count\":").Append((int)type.GetProperty("OccurrenceCount").GetValue(entry, null));
                    list.Append('}');
                }
                json.Append(list.ToString()).Append(']');
            }
            catch (System.Exception ex)
            {
                System.Exception cause = ex is System.Reflection.TargetInvocationException && ex.InnerException != null ? ex.InnerException : ex;
                json.Append("null");
                string failure = "BroMaker's Issues could not be read: " + cause.GetType().Name + ": " + cause.Message;
                note = note == null ? failure : note + "; " + failure;
            }
        }
        json.Append(",\"note\":");
        AppendString(json, note);
        if (Absent) json.Append(",\"absent\":true");
        json.Append('}');
        return json.ToString();
    }

    private static string NullIfEmpty(string value)
    {
        return string.IsNullOrEmpty(value) ? null : value;
    }

    private static void AppendString(System.Text.StringBuilder json, string value)
    {
        if (value == null)
        {
            json.Append("null");
            return;
        }
        json.Append('"');
        foreach (char c in value)
        {
            switch (c)
            {
                case '"': json.Append("\\\""); break;
                case '\\': json.Append("\\\\"); break;
                case '\n': json.Append("\\n"); break;
                case '\r': json.Append("\\r"); break;
                case '\t': json.Append("\\t"); break;
                case '\b': json.Append("\\b"); break;
                case '\f': json.Append("\\f"); break;
                default:
                    if (c < ' ') json.Append("\\u").Append(((int)c).ToString("x4"));
                    else json.Append(c);
                    break;
            }
        }
        json.Append('"');
    }
