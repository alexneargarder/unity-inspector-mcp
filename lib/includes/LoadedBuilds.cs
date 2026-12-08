    public class Built
    {
        public string Kind;
        public string Folder;
        public string Path;
        public string Location;
        public string Via;
        public string Name;
        public string Mvid;
        public string Sha256;
        public string Error;
    }

    private static readonly bool Windows = System.IO.Path.DirectorySeparatorChar == '\\';
    private static readonly StringComparison PathComparison = Windows ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
    private static readonly string[] Kinds = { "Mods", "BroMaker_Storage" };

    public static string Read()
    {
        string umm = Slashed(System.IO.Path.GetDirectoryName(UnityModManagerNet.UnityModManager.modsPath.TrimEnd('/', '\\')));
        List<Built> builds = new List<Built>();
        using (System.Security.Cryptography.SHA256Managed sha = new System.Security.Cryptography.SHA256Managed())
        {
            foreach (System.Reflection.Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
                string location;
                try { location = assembly.Location; }
                catch (NotSupportedException) { continue; }
                if (string.IsNullOrEmpty(location)) continue;

                string relative = Relative(umm, Slashed(location));
                if (relative == null) continue;
                string kind = null;
                foreach (string candidate in Kinds)
                {
                    if (relative.StartsWith(candidate + "/", PathComparison)) kind = candidate;
                }
                if (kind == null) continue;

                Built built = new Built();
                built.Kind = kind;
                built.Location = relative;
                built.Name = assembly.GetName().Name;
                built.Mvid = MvidOf(assembly);
                string fileName = System.IO.Path.GetFileName(location);
                string source = null;
                if (fileName.EndsWith(".cache", StringComparison.OrdinalIgnoreCase))
                {
                    string stem = fileName.Substring(0, fileName.Length - 6);
                    int dot = stem.LastIndexOf('.');
                    bool numbered = dot > 4 && dot < stem.Length - 1 && stem.Substring(0, dot).EndsWith(".dll", StringComparison.OrdinalIgnoreCase);
                    for (int i = dot + 1; numbered && i < stem.Length; i++) numbered = stem[i] >= '0' && stem[i] <= '9';
                    if (numbered) source = stem.Substring(0, dot);
                }
                built.Via = source == null ? "direct" : "cache";
                string sourceRelative = relative.Substring(0, relative.Length - fileName.Length) + (source ?? fileName);
                SplitFolder(sourceRelative.Substring(kind.Length + 1), built);
                try
                {
                    byte[] hash = sha.ComputeHash(System.IO.File.ReadAllBytes(System.IO.Path.Combine(System.IO.Path.GetDirectoryName(location), source ?? fileName)));
                    StringBuilder hex = new StringBuilder(64);
                    foreach (byte b in hash) hex.Append(b.ToString("x2"));
                    built.Sha256 = hex.ToString();
                }
                catch (Exception e)
                {
                    built.Error = e.Message;
                }
                builds.Add(built);
            }
        }

        List<UnityModManagerNet.UnityModManager.ModEntry> entries = new List<UnityModManagerNet.UnityModManager.ModEntry>(UnityModManagerNet.UnityModManager.modEntries);
        entries.Sort((a, b) => string.CompareOrdinal(a.Info.Id, b.Info.Id));
        foreach (UnityModManagerNet.UnityModManager.ModEntry entry in entries)
        {
            if (entry.Assembly == null || !string.IsNullOrEmpty(entry.Assembly.Location)) continue;
            Built built = new Built();
            built.Kind = "Mods";
            built.Via = "bytes";
            built.Name = entry.Assembly.GetName().Name;
            built.Mvid = MvidOf(entry.Assembly);
            string entryPath = EntryPath(umm, entry);
            if (entryPath.StartsWith("Mods/", PathComparison)) SplitFolder(entryPath.Substring(5) + "/" + entry.Info.AssemblyName, built);
            else built.Path = entry.Info.AssemblyName;
            builds.Add(built);
        }
        builds.Sort((a, b) =>
        {
            int order = string.CompareOrdinal(a.Kind, b.Kind);
            if (order == 0) order = string.CompareOrdinal(a.Folder, b.Folder);
            if (order == 0) order = string.CompareOrdinal(a.Path, b.Path);
            if (order == 0) order = string.CompareOrdinal(a.Via, b.Via);
            if (order == 0) order = string.CompareOrdinal(a.Location, b.Location);
            if (order == 0) order = string.CompareOrdinal(a.Name, b.Name);
            if (order == 0) order = string.CompareOrdinal(a.Mvid, b.Mvid);
            return order;
        });

        StringBuilder json = new StringBuilder();
        json.Append("{\"platform\": ").Append(Quote(UnityEngine.Application.platform.ToString())).Append(", \"umm\": ").Append(Quote(umm)).Append(", \"assemblies\": [");
        for (int i = 0; i < builds.Count; i++)
        {
            Built built = builds[i];
            if (i > 0) json.Append(", ");
            json.Append("{\"kind\": ").Append(Quote(built.Kind))
                .Append(", \"folder\": ").Append(Quote(built.Folder))
                .Append(", \"path\": ").Append(Quote(built.Path))
                .Append(", \"location\": ").Append(Quote(built.Location))
                .Append(", \"via\": ").Append(Quote(built.Via))
                .Append(", \"name\": ").Append(Quote(built.Name))
                .Append(", \"mvid\": ").Append(Quote(built.Mvid))
                .Append(", \"sha256\": ").Append(Quote(built.Sha256))
                .Append(", \"error\": ").Append(Quote(built.Error)).Append("}");
        }
        json.Append("], \"modEntries\": [");
        for (int i = 0; i < entries.Count; i++)
        {
            UnityModManagerNet.UnityModManager.ModEntry entry = entries[i];
            string entryPath = EntryPath(umm, entry);
            string folder = null;
            if (entryPath.StartsWith("Mods/", PathComparison))
            {
                string underMods = entryPath.Substring(5);
                int slash = underMods.IndexOf('/');
                folder = slash < 0 ? underMods : underMods.Substring(0, slash);
            }
            if (i > 0) json.Append(", ");
            json.Append("{\"id\": ").Append(Quote(entry.Info.Id))
                .Append(", \"folder\": ").Append(Quote(folder))
                .Append(", \"path\": ").Append(Quote(entryPath))
                .Append(", \"assemblyName\": ").Append(Quote(entry.Info.AssemblyName))
                .Append(", \"enabled\": ").Append(entry.Enabled ? "true" : "false")
                .Append(", \"active\": ").Append(entry.Active ? "true" : "false")
                .Append(", \"error\": ").Append(entry.ErrorOnLoading ? "true" : "false")
                .Append(", \"assembly\": ");
            if (entry.Assembly == null) json.Append("null");
            else
            {
                string location = entry.Assembly.Location;
                json.Append("{\"name\": ").Append(Quote(entry.Assembly.GetName().Name))
                    .Append(", \"mvid\": ").Append(Quote(MvidOf(entry.Assembly)))
                    .Append(", \"location\": ").Append(Quote(string.IsNullOrEmpty(location) ? "" : Relative(umm, Slashed(location)) ?? Slashed(location))).Append("}");
            }
            json.Append("}");
        }
        json.Append("]}");
        return json.ToString();
    }

    private static string Slashed(string path)
    {
        return Windows ? path.Replace('\\', '/') : path;
    }

    private static string Relative(string umm, string path)
    {
        return path.StartsWith(umm + "/", PathComparison) ? path.Substring(umm.Length + 1) : null;
    }

    private static string EntryPath(string umm, UnityModManagerNet.UnityModManager.ModEntry entry)
    {
        string path = Slashed(entry.Path).TrimEnd('/');
        return Relative(umm, path) ?? path;
    }

    private static void SplitFolder(string underKind, Built built)
    {
        int slash = underKind.IndexOf('/');
        built.Folder = slash < 0 ? null : underKind.Substring(0, slash);
        built.Path = underKind.Substring(slash + 1);
    }

    private static string MvidOf(System.Reflection.Assembly assembly)
    {
        return assembly.ManifestModule.ModuleVersionId.ToString("D").ToLowerInvariant();
    }

    private static string Quote(string text)
    {
        if (text == null) return "null";
        StringBuilder quoted = new StringBuilder(text.Length + 2);
        quoted.Append('"');
        foreach (char c in text)
        {
            if (c == '"') quoted.Append("\\\"");
            else if (c == '\\') quoted.Append("\\\\");
            else if (c == '\n') quoted.Append("\\n");
            else if (c == '\r') quoted.Append("\\r");
            else if (c == '\t') quoted.Append("\\t");
            else if (c < ' ') quoted.Append("\\u").Append(((int)c).ToString("x4"));
            else quoted.Append(c);
        }
        return quoted.Append('"').ToString();
    }
