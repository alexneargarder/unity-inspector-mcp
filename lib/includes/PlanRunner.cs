    private const int Rate = 30;
    private const int MaxHoldMs = 60000;
    private const int DefaultHoldMs = 50;
    private const int SegmentPlain = 0, SegmentIdle = 1, SegmentHold = 2, SegmentPause = 3;
    private const string WarningLead = "The game read the input, but no bro will act on it: ";
    private static readonly System.Text.RegularExpressions.Regex StepNumber = new System.Text.RegularExpressions.Regex(@"\b([Ss]tep) (\d+)( of \d+)?");
    private static readonly System.Text.RegularExpressions.Regex StopText = new System.Text.RegularExpressions.Regex(@"was released after \d+ms of its \d+ms: |Stopped (at step|before)");

    private sealed class PlanStep
    {
        public int Index;
        public Newtonsoft.Json.Linq.JObject Sent;
        public string Key;
        public string Label;
        public int HoldMs;
        public int WaitMs;
        public Conditions.Condition Cond;
        public bool Go;
        public int Started = -1;
        public int Ended = -1;
        public bool Reached;
        public object Met;
        public string Values;
    }

    private sealed class Segment
    {
        public int Kind;
        public int First;
        public Newtonsoft.Json.Linq.JArray Steps;
        public int Frames;
    }

    private sealed class Track
    {
        public List<PlanStep> Steps = new List<PlanStep>();
        public List<Segment> Segments = new List<Segment>();
        public int At;
        public int Phase;
        public int PlanId = -1;
        public int EndAt;
        public int ReleaseAt = -1;
        public bool Ended;
        public bool Stopped;
        public string EndedEarly;
        public Newtonsoft.Json.Linq.JToken[] FramesRead;
        public List<string> Errors = new List<string>();
        public List<string> Warnings = new List<string>();
        public List<string> Notes = new List<string>();
    }

    private readonly object owner = new object();
    private Newtonsoft.Json.Linq.JObject plainPlan;
    private int plainId = -1;
    private int player;
    private bool tracked;
    private readonly List<Track> tracks = new List<Track>();
    private Conditions.Condition until;
    private bool untilGo;
    private int within;
    private object untilMet;
    private Dictionary<string, object> untilValues;
    private int startFrame = -1;
    private int lastTick = -1;
    private bool ending;
    private string loadedScene;
    private UnityEngine.Events.UnityAction<UnityEngine.SceneManagement.Scene, UnityEngine.SceneManagement.LoadSceneMode> onLoaded;
    private bool done;
    private bool released;
    private string result;

    public static PlanRunner Arm(string plan)
    {
        Newtonsoft.Json.Linq.JObject given;
        try
        {
            given = Newtonsoft.Json.Linq.JObject.Parse(plan ?? "");
        }
        catch (Exception ex)
        {
            throw new ArgumentException("the plan is not a JSON object: " + ex.Message);
        }
        PlanRunner runner = new PlanRunner();
        Newtonsoft.Json.Linq.JArray sequence = given["sequence"] as Newtonsoft.Json.Linq.JArray;
        Newtonsoft.Json.Linq.JArray trackList = given["tracks"] as Newtonsoft.Json.Linq.JArray;
        bool conditioned = Present(given["until"]);
        foreach (Newtonsoft.Json.Linq.JToken steps in sequence != null ? new Newtonsoft.Json.Linq.JToken[] { sequence } : trackList != null ? trackList.ToArray() : new Newtonsoft.Json.Linq.JToken[0])
        {
            Newtonsoft.Json.Linq.JArray list = steps as Newtonsoft.Json.Linq.JArray;
            if (list == null) continue;
            foreach (Newtonsoft.Json.Linq.JToken step in list)
            {
                Newtonsoft.Json.Linq.JObject fields = step as Newtonsoft.Json.Linq.JObject;
                if (fields != null && (fields["cond"] != null || fields["else"] != null)) conditioned = true;
            }
        }
        if (!conditioned)
        {
            runner.plainPlan = given;
            return runner;
        }
        try
        {
            foreach (string form in new[] { "action", "binding", "count", "interval", "duration" })
            {
                if (Present(given[form])) throw new ArgumentException("cond and until apply to a sequence or tracks, not to a plan with " + form);
            }
            if ((sequence == null) == (trackList == null)) throw new ArgumentException("a plan with cond or until takes exactly one of sequence and tracks");
            runner.player = Present(given["player"]) ? Whole(given["player"], "player") : 0;
            runner.tracked = trackList != null;
            if (runner.tracked && (trackList.Count < 2 || trackList.Count > 8)) throw new ArgumentException("tracks takes 2 to 8 tracks, got " + trackList.Count);
            Newtonsoft.Json.Linq.JArray[] lists = runner.tracked ? trackList.Select(t => t as Newtonsoft.Json.Linq.JArray).ToArray() : new[] { sequence };
            Dictionary<string, int> trackOfKey = new Dictionary<string, int>();
            for (int t = 0; t < lists.Length; t++)
            {
                string path = runner.tracked ? "tracks[" + t + "]" : "sequence";
                if (lists[t] == null || lists[t].Count == 0) throw new ArgumentException(path + " must be a non-empty array of steps");
                Track track = new Track();
                runner.tracks.Add(track);
                for (int i = 0; i < lists[t].Count; i++)
                {
                    Newtonsoft.Json.Linq.JObject fields = lists[t][i] as Newtonsoft.Json.Linq.JObject;
                    string at = path + "[" + i + "]";
                    if (fields == null) throw new ArgumentException(at + " is not an object");
                    PlanStep step = new PlanStep();
                    step.Index = i;
                    string action = Present(fields["action"]) ? (string)fields["action"] : null;
                    string binding = Present(fields["binding"]) ? (string)fields["binding"] : null;
                    if (!string.IsNullOrEmpty(action))
                    {
                        step.Key = "action " + action.ToLowerInvariant();
                        step.Label = action;
                    }
                    else if (!string.IsNullOrEmpty(binding))
                    {
                        step.Key = "binding " + binding.ToLowerInvariant();
                        step.Label = binding;
                    }
                    int? duration = Present(fields["duration"]) ? (int?)Whole(fields["duration"], at + ".duration") : null;
                    step.HoldMs = duration.HasValue && duration.Value > 0 ? duration.Value : DefaultHoldMs;
                    step.WaitMs = Present(fields["wait"]) ? Whole(fields["wait"], at + ".wait") : 0;
                    step.Sent = new Newtonsoft.Json.Linq.JObject();
                    foreach (Newtonsoft.Json.Linq.JProperty property in fields.Properties())
                    {
                        if (property.Name != "cond" && property.Name != "else") step.Sent[property.Name] = property.Value.DeepClone();
                    }
                    track.Steps.Add(step);
                    if (!Present(fields["cond"]))
                    {
                        if (Present(fields["else"])) throw new ArgumentException(at + ".else applies only to a step with a cond");
                        continue;
                    }
                    step.Go = Else(fields["else"], at);
                    if (step.Key != null && !duration.HasValue) throw new ArgumentException(at + " holds until its cond, so it needs a duration as its cap");
                    if (step.Key == null && !Present(fields["wait"])) throw new ArgumentException(at + " pauses until its cond, so it needs a wait as its cap");
                    if (step.HoldMs > MaxHoldMs) throw new ArgumentException(at + ".duration " + step.HoldMs + " is over the " + MaxHoldMs + "ms a hold may last");
                    step.Cond = Compile(fields["cond"], at + ".cond");
                }
                foreach (PlanStep step in track.Steps)
                {
                    if (step.Key == null) continue;
                    int earlier;
                    if (trackOfKey.TryGetValue(step.Key, out earlier) && earlier != t)
                        throw new ArgumentException("tracks " + (earlier + 1) + " and " + (t + 1) + " both press " + step.Label + "; two tracks may not press the same key");
                    trackOfKey[step.Key] = t;
                }
                int next = 0;
                while (next < track.Steps.Count)
                {
                    PlanStep step = track.Steps[next];
                    if (step.Cond != null)
                    {
                        track.Segments.Add(new Segment { Kind = step.Key != null ? SegmentHold : SegmentPause, First = next });
                        next++;
                        continue;
                    }
                    Segment run = new Segment { Kind = SegmentIdle, First = next, Steps = new Newtonsoft.Json.Linq.JArray() };
                    while (next < track.Steps.Count && track.Steps[next].Cond == null)
                    {
                        run.Steps.Add(track.Steps[next].Sent);
                        if (track.Steps[next].Key != null) run.Kind = SegmentPlain;
                        run.Frames += Frames(track.Steps[next].WaitMs);
                        next++;
                    }
                    track.Segments.Add(run);
                }
                track.FramesRead = new Newtonsoft.Json.Linq.JToken[track.Steps.Count];
            }
            Newtonsoft.Json.Linq.JObject untilFields = given["until"] as Newtonsoft.Json.Linq.JObject;
            if (Present(given["until"]))
            {
                if (untilFields == null || !Present(untilFields["cond"])) throw new ArgumentException("until must be an object {cond, within, else} with a cond");
                runner.within = Present(untilFields["within"]) ? Whole(untilFields["within"], "until.within") : 0;
                runner.untilGo = Else(untilFields["else"], "until");
                runner.until = Compile(untilFields["cond"], "until.cond");
            }
        }
        catch
        {
            runner.ReleaseConditions();
            throw;
        }
        return runner;
    }

    private static bool Present(Newtonsoft.Json.Linq.JToken token)
    {
        return token != null && token.Type != Newtonsoft.Json.Linq.JTokenType.Null;
    }

    private static int Whole(Newtonsoft.Json.Linq.JToken token, string path)
    {
        if (token.Type != Newtonsoft.Json.Linq.JTokenType.Integer || (long)token < 0 || (long)token > int.MaxValue)
            throw new ArgumentException(path + " must be a whole number from 0, got " + token.ToString(Newtonsoft.Json.Formatting.None));
        return (int)token;
    }

    private static bool Else(Newtonsoft.Json.Linq.JToken token, string path)
    {
        if (!Present(token)) return false;
        string value = token.Type == Newtonsoft.Json.Linq.JTokenType.String ? (string)token : null;
        if (value == "fail") return false;
        if (value == "go") return true;
        throw new ArgumentException(path + ".else must be \"fail\" or \"go\", got " + token.ToString(Newtonsoft.Json.Formatting.None));
    }

    private static Conditions.Condition Compile(Newtonsoft.Json.Linq.JToken cond, string path)
    {
        try
        {
            return Conditions.Compile(cond.ToString(Newtonsoft.Json.Formatting.None));
        }
        catch (ArgumentException ex)
        {
            throw new ArgumentException(path + ": " + ex.Message);
        }
    }

    private static int Frames(int ms)
    {
        return (int)(((long)ms * Rate + 500) / 1000);
    }

    public void Tick()
    {
        if (done) return;
        int frame = Time.frameCount;
        if (frame == lastTick) return;
        lastTick = frame;
        try
        {
            if (plainPlan != null)
            {
                if (plainId < 0)
                {
                    plainId = Start(plainPlan, -1, null);
                    return;
                }
                Newtonsoft.Json.Linq.JObject status = Poll(plainId);
                if (status == null) return;
                Finish(status.ToString(Newtonsoft.Json.Formatting.None));
                return;
            }
            if (startFrame < 0)
            {
                startFrame = frame;
                onLoaded = (scene, mode) =>
                {
                    if (mode == UnityEngine.SceneManagement.LoadSceneMode.Single && loadedScene == null) loadedScene = scene.name;
                };
                UnityEngine.SceneManagement.SceneManager.sceneLoaded += onLoaded;
                if (until != null) until.Begin();
            }
            if (!ending)
            {
                if (loadedScene != null) EndAll(frame, "scene " + loadedScene + " loaded");
                else if (until != null)
                {
                    bool holds = until.Evaluate();
                    untilValues = until.Values;
                    if (holds)
                    {
                        untilMet = true;
                        EndAll(frame, null);
                    }
                    else if (within > 0 && frame - startFrame >= within) EndAll(frame, null);
                }
            }
            if (!ending)
            {
                foreach (Track track in tracks)
                {
                    while (!track.Ended)
                    {
                        if (track.At >= track.Segments.Count)
                        {
                            track.Ended = true;
                            break;
                        }
                        Segment segment = track.Segments[track.At];
                        if (segment.Kind == SegmentIdle)
                        {
                            if (track.Phase == 0)
                            {
                                track.Phase = 1;
                                track.EndAt = frame + segment.Frames;
                            }
                            if (frame < track.EndAt) break;
                            Next(track);
                            continue;
                        }
                        if (segment.Kind == SegmentPlain)
                        {
                            if (track.Phase == 0)
                            {
                                track.PlanId = Start(Payload(segment.Steps), segment.First, track);
                                track.Phase = 1;
                                break;
                            }
                            Newtonsoft.Json.Linq.JObject status = Poll(track.PlanId);
                            if (status == null) break;
                            Absorb(track, segment.First, status);
                            if (track.Stopped) break;
                            Next(track);
                            continue;
                        }

                        PlanStep step = track.Steps[segment.First];
                        if (track.Phase == 0)
                        {
                            step.Started = frame;
                            step.Reached = true;
                            step.Cond.Begin();
                            if (Judge(step, frame, true))
                            {
                                if (segment.Kind == SegmentPause)
                                {
                                    Next(track);
                                    continue;
                                }
                                track.Phase = 2;
                                track.EndAt = frame + Frames(step.WaitMs);
                                continue;
                            }
                            if (segment.Kind == SegmentHold)
                            {
                                Newtonsoft.Json.Linq.JObject press = new Newtonsoft.Json.Linq.JObject();
                                foreach (string name in new[] { "action", "binding" })
                                {
                                    if (step.Sent[name] != null) press[name] = step.Sent[name].DeepClone();
                                }
                                press["duration"] = step.HoldMs;
                                track.PlanId = Start(Payload(new Newtonsoft.Json.Linq.JArray { press }), step.Index, track);
                                track.Phase = 1;
                                break;
                            }
                            track.Phase = 1;
                            continue;
                        }
                        if (track.Phase == 1)
                        {
                            if (segment.Kind == SegmentPause)
                            {
                                if (Judge(step, frame, true)) Next(track);
                                else if (frame - step.Started >= Frames(step.WaitMs))
                                {
                                    Judge(step, frame, false);
                                    Next(track);
                                }
                                else break;
                                continue;
                            }
                            Newtonsoft.Json.Linq.JObject status = Poll(track.PlanId);
                            if (status != null && Stopping(status))
                            {
                                step.Ended = frame;
                                step.Values = Snapshot(step.Cond.Values);
                                Absorb(track, step.Index, status);
                                break;
                            }
                            if (Judge(step, frame, true))
                            {
                                if (status == null)
                                {
                                    Cancel(track.PlanId);
                                    track.ReleaseAt = System.Math.Max(track.ReleaseAt, frame + 2);
                                }
                                else Absorb(track, step.Index, status);
                            }
                            else if (status != null)
                            {
                                Judge(step, frame, false);
                                Absorb(track, step.Index, status);
                            }
                            else break;
                            track.PlanId = -1;
                            track.Phase = 2;
                            track.EndAt = frame + Frames(step.WaitMs);
                            continue;
                        }
                        if (frame < track.EndAt) break;
                        Next(track);
                    }
                    if (track.Stopped)
                    {
                        EndAll(frame, null);
                        break;
                    }
                }
            }
            if (tracks.All(t => t.Ended && frame >= t.ReleaseAt))
            {
                Newtonsoft.Json.Linq.JObject merged;
                if (tracked)
                {
                    Newtonsoft.Json.Linq.JArray results = new Newtonsoft.Json.Linq.JArray();
                    string error = null;
                    for (int t = 0; t < tracks.Count; t++)
                    {
                        Newtonsoft.Json.Linq.JObject one = TrackResult(tracks[t]);
                        results.Add(one);
                        if (error == null && !(bool)one["success"]) error = "track " + (t + 1) + ": " + (string)one["error"];
                    }
                    merged = new Newtonsoft.Json.Linq.JObject { ["success"] = error == null };
                    if (error != null) merged["error"] = error;
                    merged["tracks"] = results;
                }
                else merged = TrackResult(tracks[0]);
                if (until != null)
                {
                    bool met = untilMet != null && (bool)untilMet;
                    Newtonsoft.Json.Linq.JToken values = ValuesJson(Snapshot(untilValues));
                    merged["until"] = new Newtonsoft.Json.Linq.JObject { ["met"] = met, ["values"] = values };
                    if (!met && !untilGo)
                    {
                        string unmet = "until: its condition did not hold" + (within > 0 ? " within " + within + " frames" : " before every track ended") + "; it last read " + values.ToString(Newtonsoft.Json.Formatting.None);
                        string before = merged["error"] == null ? null : (string)merged["error"];
                        merged["success"] = false;
                        merged["error"] = before == null ? unmet : before + ". " + unmet;
                    }
                }
                Finish(merged.ToString(Newtonsoft.Json.Formatting.None));
            }
        }
        catch (Exception)
        {
            Release();
            throw;
        }
    }

    private static bool Judge(PlanStep step, int frame, bool onlyIfHeld)
    {
        bool holds = onlyIfHeld && step.Cond.Evaluate();
        if (onlyIfHeld && !holds) return false;
        step.Met = holds;
        step.Ended = frame;
        step.Values = Snapshot(step.Cond.Values);
        return true;
    }

    private static string Snapshot(Dictionary<string, object> values)
    {
        return values == null ? null : ReadPath.Json(values);
    }

    private static void Next(Track track)
    {
        track.At++;
        track.Phase = 0;
        track.PlanId = -1;
    }

    private Newtonsoft.Json.Linq.JObject Payload(Newtonsoft.Json.Linq.JArray steps)
    {
        return new Newtonsoft.Json.Linq.JObject { ["sequence"] = steps, ["player"] = player };
    }

    private int Start(Newtonsoft.Json.Linq.JObject payload, int first, Track track)
    {
        Newtonsoft.Json.Linq.JObject reply = Unity_Inspector_Mod.InputSimulator.StartPlan(payload, owner) as Newtonsoft.Json.Linq.JObject;
        Newtonsoft.Json.Linq.JToken pending = reply == null ? null : reply["pending"];
        if (pending != null && pending.Type == Newtonsoft.Json.Linq.JTokenType.Boolean && (bool)pending) return (int)reply["planId"];
        string why = reply != null && reply["error"] != null ? (string)reply["error"] : "the input driver answered " + (reply == null ? "nothing" : reply.ToString(Newtonsoft.Json.Formatting.None));
        if (first >= 0) why = Renumber(why, first, track.Steps.Count);
        string message = "the plan was refused: " + why;
        Newtonsoft.Json.Linq.JObject refused = new Newtonsoft.Json.Linq.JObject { ["success"] = false, ["error"] = message };
        Release();
        result = refused.ToString(Newtonsoft.Json.Formatting.None);
        throw new InvalidOperationException(message);
    }

    private static Newtonsoft.Json.Linq.JObject Poll(int planId)
    {
        Newtonsoft.Json.Linq.JObject status = Unity_Inspector_Mod.InputSimulator.PlanStatus(new Newtonsoft.Json.Linq.JObject { ["planId"] = planId }) as Newtonsoft.Json.Linq.JObject;
        Newtonsoft.Json.Linq.JToken pending = status == null ? null : status["pending"];
        if (pending != null && pending.Type == Newtonsoft.Json.Linq.JTokenType.Boolean && (bool)pending) return null;
        return status ?? new Newtonsoft.Json.Linq.JObject { ["success"] = false, ["error"] = "the input driver gave no status for the plan" };
    }

    private void Cancel(int planId)
    {
        Unity_Inspector_Mod.InputSimulator.CancelPlan(new Newtonsoft.Json.Linq.JObject { ["planId"] = planId }, owner);
    }

    private static bool Stopping(Newtonsoft.Json.Linq.JObject status)
    {
        string error = status["error"] == null ? null : (string)status["error"];
        return Present(status["endedEarly"]) || (error != null && StopText.IsMatch(error));
    }

    private static string Renumber(string text, int first, int count)
    {
        return StepNumber.Replace(text, match => match.Groups[1].Value + " " + (first + int.Parse(match.Groups[2].Value)) + (match.Groups[3].Success ? " of " + count : ""));
    }

    private static void AddParts(List<string> into, string text, string lead)
    {
        if (string.IsNullOrEmpty(text)) return;
        if (lead != null && text.StartsWith(lead, StringComparison.Ordinal)) text = text.Substring(lead.Length);
        foreach (string part in text.Split(new[] { "; " }, StringSplitOptions.None))
        {
            if (!into.Contains(part)) into.Add(part);
        }
    }

    private void Absorb(Track track, int first, Newtonsoft.Json.Linq.JObject status)
    {
        Newtonsoft.Json.Linq.JArray read = status["framesRead"] as Newtonsoft.Json.Linq.JArray;
        if (read != null)
        {
            for (int i = 0; i < read.Count && first + i < track.FramesRead.Length; i++) track.FramesRead[first + i] = read[i].DeepClone();
        }
        string error = status["error"] == null ? null : (string)status["error"];
        if (!string.IsNullOrEmpty(error)) track.Errors.Add(Renumber(error, first, track.Steps.Count));
        AddParts(track.Warnings, status["warning"] == null ? null : (string)status["warning"], WarningLead);
        AddParts(track.Notes, status["note"] == null ? null : (string)status["note"], null);
        if (!Stopping(status)) return;
        track.Stopped = true;
        track.Ended = true;
        if (Present(status["endedEarly"])) EndedEarly(track, (string)status["endedEarly"], first + (read == null ? 1 : read.Count));
    }

    private static void EndedEarly(Track track, string reason, int from)
    {
        PlanStep unstarted = track.Steps.Skip(from).FirstOrDefault(s => s.Key != null);
        if (unstarted == null) track.EndedEarly = reason;
        else track.Errors.Add("Stopped at step " + unstarted.Index + " of " + track.Steps.Count + ": " + reason);
    }

    private void EndAll(int frame, string reason)
    {
        ending = true;
        foreach (Track track in tracks)
        {
            if (track.Ended) continue;
            if (track.At < track.Segments.Count)
            {
                Segment segment = track.Segments[track.At];
                bool mod = track.Phase == 1 && (segment.Kind == SegmentPlain || segment.Kind == SegmentHold);
                if (mod)
                {
                    Newtonsoft.Json.Linq.JObject status = Poll(track.PlanId);
                    if (status != null) Absorb(track, segment.First, status);
                    else
                    {
                        Cancel(track.PlanId);
                        track.ReleaseAt = System.Math.Max(track.ReleaseAt, frame + 2);
                    }
                }
                if (segment.Kind == SegmentHold || segment.Kind == SegmentPause)
                {
                    PlanStep step = track.Steps[segment.First];
                    if (step.Reached && step.Ended < 0)
                    {
                        step.Ended = frame;
                        step.Values = Snapshot(step.Cond.Values);
                        if (reason != null && !track.Stopped)
                        {
                            track.Errors.Add("step " + step.Index + " (" + (step.Label ?? "pause") + "): " + reason + " before its condition held");
                            track.Stopped = true;
                        }
                    }
                }
                if (reason != null && !track.Stopped)
                {
                    int from = segment.Kind == SegmentPlain && track.Phase == 1 ? segment.First + segment.Steps.Count : segment.Kind == SegmentHold && track.Phase == 2 ? segment.First + 1 : segment.First;
                    EndedEarly(track, reason, from);
                    track.Stopped = true;
                }
            }
            track.Ended = true;
        }
    }

    private static Newtonsoft.Json.Linq.JToken ValuesJson(string values)
    {
        return values == null ? Newtonsoft.Json.Linq.JValue.CreateNull() : Newtonsoft.Json.Linq.JToken.Parse(values);
    }

    private Newtonsoft.Json.Linq.JObject TrackResult(Track track)
    {
        List<string> errors = new List<string>(track.Errors);
        Newtonsoft.Json.Linq.JArray conds = new Newtonsoft.Json.Linq.JArray();
        PlanStep unmet = null;
        long totalMs = 0;
        foreach (PlanStep step in track.Steps)
        {
            totalMs += (step.Key != null ? step.HoldMs : 0) + step.WaitMs;
            if (step.Cond == null)
            {
                conds.Add(Newtonsoft.Json.Linq.JValue.CreateNull());
                continue;
            }
            Newtonsoft.Json.Linq.JObject entry = new Newtonsoft.Json.Linq.JObject();
            entry["frames"] = step.Reached ? (Newtonsoft.Json.Linq.JToken)(step.Ended - step.Started) : Newtonsoft.Json.Linq.JValue.CreateNull();
            entry["met"] = step.Met == null ? Newtonsoft.Json.Linq.JValue.CreateNull() : (Newtonsoft.Json.Linq.JToken)(bool)step.Met;
            entry["values"] = ValuesJson(step.Values);
            conds.Add(entry);
            if (unmet == null && step.Met != null && !(bool)step.Met && !step.Go) unmet = step;
        }
        if (unmet != null)
        {
            errors.Add("step " + unmet.Index + " (" + (unmet.Label ?? "pause") + "): its condition did not hold within its " + (unmet.Key != null ? unmet.HoldMs : unmet.WaitMs) + "ms cap; it last read " + ValuesJson(unmet.Values).ToString(Newtonsoft.Json.Formatting.None));
        }
        Newtonsoft.Json.Linq.JObject merged = new Newtonsoft.Json.Linq.JObject();
        merged["success"] = errors.Count == 0;
        if (errors.Count > 0) merged["error"] = string.Join(". ", errors.ToArray());
        merged["steps"] = track.Steps.Count;
        merged["totalMs"] = totalMs;
        merged["player"] = player;
        merged["framesRead"] = new Newtonsoft.Json.Linq.JArray(track.FramesRead.Select(r => r ?? Newtonsoft.Json.Linq.JValue.CreateNull()).ToArray());
        if (track.EndedEarly != null) merged["endedEarly"] = track.EndedEarly;
        if (track.Warnings.Count > 0) merged["warning"] = WarningLead + string.Join("; ", track.Warnings.ToArray());
        if (track.Notes.Count > 0) merged["note"] = string.Join("; ", track.Notes.ToArray());
        merged["cond"] = conds;
        return merged;
    }

    private void Finish(string text)
    {
        result = text;
        done = true;
        ReleaseConditions();
    }

    private void ReleaseConditions()
    {
        if (released) return;
        released = true;
        Unity_Inspector_Mod.InputSimulator.ReleaseOwner(owner);
        if (onLoaded != null) UnityEngine.SceneManagement.SceneManager.sceneLoaded -= onLoaded;
        onLoaded = null;
        foreach (Track track in tracks)
        {
            foreach (PlanStep step in track.Steps)
            {
                if (step.Cond != null) step.Cond.Release();
            }
        }
        if (until != null) until.Release();
    }

    public bool Done
    {
        get { return done; }
    }

    public string Result()
    {
        if (!done) throw new InvalidOperationException("the plan has not ended");
        return result;
    }

    public void Release()
    {
        ReleaseConditions();
        if (done) return;
        done = true;
        if (result == null) result = "{\"success\":false,\"error\":\"the plan was stopped before it ended\"}";
    }
