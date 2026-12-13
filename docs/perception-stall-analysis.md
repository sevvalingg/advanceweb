# Perception stall analysis: a 30-second rhythm on the 23 November track day, checked on three other days

**Author:** Meryem Esma Eröz · AutoTrack AI · SEN0415 Advanced Web Programming, Fall 2026
**Data:** `mock-server/data/23kasim/00_tam_kayit_23kasim.csv`, 23 November 2026 track day, 1526 s,
15 258 rows written with `telemetry_node`'s columns (one row every 100 ms); for section 5 also
`mock-server/data/run_2026-10-20_1735.json` and the Jetson files in `mock-server/data/other-days/`
(16 November, 3 December)
**Code:** in the plugin [`src/ai/pipelineHealth.ts`](../plugins/autotrack-telemetry-datasource/src/ai/pipelineHealth.ts),
reproducible with `python mock-server/tools/perception_stall_analysis.py data/23kasim/00_tam_kayit_23kasim.csv`
(standard library only, same method, same numbers)

## 1. Question

The first study ([`sensor-stall-analysis.md`](sensor-stall-analysis.md), 20 October) found that the LiDAR
and the camera stop producing data together. It needed the LiDAR scan rate, which the track-day CSV runs
do not have, so the AI panels could not run on real track data. The CSV runs do have the output rates of
the two consumers of the camera: the lane detector (`lane_fps`) and the object detector (`detections_fps`).
Mean rates are about 11.9 FPS, below the 15 FPS target of NFR-02, while the median is 14. Something pulls
the mean down. We asked:

1. When do the detectors stall, and do they stall together or separately?
2. Is there a pattern in time?
3. Is it a camera problem or a system-wide one?
4. Does it matter for driving?

## 2. Method

1. **Per-second rates.** Mean `lane_fps` and `detections_fps` for every second.
2. **Learned threshold.** For each detector, 1-D k-means (k = 2) splits the seconds into a stalled and a
   healthy cluster, as in the first study. Learned thresholds: 8.5 FPS for both (centroids about 3.3 and 13.7).
3. **Overlap.** Jaccard index of the stalled seconds of both detectors.
4. **Rhythm.** Autocorrelation of the 0/1 "a detector is stalled" signal for lags of 2 to 120 s, and the
   gaps between the starts of stalls.
5. **Moving vs standing.** Stall rate in seconds with `speed_out` above and below 0.05 m/s.
6. **Frozen data.** Share of samples equal to the previous sample, inside and outside stalled seconds,
   for the lane error (`lateral_error_m`, from the camera) and the LiDAR obstacle distance (`obstacle_m`).
7. **Driving.** Stalled seconds in which the car was moving in `DRIVE`, and `serit kayip` (lane lost)
   decisions that start within 2 s after a stall.

## 3. Results

| Metric | Value |
|---|---|
| Stalled seconds: lane / objects / both / either | 269 / 276 / 263 / 282 of 1526 |
| Jaccard overlap | **0.93** |
| Strongest autocorrelation lags | 3 s (0.46), **30 s (0.44)**, 60 s (0.37), 89 s (0.31) |
| Most common gaps between stall starts | 3 s (96 times), 24 s (29), 16 s (10) |
| Stall rate moving / standing | 16.6 % of 809 s / 20.6 % of 717 s |
| Lane error frozen: stalled / other seconds | **93 %** / 50 % of samples |
| LiDAR obstacle distance frozen: stalled / other seconds | **94 %** / 67 % of samples |
| Stalled seconds moving in `DRIVE` | 102 |
| `serit kayip` decisions starting within 2 s after a stall | 2 of 21 |

## 4. Interpretation

- **Both detectors stall together** (93 % overlap). The cause is upstream of both, not in one detector.
- **The stalls have a rhythm.** They come in bursts of two or three stalls 3 s apart, and the bursts repeat
  about every 30 s (gaps of 3 s, then about 24 s to the next burst). The rhythm lasts the whole 25 minutes.
- **The driving does not cause them.** They are as frequent when the car stands as when it moves.
- **It is system-wide, not a camera problem.** In the same seconds the LiDAR obstacle distance freezes as
  well (94 % vs 67 %). This is the same picture as the 20 October study, where LiDAR and camera stalled
  together; this run adds the 30-second rhythm.
- **Lane-loss decisions are not caused by the stalls.** Only 2 of 21 start right after a stall, about what
  chance would give. They come from real lane detection problems (curves), see `02_viraj_serit_kaybi.csv`.

A steady 30-second rhythm points to a periodic task: for example a recorder or logger that flushes or
splits files, a status or diagnostics poller, or thermal or power management. The driving, the track and a
single sensor driver are unlikely. **Section 5 tests this on three other days and narrows it down to the
recorder.**

## 5. Other days: does it repeat, and is it on the car?

We ran the same method on every other recording we have. They come from two different sources, and
that turned out to matter:

- **rosbag recordings** (time = when the recorder received a message): 20 October and 23 November.
- **`telemetry_node` files written on the Jetson** (the car's own clock and its own message counts):
  16 November and six runs of 3 December (`mock-server/data/other-days/`).

Reproduce any row with `python mock-server/tools/perception_stall_analysis.py <file>`.

| Day | Source | Length | Stalled seconds | Stalled while driving | Overlap of the two stalls | Rhythm |
|---|---|---|---|---|---|---|
| 20 October | rosbag (LiDAR Hz vs camera FPS) | 100 s | **49 %** | n/a | 0.96 | about every 13 s, stalls of 6–8 s |
| 23 November | rosbag (lane vs object detector) | 1526 s | **18 %** | 17 % of driving seconds | 0.93 | every 30 s, bursts 3 s apart |
| 16 November | Jetson `telemetry_node` | 1384 s | **0** | 0 | – | none |
| 3 December, 6 runs | Jetson `telemetry_node` | 4842 s | 316 s, all but 1 while standing | **1 s of 367 driving seconds** | 0.90 | none |

On 3 December almost all stalled seconds are three long outages while the car stood still: 71 s at
start-up, one of 180 s and two of 12–13 s (lane rate 0: the perception nodes were not running), plus a few
single-second dips. There is no 30-second or 13-second rhythm and no burst pattern on either Jetson day.

**What this means.**

- **The two streams stall together** on both rosbag days (0.93 and 0.96 overlap), so when it happens it is
  never one sensor or one detector.
- **The periodic stall shows up only in the rosbag recordings.** In the files the car wrote itself, on two
  other days, the detectors ran steadily while driving. The most likely explanation is that the rosbag
  recorder, not the car, stalls periodically: it stops writing all topics for a moment, which explains why
  camera, detectors and LiDAR freeze together, and why the period changes from day to day with the
  recording load (short bench recording on 20 October, full track day on 23 November).
- **So the 102 seconds of "driving on stale data" on 23 November are most likely not real.** The car very
  probably had fresh data; the recording did not.

**What would settle it.** On 3 December a rosbag (`2026-12-03_1533_test`) was recording during the run
`run_2026-12-03_153103.csv`. Converting that bag with the same method and comparing the two files second by
second would show directly whether stalls appear in the bag but not in the car's own file. That bag is on
the Jetson; it is the next step for the vehicle team.

## 6. Limits

- **Recording time, not car time.** These rows were made from the rosbag, with the time the recorder
  received each message. A stall that happens only in the recorder looks the same as one on the car. The
  first study could tell them apart with the sensors' `header.stamp`; these CSV rows do not have it. So the
  102 seconds "moving in `DRIVE` during a stall" are seconds in which the car **may** have steered on stale
  data, not a proven fact.
- The rosbag and Jetson days are different days with different code and load, so section 5 is strong
  evidence, not proof; the same run recorded both ways (see section 5) would be proof.
- The 3 December runs contain more standing than driving (367 s of driving), and the 16 November file is an
  older `telemetry_node` version without the heading column (not needed here).

## 7. What the vehicle team can do

1. ~~Record a run with `telemetry_node` on the Jetson (its own clock).~~ Done with the 16 November and
   3 December files (section 5): no periodic stall while driving, so the stall is most likely in the recorder.
2. Convert the 3 December bag `2026-12-03_1533_test` and compare it second by second with
   `run_2026-12-03_153103.csv`, recorded at the same time; that settles recorder vs car.
3. If it is the recorder: check rosbag's cache and split settings and the disk write speed, and do not
   trust stalls in bag-based analyses; prefer `telemetry_node` files for timing questions.
4. Still worth adding as a safeguard, a staleness check in the decision node: if no new lane message arrives for more than about 0.3 s,
   treat it like a lane loss and slow down, instead of steering on the last value.

## 8. In the plugin

The data source offers two AI topics for CSV runs:

- **AI: Perception pipeline timeline**: every second as healthy, lane detector stalled, object detector
  stalled or both stalled (state timeline).
- **AI: Perception pipeline diagnosis**: the overlap, rhythm, moving/standing rates, frozen shares, learned
  thresholds and the diagnosis text above, computed live in the browser from the data the panel queries.

Both are on the **AutoTrack – Tüm paneller** dashboard (last 30 minutes, the 23 November server on :8081).
Unit tests: `src/ai/pipelineHealth.test.ts` (8 tests).
