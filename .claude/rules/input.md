---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "test/simulate-input.test.js"
  - "test/tool-handler.test.js"
  - "scripts/tests/input*.json"
---

# simulate_input

- `simulateInputProblem()` and the mod's plan parsing (`ActionPlan`, `SequencePlan`) refuse the same malformed plans: change both together.
- **Frame by frame**: a press is held at least one whole frame, and a key pressed again is released for a whole frame first. The edge reads (`GetControllerPressing*` but `GetControllerPressingGesture`, `IsControllerPressing*`, and a menu read's `cancel`) see a press on its first frame only; `GetInput`, the other menu reads, `GetControllerHolding*` and `GetControllerPressingGesture` see it on every frame it is held. Each patched read keeps the original's gates (`InputReader.IsBlocked`, a cutscene, players held still, the delay after an unpause).
- **Frame counting** (`Advance` and `PressSpan` in the mod's `InputSimulator.cs`): holds and waits count real time whatever the game speed, rounded to whole frames, except that a plan drained while `Time.captureFramerate` is above 0 counts whole frames at that rate from its own start, each hold and wait rounded to the nearest frame (a hold at least one), and its estimate, `remainingMs` and the 60-second limit count `1000 / rate` ms a frame.
- The mod keeps only the 32 newest unread plan results.
- **Which controller reads it**: only `player`'s. With no local player playing it comes from controller 4. On a join screen (`JoinScreen` or `HeroSelectController`) with a local player playing, a press for a slot nobody plays comes from the lowest gamepad controller (4-7) no joined slot owns; in a level such a press reads no frame. Only `fire` joins a controller, to the next free slot. A press for a slot a player on another machine plays drives menus only and joins nobody.
- **Actions**: `jump` held with `down` drops through a platform; `highFive` activates the first in range of `Map.switches`, every registered `Switch`, pickups and item boxes included.
- **`binding`**: the press makes `KeyBinding.IsDown` answer true for that player's entry while held, whatever key the binding has or whether it has one, so `PressedDown` and `Released` follow and `GetAxis` never sees it. A mod that never calls `IsDown` on that entry reads no frame: Utility Mod polls only bound keys, and only player 0's.
