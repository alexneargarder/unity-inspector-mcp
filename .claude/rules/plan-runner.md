---
paths:
  - "lib/includes/PlanRunner.cs"
  - "lib/plan-runner.js"
---

# Conditions in plans (`PlanRunner`)

- The runner calls only `InputSimulator.StartPlan`, `PlanStatus`, `CancelPlan` and `ReleaseOwner`, with an owner object of its own, and reads or writes no other mod member.
- Send a plan with no `cond` or `until` to the mod whole, as one `StartPlan`.
- `conditionedPlanProblems()` (`plan-runner.js`) refuses before the run every plan shape `PlanRunner.Arm` refuses: change both together.
- Call a step's condition's `Begin()` at the step's start and the `until`'s at the plan's first tick.
- **One tick per `Time.frameCount`, at the frame's end**: every segment start, cancel and condition read happens in `Tick()`. A condition first holding at frame G puts the next press down at G+2, releases a canceled hold from G+2 and presses that hold's own key again at G+3, and the plan is done on the frame its last key goes up (the frame after, when that key is `escape`) or its last pause or skipped hold ends. A change to the runner or to the mod's drain, press or cancel frames keeps these offsets.
- Read a running segment's `PlanStatus` before canceling it.
- Run a plain run of steps that presses nothing in the runner, never as a mod plan.
- Every end path releases the owner's plans, every compiled condition and the `sceneLoaded` handler, once.
- A segment the mod stops ends the whole plan, starting no later segment. A scene load during a conditioned pause fails the plan through the runner's own `sceneLoaded` handler.
- The result keeps the mod's plan-result shape, its step numbers, `framesRead` indices and error texts in the plan's own numbering. `StepNumber` and `StopText` match the mod's `Finish` wording: change them with it.
- **`planBound()`** stays an upper bound on the frames from the first tick to done for every segment kind. A change to a branch of the mod's `InputSimulator` that decides a frame changes it in the same change.
