// #name Clip Recorder
// #description Record one input plan as raw RGB24 frames of a box around a player's bro under a held 30 fps capture clock, for run_test_script's clip, with PNG stills of the scene and the plain backdrop, of a box or the whole screen, at a frame or from a press. Writes frames.rgb, the frames.tsv sidecar with any declared columns, events.tsv for declared events, the stills and a done, error or unloaded sentinel into outDir.
// #tags video, clip, capture, testing
// #args outDir: Directory the game writes the frames, the sidecar and the sentinel into (created if missing)
// #args plan: The simulate_input arguments of the plan to record, as JSON
// #args player: Player index whose character the box follows (default 0)
// #args frames: Frames to record, at 30 a second
// #args width: Width of the box in whole world units, and of each frame in pixels
// #args height: Height of the box in whole world units, and of each frame in pixels
// #args offsetX: World units added to the box center's x (default 0)
// #args offsetY: World units added to the box center's y (default 0)
// #args follow: "false" keeps the box where it was on the first recorded frame (default true)
// #args backdrop: A color as #RRGGBB to render the frames on, with the level's scenery hidden (default none)
// #args video: "false" renders and writes no clip frames (default true)
// #args stills: JSON list of {at, frames, width, height, screen, centerX, centerY}: at is a recorded frame number or an input driver action whose press starts the still; screen true takes the whole screen, width and height being its size; centerX and centerY fix its center (default the clip frame's)
// #args stillBackdrop: The color as #RRGGBB of the stills' plain-backdrop renders (default #FF00FF)
// #args claim: The token of the claim run_test_script took for this recording
// #args hold: Seconds a finished recording keeps the game claimed under claim, for the server to fetch outDir (default 0)
// #args columns: JSON list of declared reads {name, of, path, pick}, each a sidecar column after gameFrame (default none)
// #args events: JSON list of {method, when, values, caller}, each call of a method written to events.tsv (default none)

using System.Globalization;
using System.IO;
using System.Reflection.Emit;
using System.Text;
using Newtonsoft.Json.Linq;

public class ClipRecorder : MonoBehaviour
{
    private const string SourceHash = "RECORDER_SOURCE_HASH";
    // The server renames the class per run, so neither name may contain it
    private const string HarmonyId = "unity-inspector-mcp.clip-recorder";
    private const string ResidentSlot = "UnityInspector.Recorder.Resident";
    private const int Rate = 30;
    private const int Seed = 30;
    private const string FramesFile = "frames.rgb";
    private const string SidecarFile = "frames.tsv";
    private const string DoneFile = "done";
    private const string ErrorFile = "error";
    private const string UnloadedFile = "unloaded";
    private const string EventsFile = "events.tsv";
    private const string SidecarHeader = "frame\trealMs\tcenterX\tcenterY\tbroX\tbroY\tkeys\tflags\tgameFrame";
    private const string EventsHeader = "gameFrame\tframe\tmethod\twhen\targs\tvalues\tcaller";
    private const int CallerDepth = 8;
    private static readonly string[] RealClockReaders = {
        "TestVanDammeAnim:Land:1", "TestVanDammeAnim:Jump:1", "Broden:CheckInput:2", "PathfindingController:FindPath:2", "Player:Update:1", "WeepingController:Update:1",
        "Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:HasFired:1", "Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:CanRevive:1",
    };
    private static readonly string[] SharedServices = { "ParticleCollisionAnimator", "ParticleVapourTrailFollowAnimator", "HeroController", "WindController", "TriggerManager" };
    private static readonly MethodInfo[] RealGetters = {
        AccessTools.PropertyGetter(typeof(Time), "realtimeSinceStartup"), AccessTools.PropertyGetter(typeof(Time), "unscaledTime"), AccessTools.PropertyGetter(typeof(Time), "unscaledDeltaTime"),
    };
    private static readonly string[] RealClocks = { "RecordingRealtime", "RecordingUnscaledTime", "RecordingUnscaledDelta" };
    // Every real clock value is a multiple of 1/512 s, exact in float below 2^15 s, so a difference of two never rounds by how long the game has run
    private const double RealStep = 17.0 / 512;
    private static double realBase;
    private static double unscaledBase;
    private static readonly FieldInfo RandomSlot = AccessTools.Field(typeof(NonDeterministicRandom), "random");
    // Brostbuster draws its proton sparks from a System.Random of its own, seeded from the clock at launch
    private static FieldInfo BrostbusterRandom;
    private static bool brostbusterResolved;
    private static readonly string[] BackgroundMethods = { "Update", "LateUpdate", "FixedUpdate", "Start" };
    private static readonly string[] HitMethods = { "Damage", "DamageOptional", "DamageInternal", "Death", "Collapse", "CollapseForced", "ActuallyCollapse", "DestroyBlockInternal", "Disturb", "CrumbleBridge" };
    private const int PlanScope = 0;
    private const int BackgroundScope = 1;
    private const int SharedScope = 2;
    private static readonly HashSet<int> background = new HashSet<int>();
    private static readonly HashSet<int> shared = new HashSet<int>();
    private static readonly HashSet<Type> patchedTypes = new HashSet<Type>();
    private static readonly List<Type> sharedTypes = new List<Type>();
    private static readonly Assembly ModAssembly = typeof(Unity_Inspector_Mod.InputSimulator).Assembly;
    private static HarmonyMethod enterScope;
    private static HarmonyMethod leaveScope;
    private static int scope;
    private static UnityEngine.Random.State backgroundState;
    private static Randomf backgroundRandom;
    private static UnityEngine.Random.State sharedState;
    private static Randomf sharedRandom;
    private static UnityEngine.Random.State planState;
    private static Randomf planRandom;
    private static readonly Dictionary<Renderer, int> planRenderers = new Dictionary<Renderer, int>();
    private static readonly Dictionary<Renderer, Vector3> scenery = new Dictionary<Renderer, Vector3>();
    private static int spawnCount;
    private static readonly Dictionary<IntPtr, List<EventEntry>> beforeEntries = new Dictionary<IntPtr, List<EventEntry>>();
    private static readonly Dictionary<IntPtr, List<EventEntry>> afterEntries = new Dictionary<IntPtr, List<EventEntry>>();
    private static readonly HashSet<IntPtr> eventMethods = new HashSet<IntPtr>();
    private static readonly HashSet<Type> trackedTypes = new HashSet<Type>();
    private static readonly HashSet<MethodBase> trackedConstructors = new HashSet<MethodBase>();
    private static readonly Dictionary<Type, string> untrackedTypes = new Dictionary<Type, string>();
    private static readonly Dictionary<Assembly, bool> patcherAssemblies = new Dictionary<Assembly, bool>();
    private static bool eventFailureLogged;
    private static bool reading;

    private static readonly Harmony harmony = new Harmony(HarmonyId);
    private static bool installed;
    private static Type resident;
    // ScriptContext's Logger is the script's own only while Main()/Unload() is running
    private static Action<string> cachedLogger;
    private static ClipRecorder instance;

    private string outDir;
    private PlanRunner runner;
    private int player;
    private int total;
    private int width;
    private int height;
    private Vector3 offset;
    private bool follow;
    private bool backdropOn;
    private Color32 fill;
    private string claim;
    private float hold;
    private int levelSeed;

    private SceneCrop crop;
    private FileStream frames;
    private Color32[] filled;
    private byte[] rgb;
    private readonly List<string> rows = new List<string>();
    private ReadPath.Reader[] columns = new ReadPath.Reader[0];
    private readonly List<object[]> columnRows = new List<object[]>();
    private readonly List<EventCall> calls = new List<EventCall>();
    private readonly List<MethodBase> eventTargets = new List<MethodBase>();
    private readonly List<Type> trackTargets = new List<Type>();
    private bool eventsDeclared;
    private int eventFrom = -1;
    private int lastRowFrame = -1;
    private bool video;
    private bool boxless;
    private List<Still> stills = new List<Still>();
    private SceneCrop sceneCrop;
    private SceneCrop stillCrop;
    private SceneCrop screenScene;
    private SceneCrop screenBackdrop;

    private class Still
    {
        public int At = -1;
        public int Key = -1;
        public int Count;
        public int Width;
        public int Height;
        public bool WholeScreen;
        public bool FixedCenter;
        public float CenterX;
        public float CenterY;
        public int First = -1;
        public int Written;
        public int Offscreen;
        public Color32[] SceneFill;
        public Color32[] BackdropFill;
    }

    private class EventEntry
    {
        public string Method;
        public bool After;
        public Type Named;
        public string[] Names;
        public ReadPath.Reader[] Values;
        public bool[] OnThis;
        public bool Caller;
    }

    private class EventCall
    {
        public int GameFrame;
        public int Frame;
        public EventEntry Entry;
        public object[] Args;
        public object[] Values;
        public MethodBase[] Caller;
    }

    private bool clockHeld;
    private int savedCaptureFramerate;
    private int savedTargetFrameRate;
    private int savedVSyncCount;
    private UnityEngine.Random.State savedRandomState;
    private object savedRandom;
    private object savedBrostbusterRandom;
    // The game's 0.0167 s fixed step runs 0.0333 s a frame, so one frame in 250 runs one step
    private const float FixedLag = 0.9f;
    private int alignStage;
    private float alignTo;
    private float savedFixedDeltaTime;
    private float fixedLevelTime;
    private int fixedFrame = -1;

    private TestVanDammeAnim subject;

    private bool started;
    private bool finished;
    private bool failed;
    private int startFrame = -1;
    private int handledFrame = -1;
    private int recorded;
    private int noCharacter;
    private int offscreen;
    private float realStart;
    private Vector3 center;
    private bool centerSet;

    private Array keyStates;
    private FieldInfo downFrom;
    private FieldInfo upFrom;
    private string[] keyNames;

    private static void Log(string message)
    {
        if (cachedLogger != null) cachedLogger(message);
    }

    public static void Main()
    {
        object[] slot = AppDomain.CurrentDomain.GetData(ResidentSlot) as object[];
        if (slot != null && slot[0] as string == SourceHash && slot[1] as Type != typeof(ClipRecorder))
        {
            resident = (Type)slot[1];
            Forward("Main");
            return;
        }
        cachedLogger = ScriptContext.Logger;
        string outDir = ScriptContext.GetArg("outDir", "");
        ClipRecorder created = null;
        PlanRunner armed = null;
        try
        {
            string claim = ScriptContext.GetArg("claim", "");
            string held = LiveClaim.Holder(claim);
            if (held != null) throw new Exception("another animation-capture sweep or clip recording, into " + held + ", holds this game");
            AppDomain.CurrentDomain.SetData(ResidentSlot, new object[] { SourceHash, typeof(ClipRecorder) });
            ClearEvents();
            spawnCount = 0;
            scope = PlanScope;
            reading = false;
            eventFailureLogged = false;
            if (outDir == "") throw new Exception("outDir is required");
            Directory.CreateDirectory(outDir);
            foreach (string name in new[] { FramesFile, SidecarFile, EventsFile, DoneFile, ErrorFile, UnloadedFile })
            {
                string file = Path.Combine(outDir, name);
                if (File.Exists(file)) File.Delete(file);
            }

            armed = PlanRunner.Arm(ScriptContext.GetArg("plan", "{}"));
            int player = ParseInt(ScriptContext.GetArg("player", "0"), 0);
            int total = ParseInt(ScriptContext.GetArg("frames", "0"), 0);
            int width = ParseInt(ScriptContext.GetArg("width", "0"), 0);
            int height = ParseInt(ScriptContext.GetArg("height", "0"), 0);
            if (total < 1 || width < 1 || height < 1) throw new Exception("frames, width and height must all be positive");
            string backdrop = ScriptContext.GetArg("backdrop", "");
            Color32 fill = backdrop == "" ? new Color32(0, 0, 0, 255) : PlainBackdrop.ParseColor(backdrop);
            bool video = ScriptContext.GetArg("video", "true") != "false";
            Color32 stillFill = PlainBackdrop.ParseColor(ScriptContext.GetArg("stillBackdrop", PlainBackdrop.DefaultColor));
            JArray stillList = JArray.Parse(ScriptContext.GetArg("stills", "[]"));
            JArray columnList = JArray.Parse(ScriptContext.GetArg("columns", "[]"));
            JArray eventList = JArray.Parse(ScriptContext.GetArg("events", "[]"));
            bool boxless = !video && stillList.All(entry => entry["screen"] != null && (bool)entry["screen"]);
            if (!boxless && Character(player) == null) throw new Exception("player " + player + " has no character");

            GameObject go = new GameObject("ClipRecorder");
            // PauseController.PauseGameObjects deactivates every active object not tagged Unpausable
            go.tag = "Unpausable";
            UnityEngine.Object.DontDestroyOnLoad(go);
            ScriptContext.GameObjects.Add(go);
            instance = go.AddComponent<ClipRecorder>();
            created = instance;
            instance.outDir = outDir;
            instance.runner = armed;
            instance.player = player;
            instance.total = total;
            instance.width = width;
            instance.height = height;
            instance.offset = new Vector3(ParseFloat(ScriptContext.GetArg("offsetX", "0"), 0f), ParseFloat(ScriptContext.GetArg("offsetY", "0"), 0f), 0f);
            instance.follow = ScriptContext.GetArg("follow", "true") != "false";
            instance.backdropOn = backdrop != "";
            instance.fill = fill;
            instance.claim = claim;
            instance.hold = ParseFloat(ScriptContext.GetArg("hold", "0"), 0f);
            instance.video = video;
            instance.boxless = boxless;
            if (video)
            {
                instance.filled = Filled(width * height, fill);
                instance.rgb = new byte[width * height * 3];
            }
            Camera backdropCamera = null;
            if (instance.backdropOn || stillList.Count > 0)
            {
                backdropCamera = PlainBackdrop.CreateCamera();
                ScriptContext.GameObjects.Add(backdropCamera.gameObject);
            }
            instance.crop = new SceneCrop(instance.backdropOn ? backdropCamera : null, fill, Log);
            try
            {
                Type simulator = typeof(Unity_Inspector_Mod.InputSimulator);
                instance.keyStates = AccessTools.Field(simulator, "keys").GetValue(null) as Array;
                instance.keyNames = AccessTools.Field(simulator, "KeyNames").GetValue(null) as string[];
                Type state = AccessTools.Inner(simulator, "KeyState");
                instance.downFrom = AccessTools.Field(state, "DownFrom");
                instance.upFrom = AccessTools.Field(state, "UpFrom");
                if (instance.keyStates == null || instance.keyNames == null || instance.downFrom == null || instance.upFrom == null) instance.keyStates = null;
            }
            catch (Exception keysError)
            {
                instance.keyStates = null;
                Log("The sidecar's keys column reads ? since the input driver's key states could not be read: " + keysError.Message);
            }
            foreach (JToken entry in stillList)
            {
                Still still = new Still();
                JToken at = entry["at"];
                if (at.Type == JTokenType.Integer) still.At = (int)at;
                else
                {
                    still.Key = instance.keyNames == null ? -1 : Array.IndexOf(instance.keyNames, ((string)at).ToLowerInvariant());
                    if (still.Key < 0 || instance.keyStates == null) Log("A still at the press of " + at + " cannot start: the input driver's key states could not be read");
                }
                still.Count = (int)entry["frames"];
                still.Width = (int)entry["width"];
                still.Height = (int)entry["height"];
                still.WholeScreen = entry["screen"] != null && (bool)entry["screen"];
                if (entry["centerX"] != null)
                {
                    still.FixedCenter = true;
                    still.CenterX = (float)entry["centerX"];
                    still.CenterY = (float)entry["centerY"];
                }
                if (still.Count < 1 || still.Width < 1 || still.Height < 1) throw new Exception("a still's frames, width and height must all be positive");
                if (!still.WholeScreen)
                {
                    still.SceneFill = Filled(still.Width * still.Height, new Color32(0, 0, 0, 255));
                    still.BackdropFill = Filled(still.Width * still.Height, stillFill);
                }
                instance.stills.Add(still);
            }
            if (instance.stills.Any(still => !still.WholeScreen))
            {
                instance.sceneCrop = new SceneCrop(null, new Color32(0, 0, 0, 255), Log);
                instance.stillCrop = new SceneCrop(backdropCamera, stillFill, Log);
            }
            if (instance.stills.Any(still => still.WholeScreen))
            {
                instance.screenScene = new SceneCrop(null, new Color32(0, 0, 0, 255), Log);
                instance.screenBackdrop = new SceneCrop(backdropCamera, stillFill, Log);
            }
            instance.columns = columnList.Select(c => ReadPath.Resolve((string)c["name"], (string)c["of"], (string)c["path"], (string)c["pick"])).ToArray();
            foreach (JToken declared in eventList)
            {
                EventEntry entry = new EventEntry();
                entry.Method = (string)declared["method"];
                entry.After = (string)declared["when"] == "after";
                entry.Caller = declared["caller"] != null && (bool)declared["caller"];
                MethodBase original = ReadPath.ResolveMethod(entry.Method);
                Type named = ReadPath.EventType(entry.Method, original);
                if (!original.IsStatic && named != original.DeclaringType) entry.Named = named;
                JArray values = declared["values"] as JArray ?? new JArray();
                entry.Names = new string[values.Count];
                entry.Values = new ReadPath.Reader[values.Count];
                entry.OnThis = new bool[values.Count];
                for (int i = 0; i < values.Count; i++)
                {
                    JToken value = values[i];
                    entry.Names[i] = (string)value["name"];
                    entry.OnThis[i] = (string)value["of"] == "this";
                    if (entry.OnThis[i] && original.IsStatic)
                        throw new ReadPath.ReadPathException("Event method \"" + entry.Method + "\" is static, so its value \"" + entry.Names[i] + "\" has no this to read");
                    entry.Values[i] = ReadPath.Resolve(entry.Names[i], (string)value["of"], (string)value["path"], (string)value["pick"], named, original, entry.After);
                }
                Dictionary<IntPtr, List<EventEntry>> table = entry.After ? afterEntries : beforeEntries;
                List<EventEntry> entries;
                if (!table.TryGetValue(original.MethodHandle.Value, out entries))
                {
                    entries = new List<EventEntry>();
                    table[original.MethodHandle.Value] = entries;
                }
                entries.Add(entry);
                if (!instance.eventTargets.Any(m => m.MethodHandle.Value == original.MethodHandle.Value)) instance.eventTargets.Add(original);
                instance.eventsDeclared = true;
            }
            foreach (ReadPath.Reader reader in instance.columns.Concat(beforeEntries.Values.Concat(afterEntries.Values).SelectMany(list => list).SelectMany(entry => entry.Values)))
            {
                if (reader.FindType != null && typeof(MonoBehaviour).IsAssignableFrom(reader.FindType) && !typeof(Mook).IsAssignableFrom(reader.FindType) && !reader.FindType.Assembly.GetName().Name.StartsWith("UnityEngine", StringComparison.Ordinal) && !instance.trackTargets.Contains(reader.FindType)) instance.trackTargets.Add(reader.FindType);
            }
            sharedTypes.Clear();
            foreach (string name in SharedServices)
            {
                Type type = typeof(InvulnerabilityFlash).Assembly.GetType(name);
                if (type == null) Log("Left " + name + " on the background random stream: the game has no such type");
                else sharedTypes.Add(type);
            }
            if (video) instance.frames = new FileStream(Path.Combine(outDir, FramesFile), FileMode.Create, FileAccess.Write, FileShare.Read);
            LiveClaim.Take(go, outDir);
            instance.StartCoroutine(instance.Run());
            Log("Recording " + total + " frames of player " + player + " into " + outDir);
        }
        catch (Exception ex)
        {
            if (created != null) created.Fail(ex.Message);
            else
            {
                if (armed != null) armed.Release();
                WriteSentinel(outDir, ErrorFile, ex.Message);
            }
            throw new Exception("clip recorder startup failed: " + ex.Message);
        }
    }

    public static void Unload()
    {
        if (resident != null)
        {
            Forward("Unload");
            return;
        }
        if (instance == null) return;
        bool recording = !instance.finished;
        instance.finished = true;
        ClearEvents();
        instance.ReleasePlan();
        instance.RestoreClockAndRandom();
        instance.CloseFrames();
        if (recording) WriteSentinel(instance.outDir, UnloadedFile, "the recorder was unloaded after " + instance.recorded + " of " + instance.total + " frames");
        LiveClaim.Release(instance.gameObject);
        instance.ReleaseCrops();
        instance = null;
    }

    public static string Progress()
    {
        if (resident != null) return (string)Forward("Progress");
        if (instance == null) return "{}";
        float seconds = instance.started ? Time.realtimeSinceStartup - instance.realStart : 0f;
        double fps = seconds > 0f ? instance.recorded / seconds : 0.0;
        return "{\"frames\":" + instance.recorded + ",\"of\":" + instance.total + ",\"realFps\":" + fps.ToString("0.##", CultureInfo.InvariantCulture)
            + ",\"instanceId\":" + instance.gameObject.GetInstanceID() + ",\"type\":\"" + instance.GetType().Name + "\"}";
    }

    private static object Forward(string entry)
    {
        try
        {
            return resident.GetMethod(entry, BindingFlags.Public | BindingFlags.Static).Invoke(null, null);
        }
        catch (TargetInvocationException ex)
        {
            throw ex.InnerException;
        }
    }

    private void OnDestroy()
    {
        ClearEvents();
        ReleasePlan();
        RestoreClockAndRandom();
        CloseFrames();
        ReleaseCrops();
    }

    private void ReleaseCrops()
    {
        if (crop != null) crop.Release();
        if (sceneCrop != null) sceneCrop.Release();
        if (stillCrop != null) stillCrop.Release();
        if (screenScene != null) screenScene.Release();
        if (screenBackdrop != null) screenBackdrop.Release();
    }

    private IEnumerator Run()
    {
        WaitForEndOfFrame end = new WaitForEndOfFrame();
        yield return end;
        // The input driver drains new plans in its Update, so a plan started at the end of a frame begins on the next one
        try
        {
            savedCaptureFramerate = Time.captureFramerate;
            savedTargetFrameRate = Application.targetFrameRate;
            savedVSyncCount = QualitySettings.vSyncCount;
            levelSeed = global::Networking.Networking.RandomSeed;
            savedRandomState = UnityEngine.Random.state;
            savedRandom = RandomSlot.GetValue(null);
            if (!brostbusterResolved)
            {
                // TypeByName scans every loaded type when the mod is absent, so it runs on the resident only, once
                Type brostbuster = AccessTools.TypeByName("Brostbuster.Brostbuster");
                BrostbusterRandom = brostbuster == null ? null : AccessTools.Field(brostbuster, "rnd");
                brostbusterResolved = true;
            }
            if (BrostbusterRandom != null) savedBrostbusterRandom = BrostbusterRandom.GetValue(null);
            clockHeld = true;
            Time.captureFramerate = Rate;
            Application.targetFrameRate = Rate;
            QualitySettings.vSyncCount = 0;
            UnityEngine.Random.InitState(Seed + 1);
            backgroundState = UnityEngine.Random.state;
            backgroundRandom = new Randomf(Seed + 1);
            SeedPlanFrame(0);
            TestVanDammeAnim recorded = Character(player);
            if (recorded == null && !boxless)
            {
                Fail("player " + player + " has no character, so nothing was recorded");
            }
            else
            {
                if (!installed)
                {
                    foreach (MethodBase patched in harmony.GetPatchedMethods().ToList())
                    {
                        try
                        {
                            harmony.Unpatch(patched, HarmonyPatchType.All, HarmonyId);
                        }
                        catch (Exception ex)
                        {
                            Log("Could not take the replaced recorder's patches off " + patched.DeclaringType + "." + patched.Name + ": " + ex.Message);
                        }
                    }
                    LevelSeed.ForgetCallers(HarmonyId);
                    PhaseClock.Patch(harmony, Log, HarmonyLib.Priority.Last);
                    PhaseClock.PatchReaders(harmony, RealClockReaders, ReadsRealTime, new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "RealClockTranspiler")), "real time", Log, HarmonyLib.Priority.Last);
                    try
                    {
                        LevelSeed.PatchAudio(problem => Log("Could not put the game's audio on the held clock: " + problem));
                    }
                    catch (Exception ex)
                    {
                        Log("Could not put the game's audio on the held clock: " + ex.Message);
                    }
                    try
                    {
                        HarmonyMethod hit = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "HitByPlan"));
                        foreach (Type type in typeof(Block).Assembly.GetTypes())
                        {
                            if (!typeof(Block).IsAssignableFrom(type) && !typeof(Doodad).IsAssignableFrom(type) || type.ContainsGenericParameters) continue;
                            foreach (MethodInfo method in type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                            {
                                if (Array.IndexOf(HitMethods, method.Name) < 0) continue;
                                try
                                {
                                    if (method.GetMethodBody() != null) harmony.Patch(method, prefix: hit);
                                }
                                catch (Exception ex)
                                {
                                    Log("Could not move what the plan hits through " + type + "." + method.Name + " onto the plan's random stream: " + ex.Message);
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        Log("Could not follow the plan's hits on blocks and doodads: " + ex.Message);
                    }
                    try
                    {
                        MethodInfo spawn = AccessTools.Method(typeof(EffectsController), "InstantiateEffect", new[] { typeof(UnityEngine.Object), typeof(Vector3), typeof(Quaternion) });
                        harmony.Patch(spawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "PlanSpawn")));
                    }
                    catch (Exception ex)
                    {
                        Log("Could not follow the plan's effect spawns: " + ex.Message);
                    }
                    try
                    {
                        FreshPool.Patch(harmony, () => PhaseClock.On);
                    }
                    catch (Exception ex)
                    {
                        Log("Could not set the effect pools' earlier banks aside for the plan: " + ex.Message);
                    }
                    HarmonyMethod created = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "Created"));
                    foreach (Type[] overload in LevelSeed.InstantiateOverloads)
                    {
                        try
                        {
                            harmony.Patch(AccessTools.Method(typeof(UnityEngine.Object), "Instantiate", overload), postfix: created);
                        }
                        catch (Exception ex)
                        {
                            Log("Could not follow the objects created through Instantiate(" + string.Join(", ", overload.Select(t => t.Name).ToArray()) + "): " + ex.Message);
                        }
                    }
                    List<MethodBase> fixedSet = harmony.GetPatchedMethods().Where(method =>
                    {
                        Patches patches = Harmony.GetPatchInfo(method);
                        return patches.Prefixes.Concat(patches.Postfixes).Concat(patches.Transpilers).Concat(patches.Finalizers).Any(p => p.owner == HarmonyId && p.PatchMethod.Name != "Recompile");
                    }).ToList();
                    List<string> missed = LevelSeed.PatchCallers(harmony, fixedSet);
                    if (missed.Count > 0) Log("Could not patch the callers that inline a patched method: " + string.Join("; ", missed.ToArray()));
                    installed = true;
                }
                // Harmony writes __args back over every argument after each patch taking it, so the prefix runs first, before any prefix that changes them
                HarmonyMethod eventPrefix = new HarmonyMethod(AccessTools.Method(typeof(EventPatch), "Before")) { priority = int.MaxValue };
                HarmonyMethod eventPostfix = new HarmonyMethod(AccessTools.Method(typeof(EventPatch), "After"));
                List<MethodBase> newEvents = new List<MethodBase>();
                foreach (MethodBase original in eventTargets)
                {
                    if (eventMethods.Contains(original.MethodHandle.Value)) continue;
                    harmony.Patch(original, prefix: eventPrefix, postfix: eventPostfix);
                    eventMethods.Add(original.MethodHandle.Value);
                    newEvents.Add(original);
                }
                foreach (string failure in LevelSeed.PatchCallers(harmony, newEvents)) Log("Could not patch a caller that inlines an event method, so the calls from it go unrecorded: " + failure);
                HarmonyMethod constructed = new HarmonyMethod(AccessTools.Method(typeof(ReadPath), "Constructed"));
                foreach (Type type in trackTargets)
                {
                    if (!trackedTypes.Contains(type) && !untrackedTypes.ContainsKey(type))
                    {
                        try
                        {
                            BindingFlags own = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
                            List<ConstructorInfo> targets = type.GetConstructors(own).ToList();
                            if (targets.Count == 0) throw new Exception(type.Name + " declares no constructor");
                            Func<ConstructorInfo, bool> inlinable = LevelSeed.Inlinable;
                            // A subclass constructor compiled before the patch keeps its inlined copy of a short base constructor
                            Queue<Type> shortBases = new Queue<Type>();
                            if (targets.Any(inlinable)) shortBases.Enqueue(type);
                            List<Type> subclasses = null;
                            while (shortBases.Count > 0)
                            {
                                Type parent = shortBases.Dequeue();
                                if (subclasses == null)
                                {
                                    subclasses = new List<Type>();
                                    foreach (Assembly assembly in AppDomain.CurrentDomain.GetAssemblies())
                                    {
                                        if (assembly is AssemblyBuilder) continue;
                                        Type[] types;
                                        try
                                        {
                                            types = assembly.GetTypes();
                                        }
                                        catch (ReflectionTypeLoadException partial)
                                        {
                                            types = partial.Types;
                                        }
                                        subclasses.AddRange(types.Where(t => t != null && t != type && !t.ContainsGenericParameters && type.IsAssignableFrom(t)));
                                    }
                                }
                                foreach (Type child in subclasses.Where(t => t.BaseType == parent))
                                {
                                    ConstructorInfo[] made = child.GetConstructors(own);
                                    targets.AddRange(made);
                                    if (made.Any(inlinable)) shortBases.Enqueue(child);
                                }
                            }
                            foreach (ConstructorInfo target in targets)
                            {
                                if (trackedConstructors.Contains(target)) continue;
                                harmony.Patch(target, postfix: constructed);
                                trackedConstructors.Add(target);
                            }
                            trackedTypes.Add(type);
                        }
                        catch (Exception ex)
                        {
                            untrackedTypes[type] = ex.Message;
                        }
                    }
                    if (trackedTypes.Contains(type)) ReadPath.Track(type);
                    else Log("Reading find:" + type.FullName + " by a scene search every frame, since its constructor could not be patched: " + untrackedTypes[type]);
                }
                enterScope = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "EnterScope"));
                leaveScope = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "LeaveScope"));
                foreach (MonoBehaviour behavior in UnityEngine.Object.FindObjectsOfType<MonoBehaviour>())
                {
                    Join(behavior, sharedTypes.Any(t => t.IsInstanceOfType(behavior)) ? shared : background);
                }
                foreach (Renderer drawn in UnityEngine.Object.FindObjectsOfType<Renderer>()) scenery[drawn] = drawn.transform.position;
                if (recorded != null) KeepOnPlan(recorded.gameObject, false);
                subject = recorded;
                LevelSeed.HoldParticles(Seed);
                StepPlan();
                if (!failed)
                {
                    realBase = System.Math.Ceiling(Time.realtimeSinceStartup * 512.0) / 512.0;
                    unscaledBase = System.Math.Ceiling(Time.unscaledTime * 512.0) / 512.0;
                    PhaseClock.Start(Time.frameCount + 1);
                    LevelSeed.GateAudio(LevelSeed.RecorderAudio, true, () => PhaseClock.now, PhaseClock.From);
                    // Unity runs fixed steps, and the Invoke calls due in them, by where the fixed clock stands against the frame's, which the game's history leaves anywhere
                    if (Time.timeScale <= 0f) Log("Left the fixed step where the game had it: the game is paused");
                    else
                    {
                        float step = Time.fixedDeltaTime;
                        float frame = Time.timeScale / Rate;
                        savedFixedDeltaTime = step;
                        alignTo = Time.timeSinceLevelLoad + frame - step * FixedLag;
                        alignStage = 1;
                        Time.fixedDeltaTime = (Time.time - Time.fixedTime + frame - step * FixedLag) / 2f;
                    }
                    started = true;
                    eventFrom = Time.frameCount + 1;
                    realStart = Time.realtimeSinceStartup;
                }
            }
        }
        catch (Exception ex)
        {
            Fail("the recording could not start: " + ex.Message);
        }

        startFrame = Time.frameCount;
        while (!finished)
        {
            yield return end;
            EndFrame();
        }
    }

    // The server reads Status in lockstep's end-of-frame hold, which Unity can run before or after this coroutine's end of frame
    public string Status
    {
        get
        {
            EndFrame();
            return failed ? "failed" : finished ? "done" : "recording";
        }
    }

    private void EndFrame()
    {
        if (finished || startFrame < 0 || Time.frameCount <= startFrame || handledFrame == Time.frameCount) return;
        handledFrame = Time.frameCount;
        try
        {
            if (Time.frameCount == PhaseClock.From && savedFixedDeltaTime > 0f)
            {
                float lag = Time.timeSinceLevelLoad - fixedLevelTime;
                if (!(alignStage == 0 && fixedFrame == Time.frameCount && Mathf.Abs(lag - savedFixedDeltaTime * FixedLag) < 1e-4f))
                {
                    if (alignStage != 0) Time.fixedDeltaTime = savedFixedDeltaTime;
                    alignStage = 0;
                    Log("The fixed step trails the plan's first frame by " + Number(lag * 1000f) + " ms, not " + Number(savedFixedDeltaTime * FixedLag * 1000f) + " ms: takes may run fixed steps and Invoke calls on different frames");
                }
            }
            if (PhaseClock.On)
            {
                TestVanDammeAnim now = Character(player);
                if (now != subject)
                {
                    subject = now;
                    if (now != null) KeepOnPlan(now.gameObject, false);
                }
            }

            if (recorded < total)
            {
                TestVanDammeAnim hero = Character(player);
                if (hero != null && (follow || !centerSet))
                {
                    FieldInfo spriteField = AccessTools.Field(hero.GetType(), "sprite");
                    SpriteSM sprite = spriteField == null ? null : spriteField.GetValue(hero) as SpriteSM;
                    center = SceneCrop.CropCenterOf(hero.transform, sprite) + offset;
                    centerSet = true;
                }
                if (hero == null) noCharacter++;

                bool partOff = false;
                if (video)
                {
                    Color32[] pixels = Crop(crop, center, width, height, backdropOn, filled, out partOff);
                    if (partOff) offscreen++;
                    for (int i = 0, j = 0; i < pixels.Length; i++)
                    {
                        rgb[j++] = pixels[i].r;
                        rgb[j++] = pixels[i].g;
                        rgb[j++] = pixels[i].b;
                    }
                    frames.Write(rgb, 0, rgb.Length);
                }

                string keys = "?";
                if (keyStates != null)
                {
                    int frame = Time.frameCount;
                    StringBuilder held = new StringBuilder();
                    for (int k = 0; k < keyNames.Length; k++)
                    {
                        object state = keyStates.GetValue(player, k);
                        if (state == null) continue;
                        int down = (int)downFrom.GetValue(state);
                        int up = (int)upFrom.GetValue(state);
                        if (down >= 0 && frame >= down && frame < up) held.Append(held.Length > 0 ? "," : "").Append(keyNames[k]);
                    }
                    keys = held.ToString();
                }

                for (int s = 0; s < stills.Count; s++)
                {
                    Still still = stills[s];
                    if (still.First < 0 && still.At >= 0 && recorded == still.At) still.First = recorded;
                    if (still.First < 0 && still.Key >= 0 && keyStates != null)
                    {
                        object pressed = keyStates.GetValue(player, still.Key);
                        int pressFrame = Time.frameCount;
                        int pressDown = pressed == null ? -1 : (int)downFrom.GetValue(pressed);
                        if (pressDown >= 0 && pressFrame == pressDown && pressFrame < (int)upFrom.GetValue(pressed)) still.First = recorded;
                    }
                    if (still.First < 0 || still.Written >= still.Count) continue;

                    if (still.WholeScreen)
                    {
                        if (Screen.width != still.Width || Screen.height != still.Height)
                            throw new Exception("the screen is " + Screen.width + "x" + Screen.height + ", not the " + still.Width + "x" + still.Height + " the run read before its steps");
                        WritePng(Path.Combine(outDir, "still" + (s + 1) + "-" + still.Written + "-scene.png"), WholeScreen(screenScene, false), still.Width, still.Height);
                        WritePng(Path.Combine(outDir, "still" + (s + 1) + "-" + still.Written + "-backdrop.png"), WholeScreen(screenBackdrop, true), still.Width, still.Height);
                        still.Written++;
                        continue;
                    }

                    Vector3 stillCenter = still.FixedCenter ? new Vector3(still.CenterX, still.CenterY, center.z) : center;
                    bool stillOff;
                    Color32[] scene = Crop(sceneCrop, stillCenter, still.Width, still.Height, false, still.SceneFill, out stillOff);
                    WritePng(Path.Combine(outDir, "still" + (s + 1) + "-" + still.Written + "-scene.png"), scene, still.Width, still.Height);
                    Color32[] plain = Crop(stillCrop, stillCenter, still.Width, still.Height, true, still.BackdropFill, out stillOff);
                    WritePng(Path.Combine(outDir, "still" + (s + 1) + "-" + still.Written + "-backdrop.png"), plain, still.Width, still.Height);
                    if (stillOff) still.Offscreen++;
                    still.Written++;
                }

                float realMs = (Time.realtimeSinceStartup - realStart) * 1000f;
                string flags = (hero == null ? "nochar" : "") + (partOff ? (hero == null ? ",offscreen" : "offscreen") : "");
                int gameFrame = Time.frameCount;
                bool noCenter = boxless && hero == null;
                rows.Add(new StringBuilder().Append(recorded).Append('\t').Append(Number(realMs)).Append('\t').Append(noCenter ? "" : Number(center.x)).Append('\t').Append(noCenter ? "" : Number(center.y))
                    .Append('\t').Append(hero == null ? "" : Number(hero.transform.position.x)).Append('\t').Append(hero == null ? "" : Number(hero.transform.position.y))
                    .Append('\t').Append(keys).Append('\t').Append(flags).Append('\t').Append(gameFrame).ToString());
                if (columns.Length > 0)
                {
                    reading = true;
                    try
                    {
                        columnRows.Add(ReadPath.ReadAll(columns));
                    }
                    finally
                    {
                        reading = false;
                    }
                }
                lastRowFrame = gameFrame;
                recorded++;
            }

            if (PhaseClock.On)
            {
                PhaseClock.now += (double)Time.timeScale / Rate;
                SeedPlanFrame(Time.frameCount + 1 - PhaseClock.From);
            }

            StepPlan();
            if (finished) return;

            if (recorded >= total && runner.Done)
            {
                finished = true;
                JToken planResult = JToken.Parse(runner.Result());
                runner.Release();
                ClearEvents();
                RestoreClockAndRandom();
                CloseFrames();
                int threw = 0;
                StringBuilder sidecar = new StringBuilder(SidecarHeader);
                foreach (ReadPath.Reader column in columns) sidecar.Append('\t').Append(column.Name);
                sidecar.Append('\n');
                for (int r = 0; r < rows.Count; r++)
                {
                    sidecar.Append(rows[r]);
                    if (columns.Length > 0)
                    {
                        foreach (object cell in columnRows[r])
                        {
                            sidecar.Append('\t').Append(ReadPath.Cell(cell));
                            if (ReadPath.HoldsThrew(cell)) threw++;
                        }
                    }
                    sidecar.Append('\n');
                }
                File.WriteAllText(Path.Combine(outDir, SidecarFile), sidecar.ToString());
                if (eventsDeclared)
                {
                    StringBuilder text = new StringBuilder(EventsHeader).Append('\n');
                    foreach (EventCall call in calls)
                    {
                        text.Append(call.GameFrame).Append('\t').Append(call.Frame).Append('\t').Append(ReadPath.Cell(call.Entry.Method))
                            .Append('\t').Append(call.Entry.After ? "after" : "before")
                            .Append('\t').Append(ReadPath.Cell(new List<object>(call.Args))).Append('\t');
                        if (call.Values.Length > 0)
                        {
                            Dictionary<string, object> named = new Dictionary<string, object>();
                            for (int i = 0; i < call.Values.Length; i++)
                            {
                                named[call.Entry.Names[i]] = call.Values[i];
                                if (ReadPath.HoldsThrew(call.Values[i])) threw++;
                            }
                            text.Append(ReadPath.Cell(named));
                        }
                        text.Append('\t');
                        if (call.Caller != null) text.Append(ReadPath.Cell(string.Join("<", call.Caller.Select(method => ReadPath.CallerFrame(method)).ToArray())));
                        text.Append('\n');
                    }
                    File.WriteAllText(Path.Combine(outDir, EventsFile), text.ToString());
                }
                JObject done = new JObject
                {
                    ["plan"] = planResult,
                    ["frames"] = recorded,
                    ["width"] = width,
                    ["height"] = height,
                    ["noCharacter"] = noCharacter,
                    ["offscreen"] = offscreen,
                    ["levelSeed"] = levelSeed,
                    ["threw"] = threw,
                    ["stills"] = new JArray(stills.Select(still => still.WholeScreen
                        ? new JObject { ["first"] = still.First, ["frames"] = still.Written }
                        : new JObject { ["first"] = still.First, ["frames"] = still.Written, ["offscreen"] = still.Offscreen }).ToArray()),
                };
                WriteSentinel(outDir, DoneFile, done.ToString(Newtonsoft.Json.Formatting.None));
                LiveClaim.Hold(gameObject, claim, outDir, hold);
            }
        }
        catch (Exception ex)
        {
            Log("Recording frame " + recorded + " threw " + ex);
            Fail("recording frame " + recorded + " failed: " + ex.Message);
        }
    }

    private void StepPlan()
    {
        if (runner.Done) return;
        bool outer = reading;
        reading = true;
        try
        {
            runner.Tick();
        }
        catch (InvalidOperationException ex)
        {
            Fail(ex.Message);
        }
        catch (Exception ex)
        {
            Log("The plan runner threw on frame " + Time.frameCount + ": " + ex);
            Fail("the plan failed on recorded frame " + recorded + ": " + ex.Message);
        }
        finally
        {
            reading = outer;
        }
    }

    private static void ClearEvents()
    {
        beforeEntries.Clear();
        afterEntries.Clear();
        ReadPath.Untrack();
    }

    // Its own class, since Harmony shares one __state local among all of a class's patches on a method, and EnterScope's is an int
    private class EventPatch
    {
        public static void Before(object __instance, object[] __args, MethodBase __originalMethod, out object[] __state)
        {
            __state = null;
            int frame;
            if (reading || !EventFrame(out frame)) return;
            reading = true;
            try
            {
                IntPtr key = __originalMethod.MethodHandle.Value;
                List<EventEntry> entries;
                object[] snapped = null;
                if (beforeEntries.TryGetValue(key, out entries)) RecordCalls(entries, __instance, __args, ref snapped, __originalMethod, frame);
                if (afterEntries.TryGetValue(key, out entries) && entries.Any(entry => entry.Named == null || entry.Named.IsInstanceOfType(__instance)))
                    __state = new object[] { snapped ?? Snapshots(__args), __args };
            }
            catch (Exception ex)
            {
                EventFailed(__originalMethod, ex);
            }
            finally
            {
                reading = false;
            }
        }

        public static void After(object __instance, MethodBase __originalMethod, object[] __state)
        {
            int frame;
            if (__state == null || reading || !EventFrame(out frame)) return;
            reading = true;
            try
            {
                List<EventEntry> entries;
                object[] snapped = (object[])__state[0];
                if (afterEntries.TryGetValue(__originalMethod.MethodHandle.Value, out entries)) RecordCalls(entries, __instance, (object[])__state[1], ref snapped, __originalMethod, frame);
            }
            catch (Exception ex)
            {
                EventFailed(__originalMethod, ex);
            }
            finally
            {
                reading = false;
            }
        }
    }

    private static bool EventFrame(out int frame)
    {
        frame = -1;
        ClipRecorder recorder = instance;
        if (recorder == null || recorder.eventFrom < 0 || Time.frameCount < recorder.eventFrom) return false;
        // A call later in the frame than the recorder's end of frame belongs to the row that frame already wrote
        frame = Time.frameCount == recorder.lastRowFrame ? recorder.recorded - 1 : recorder.recorded;
        return frame < recorder.total;
    }

    private static object[] Snapshots(object[] args)
    {
        object[] snapped = new object[args == null ? 0 : args.Length];
        for (int i = 0; i < snapped.Length; i++) snapped[i] = ReadPath.Snapshot(args[i]);
        return snapped;
    }

    private static void EventFailed(MethodBase original, Exception ex)
    {
        if (eventFailureLogged) return;
        eventFailureLogged = true;
        Log("Recording a call of " + original.DeclaringType + "." + original.Name + " threw " + ex);
    }

    private static void RecordCalls(List<EventEntry> entries, object self, object[] args, ref object[] snapped, MethodBase original, int frame)
    {
        MethodBase[] chain = null;
        foreach (EventEntry entry in entries)
        {
            if (entry.Named != null && !entry.Named.IsInstanceOfType(self)) continue;
            if (snapped == null) snapped = Snapshots(args);
            object[] values = new object[entry.Values.Length];
            for (int i = 0; i < values.Length; i++)
            {
                ReadPath.Reader reader = entry.Values[i];
                values[i] = entry.OnThis[i] ? reader.ReadOn(self) : reader.Arg >= 0 ? reader.ReadOn(args[reader.Arg]) : reader.Read();
            }
            if (entry.Caller && chain == null)
            {
                System.Diagnostics.StackTrace trace = new System.Diagnostics.StackTrace(false);
                List<MethodBase> found = new List<MethodBase>(CallerDepth);
                bool above = false;
                for (int i = 0; i < trace.FrameCount && found.Count < CallerDepth; i++)
                {
                    // Harmony answers null for a constructor frame
                    MethodBase method = Harmony.GetOriginalMethodFromStackframe(trace.GetFrame(i)) ?? trace.GetFrame(i).GetMethod();
                    if (method == null || method.DeclaringType == null) continue;
                    if (!above)
                    {
                        above = method.Name == original.Name && method.DeclaringType == original.DeclaringType && method.MetadataToken == original.MetadataToken;
                        continue;
                    }
                    Assembly assembly = method.DeclaringType.Assembly;
                    bool patcher;
                    if (!patcherAssemblies.TryGetValue(assembly, out patcher))
                    {
                        string name = assembly.GetName().Name;
                        patcher = name == "0Harmony" || name.StartsWith("MonoMod", StringComparison.Ordinal);
                        patcherAssemblies[assembly] = patcher;
                    }
                    if (!patcher) found.Add(method);
                }
                chain = found.ToArray();
            }
            EventCall call = new EventCall();
            call.GameFrame = Time.frameCount;
            call.Frame = frame;
            call.Entry = entry;
            call.Args = snapped;
            call.Values = values;
            call.Caller = entry.Caller ? chain : null;
            instance.calls.Add(call);
        }
    }

    private static Color32[] Filled(int count, Color32 color)
    {
        Color32[] pixels = new Color32[count];
        for (int i = 0; i < pixels.Length; i++) pixels[i] = color;
        return pixels;
    }

    private Color32[] Crop(SceneCrop with, Vector3 at, int boxWidth, int boxHeight, bool plain, Color32[] fill, out bool partOff)
    {
        SceneCrop.Box area = SceneCrop.Project(at, boxWidth * 0.5f, boxHeight * 0.5f);
        partOff = area == null || !area.OnScreen || area.Left < 0f || area.Bottom < 0f
                  || area.Left + area.Width > Screen.width || area.Bottom + area.Height > Screen.height;
        if (area == null || !area.OnScreen) return fill;
        List<KeyValuePair<Transform, Vector3>> moved = new List<KeyValuePair<Transform, Vector3>>();
        try
        {
            TieBreak.Move(moved, planRenderers, scenery, at, boxWidth, boxHeight);
            with.Render(at, boxWidth, boxHeight, plain ? PlainBackdrop.HiddenRenderers() : null);
        }
        finally
        {
            TieBreak.PutBack(moved);
        }
        return with.Read();
    }

    private Color32[] WholeScreen(SceneCrop with, bool plain)
    {
        List<KeyValuePair<Transform, Vector3>> moved = new List<KeyValuePair<Transform, Vector3>>();
        try
        {
            Camera view = SceneCrop.ViewCamera();
            if (view != null)
            {
                float depth = view.WorldToViewportPoint(center).z;
                Vector3 low = view.ViewportToWorldPoint(new Vector3(0f, 0f, depth));
                Vector3 high = view.ViewportToWorldPoint(new Vector3(1f, 1f, depth));
                TieBreak.Move(moved, planRenderers, scenery, (low + high) * 0.5f, Mathf.CeilToInt(high.x - low.x) + 2, Mathf.CeilToInt(high.y - low.y) + 2);
            }
            with.RenderScreen(plain ? PlainBackdrop.HiddenRenderers() : null);
        }
        finally
        {
            TieBreak.PutBack(moved);
        }
        return with.Read();
    }

    private static void WritePng(string file, Color32[] pixels, int boxWidth, int boxHeight)
    {
        Color32[] opaque = new Color32[pixels.Length];
        for (int i = 0; i < pixels.Length; i++) opaque[i] = new Color32(pixels[i].r, pixels[i].g, pixels[i].b, 255);
        Texture2D image = new Texture2D(boxWidth, boxHeight, TextureFormat.RGBA32, false);
        try
        {
            image.SetPixels32(opaque);
            File.WriteAllBytes(file, image.EncodeToPNG());
        }
        finally
        {
            UnityEngine.Object.DestroyImmediate(image);
        }
    }

    private void Fail(string message)
    {
        finished = true;
        failed = true;
        ClearEvents();
        ReleasePlan();
        RestoreClockAndRandom();
        CloseFrames();
        Log("Recording failed: " + message);
        WriteSentinel(outDir, ErrorFile, message);
        LiveClaim.Hold(gameObject, claim, outDir, hold);
    }

    private void RestoreClockAndRandom()
    {
        PhaseClock.Stop();
        LevelSeed.GateAudio(LevelSeed.RecorderAudio, false);
        background.Clear();
        shared.Clear();
        planRenderers.Clear();
        scenery.Clear();
        FreshPool.Release(Log);
        LevelSeed.ReleaseParticles();
        if (alignStage != 0)
        {
            alignStage = 0;
            Time.fixedDeltaTime = savedFixedDeltaTime;
        }
        if (!clockHeld) return;
        clockHeld = false;
        if (Time.captureFramerate == Rate) Time.captureFramerate = savedCaptureFramerate;
        Application.targetFrameRate = savedTargetFrameRate;
        QualitySettings.vSyncCount = savedVSyncCount;
        UnityEngine.Random.state = savedRandomState;
        RandomSlot.SetValue(null, savedRandom);
        if (BrostbusterRandom != null) BrostbusterRandom.SetValue(null, savedBrostbusterRandom);
    }

    // Time.timeSinceLevelLoad reads the fixed clock in a fixed step and holds precision that Time.time and Time.fixedTime lose to the game's uptime
    private void FixedUpdate()
    {
        if (alignStage == 1)
        {
            alignStage = 2;
            float rest = alignTo - Time.timeSinceLevelLoad;
            if (rest > 1e-4f) Time.fixedDeltaTime = rest;
        }
        else if (alignStage == 2)
        {
            alignStage = 0;
            Time.fixedDeltaTime = savedFixedDeltaTime;
        }
        fixedLevelTime = Time.timeSinceLevelLoad;
        fixedFrame = Time.frameCount;
    }

    public static float RecordingRealtime()
    {
        return PhaseClock.Running ? (float)(realBase + (Time.frameCount - PhaseClock.From) * RealStep) : Time.realtimeSinceStartup;
    }

    public static float RecordingUnscaledTime()
    {
        return PhaseClock.Running ? (float)(unscaledBase + (Time.frameCount - PhaseClock.From) * RealStep) : Time.unscaledTime;
    }

    public static float RecordingUnscaledDelta()
    {
        return PhaseClock.Running ? (float)RealStep : Time.unscaledDeltaTime;
    }

    private static void SeedPlanFrame(int frame)
    {
        int sharedSeed = FrameSeed(~(uint)frame);
        UnityEngine.Random.InitState(sharedSeed);
        sharedState = UnityEngine.Random.state;
        sharedRandom = new Randomf(sharedSeed);
        int seed = FrameSeed((uint)frame);
        UnityEngine.Random.InitState(seed);
        RandomSlot.SetValue(null, new Randomf(seed));
        if (BrostbusterRandom != null) BrostbusterRandom.SetValue(null, new System.Random(seed));
    }

    private static int FrameSeed(uint frame)
    {
        return unchecked((int)((frame + 1u) * 2654435761u ^ (uint)Seed));
    }

    private static void EnterScope(MonoBehaviour __instance, out int __state)
    {
        __state = PlanScope;
        if (!PhaseClock.On || scope != PlanScope) return;
        int id = __instance.GetInstanceID();
        if (background.Contains(id)) __state = BackgroundScope;
        else if (shared.Contains(id)) __state = SharedScope;
        else return;
        scope = __state;
        planState = UnityEngine.Random.state;
        planRandom = RandomSlot.GetValue(null) as Randomf;
        UnityEngine.Random.state = scope == BackgroundScope ? backgroundState : sharedState;
        RandomSlot.SetValue(null, scope == BackgroundScope ? backgroundRandom : sharedRandom);
    }

    // Harmony rethrows past a void finalizer with the exception's stack trace intact
    private static void LeaveScope(int __state)
    {
        if (__state == PlanScope) return;
        scope = PlanScope;
        if (!PhaseClock.On) return;
        if (__state == BackgroundScope) backgroundState = UnityEngine.Random.state;
        else sharedState = UnityEngine.Random.state;
        UnityEngine.Random.state = planState;
        RandomSlot.SetValue(null, planRandom);
    }

    private static void PlanSpawn(UnityEngine.Object __result)
    {
        if (!PhaseClock.On) return;
        GameObject effect = ObjectOf(__result);
        if (effect == null) return;
        if (scope == BackgroundScope)
        {
            Join(effect, background);
            foreach (Renderer drawn in effect.GetComponentsInChildren<Renderer>(true)) planRenderers.Remove(drawn);
            return;
        }
        KeepOnPlan(effect, false);
        if (scope == SharedScope) Join(effect, shared);
        Rank(effect);
    }

    private static void Created(UnityEngine.Object __result)
    {
        if (!PhaseClock.On) return;
        GameObject created = ObjectOf(__result);
        if (created == null) return;
        LevelSeed.SeedParticles(created, system => unchecked((uint)UnityEngine.Random.Range(int.MinValue, int.MaxValue)));
        // A respawned or swapped-in bro runs Start and LateUpdate in the frame that creates him
        if (created.GetComponent<BroBase>() != null) return;
        if (scope == BackgroundScope)
        {
            Join(created, background);
            return;
        }
        if (scope == SharedScope) Join(created, shared);
        Rank(created);
    }

    private static void Rank(GameObject created)
    {
        foreach (Renderer drawn in created.GetComponentsInChildren<Renderer>(true))
        {
            if (!planRenderers.ContainsKey(drawn)) planRenderers[drawn] = spawnCount++;
        }
    }

    // A pre-plan block or doodad that plan or shared code hits runs its follow-up (a delayed collapse above, a fall) in its own updates, which would draw from the background pair
    private static void HitByPlan(MonoBehaviour __instance)
    {
        if (!PhaseClock.On || scope == BackgroundScope) return;
        int id = __instance.GetInstanceID();
        if (background.Contains(id) || shared.Contains(id)) KeepOnPlan(__instance.gameObject, true);
    }

    private static void KeepOnPlan(GameObject kept, bool blocksOnly)
    {
        foreach (MonoBehaviour behavior in kept.GetComponentsInChildren<MonoBehaviour>(true))
        {
            if (behavior == null || blocksOnly && behavior.GetComponent<Block>() == null && behavior.GetComponent<Doodad>() == null) continue;
            background.Remove(behavior.GetInstanceID());
            shared.Remove(behavior.GetInstanceID());
        }
    }

    private static GameObject ObjectOf(UnityEngine.Object result)
    {
        Component component = result as Component;
        return component != null ? component.gameObject : result as GameObject;
    }

    private static void Join(GameObject joined, HashSet<int> stream)
    {
        foreach (MonoBehaviour behavior in joined.GetComponentsInChildren<MonoBehaviour>(true))
        {
            if (behavior != null) Join(behavior, stream);
        }
    }

    private static void Join(MonoBehaviour behavior, HashSet<int> stream)
    {
        stream.Add(behavior.GetInstanceID());
        List<MethodBase> joined = new List<MethodBase>();
        for (Type type = behavior.GetType(); type != typeof(MonoBehaviour) && patchedTypes.Add(type); type = type.BaseType)
        {
            if (type.IsGenericType || type.Assembly is AssemblyBuilder || type.Assembly == ModAssembly || type.Assembly.GetName().Name.StartsWith("UnityEngine")) continue;
            foreach (MethodInfo method in type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
            {
                if (Array.IndexOf(BackgroundMethods, method.Name) < 0) continue;
                try
                {
                    if (method.GetParameters().Length == 0 && method.GetMethodBody() != null)
                    {
                        harmony.Patch(method, prefix: enterScope, finalizer: leaveScope);
                        joined.Add(method);
                    }
                }
                catch (Exception ex)
                {
                    Log("Could not put " + type + "." + method.Name + " on the recorder's random streams: " + ex.Message);
                }
            }
        }
        if (joined.Count > 0)
        {
            foreach (string failure in LevelSeed.PatchCallers(harmony, joined)) Log("Could not patch a caller that inlines a method put on the recorder's random streams: " + failure);
        }
    }

    private static bool ReadsRealTime(CodeInstruction instruction)
    {
        return (instruction.opcode == OpCodes.Call || instruction.opcode == OpCodes.Callvirt) && Array.IndexOf(RealGetters, instruction.operand as MethodInfo) >= 0;
    }

    private static IEnumerable<CodeInstruction> RealClockTranspiler(IEnumerable<CodeInstruction> instructions)
    {
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            int getter = ReadsRealTime(instruction) ? Array.IndexOf(RealGetters, instruction.operand as MethodInfo) : -1;
            if (getter >= 0) instruction.operand = AccessTools.Method(typeof(ClipRecorder), RealClocks[getter]);
        }
        return list;
    }

    private void ReleasePlan()
    {
        if (runner == null) return;
        try
        {
            runner.Release();
        }
        catch (Exception ex)
        {
            Log("Could not release the plan's keys: " + ex.Message);
        }
    }

    private void CloseFrames()
    {
        if (frames == null) return;
        try
        {
            frames.Close();
        }
        catch (Exception ex)
        {
            Log("Could not close the frames file: " + ex.Message);
        }
        frames = null;
    }

    private static TestVanDammeAnim Character(int player)
    {
        if (HeroController.players == null || player < 0 || player >= HeroController.players.Length) return null;
        Player slot = HeroController.players[player];
        return slot == null ? null : slot.character;
    }

    private static void WriteSentinel(string folder, string name, string text)
    {
        if (string.IsNullOrEmpty(folder)) return;
        try
        {
            Directory.CreateDirectory(folder);
            string target = Path.Combine(folder, name);
            string part = target + ".part";
            File.WriteAllText(part, text);
            if (File.Exists(target)) File.Delete(target);
            File.Move(part, target);
        }
        catch (Exception ex)
        {
            Log("Could not write the " + name + " sentinel: " + ex.Message);
        }
    }

    private static string Number(float value)
    {
        return value.ToString("0.###", CultureInfo.InvariantCulture);
    }

    private static int ParseInt(string raw, int fallback)
    {
        int value;
        return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) ? value : fallback;
    }

    private static float ParseFloat(string raw, float fallback)
    {
        float value;
        return float.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out value) ? value : fallback;
    }

    // #include PlainBackdrop
    // #include SceneCrop
    // #include LiveClaim
    // #include LevelSeed
    // #include FreshPool
    // #include PhaseClock
    // #include TieBreak
    // #include PlanRunner
    // #include Conditions
    // #include EventHook
    // #include ReadPath
    // #include BroMakerIssues
}
