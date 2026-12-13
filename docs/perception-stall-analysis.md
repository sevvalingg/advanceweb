# Perception stall analysis: a 30-second rhythm on the 23 November track day

**Author:** Meryem Esma Eröz · AutoTrack AI · SEN0415 Advanced Web Programming, Fall 2026
**Data:** `mock-server/data/23kasim/00_tam_kayit_23kasim.csv`, 23 November 2026 track day, 1526 s,
15 258 rows written with `telemetry_node`'s columns (one row every 100 ms)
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

A steady 30-second rhythm points to a periodic task on the Jetson: for example a recorder or logger that
flushes or splits files, a status or diagnostics poller, or thermal or power management. The driving,
the track and a single sensor driver are unlikely.

## 5. Second day: 20 October

To check whether the findings belong to one day or to the car, we ran the same method on an independent
recording from another day: the 20 October run (`mock-server/data/run_2026-10-20_1735.json`, 100 s, the
data of the [first study](sensor-stall-analysis.md)). That run has no detector rates, but it has the
per-second LiDAR scan rate and camera frame rate, so the stall method runs on those two rates.
Reproduce with `python mock-server/tools/perception_stall_analysis.py data/run_2026-10-20_1735.json`.

| | 23 November (track day) | 20 October (second day) |
|---|---|---|
| Rates compared | lane detector vs object detector | LiDAR scan rate vs camera frame rate |
| Length | 1526 s | 100 s |
| Learned thresholds | 8.5 / 8.5 FPS | 5.7 Hz / 8.2 FPS |
| Share of seconds stalled | 18 % | **49 %** |
| Jaccard overlap of the two stalls | 0.93 | **0.96** |
| Typical stall length | 1–2 s, in bursts 3 s apart | **6–8 s** |
| Repeat period (autocorrelation) | **30 s** (0.44) | **12–14 s** (0.29) |

**What holds on both days.** The two streams stall together (0.93 and 0.96 overlap), whether we compare two
detectors or two different sensors. So the main conclusion, that the stall is system-wide and not one sensor
or one detector, is confirmed on an independent run.

**What does not hold.** The 30-second rhythm is specific to 23 November. On 20 October the stalls are longer
(about 7 s), more frequent (about every 13 s) and take half of the run. The stall is periodic on both days, but
its period and length change from day to day. This fits a load-dependent cause (for example recording or CPU/GPU
load, which differed between a short bench recording and a full track day) better than a fixed timer. We
therefore do not claim a universal 30-second period; the plugin does not assume one either, it measures the
period of whatever range the panel shows.

## 6. Limits

- **Recording time, not car time.** These rows were made from the rosbag, with the time the recorder
  received each message. A stall that happens only in the recorder looks the same as one on the car. The
  first study could tell them apart with the sensors' `header.stamp`; these CSV rows do not have it. So the
  102 seconds "moving in `DRIVE` during a stall" are seconds in which the car **may** have steered on stale
  data, not a proven fact.
- Two days only, and the second recording is short (100 s, seven stall episodes). Its period is less certain
  than the 23 November one; more track days are needed before naming a cause.

## 7. What the vehicle team can do

1. Record a run with `telemetry_node` on the Jetson (its own clock). If the 30-second rhythm is still there,
   the stall is on the car, not in the recorder.
2. Look for periodic load on the Jetson: rosbag split or flush settings, logging, diagnostics, `cron`;
   watch `tegrastats` for CPU, GPU and power changes and compare their timing with the stalls (30 s on
   23 November, about 13 s on 20 October).
3. Add a staleness check to the decision node: if no new lane message arrives for more than about 0.3 s,
   treat it like a lane loss and slow down, instead of steering on the last value.

## 8. In the plugin

The data source offers two AI topics for CSV runs:

- **AI: Perception pipeline timeline**: every second as healthy, lane detector stalled, object detector
  stalled or both stalled (state timeline).
- **AI: Perception pipeline diagnosis**: the overlap, rhythm, moving/standing rates, frozen shares, learned
  thresholds and the diagnosis text above, computed live in the browser from the data the panel queries.

Both are on the **AutoTrack – Tüm paneller** dashboard (last 30 minutes, the 23 November server on :8081).
Unit tests: `src/ai/pipelineHealth.test.ts` (8 tests).
