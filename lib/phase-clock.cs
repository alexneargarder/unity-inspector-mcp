    private static readonly System.Reflection.MethodInfo TimeGetter = AccessTools.PropertyGetter(typeof(Time), "time");
    // One at BeforeForwardOpaque alone does not reach the transparent pass, where the sprites draw
    private static readonly UnityEngine.Rendering.CameraEvent[] ShaderEvents = { UnityEngine.Rendering.CameraEvent.BeforeForwardOpaque, UnityEngine.Rendering.CameraEvent.BeforeForwardAlpha };
    private static readonly List<Camera> shaderCameras = new List<Camera>();
    private static UnityEngine.Rendering.CommandBuffer shaderClock;
    private static bool on;
    private static int from;
    internal static double now;

    public static bool On { get { return on; } }

    public static int From { get { return from; } }

    public static bool Running { get { return on && Time.frameCount >= from; } }

    public static void Patch(Harmony harmony, Action<string> log)
    {
        HarmonyMethod transpiler = new HarmonyMethod(AccessTools.Method(typeof(PhaseClock), "ToPhaseClock"));
        foreach (string entry in LevelSeed.ClockReaders)
        {
            string[] part = entry.Split(':');
            try
            {
                Type type = typeof(InvulnerabilityFlash).Assembly.GetType(part[0]);
                if (type == null && part[0].IndexOf('.') >= 0) continue;
                int open = part[1].IndexOf('(');
                string name = open < 0 ? part[1] : part[1].Substring(0, open);
                System.Reflection.MethodInfo method = type == null ? null : open < 0 ? AccessTools.DeclaredMethod(type, name)
                    : AccessTools.GetDeclaredMethods(type).FirstOrDefault(m => m.Name == name
                        && "(" + string.Join(",", m.GetParameters().Select(parameter => parameter.ParameterType.Name).ToArray()) + ")" == part[1].Substring(open));
                int count = method == null ? 0 : PatchProcessor.GetOriginalInstructions(method).Count(ReadsTime);
                if (!part[2].Split('|').Contains(count.ToString()))
                {
                    log("Left " + part[0] + "." + part[1] + " as the game has it: it reads Time.time " + count + " times, expected " + part[2].Replace("|", " or "));
                    continue;
                }
                harmony.Patch(method, transpiler: transpiler);
            }
            catch (Exception ex)
            {
                log("Could not patch " + part[0] + "." + part[1] + " for its reads of Time.time: " + ex.Message);
            }
        }
    }

    public static void Start(int fromFrame)
    {
        now = 0.0;
        from = fromFrame;
        on = true;
        shaderClock = new UnityEngine.Rendering.CommandBuffer { name = "phase clock" };
        Camera.onPreCull += SetShaderClock;
    }

    public static void Stop()
    {
        on = false;
        Camera.onPreCull -= SetShaderClock;
        foreach (Camera cam in shaderCameras)
        {
            if (cam == null) continue;
            foreach (UnityEngine.Rendering.CameraEvent at in ShaderEvents) cam.RemoveCommandBuffer(at, shaderClock);
        }
        shaderCameras.Clear();
        if (shaderClock != null) shaderClock.Release();
        shaderClock = null;
    }

    public static float Now()
    {
        return Running ? (float)now : Time.time;
    }

    private static bool ReadsTime(CodeInstruction instruction)
    {
        return (instruction.opcode == System.Reflection.Emit.OpCodes.Call || instruction.opcode == System.Reflection.Emit.OpCodes.Callvirt)
               && instruction.operand as System.Reflection.MethodInfo == TimeGetter;
    }

    private static IEnumerable<CodeInstruction> ToPhaseClock(IEnumerable<CodeInstruction> instructions)
    {
        System.Reflection.MethodInfo clock = AccessTools.Method(typeof(PhaseClock), "Now");
        List<CodeInstruction> list = new List<CodeInstruction>(instructions);
        foreach (CodeInstruction instruction in list)
        {
            if (ReadsTime(instruction)) instruction.operand = clock;
        }
        return list;
    }

    // Unity sets _Time from timeSinceLevelLoad inside each camera render, after its callbacks, so only a command buffer in the render overrides it
    private static void SetShaderClock(Camera cam)
    {
        if (!shaderCameras.Contains(cam))
        {
            foreach (UnityEngine.Rendering.CameraEvent at in ShaderEvents) cam.AddCommandBuffer(at, shaderClock);
            shaderCameras.Add(cam);
        }
        shaderClock.Clear();
        if (Time.frameCount < from) return;
        float t = (float)now;
        shaderClock.SetGlobalVector("_Time", new Vector4(t / 20f, t, t * 2f, t * 3f));
        shaderClock.SetGlobalVector("_SinTime", new Vector4(Mathf.Sin(t / 8f), Mathf.Sin(t / 4f), Mathf.Sin(t / 2f), Mathf.Sin(t)));
        shaderClock.SetGlobalVector("_CosTime", new Vector4(Mathf.Cos(t / 8f), Mathf.Cos(t / 4f), Mathf.Cos(t / 2f), Mathf.Cos(t)));
    }
