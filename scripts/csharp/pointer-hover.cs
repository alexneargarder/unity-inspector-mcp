// #name Pointer Hover
// #description Holds a simulated pointer at a screen position so IMGUI hover states and tooltips, such as Utility Mod's settings tooltips, show in a take_screenshot with no backdrop, and the game's Input.mousePosition reads return that point. It moves the pointer only: no mouse button is pressed and nothing is clicked. While a pointer is held, a real click still reaches IMGUI controls at the real mouse, while game and mod code reading Input.mousePosition, such as Utility Mod's context menu and Rewired's mouse, acts at the held point; while none is held, every read gets the real mouse. With the script loaded, execute_code calls PointerHover.Set(x, y) to move the pointer, PointerHover.Clear() to give the real mouse back and PointerHover.Status() to read what is held
// #tags input, ui, screenshots, harmony
// #args x: Pointer x in screen pixels from the left edge, the pixels of a take_screenshot image; given with y, it holds the pointer from the load
// #args y: Pointer y in screen pixels from the top edge, the pixels of a take_screenshot image; given with x, it holds the pointer from the load

using System.Globalization;
using System.IO;

public static class PointerHover
{
    private const string CallersSlot = "unity-inspector-mcp.pointer-hover.callers";
    private const BindingFlags Any = BindingFlags.Static | BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

    private static bool held;
    private static Vector2 pointer;
    private static Func<Vector2, Vector2> clip;
    private static Func<Rect> visibleRect;
    private static int toggleHash;

    public static void Main()
    {
        string x = ScriptContext.GetArg("x");
        string y = ScriptContext.GetArg("y");
        float px = 0f, py = 0f;
        if (string.IsNullOrEmpty(x) != string.IsNullOrEmpty(y)
            || !string.IsNullOrEmpty(x) && (!float.TryParse(x, NumberStyles.Float, CultureInfo.InvariantCulture, out px) || !float.TryParse(y, NumberStyles.Float, CultureInfo.InvariantCulture, out py)))
        {
            ScriptContext.Logger("Usage: x and y, both numbers in screen pixels from the top-left corner, or neither to load with no pointer held");
            return;
        }

        Type clipType = typeof(GUI).Assembly.GetType("UnityEngine.GUIClip");
        clip = (Func<Vector2, Vector2>)Delegate.CreateDelegate(typeof(Func<Vector2, Vector2>), clipType.GetMethod("Clip", Any, null, new[] { typeof(Vector2) }, null));
        visibleRect = (Func<Rect>)Delegate.CreateDelegate(typeof(Func<Rect>), clipType.GetProperty("visibleRect", Any).GetGetMethod(true));
        toggleHash = (int)typeof(GUI).GetField("s_ToggleHash", Any).GetValue(null);

        Harmony harmony = ScriptContext.Harmony;
        HarmonyMethod holdEvent = Hook("HoldEvent");
        List<MethodBase> patched = new List<MethodBase>();
        Action<MethodBase, HarmonyMethod, HarmonyMethod> patch = (method, prefix, postfix) =>
        {
            if (method == null) throw new MissingMethodException("A method Pointer Hover patches is missing from this Unity build");
            harmony.Patch(method, prefix: prefix, postfix: postfix);
            patched.Add(method);
        };

        // Native IMGUI re-derives the event's mouse position from the real pointer at each of these
        patch(typeof(GUIUtility).GetMethod("BeginGUI", Any), null, holdEvent);
        patch(typeof(GUI).GetMethod("CallWindowDelegate", Any), holdEvent, null);
        patch(typeof(GUI).GetMethod("DoWindow", Any), null, holdEvent);
        patch(typeof(GUI).GetMethod("DoModalWindow", Any), null, holdEvent);
        patch(typeof(GUI).GetMethod("EndGroup", Any, null, Type.EmptyTypes, null), null, holdEvent);
        patch(clipType.GetMethod("Push", Any), null, holdEvent);
        patch(clipType.GetMethod("Pop", Any), null, holdEvent);
        patch(clipType.GetMethod("SetMatrix", Any), null, holdEvent);
        patch(clipType.GetMethod("SetTransform", Any), null, holdEvent);

        // Native hover also needs the real pointer inside the clip, which no managed call sets
        patch(typeof(GUI).GetMethod("Toggle", Any, null, new[] { typeof(Rect), typeof(bool), typeof(GUIContent), typeof(GUIStyle) }, null), Hook("ToggleHover"), null);
        patch(typeof(GUI).GetMethod("Toggle", Any, null, new[] { typeof(Rect), typeof(int), typeof(bool), typeof(GUIContent), typeof(GUIStyle) }, null), Hook("ToggleIdHover"), null);
        patch(typeof(GUIStyle).GetMethod("Draw", Any, null, new[] { typeof(Rect), typeof(GUIContent), typeof(int), typeof(bool) }, null), Hook("DrawHover"), null);
        patch(typeof(GUI).GetMethod("Button", Any, null, new[] { typeof(Rect), typeof(GUIContent), typeof(GUIStyle) }, null), null, Hook("ButtonHover"));
        patch(typeof(GUI).GetMethod("Label", Any, null, new[] { typeof(Rect), typeof(GUIContent), typeof(GUIStyle) }, null), null, Hook("LabelTooltip"));

        patch(typeof(Input).GetProperty("mousePosition").GetGetMethod(), null, Hook("HeldMousePosition"));

        // A caller Mono compiled before a patch keeps an inlined copy of the target's original body until it is rebuilt
        string signature = string.Join("|", patched.Select(target => target.DeclaringType.FullName + "::" + target.Name + "/" + target.GetParameters().Length).ToArray());
        object[] cached = AppDomain.CurrentDomain.GetData(CallersSlot) as object[];
        MethodBase[] callers = cached != null && (string)cached[0] == signature ? (MethodBase[])cached[1] : null;
        if (callers == null)
        {
            int limit = 20;
            string set = Environment.GetEnvironmentVariable("MONO_INLINELIMIT");
            if (set != null) int.TryParse(set, out limit);
            Func<Mono.Cecil.MethodDefinition, bool> inlinable = method =>
                method.HasBody && !method.Body.HasExceptionHandlers && !method.IsSynchronized && !method.NoInlining
                && (method.Body.CodeSize < limit || ((int)method.ImplAttributes & 0x100) != 0);
            Func<Mono.Cecil.MethodReference, string> key = method =>
                method.DeclaringType.FullName + "::" + method.Name + "(" + string.Join(",", method.Parameters.Select(p => p.ParameterType.FullName).ToArray()) + ")";

            Dictionary<string, Assembly> byName = new Dictionary<string, Assembly>();
            foreach (Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
            {
                if (assembly is System.Reflection.Emit.AssemblyBuilder) continue;
                string file;
                try { file = assembly.Location; }
                catch (NotSupportedException) { continue; }
                if (string.IsNullOrEmpty(file) || !File.Exists(file)) continue;
                byName[assembly.GetName().Name] = assembly;
            }
            Dictionary<string, Mono.Cecil.ModuleDefinition> read = new Dictionary<string, Mono.Cecil.ModuleDefinition>();
            Func<string, Mono.Cecil.ModuleDefinition> module = name =>
            {
                Mono.Cecil.ModuleDefinition loaded;
                if (!read.TryGetValue(name, out loaded))
                {
                    try { loaded = Mono.Cecil.ModuleDefinition.ReadModule(new MemoryStream(File.ReadAllBytes(byName[name].Location))); }
                    catch (Exception) { loaded = null; }
                    read[name] = loaded;
                }
                return loaded;
            };

            // A key's value is whether a call through callvirt dispatches, which Mono never inlines
            Dictionary<string, bool> keys = new Dictionary<string, bool>();
            HashSet<string> owners = new HashSet<string>();
            Action<Mono.Cecil.MethodDefinition, string> add = (method, owner) =>
            {
                keys[key(method)] = method.IsVirtual && !method.IsFinal && !method.DeclaringType.IsSealed;
                owners.Add(owner);
                // Mods built against the whole UnityEngine.dll name it rather than the module holding the type
                if (owner.StartsWith("UnityEngine.", StringComparison.Ordinal)) owners.Add("UnityEngine");
            };
            foreach (MethodBase target in patched)
            {
                string owner = target.Module.Assembly.GetName().Name;
                Mono.Cecil.ModuleDefinition definitions = byName.ContainsKey(owner) ? module(owner) : null;
                Mono.Cecil.MethodDefinition definition = definitions == null ? null : definitions.LookupToken(target.MetadataToken) as Mono.Cecil.MethodDefinition;
                if (definition != null && inlinable(definition) && !typeof(MarshalByRefObject).IsAssignableFrom(target.DeclaringType)) add(definition, owner);
            }

            List<MethodBase> found = new List<MethodBase>();
            HashSet<string> seen = new HashSet<string>();
            while (keys.Count > 0)
            {
                Dictionary<string, bool> round = keys;
                HashSet<string> roundOwners = owners;
                HashSet<string> names = new HashSet<string>(round.Keys.Select(k => k.Substring(k.IndexOf("::", StringComparison.Ordinal) + 2, k.IndexOf('(') - k.IndexOf("::", StringComparison.Ordinal) - 2)));
                keys = new Dictionary<string, bool>();
                owners = new HashSet<string>();
                foreach (KeyValuePair<string, Assembly> entry in byName)
                {
                    if (!roundOwners.Contains(entry.Key) && !entry.Value.GetReferencedAssemblies().Any(reference => roundOwners.Contains(reference.Name))) continue;
                    Mono.Cecil.ModuleDefinition definitions = module(entry.Key);
                    if (definitions == null) continue;
                    foreach (Mono.Cecil.TypeDefinition type in definitions.GetTypes())
                    {
                        foreach (Mono.Cecil.MethodDefinition method in type.Methods)
                        {
                            if (!method.HasBody) continue;
                            foreach (Mono.Cecil.Cil.Instruction instruction in method.Body.Instructions)
                            {
                                Mono.Cecil.Cil.Code code = instruction.OpCode.Code;
                                if (code != Mono.Cecil.Cil.Code.Call && code != Mono.Cecil.Cil.Code.Callvirt && code != Mono.Cecil.Cil.Code.Newobj) continue;
                                Mono.Cecil.MethodReference called = instruction.Operand as Mono.Cecil.MethodReference;
                                bool dispatched;
                                if (called == null || !names.Contains(called.Name) || !round.TryGetValue(key(called), out dispatched)) continue;
                                if (dispatched && code == Mono.Cecil.Cil.Code.Callvirt) continue;
                                if (!seen.Add(entry.Key + ":" + method.MetadataToken.ToInt32())) break;
                                // A type initializer runs once, and shared generic code inlines nothing
                                if (method.IsConstructor && method.IsStatic || method.HasGenericParameters || type.HasGenericParameters) break;
                                MethodBase caller;
                                try { caller = entry.Value.ManifestModule.ResolveMethod(method.MetadataToken.ToInt32()); }
                                catch (Exception) { break; }
                                if (caller == null) break;
                                found.Add(caller);
                                if (inlinable(method) && !typeof(MarshalByRefObject).IsAssignableFrom(caller.DeclaringType)) add(method, entry.Key);
                                break;
                            }
                        }
                    }
                }
            }
            callers = found.ToArray();
            AppDomain.CurrentDomain.SetData(CallersSlot, new object[] { signature, callers });
        }
        HarmonyMethod unchanged = new HarmonyMethod(typeof(PointerHover).GetMethod("Unchanged"));
        List<string> failed = new List<string>();
        int rebuilt = 0;
        foreach (MethodBase rebuild in callers)
        {
            try
            {
                harmony.Patch(rebuild, transpiler: unchanged);
                rebuilt++;
            }
            catch (Exception ex)
            {
                Exception cause = ex;
                while (cause is TargetInvocationException && cause.InnerException != null) cause = cause.InnerException;
                failed.Add(rebuild.DeclaringType.FullName + "." + rebuild.Name + ": " + cause.Message);
            }
        }

        if (!string.IsNullOrEmpty(x)) Set(px, py);
        ScriptContext.Logger(Status());
        ScriptContext.Logger("Patched " + patched.Count + " methods and rebuilt " + rebuilt + " callers that inline one of them"
            + (failed.Count == 0 ? "" : "; " + failed.Count + " callers failed to rebuild and keep reading the real mouse: " + string.Join("; ", failed.ToArray())));
    }

    public static string Set(float x, float y)
    {
        pointer = new Vector2(x, y);
        held = true;
        return Status();
    }

    public static string Clear()
    {
        held = false;
        return Status();
    }

    public static string Status()
    {
        if (!held) return "No pointer held: every read gets the real mouse";
        return "Pointer held at (" + pointer.x.ToString(CultureInfo.InvariantCulture) + ", " + pointer.y.ToString(CultureInfo.InvariantCulture)
            + ") in screen pixels from the top-left of the " + Screen.width + "x" + Screen.height + " screen; Input.mousePosition reads ("
            + pointer.x.ToString(CultureInfo.InvariantCulture) + ", " + (Screen.height - pointer.y).ToString(CultureInfo.InvariantCulture) + ", 0)";
    }

    public static void Unload()
    {
        held = false;
    }

    private static HarmonyMethod Hook(string name)
    {
        return new HarmonyMethod(typeof(PointerHover).GetMethod(name, BindingFlags.Static | BindingFlags.Public));
    }

    public static void HoldEvent()
    {
        if (!held) return;
        Event current = Event.current;
        if (current == null) return;
        EventType type = current.type;
        if (type != EventType.Repaint && type != EventType.Layout) return;
        current.mousePosition = clip(pointer);
    }

    private static bool Under(Rect position)
    {
        if (!held || !GUI.enabled) return false;
        Event current = Event.current;
        if (current == null || current.type != EventType.Repaint) return false;
        Vector2 at = clip(pointer);
        return position.Contains(at) && visibleRect().Contains(at);
    }

    private static void ShowTooltip(GUIContent content)
    {
        if (content != null && !string.IsNullOrEmpty(content.tooltip)) GUI.tooltip = content.tooltip;
    }

    private static void DrawHovered(GUIStyle style, Rect position, GUIContent content, int id, bool on)
    {
        int hot = GUIUtility.hotControl;
        bool hover = hot == 0 || hot == id;
        style.Draw(position, content, hover, hot == id, on, GUIUtility.keyboardControl == id);
        if (hover) ShowTooltip(content);
    }

    public static bool ToggleHover(Rect position, bool value, GUIContent content, GUIStyle style, ref bool __result)
    {
        if (style == null || content == null || !Under(position)) return true;
        DrawHovered(style, position, content, GUIUtility.GetControlID(toggleHash, FocusType.Passive, position), value);
        __result = value;
        return false;
    }

    public static bool ToggleIdHover(Rect position, int id, bool value, GUIContent content, GUIStyle style, ref bool __result)
    {
        if (style == null || content == null || !Under(position)) return true;
        DrawHovered(style, position, content, id, value);
        __result = value;
        return false;
    }

    public static bool DrawHover(GUIStyle __instance, Rect position, GUIContent content, int controlID, bool on)
    {
        if (content == null || !Under(position)) return true;
        DrawHovered(__instance, position, content, controlID, on);
        return false;
    }

    // The native button takes its control id inside native code
    public static void ButtonHover(Rect position, GUIContent content, GUIStyle style)
    {
        if (style == null || content == null || !Under(position) || GUIUtility.hotControl != 0) return;
        style.Draw(position, content, true, false, false, false);
        ShowTooltip(content);
    }

    public static void LabelTooltip(Rect position, GUIContent content)
    {
        if (Under(position)) ShowTooltip(content);
    }

    public static void HeldMousePosition(ref Vector3 __result)
    {
        if (held) __result = new Vector3(pointer.x, Screen.height - pointer.y, 0f);
    }

    public static IEnumerable<CodeInstruction> Unchanged(IEnumerable<CodeInstruction> instructions)
    {
        return instructions;
    }
}
