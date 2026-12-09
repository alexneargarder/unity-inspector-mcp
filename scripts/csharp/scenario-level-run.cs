// #name Scenario Level Run
// #description Level-run scenario driver: arm it before go_to_level, poll ScenarioLevelRun.Done, then read ScenarioLevelRun.ReportJson. survey=true only scans and reports the level. The exit is the helicopter ladder, an exit portal, the final flag, the down switch of a giant elevator whose ride down ends the level, which he presses with melee from its floor, or else a live area trigger that ends the level in success: its box cell nearest the bro that A* reaches in full, or, with none, a ride on the zipline crossing the box; a level with no exit is driven to its right edge at the height the bro first took that goal at. The bro follows one A* route to each goal, by the game's path rules with no time limit and his own PathAgent's capabilities, kept until the goal moves, he respawns, swaps or is teleported, he strays more than a cell from it, or a cell it stands on or passes through changes solidity. While no full route reaches an unactivated final flag, the run steers by the nearest unactivated flag until that flag is taken. Routes and landings keep off live spikes but for a walk onto them or off a ledge one row above them, and off the cells where a live, attached saw blade kills, a jump or climb lifting him into one included; landings also keep off a spot he fell out of the map at, and off one he died at twice unless the goal lies in it. A route that ends short of its goal teleports him once he reaches its end; no step along his route in 2 s of driving, or no shorter route left to a goal in 10 s, its goal changes included, starts the stuck steps. Neither holds for a goal no ground route reaches: the helicopter ladder or exit portal, which he jumps into from the cell under it, a mechanic that is itself a block, or the exit zipline's anchor with no standable cell a jump below it. A teleport lands on the nearest standable cell ahead with a full route to the goal, or else on the one whose route ends nearest it; a stuck step's teleport while his own route falls short of the goal lands only where that end is nearer the goal than his own route's, and otherwise logs teleport-failed. On any zipline the bro rides, pressing nothing against the line, jump or down, while the line ahead crosses the exit box or comes nearer the goal and he keeps moving along it, and else lets go with a down press. From 60% of the budget, or once the exit is near, each of fire, jump, special and melee the run has not yet used is pressed by the run until a press counts, on the ticks the driven bro can take input, and is tagged (forced) in actionsUsed. A cutscene pause that its own load or a bro change in its level brings is skipped with a start press, every 1 s until it ends. A run that reaches the exit leaves the level finished, its outcome held so nothing is saved, until the next load; from arming until the run's level is left, a won level's outcome, a campaign finish and a rescue's or unlock's progress record are skipped. Utility Mod's disableEnemySpawn and Control Enemies Mod's spawnAsEnemyEnabled are off from arming until the run's level is left or the script unloads
// #tags scenario
// #args players: comma list of player numbers to drive (default 0)
// #args timeoutSec: seconds of driving before the run times out, on the run's clock, which every time it reports and its kit holds share: game time with each frame counted up to 0.0334 s, as the game caps a bro's step, the pause menu excluded and a skipped cutscene included (default 240)
// #args durationSec: drive for N seconds of the run's clock with no exit or death goal (default 0, off)
// #args livesAtStart: lives each driven player is topped up to on every driving tick, so no death ends the level; 0 leaves lives alone (default 2)
// #args forceDeath: auto (on the first tick the driven bro can be killed while the game would respawn him over standable ground, or else from 60% of the budget or once the exit is near), off, or seconds after driving starts (default auto)
// #args requireMechanics: comma list of mechanic kinds that must be exercised
// #args exerciseAll: true to aim for every mechanic instance, not one per kind
// #args direct: true to use a zipline, elevator or switch the walk-in missed by a direct call
// #args survey: true to scan and report the level without driving

using System.Collections;
using System.Globalization;
using System.Text;
using UnityEngine.SceneManagement;

public static class ScenarioLevelRun
{
    public static string Phase = "idle";
    public static bool Done;
    public static bool Passed;
    public static string ReportJson = "";
    public static string Outcome;
    public static string StartBro;
    public static string HoldStatus = "idle";

    internal static Action<string> Log = delegate { };
    internal static ScenarioLevelRunner Runner;
    internal static readonly bool[] Owned = new bool[4];
    internal static readonly bool[][] Desired = { new bool[10], new bool[10], new bool[10], new bool[10] };
    internal static readonly List<string> Errors = new List<string>();
    internal static readonly List<Component> AddedAgents = new List<Component>();
    internal static readonly Dictionary<string, string> PatchKinds = new Dictionary<string, string>();

    private static Harmony kitHarmony;
    private static readonly HashSet<MethodBase> KitPatched = new HashSet<MethodBase>();

    private class SettingGuard
    {
        public object Settings;
        public FieldInfo Field;
        public Dictionary<string, object> Record;
        public string Mod;
    }

    private static readonly List<SettingGuard> Guards = new List<SettingGuard>();
    internal static Dictionary<string, object> Suppression = new Dictionary<string, object>();
    internal static Dictionary<string, object> SpawnAsEnemy = new Dictionary<string, object>();
    internal static readonly HashSet<int> Solid = new HashSet<int>();
    internal static readonly HashSet<int> Spiked = new HashSet<int>();
    internal static readonly HashSet<int> Bladed = new HashSet<int>();
    internal static readonly object InputOwner = new object();

    public static void Main()
    {
        Log = ScriptContext.Logger;
        Phase = "idle";
        Done = false;
        Passed = false;
        ReportJson = "";
        Outcome = null;
        StartBro = null;
        HoldStatus = "idle";
        Errors.Clear();
        AddedAgents.Clear();
        PatchKinds.Clear();
        KitPatched.Clear();
        kitHarmony = ScriptContext.Harmony;
        for (int i = 0; i < 4; i++) { Owned[i] = false; Array.Clear(Desired[i], 0, 10); }

        var args = new Dictionary<string, string>();
        foreach (var key in new[] { "players", "timeoutSec", "durationSec", "livesAtStart", "forceDeath", "requireMechanics", "exerciseAll", "direct", "survey" })
        {
            string v = ScriptContext.GetArg(key, null);
            if (v != null) args[key] = v;
        }

        Patch(ScriptContext.Harmony);
        Guards.Clear();
        Suppression = TurnOffSetting("Utility Mod", "Utility_Mod.Main", "disableEnemySpawn");
        SpawnAsEnemy = TurnOffSetting("Control Enemies Mod", "Control_Enemies_Mod.Main", "spawnAsEnemyEnabled");
        PatchSettingSaves(ScriptContext.Harmony);

        var go = new GameObject("ScenarioLevelRun");
        go.tag = "Unpausable";
        UnityEngine.Object.DontDestroyOnLoad(go);
        ScriptContext.GameObjects.Add(go);
        Runner = go.AddComponent<ScenarioLevelRunner>();
        Runner.Configure(args);
        Phase = "armed";
        Log("armed: waiting for a level load with a spawned hero");
    }

    public static void Unload()
    {
        for (int i = 0; i < 4; i++) Owned[i] = false;
        if (Runner != null)
        {
            Runner.ReleaseRescues();
            Runner.enabled = false;
        }
        foreach (var agent in AddedAgents)
        {
            if (agent != null) UnityEngine.Object.Destroy(agent);
        }
        AddedAgents.Clear();
        Unity_Inspector_Mod.InputSimulator.ReleaseOwner(InputOwner);
        RestoreSettings();
        Runner = null;
        kitHarmony = null;
    }

    public static string HoldKit(string check, int player, string bro, double seconds)
    {
        if (Runner == null) return HoldStatus = "ended: " + check + " failed: no level run is armed";
        return Runner.StartHold(check, player, bro, (float)seconds);
    }

    public static string HoldRescues(int player)
    {
        if (Runner == null) return "refused: no level run is armed";
        return Runner.HoldRescues(player);
    }

    public static string LiveBro(int player)
    {
        return Runner == null ? null : Runner.LiveBro(player);
    }

    // Harmony injects arguments by name, so these match Player.GetInput's own parameter names.
    private static void InputPostfix(Player __instance, ref bool up, ref bool down, ref bool left, ref bool right,
        ref bool fire, ref bool buttonJump, ref bool special, ref bool highFive, ref bool buttonGesture, ref bool sprint)
    {
        try
        {
            int n = __instance.playerNum;
            if (n < 0 || n > 3 || !Owned[n] || __instance.UsingBotBrain) return;
            if (!InputAllowed(__instance)) return;
            bool[] d = Desired[n];
            up = d[0]; down = d[1]; left = d[2]; right = d[3]; fire = d[4];
            buttonJump = d[5]; special = d[6]; highFive = d[7]; buttonGesture = d[8]; sprint = d[9];
        }
        catch (Exception e)
        {
            NoteError("input postfix: " + e.Message);
        }
    }

    internal static bool InputAllowed(Player p)
    {
        if (!CutsceneController.PlayersCanMove()) return false;
        if (InputReader.IsBlocked || CutsceneController.InCutscene || PauseController.DelayInput) return false;
        if (PauseController.pauseStatus != PauseStatus.UnPaused) return false;
        if (p.controllerNum == NewChatController.ChatControlledBy) return false;
        if (p.controllerNum == PauseController.pausedByController) return false;
        return true;
    }

    private static void RefusalAwarePostfix(object __instance, object[] __args, MethodBase __originalMethod, bool __result)
    {
        if (__result) MechanicPostfix(__instance, __args, __originalMethod);
    }

    private static void MechanicPostfix(object __instance, object[] __args, MethodBase __originalMethod)
    {
        try
        {
            if (Runner == null || __originalMethod == null) return;
            string kind;
            if (!PatchKinds.TryGetValue(__originalMethod.DeclaringType.Name + "." + __originalMethod.Name, out kind)) return;
            Runner.OnMechanicCall(kind, __originalMethod.Name, __instance, __args);
        }
        catch (Exception e)
        {
            NoteError("mechanic postfix: " + e.Message);
        }
    }

    private static void SolidPostfix(int collumn, int row, ref bool __result)
    {
        if (!__result && Solid.Count > 0 && Solid.Contains((collumn << 16) | row)) __result = true;
    }

    private static void HazardPostfix(PathPoint point, ref IEnumerable<PathPoint> __result)
    {
        if (Spiked.Count == 0 && Bladed.Count == 0) return;
        // A bro landing on spikes faster than 150 down is impaled; a walk onto them, or off a ledge one row above them, stays slower
        PathPoint before = point.previous;
        int safeRow = point.moveMode != PathMoveMode.Normal ? int.MinValue
            : Map.IsBlockSolid(point.collumn, point.row - 1) ? point.row
            : before != null && before.moveMode == PathMoveMode.Normal && before.row == point.row && Map.IsBlockSolid(before.collumn, before.row - 1) ? point.row - 1
            : int.MinValue;
        int c0 = point.collumn, r0 = point.row;
        __result = __result.Where(p => (!Spiked.Contains((p.collumn << 16) | p.row) || (p.moveMode == PathMoveMode.Normal && p.row == safeRow))
            && !Bladed.Contains((p.collumn << 16) | p.row) && (p.moveMode == PathMoveMode.Normal || !BladeSpan(c0, r0, p.collumn)));
    }

    // PathAgent holds jump for a jump or climb node, which lifts the bro's feet up to a held jump's lift above his takeoff
    internal static bool BladeSpan(int c0, int r0, int c1)
    {
        for (int c = Mathf.Min(c0, c1); c <= Mathf.Max(c0, c1); c++)
            for (int r = r0; r <= r0 + (int)(ScenarioLevelRunner.JumpLiftPx / 16f); r++)
                if (Bladed.Contains((c << 16) | r)) return true;
        return false;
    }

    private static bool RescuePrefix(int playerNum, float x, float y, float range, ref bool __result)
    {
        try
        {
            if (Runner == null || !Runner.HoldsRescue(playerNum, x, y, range)) return true;
            __result = false;
            return false;
        }
        catch (Exception e)
        {
            NoteError("rescue prefix: " + e.Message);
            return true;
        }
    }

    private static bool OutcomePrefix()
    {
        try
        {
            if (Runner == null || !Runner.HoldsSave() || GameModeController.GetLevelResult() != LevelResult.Success) return true;
            Log("skipped the won level's outcome, which writes the save");
            return false;
        }
        catch (Exception e)
        {
            NoteError("outcome prefix: " + e.Message);
            return true;
        }
    }

    private static bool ProgressPrefix(MethodBase __originalMethod)
    {
        try
        {
            if (Runner == null || !Runner.HoldsSave()) return true;
            Log("skipped " + __originalMethod.DeclaringType.Name + "." + __originalMethod.Name + ", which changes progress and writes the save");
            return false;
        }
        catch (Exception e)
        {
            NoteError("progress prefix: " + e.Message);
            return true;
        }
    }

    private static bool FreeBroPrefix()
    {
        try
        {
            // A rescue in procedural generation mode adds the freed bro to that run's roster
            if (Runner == null || !Runner.HoldsSave() || World.Generation.MapGenV4.ProcGenGameMode.isEnabled) return true;
            Log("skipped HeroUnlockController.FreeBro, which counts the rescue toward the game's and mods' unlocks and writes the save");
            return false;
        }
        catch (Exception e)
        {
            NoteError("free bro prefix: " + e.Message);
            return true;
        }
    }

    internal static void PatchKit(TestVanDammeAnim bro, object ability)
    {
        if (kitHarmony == null) return;
        foreach (var name in new[] { "UseSpecial", "PressSpecial", "StartMelee" }) PatchKitMethod(bro.GetType(), name);
        if (ability != null) PatchKitMethod(ability.GetType(), "UseSpecial");
    }

    private static void PatchKitMethod(Type type, string name)
    {
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
        try
        {
            MethodInfo m = AccessTools.Method(type, name, Type.EmptyTypes);
            if (m == null) { NoteError("no " + type.Name + "." + name + " to watch"); return; }
            // A custom bro's UseSpecial, PressSpecial or StartMelee need not call the base one, so the bro's own override is patched
            // Harmony patches a method on its declaring type, so an inherited one is patched once for every bro sharing it
            m = AccessTools.DeclaredMethod(m.DeclaringType, name, Type.EmptyTypes);
            if (m == null || m.IsAbstract || !KitPatched.Add(m)) return;
            if (name == "UseSpecial")
                kitHarmony.Patch(m, new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("SpecialPrefix", flags)),
                    new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("SpecialPostfix", flags)));
            else if (name == "PressSpecial")
                kitHarmony.Patch(m, new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("PressPrefix", flags)));
            else
                kitHarmony.Patch(m, null, new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("MeleePostfix", flags)));
        }
        catch (Exception e)
        {
            NoteError("patching " + name + " for " + type.Name + ": " + e.Message);
        }
    }

    private static int flashes;

    private static void SpecialPrefix(out int __state)
    {
        __state = flashes;
    }

    private static void SpecialPostfix(object __instance, int __state)
    {
        try
        {
            // A UseSpecial that refuses, for want of ammo or on a cooldown, flashes the ammo bar, in the base game and BroMaker's bros alike
            if (flashes == __state && Runner != null) Runner.OnKitCall(__instance, true);
        }
        catch (Exception e)
        {
            NoteError("special postfix: " + e.Message);
        }
    }

    private static void PressPrefix(TestVanDammeAnim __instance)
    {
        try
        {
            if (Runner != null) Runner.OnSpecialPress(__instance);
        }
        catch (Exception e)
        {
            NoteError("press prefix: " + e.Message);
        }
    }

    private static void AmmoPrefix(TestVanDammeAnim __instance, out int __state)
    {
        __state = __instance._specialAmmo;
    }

    private static void AmmoPostfix(TestVanDammeAnim __instance, int __state)
    {
        try
        {
            if (__state > 0 && __instance._specialAmmo < __state && Runner != null) Runner.OnAmmoSpent(__instance, __state - __instance._specialAmmo);
        }
        catch (Exception e)
        {
            NoteError("special ammo postfix: " + e.Message);
        }
    }

    private static void FlashPrefix()
    {
        flashes++;
    }

    private static void MeleePostfix(object __instance)
    {
        try
        {
            if (Runner != null) Runner.OnKitCall(__instance, false);
        }
        catch (Exception e)
        {
            NoteError("melee postfix: " + e.Message);
        }
    }

    internal static void NoteError(string message)
    {
        if (Errors.Count < 20 && !Errors.Contains(message))
        {
            Errors.Add(message);
            Log("error: " + message);
        }
    }

    private static void Patch(Harmony harmony)
    {
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
        var input = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("InputPostfix", flags));
        input.priority = Priority.Last;
        harmony.Patch(AccessTools.Method(typeof(Player), "GetInput"), null, input);
        harmony.Patch(AccessTools.Method(typeof(HeroController), "CheckRescueBros"),
            new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("RescuePrefix", flags)));
        var outcome = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("OutcomePrefix", flags));
        outcome.priority = Priority.First;
        harmony.Patch(AccessTools.Method(typeof(GameModeController), "DetermineLevelOutcome"), outcome);
        var progress = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("ProgressPrefix", flags));
        progress.priority = Priority.First;
        harmony.Patch(AccessTools.Method(typeof(WorldMapProgressController), "FinishCampaign"), progress);
        var freeBro = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("FreeBroPrefix", flags));
        freeBro.priority = Priority.First;
        harmony.Patch(AccessTools.Method(typeof(HeroUnlockController), "FreeBro"), freeBro);
        harmony.Patch(AccessTools.Method(typeof(PlayerProgress), "UnlockHero"), progress);
        harmony.Patch(AccessTools.Method(typeof(PlayerProgress), "SetLastArcadeFinishedLevel"), progress);
        harmony.Patch(AccessTools.PropertySetter(typeof(TestVanDammeAnim), "SpecialAmmo"),
            new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("AmmoPrefix", flags)), new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("AmmoPostfix", flags)));
        harmony.Patch(AccessTools.Method(typeof(HeroController), "FlashSpecialAmmo"), new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("FlashPrefix", flags)));
        // An elevator's cab and a floor grating are no blocks, so A* would path through the shaft the cab caps or the hole a grating covers
        harmony.Patch(AccessTools.Method(typeof(Map), "IsBlockSolid", new[] { typeof(int), typeof(int) }), null,
            new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("SolidPostfix", flags)));
        harmony.Patch(AccessTools.Method(typeof(PathfindingController), "GetAccessiblePoints"), null,
            new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("HazardPostfix", flags)));

        var mech = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("MechanicPostfix", flags));
        var mechResult = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("RefusalAwarePostfix", flags));
        var targets = new[]
        {
            new[] { "ZipLine", "AttachUnit", "zipline" },
            new[] { "AssMouthOrifice", "ConsumeRPC", "wormTunnel" },
            new[] { "AssMouthOrifice", "Expel", "wormTunnel" },
            new[] { "Switch", "Activate", "switch" },
            new[] { "TeleportDoor", "Activate", "teleportDoor" },
            new[] { "DoorDoodad", "Open", "door" },
            new[] { "HatchDoodad", "Open", "hatch" },
            new[] { "Elevator", "GoUp", "elevator" },
            new[] { "Elevator", "GoDown", "elevator" },
            new[] { "Pickupable", "Collect", "pickup" },
            new[] { "Block", "BounceOn", "bouncy" }
        };
        foreach (var t in targets)
        {
            Type type = AccessTools.TypeByName(t[0]);
            MethodInfo m = type == null ? null : AccessTools.DeclaredMethod(type, t[1]);
            if (m == null) { NoteError("no " + t[0] + "." + t[1] + " to detect " + t[2]); continue; }
            foreach (var method in WithOverrides(type, m))
            {
                try
                {
                    // A bool result is the method refusing, as TeleportDoor.Activate does with an enemy near
                    harmony.Patch(method, null, method.ReturnType == typeof(bool) ? mechResult : mech);
                    PatchKinds[method.DeclaringType.Name + "." + method.Name] = t[2];
                }
                catch (Exception e)
                {
                    NoteError("patching " + method.DeclaringType.Name + "." + method.Name + ": " + e.Message);
                }
            }
        }
    }

    private static List<MethodInfo> WithOverrides(Type type, MethodInfo method)
    {
        var found = new List<MethodInfo> { method };
        Type[] parameters = method.GetParameters().Select(p => p.ParameterType).ToArray();
        Type[] types;
        try { types = type.Assembly.GetTypes(); }
        catch (ReflectionTypeLoadException e) { types = e.Types.Where(x => x != null).ToArray(); }
        // An override that skips base never reaches the base method's patch
        foreach (var sub in types)
        {
            if (sub == type || sub.ContainsGenericParameters || !type.IsAssignableFrom(sub)) continue;
            MethodInfo o = sub.GetMethod(method.Name, BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic
                | BindingFlags.DeclaredOnly, null, parameters, null);
            if (o != null && !o.IsAbstract) found.Add(o);
        }
        return found;
    }

    private static Dictionary<string, object> TurnOffSetting(string mod, string mainTypeName, string fieldName)
    {
        var record = new Dictionary<string, object>();
        record["setting"] = mod + " " + fieldName;
        Type mainType = null;
        foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
        {
            if (asm.GetName().Name == mod) { mainType = asm.GetType(mainTypeName); break; }
        }
        if (mainType == null) { record["found"] = false; record["note"] = mod + " is not loaded"; return record; }
        const BindingFlags sf = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
        FieldInfo settingsField = mainType.GetField("settings", sf);
        object settings = settingsField == null ? null : settingsField.GetValue(null);
        FieldInfo field = settings == null ? null : settings.GetType().GetField(fieldName,
            BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
        if (field == null || field.FieldType != typeof(bool))
        {
            record["found"] = false;
            record["note"] = mod + " is loaded but its " + fieldName + " setting could not be read";
            return record;
        }
        FieldInfo enabledField = mainType.GetField("enabled", sf);
        object enabled = enabledField == null ? null : enabledField.GetValue(null);
        bool was = (bool)field.GetValue(settings);
        record["found"] = true;
        record["modEnabled"] = enabled is bool && (bool)enabled;
        record["was"] = was;
        record["turnedOff"] = was;
        record["restored"] = false;
        if (was)
        {
            Guards.Add(new SettingGuard { Settings = settings, Field = field, Record = record, Mod = mod });
            field.SetValue(settings, false);
            Log(mod + " " + fieldName + " turned off in memory for this run");
        }
        return record;
    }

    private static void PatchSettingSaves(Harmony harmony)
    {
        const BindingFlags flags = BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public;
        var prefix = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("SettingSavePrefix", flags));
        var finalizer = new HarmonyMethod(typeof(ScenarioLevelRun).GetMethod("SettingSaveFinalizer", flags));
        foreach (var g in Guards)
        {
            int patched = 0;
            foreach (var m in g.Settings.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
            {
                if (!m.Name.StartsWith("Save") || m.IsAbstract) continue;
                try
                {
                    harmony.Patch(m, prefix, null, null, finalizer);
                    patched++;
                }
                catch (Exception e)
                {
                    NoteError("patching " + g.Mod + "'s " + m.Name + ": " + e.Message);
                }
            }
            g.Record["savePatched"] = patched > 0;
            if (patched == 0) NoteError("no " + g.Mod + " settings save to patch: a settings save during the run would write " + g.Field.Name + " off");
        }
    }

    private static void SettingSavePrefix(object __instance)
    {
        foreach (var g in Guards) if (ReferenceEquals(g.Settings, __instance)) g.Field.SetValue(g.Settings, true);
    }

    private static void SettingSaveFinalizer(object __instance)
    {
        foreach (var g in Guards) if (ReferenceEquals(g.Settings, __instance)) g.Field.SetValue(g.Settings, false);
    }

    internal static void RestoreSettings()
    {
        foreach (var g in Guards)
        {
            try
            {
                g.Field.SetValue(g.Settings, true);
                g.Record["restored"] = true;
                Log(g.Mod + " " + g.Field.Name + " restored");
            }
            catch (Exception e)
            {
                NoteError("restoring " + g.Field.Name + ": " + e.Message);
            }
        }
        Guards.Clear();
    }

    internal static class Json
    {
        public static string Write(object value)
        {
            var sb = new StringBuilder();
            Append(sb, value);
            return sb.ToString();
        }

        private static void Append(StringBuilder sb, object v)
        {
            if (v == null) { sb.Append("null"); return; }
            if (v is string) { AppendString(sb, (string)v); return; }
            if (v is bool) { sb.Append((bool)v ? "true" : "false"); return; }
            if (v is float || v is double)
            {
                double d = Convert.ToDouble(v);
                if (double.IsNaN(d) || double.IsInfinity(d)) sb.Append("null");
                else sb.Append(System.Math.Round(d, 3).ToString("0.###", CultureInfo.InvariantCulture));
                return;
            }
            if (v is int || v is long || v is short || v is byte)
            {
                sb.Append(Convert.ToInt64(v).ToString(CultureInfo.InvariantCulture));
                return;
            }
            var dict = v as IDictionary;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (DictionaryEntry e in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    AppendString(sb, Convert.ToString(e.Key, CultureInfo.InvariantCulture));
                    sb.Append(':');
                    Append(sb, e.Value);
                }
                sb.Append('}');
                return;
            }
            var list = v as IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object item in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    Append(sb, item);
                }
                sb.Append(']');
                return;
            }
            AppendString(sb, v.ToString());
        }

        private static void AppendString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }
    }
}

public class ScenarioLevelRunner : MonoBehaviour
{
    private const int Up = 0, Down = 1, Left = 2, Right = 3, Fire = 4, Jump = 5, Special = 6, Melee = 7;
    private const float ArmTimeoutSec = 90f;
    private const float CutsceneRepressSec = 1f;
    private const float MaxFrameStep = 0.0334f;
    private const float StuckWindowSec = 2f;
    private const float LoopSec = 10f;
    private const float StepSec = 1.2f;
    private const float MechanicGiveUpSec = 8f;
    private const float PatrolLegSec = 4f;
    private const float PatrolSpanPx = 48f;
    // SortOfFollow's camera shows 227.6 px either side of the bro
    private const int BoxNearCols = (int)(227.6f / 16f);
    private const float RunSpeed = 110f;
    // A held jump lifts a bro's feet 48.7 px in 0.3 s at the 0.0334 s step TestVanDammeAnim caps, its lowest
    internal const float JumpLiftPx = 48f;
    private const float JumpRiseSec = 0.3f;
    // A held running jump lands 69.4 px out after 0.6 s at that step
    private const float JumpReachPx = 69.4f, JumpAirSec = 0.6f;
    private const float ZipLaunchSec = JumpReachPx / RunSpeed + JumpAirSec;
    // ZipLine.ShouldUnitAttach takes back a rider falling within its 6 px attachRange unless he holds down; the 1100 gravity clears that from rest in this
    private static readonly float ZipDropSec = Mathf.Sqrt(2f * 6f / 1100f);
    private const int MaxEvents = 200;

    private static readonly string[] StuckSteps = { "jump", "wall-climb", "reverse", "melee", "dig", "teleport" };
    private static readonly string[] ActionNames = { "fire", "jump", "special", "melee" };
    private const int FireSlot = 0, SpecialSlot = 2, MeleeSlot = 3;
    private static readonly FieldInfo UsingSpecialField = AccessTools.Field(typeof(TestVanDammeAnim), "usingSpecial");
    private static readonly FieldInfo DoingMeleeField = AccessTools.Field(typeof(TestVanDammeAnim), "doingMelee");
    private static readonly FieldInfo DoorOpenedField = AccessTools.Field(typeof(DoorDoodad), "opened");
    private static readonly FieldInfo HatchOpenedField = AccessTools.Field(typeof(HatchDoodad), "opened");
    private static readonly Dictionary<Type, PropertyInfo[]> AbilityOwnerProps = new Dictionary<Type, PropertyInfo[]>();
    private const int CallSignal = 1, StateSignal = 2;
    private static readonly int[] ActionIndex = { Fire, Jump, Special, Melee };
    private static readonly HashSet<string> DrivableKinds = new HashSet<string>
        { "ladder", "zipline", "wormTunnel", "switch", "mech", "elevator", "teleportDoor", "door", "hatch", "cage", "pickup", "quicksand", "bouncy" };
    private static readonly HashSet<string> IgnoredDoodads = new HashSet<string>
    {
        "Empty", "Mook", "Alien", "Animal", "Miniboss", "Villager", "PureEvil", "HellEnemy", "AlienBoss", "HellBoss", "ExpendabrosBoss",
        "ExperimentalTerrainBoss", "Agents", "OutdoorDoodad", "IndoorDoodad", "TreeBushes", "Tree", "Parallax1", "Parallax2", "Parallax3",
        "Cloud", "TreeBackground", "TreeBushBackground", "Fence", "Pole", "Scaffolding", "ScaffoldingBackground", "HangingDoodads",
        "TerrainRotators", "WaterSource", "SpawnPoint", "Signpost", "PureEvilDecor", "TreeFoliageBackground", "BackgroundWindowFactory",
        "BackgroundWindowStone", "TreeBushForeground", "CaveParallax1", "CaveParallax2", "CaveParallax3", "AlienFronds",
        "AlienBackgroundDecoration", "AlienTerrainDecoration", "Effects", "BackgroundWindowVault", "BackgroundPiecesAlien", "Fog",
        "HellDecoration", "ParallaxDecoration", "HellFog", "BackgroundWindowCity", "LightFog", "SetpieceBackground", "SafeArea",
        "SandstormDebris", "CityBackgroundProp", "RefugeeProps", "ShopProps", "DesertParallax", "DesertParallaxFiller", "BackgroundTrench",
        "RoguelikeBonusSpawnPoint", "ZoomAreas", "BackgroundTemple", "DesertFog"
    };
    private static readonly Dictionary<string, string> DoodadKinds = new Dictionary<string, string>
    {
        { "Cage", "cage" }, { "CageEmpty", "cage" }, { "AlienCage", "cage" }, { "VillagerCaptured", "cage" },
        { "CheckPoint", "checkpoint" }, { "VerticalCheckPoint", "checkpoint" }, { "HorizontalCheckPoint", "checkpoint" },
        { "CheckPointRunHorizontal", "checkpoint" }, { "CheckPointRunVertical", "checkpoint" }, { "CheckPointRunDescent", "checkpoint" },
        { "CheckPointAirdrop", "checkpoint" }, { "Switch", "switch" }, { "Door", "door" }, { "AlienDoor", "door" },
        { "Zipline", "zipline" }, { "Elevator", "elevator" }, { "AmmoCrate", "pickup" }, { "Crate", "pickup" },
        { "AlienGiantSandWorm", "sandworm" }
    };

    private class Mech
    {
        public string Kind;
        public Vector2 Pos;
        public Vector2? Stand;
        public Component Target;
        public bool Drivable = true;
        public bool Attempted;
        public bool Used;
        public int Retries;
        public bool NoRetry;
    }

    private class Cab
    {
        public Elevator E;
        public bool Roofed;
        public float FloorDy, CeilDy, FloorTopDy, CeilBottomDy, HalfW;
        public MobileSwitch Up, Down;
    }

    private class SpecialCount
    {
        public int Runs;
        public bool On;
        private bool open, credited;
        private int lastFrame = -100;
        private float lastAt = -100f;

        public void Press(int frame, float now)
        {
            open = true;
            credited = false;
            lastFrame = frame;
            lastAt = now;
        }

        public void Signal(int frame, float now)
        {
            if (!open || credited || !Live(frame, now)) return;
            credited = true;
            Runs++;
        }

        public void Track(bool on, bool held, int frame, float now)
        {
            On = on;
            if (!open) return;
            if (on || held)
            {
                lastFrame = frame;
                lastAt = now;
            }
            else if (!Live(frame, now)) open = false;
        }

        private bool Live(int frame, float now)
        {
            return frame - lastFrame <= 3 || now - lastAt < 0.5f;
        }
    }

    private class MeleeCount
    {
        public int Runs;
        public bool On;
        private int kinds;
        private int lastFrame = -100;
        private float lastAt = -100f;
        private int callFrame = -1;

        public void Signal(int kind, int frame, float now)
        {
            if (kind == CallSignal)
            {
                // An override that calls the base one runs two patched methods in one frame.
                if (callFrame == frame) return;
                callFrame = frame;
            }
            if (kinds == 0 || (kinds & kind) != 0 || !Open(frame, now))
            {
                Runs++;
                kinds = 0;
            }
            kinds |= kind;
            lastFrame = frame;
            lastAt = now;
        }

        public void Track(bool on, int frame, float now)
        {
            if (on && kinds != 0 && Open(frame, now))
            {
                lastFrame = frame;
                lastAt = now;
            }
            On = on;
        }

        private bool Open(int frame, float now)
        {
            return frame - lastFrame <= 3 || now - lastAt < 0.25f;
        }
    }

    private class CharRecord
    {
        public int Index;
        public int Player;
        public string Name;
        public string Type;
        public string How;
        public object Char;
        public float StartT;
        public bool Ended;
        public float EndT;
        public string EndedBy;
        public readonly int[] Presses = new int[4];
        public readonly SpecialCount Special = new SpecialCount();
        public readonly MeleeCount Melee = new MeleeCount();
        public object Ability;
        public int AmmoSpent;
    }

    private class KitHold
    {
        public string Check;
        public string Bro;
        public int Player;
        public float Seconds;
        public float Start;
        public float End;
        public CharRecord Rec;
        public string Result;
        public string Detail;
        public bool AmmoToppedUp;
        public bool RescueHeld;
        public readonly int[] Forced = new int[4];
        public readonly float[] LastForced = { -100f, -100f, -100f, -100f };
    }

    private class DeathSpot
    {
        public float X, Y;
        public int StuckIndex;
        public bool Fell;
        public float RetryAt;

        // Met within a jump's height of where he died, which a fall into the spot passes through; one out of the map is met at any height
        public bool Holds(float x, float y)
        {
            return Mathf.Abs(x - X) < 48f && (Fell || Mathf.Abs(y - Y) < JumpLiftPx);
        }
    }

    private class Driven
    {
        public int N;
        public CharRecord Record;
        public object LastCharObj;
        public TestVanDammeAnim LastChar;
        public bool DeathRecorded;
        public bool ForcedPending;
        public float LastDeathX = float.NaN, LastDeathY = float.NaN;
        public int DeathRepeats;
        public readonly List<DeathSpot> Loops = new List<DeathSpot>();
        public GridPoint Landing;
        public bool LandingOpen;
        public DeathSpot LandingSpot;
        public float DeathAt;
        public int LastLives;
        public int LowLives;
        public readonly int[] PressFrames = new int[10];
        public readonly int[] ReleaseFrames = new int[10];
        public readonly bool[] Bare = new bool[10];
        public readonly bool[] Forcing = new bool[10];
        public readonly bool[] Prev = new bool[10];
        public NavPath Path;
        public GridPoint PathTo;
        public bool PathFull;
        public bool[] PathSolid, PathFloor;
        public bool Repath = true;
        public int Furthest;
        public bool Advanced;
        public bool EndTried;
        public float ProgressAt;
        public int StuckLevel;
        public float StepUntil;
        public float StepStart;
        public int StuckIndex = -1;
        public Vector2 StuckPos;
        public Vector2 StuckGoal;
        public Vector2 ProgressGoal;
        public float BestLeft;
        public readonly List<Vector3> RouteBests = new List<Vector3>();
        public float BestAt;
        public float StuckGoalDist;
        public int ResumeLevel;
        public int ResumeIndex = -1;
        public float ResumeAt = -100f;
        public int TurnFrames;
        public int TurnDir;
        public float LastSpecialAt = -100f;
        public readonly Dictionary<string, bool> StatePrev = new Dictionary<string, bool>();
        public float TunnelStart = -1f;
        public Cab RideCab;
        public int RideDir;
        public float RideAt, RideCheckAt;
        public Cab RefusedCab;
        public float RefusedUntil;
        public ZipLine ZipOn;
        public float ZipX, ZipMovedAt;
    }

    private int[] players = { 0 };
    private float timeoutSec = 240f;
    private float durationSec;
    private int livesAtStart = 2;
    private string forceDeath = "auto";
    private float forceDeathAt = -1f;
    private List<string> required = new List<string>();
    private bool exerciseAll;
    private bool direct;
    private bool survey;
    private Dictionary<string, string> argsEcho = new Dictionary<string, string>();

    private string phase = "armed";
    private float gameNow;
    private float frameStep;
    private float realNow;
    private bool driveStarted;
    private string armWait;
    private object armedHero;
    private float armStartReal;
    private float nextArmCheck;
    private float driveStartTime;
    private float spawnSeenAt = -1f;
    private float cutscenePressedAt = -100f;
    private int cutscenePresses;
    private object runHero;
    private readonly List<Driven> driven = new List<Driven>();
    private string outcome;
    private string outcomeDetail;
    private bool helicopterVictory;
    private bool assisted;
    private readonly int[] actionCounts = new int[4];
    private readonly bool[] actionForced = new bool[4];
    private readonly List<CharRecord> characters = new List<CharRecord>();
    private readonly List<KitHold> holds = new List<KitHold>();
    private KitHold hold;
    private readonly bool[] rescuesHeld = new bool[4];
    private readonly bool[] rescueBlocked = new bool[4];
    private int actionsSinceSwap;
    private bool swapped;
    private bool coverageForced;
    private bool deathForced;
    private float deathForcedAt = -1f;
    private bool gibFallback;
    private bool forcedDeathSeen;
    private bool forcedRespawnSeen;
    private int forcedLivesBefore;
    private int naturalDeaths;
    private string deathDetail = "no death";
    private float furthestX;
    private float startX;
    private Vector2 startPos;
    private string progressTarget;
    private Vector2 progressTargetPos;
    private float progressStartDist;
    private float progressRemaining;
    private Vector2 lastRouteTarget;
    private bool hasRouteTarget;
    private bool patrolling;
    private Vector2 patrolAnchor;
    private int patrolBack;
    private bool patrolAway;
    private float patrolFlipAt;
    private readonly Dictionary<int, Unit> seenEnemies = new Dictionary<int, Unit>();
    private readonly HashSet<int> killedEnemies = new HashSet<int>();
    private readonly HashSet<int> despawnedEnemies = new HashSet<int>();
    private bool directCall;
    private int lastMechFrame = -1;
    private object lastMechInstance;
    private string lastMechKind;
    private float nextEnemyScan;
    private readonly List<object> events = new List<object>();
    private readonly List<object> stuckEvents = new List<object>();
    private Dictionary<string, object> context;
    private Dictionary<string, object> surveyBlock;

    private readonly Dictionary<string, int> found = new Dictionary<string, int>();
    private readonly Dictionary<string, Dictionary<string, object>> exercised = new Dictionary<string, Dictionary<string, object>>();
    private readonly Dictionary<string, int> unknownDoodads = new Dictionary<string, int>();
    private readonly Dictionary<string, int> unplacedDoodads = new Dictionary<string, int>();
    private readonly List<Mech> mechs = new List<Mech>();
    private readonly List<object> missed = new List<object>();
    private Mech mechTarget;
    private float mechTargetUntil;
    private float mechPickedAt;
    private int mechStuckMark;
    private float mechBestDist;
    private float mechArrivedAt = -1f;
    private float nextMechPick;
    private int flagsTotal;
    private int lastFlagsActivated;
    private int lastFreed;
    private FieldInfo isFinalField;
    private bool finalGoal;
    private CheckPoint steerFlag;
    private CheckPoint nextFlag;
    private HeroLevelExitPortal portal;
    private float nextPortalLook;
    private Trigger exitTrigger;
    private int triggerLookFrame = -1;
    private bool boxSearched;
    private bool offRoute, exitAbove, exitSwitch;
    private Vector2? boxCell;
    private ZipLine exitZip;
    private Vector2 exitZipStand;
    private float zipLaunchAt = -1f;
    private float zipRestUntil;
    private float edgeY = float.NaN;
    private readonly List<Vector2> tunnelReps = new List<Vector2>();
    private readonly List<Cab> cabs = new List<Cab>();
    private readonly List<DoodadFloorGrating> gratings = new List<DoodadFloorGrating>();
    private readonly List<Spikes> spikes = new List<Spikes>();
    private readonly List<SawBlade> blades = new List<SawBlade>();
    private static readonly FieldInfo BladeDetachedField = AccessTools.Field(typeof(SawBlade), "hasDetached");
    private static readonly FieldInfo ElevatorMovingField = AccessTools.Field(typeof(Elevator), "moving");
    private static readonly FieldInfo ElevatorCeilingField = AccessTools.Field(typeof(Elevator), "ceilingY");
    private static readonly FieldInfo ElevatorFloorField = AccessTools.Field(typeof(Elevator), "floorY");

    public void Configure(Dictionary<string, string> args)
    {
        argsEcho = args;
        string v;
        if (args.TryGetValue("players", out v) && v.Trim().Length > 0)
        {
            var list = new List<int>();
            foreach (var part in v.Split(','))
            {
                int n;
                if (int.TryParse(part.Trim(), out n) && n >= 0 && n <= 3 && !list.Contains(n)) list.Add(n);
            }
            if (list.Count > 0) players = list.ToArray();
        }
        timeoutSec = ParseFloat(args, "timeoutSec", 240f);
        durationSec = ParseFloat(args, "durationSec", 0f);
        livesAtStart = (int)ParseFloat(args, "livesAtStart", 2f);
        if (args.TryGetValue("forceDeath", out v) && v.Trim().Length > 0) forceDeath = v.Trim().ToLowerInvariant();
        if (args.TryGetValue("requireMechanics", out v))
        {
            foreach (var part in v.Split(','))
            {
                string k = part.Trim();
                if (k.Length > 0 && !required.Contains(k)) required.Add(k);
            }
        }
        exerciseAll = ParseBool(args, "exerciseAll");
        direct = ParseBool(args, "direct");
        survey = ParseBool(args, "survey");
        if (durationSec > 0f) forceDeath = "off";
        float seconds;
        if (forceDeath == "auto") forceDeathAt = 0f;
        else if (float.TryParse(forceDeath, NumberStyles.Float, CultureInfo.InvariantCulture, out seconds)) forceDeathAt = seconds;
        else forceDeathAt = -1f;

        armStartReal = realNow;
        armedHero = HeroController.Instance;
        isFinalField = AccessTools.Field(typeof(CheckPoint), "isFinal");
    }

    private static float ParseFloat(Dictionary<string, string> args, string key, float fallback)
    {
        string v;
        float f;
        if (args.TryGetValue(key, out v) && float.TryParse(v.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out f)) return f;
        return fallback;
    }

    private static bool ParseBool(Dictionary<string, string> args, string key)
    {
        string v;
        return args.TryGetValue(key, out v) && (v.Trim().ToLowerInvariant() == "true" || v.Trim() == "1");
    }

    private void Update()
    {
        if (phase == "done")
        {
            // Utility Mod's disableEnemySpawn back on in the finished level makes a spawn return null, which HellDogEgg.MakeEffects dereferences
            if (runHero == null || !ReferenceEquals(HeroController.Instance, runHero) || !LevelSelectionController.CurrentlyInGame) ScenarioLevelRun.RestoreSettings();
            return;
        }
        var hero = HeroController.Instance;
        bool cutscene = PauseController.pauseStatus == PauseStatus.CutscenePause && hero != null && (phase == "armed" ? !ReferenceEquals(hero, armedHero) : ReferenceEquals(hero, runHero));
        if (PauseController.Paused && !cutscene) return;
        // TestVanDammeAnim.SetDeltaTime caps a bro's step at 0.0334 s of scaled time, so below 30 fps he covers less ground than the frames' time
        frameStep = Mathf.Clamp(Time.deltaTime, 0f, MaxFrameStep);
        gameNow += frameStep;
        realNow += Time.unscaledDeltaTime;
        try
        {
            if (cutscene)
            {
                if (phase == "armed" && realNow - armStartReal > ArmTimeoutSec)
                {
                    Finish("error", "a cutscene still held the game " + ArmTimeoutSec + " s after arming");
                    return;
                }
                if (phase == "driving" && Elapsed() >= (durationSec > 0f ? durationSec : timeoutSec))
                {
                    Finish(durationSec > 0f ? "duration" : "timeout", "a cutscene held the game");
                    return;
                }
                foreach (var d in driven) HoldTimers(d);
                // The game ignores a skip pressed in a cutscene's first second (SkippableCutsceneControl.delayBeforeSkippable)
                if (realNow - cutscenePressedAt < CutsceneRepressSec) return;
                cutscenePressedAt = realNow;
                cutscenePresses++;
                // A hold lasts at least a frame, and the inspector reads Start as pressed on its first
                var reply = Unity_Inspector_Mod.InputSimulator.StartPlan(new Newtonsoft.Json.Linq.JObject
                    { ["action"] = "start", ["duration"] = 1, ["player"] = players[0] }, ScenarioLevelRun.InputOwner) as Newtonsoft.Json.Linq.JObject;
                bool pending = reply != null && reply["pending"] != null && reply["pending"].Type == Newtonsoft.Json.Linq.JTokenType.Boolean && (bool)reply["pending"];
                if (!pending) ScenarioLevelRun.NoteError("start press to skip a cutscene refused: " + (reply == null ? "no reply" : reply.ToString(Newtonsoft.Json.Formatting.None)));
                AddEvent("cutscene", "CutscenePause in phase " + phase + ": start pressed (" + cutscenePresses + ")");
            }
            else if (phase == "armed") TickArmed();
            else if (phase == "settling") TickSettling();
            else if (phase == "driving") TickDriving();
        }
        catch (Exception e)
        {
            ScenarioLevelRun.NoteError(e.GetType().Name + ": " + e.Message);
            Finish("error", "runner threw: " + e.Message);
        }
    }

    private float Elapsed()
    {
        return gameNow - driveStartTime;
    }

    private float T()
    {
        return Mathf.Round((gameNow - driveStartTime) * 10f) / 10f;
    }

    private void TickArmed()
    {
        if (realNow - armStartReal > ArmTimeoutSec)
        {
            Finish("error", (armWait ?? "no level with a spawned hero") + " within " + ArmTimeoutSec + " s of arming");
            return;
        }
        if (realNow < nextArmCheck) return;
        nextArmCheck = realNow + 0.25f;
        var hero = HeroController.Instance;
        if (hero == null || ReferenceEquals(hero, armedHero) || Map.Instance == null || !LevelSelectionController.CurrentlyInGame) return;
        var waiting = new List<string>();
        foreach (int n in players)
        {
            var p = HeroController.players[n];
            if (!HeroController.IsPlaying(n)) waiting.Add("player " + n + " is not playing");
            else if (p == null || !p.IsAliveAndSpawnedHero()) waiting.Add("player " + n + " has no spawned hero");
        }
        if (waiting.Count > 0)
        {
            armWait = "a level loaded, but " + string.Join(" and ", waiting.ToArray());
            return;
        }
        if (!survey && GameModeController.IsHardcoreMode)
        {
            Finish("error", "the level is on an IronBro save, whose lives and dead bros a run would write; only survey=true runs there");
            return;
        }
        runHero = hero;
        phase = "settling";
        spawnSeenAt = gameNow;
    }

    private void TickSettling()
    {
        // CheckPoint marks itself final on its first Update, so the scan waits after the spawn
        if (gameNow - spawnSeenAt < 1.5f) return;
        driveStartTime = gameNow;
        driveStarted = true;
        context = BuildContext();
        Scan();
        var first = HeroController.players[0];
        if (first != null && first.character != null) ScenarioLevelRun.StartBro = Unity_Inspector_Mod.SwapBrosIntegration.GetLiveBroName(first.character);
        if (survey)
        {
            surveyBlock = BuildSurvey();
            Finish("survey", null);
            return;
        }
        foreach (int n in players)
        {
            var d = new Driven { N = n };
            var ch = HeroController.players[n].character;
            if (ch == null)
            {
                Finish("error", "player " + n + " has no character when driving starts");
                return;
            }
            d.LastChar = ch;
            d.LastCharObj = ch;
            d.ProgressAt = d.BestAt = gameNow;
            d.BestLeft = float.MaxValue;
            Agent(ch);
            NewRecord(d, ch, "start");
            driven.Add(d);
            if (livesAtStart > 0) HeroController.SetLives(n, livesAtStart);
            d.LastLives = HeroController.players[n].Lives;
            ScenarioLevelRun.Owned[n] = true;
        }
        startX = furthestX = driven[0].LastChar.X;
        startPos = new Vector2(startX, driven[0].LastChar.Y);
        lastFlagsActivated = CountFlagsActivated();
        lastFreed = CountFreed();
        phase = "driving";
        ScenarioLevelRun.Phase = "driving";
        ScenarioLevelRun.Log("driving players " + string.Join(",", players.Select(p => p.ToString()).ToArray()));
    }

    private void TickDriving()
    {
        if (!ReferenceEquals(HeroController.Instance, runHero) || !LevelSelectionController.CurrentlyInGame)
        {
            Finish("level-failed", "the level was left or reloaded before it finished");
            return;
        }
        if (LevelFinished()) return;

        float limit = durationSec > 0f ? durationSec : timeoutSec;
        if (Elapsed() >= limit)
        {
            Finish(durationSec > 0f ? "duration" : "timeout", null);
            return;
        }

        if (!coverageForced && (Elapsed() >= limit * 0.6f || (durationSec <= 0f && ExitNear()))) ForceCoverage();

        string deathWhy = null;
        try
        {
            MarkHazards();
            foreach (var d in driven) TickPlayer(d);
            if (!deathForced && forceDeath == "auto")
            {
                // Player.WorkOutSpawnScenario respawns a bro at checkPointStart (the last flag, else the hero transport's drop-off, else Map.FindStartLocation), airdropped
                // above it for an airdrop flag, or at the first other live player when no player stands by the current flag and it is no airdrop flag
                int flag = HeroController.GetCurrentCheckPointID();
                Vector2 near = Vector2.zero, at;
                bool airdrop = false;
                at = HeroController.IsPlayerNearbyActivatedCheckPoint(ref near, ref airdrop) || Map.IsCheckPointAnAirdrop(flag)
                    ? (Vector2)HeroController.GetCheckPointPosition(driven[0].N, Map.IsCheckPointAnAirdrop(flag)) : HeroController.GetFirstPlayerPosition(driven[0].N);
                int c = Map.GetCollumn(at.x), r = Mathf.Min(Map.GetRow(at.y), Map.Height - 2);
                while (r > 0 && !Floor(c, r - 1)) r--;
                bool safe = Standable(c, r);
                if (safe || coverageForced)
                    deathWhy = "respawn point " + Mathf.Round(at.x) + "," + Mathf.Round(at.y) + (safe ? " over standable ground" : " over no standable ground, the exit near or 60% of the budget spent");
            }
        }
        finally
        {
            ClearHazards();
        }
        if (livesAtStart > 0)
        {
            foreach (var d in driven)
            {
                var p = HeroController.players[d.N];
                if (p == null || p.Lives >= livesAtStart) continue;
                HeroController.SetLives(d.N, livesAtStart);
                d.LastLives = p.Lives;
            }
        }
        TickHold();

        TrackFlagsAndRescues();
        if (gameNow >= nextEnemyScan) { nextEnemyScan = gameNow + 0.5f; ScanEnemies(); }
        if (!deathForced && forceDeathAt >= 0f && Elapsed() >= forceDeathAt && (forceDeath != "auto" || deathWhy != null)) TryForceDeath(deathWhy);
        if (deathForced && !forcedDeathSeen && !gibFallback && gameNow - deathForcedAt > 1f) GibFallback();
    }

    private void MarkHazards()
    {
        MarkSolid(null, 0f);
        foreach (var s in spikes) if (s != null && !s.destroyed && s.impaleHeroes) ScenarioLevelRun.Spiked.Add((s.collumn << 16) | s.row);
        float w = 0f, h = 0f;
        foreach (var d in driven) if (d.LastChar != null) { w = Mathf.Max(w, d.LastChar.width); h = Mathf.Max(h, d.LastChar.height); }
        foreach (var b in blades)
        {
            if (b == null || b.isDead || b.hidden || !b.gameObject.activeInHierarchy || (bool)BladeDetachedField.GetValue(b)) continue;
            // SawBlade.Update's four Map.HitUnits probes reach a bro whose feet are within 18 + width across, 19 + 1.5 height below and 11 + height / 2 above the blade
            float x0 = b.X - 18f - w, x1 = b.X + 18f + w, y0 = b.Y - 19f - 1.5f * h, y1 = b.Y + 11f + h / 2f;
            for (int c = Map.GetCollumn(x0) - 1; c <= Map.GetCollumn(x1) + 1; c++)
                for (int r = Map.GetRow(y0) - 1; r <= Map.GetRow(y1) + 1; r++)
                    if (c * 16f + 8f > x0 && c * 16f - 8f < x1 && r * 16f + 8f > y0 && r * 16f - 8f < y1) ScenarioLevelRun.Bladed.Add((c << 16) | r);
        }
    }

    private static void ClearHazards()
    {
        ScenarioLevelRun.Solid.Clear();
        ScenarioLevelRun.Spiked.Clear();
        ScenarioLevelRun.Bladed.Clear();
    }

    private bool LevelFinished()
    {
        bool finished;
        try { finished = GameModeController.IsLevelFinished(); }
        catch { return false; }
        if (!finished) return false;
        LevelResult result = GameModeController.GetLevelResult();
        if (result == LevelResult.Success)
        {
            try { helicopterVictory = GameModeController.IsHelicopterVictory(); } catch { }
            if (helicopterVictory) RecordExercise("helicopter", "walk", null);
            HoldOutcome();
            Finish("finished", null);
        }
        else
        {
            Finish("level-failed", "level finished with " + result);
        }
        return true;
    }

    private static readonly FieldInfo WinTimerField = AccessTools.Field(typeof(GameModeController), "winTimer");

    private static void HoldOutcome()
    {
        if (WinTimerField == null) { ScenarioLevelRun.NoteError("no GameModeController.winTimer to hold the level's outcome"); return; }
        // The outcome of a won world-map level writes the save: the territory's start level, a finished campaign
        WinTimerField.SetValue(GameModeController.Instance, 999999f);
    }

    internal bool HoldsSave()
    {
        if (runHero == null) return phase != "done";
        var hero = HeroController.Instance;
        return hero != null && ReferenceEquals(hero, runHero);
    }

    private void TickPlayer(Driven d)
    {
        bool[] want = ScenarioLevelRun.Desired[d.N];
        Array.Clear(want, 0, 10);
        var player = HeroController.players[d.N];
        TestVanDammeAnim bro = player == null ? null : player.character;
        TrackCharacter(d, player, bro);

        // A piloting bro is disabled and the mech reads the player's input
        TestVanDammeAnim mech = bro == null || bro.health <= 0 ? null : bro.pilottedUnit as TestVanDammeAnim;
        if (mech == null && (bro == null || bro.health <= 0 || !bro.enabled || bro.isOnHelicopter))
        {
            if (bro != null && !bro.enabled && d.TunnelStart < 0f && IsTransported(bro)) d.TunnelStart = gameNow;
            HoldTimers(d);
            ApplyPulses(d, null, want);
            return;
        }
        TestVanDammeAnim body = mech ?? bro;
        if (d.TunnelStart >= 0f)
        {
            Dictionary<string, object> ride;
            if (exercised.TryGetValue("wormTunnel", out ride)) ride["rideSeconds"] = gameNow - d.TunnelStart;
            else RecordExercise("wormTunnel", "walk", new Dictionary<string, object> { { "rideSeconds", gameNow - d.TunnelStart } });
            d.TunnelStart = -1f;
        }

        if (d == driven[0])
        {
            furthestX = Mathf.Max(furthestX, body.X);
            TrackProgress(body);
        }
        var rec = d.Record;
        if (rec != null && !rec.Ended && ReferenceEquals(bro, rec.Char)) TrackKit(rec, bro);

        ReadMechanicStates(d, bro);

        if (!ScenarioLevelRun.InputAllowed(player))
        {
            HoldTimers(d);
            return;
        }
        if (mech != null) Agent(mech);

        Vector2 goal = Goal(body, d == driven[0]);
        int dir = Mathf.Abs(goal.x - body.X) < 6f ? 0 : (goal.x > body.X ? 1 : -1);

        DeathSpot spot = mech == null && bro.attachedToZipline == null
            ? d.Loops.FirstOrDefault(l => l.Holds(bro.X, bro.Y) && (l.Fell || !l.Holds(goal.x, goal.y)) && gameNow >= l.RetryAt && (l.X - bro.X) * (goal.x >= l.X ? 1 : -1) > -8f) : null;
        if (spot != null)
        {
            if (spot.Holds(d.LastDeathX, d.LastDeathY))
            {
                d.LastDeathX = d.LastDeathY = float.NaN;
                d.DeathRepeats = 0;
            }
            bool landedFull;
            if (Teleport(d, bro, goal, Map.GetCollumn(spot.X), goal.x >= spot.X ? 1 : -1, 16, int.MaxValue, spot.StuckIndex, out landedFull)) d.LandingSpot = spot;
            spot.RetryAt = gameNow + StuckWindowSec;
            ApplyPulses(d, body, want);
            return;
        }

        bool riding = false;
        Cab cab = null;
        if (mech == null)
        {
            foreach (var c in cabs)
            {
                if (c.E == null || !c.E.gameObject.activeInHierarchy || (c == d.RefusedCab && gameNow < d.RefusedUntil)) continue;
                if (InCab(c, bro) || (bro.IsOnGround() && Mathf.Abs(bro.X - c.E.X) < c.HalfW + 48f && Mathf.Abs(bro.Y - (c.E.Y + c.FloorTopDy)) < 8f)) cab = c;
            }
        }
        if (cab == null || (mechTarget != null && ReferenceEquals(mechTarget.Target, cab.E))) d.RideCab = null;
        else if ((bool)ElevatorMovingField.GetValue(cab.E))
        {
            if (InCab(cab, bro))
            {
                d.ProgressAt = d.BestAt = gameNow;
                d.RideCab = null;
                riding = true;
            }
        }
        else
        {
            if (cab != d.RideCab || gameNow >= d.RideCheckAt)
            {
                if (cab != d.RideCab) d.RideAt = gameNow;
                d.RideCab = cab;
                d.RideCheckAt = gameNow + 1f;
                int lastDir = d.RideDir;
                d.RideDir = 0;
                var caps = bro.GetComponent<PathAgent>().capabilities;
                var to = new GridPoint(Mathf.Clamp(Map.GetCollumn(goal.x), 1, RightCol()), Map.GetRow(goal.y + 4f));
                int cabCol = Map.GetCollumn(cab.E.X);
                int fromRow = InCab(cab, bro) ? Map.GetRow(cab.E.Y + cab.FloorTopDy + 1f) : bro.row;
                bool full;
                float bestCost = PathCost(Search(new GridPoint(bro.collumn, fromRow), to, caps, out full, null), to);
                for (int rideDir = -1; rideDir <= 1; rideDir += 2)
                {
                    if ((rideDir > 0 ? cab.Up : cab.Down) == null) continue;
                    float stop = Stop(cab.E, rideDir);
                    // A ride no higher than a held jump's lift is never his way on
                    if (Mathf.Abs(stop - cab.E.Y) <= JumpLiftPx) continue;
                    MarkSolid(cab, stop);
                    float cost = PathCost(Search(new GridPoint(cabCol, Map.GetRow(stop + cab.FloorTopDy + 1f)), to, caps, out full, null), to)
                        + Mathf.Abs(bro.collumn - cabCol) + 4f;
                    if (cost < bestCost) { bestCost = cost; d.RideDir = rideDir; }
                }
                MarkSolid(null, 0f);
                if (lastDir == 0 && d.RideDir != 0) d.RideAt = gameNow;
            }
            if (d.RideDir != 0 && gameNow - d.RideAt > 4f)
            {
                d.RefusedCab = cab;
                d.RefusedUntil = gameNow + 10f;
                d.RideCab = null;
            }
            else if (d.RideDir != 0)
            {
                float dx = (d.RideDir > 0 ? cab.Up : cab.Down).transform.position.x - bro.X;
                if (Mathf.Abs(dx) < 8f && bro.IsOnGround()) Press(d, Melee, 3);
                else Hold(want, dx > 0f ? 1 : -1);
                riding = true;
            }
        }
        bool zipping = false;
        int zipAlong = 0;
        ZipLine line = riding || mech != null ? null : bro.attachedToZipline;
        if (line != null)
        {
            zipping = true;
            Vector3 a = line.fromAnchorPoint, b = line.toAnchorPoint;
            // ZipLine.Update slides a rider from fromAnchorPoint to toAnchorPoint, but along a level line the way his ziplineDirection holds, which is 0 once he climbs
            List<float> dirs = line.ziplineDirection;
            int at = line.attachedUnits.IndexOf(bro);
            float travel = !line.IsHorizontalZipline ? 1f : at < 0 ? 0f : dirs[at];
            // A rider hangs about 16 below the line (ZipLine.ziplineYBend)
            Vector2 here = new Vector2(bro.X, bro.Y), end = (Vector2)(travel < 0f ? a : b) - new Vector2(0f, 16f), ahead = end - here;
            Trigger box = ExitTrigger();
            int c0 = 0, r0 = 0, c1 = -1, r1 = -1;
            if (box != null) Box(box, out c0, out r0, out c1, out r1);
            int gc = Map.GetCollumn(goal.x), gr = Map.GetRow(goal.y);
            bool boxGoal = box != null && (ReferenceEquals(line, exitZip) || (gc >= c0 && gc <= c1 && gr >= r0 && gr <= r1));
            bool toward = false;
            int samples = Mathf.Max(1, Mathf.CeilToInt(ahead.magnitude / 16f));
            for (int i = 1; i <= samples && travel != 0f && !toward; i++)
            {
                Vector2 p = here + ahead * ((float)i / samples);
                int c = Map.GetCollumn(p.x), r = Map.GetRow(p.y);
                toward = (boxGoal && c >= c0 && c <= c1 && r >= r0 && r <= r1) || Vector2.Distance(p, goal) < Vector2.Distance(here, goal) - 16f;
            }
            if (!ReferenceEquals(d.ZipOn, line) || Mathf.Abs(bro.X - d.ZipX) > 8f) { d.ZipOn = line; d.ZipX = bro.X; d.ZipMovedAt = gameNow; }
            if (toward && gameNow - d.ZipMovedAt < StuckWindowSec)
            {
                // Jump or Down lets go of a zipline, and a press back along it climbs back
                d.PressFrames[Jump] = d.PressFrames[Down] = 0;
                zipAlong = end.x > here.x ? 1 : -1;
            }
            else if (d.PressFrames[Down] == 0 && d.ReleaseFrames[Down] == 0)
            {
                Press(d, Down, Frames(ZipDropSec));
                AddEvent("zipline", "player " + d.N + " let go at " + Mathf.Round(bro.X) + "," + Mathf.Round(bro.Y) + (toward ? ": no progress along it in " + StuckWindowSec + " s" : ": it leads away from the goal"));
            }
        }
        else if (!riding && mech == null && exitZip != null && ExitTrigger() != null)
        {
            Vector3 a = exitZip.fromAnchorPoint, b = exitZip.toAnchorPoint;
            // ZipLine.ShouldUnitAttach takes a unit falling through 16 below the line between its anchors
            float attachY = Mathf.Lerp(a.y, b.y, Mathf.Clamp01((bro.X - a.x) / (b.x - a.x))) - 16f;
            if (Mathf.Abs(bro.X - a.x) > JumpReachPx || (bro.Y < attachY && !(bro.IsOnGround() && attachY - bro.Y < JumpLiftPx)) || gameNow < zipRestUntil) zipLaunchAt = -1f;
            else if (zipLaunchAt >= 0f && gameNow - zipLaunchAt > ZipLaunchSec)
            {
                zipLaunchAt = -1f;
                zipRestUntil = gameNow + ZipLaunchSec;
                AddEvent("exit-zipline", "player " + d.N + " not on the zipline after " + Mathf.Round(ZipLaunchSec * 10f) / 10f + " s at its anchor; walking for as long");
            }
            else
            {
                if (zipLaunchAt < 0f) zipLaunchAt = gameNow;
                Hold(want, b.x > a.x ? 1 : -1);
                if (bro.IsOnGround()) Press(d, Jump, JumpFrames());
                zipping = true;
            }
        }
        if (zipping) d.ProgressAt = gameNow;
        else if (!riding)
        {
            var to = new GridPoint(Mathf.Clamp(Map.GetCollumn(goal.x), 1, RightCol()), Map.GetRow(goal.y + 4f));
            int col = body.collumn, row = body.row;
            List<PathPoint> pts = d.Path == null ? null : d.Path.points;
            bool repath = d.Repath || pts == null || Mathf.Abs(to.collumn - d.PathTo.collumn) > 1 || Mathf.Abs(to.row - d.PathTo.row) > 1;
            if (!repath && body.IsOnGround())
            {
                bool near = false;
                for (int i = d.Furthest; i < pts.Count && !near; i++) near = Mathf.Abs(pts[i].collumn - col) <= 1 && Mathf.Abs(pts[i].row - row) <= 1;
                repath = !near;
            }
            for (int i = d.Furthest; !repath && i < pts.Count; i++)
                repath = Map.IsBlockSolid(pts[i].collumn, pts[i].row) != d.PathSolid[i] || Map.IsBlockSolid(pts[i].collumn, pts[i].row - 1) != d.PathFloor[i];
            d.Advanced = false;
            // A* from mid-air, as on an airdrop, takes no fall longer than maxDropDistance
            if (repath && (body.IsOnGround() || body.actionState == ActionState.ClimbingLadder))
            {
                bool full;
                NavPath path = Search(new GridPoint(col, row), to, Agent(body).capabilities, out full, null);
                if (path == null)
                {
                    path = new NavPath();
                    path.points.Add(new PathPoint(new GridPoint(col, row), 0f));
                }
                pts = path.points;
                d.Path = path;
                d.PathTo = to;
                d.PathFull = full;
                d.PathSolid = pts.Select(p => Map.IsBlockSolid(p.collumn, p.row)).ToArray();
                d.PathFloor = pts.Select(p => Map.IsBlockSolid(p.collumn, p.row - 1)).ToArray();
                d.Furthest = 0;
                d.EndTried = false;
                d.Repath = false;
                d.ProgressAt = gameNow;
                repath = false;
                if (Vector2.Distance(goal, d.ProgressGoal) > 32f)
                {
                    int was = d.RouteBests.FindIndex(g => Vector2.Distance(g, d.ProgressGoal) <= 32f);
                    if (was >= 0) d.RouteBests.RemoveAt(was);
                    if (d.BestLeft < float.MaxValue) d.RouteBests.Add(new Vector3(d.ProgressGoal.x, d.ProgressGoal.y, d.BestLeft));
                    // A goal flipping back within three goal changes keeps its best, so the flip can't hide a stall
                    if (d.RouteBests.Count > 3) d.RouteBests.RemoveAt(0);
                    int known = d.RouteBests.FindIndex(g => Vector2.Distance(g, goal) <= 32f);
                    d.ProgressGoal = goal;
                    d.BestLeft = known >= 0 ? d.RouteBests[known].z : float.MaxValue;
                }
                if (!full && finalGoal && d == driven[0])
                {
                    CheckPoint next = null;
                    foreach (var cp in Map.checkPoints)
                    {
                        if (cp == null || cp.activated || (bool)isFinalField.GetValue(cp)) continue;
                        if (next == null || (cp.X - body.X) * (cp.X - body.X) + (cp.Y - body.Y) * (cp.Y - body.Y) < (next.X - body.X) * (next.X - body.X) + (next.Y - body.Y) * (next.Y - body.Y)) next = cp;
                    }
                    if (next != null)
                    {
                        steerFlag = next;
                        AddEvent("steer", "no full path to the final flag's cell " + to.collumn + "," + to.row + " from " + col + "," + row + "; steering by the flag at "
                            + Mathf.Round(next.X) + "," + Mathf.Round(next.Y));
                    }
                }
            }
            else if (pts != null)
            {
                for (int i = d.Furthest + 1; i < pts.Count; i++)
                {
                    if (pts[i].collumn != col || pts[i].row != row) continue;
                    d.Furthest = i;
                    d.Advanced = true;
                    d.ProgressAt = gameNow;
                    break;
                }
            }
            if (!repath && pts != null)
            {
                PathPoint end = pts[pts.Count - 1];
                float left = end.gValue - pts[d.Furthest].gValue + Mathf.Abs(end.collumn - d.PathTo.collumn) + Mathf.Abs(end.row - d.PathTo.row);
                if (d.BestLeft == float.MaxValue) d.BestLeft = left;
                else if (left < d.BestLeft - 1f)
                {
                    d.BestLeft = left;
                    d.BestAt = gameNow;
                }
            }
            if (offRoute)
            {
                d.ProgressAt = d.BestAt = gameNow;
                EndStuck(d);
            }
            bool ended = !repath && pts != null && !d.PathFull && !d.EndTried && d.Furthest == pts.Count - 1;
            if (offRoute || !StuckStep(d, body, mech != null, goal, dir, ended, want))
            {
                Move(d, body, goal, dir, want);
                UseMechanicOnArrival(d, body, want);
                if (exitAbove && dir == 0 && body.IsOnGround()) Press(d, Jump, JumpFrames());
                if (exitSwitch && dir == 0 && body.IsOnGround() && Mathf.Abs(goal.y - body.Y) < 24f) Press(d, Melee, 3);
            }
        }
        // A forced jump would let go of a zipline
        if (coverageForced && bro.attachedToZipline == null)
        {
            for (int i = 0; i < ActionIndex.Length; i++)
            {
                int a = ActionIndex[i];
                if (actionCounts[i] > 0 || d.PressFrames[a] > 0 || d.ReleaseFrames[a] > 0) continue;
                Press(d, a, a == Jump ? JumpFrames() : 3);
                d.Forcing[a] = true;
            }
        }
        Combat(d, body, want);
        if (hold != null && hold.Player == d.N && hold.Rec == d.Record) DriveHold(d, bro, want);
        ApplyPulses(d, body, want);
        if (zipAlong != 0)
        {
            want[Jump] = want[Down] = false;
            if (zipAlong > 0) want[Left] = false; else want[Right] = false;
        }
        // Fire cancels a running special for some custom bros, refunding its ammo
        if (want[Special] || (rec != null && !rec.Ended && rec.Special.On)) want[Fire] = false;
        CountActions(d, want);
    }

    private void TrackCharacter(Driven d, Player player, TestVanDammeAnim bro)
    {
        // A destroyed character compares equal to null but keeps its reference, so the change is tested on the live one.
        object live = bro == null ? null : (object)bro;
        int lives = player == null ? 0 : player.Lives;
        bool livesLost = lives < d.LastLives;
        d.LastLives = lives;
        if (d.DeathRecorded && lives < d.LowLives) d.LowLives = lives;
        if (!d.DeathRecorded && d.LastCharObj != null
            && ((live != null && (bro.health <= 0 || bro.actionState == ActionState.Dead)) || live == null || livesLost))
        {
            d.DeathRecorded = true;
            d.DeathAt = gameNow;
            d.LowLives = lives;
            EndRecord(d, "died");
            d.ForcedPending = deathForced && !forcedDeathSeen && d == driven[0];
            if (d.ForcedPending) forcedDeathSeen = true;
            else
            {
                naturalDeaths++;
                TestVanDammeAnim dead = live != null ? bro : d.LastChar;
                if (!ReferenceEquals(dead, null)) JudgeLanding(d, "died", new Vector2(dead.X, dead.Y));
                NoteNaturalDeath(d, dead);
            }
            string how = live == null ? "character destroyed" : (bro.health <= 0 || bro.actionState == ActionState.Dead ? bro.GetType().Name + " died" : "a life was lost");
            AddEvent("death", "player " + d.N + " " + how + (d.ForcedPending ? " (forced)" : "") + ", lives " + lives);
        }
        if (ReferenceEquals(live, d.LastCharObj)) return;
        if (live == null)
        {
            d.LastCharObj = null;
            d.LastChar = null;
            return;
        }
        if (!player.IsAliveAndSpawnedHero()) return;

        if (d.DeathRecorded)
        {
            float delay = gameNow - d.DeathAt;
            if (d.ForcedPending)
            {
                forcedRespawnSeen = true;
                d.ForcedPending = false;
                deathDetail = "forced death at " + Mathf.Round((d.DeathAt - driveStartTime) * 10f) / 10f + " s, respawned as " + bro.GetType().Name
                    + " after " + Mathf.Round(delay * 10f) / 10f + " s, lives " + forcedLivesBefore + " -> " + d.LowLives
                    + (d.LowLives < forcedLivesBefore ? " (a life lost)" : " (no life lost)");
            }
            AddEvent("respawn", "player " + d.N + " as " + bro.GetType().Name + " after " + Mathf.Round(delay * 10f) / 10f + " s");
        }
        else
        {
            swapped = true;
            actionsSinceSwap = 0;
            AddEvent("swap", "player " + d.N + " character changed without a death: " + (d.LastChar == null ? "none" : d.LastChar.GetType().Name)
                + " -> " + bro.GetType().Name + ", lives " + lives);
            EndRecord(d, "was swapped out for " + DisplayName(bro));
        }
        NewRecord(d, bro, d.DeathRecorded ? "respawn" : "swap");
        if (d == driven[0])
        {
            mechArrivedAt = -1f;
            if (d.DeathRecorded && mechTarget != null && !mechTarget.Used && !mechTarget.NoRetry && mechTarget.Retries++ < 2)
            {
                mechTarget.Attempted = false;
                mechTarget = null;
            }
        }
        d.DeathRecorded = false;
        d.LastCharObj = bro;
        d.LastChar = bro;
        d.ProgressAt = d.BestAt = gameNow;
        d.BestLeft = float.MaxValue;
        d.RouteBests.Clear();
        EndStuck(d);
        d.Repath = true;
        Agent(bro);
    }

    private static readonly FieldInfo TransportedField = AccessTools.Field(typeof(AssMouthTransportWrapper), "transportedObject");

    private static bool IsTransported(TestVanDammeAnim bro)
    {
        FieldInfo f = TransportedField;
        foreach (var w in AssMouthTransportWrapper.wrappers)
        {
            if (w != null && f != null && ReferenceEquals(f.GetValue(w), bro)) return true;
        }
        return false;
    }

    private static PathAgent Agent(TestVanDammeAnim bro)
    {
        var agent = bro.GetComponent<PathAgent>();
        if (agent != null) return agent;
        agent = bro.gameObject.AddComponent<PathAgent>();
        agent.agentSize = 9f;
        agent.capabilities = new PathAgentCapabilities { canJump = true, canWallClimb = true, canUseLadders = true, flying = false, maxDropDistance = 5, jumpHeight = 4 };
        ScenarioLevelRun.AddedAgents.Add(agent);
        return agent;
    }

    private void HoldTimers(Driven d)
    {
        d.ProgressAt += frameStep;
        d.BestAt += frameStep;
        d.StepStart += frameStep;
        d.StepUntil += frameStep;
        d.RideAt += frameStep;
        d.ZipMovedAt += frameStep;
        if (d != driven[0]) return;
        mechTargetUntil += frameStep;
        mechPickedAt += frameStep;
    }

    private static int Manhattan(GridPoint a, GridPoint b)
    {
        return Mathf.Abs(a.row - b.row) + Mathf.Abs(a.collumn - b.collumn);
    }

    private struct Queued
    {
        public PathPoint P;
        public int Seq;
    }

    private static Func<PathPoint, PathAgentCapabilities, IEnumerable<PathPoint>> accessible;
    private static List<PathPoint> gameOpen, gameClosed;

    private static NavPath Search(GridPoint from, GridPoint to, PathAgentCapabilities caps, out bool full, HashSet<int> reached, bool anyMode = false)
    {
        full = false;
        if (accessible == null)
        {
            accessible = (Func<PathPoint, PathAgentCapabilities, IEnumerable<PathPoint>>)Delegate.CreateDelegate(
                typeof(Func<PathPoint, PathAgentCapabilities, IEnumerable<PathPoint>>), AccessTools.Method(typeof(PathfindingController), "GetAccessiblePoints"));
            gameOpen = (List<PathPoint>)AccessTools.Field(typeof(PathfindingController), "openSet").GetValue(null);
            gameClosed = (List<PathPoint>)AccessTools.Field(typeof(PathfindingController), "closedSet").GetValue(null);
        }
        // GetAccessiblePoints skips points in the game's own sets, which hold the game's last FindPath
        gameOpen.Clear();
        gameClosed.Clear();
        var start = new PathPoint(from, 0f);
        if (!Map.IsBlockSolid(from.collumn, from.row - 1))
        {
            if (caps.canWallClimb && Map.IsBlockSolid(from.collumn - 1, from.row)) start.moveMode = PathMoveMode.WallClimbLeft;
            if (caps.canWallClimb && Map.IsBlockSolid(from.collumn + 1, from.row)) start.moveMode = PathMoveMode.WallClimbRight;
            if (caps.canRoofClimb && Map.IsBlockSolid(from.collumn, from.row + 1)) start.moveMode = PathMoveMode.RoofClimb;
            if (start.moveMode == PathMoveMode.Normal) start.moveMode = PathMoveMode.Jump;
        }
        start.fScore = start.fScoreHeuristic = Manhattan(from, to);
        Func<PathPoint, int> key = p => (((p.collumn << 12) | p.row) << 3) | (int)p.moveMode;
        var heap = new List<Queued>();
        var open = new Dictionary<int, PathPoint>();
        var closed = new HashSet<int>();
        var seen = new List<PathPoint> { start };
        int seq = 0;
        PathPoint best = null;
        open[key(start)] = start;
        heap.Add(new Queued { P = start, Seq = seq++ });
        Func<int, int, bool> before = (a, b) => heap[a].P.fScore < heap[b].P.fScore || (heap[a].P.fScore == heap[b].P.fScore && heap[a].Seq < heap[b].Seq);
        while (heap.Count > 0)
        {
            PathPoint p = heap[0].P;
            heap[0] = heap[heap.Count - 1];
            heap.RemoveAt(heap.Count - 1);
            for (int i = 0; ;)
            {
                int l = 2 * i + 1, r = l + 1, m = i;
                if (l < heap.Count && before(l, m)) m = l;
                if (r < heap.Count && before(r, m)) m = r;
                if (m == i) break;
                Queued t = heap[i];
                heap[i] = heap[m];
                heap[m] = t;
                i = m;
            }
            int k = key(p);
            PathPoint live;
            if (!open.TryGetValue(k, out live) || !ReferenceEquals(live, p)) continue;
            if (p.collumn == to.collumn && p.row == to.row)
            {
                full = true;
                best = p;
                break;
            }
            open.Remove(k);
            closed.Add(k);
            if (reached != null && (anyMode || p.moveMode == PathMoveMode.Normal)) reached.Add((p.collumn << 16) | p.row);
            foreach (PathPoint n in accessible(p, caps))
            {
                // Map.IsBlockSolid reads out-of-bounds cells as solid, so A* can stand the bro on row 0 of a bottomless pit
                if (n.row <= 0 || n.collumn < 0) continue;
                int nk = key(n);
                if (closed.Contains(nk)) continue;
                n.previous = p;
                n.fScoreHeuristic = Manhattan(n.point, to);
                n.fScore = n.gValue + n.fScoreHeuristic;
                PathPoint old;
                if (open.TryGetValue(nk, out old))
                {
                    if (old.fScore <= n.fScore) continue;
                    closed.Add(nk);
                }
                open[nk] = n;
                seen.Add(n);
                heap.Add(new Queued { P = n, Seq = seq++ });
                for (int i = heap.Count - 1; i > 0 && before(i, (i - 1) / 2);)
                {
                    int up = (i - 1) / 2;
                    Queued t = heap[i];
                    heap[i] = heap[up];
                    heap[up] = t;
                    i = up;
                }
            }
        }
        // A search that misses the goal ends at the standing point nearest it that no jump reaches
        for (int i = 0; !full && i < seen.Count; i++)
        {
            PathPoint p = seen[i];
            if (p.moveMode != PathMoveMode.Normal || (p.collumn == from.collumn && p.row == from.row) || p.previous.moveMode == PathMoveMode.Jump
                || !Map.IsBlockSolid(p.collumn, p.row - 1)) continue;
            if (best == null || p.fScoreHeuristic < best.fScoreHeuristic) best = p;
        }
        if (best == null) return null;
        var path = new NavPath();
        for (PathPoint p = best; p != null; p = p.previous) path.points.Add(p);
        path.points.Reverse();
        return path;
    }

    private Vector2 Goal(TestVanDammeAnim bro, bool primary)
    {
        offRoute = exitAbove = exitSwitch = false;
        if (primary) finalGoal = false;
        if (primary && mechTarget != null)
        {
            if (Opened(mechTarget))
            {
                mechTarget.Attempted = false;
                mechTarget = null;
                mechArrivedAt = -1f;
            }
            else if (gameNow < mechTargetUntil && !mechTarget.Used && !Gone(mechTarget))
            {
                Vector2 at = At(mechTarget);
                float dist = Vector2.Distance(at, new Vector2(bro.X, bro.Y));
                if (dist < mechBestDist - 16f)
                {
                    mechBestDist = dist;
                    mechTargetUntil = Mathf.Min(Mathf.Max(mechTargetUntil, gameNow + 4f), mechPickedAt + 3f * MechanicGiveUpSec);
                }
                return MechGoal(at);
            }
            else GiveUpMechanic();
        }
        if (durationSec <= 0f)
        {
            Vector2 exit;
            if (HelicopterLadder(out exit)) return Under(exit);
            var p = Portal();
            if (p != null) return Under(p.transform.position);
        }
        if (primary && gameNow >= nextMechPick && driven[0].StuckLevel == 0) PickMechanic(bro);
        if (primary && mechTarget != null) return MechGoal(At(mechTarget));

        CheckPoint final = FinalFlag();
        if (final != null)
        {
            if (final.activated) return Patrol(bro, new Vector2(final.X, final.Y), primary);
            if (steerFlag == null || steerFlag.activated) steerFlag = null;
            if (!primary || steerFlag == null)
            {
                if (primary) finalGoal = true;
                return RouteTarget(new Vector2(final.X, final.Y));
            }
            return RouteTarget(new Vector2(steerFlag.X, steerFlag.Y));
        }
        if (Map.checkPoints != null)
        {
            // GetNearestCheckPointToRight takes a flag only while its X is above the bro's, which flips as he stands under it
            CheckPoint next = primary && nextFlag != null && !nextFlag.activated && bro.X <= nextFlag.X + 16f ? nextFlag : Map.GetNearestCheckPointToRight(bro.X, bro.Y, true);
            if (primary) nextFlag = next;
            if (next != null) return RouteTarget(new Vector2(next.X, next.Y));
        }
        if (durationSec > 0f && hasRouteTarget) return Patrol(bro, lastRouteTarget, primary);
        Cab lift = durationSec <= 0f ? ExitLift() : null;
        if (lift != null)
        {
            exitSwitch = true;
            return lift.Down.transform.position;
        }
        Trigger box = durationSec <= 0f ? ExitTrigger() : null;
        if (box != null)
        {
            if (primary && !boxSearched && NearBox(box, bro))
            {
                int c0, r0, c1, r1;
                Box(box, out c0, out r0, out c1, out r1);
                var cells = new List<GridPoint>();
                for (int c = c0; c <= c1; c++)
                    for (int r = r0; r <= r1; r++)
                        if (!Map.IsBlockSolid(c, r)) cells.Add(new GridPoint(c, r));
                var from = new GridPoint(bro.collumn, bro.row);
                cells.Sort((p, q) => ((p.collumn - from.collumn) * (p.collumn - from.collumn) + (p.row - from.row) * (p.row - from.row))
                    .CompareTo((q.collumn - from.collumn) * (q.collumn - from.collumn) + (q.row - from.row) * (q.row - from.row)));
                boxSearched = true;
                var reached = new HashSet<int>();
                bool full = false;
                if (cells.Count > 0) Search(from, cells[0], Agent(bro).capabilities, out full, reached, true);
                GridPoint cell = full ? cells[0] : cells.FirstOrDefault(p => reached.Contains((p.collumn << 16) | p.row));
                if (cell != null)
                {
                    boxCell = new Vector2(cell.collumn * 16f, cell.row * 16f - 8f);
                    AddEvent("exit-trigger", "'" + box.name + "' box cell " + cell.collumn + "," + cell.row + " reached by a full path from " + from.collumn + "," + from.row);
                }
                else
                {
                    exitZip = BoxZip(c0, r0, c1, r1);
                    if (exitZip != null) exitZipStand = ZipStand(exitZip);
                    AddEvent("exit-trigger", "'" + box.name + "' box: no full path to any of its " + cells.Count + " open cells from " + from.collumn + "," + from.row + "; "
                        + (exitZip == null ? "no zipline crosses it" : "riding the zipline from " + Mathf.Round(exitZip.fromAnchorPoint.x) + "," + Mathf.Round(exitZip.fromAnchorPoint.y)));
                }
            }
            if (boxCell != null) return boxCell.Value;
            if (exitZip == null) return BoxCenter(box);
            offRoute = !Standable(Map.GetCollumn(exitZipStand.x), Map.GetRow(exitZipStand.y + 4f));
            return exitZipStand;
        }
        if (float.IsNaN(edgeY)) edgeY = bro.Y;
        return new Vector2(RightCol() * 16f, edgeY);
    }

    private Vector2 MechGoal(Vector2 at)
    {
        // A mechanic that is itself a block, such as a bouncy or quicksand block, is used from beside or on top of its cell
        offRoute = Map.IsBlockSolid(Map.GetCollumn(at.x), Map.GetRow(at.y + 4f));
        return at;
    }

    private Vector2 Under(Vector2 p)
    {
        // The helicopter's ladder and the exit portal hang above the ground, and a bro takes either by a jump under it
        offRoute = exitAbove = true;
        int c = Map.GetCollumn(p.x), r = Map.GetRow(p.y);
        while (r > 0 && !Map.IsBlockSolid(c, r) && !Floor(c, r - 1)) r--;
        return r > 0 && !Map.IsBlockSolid(c, r) ? new Vector2(p.x, r * 16f - 8f) : p;
    }

    private Cab ExitLift()
    {
        // GiantElevator.StartMoving ends the level in success for one whose CheckPosition found no ground under it, leaving its floorY below 0
        foreach (var c in cabs)
            if (c.E is GiantElevator && c.Down != null && c.E.gameObject.activeInHierarchy && (float)ElevatorFloorField.GetValue(c.E) < 0f) return c;
        return null;
    }

    private Trigger ExitTrigger()
    {
        // TriggerManager.Update evaluates every live trigger each frame
        if (Time.frameCount != triggerLookFrame)
        {
            triggerLookFrame = Time.frameCount;
            Trigger live = null;
            if (TriggerManager.Instance != null && TriggerManager.Triggers != null)
            {
                foreach (var t in TriggerManager.Triggers.Values)
                {
                    if (t == null || t.type != TriggerType.Area || !t.enabled || t.hasBeenTriggered) continue;
                    if (t.actions.Any(a => a != null && a.Info is LevelEventActionInfo && (((LevelEventActionInfo)a.Info).levelActionType == LevelEventActionType.LevelEndSuccess || ((LevelEventActionInfo)a.Info).levelActionType == LevelEventActionType.LevelEndSuccessSilent)))
                    {
                        live = t;
                        break;
                    }
                }
            }
            if (!ReferenceEquals(live, exitTrigger))
            {
                exitTrigger = live;
                boxSearched = false;
                boxCell = null;
                exitZip = null;
            }
        }
        return exitTrigger != null && exitTrigger.enabled && !exitTrigger.hasBeenTriggered ? exitTrigger : null;
    }

    private static void Box(Trigger t, out int c0, out int r0, out int c1, out int r1)
    {
        // Trigger.Evaluate tests a bro's cell against the box shifted by the level's load offsets
        c0 = t.bottomLeft.collumn - Map.lastXLoadOffset;
        r0 = t.bottomLeft.row - Map.lastYLoadOffset;
        c1 = t.upperRight.collumn - Map.lastXLoadOffset;
        r1 = t.upperRight.row - Map.lastYLoadOffset;
    }

    private static Vector2 BoxCenter(Trigger t)
    {
        int c0, r0, c1, r1;
        Box(t, out c0, out r0, out c1, out r1);
        return new Vector2((c0 + c1) * 8f, (r0 + r1) * 8f);
    }

    private static bool NearBox(Trigger t, TestVanDammeAnim bro)
    {
        int c0, r0, c1, r1;
        Box(t, out c0, out r0, out c1, out r1);
        return Mathf.Abs(bro.collumn - Mathf.Clamp(bro.collumn, c0, c1)) <= BoxNearCols;
    }

    private static ZipLine BoxZip(int c0, int r0, int c1, int r1)
    {
        foreach (var z in UnityEngine.Object.FindObjectsOfType<ZipLine>())
        {
            Vector3 a = z.fromAnchorPoint, b = z.toAnchorPoint;
            int samples = Mathf.Max(1, Mathf.CeilToInt(Vector3.Distance(a, b) / 16f));
            for (int i = 0; i <= samples; i++)
            {
                // A rider hangs about 16 below the line (ZipLine.ziplineYBend)
                Vector3 p = Vector3.Lerp(a, b, (float)i / samples);
                int c = Map.GetCollumn(p.x), r = Map.GetRow(p.y - 16f);
                if (c >= c0 && c <= c1 && r >= r0 && r <= r1) return z;
            }
        }
        return null;
    }

    private static Vector2 ZipStand(ZipLine z)
    {
        Vector3 a = z.fromAnchorPoint;
        int along = z.toAnchorPoint.x > a.x ? 1 : -1, row = Map.GetRow(a.y);
        for (int i = 0; i * 16f < JumpReachPx; i++)
        {
            int c = Map.GetCollumn(a.x) - along * i, r = StandableRow(c, row);
            if (Standable(c, r) && a.y - 16f - (r * 16f - 8f) < JumpLiftPx) return new Vector2(c * 16f, r * 16f - 8f);
        }
        return new Vector2(a.x - along * 8f, a.y + 16f);
    }

    private Vector2 RouteTarget(Vector2 p)
    {
        lastRouteTarget = p;
        hasRouteTarget = true;
        return p;
    }

    private Vector2 Patrol(TestVanDammeAnim bro, Vector2 anchor, bool primary)
    {
        if (!patrolling || (anchor - patrolAnchor).sqrMagnitude > 256f)
        {
            patrolling = true;
            patrolAnchor = anchor;
            patrolBack = startX <= anchor.x ? -1 : 1;
            patrolAway = true;
            patrolFlipAt = gameNow + PatrolLegSec;
            AddEvent("patrol", "no target ahead; pacing near " + Mathf.Round(anchor.x) + "," + Mathf.Round(anchor.y));
        }
        float legX = patrolAway ? patrolAnchor.x + patrolBack * PatrolSpanPx : patrolAnchor.x;
        if (primary && (Mathf.Abs(bro.X - legX) < 12f || gameNow >= patrolFlipAt))
        {
            patrolAway = !patrolAway;
            patrolFlipAt = gameNow + PatrolLegSec;
            legX = patrolAway ? patrolAnchor.x + patrolBack * PatrolSpanPx : patrolAnchor.x;
        }
        return new Vector2(Mathf.Clamp(legX, 16f, RightCol() * 16f), patrolAnchor.y);
    }

    private static int RightCol()
    {
        // A level loaded from a super checkpoint is shifted left by lastXLoadOffset, leaving that many empty columns on the right
        return Mathf.Max(1, Map.Width - Map.lastXLoadOffset - 2);
    }

    private static bool HelicopterLadder(out Vector2 pos)
    {
        var heli = Map.newestHelicopter;
        if (heli != null && heli.gameObject.activeInHierarchy && heli.ladderVictoryCollider != null && heli.ladderVictoryCollider.enabled)
        {
            Vector3 c = heli.ladderVictoryCollider.bounds.center;
            pos = new Vector2(c.x, c.y);
            return true;
        }
        pos = Vector2.zero;
        return false;
    }

    private HeroLevelExitPortal Portal()
    {
        if (gameNow >= nextPortalLook)
        {
            nextPortalLook = gameNow + 1f;
            portal = UnityEngine.Object.FindObjectOfType<HeroLevelExitPortal>();
        }
        return portal;
    }

    private bool ExitNear()
    {
        CheckPoint final = FinalFlag();
        if (final != null && final.activated) return true;
        Vector2 ladder;
        if (HelicopterLadder(out ladder) || Portal() != null) return true;
        var bro = driven.Count == 0 ? null : driven[0].LastChar;
        if (bro == null || final != null) return false;
        Cab lift = ExitLift();
        if (lift != null) return Mathf.Abs(bro.X - lift.E.X) <= lift.HalfW + BoxNearCols * 16f;
        Trigger exit = ExitTrigger();
        return exit != null && NearBox(exit, bro);
    }

    private CheckPoint FinalFlag()
    {
        if (Map.checkPoints == null || isFinalField == null) return null;
        foreach (var cp in Map.checkPoints)
        {
            if (cp != null && (bool)isFinalField.GetValue(cp)) return cp;
        }
        return null;
    }

    private void Move(Driven d, TestVanDammeAnim bro, Vector2 goal, int dir, bool[] want)
    {
        var agent = Agent(bro);
        int col = bro.collumn, row = bro.row;
        bool current = d.Path != null && Mathf.Abs(Mathf.Clamp(Map.GetCollumn(goal.x), 1, RightCol()) - d.PathTo.collumn) <= 1 && Mathf.Abs(Map.GetRow(goal.y + 4f) - d.PathTo.row) <= 1;
        if (current && d.Furthest < d.Path.points.Count - 1)
        {
            // PathAgent drops its path at the end or after 1 s on one node
            if (!ReferenceEquals(agent.CurrentPath, d.Path))
            {
                agent.CurrentPath = d.Path;
                agent.currentNodeIndex = d.Furthest;
            }
            bool l = false, r = false, u = false, dn = false, j = false;
            agent.GetMove(ref l, ref r, ref u, ref dn, ref j);
            PathPoint next = agent.CurrentNode;
            if (next != null)
            {
                // A bro on a platform over empty cells stands where A* has him fall, and only Down drops him through
                if (next.row < row && Mathf.Abs(next.collumn - col) <= 1 && bro.IsOnGround() && !Floor(col, row - 1)) dn = true;
                // The agent drops a press against the last one in the air, which loses a wall's grip and lets a bro past his node fall through a gap
                if (next.moveMode == PathMoveMode.WallClimbRight) { r = true; l = false; }
                else if (next.moveMode == PathMoveMode.WallClimbLeft) { l = true; r = false; }
                else if (!l && !r && !bro.IsOnGround())
                {
                    var pts = d.Path.points;
                    for (int i = agent.currentNodeIndex; i < pts.Count; i++)
                    {
                        if (pts[i].collumn == col) continue;
                        if (pts[i].collumn > col) r = true; else l = true;
                        break;
                    }
                }
            }
            want[Left] = l; want[Right] = r; want[Up] = u; want[Down] = dn;
            if (j) Press(d, Jump, JumpFrames());
            if (agent.CurrentPath != null) return;
        }
        Reactive(d, bro, goal, dir, want);
    }

    private static bool Floor(int c, int r)
    {
        return r >= 0 && Map.IsBlockSolid(c, r);
    }

    private static bool Spiked(int c, int r)
    {
        return ScenarioLevelRun.Spiked.Contains((c << 16) | r);
    }

    private static bool Bladed(int c, int r)
    {
        return ScenarioLevelRun.Bladed.Contains((c << 16) | r);
    }

    private static bool Standable(int c, int r)
    {
        return r >= 1 && r < Map.Height - 1 && !Map.IsBlockSolid(c, r) && !Map.IsBlockSolid(c, r + 1) && Floor(c, r - 1) && !Spiked(c, r) && !Bladed(c, r);
    }

    private static int StandableRow(int c, int row)
    {
        for (int i = 0; i <= 16; i++)
        {
            int r = row + ((i % 2 == 0) ? i / 2 : -(i + 1) / 2);
            if (r < 1 || r >= Map.Height - 1) continue;
            if (!Map.IsBlockSolid(c, r) && !Map.IsBlockSolid(c, r + 1) && (Map.IsBlockSolid(c, r - 1) || Map.IsBlockLadder(c, r - 1)) && !Spiked(c, r) && !Bladed(c, r)) return r;
        }
        return row;
    }

    private void Reactive(Driven d, TestVanDammeAnim bro, Vector2 goal, int dir, bool[] want)
    {
        int col = bro.collumn, row = bro.row;
        if (dir < 0) want[Left] = true; else if (dir > 0) want[Right] = true;
        if (goal.y - bro.Y > 24f && (Map.IsBlockLadder(col, row) || Map.IsBlockLadder(col, row + 1))) want[Up] = true;
        if (dir == 0) return;
        bool wall = Map.IsBlockSolid(col + dir, row) || Map.IsBlockSolid(col + dir, row + 1);
        bool gap = true;
        for (int k = 1; k < Agent(bro).capabilities.maxDropDistance && gap; k++) gap = !Floor(col + dir, row - k);
        // A walk off the ledge or a jump across the gap can land in any column within a running jump's reach
        int reach = Mathf.CeilToInt(JumpReachPx / 16f);
        for (int i = 1; i <= reach && bro.IsOnGround() && (gap || i == 1); i++)
        {
            int c = col + dir * i, r = row;
            while (r > 0 && !Floor(c, r - 1)) r--;
            if ((r < row - 1 && Spiked(c, r)) || Bladed(c, r)) { want[Left] = want[Right] = false; return; }
        }
        if (!bro.IsOnGround() || !(wall || gap)) return;
        if (ScenarioLevelRun.BladeSpan(col, row, col + dir * (gap ? reach : 1))) want[Left] = want[Right] = false;
        else Press(d, Jump, JumpFrames());
    }

    private bool StuckStep(Driven d, TestVanDammeAnim bro, bool piloting, Vector2 goal, int dir, bool ended, bool[] want)
    {
        Vector2 pos = new Vector2(bro.X, bro.Y);
        // A bro moving back and forth between the same spots, as the path agent can leave him, is stuck though he keeps moving
        bool arrived = d == driven[0] && mechArrivedAt >= 0f;
        bool looping = gameNow - d.BestAt > LoopSec && !arrived;
        bool busy = bro.actionState == ActionState.ClimbingLadder || bro.attachedToZipline != null || bro.IsParachuteActive || arrived;
        if (!looping && !ended && (busy || d.Advanced))
        {
            if (d.StuckLevel > 0 && d.StuckLevel < StuckSteps.Length && !busy && d.StuckIndex >= 0)
            {
                ((Dictionary<string, object>)stuckEvents[d.StuckIndex])["recoveredBy"] = StuckSteps[d.StuckLevel - 1];
            }
            d.ProgressAt = gameNow;
            EndStuck(d);
            return false;
        }
        if (d.StuckLevel == 0 && !looping && !ended && gameNow - d.ProgressAt < StuckWindowSec) return false;
        // A step that only moved the bro between spots no nearer its goal, such as two ledges under a flag, carries the ladder on
        bool noNearer = Vector2.Distance(goal, d.StuckGoal) < 32f && Vector2.Distance(pos, goal) > d.StuckGoalDist - 16f;
        if (d.StuckLevel == 0 && !ended && gameNow - d.ResumeAt < 20f && (Vector2.Distance(pos, d.StuckPos) < 48f || noNearer))
        {
            d.StuckLevel = d.ResumeLevel;
            d.StuckIndex = d.ResumeIndex;
            if (d.StuckIndex >= 0)
            {
                var ev = (Dictionary<string, object>)stuckEvents[d.StuckIndex];
                ev["recoveredBy"] = null;
                ev["repeats"] = (int)ev["repeats"] + 1;
            }
            d.StepUntil = 0f;
        }
        if (d.StuckLevel == 0 || gameNow >= d.StepUntil || (ended && d.StuckLevel != StuckSteps.Length))
        {
            bool opening = d.StuckLevel == 0;
            if (ended) d.StuckLevel = StuckSteps.Length - 1;
            else if (d.StuckLevel >= StuckSteps.Length) d.StuckLevel = 0;
            d.StuckLevel++;
            d.StepStart = gameNow;
            d.StepUntil = gameNow + StepSec;
            if (opening)
            {
                d.StuckPos = pos;
                d.StuckGoal = goal;
                d.StuckGoalDist = Vector2.Distance(pos, goal);
                var ev = new Dictionary<string, object>
                {
                    { "t", T() }, { "player", d.N }, { "x", Mathf.Round(bro.X) }, { "y", Mathf.Round(bro.Y) }, { "recoveredBy", null }, { "repeats", 0 }
                };
                if (ended) ev["cause"] = "its route ends short of its goal";
                else if (looping) ev["cause"] = "no nearer its goal in " + LoopSec + " s";
                if (stuckEvents.Count < MaxEvents) { stuckEvents.Add(ev); d.StuckIndex = stuckEvents.Count - 1; }
                JudgeLanding(d, "stalled", pos);
            }
            // Melee leaves a vehicle, and throws the unit a bro's own melee grab holds, which can keep a flag blocked
            if (StuckSteps[d.StuckLevel - 1] == "melee") Press(d, Melee, 3);
            if (StuckSteps[d.StuckLevel - 1] == "teleport")
            {
                d.EndTried = true;
                // A vehicle may not fit where a bro can stand, so it is left rather than moved
                if (piloting) Press(d, Melee, 3);
                else
                {
                    bool partial = d.Path != null && !d.PathFull, landedFull;
                    Teleport(d, bro, goal, bro.collumn, dir == 0 ? 1 : dir, 10, partial ? Manhattan(d.Path.points[d.Path.points.Count - 1].point, d.PathTo) : int.MaxValue, d.StuckIndex, out landedFull);
                    if (partial && !landedFull && d == driven[0] && mechTarget != null) mechTarget.NoRetry = true;
                    return true;
                }
            }
        }
        string step = StuckSteps[d.StuckLevel - 1];
        int toward = dir == 0 ? 1 : dir;
        if (step == "jump") { Hold(want, toward); Press(d, Jump, 15); }
        else if (step == "wall-climb") { Hold(want, toward); want[Jump] = true; }
        else if (step == "reverse") Hold(want, gameNow - d.StepStart < 0.6f ? -toward : toward);
        else if (step == "dig")
        {
            want[Down] = true;
            want[Fire] = true;
            if (gameNow - d.StepStart > 0.8f) Press(d, Special, 3);
        }
        return true;
    }

    private void EndStuck(Driven d)
    {
        if (d.StuckLevel > 0)
        {
            d.ResumeLevel = d.StuckLevel;
            d.ResumeIndex = d.StuckIndex;
            d.ResumeAt = gameNow;
        }
        d.StuckLevel = 0;
        d.StuckIndex = -1;
    }

    private void JudgeLanding(Driven d, string how, Vector2 at)
    {
        if (!d.LandingOpen) return;
        d.LandingOpen = false;
        DeathSpot spot = d.LandingSpot;
        d.LandingSpot = null;
        // TestVanDammeAnim.speed over one StuckWindowSec: a bro judged further out had made progress after the landing
        if (Vector2.Distance(at, new Vector2(d.Landing.collumn * 16f, d.Landing.row * 16f - 8f)) > RunSpeed * StuckWindowSec)
        {
            // A pit the level opened, such as a blown bridge, stays open
            if (spot != null && !spot.Fell) d.Loops.Remove(spot);
            return;
        }
        AddEvent("landing", "player " + d.N + " " + how + " after his landing at " + d.Landing.collumn * 16 + "," + (d.Landing.row * 16 - 8));
    }

    private void NoteNaturalDeath(Driven d, TestVanDammeAnim dead)
    {
        if (ReferenceEquals(dead, null)) return;
        float x = dead.X, y = dead.Y;
        d.DeathRepeats = !float.IsNaN(d.LastDeathX) && Mathf.Abs(x - d.LastDeathX) < 48f && Mathf.Abs(y - d.LastDeathY) < JumpLiftPx ? d.DeathRepeats + 1 : 1;
        d.LastDeathX = x;
        d.LastDeathY = y;
        // A fall out of the map recurs on the same path, so it counts at once
        bool fell = y < 0f;
        if ((d.DeathRepeats < 2 && !fell) || d.Loops.Any(l => l.Holds(x, y))) return;
        var loop = new DeathSpot { X = x, Y = y, StuckIndex = -1, Fell = fell };
        d.Loops.Add(loop);
        var ev = new Dictionary<string, object>
        {
            { "t", T() }, { "player", d.N }, { "x", Mathf.Round(x) }, { "y", Mathf.Round(dead.Y) }, { "cause", fell ? "fell out of the map here" : "died twice here" }, { "recoveredBy", null }
        };
        if (stuckEvents.Count < MaxEvents) { stuckEvents.Add(ev); loop.StuckIndex = stuckEvents.Count - 1; }
    }

    private bool Teleport(Driven d, TestVanDammeAnim bro, Vector2 goal, int fromCol, int toward, int span, int hereLeft, int stuckIndex, out bool full)
    {
        full = false;
        JudgeLanding(d, "needed another teleport", new Vector2(bro.X, bro.Y));
        var to = new GridPoint(Mathf.Clamp(Map.GetCollumn(goal.x), 1, RightCol()), Map.GetRow(goal.y + 4f));
        var cells = new List<GridPoint>();
        // The search ahead keeps near the bro's own row, so a goal above or below it, such as a flag on a pedestal, is landed beside at its own height
        if (Mathf.Abs(to.collumn - fromCol) <= span && Mathf.Abs(to.row - bro.row) >= 2)
        {
            int side = fromCol < to.collumn ? -1 : 1;
            for (int i = 0; i <= 4; i++)
            {
                int c = to.collumn + (i % 2 == 1 ? side : -side) * ((i + 1) / 2), r = StandableRow(c, to.row);
                if (c >= 1 && c <= RightCol() && Mathf.Abs(r - to.row) <= 2 && Standable(c, r)) cells.Add(new GridPoint(c, r));
            }
        }
        for (int i = 2; i <= span; i++)
        {
            int c = fromCol + toward * i;
            if (c < 1 || c > RightCol()) break;
            for (int k = 0; k <= 24; k++)
            {
                int r = bro.row + (k <= 16 ? k : 16 - k);
                if (Standable(c, r)) cells.Add(new GridPoint(c, r));
            }
        }
        cells.RemoveAll(p => d.Loops.Any(l => l.Holds(p.collumn * 16f, p.row * 16f - 8f) && (l.Fell || !l.Holds(goal.x, goal.y))));
        PathAgentCapabilities caps = Agent(bro).capabilities;
        // A cell a search that missed the goal stood on reaches no more than that search did
        var missed = new HashSet<int>();
        GridPoint best = null;
        int bestLeft = hereLeft;
        foreach (var cell in cells)
        {
            if (missed.Contains((cell.collumn << 16) | cell.row)) continue;
            NavPath path = Search(cell, to, caps, out full, missed);
            if (full) { PlaceAt(d, bro, cell.collumn, cell.row, stuckIndex); return true; }
            int left = Manhattan(path == null ? cell : path.points[path.points.Count - 1].point, to);
            if (left < bestLeft) { bestLeft = left; best = cell; }
        }
        if (best != null) { PlaceAt(d, bro, best.collumn, best.row, stuckIndex); return true; }
        AddEvent("teleport-failed", "player " + d.N + ": no standable cell ahead or beside the goal" + (hereLeft < int.MaxValue ? " whose route ends nearer it than his own" : ""));
        return false;
    }

    private void PlaceAt(Driven d, TestVanDammeAnim bro, int c, int r, int stuckIndex)
    {
        float x = c * 16f, y = r * 16f - 8f;
        // ZipLine.Update sets an attached unit's position every frame
        if (bro.attachedToZipline != null) bro.attachedToZipline.DetachUnit(bro);
        bro.transform.position = new Vector3(x, y, bro.transform.position.z);
        bro.X = x;
        bro.Y = y;
        bro.xI = 0f;
        bro.yI = 0f;
        assisted = true;
        if (stuckIndex >= 0) ((Dictionary<string, object>)stuckEvents[stuckIndex])["recoveredBy"] = "teleport";
        AddEvent("teleport", "player " + d.N + " to " + Mathf.Round(x) + "," + Mathf.Round(y));
        d.ProgressAt = d.BestAt = gameNow;
        d.BestLeft = float.MaxValue;
        d.RouteBests.Clear();
        d.StuckLevel = 0;
        d.StuckIndex = -1;
        d.ResumeAt = -100f;
        d.Repath = true;
        d.Landing = new GridPoint(c, r);
        d.LandingOpen = true;
        d.LandingSpot = null;
    }

    private static void Hold(bool[] want, int dir)
    {
        want[Left] = dir < 0;
        want[Right] = dir > 0;
    }

    private void Combat(Driven d, TestVanDammeAnim bro, bool[] want)
    {
        int facing = bro.transform.localScale.x < 0f ? -1 : 1;
        int n = bro.playerNum;
        // Gunfire breaks a door or hatch, and a special such as Bro Lee's can break the blocks holding it, before the melee opens it
        bool spare = mechTarget != null && (mechTarget.Kind == "door" || mechTarget.Kind == "hatch");
        if (!spare)
        {
            if (d.TurnFrames > 0)
            {
                d.TurnFrames--;
                Hold(want, d.TurnDir);
                want[Fire] = true;
                return;
            }
            if (Map.IsEnemyUnitNearby(n, bro.X, bro.Y, facing, 128f, 16f, false, true)) want[Fire] = true;
            else if (Map.IsEnemyUnitNearby(n, bro.X, bro.Y, -facing, 64f, 16f, false, true)) { d.TurnFrames = 4; d.TurnDir = -facing; }
        }
        if (Map.IsEnemyUnitNearby(n, bro.X, bro.Y, 20f, 16f, false)) Press(d, Melee, 3);
        if (!spare && bro.SpecialAmmo > 0 && gameNow - d.LastSpecialAt > 4f && Map.IsEnemyUnitNearby(n, bro.X, bro.Y, 128f, 32f, false))
        {
            Press(d, Special, 3);
            d.LastSpecialAt = gameNow;
        }
    }

    private int Frames(float sec)
    {
        return frameStep > 0f ? Mathf.CeilToInt(sec / frameStep) : 1;
    }

    private int JumpFrames()
    {
        // TestVanDammeAnim keeps a wall climb, chimney flip or ceiling hang going only while jump or up stays held
        return Frames(JumpRiseSec);
    }

    private static void Press(Driven d, int action, int frames)
    {
        if (d.PressFrames[action] > 0 || d.ReleaseFrames[action] > 0) return;
        d.PressFrames[action] = frames;
    }

    private static void ApplyPulses(Driven d, TestVanDammeAnim body, bool[] want)
    {
        bool bare = false;
        for (int a = 0; a < 10; a++)
        {
            if (d.PressFrames[a] > 0)
            {
                want[a] = true;
                if (d.Bare[a] || (a == Melee && body != null && body.canAirdash)) bare = true;
                if (--d.PressFrames[a] == 0)
                {
                    d.ReleaseFrames[a] = 2;
                    d.Bare[a] = false;
                    d.Forcing[a] = false;
                }
            }
            else if (d.ReleaseFrames[a] > 0)
            {
                want[a] = false;
                d.ReleaseFrames[a]--;
            }
        }
        // A melee press with a direction held is an airdash for Bro Lee, Mr. Anderbro and BroMaker's airdash passives, on the ground always
        if (bare) want[Up] = want[Down] = want[Left] = want[Right] = false;
    }

    private void CountActions(Driven d, bool[] want)
    {
        for (int i = 0; i < ActionIndex.Length; i++)
        {
            int a = ActionIndex[i];
            if (want[a] && !d.Prev[a])
            {
                if (d.Forcing[a]) actionForced[i] = true;
                actionCounts[i]++;
                actionsSinceSwap++;
                if (d.Record != null && !d.Record.Ended) d.Record.Presses[i]++;
            }
        }
        Array.Copy(want, d.Prev, 10);
    }

    private void NewRecord(Driven d, TestVanDammeAnim bro, string how)
    {
        var rec = new CharRecord
        {
            Index = characters.Count, Player = d.N, Name = DisplayName(bro), Type = bro.GetType().Name, How = how, Char = bro,
            StartT = T(), Ability = SpecialAbility(bro)
        };
        characters.Add(rec);
        d.Record = rec;
        ScenarioLevelRun.PatchKit(bro, rec.Ability);
    }

    private void EndRecord(Driven d, string how)
    {
        var rec = d.Record;
        if (rec == null || rec.Ended) return;
        rec.Ended = true;
        rec.EndT = T();
        rec.EndedBy = how;
    }

    private static string DisplayName(TestVanDammeAnim bro)
    {
        try
        {
            foreach (var itf in bro.GetType().GetInterfaces())
            {
                if (itf.Name != "ICustomHero") continue;
                PropertyInfo infoProp = itf.GetProperty("Info");
                object info = infoProp == null ? null : infoProp.GetValue(bro, null);
                if (info == null) break;
                FieldInfo f = info.GetType().GetField("name", BindingFlags.Public | BindingFlags.Instance);
                PropertyInfo p = f == null ? info.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance) : null;
                string n = (f != null ? f.GetValue(info) : p != null ? p.GetValue(info, null) : null) as string;
                if (!string.IsNullOrEmpty(n)) return n;
            }
        }
        catch (Exception e)
        {
            ScenarioLevelRun.NoteError("reading a custom bro's name: " + e.Message);
        }
        return bro.heroType.ToString();
    }

    private CharRecord KitRecord(object instance, bool ability)
    {
        if (phase != "driving") return null;
        foreach (var d in driven)
        {
            var rec = d.Record;
            if (rec != null && !rec.Ended && (ReferenceEquals(instance, rec.Char) || (ability && rec.Ability != null && ReferenceEquals(instance, rec.Ability))))
                return rec;
        }
        return null;
    }

    public void OnKitCall(object instance, bool special)
    {
        var rec = KitRecord(instance, special);
        if (rec == null) return;
        if (special) rec.Special.Signal(Time.frameCount, gameNow);
        else rec.Melee.Signal(CallSignal, Time.frameCount, gameNow);
    }

    public void OnSpecialPress(TestVanDammeAnim bro)
    {
        var rec = KitRecord(bro, false);
        if (rec != null) rec.Special.Press(Time.frameCount, gameNow);
    }

    public void OnAmmoSpent(TestVanDammeAnim bro, int spent)
    {
        var rec = KitRecord(bro, false);
        if (rec == null) return;
        rec.AmmoSpent += spent;
        rec.Special.Signal(Time.frameCount, gameNow);
    }

    private static PropertyInfo[] AbilityOwner(TestVanDammeAnim bro)
    {
        Type type = bro.GetType();
        PropertyInfo[] props;
        if (AbilityOwnerProps.TryGetValue(type, out props)) return props;
        Type itf = type.GetInterfaces().FirstOrDefault(i => i.Name == "IAbilityOwner");
        props = itf == null ? null : new[] { itf.GetProperty("SpecialAbility"), itf.GetProperty("UsingSpecial") };
        AbilityOwnerProps[type] = props;
        return props;
    }

    private static object SpecialAbility(TestVanDammeAnim bro)
    {
        PropertyInfo[] props = AbilityOwner(bro);
        return props == null || props[0] == null ? null : props[0].GetValue(bro, null);
    }

    private void TrackKit(CharRecord rec, TestVanDammeAnim bro)
    {
        int frame = Time.frameCount;
        object ability = SpecialAbility(bro);
        if (!ReferenceEquals(ability, rec.Ability))
        {
            rec.Ability = ability;
            ScenarioLevelRun.PatchKit(bro, ability);
        }
        PropertyInfo[] owner = AbilityOwner(bro);
        bool usingSpecial = UsingSpecialField != null && (bool)UsingSpecialField.GetValue(bro)
            || owner != null && owner[1] != null && (bool)owner[1].GetValue(bro, null);
        rec.Special.Track(usingSpecial, bro.special, frame, gameNow);
        bool melee = DoingMeleeField != null && (bool)DoingMeleeField.GetValue(bro);
        if (melee && !rec.Melee.On) rec.Melee.Signal(StateSignal, frame, gameNow);
        rec.Melee.Track(melee, frame, gameNow);
    }

    public string StartHold(string check, int player, string bro, float seconds)
    {
        var h = new KitHold { Check = check, Bro = bro, Player = player, Seconds = seconds, Start = gameNow };
        holds.Add(h);
        if (phase != "driving") return EndHold(h, "refused", "the run was " + phase + ", not driving, when the hold was asked for");
        Driven d = driven.FirstOrDefault(x => x.N == player);
        if (d == null) return EndHold(h, "refused", "player " + player + " is not driven by this run");
        if (hold != null) return EndHold(h, "refused", "the hold for " + hold.Check + " was still running");
        CharRecord rec = LiveRecord(d);
        if (rec == null) return EndHold(h, "refused", "player " + player + " has no live character the run has seen yet");
        if (!string.Equals(rec.Name, bro, StringComparison.OrdinalIgnoreCase))
            return EndHold(h, "wrong-bro", "player " + player + " is " + rec.Name + " (character " + rec.Index + "), not " + bro);
        h.Rec = rec;
        hold = h;
        AddEvent("kit-hold", h.Check + ": holding player " + player + " on " + bro + " (character " + h.Rec.Index + ") for up to " + seconds + " s");
        return ScenarioLevelRun.HoldStatus = "holding " + bro + " (character " + h.Rec.Index + ") for " + h.Check;
    }

    private static CharRecord LiveRecord(Driven d)
    {
        var p = HeroController.players[d.N];
        var live = p == null ? null : p.character;
        if (d.Record == null || d.Record.Ended || live == null || !ReferenceEquals(live, d.Record.Char)) return null;
        return d.Record;
    }

    public string LiveBro(int player)
    {
        Driven d = driven.FirstOrDefault(x => x.N == player);
        CharRecord rec = d == null ? null : LiveRecord(d);
        return rec == null ? null : rec.Name;
    }

    public string HoldRescues(int player)
    {
        if (phase != "driving") return "refused: the run was " + phase + ", not driving";
        if (!driven.Any(x => x.N == player)) return "refused: player " + player + " is not driven by this run";
        rescuesHeld[player] = true;
        rescueBlocked[player] = false;
        AddEvent("rescue-hold", "rescues held for player " + player + " until the run ends");
        return "rescues held for player " + player;
    }

    public void ReleaseRescues()
    {
        Array.Clear(rescuesHeld, 0, rescuesHeld.Length);
    }

    public bool HoldsRescue(int playerNum, float x, float y, float range)
    {
        if (hold != null && hold.Player == playerNum)
        {
            if (RescueDue(x, y, range)) hold.RescueHeld = true;
            return true;
        }
        if (playerNum < 0 || playerNum >= rescuesHeld.Length || !rescuesHeld[playerNum]) return false;
        if (!rescueBlocked[playerNum] && RescueDue(x, y, range))
        {
            rescueBlocked[playerNum] = true;
            AddEvent("rescue-hold", "player " + playerNum + "'s rescue held off");
        }
        return true;
    }

    private static bool RescueDue(float x, float y, float range)
    {
        var hc = HeroController.Instance;
        if (hc == null || hc.rescueBros == null) return false;
        return hc.rescueBros.Any(rb => rb != null && rb.gameObject.activeSelf && rb.freed && Tools.FastAbsWithinRange(rb.X - x, range)
            && Tools.FastAbsWithinRange(rb.Y - y, range) && rb.rescueState == RescueBro.RescueState.Idle);
    }

    private static bool KitDone(CharRecord r)
    {
        return r.Presses[FireSlot] > 0 && r.Special.Runs > 0 && r.Melee.Runs > 0;
    }

    private void TickHold()
    {
        if (hold == null) return;
        var r = hold.Rec;
        if (KitDone(r)) EndHold(hold, "ran", null);
        else if (r.Ended) EndHold(hold, "changed", null);
        else if (gameNow - hold.Start >= hold.Seconds) EndHold(hold, "timeout", null);
    }

    private void DriveHold(Driven d, TestVanDammeAnim bro, bool[] want)
    {
        var r = hold.Rec;
        float now = gameNow;
        bool inSpecial = r.Special.On;
        if (r.Special.Runs == 0 && r.Presses[FireSlot] > 0 && r.Melee.Runs > 0)
        {
            // Some custom bros arm their special with one press and fire it with the next: fire disarms it and a melee blocks the press
            want[Fire] = false;
            d.PressFrames[Melee] = 0;
        }
        if (r.Presses[FireSlot] == 0 && now - hold.LastForced[FireSlot] > 0.5f) Force(d, FireSlot, Fire, now);
        // The game ignores a melee press while a special is running
        if (r.Melee.Runs == 0 && !inSpecial && now - hold.LastForced[MeleeSlot] > 0.6f) Force(d, MeleeSlot, Melee, now);
        // It ignores a special press while a melee runs too, reading it as a new press on every frame it is held
        if (r.Special.Runs == 0 && !inSpecial && !r.Melee.On && now - hold.LastForced[SpecialSlot] > 1.2f && (r.Melee.Runs > 0 || hold.Forced[MeleeSlot] >= 2))
        {
            if (bro.SpecialAmmo <= 0 && !hold.AmmoToppedUp)
            {
                bro.SpecialAmmo = 1;
                hold.AmmoToppedUp = true;
            }
            Force(d, SpecialSlot, Special, now);
            d.LastSpecialAt = gameNow;
        }
    }

    private void Force(Driven d, int slot, int action, float now)
    {
        if (d.PressFrames[action] > 0 || d.ReleaseFrames[action] > 0) return;
        Press(d, action, 3);
        d.Bare[action] = true;
        hold.Forced[slot]++;
        hold.LastForced[slot] = now;
    }

    private string EndHold(KitHold h, string result, string detail)
    {
        h.Result = result;
        h.End = gameNow;
        h.Detail = detail ?? HoldDetail(h);
        if (hold == h) hold = null;
        AddEvent("kit-hold", h.Check + ": " + result);
        return ScenarioLevelRun.HoldStatus = "ended: " + h.Check + (result == "ran" ? " passed: " : " failed: ") + h.Detail;
    }

    private string HoldDetail(KitHold h)
    {
        var r = h.Rec;
        string who = h.Bro + " (character " + r.Index + ", " + r.Type + ")";
        string held = Mathf.Round((h.End - h.Start) * 10f) / 10f + " s";
        string kit = "special ran " + r.Special.Runs + " (" + h.Forced[SpecialSlot] + " forced presses" + (h.AmmoToppedUp ? ", special ammo topped up to 1" : "")
            + "), melee ran " + r.Melee.Runs + " (" + h.Forced[MeleeSlot] + " forced presses), fire presses " + r.Presses[FireSlot]
            + " (" + h.Forced[FireSlot] + " forced)" + (h.RescueHeld ? "; a rescue was held off" : "");
        var missing = new List<string>();
        if (r.Special.Runs == 0) missing.Add("no special run (no special press led to a UseSpecial that did not flash the ammo bar or to special ammo spent)");
        if (r.Melee.Runs == 0) missing.Add("no melee run");
        if (r.Presses[FireSlot] == 0) missing.Add("no fire press");
        string gaps = string.Join(" and ", missing.ToArray());
        if (h.Result == "ran") return who + " had fire pressed and ran its special and melee within " + held + ": " + kit;
        if (h.Result == "timeout") return who + ": the hold ran out after " + held + " with " + gaps + "; " + kit;
        if (h.Result == "changed") return who + " " + r.EndedBy + " " + held + " into the hold, with " + gaps + "; " + kit;
        return who + ": the run ended (" + outcome + ") " + held + " into the hold, with " + gaps + "; " + kit;
    }

    private Dictionary<string, object> RecordJson(CharRecord r)
    {
        var presses = new Dictionary<string, object>();
        for (int i = 0; i < ActionNames.Length; i++) presses[ActionNames[i]] = r.Presses[i];
        return new Dictionary<string, object>
        {
            { "index", r.Index }, { "player", r.Player }, { "name", r.Name }, { "type", r.Type }, { "how", r.How }, { "t", r.StartT },
            { "endedAt", r.Ended ? (object)r.EndT : null }, { "endedBy", r.EndedBy }, { "presses", presses },
            { "specialRan", r.Special.Runs }, { "meleeRan", r.Melee.Runs }, { "specialAmmoSpent", r.AmmoSpent }
        };
    }

    private void ForceCoverage()
    {
        coverageForced = true;
    }

    private void ScanEnemies()
    {
        var bro = driven[0].LastChar;
        if (bro != null && bro.health > 0)
        {
            var units = Map.GetUnitsInRange(200, bro.X, bro.Y, false);
            if (units != null)
            {
                foreach (var u in units.ToArray())
                {
                    if (Hostile(u, driven[0].N) && u.health > 0) seenEnemies[u.GetInstanceID()] = u;
                }
            }
        }
        foreach (var kv in seenEnemies)
        {
            if (killedEnemies.Contains(kv.Key) || despawnedEnemies.Contains(kv.Key)) continue;
            if (kv.Value == null) despawnedEnemies.Add(kv.Key);
            else if (kv.Value.health <= 0) killedEnemies.Add(kv.Key);
        }
    }

    private static bool Hostile(Unit u, int playerNum)
    {
        // IsEnemy is only "not a hero and not a rescue bro", which villagers, animals and empty mechs pass
        if (u == null || !u.IsEnemy || u is Animal) return false;
        if (!GameModeController.DoesPlayerNumDamage(playerNum, u.playerNum)) return false;
        var mech = u as MookArmouredGuy;
        return mech == null || mech.pilotUnit != null;
    }

    private void TryForceDeath(string why)
    {
        var d = driven[0];
        var player = HeroController.players[d.N];
        var bro = player == null ? null : player.character;
        if (bro != null && bro.pilottedUnit != null)
        {
            // Melee leaves every vehicle; special only ejects from a mech, switching Tank Bro's tank's gun and firing the War Rig's harpoon
            Press(d, Melee, 3);
            return;
        }
        if (bro == null || !player.IsAliveAndSpawnedHero() || bro.IsParachuteActive || !bro.enabled || !ScenarioLevelRun.InputAllowed(player)) return;
        forcedLivesBefore = player.Lives;
        d.LastLives = forcedLivesBefore;
        deathForced = true;
        deathForcedAt = gameNow;
        AddEvent("force-death", "player " + d.N + " lives " + player.Lives + ", Damage(9999, Bullet)" + (why == null ? "" : "; " + why));
        bro.Damage(9999, DamageType.Bullet, 0f, 0f, 0, bro, bro.X, bro.Y);
    }

    private void GibFallback()
    {
        gibFallback = true;
        var player = HeroController.players[driven[0].N];
        var bro = player == null ? null : player.character;
        if (bro == null || bro.health <= 0) return;
        AddEvent("force-death", "Damage did not kill after 1 s; GibNow(OutOfBounds)");
        bro.GibNow(DamageType.OutOfBounds, 0f, 0f);
    }

    private void Scan()
    {
        try { ScanGrid(); } catch (Exception e) { ScenarioLevelRun.NoteError("grid scan: " + e.Message); }
        try { ScanRegistries(); } catch (Exception e) { ScenarioLevelRun.NoteError("registry scan: " + e.Message); }
        try { ScanDoodads(); } catch (Exception e) { ScenarioLevelRun.NoteError("doodad scan: " + e.Message); }
        if (tunnelReps.Count > 0 && !found.ContainsKey("wormTunnel")) found["wormTunnel"] = tunnelReps.Count;
    }

    private void ScanGrid()
    {
        // A level loaded from a super checkpoint is shifted by the load offsets, and the cells past them have no block data
        int w = Mathf.Min(Map.Width - Map.lastXLoadOffset, Map.blocks.GetLength(0)), h = Mathf.Min(Map.Height - Map.lastYLoadOffset, Map.blocks.GetLength(1));
        var ladder = new bool[w, h];
        var quick = new bool[w, h];
        var bouncy = new bool[w, h];
        var tunnel = new bool[w, h];
        var crate = new bool[w, h];
        for (int c = 0; c < w; c++)
        {
            for (int r = 0; r < h; r++)
            {
                ladder[c, r] = Map.IsBlockLadder(c, r);
                quick[c, r] = Map.IsBlockQuicksand(c, r);
                Block b = Map.blocks[c, r];
                if (b == null || b.destroyed) continue;
                bouncy[c, r] = b.IsBouncy;
                tunnel[c, r] = b.groundType == GroundType.AssMouth || b.groundType == GroundType.CityAssMouth;
                crate[c, r] = b.groundType == GroundType.AmmoCrate;
            }
        }
        AddComponents("ladder", ladder);
        AddComponents("quicksand", quick);
        AddComponents("bouncy", bouncy);
        AddComponents("pickup", crate, false);
        tunnelReps.Clear();
        Components(tunnel, tunnelReps);
    }

    private void AddComponents(string kind, bool[,] grid, bool drivable = true)
    {
        var reps = new List<Vector2>();
        int count = Components(grid, reps);
        if (count == 0) return;
        Count(kind, count);
        foreach (var p in reps) mechs.Add(new Mech { Kind = kind, Pos = p, Drivable = drivable });
    }

    private static int Components(bool[,] grid, List<Vector2> reps)
    {
        int w = grid.GetLength(0), h = grid.GetLength(1), count = 0;
        var seen = new bool[w, h];
        var stack = new Stack<int>();
        for (int c = 0; c < w; c++)
        {
            for (int r = 0; r < h; r++)
            {
                if (!grid[c, r] || seen[c, r]) continue;
                count++;
                int lowC = c, lowR = r;
                seen[c, r] = true;
                stack.Push(c * h + r);
                while (stack.Count > 0)
                {
                    int v = stack.Pop(), cc = v / h, rr = v % h;
                    if (rr < lowR) { lowR = rr; lowC = cc; }
                    int[] nc = { cc + 1, cc - 1, cc, cc };
                    int[] nr = { rr, rr, rr + 1, rr - 1 };
                    for (int k = 0; k < 4; k++)
                    {
                        if (nc[k] < 0 || nr[k] < 0 || nc[k] >= w || nr[k] >= h || seen[nc[k], nr[k]] || !grid[nc[k], nr[k]]) continue;
                        seen[nc[k], nr[k]] = true;
                        stack.Push(nc[k] * h + nr[k]);
                    }
                }
                if (reps != null) reps.Add(new Vector2(lowC * 16f, lowR * 16f));
            }
        }
        return count;
    }

    private void ScanRegistries()
    {
        AddObjects("switch", Map.switches == null ? null : Map.switches.Cast<Component>().Where(sw => !IsMechSwitch(sw)));
        AddObjects("teleportDoor", Map.teleportDoors == null ? null : Map.teleportDoors.Cast<Component>());
        AddObjects("cage", Map.cages == null ? null : Map.cages.Cast<Component>());
        AddObjects("zipline", UnityEngine.Object.FindObjectsOfType<ZipLine>().Cast<Component>());
        AddObjects("elevator", UnityEngine.Object.FindObjectsOfType<Elevator>().Cast<Component>());
        foreach (var e in UnityEngine.Object.FindObjectsOfType<Elevator>())
        {
            var boxes = e.GetComponentsInChildren<BoxCollider>().Where(c => !c.isTrigger && c.gameObject.layer == e.gameObject.layer && c.bounds.size.x >= 8f).ToList();
            if (boxes.Count == 0) continue;
            float low = boxes.Min(c => c.bounds.center.y), high = boxes.Max(c => c.bounds.center.y);
            // A GiantElevator's floor is three boxes side by side, with no roof over it
            Bounds floor = boxes.First(c => c.bounds.center.y == low).bounds, ceiling = boxes.First(c => c.bounds.center.y == high).bounds;
            foreach (var c in boxes)
            {
                if (c.bounds.center.y - low < 1f) floor.Encapsulate(c.bounds);
                if (high - c.bounds.center.y < 1f) ceiling.Encapsulate(c.bounds);
            }
            bool roofed = high - low >= 1f;
            var cab = new Cab
            {
                E = e, Roofed = roofed, FloorDy = floor.center.y - e.Y, CeilDy = ceiling.center.y - e.Y, FloorTopDy = floor.max.y - e.Y,
                CeilBottomDy = roofed ? ceiling.min.y - e.Y : floor.max.y - e.Y + JumpLiftPx, HalfW = floor.extents.x
            };
            CabSwitches(e, out cab.Up, out cab.Down);
            cabs.Add(cab);
        }
        gratings.AddRange(UnityEngine.Object.FindObjectsOfType<DoodadFloorGrating>());
        spikes.AddRange(UnityEngine.Object.FindObjectsOfType<Spikes>());
        blades.AddRange(UnityEngine.Object.FindObjectsOfType<SawBlade>());
        AddObjects("door", UnityEngine.Object.FindObjectsOfType<DoorDoodad>().Cast<Component>());
        AddObjects("hatch", UnityEngine.Object.FindObjectsOfType<HatchDoodad>().Cast<Component>());
        AddObjects("wormTunnel", UnityEngine.Object.FindObjectsOfType<AssMouthOrifice>().Cast<Component>());
        AddObjects("mech", UnityEngine.Object.FindObjectsOfType<MookArmouredGuy>().Cast<Component>());
        AddObjects("pickup", UnityEngine.Object.FindObjectsOfType<Pickupable>().Cast<Component>());
        int worms = UnityEngine.Object.FindObjectsOfType<AlienSandWorm>().Length;
        if (worms > 0) Count("sandworm", worms);
        flagsTotal = Map.checkPoints == null ? 0 : Map.checkPoints.Count(cp => cp != null);
        if (flagsTotal > 0) Count("checkpoint", flagsTotal);
        if (Map.newestHelicopter != null) Count("helicopter", 1);
    }

    private static bool IsMechSwitch(object instance)
    {
        var c = instance as Component;
        return c != null && c.GetComponentInParent<MookArmouredGuy>() != null;
    }

    private void AddObjects(string kind, IEnumerable<Component> objects)
    {
        if (objects == null) return;
        int n = 0;
        foreach (var o in objects)
        {
            if (o == null) continue;
            n++;
            mechs.Add(new Mech { Kind = kind, Pos = o.transform.position, Target = o });
        }
        if (n > 0) Count(kind, n);
    }

    private void Count(string kind, int n)
    {
        int have;
        found.TryGetValue(kind, out have);
        found[kind] = have + n;
    }

    private void ScanDoodads()
    {
        if (Map.MapData == null || Map.MapData.DoodadList == null) return;
        foreach (var info in Map.MapData.DoodadList)
        {
            string type = info.type.ToString();
            if (IgnoredDoodads.Contains(type) || DoodadKinds.ContainsKey(type)) continue;
            int have;
            unknownDoodads.TryGetValue(type, out have);
            unknownDoodads[type] = have + 1;
        }
        foreach (var info in Map.MapData.DoodadList)
        {
            string type = info.type.ToString(), kind;
            if (!DoodadKinds.TryGetValue(type, out kind) || found.ContainsKey(kind)) continue;
            int have;
            unplacedDoodads.TryGetValue(type, out have);
            unplacedDoodads[type] = have + 1;
        }
    }

    private bool Unplaced(string kind)
    {
        foreach (var type in unplacedDoodads.Keys) if (DoodadKinds[type] == kind) return true;
        return false;
    }

    private bool IsDriven(object o)
    {
        var bro = o as TestVanDammeAnim;
        if (bro == null) return false;
        foreach (var d in driven)
        {
            if (ReferenceEquals(bro, d.LastCharObj)) return true;
        }
        return false;
    }

    private bool DrivenNear(object instance, float rx, float ry)
    {
        var comp = instance as Component;
        if (comp == null) return false;
        Vector3 p = comp.transform.position;
        foreach (var d in driven)
        {
            var b = d.LastChar;
            if (b != null && Mathf.Abs(b.X - p.x) <= rx && Mathf.Abs(b.Y - p.y) <= ry) return true;
        }
        return false;
    }

    public void OnMechanicCall(string kind, string method, object instance, object[] args)
    {
        if (phase != "driving" || directCall) return;
        if (kind == "switch" && IsMechSwitch(instance)) return;
        // An override that calls its base runs two patched methods on one call
        if (lastMechFrame == Time.frameCount && ReferenceEquals(lastMechInstance, instance) && lastMechKind == kind) return;
        lastMechFrame = Time.frameCount;
        lastMechInstance = instance;
        lastMechKind = kind;
        bool byDriven = false;
        if (args != null)
        {
            foreach (var a in args) if (IsDriven(a)) byDriven = true;
        }
        if (kind == "door" || kind == "hatch") byDriven = DrivenNear(instance, 64f, 48f);
        else if (kind == "elevator") byDriven = DrivenNear(instance, 48f, 48f);
        else if (kind == "bouncy") byDriven = DrivenNear(instance, 16f, 32f);
        if (!byDriven) return;
        if (kind == "wormTunnel" && method == "Expel") return;
        RecordExercise(kind, "walk", null);
        MarkUsed(kind, instance as Component);
    }

    private void ReadMechanicStates(Driven d, TestVanDammeAnim bro)
    {
        Edge(d, "ladder", bro.actionState == ActionState.ClimbingLadder);
        Edge(d, "ceilingHang", bro.actionState == ActionState.Hanging);
        Edge(d, "zipline", bro.attachedToZipline != null);
        Edge(d, "mech", bro.pilottedUnit != null);
        Edge(d, "quicksand", bro.IsInQuicksand());
        Edge(d, "helicopter", bro.isOnHelicopter);
    }

    private void Edge(Driven d, string kind, bool now)
    {
        bool before;
        d.StatePrev.TryGetValue(kind, out before);
        d.StatePrev[kind] = now;
        if (now && !before)
        {
            RecordExercise(kind, "walk", null);
            MarkUsedNear(kind, d.LastChar);
        }
    }

    private void TrackFlagsAndRescues()
    {
        int flags = CountFlagsActivated();
        if (flags > lastFlagsActivated) RecordExercise("checkpoint", "walk", null);
        lastFlagsActivated = flags;
        int freed = CountFreed();
        if (freed > lastFreed) { RecordExercise("cage", "walk", null); MarkUsedNear("cage", driven[0].LastChar); }
        lastFreed = freed;
    }

    private static int CountFlagsActivated()
    {
        return Map.checkPoints == null ? 0 : Map.checkPoints.Count(cp => cp != null && cp.activated);
    }

    private static int CountFreed()
    {
        var hc = HeroController.Instance;
        return hc == null || hc.rescueBros == null ? 0 : hc.rescueBros.Count(rb => rb != null && rb.freed);
    }

    private void RecordExercise(string kind, string via, Dictionary<string, object> extra)
    {
        Dictionary<string, object> entry;
        if (!exercised.TryGetValue(kind, out entry))
        {
            entry = new Dictionary<string, object> { { "count", 0 }, { "first", T() }, { "via", via } };
            exercised[kind] = entry;
            AddEvent("mechanic", kind + " via " + via);
        }
        entry["count"] = (int)entry["count"] + 1;
        if (extra != null) foreach (var kv in extra) entry[kv.Key] = kv.Value;
        if (mechTarget != null && mechTarget.Kind == kind)
        {
            mechTarget.Used = true;
            mechTarget = null;
            mechArrivedAt = -1f;
        }
    }

    private void MarkUsed(string kind, Component target)
    {
        foreach (var m in mechs) if (m.Kind == kind && target != null && ReferenceEquals(m.Target, target)) m.Used = true;
    }

    private void MarkUsedNear(string kind, TestVanDammeAnim bro)
    {
        if (bro == null) return;
        Mech best = null;
        float bestD = 64f;
        foreach (var m in mechs)
        {
            if (m.Kind != kind || m.Used) continue;
            float dist = Vector2.Distance(m.Pos, new Vector2(bro.X, bro.Y));
            if (dist < bestD) { bestD = dist; best = m; }
        }
        if (best != null) best.Used = true;
    }

    private void PickMechanic(TestVanDammeAnim bro)
    {
        nextMechPick = gameNow + 1f;
        Vector2 here = new Vector2(bro.X, bro.Y);
        CheckPoint final = FinalFlag();
        float dir = final != null && final.X < bro.X ? -1f : 1f;
        Mech best = null;
        float bestD = float.MaxValue;
        foreach (var m in mechs)
        {
            if (m.Attempted || m.Used || !m.Drivable || !DrivableKinds.Contains(m.Kind)) continue;
            if (!exerciseAll && exercised.ContainsKey(m.Kind)) continue;
            if (Gone(m)) continue;
            if (Opened(m)) continue;
            var zip = m.Target as ZipLine;
            if (zip != null && m.Stand == null)
            {
                // A bro attaches falling past 16 below the line
                Vector3 a = zip.fromAnchorPoint, b = zip.toAnchorPoint;
                float near = float.MaxValue;
                for (int c = Map.GetCollumn(Mathf.Min(a.x, b.x)) + 1; c < Map.GetCollumn(Mathf.Max(a.x, b.x)); c++)
                {
                    float attach = Mathf.Lerp(a.y, b.y, (c * 16f - a.x) / (b.x - a.x)) - 16f;
                    int r = Map.GetRow(attach);
                    while (r > 1 && !Map.IsBlockSolid(c, r - 1)) r--;
                    float lift = attach - (r * 16f - 8f);
                    if (lift > 4f && lift < JumpLiftPx && Standable(c, r) && Mathf.Abs(c * 16f - here.x) < near)
                    {
                        near = Mathf.Abs(c * 16f - here.x);
                        m.Stand = new Vector2(c * 16f, r * 16f - 8f);
                    }
                }
                if (m.Stand == null) { m.Drivable = false; continue; }
            }
            Vector2 at = At(m);
            float ahead = (at.x - here.x) * dir;
            if (ahead < -32f || ahead > 240f || Mathf.Abs(at.y - here.y) > 160f) continue;
            float dist = Vector2.Distance(at, here);
            if (dist < bestD) { bestD = dist; best = m; }
        }
        if (best == null) return;
        var cage = best.Target as Cage;
        if (cage != null)
        {
            // A cage is a 2x2 block placed by its top-left cell, and fire frees it only from beside it, the near side first, or through one block from further
            int side = here.x <= cage.X + 8f ? -1 : 1;
            for (int i = 0; i < 4 && best.Stand == null; i++)
            {
                int s = i % 2 == 0 ? side : -side, c = s < 0 ? cage.collumn - 1 - i / 2 : cage.collumn + 2 + i / 2;
                int r = Standable(c, cage.row - 1) ? cage.row - 1 : cage.row;
                if (Standable(c, r)) best.Stand = new Vector2(c * 16f, r * 16f - 8f);
            }
        }
        mechTarget = best;
        best.Attempted = true;
        mechStuckMark = stuckEvents.Count;
        mechPickedAt = gameNow;
        mechBestDist = float.MaxValue;
        mechTargetUntil = gameNow + MechanicGiveUpSec;
        mechArrivedAt = -1f;
    }

    private static Vector2 At(Mech m)
    {
        if (m.Stand != null) return m.Stand.Value;
        if (ReferenceEquals(m.Target, null) || m.Target == null) return m.Pos;
        // Villagers carry their switches and an elevator its own, so these are aimed at where they are now
        Switch sw = null;
        var e = m.Target as Elevator;
        if (e != null)
        {
            MobileSwitch up, down;
            CabSwitches(e, out up, out down);
            sw = up == null ? down : down == null ? up : Stop(e, 1) - e.Y > e.Y - Stop(e, -1) ? up : down;
        }
        return (sw != null ? sw.transform : m.Target.transform).position;
    }

    private static void CabSwitches(Elevator e, out MobileSwitch up, out MobileSwitch down)
    {
        up = down = null;
        foreach (var sw in e.GetComponentsInChildren<MobileSwitch>())
        {
            if (sw.methodName == "GoUp") up = sw;
            else if (sw.methodName == "GoDown") down = sw;
        }
    }

    private void MarkSolid(Cab moved, float movedY)
    {
        var cells = ScenarioLevelRun.Solid;
        cells.Clear();
        foreach (var g in gratings) if (g != null && !g.isDead) cells.Add((g.collumn << 16) | g.row);
        foreach (var cab in cabs)
        {
            if (cab.E == null || !cab.E.gameObject.activeInHierarchy) continue;
            float x = cab.E.X, y = cab == moved ? movedY : cab.E.Y;
            for (int c = Map.GetCollumn(x - cab.HalfW + 1f); c <= Map.GetCollumn(x + cab.HalfW - 1f); c++)
            {
                cells.Add((c << 16) | Map.GetRow(y + cab.FloorDy));
                if (cab.Roofed) cells.Add((c << 16) | Map.GetRow(y + cab.CeilDy));
            }
        }
    }

    private static float Stop(Elevator e, int dir)
    {
        float ceiling = (float)ElevatorCeilingField.GetValue(e), floor = (float)ElevatorFloorField.GetValue(e);
        float y = e.Y;
        int row = Map.GetRow(y);
        while (dir > 0 ? y + 16f <= ceiling - 32f : y - 32f >= floor + 8f)
        {
            y += 16f * dir;
            row += dir;
            if ((Map.WasBlockOriginallySolid(e.collumn - 2, row - 1) && !Map.WasBlockOriginallySolid(e.collumn - 2, row))
                || (Map.WasBlockOriginallySolid(e.collumn + 2, row - 1) && !Map.WasBlockOriginallySolid(e.collumn + 2, row))) break;
        }
        return y;
    }

    private static bool InCab(Cab c, TestVanDammeAnim bro)
    {
        // A bro riding down falls behind the floor, and one jumping in the cab clings to the shaft wall under its ceiling
        return Mathf.Abs(bro.X - c.E.X) < c.HalfW - 4f && bro.Y > c.E.Y + c.FloorTopDy - 8f && bro.Y < c.E.Y + c.CeilBottomDy;
    }

    private static float PathCost(NavPath path, GridPoint to)
    {
        if (path == null || path.points.Count == 0) return float.MaxValue;
        PathPoint end = path.points[path.points.Count - 1];
        return path.points.Count + 4f * (Mathf.Abs(end.collumn - to.collumn) + Mathf.Abs(end.row - to.row));
    }

    private static bool Opened(Mech m)
    {
        return !m.Used && ((m.Target is DoorDoodad && (bool)DoorOpenedField.GetValue(m.Target)) || (m.Target is HatchDoodad && (bool)HatchOpenedField.GetValue(m.Target)));
    }

    private static bool Gone(Mech m)
    {
        // A destroyed target compares equal to null but keeps its reference, and a broken door stays in the scene as debris
        var doodad = m.Target as Doodad;
        return !ReferenceEquals(m.Target, null) && (m.Target == null || !m.Target.gameObject.activeInHierarchy || (doodad != null && doodad.isDead));
    }

    private void GiveUpMechanic()
    {
        var m = mechTarget;
        mechTarget = null;
        mechArrivedAt = -1f;
        if (m == null || m.Used) return;
        bool gone = Gone(m);
        if (!gone && direct && TryDirect(m)) return;
        if (!gone && !m.NoRetry && (driven[0].StuckLevel > 0 || stuckEvents.Count > mechStuckMark) && m.Retries++ < 2)
        {
            m.Attempted = false;
            return;
        }
        if (!exercised.ContainsKey(m.Kind))
        {
            missed.Add(new Dictionary<string, object>
            {
                { "kind", m.Kind }, { "at", new[] { Mathf.Round(m.Pos.x), Mathf.Round(m.Pos.y) } },
                { "attempted", true }, { "reason", gone ? "destroyed before it was used" : m.NoRetry ? "not used in time, with no full route to it after a teleport" : "not used in time after targeting it" }
            });
        }
    }

    private bool TryDirect(Mech m)
    {
        var bro = driven[0].LastChar;
        if (bro == null || m.Target == null) return false;
        directCall = true;
        try
        {
            if (m.Kind == "zipline") ((ZipLine)m.Target).AttachUnit(bro);
            else if (m.Kind == "elevator") ((Elevator)m.Target).GoUp();
            else if (m.Kind == "switch") ((Switch)m.Target).Activate(bro);
            else return false;
        }
        catch (Exception e)
        {
            ScenarioLevelRun.NoteError("direct " + m.Kind + ": " + e.Message);
            return false;
        }
        finally
        {
            directCall = false;
        }
        m.Used = true;
        RecordExercise(m.Kind, "direct", null);
        return true;
    }

    private void UseMechanicOnArrival(Driven d, TestVanDammeAnim bro, bool[] want)
    {
        if (d != driven[0] || mechTarget == null) return;
        var m = mechTarget;
        Vector2 at = At(m);
        bool cage = m.Kind == "cage";
        // Fire frees a cage only from beside it, not from its top or a ladder by it, which can carry a bro off that spot again
        // Up climbs a ladder only from its own column, and an elevator's switch takes the bro along only from inside its cab
        bool arrived = Mathf.Abs(at.x - bro.X) < (cage ? 12f : m.Kind == "ladder" || m.Kind == "elevator" ? 8f : 16f) && Mathf.Abs(at.y - bro.Y) < (cage ? 8f : 24f);
        if (!arrived && cage) mechArrivedAt = -1f;
        if (!arrived && mechArrivedAt < 0f) return;
        if (mechArrivedAt < 0f) mechArrivedAt = gameNow;
        int face = m.Pos.x >= bro.X ? 1 : -1;
        switch (m.Kind)
        {
            case "ladder": want[Up] = true; break;
            case "switch":
            case "teleportDoor":
            case "mech":
            case "elevator": Press(d, Melee, 3); break;
            // A door or hatch opens only to melee; bullets break it.
            case "door":
            case "hatch":
                Hold(want, face);
                if (!bro.canAirdash || (bro.transform.localScale.x < 0f ? -1 : 1) == face) Press(d, Melee, 3);
                break;
            case "cage": Hold(want, face); want[Fire] = true; break;
            // Down held stops a bro attaching to a zipline
            case "zipline": want[Down] = false; Press(d, Jump, 12); break;
            case "bouncy": Press(d, Jump, 12); break;
            case "quicksand":
                if (gameNow - mechArrivedAt > 1f) Press(d, Jump, 12);
                break;
            case "wormTunnel": Hold(want, face); break;
        }
    }

    private Dictionary<string, object> BuildContext()
    {
        var ctx = new Dictionary<string, object>();
        ctx["scene"] = SceneManager.GetActiveScene().name;
        try { ctx["campaign"] = LevelSelectionController.currentCampaign == null ? null : LevelSelectionController.currentCampaign.name; } catch { ctx["campaign"] = null; }
        try { ctx["levelIndex"] = LevelSelectionController.CurrentLevelNum; } catch { ctx["levelIndex"] = null; }
        ctx["levelName"] = Map.MapData == null ? null : Map.MapData.levelDescription;
        var list = new List<object>();
        foreach (int n in players)
        {
            var p = HeroController.players[n];
            list.Add(new Dictionary<string, object>
            {
                { "n", n }, { "bro", p == null || p.character == null ? null : p.character.GetType().Name }, { "lives", p == null ? 0 : p.Lives }
            });
        }
        ctx["players"] = list;
        return ctx;
    }

    private Dictionary<string, object> BuildSurvey()
    {
        var s = new Dictionary<string, object>();
        s["widthCells"] = Map.Width;
        s["heightCells"] = Map.Height;
        s["widthPx"] = Map.Width * 16;
        s["theme"] = Map.MapData == null ? null : Map.MapData.theme.ToString();
        s["onlyTriggersCanWinLevel"] = Map.MapData != null && Map.MapData.onlyTriggersCanWinLevel;
        int enemies = 0;
        if (Map.units != null) enemies = Map.units.Count(u => u != null && u.gameObject.activeInHierarchy && Hostile(u, players[0]) && u.health > 0);
        s["enemies"] = enemies;
        s["bosses"] = UnityEngine.Object.FindObjectsOfType<Boss>().Select(b => b.GetType().Name).Distinct().ToArray();
        s["checkpoints"] = flagsTotal;
        s["helicopter"] = Map.newestHelicopter != null;
        var bro = HeroController.players[players[0]] == null ? null : HeroController.players[players[0]].character;
        if (bro == null) { s["note"] = "no character to survey from"; return s; }
        s["spawn"] = new Dictionary<string, object> { { "x", Mathf.Round(bro.X) }, { "y", Mathf.Round(bro.Y) } };
        CheckPoint final = FinalFlag();
        s["finalFlag"] = final == null ? null : new Dictionary<string, object> { { "x", Mathf.Round(final.X) }, { "y", Mathf.Round(final.Y) } };
        if (final != null)
        {
            int goalCol = Map.GetCollumn(final.X), goalRow = Map.GetRow(final.Y + 4f);
            bool full;
            NavPath path;
            try
            {
                MarkHazards();
                path = Search(new GridPoint(bro.collumn, bro.row), new GridPoint(goalCol, goalRow), Agent(bro).capabilities, out full, null);
            }
            finally
            {
                ClearHazards();
            }
            s["pathToFinalFlag"] = full;
            s["pathNodes"] = path == null ? 0 : path.points.Count;
        }
        else
        {
            s["pathToFinalFlag"] = null;
        }
        return s;
    }

    private void AddEvent(string type, string detail)
    {
        if (events.Count < MaxEvents) events.Add(new Dictionary<string, object> { { "t", T() }, { "type", type }, { "detail", detail } });
    }

    private Dictionary<string, object> Check(string name, bool passed, string detail)
    {
        return new Dictionary<string, object> { { "name", name }, { "passed", passed }, { "detail", detail } };
    }

    private void Finish(string how, string detail)
    {
        if (phase == "done") return;
        phase = "done";
        outcome = how;
        ScenarioLevelRun.Outcome = how;
        outcomeDetail = detail;
        if (hold != null) EndHold(hold, KitDone(hold.Rec) ? "ran" : "run-ended", null);
        ReleaseRescues();
        for (int i = 0; i < 4; i++) { ScenarioLevelRun.Owned[i] = false; Array.Clear(ScenarioLevelRun.Desired[i], 0, 10); }
        try
        {
            ScenarioLevelRun.ReportJson = ScenarioLevelRun.Json.Write(BuildReport());
        }
        catch (Exception e)
        {
            ScenarioLevelRun.Passed = false;
            ScenarioLevelRun.ReportJson = ScenarioLevelRun.Json.Write(new Dictionary<string, object>
            {
                { "scenario", "level-run" }, { "passed", false }, { "outcome", "error" }, { "errors", new[] { "report failed: " + e.Message } }
            });
        }
        ScenarioLevelRun.Phase = "done";
        ScenarioLevelRun.Done = true;
        ScenarioLevelRun.Log("done: " + how + (detail == null ? "" : " - " + detail));
    }

    private Dictionary<string, object> BuildReport()
    {
        var checks = new List<object>();
        bool surveyMode = outcome == "survey";
        if (!surveyMode && driveStarted)
        {
            if (durationSec <= 0f)
            {
                string exitDetail;
                if (outcome == "finished") exitDetail = "finished at " + T() + " s" + (helicopterVictory ? " at the helicopter" : " (not the helicopter)");
                else exitDetail = outcome + (outcomeDetail == null ? "" : " (" + outcomeDetail + ")") + " at " + T() + " s: " + ProgressText();
                checks.Add(Check("reachedExit", outcome == "finished", exitDetail));
            }
            if (forceDeathAt >= 0f)
            {
                string forcedText = !deathForced ? "no forced death: " + (forceDeath == "auto" ? "the bro was never alive and controllable while his respawn point was over standable ground, the exit near or 60% of the budget spent"
                    : "the run ended before " + forceDeathAt + " s or the bro was never alive and controllable")
                    : !forcedDeathSeen ? "forced at " + Mathf.Round((deathForcedAt - driveStartTime) * 10f) / 10f + " s, the bro did not die"
                    : !forcedRespawnSeen ? "forced death seen, no respawn" : deathDetail;
                checks.Add(Check("deathAndRespawn", forcedDeathSeen && forcedRespawnSeen, forcedText + "; natural deaths " + naturalDeaths));
            }
            var parts = new List<string>();
            bool allUsed = true;
            for (int i = 0; i < ActionNames.Length; i++)
            {
                parts.Add(ActionNames[i] + " " + actionCounts[i] + (actionForced[i] ? " (forced)" : ""));
                if (actionCounts[i] == 0) allUsed = false;
            }
            checks.Add(Check("actionsUsed", allUsed, string.Join(", ", parts.ToArray()) + "; special ammo spent " + characters.Sum(c => c.AmmoSpent)
                + "; special ran " + characters.Sum(c => c.Special.Runs) + ", melee ran " + characters.Sum(c => c.Melee.Runs)));
            if (swapped) checks.Add(Check("drivenAfterSwap", actionsSinceSwap > 0, actionsSinceSwap + " action presses since the last character swap"));
            checks.Add(Check("enemiesEngaged", seenEnemies.Count > 0, "seen " + seenEnemies.Count + ", killed " + killedEnemies.Count
                + ", gone without a death seen " + despawnedEnemies.Count));
            if (required.Count > 0)
            {
                var gaps = new List<string>();
                foreach (var k in required)
                {
                    if (exercised.ContainsKey(k)) continue;
                    gaps.Add(k + (found.ContainsKey(k) ? " (found, not exercised)"
                        : Unplaced(k) ? " (in the level data with no object to reach)" : " (not found on this level)"));
                }
                checks.Add(Check("mechanicsRequired", gaps.Count == 0, gaps.Count == 0 ? "all exercised: " + string.Join(", ", required.ToArray()) : string.Join("; ", gaps.ToArray())));
            }
            foreach (var h in holds) checks.Add(Check(h.Check, h.Result == "ran", h.Detail));
        }
        else if (surveyMode)
        {
            checks.Add(Check("surveyed", surveyBlock != null, surveyBlock == null ? "no survey" : "scanned"));
        }
        checks.Add(Check("noRunnerErrors", ScenarioLevelRun.Errors.Count == 0 && outcome != "error",
            ScenarioLevelRun.Errors.Count == 0 && outcome != "error" ? "none" : (outcomeDetail ?? ScenarioLevelRun.Errors.Count + " errors")));

        bool passed = true;
        foreach (Dictionary<string, object> c in checks) if (!(bool)c["passed"]) passed = false;
        ScenarioLevelRun.Passed = passed;

        missed.RemoveAll(o => exercised.ContainsKey((string)((Dictionary<string, object>)o)["kind"]));
        foreach (var kv in found)
        {
            if (surveyMode || exercised.ContainsKey(kv.Key) || kv.Key == "sandworm") continue;
            bool listed = false;
            foreach (Dictionary<string, object> m in missed) if ((string)m["kind"] == kv.Key) listed = true;
            if (listed) continue;
            Mech retried = mechs.FirstOrDefault(m => m.Kind == kv.Key && m.Retries > 0 && !m.Used);
            Mech first = retried ?? mechs.FirstOrDefault(m => m.Kind == kv.Key);
            Vector2? at = first != null ? first.Pos : kv.Key == "wormTunnel" && tunnelReps.Count > 0 ? tunnelReps[0] : (Vector2?)null;
            missed.Add(new Dictionary<string, object>
            {
                { "kind", kv.Key }, { "at", at == null ? null : new[] { Mathf.Round(at.Value.x), Mathf.Round(at.Value.y) } },
                { "attempted", retried != null },
                { "reason", retried != null ? "not used in time after targeting it" : DrivableKinds.Contains(kv.Key) ? "never within reach of the route" : "no driver for this kind" }
            });
        }

        var mechanics = new Dictionary<string, object>();
        mechanics["found"] = found;
        mechanics["exercised"] = exercised;
        mechanics["missed"] = missed;
        var unknown = unknownDoodads.Select(kv => (object)new Dictionary<string, object> { { "doodadType", kv.Key }, { "count", kv.Value } }).ToList();
        foreach (var kv in unplacedDoodads)
        {
            if (exercised.ContainsKey(DoodadKinds[kv.Key])) continue;
            unknown.Add(new Dictionary<string, object>
            {
                { "doodadType", kv.Key }, { "count", kv.Value }, { "kind", DoodadKinds[kv.Key] }, { "reason", "in the level data with no object to reach" }
            });
        }
        mechanics["unknown"] = unknown;
        if (required.Count > 0) mechanics["required"] = required;

        var report = new Dictionary<string, object>();
        report["scenario"] = surveyMode ? "level-survey" : "level-run";
        report["passed"] = passed;
        report["outcome"] = outcome;
        report["durationSec"] = driveStarted ? T() : 0f;
        report["args"] = argsEcho;
        report["context"] = context;
        report["checks"] = checks;
        if (surveyMode) report["survey"] = surveyBlock;
        else
        {
            report["assisted"] = assisted;
            report["progress"] = Progress();
            report["characters"] = characters.Select(c => (object)RecordJson(c)).ToList();
            report["events"] = events;
            report["stuck"] = stuckEvents;
        }
        report["mechanics"] = mechanics;
        report["enemySuppression"] = ScenarioLevelRun.Suppression;
        report["spawnAsEnemy"] = ScenarioLevelRun.SpawnAsEnemy;
        report["errors"] = ScenarioLevelRun.Errors.ToList();
        return report;
    }

    private bool ExitTarget(out string kind, out Vector2 pos)
    {
        if (HelicopterLadder(out pos)) { kind = "helicopter"; return true; }
        var p = Portal();
        if (p != null) { kind = "portal"; pos = p.transform.position; return true; }
        CheckPoint final = FinalFlag();
        if (final != null) { kind = "finalFlag"; pos = new Vector2(final.X, final.Y); return true; }
        Cab lift = ExitLift();
        if (lift != null) { kind = "exitElevator"; pos = lift.Down.transform.position; return true; }
        Trigger exit = ExitTrigger();
        if (exit != null) { kind = "exitTrigger"; pos = BoxCenter(exit); return true; }
        kind = null;
        return false;
    }

    private void TrackProgress(TestVanDammeAnim bro)
    {
        string kind;
        Vector2 pos;
        if (!ExitTarget(out kind, out pos)) return;
        float dist = Vector2.Distance(new Vector2(bro.X, bro.Y), pos);
        if (kind != progressTarget) progressRemaining = dist;
        else progressRemaining = Mathf.Min(progressRemaining, dist);
        progressTarget = kind;
        progressTargetPos = pos;
        progressStartDist = Vector2.Distance(startPos, pos);
    }

    private float ProgressPercent()
    {
        if (outcome == "finished") return 100f;
        if (progressTarget == null)
        {
            float span = RightCol() * 16f - startX;
            return span > 0f ? Mathf.Clamp(Mathf.Round((furthestX - startX) / span * 100f), 0f, 100f) : 0f;
        }
        if (progressStartDist <= 0f) return 100f;
        return Mathf.Clamp(Mathf.Round((1f - progressRemaining / progressStartDist) * 100f), 0f, 100f);
    }

    private Dictionary<string, object> Progress()
    {
        return new Dictionary<string, object>
        {
            { "startX", Mathf.Round(startX) }, { "furthestX", Mathf.Round(furthestX) }, { "mapWidthPx", Map.Width * 16f },
            { "target", progressTarget ?? "rightEdge" },
            { "targetAt", progressTarget == null ? null : new[] { Mathf.Round(progressTargetPos.x), Mathf.Round(progressTargetPos.y) } },
            { "remainingPx", progressTarget == null ? (object)null : Mathf.Round(progressRemaining) },
            { "percent", ProgressPercent() },
            { "flagsActivated", CountFlagsActivated() }, { "flagsTotal", flagsTotal },
            { "lastStuck", stuckEvents.Count == 0 ? null : stuckEvents[stuckEvents.Count - 1] }
        };
    }

    private string ProgressText()
    {
        string toward = progressTarget == null
            ? "furthest x " + Mathf.Round(furthestX) + " toward the right edge"
            : "closest " + Mathf.Round(progressRemaining) + " px from the " + progressTarget + " (" + Mathf.Round(progressStartDist) + " px at the start)";
        return toward + ", " + ProgressPercent() + " %, " + CountFlagsActivated() + " of " + flagsTotal + " flags";
    }
}
