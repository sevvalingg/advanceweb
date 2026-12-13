# AutoTrack Debug panel

Grafana panel plugin for **AutoTrack AI**. Shows what the car's software is doing: the state machine,
progress through the 8 course tasks, perception frame rate and latency, the last detected sign, light or
pedestrian, and the alerts sent by the data source.

**Developer:** Meryem Betül Abdulrahman (the name is shown in the panel footer).

The panel reads its values **by column name**, using the columns that AutoTrack's `telemetry_node` writes
on the car (see [`docs/data-format.md`](../../docs/data-format.md)). A run recorded on the track can be shown
without converting it, and the panel does not depend on one data source:

- with the AutoTrack telemetry data source (12 topics, one query each; the repository's **AutoTrack – Tüm paneller** dashboard does this);
- with Grafana's built-in **TestData** data source and a recorded CSV pasted into a "CSV content" query.

This plugin's own provisioned dashboard uses the second way with real clips from the 23 November track day.

## What it shows

| Part                                                                                                                                         | Columns it reads                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| State: current state of the decision node (DRIVE green, SLOW_DOWN orange, STOP red, MANUAL_OVERRIDE purple), how long it has lasted, and why | `state`, `reasons`                                             |
| FPS and latency: detection rate against the NFR-02 target (15 FPS), camera FPS, detection latency                                            | `detections_fps`, `camera_fps`, `detection_latency_ms`         |
| Last detection: the most confident object of the newest detection, its confidence, how long ago, and the other objects in that frame         | `detections` (`class:confidence`, several separated by spaces) |
| State changes: a bar of all states over the run and the last 6 transitions with their reasons                                                | `state`, `reasons`                                             |
| Course tasks: done ✓, current ▶, pending                                                                                                     | `task`, `tasks_done` (not written by telemetry_node yet)       |
| Alerts: the last 5 alerts from the data source                                                                                               | an alerts frame with `t_s` or `time_ms`, `level`, `message`    |

Time comes from `t_s` (seconds since the start of the run), `time_ms`, or a Grafana time field (epoch ms).
When a column is missing the panel says so ("No `task` column in this data") instead of showing an empty
value, because a missing value and a value of 0 mean different things.

**Panel options:** FPS target, latency warning (ms), show state timeline, show alerts, show AI anomalies.

## AI: anomaly detection with a TF.js autoencoder

The bottom part of the panel runs a small neural network **in the browser** (TensorFlow.js) that marks
moments where the car's autonomous driving looks unusual, and compares them with the lane panel's
hand-written rules.

**How it works**

1. **Input.** Only autonomous driving is used: `state` DRIVE or SLOW_DOWN (or `state_code` 1 or 2) and
   `manual` not 1. Each row gives six numbers, scaled to about [-1, 1]: lateral error (÷ 30 cm), steering
   (÷ 0.34 rad, the steering limit), steering change since the previous row (÷ 0.1 rad), heading error
   (÷ 0.3 rad), lines seen (÷ 2) and `speed_out` (÷ 0.5 m/s). A row with `line_count` 0 has no lateral error.
2. **Windows.** 10 rows (1 s) in a row make one window of 60 numbers; the window moves one row at a time.
3. **Autoencoder.** 60 → 24 → 6 → 24 → 60 (dense, ReLU). It is trained to reproduce its input through the
   6-number bottleneck, so it learns what normal driving looks like. A window it cannot reproduce well
   (high mean squared error) is unusual.
4. **Threshold.** The 99th percentile of the errors on the training windows. The panel uses an
   **ensemble of 5** models trained from different random starts; each window's error is divided by each
   model's threshold and the ratios are averaged. **Score > 1 = anomaly** (dashed line in the panel).
5. **Events.** Flagged windows less than 0.5 s apart become one event.

**Compared with the lane panel's rules** (`plugins/autotrack-lane-panel/src/laneMetrics.ts`, same
autonomous segments): a _jump_ is a lateral error change of more than 10 cm between two rows, a _lane loss_
is at least 0.5 s without a lane measurement. The change of the lateral error between two rows is
deliberately **not** an input of the autoencoder, so it is not handed the jump rule. Two events count as
the same moment when they overlap or are less than 0.5 s apart.

**Pretrained model.** `src/ai/pretrained.json` (5 × 3 210 weights) is trained by `scripts/train-ai.ts` on
the 23 November track day, autonomous driving with **t ≥ 500 s only**. Everything before 500 s, including
the curve lane loss and steering oscillation clips in the dashboard, is unseen data. TensorFlow.js
(about 1 MB) and the model are loaded as separate chunks only when the AI part is shown.

**Retrain in browser.** The button trains one new autoencoder on the data on screen (30 epochs) and shows
its progress. Its threshold is the 99th percentile of its own errors, so it shows what is unusual
_within this recording_, not compared with 23 November.

### Results on the held-out part (23 November, t < 500 s)

2 620 test windows, 103 rule events (63 jumps, 40 lane losses).

**Which numbers are which.** The **ensemble row is the shipped model** (`src/ai/pretrained.json`). It is
fixed, so its numbers do not change: `node --experimental-strip-types scripts/evaluate-ai.ts` loads it,
scores the held-out part without training and prints exactly **17 events, 15 of them with a rule event,
66 / 103 rule events found**, plus the list of events. The seed rows come from
`node --experimental-strip-types scripts/train-ai.ts`, which **trains new models**; its training shuffle is
not seeded, so a new run gives a slightly different ensemble (for example 16 events, 15 with a rule event)
and overwrites `pretrained.json`. To check the README, use `evaluate-ai.ts`.

| model                       | test windows flagged | AE events | rule events inside an AE event | AE events with a rule event | AE only |
| --------------------------- | -------------------- | --------- | ------------------------------ | --------------------------- | ------- |
| seed 0                      | 268 (10.2 %)         | 33        | 83 / 103                       | 26 / 33                     | 7       |
| seed 1                      | 198 (7.6 %)          | 27        | 70 / 103                       | 20 / 27                     | 7       |
| seed 2                      | 169 (6.5 %)          | 21        | 65 / 103                       | 17 / 21                     | 4       |
| seed 3                      | 188 (7.2 %)          | 23        | 68 / 103                       | 18 / 23                     | 5       |
| seed 4                      | 180 (6.9 %)          | 23        | 68 / 103                       | 17 / 23                     | 6       |
| **ensemble of 5 (shipped)** | 189 (7.2 %)          | **17**    | **66 / 103**                   | **15 / 17**                 | **2**   |

A new `train-ai.ts` run gives numbers a few counts different (unseeded shuffle); the shipped model's numbers
above are reproduced exactly by `evaluate-ai.ts`.

What this shows:

- **Most of what the autoencoder marks is real trouble.** 15 of its 17 events contain a jump or a lane loss,
  although it was never told about either. The longest ones are the steering oscillations in the curves
  (t 340–347 s and 359–368 s): steering swinging between −0.34 and +0.34 rad, lateral error from −43 to
  +47 cm.
- **It finds something the rules cannot see.** The two events without a rule event (t ≈ 107 s and 168 s;
  single models found them in 3 of 5 seeds) are frames where the **steering command jumps from 0 to about
  0.33 rad (the limit) in one row while the lateral error stays at −14 cm**. The jump rule only looks at
  the lateral error, so it misses them.
- **The rules catch what the autoencoder accepts as normal.** Most rule events it misses are short lane
  losses between t 72 s and 208 s. There, lane detection flickers between 1 and 0 lines every frame for about
  two minutes and the steering command drops to 0 whenever the lane is lost. Inside a 1 s window this
  pattern repeats all the time, so the autoencoder reconstructs it fairly well. A rule is better at
  counting a known, repeated failure; the autoencoder is better at spotting a sudden, unusual one. **The two
  are complementary.**
- **Where the car struggles.** The panel counts events by the decision node's reason at the event's peak,
  per minute of driving with that reason (the decision node does not report course tasks yet). With
  23 November alone the numbers are too small to conclude: on the held-out part "engel yaklasiyor" has
  3 events in 21 s and "yol acik" 14 in 244 s, but over the whole run the order reverses. More track days
  are needed before this summary means something.

### Results on other days (never seen by the model)

The held-out part above is an earlier slice of the same track day. To test the shipped model on
independent runs, we evaluated it on every `telemetry_node` file of other days we have
(`mock-server/data/other-days/`, written on the Jetson). Nothing was retrained; the threshold is the
shipped one. Reproduce with
`node --experimental-strip-types scripts/evaluate-ai.ts ../../mock-server/data/other-days/<file> --all`.

| day (runs with autonomous driving) | windows | flagged | AE events | AE events with a rule event | rule events inside an AE event |
| ---------------------------------- | ------- | ------- | --------- | --------------------------- | ------------------------------ |
| 23 November, held-out (above)      | 2 620   | 7.2 %   | 17        | 15 / 17                     | 66 / 103 (64 %)                |
| **3 December** (4 runs)            | 3 084   | 1.6 %   | **9**     | **9 / 9**                   | 20 / 44 (45 %)                 |
| **16 November** (1 run)            | 5 393   | 2.4 %   | **21**    | **21 / 21**                 | 62 / 122 (51 %)                |

3 December runs: `134651` 7 events (15 / 33 rule events found), `150841` 2 (5 / 5), `151609` and `153103`
0 (0 / 3 each); `152004` and `152255` contain no autonomous driving. The 16 November file is an older
`telemetry_node` version without the heading column, so that feature is missing there.

What this shows:

- **On other days, every event of the autoencoder is real trouble** (30 of 30 contain a rule event). The
  model does not raise false alarms on data it has never seen.
- **It finds fewer of the rule events** (45–51 % instead of 64 %). The threshold comes from 23 November;
  on 3 December the controller had new settings and drove more calmly, so fewer windows look unusual
  (1.6 % flagged instead of 7.2 %). "Retrain in browser" adapts the threshold to the day on screen.
- No autoencoder-only events on these days, so the steering spikes of 23 November did not repeat.

## Run it

```bash
cd plugins/autotrack-debug-panel
npm install
npm run build        # or: npm run dev   (rebuilds on every change)
docker compose up -d
```

Open <http://localhost:3000> → Dashboards → **AutoTrack Debug panel**. After changing `src/plugin.json`,
restart Grafana (`docker compose restart`).

## Track data

`provisioning/data/` holds four clips of the **real** 23 November track recording, prepared by Esma from the
`ros2 bag` of that day in telemetry_node's format:

| File                                       | Shows                                                                               |
| ------------------------------------------ | ----------------------------------------------------------------------------------- |
| `04_dur_levhasi.csv` (t 745–775 s)         | `sign_stop` detected, STOP "dur levhasi"                                            |
| `02_viraj_serit_kaybi.csv` (t 220–255 s)   | one lane line lost in a curve: SLOW_DOWN, STOP "serit kayip"                        |
| `03_direksiyon_salinimi.csv` (t 335–380 s) | steering oscillation in the second curve, then manual takeover (AI panel)           |
| `01_duz_yol_normal.csv` (t 730–744 s)      | normal driving on a straight; used in the tests (the autoencoder flags little here) |

They are embedded in the dashboard's TestData queries. In this recording `camera_fps` is empty (the camera
was not recorded) and the decision node does not write course tasks, so those parts of the panel say so.

## Tests

```bash
npm run test:ci      # 44 unit tests: columns, reasons, detections, states, alerts, real clips, rendering, and the AI part
                     # (features, rules, events, model save/load and training, the pretrained model on unseen clips)
node --experimental-strip-types scripts/train-ai.ts   # retrain src/ai/pretrained.json and print the results table (Node 22.6+)
npm run e2e          # end-to-end tests with Grafana running (docker compose up)
```

Two changes to the scaffold's test setup, both outside `.config/`:

- `jest.config.js` also transforms `.mjs` files. `@grafana/data` loads d3 packages that ship only `.mjs`;
  Node 24 loads them directly, but on Node 20 and 22 Jest failed with "Must use import to load ES Module".
- `jest-setup.js` removes `MessageChannel` before React loads. React 19's scheduler otherwise keeps a
  channel open and Jest never exits after the tests have passed.

## Bonus claims (Meryem Betül Abdulrahman)

| Category       | What this panel does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel ops      | One panel for the car's software: decision node state with its reason and a timeline of state changes, detection rate against NFR-02 (15 FPS) and latency, the most confident of several detections per frame, alerts frame, course tasks when available. Reads columns by name, so it works with a recorded `telemetry_node` CSV through TestData **and** with the telemetry data source (its text fields and readable labels). Says which column is missing instead of showing an empty value as real. 5 panel options.                                                                                                                                                                                                                            |
| AI             | TF.js autoencoder **running in the browser**: 1 s windows of six driving signals, ensemble of 5 models pretrained on part of the 23 November track day, "Retrain in browser" with live epoch progress, TensorFlow.js loaded only when the AI part is shown. Compared with the lane panel's rule-based detection on **held-out data**: 66 / 103 rule events found, 15 / 17 of its events confirmed by a rule, and steering spikes that the rules cannot see; **on two independent days** (3 Dec, 16 Nov) 30 / 30 of its events confirmed by a rule. Limits written down (see [AI](#ai-anomaly-detection-with-a-tfjs-autoencoder)). The shipped model's numbers are reproduced exactly by `scripts/evaluate-ai.ts`; `scripts/train-ai.ts` retrains it. |
| Test           | 44 unit tests (columns, data source frames, reasons, detections, states, alerts, the AI features, rules, events, model save/load and training, the pretrained model on unseen clips and on the held-out part of the run) and 4 end-to-end tests, including one that loads TensorFlow.js in Grafana.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Documentation  | This README and [`docs/data-format.md`](../../docs/data-format.md), the shared CSV format the three plugins agreed on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Very big bonus | Runs on real data from our own autonomous vehicle (23 November track day). It showed that the detector runs at about 12 FPS, below the 15 FPS target, and that the steering command sometimes jumps to its limit in one frame while the lane error does not change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
