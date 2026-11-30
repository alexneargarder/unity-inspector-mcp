// #name Clip Recorder
// #description Record one input plan as raw RGB24 frames of a box around a player's bro under a held 30 fps capture clock, for run_test_script's clip. Writes frames.rgb, the frames.tsv sidecar and a done, error or unloaded sentinel into outDir.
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
// #args claim: The token of the claim run_test_script took for this recording
// #args hold: Seconds a finished recording keeps the game claimed under claim, for the server to fetch outDir (default 0)

using System.Globalization;
using System.IO;
using System.Reflection.Emit;
using System.Text;
using Newtonsoft.Json.Linq;

public class ClipRecorder : MonoBehaviour
{
    private const int Rate = 30;
    private const int Seed = 30;
    private const string FramesFile = "frames.rgb";
    private const string SidecarFile = "frames.tsv";
    private const string DoneFile = "done";
    private const string ErrorFile = "error";
    private const string UnloadedFile = "unloaded";
    private const string SidecarHeader = "frame\trealMs\tcenterX\tcenterY\tbroX\tbroY\tkeys\tflags";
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
    private static readonly FieldInfo BrostbusterRandom = AccessTools.Field(AccessTools.TypeByName("Brostbuster.Brostbuster"), "rnd");
    private static readonly string[] BackgroundMethods = { "Update", "LateUpdate", "FixedUpdate", "Start" };
    private static readonly string[] HitMethods = { "Damage", "DamageOptional", "DamageInternal", "Death", "Collapse", "CollapseForced", "ActuallyCollapse", "DestroyBlockInternal", "Disturb", "CrumbleBridge" };
    // Two steps of the crop texture's depth where it is 24-bit unorm, 5.96e-5 over the cameras' 0.3-1000 range: equal-depth cutout effects closer than one step tie
    private const float TieStep = 1.2e-4f;
    // Depth Cutout With ColouredImage blends at texel alpha x 2 x _TintColor alpha while writing depth, so below this tint alpha every texel it draws blends
    private const float SeeThroughTint = 0.5f;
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

    // ScriptContext's Logger and Harmony are the script's own only while Main()/Unload() is running
    private static Action<string> cachedLogger;
    private static Harmony harmony;
    private static ClipRecorder instance;

    private string outDir;
    private JObject plan;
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
    private readonly StringBuilder sidecar = new StringBuilder();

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

    private int planId = -1;
    private JObject planResult;
    private bool started;
    private bool finished;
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
        cachedLogger = ScriptContext.Logger;
        harmony = ScriptContext.Harmony;
        string outDir = ScriptContext.GetArg("outDir", "");
        ClipRecorder created = null;
        try
        {
            string claim = ScriptContext.GetArg("claim", "");
            string held = LiveClaim.Holder(claim);
            if (held != null) throw new Exception("another animation-capture sweep or clip recording, into " + held + ", holds this game");
            if (outDir == "") throw new Exception("outDir is required");
            Directory.CreateDirectory(outDir);
            foreach (string name in new[] { FramesFile, SidecarFile, DoneFile, ErrorFile, UnloadedFile })
            {
                string file = Path.Combine(outDir, name);
                if (File.Exists(file)) File.Delete(file);
            }

            JObject plan = JObject.Parse(ScriptContext.GetArg("plan", "{}"));
            int player = ParseInt(ScriptContext.GetArg("player", "0"), 0);
            int total = ParseInt(ScriptContext.GetArg("frames", "0"), 0);
            int width = ParseInt(ScriptContext.GetArg("width", "0"), 0);
            int height = ParseInt(ScriptContext.GetArg("height", "0"), 0);
            if (total < 1 || width < 1 || height < 1) throw new Exception("frames, width and height must all be positive");
            string backdrop = ScriptContext.GetArg("backdrop", "");
            Color32 fill = backdrop == "" ? new Color32(0, 0, 0, 255) : PlainBackdrop.ParseColor(backdrop);
            if (Character(player) == null) throw new Exception("player " + player + " has no character");

            GameObject go = new GameObject("ClipRecorder");
            // PauseController.PauseGameObjects deactivates every active object not tagged Unpausable
            go.tag = "Unpausable";
            UnityEngine.Object.DontDestroyOnLoad(go);
            ScriptContext.GameObjects.Add(go);
            instance = go.AddComponent<ClipRecorder>();
            created = instance;
            instance.outDir = outDir;
            instance.plan = plan;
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
            instance.filled = new Color32[width * height];
            for (int i = 0; i < instance.filled.Length; i++) instance.filled[i] = fill;
            instance.rgb = new byte[width * height * 3];
            Camera backdropCamera = null;
            if (instance.backdropOn)
            {
                backdropCamera = PlainBackdrop.CreateCamera();
                ScriptContext.GameObjects.Add(backdropCamera.gameObject);
            }
            instance.crop = new SceneCrop(backdropCamera, fill, Log);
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
            PhaseClock.Patch(harmony, Log);
            PhaseClock.PatchReaders(harmony, RealClockReaders, ReadsRealTime, new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "RealClockTranspiler")), "real time", Log);
            sharedTypes.Clear();
            foreach (string name in SharedServices)
            {
                Type type = typeof(InvulnerabilityFlash).Assembly.GetType(name);
                if (type == null) Log("Left " + name + " on the background random stream: the game has no such type");
                else sharedTypes.Add(type);
            }
            instance.frames = new FileStream(Path.Combine(outDir, FramesFile), FileMode.Create, FileAccess.Write, FileShare.Read);
            LiveClaim.Take(go, outDir);
            instance.StartCoroutine(instance.Run());
            Log("Recording " + total + " frames of player " + player + " into " + outDir);
        }
        catch (Exception ex)
        {
            if (created != null) created.Fail(ex.Message);
            else WriteSentinel(outDir, ErrorFile, ex.Message);
            throw new Exception("clip recorder startup failed: " + ex.Message);
        }
    }

    public static void Unload()
    {
        if (instance == null) return;
        bool recording = !instance.finished;
        instance.finished = true;
        instance.CancelPlan();
        instance.RestoreClockAndRandom();
        instance.CloseFrames();
        if (recording) WriteSentinel(instance.outDir, UnloadedFile, "the recorder was unloaded after " + instance.recorded + " of " + instance.total + " frames");
        LiveClaim.Release(instance.gameObject);
        if (instance.crop != null) instance.crop.Release();
        instance = null;
    }

    public static string Progress()
    {
        if (instance == null) return "{}";
        float seconds = instance.started ? Time.realtimeSinceStartup - instance.realStart : 0f;
        double fps = seconds > 0f ? instance.recorded / seconds : 0.0;
        return "{\"frames\":" + instance.recorded + ",\"of\":" + instance.total + ",\"realFps\":" + fps.ToString("0.##", CultureInfo.InvariantCulture) + "}";
    }

    private void OnDestroy()
    {
        CancelPlan();
        RestoreClockAndRandom();
        CloseFrames();
        if (crop != null) crop.Release();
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
            if (recorded == null)
            {
                Fail("player " + player + " has no character, so nothing was recorded");
            }
            else
            {
                enterScope = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "EnterScope"));
                leaveScope = new HarmonyMethod(AccessTools.Method(typeof(ClipRecorder), "LeaveScope"));
                foreach (MonoBehaviour behavior in UnityEngine.Object.FindObjectsOfType<MonoBehaviour>())
                {
                    Join(behavior, sharedTypes.Any(t => t.IsInstanceOfType(behavior)) ? shared : background);
                }
                foreach (Renderer drawn in UnityEngine.Object.FindObjectsOfType<Renderer>()) scenery[drawn] = drawn.transform.position;
                KeepOnPlan(recorded.gameObject, false);
                subject = recorded;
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
                    Log("Could not keep the plan's pooled effects fresh: " + ex.Message);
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

                LevelSeed.HoldParticles(Seed);
                JObject reply = Unity_Inspector_Mod.InputSimulator.StartPlan(plan, this) as JObject;
                JToken pending = reply == null ? null : reply["pending"];
                if (pending == null || pending.Type != JTokenType.Boolean || !(bool)pending)
                {
                    string why = reply != null && reply["error"] != null ? reply["error"].ToString() : "the input driver answered " + (reply == null ? "nothing" : reply.ToString());
                    Fail("the plan was refused: " + why);
                }
                else
                {
                    planId = (int)reply["planId"];
                    realBase = System.Math.Ceiling(Time.realtimeSinceStartup * 512.0) / 512.0;
                    unscaledBase = System.Math.Ceiling(Time.unscaledTime * 512.0) / 512.0;
                    PhaseClock.Start(Time.frameCount + 1);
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
                    realStart = Time.realtimeSinceStartup;
                }
            }
        }
        catch (Exception ex)
        {
            Fail("the recording could not start: " + ex.Message);
        }

        while (!finished)
        {
            yield return end;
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

                    Color32[] pixels = filled;
                    SceneCrop.Box area = SceneCrop.Project(center, width * 0.5f, height * 0.5f);
                    bool partOff = area == null || !area.OnScreen || area.Left < 0f || area.Bottom < 0f
                                   || area.Left + area.Width > Screen.width || area.Bottom + area.Height > Screen.height;
                    if (area != null && area.OnScreen)
                    {
                        // Opaque-queue renderers at one depth draw in an order that follows the game's history
                        List<KeyValuePair<Transform, Vector3>> moved = new List<KeyValuePair<Transform, Vector3>>();
                        try
                        {
                            List<Bounds> stacked = new List<Bounds>();
                            List<int> ranks = new List<int>();
                            Func<Bounds, Func<int, bool>, int> stack = (bounds, shares) =>
                            {
                                int rank = 0;
                                for (int k = 0; k < stacked.Count; k++)
                                {
                                    Bounds other = stacked[k];
                                    if (ranks[k] >= rank && shares(k) && bounds.min.x < other.max.x && other.min.x < bounds.max.x && bounds.min.y < other.max.y && other.min.y < bounds.max.y) rank = ranks[k] + 1;
                                }
                                stacked.Add(bounds);
                                ranks.Add(rank);
                                return rank;
                            };
                            Dictionary<Transform, int> shifts = new Dictionary<Transform, int>();
                            foreach (Renderer drawn in planRenderers.Where(e => e.Key != null && e.Key.enabled && e.Key.gameObject.activeInHierarchy).OrderBy(e => e.Value).Select(e => e.Key))
                            {
                                if (SeeThrough(drawn)) continue;
                                int rank = stack(drawn.bounds, k => true);
                                int had;
                                if (!shifts.TryGetValue(drawn.transform, out had) || rank > had) shifts[drawn.transform] = rank;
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
                                List<Renderer> tied = level.OrderBy(e => e.Value.x).ThenBy(e => e.Value.y).ThenBy(e => e.Key.name, StringComparer.Ordinal).ThenBy(e => SceneCrop.SiblingPath(e.Key.transform), StringComparer.Ordinal).Select(e => e.Key).ToList();
                                if (tied.Count < 2) continue;
                                stacked.Clear();
                                ranks.Clear();
                                foreach (Renderer drawn in tied)
                                {
                                    int rank = stack(drawn.bounds, k => (seenBy[drawn.gameObject.layer] & seenBy[tied[k].gameObject.layer]) != 0);
                                    if (rank > 0) shifts[drawn.transform] = -rank;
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
                            crop.Render(center, width, height, backdropOn ? PlainBackdrop.HiddenRenderers() : null);
                        }
                        finally
                        {
                            // Setting a parented transform's world position rounds its local position
                            foreach (KeyValuePair<Transform, Vector3> put in moved) put.Key.localPosition = put.Value;
                        }
                        pixels = crop.Read();
                    }
                    if (partOff) offscreen++;

                    for (int i = 0, j = 0; i < pixels.Length; i++)
                    {
                        rgb[j++] = pixels[i].r;
                        rgb[j++] = pixels[i].g;
                        rgb[j++] = pixels[i].b;
                    }
                    frames.Write(rgb, 0, rgb.Length);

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

                    float realMs = (Time.realtimeSinceStartup - realStart) * 1000f;
                    string flags = (hero == null ? "nochar" : "") + (partOff ? (hero == null ? ",offscreen" : "offscreen") : "");
                    sidecar.Append(recorded).Append('\t').Append(Number(realMs)).Append('\t').Append(Number(center.x)).Append('\t').Append(Number(center.y))
                        .Append('\t').Append(hero == null ? "" : Number(hero.transform.position.x)).Append('\t').Append(hero == null ? "" : Number(hero.transform.position.y))
                        .Append('\t').Append(keys).Append('\t').Append(flags).Append('\n');
                    recorded++;
                }

                if (PhaseClock.On)
                {
                    PhaseClock.now += (double)Time.timeScale / Rate;
                    SeedPlanFrame(Time.frameCount + 1 - PhaseClock.From);
                }

                if (planResult == null)
                {
                    JObject status = Unity_Inspector_Mod.InputSimulator.PlanStatus(new JObject { ["planId"] = planId }) as JObject;
                    JToken pending = status == null ? null : status["pending"];
                    if (pending == null || pending.Type != JTokenType.Boolean || !(bool)pending)
                        planResult = status ?? new JObject { ["success"] = false, ["error"] = "the input driver gave no status for the plan" };
                }

                if (recorded >= total && planResult != null)
                {
                    finished = true;
                    RestoreClockAndRandom();
                    CloseFrames();
                    File.WriteAllText(Path.Combine(outDir, SidecarFile), SidecarHeader + "\n" + sidecar);
                    JObject done = new JObject
                    {
                        ["plan"] = planResult,
                        ["frames"] = recorded,
                        ["width"] = width,
                        ["height"] = height,
                        ["noCharacter"] = noCharacter,
                        ["offscreen"] = offscreen,
                        ["levelSeed"] = levelSeed,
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
    }

    private void Fail(string message)
    {
        finished = true;
        CancelPlan();
        RestoreClockAndRandom();
        CloseFrames();
        Log("Recording failed: " + message);
        WriteSentinel(outDir, ErrorFile, message);
        LiveClaim.Hold(gameObject, claim, outDir, hold);
    }

    private void RestoreClockAndRandom()
    {
        PhaseClock.Stop();
        background.Clear();
        shared.Clear();
        patchedTypes.Clear();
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
        for (Type type = behavior.GetType(); type != typeof(MonoBehaviour) && patchedTypes.Add(type); type = type.BaseType)
        {
            if (type.IsGenericType || type.Assembly is AssemblyBuilder || type.Assembly == ModAssembly || type.Assembly.GetName().Name.StartsWith("UnityEngine")) continue;
            foreach (MethodInfo method in type.GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
            {
                if (Array.IndexOf(BackgroundMethods, method.Name) < 0) continue;
                try
                {
                    if (method.GetParameters().Length == 0 && method.GetMethodBody() != null) harmony.Patch(method, prefix: enterScope, finalizer: leaveScope);
                }
                catch (Exception ex)
                {
                    Log("Could not put " + type + "." + method.Name + " on the recorder's random streams: " + ex.Message);
                }
            }
        }
    }

    // At equal depth a see-through renderer that writes depth shows one layer where it overlaps its own material
    private static bool SeeThrough(Renderer drawn)
    {
        Material[] materials = drawn.sharedMaterials;
        return materials.Length > 0 && materials.All(m => m != null && m.shader != null && m.shader.name == "Unlit/Depth Cutout With ColouredImage"
                                                         && m.HasProperty("_TintColor") && m.GetColor("_TintColor").a < SeeThroughTint);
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

    private void CancelPlan()
    {
        if (planId < 0 || planResult != null) return;
        try
        {
            Unity_Inspector_Mod.InputSimulator.CancelPlan(new JObject { ["planId"] = planId }, this);
        }
        catch (Exception ex)
        {
            Log("Could not cancel input plan " + planId + ": " + ex.Message);
        }
        planResult = new JObject { ["success"] = false, ["error"] = "the recording ended before the plan did" };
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
}
