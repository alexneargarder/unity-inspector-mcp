// #name Clip Recorder
// #description Record one input plan as raw RGB24 frames of a box around a player's bro under a held 30 fps capture clock, for run_test_script's clip. Writes frames.rgb, the frames.tsv sidecar and a done, error or unloaded sentinel into outDir.
// #tags video, clip, capture, testing
// #args outDir: Directory the game writes the frames, the sidecar and the sentinel into (created if missing)
// #args plan: The simulate_input arguments of the plan to record, as JSON
// #args player: Player index whose character the box follows (default 0)
// #args frames: Frames to record, at 30 a second
// #args halfWidth: World-unit half-width of the box
// #args halfHeight: World-unit half-height of the box
// #args width: Pixel width of each frame
// #args height: Pixel height of each frame
// #args offsetX: World units added to the box center's x (default 0)
// #args offsetY: World units added to the box center's y (default 0)
// #args follow: "false" keeps the box where it was on the first recorded frame (default true)
// #args backdrop: A color as #RRGGBB to render the frames on, with the level's scenery hidden (default none)
// #args claim: The token of the claim run_test_script took for this recording
// #args hold: Seconds a finished recording keeps the game claimed under claim, for the server to fetch outDir (default 0)

using System.Globalization;
using System.IO;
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

    // ScriptContext.Logger only carries the [Script:name] prefix while Main()/Unload() is running
    private static Action<string> cachedLogger;
    private static ClipRecorder instance;

    private string outDir;
    private JObject plan;
    private int player;
    private int total;
    private float halfWidth;
    private float halfHeight;
    private int width;
    private int height;
    private Vector3 offset;
    private bool follow;
    private bool backdropOn;
    private Color32 fill;
    private string claim;
    private float hold;

    private SceneCrop crop;
    private FileStream frames;
    private Color32[] pixels;
    private byte[] rgb;
    private readonly StringBuilder sidecar = new StringBuilder();

    private bool clockHeld;
    private int savedCaptureFramerate;
    private int savedTargetFrameRate;
    private int savedVSyncCount;
    private UnityEngine.Random.State savedRandomState;
    private object savedRandom;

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
            float halfWidth = ParseFloat(ScriptContext.GetArg("halfWidth", "0"), 0f);
            float halfHeight = ParseFloat(ScriptContext.GetArg("halfHeight", "0"), 0f);
            if (total < 1 || width < 1 || height < 1 || halfWidth <= 0f || halfHeight <= 0f)
                throw new Exception("frames, width, height, halfWidth and halfHeight must all be positive");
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
            instance.halfWidth = halfWidth;
            instance.halfHeight = halfHeight;
            instance.offset = new Vector3(ParseFloat(ScriptContext.GetArg("offsetX", "0"), 0f), ParseFloat(ScriptContext.GetArg("offsetY", "0"), 0f), 0f);
            instance.follow = ScriptContext.GetArg("follow", "true") != "false";
            instance.backdropOn = backdrop != "";
            instance.fill = fill;
            instance.claim = claim;
            instance.hold = ParseFloat(ScriptContext.GetArg("hold", "0"), 0f);
            instance.pixels = new Color32[width * height];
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
            FieldInfo randomField = AccessTools.Field(typeof(NonDeterministicRandom), "random");
            savedCaptureFramerate = Time.captureFramerate;
            savedTargetFrameRate = Application.targetFrameRate;
            savedVSyncCount = QualitySettings.vSyncCount;
            savedRandomState = UnityEngine.Random.state;
            savedRandom = randomField.GetValue(null);
            clockHeld = true;
            Time.captureFramerate = Rate;
            Application.targetFrameRate = Rate;
            QualitySettings.vSyncCount = 0;
            UnityEngine.Random.InitState(Seed);
            randomField.SetValue(null, new Randomf(Seed));
            if (Character(player) == null)
            {
                Fail("player " + player + " has no character, so nothing was recorded");
            }
            else
            {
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

                    for (int i = 0; i < pixels.Length; i++) pixels[i] = fill;
                    SceneCrop.Box area = SceneCrop.Project(center, halfWidth, halfHeight);
                    bool partOff = area == null || !area.OnScreen || area.Left < 0f || area.Bottom < 0f
                                   || area.Left + area.Width > Screen.width || area.Bottom + area.Height > Screen.height;
                    if (area != null && area.OnScreen)
                    {
                        crop.RenderScene(backdropOn ? PlainBackdrop.HiddenRenderers() : null);
                        SceneCrop.Resample(crop.Read(area), area, pixels, width, height);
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
        if (!clockHeld) return;
        clockHeld = false;
        Time.captureFramerate = savedCaptureFramerate;
        Application.targetFrameRate = savedTargetFrameRate;
        QualitySettings.vSyncCount = savedVSyncCount;
        UnityEngine.Random.state = savedRandomState;
        AccessTools.Field(typeof(NonDeterministicRandom), "random").SetValue(null, savedRandom);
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
}
