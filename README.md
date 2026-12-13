# AutoTrack AI – Grafana Telemetry Plugins

SEN0415 Advanced Web Programming · İstanbul Kültür University · Fall 2026

Grafana plugins that turn the telemetry of **AutoTrack AI**, our NVIDIA Jetson-based autonomous vehicle
(F1TENTH / ROS 2), into live dashboards. Real driving data recorded on the car is replayed by a small
server, streamed into Grafana over REST and WebSocket, and analysed in the browser by an AI module that
diagnoses sensor dropouts.

## Group

| Member | Plugin | Type |
|---|---|---|
| Meryem Esma Eröz | [`autotrack-telemetry-datasource`](plugins/autotrack-telemetry-datasource) | Data source |
| Şevval Boyraz | [`autotrack-lane-panel`](plugins/autotrack-lane-panel) | Panel |
| Meryem Betül Abdulrahman | [`autotrack-debug-panel`](plugins/autotrack-debug-panel) | Panel |
| Meryem Esma Eröz (additional panel) | [`autotrack-summary-panel`](plugins/autotrack-summary-panel) | Panel |

Each plugin shows its developer's name in its UI and has its own README. All three read the same shared
format, the columns that AutoTrack's `telemetry_node` writes on the car ([`docs/data-format.md`](docs/data-format.md)),
and can be seen together in one dashboard (see [All panels together](#all-panels-together)). The rest of this
README documents the data source plugin and the shared infrastructure (mock server, data pipeline, dashboards).

## Screenshots

**Dashboard with real driving data, live over WebSocket**

![AutoTrack Telemetry dashboard](docs/dashboard-real-run-1.png)

**AI sensor health analysis and diagnosis**

![AI panels](docs/dashboard-ai.png)

**Events from the data source as annotations on every chart (23 November track day, live)**

![Events as annotations](docs/datasource-events.png)

**AI on real track data: perception pipeline timeline and diagnosis (30-second stall rhythm)**

![Perception pipeline AI](docs/datasource-ai-pipeline.png)

**Run summary panel (additional panel): stops, their reasons, lane losses, detections, click to zoom**

![Run summary panel](docs/summary-panel.png)

**Data source settings with the developer's name, and error handling when the server is down**

| Connected | Server unreachable |
|---|---|
| ![Connected](docs/datasource-connected.png) | ![Error](docs/datasource-error.png) |

**Debug panel (Meryem Betül Abdulrahman): decision node state, detection rate and latency, AI anomalies**

![Debug panel](docs/debug-panel.png)

## Architecture

```mermaid
flowchart LR
  A["Jetson / ROS 2<br/>rosbag (.db3)"] -->|"bag_to_json.py"| B["Run JSON<br/>(67 KB from 1.5 GB)"]
  B --> C["Deno mock server<br/>REST + WebSocket"]
  C -->|"REST /telemetry"| D["Telemetry data source plugin<br/>(runs in the browser)"]
  C -->|"WebSocket /stream"| D
  D --> E["AI sensor health<br/>k-means + diagnosis"]
  D --> F["Grafana dashboard"]
  E --> F
```

1. **Recording.** A manual drive is recorded on the Jetson with `ros2 bag record`.
2. **Conversion.** `mock-server/tools/bag_to_json.py` reads the bag directly (no ROS installation and no
   `metadata.yaml` needed) and extracts per-signal time series: joystick speed and steering commands,
   manual-control state, nearest obstacle ahead from the LiDAR, LiDAR scan rate and camera frame rate.
3. **Replay server.** `mock-server/server.ts` (Deno) loops the recorded run, aligned to wall-clock time,
   so Grafana sees it as live data. This also covers AutoTrack requirement FR-28 (replay of recorded runs).
4. **Data source plugin.** Fetches history over REST, appends new points pushed over WebSocket, and runs
   the AI analysis in the browser.

## Quick start

Requirements: Docker (Docker Desktop on Windows/macOS), Node.js 20 or newer, Git.
On Windows, run everything inside WSL 2 (Ubuntu) and keep the repository in the Linux home directory.

```bash
git clone https://github.com/sevvalingg/advanceweb.git
cd advanceweb/plugins/autotrack-telemetry-datasource
npm install
npm run build          # or: npm run dev   (rebuilds on every change)
docker compose up -d   # starts Grafana and the mock server
```

Open <http://localhost:3000>. The `telemetry` data source and the **AutoTrack Telemetry** dashboard are
provisioned automatically. Stop everything with `docker compose down`.

| Service | Address |
|---|---|
| Grafana | <http://localhost:3000> |
| Mock server | <http://localhost:8080> |

## All panels together

The data source's Grafana also loads the panel plugins (lane, debug and the run summary) and provisions an **AutoTrack – Tüm paneller**
dashboard: the lane panel and Grafana's own panels read the real 23 November track day live from the data
source (a second mock server on port 8081 replays it), and the debug panel reads the same run from the data source (the last 2 minutes; press Refresh to update).

```bash
cd advanceweb/plugins
(cd autotrack-lane-panel && npm install && npm run build)
(cd autotrack-debug-panel && npm install && npm run build)
(cd autotrack-summary-panel && npm install && npm run build)
cd autotrack-telemetry-datasource
npm install && npm run build
docker compose up -d   # Grafana + mock server (20 Oct, :8080) + mock server (23 Nov, :8081)
```

Open <http://localhost:3000> → Dashboards → **AutoTrack – Tüm paneller**. A panel plugin whose `dist` folder
has not been built is not loaded. Each panel plugin can also run on its own (`docker compose up -d` in its
folder), but only one Grafana can use port 3000 at a time: stop the other one with `docker compose down`.

| Service | Address |
|---|---|
| Mock server, 23 November CSV run | <http://localhost:8081> |

![All panels together](docs/lane-panel-04-all-panels.png)

## The data source plugin

**Settings** (Connections → Data sources → telemetry)

| Option | Values |
|---|---|
| Mode | **Mock (browser)**: synthetic signals generated in the browser · **AutoTrack server**: real recorded runs |
| Server URL | Address of the mock server as seen from the browser, default `http://localhost:8080` |

**Query editor**

| Parameter | Description |
|---|---|
| Topic | Signal to query. In server mode the list is loaded from the server's `/topics` endpoint, plus the events topic and the AI topics |
| Live | Server mode: stream new points over WebSocket instead of polling |
| Interval (ms) | Mock mode: sampling interval |

**Topics from the recorded run**

| Topic | Unit | AutoTrack requirement |
|---|---|---|
| Speed command | m/s | NFR-04 software speed limit (1 m/s) |
| Steering command | ° | FR-02 calibrated steering |
| Manual control active | on/off | FR-03 manual takeover (deadman button) |
| Obstacle ahead | m | FR-22 obstacle detection |
| LiDAR scans per second | Hz | WP1 LiDAR timeouts |
| Camera frames per second | FPS | NFR-02 (15 FPS or more) |
| AI: Sensor health timeline | state | AI section |
| AI: Stall diagnosis | table | AI section |
| Events | table / annotations | See [Events and annotations](#events-and-annotations) |

**Text topics (CSV runs).** `state`, `reasons` and `detections` are also sent as text, exactly as
`telemetry_node` wrote them (e.g. `STOP`, `dur levhasi`, `sign_stop:0.95 light_red:0.80`; several detections
in one cell are separated by a space). The data source turns them into string fields with the same names, so
a panel such as the debug panel can read the decision node's state and reasons through the data source.

### Events and annotations

The data source supports Grafana annotations (`"annotations": true` in `plugin.json`). The **Events** topic
is built in the browser ([`src/events.ts`](plugins/autotrack-telemetry-datasource/src/events.ts)) from the
text topics and `lane_lost`:

| Event | When | Shown as |
|---|---|---|
| State change | The decision node changes state; the text gives the reason written on the car (`DRIVE → STOP: dur levhasi`) | Point marker |
| Lane lost | No lane line seen for at least 0.3 s (shorter losses are detector flicker) | Region |
| Detection | An object class appears that was not seen in the last 2 s | Point marker |

The **AutoTrack – Tüm paneller** dashboard uses it as an annotation query, so every time series panel shows
the markers, and lists the same events in an **Olaylar** table. On the 23 November stop-sign clip it marks,
for example, the stop at the sign and the slow-down followed by a stop when an obstacle comes close.

**Error handling.** "Save & test" calls `/health`. If the server cannot be reached the plugin shows
*"Cannot reach the AutoTrack server at … Is the mock server running?"*; unknown topics return the server's
error message (e.g. `404: Unknown topic`); a dropped WebSocket stream is reported in the panel.

## Mock server API

| Endpoint | Description |
|---|---|
| `GET /health` | Status, name of the replayed recording, loop length |
| `GET /topics` | Available topics with label and Grafana unit |
| `GET /telemetry?topic=&from=&to=&maxPoints=` | Points of one topic in a time range (epoch ms), downsampled to `maxPoints` |
| `WS /stream?topic=` | Pushes new points every 200 ms as their replay time is reached |

## AI section: sensor health analysis

The dashboard showed that the LiDAR scan rate and the camera frame rate drop to zero for several seconds,
over and over. We studied this before writing any AI code; the full study is in
[`docs/sensor-stall-analysis.md`](docs/sensor-stall-analysis.md) and can be reproduced with
`mock-server/tools/stall_analysis.py`.

**Findings on the 20 October run**

- Both sensors stall in exactly the same 37 of 100 seconds (Jaccard overlap 1.00, peak at 0 s lag).
- Both stop *producing* data: 14 gaps longer than 0.5 s in the sensors' own `header.stamp`, up to 4.9 s,
  while the recording delay never exceeds about 1 s. So the recorder is not the cause.
- Replicated on a second, independent 16-minute run: 530 of 532 stalled seconds shared (Jaccard 1.00, 0 s lag).
- Stalls start about one minute into recording and are just as frequent while the car stands still. This
  points to the recording load (disk write-back of about 15 MB/s of images) rather than the USB hub, heat or
  the motor.
- Conclusion: a **system-level** problem, not a faulty sensor, and the likely root cause of the
  "LiDAR occasionally times out" issue noted in WP1.

**What the plugin does** ([`src/ai/sensorHealth.ts`](plugins/autotrack-telemetry-datasource/src/ai/sensorHealth.ts)),
entirely client side, on the data it receives from Grafana queries:

1. **Learns the stall threshold with 1-D k-means (k = 2)** for each sensor, instead of a hand-tuned
   value. If the data has no clearly separated low cluster (a healthy run), it reports no stalls rather
   than splitting healthy data in two.
2. **Labels every second** as healthy, camera stalled, LiDAR stalled or both stalled (state timeline).
3. **Measures the overlap** (Jaccard index) and the **lag** (−3 to +3 s) between the two sensors' stalls.
4. **Diagnoses** the cause: *system-level* (overlapping at 0 s lag), *linked* (one sensor stalls first),
   *independent* (sensor-specific) or *partly linked*.

In live mode the analysis reruns every 5 s on a sliding window. Because the learned threshold also counts
partial seconds at the edges of a dropout as stalled, the live overlap is about 95 % instead of the 100 %
found with the strict "zero messages" definition; the conclusion is the same.

**Why it matters:** a 5-second LiDAR blackout during autonomous driving would break obstacle detection.
The diagnosis points the vehicle team to concrete experiments (record without the camera, connect the
LiDAR directly to the Jetson, monitor `tegrastats`), listed in the report.

## AI section, part 2: perception pipeline health on real track data

The sensor-health analysis needs the LiDAR scan rate, which the track-day CSV runs do not have. They do have
the output rates of the two camera consumers, the lane detector and the object detector. Their mean is about
12 FPS, below the 15 FPS target (NFR-02), while the median is 14. We studied why on the full 23 November run;
the study is in [`docs/perception-stall-analysis.md`](docs/perception-stall-analysis.md) and can be reproduced
with `mock-server/tools/perception_stall_analysis.py`.

**Findings on the 23 November track day (1526 s)**

- Both detectors stall in the same seconds (Jaccard overlap 0.93, 263 shared stalled seconds).
- The stalls have a **30-second rhythm**: bursts of two or three stalls 3 s apart, repeating about every 30 s
  for the whole 25 minutes (autocorrelation peaks at 3 s and 30 s).
- They are as frequent when the car stands (21 % of seconds) as when it moves (17 %).
- In the same seconds the LiDAR obstacle distance freezes too (94 % of samples vs 67 %): the stall is
  **system-wide**, the same picture as the 20 October study, now with a clear rhythm that points to a periodic
  task on the Jetson.
- **Checked on three other days** (section 5 of the report). The rosbag recording of 20 October shows the same
  joint stall (overlap 0.96) with another rhythm (about every 13 s, stalls of 6–8 s). The files the car wrote
  itself with `telemetry_node` on 16 November and 3 December (`mock-server/data/other-days/`, 6 200 s in total)
  show **no periodic stall while driving** (1 stalled second in 367 driving seconds on 3 December, none on
  16 November). The periodic stall appears only in rosbag recordings, so it is most likely the recorder that
  stalls, not the car; the same run recorded both ways on 3 December would settle it.
- The car was moving in `DRIVE` during 102 stalled seconds of the 23 November recording. After the check on the
  other days this is most likely a recording artifact, not the car steering on stale data; the report still
  suggests a staleness check in the decision node as a safeguard.

**What the plugin does** ([`src/ai/pipelineHealth.ts`](plugins/autotrack-telemetry-datasource/src/ai/pipelineHealth.ts)),
client side, on the data of the panel's time range: learns each detector's stall threshold with the same 1-D
k-means, labels every second, measures the overlap, finds the repeat period and burst spacing by
autocorrelation, compares moving and standing seconds, measures frozen lane and LiDAR data, and writes the
diagnosis. Topics **AI: Perception pipeline timeline** and **AI: Perception pipeline diagnosis**, shown on the
**AutoTrack – Tüm paneller** dashboard.

### Relationship between the two AI analyses

We compared the autoencoder events of the debug panel
([plugins/autotrack-debug-panel](plugins/autotrack-debug-panel/README.md)) with the perception
stalls of [perception-stall-analysis.md](docs/perception-stall-analysis.md) on the 23 November
run (282 stalled seconds, 165 episodes). Our hypothesis was that some steering jumps found only
by the autoencoder are the decision node catching up when a stall ends. The data does not
support this: autoencoder events fall within 2 s after a stall ends no more often than chance
(14 % vs 14 %), and the two autoencoder-only jumps (t ≈ 107 s and 169 s) are neither during nor
right after a stall; the lane error is not frozen there (0 % and 11 % of the window).

The comparison showed something else: **no autoencoder event falls inside a stall (0 % vs 17 %
by chance)**. When the perception pipeline freezes, the signals stay constant, and a constant
window looks like calm, normal driving to the autoencoder. So the two analyses cover each
other's blind spot: the autoencoder finds sudden, unusual behaviour; the stall analysis finds
frozen data.

| | during a stall | ≤ 2 s after a stall ends | other |
|---|---|---|---|
| all autonomous windows (chance) | 17 % | 14 % | 69 % |
| autoencoder event peaks | 0 % | 14 % | 86 % |
| rule-based lane events | 6 % | 18 % | 76 % |

## Tests

```bash
cd plugins/autotrack-telemetry-datasource
npm run test:ci
```

23 unit tests (Jest):

- AI module (7): k-means separation, no invented stall cluster on healthy data, empty input, system-level
  diagnosis, healthy run, lag detection (LiDAR stalls 1 s before the camera) and independent stalls.
- Perception pipeline AI (8): autocorrelation and period search, shared stalls with their rhythm, healthy run,
  separate stalls, frozen lane data while driving, system-wide vs camera-only, moving vs standing.
- Events (8): state changes with reasons, lane-loss regions and flicker filtering, space-separated detections,
  one event per sighting, merging and missing topics.

Mock server (Deno, 11 tests): `cd mock-server && deno test --allow-read telemetry_csv_test.ts`.
`deno check server.ts telemetry_csv_test.ts` passes without type errors.

End-to-end tests (Playwright with `@grafana/plugin-e2e`, 5 tests in `tests/`), run against a running Grafana
(`docker compose up -d` first):

```bash
npx playwright install chromium   # once
npm run e2e
```

- Config editor: shows the developer's name and both modes; "Save & test" succeeds in mock mode; with an
  unreachable server URL it shows *"Cannot reach the AutoTrack server …"*.
- Query editor: shows the developer's name and the topic picker; the default query returns `Time` and `Speed`.

They use the provisioned **telemetry (mock)** data source, so they do not need the mock server.

## Working with new recordings

```bash
cd mock-server
python3 -m venv .venv && source .venv/bin/activate
pip install rosbags
python tools/bag_to_json.py <recording.db3> -o data/<run>.json   # options: --steer-axis, --speed-axis, ...
python tools/stall_analysis.py <recording.db3>
```

Set `DATA_FILE` for the mock server in `docker-compose.yaml` to replay a different run.

### Telemetry CSV runs (real track data)

The mock server also replays the CSV files that AutoTrack's `telemetry_node` writes on the Jetson
(`run_*.csv`, one row every 100 ms). Set `DATA_FILE` to a `.csv` file and the server parses it with
`mock-server/telemetry_csv.ts`; `/topics` then lists only the topics that file contains.

`mock-server/data/23kasim/` holds real data from the 23 November 2026 track day (full run plus four
scenarios: straight driving, lane loss in a curve, steering oscillation, stop sign). Column meanings,
units and sign conventions are in `mock-server/data/23kasim/README.md`.

Extra topics from CSV runs: `speed_out`, `lateral_error_m` (+ = lane centre right), `heading_error_rad`,
`line_count`, `lane_lost`, `state_code` (0 STOP, 1 DRIVE, 2 SLOW_DOWN, 3 MANUAL_OVERRIDE),
`state`, `reasons` and `detections` (text), `detection_count`, `lane_fps`, `detections_fps`, `detection_latency_ms`, `odom_speed_mps`.
CSV runs have no `lidar_hz`, so the AI sensor-health topics need a JSON run from `bag_to_json.py`; the
perception pipeline AI topics are made for CSV runs.

```bash
cd mock-server
DATA_FILE=./data/23kasim/02_viraj_serit_kaybi.csv deno run --allow-net --allow-read --allow-env server.ts
deno test --allow-read telemetry_csv_test.ts      # 11 tests
```

## Repository layout

```
advanceweb/
├── docs/                                  screenshots and the two stall studies
├── mock-server/
│   ├── server.ts                          Deno replay server (REST + WebSocket)
│   ├── telemetry_csv.ts                   telemetry_node CSV loader (+ telemetry_csv_test.ts)
│   ├── data/                              converted runs (JSON) and 23kasim/ telemetry CSVs
│   └── tools/                             bag_to_json.py, stall_analysis.py, perception_stall_analysis.py
└── plugins/
    ├── autotrack-lane-panel/              lane panel (Şevval), see its README
    ├── autotrack-debug-panel/             debug panel (Meryem Betül), see its README
    ├── autotrack-summary-panel/           run summary panel (Meryem Esma, additional panel), see its README
    └── autotrack-telemetry-datasource/
        ├── src/
        │   ├── datasource.ts              queries, streaming, AI frames, error handling
        │   ├── ai/sensorHealth.ts         AI analysis (+ unit tests)
        │   ├── ai/pipelineHealth.ts       AI analysis for CSV runs (+ unit tests)
        │   ├── events.ts                  events for annotations (+ unit tests)
        │   ├── mock/telemetry.ts          synthetic signals for mock mode
        │   └── components/                ConfigEditor, QueryEditor
        ├── provisioning/                  data sources and dashboards (incl. "AutoTrack – Tüm paneller")
        └── docker-compose.yaml            Grafana (+ both panel plugins) and the two mock servers
```

## Known limitations

- The recorded run has no VESC data, so battery voltages exist only in mock mode. Future recordings will
  include `/drive` and `/sensors/core`.
- The steering axis of the joystick (axis 0) was inferred from the recording and is still being confirmed
  with the driver; it can be changed with `--steer-axis`.

## Bonus claims

| Category (from the assignment) | What we did |
|---|---|
| Datasource add | New data source plugin (Meryem Esma Eröz) |
| Datasource ops | REST data source, topic discovery, time-series conversion, real `telemetry_node` CSV runs, text fields (`state`, `reasons`, `detections`), events as Grafana annotations, error handling (unreachable server, unknown topic, dropped stream) |
| Datasource usage | Two provisioned dashboards built on the data source, including annotations and an events table |
| WebSocket | Live streaming from `/stream`, live dashboard (`liveNow`) |
| AI | Three client-side analyses, each backed by a reproducible study: sensor health (k-means thresholds, joint health timeline, overlap/lag diagnosis, 20 Oct) and perception pipeline health on real track data (k-means thresholds, overlap, 30-second rhythm found by autocorrelation, system-wide vs camera-only check, frozen-data check, 23 Nov; checked on three other days: the joint stall and a different period on 20 Oct, and no periodic stall at all in the files the car wrote itself on 16 Nov and 3 Dec, which points to the recorder), both by Meryem Esma; and a **TF.js autoencoder running in the browser** in the debug panel (Meryem Betül): ensemble of 5 models pretrained on the 23 Nov track day, "Retrain in browser" with live epoch progress, compared on held-out data with the lane panel's rule-based detection (shipped model, reproduced exactly by `scripts/evaluate-ai.ts`: 66 / 103 rule events found, 15 / 17 of its events confirmed by a rule, steering spikes the rules cannot see; held-out = an earlier part of the same track day; **on two independent days it never saw**, 3 Dec: 9 / 9 events confirmed by a rule, 20 / 44 rule events found, and 16 Nov: 21 / 21 and 62 / 122) and with the perception stalls (see [Relationship between the two AI analyses](#relationship-between-the-two-ai-analyses)) |
| Panel ops (lane panel, Şevval) | Real data from a Grafana query (data source or TestData CSV) and the dashboard's annotations as event marks, 4 options, hover tooltip, click-to-zoom on the dashboard time range and copy-scorecard-to-clipboard, responsive layout; computed in the browser: jump / lane-loss detection, autonomous-only drive scorecard (driver takeover excluded), steering response (lag and correlation), scorecard by lane-line count (0/1/2) and a sparse-data guard; details in [its README](plugins/autotrack-lane-panel/README.md#bonus-claims-şevval-boyraz) |
| Additional panel (run summary, Meryem Esma) | Clickable run summary built on the data source's Events topic: tiles, event timeline, stop reasons and detections, 5 options, click-to-zoom, responsive; details in [its README](plugins/autotrack-summary-panel/README.md#bonus-claims-meryem-esma-eröz) |
| Panel ops (debug panel, Meryem Betül) | Real data from a Grafana query (data source or TestData CSV, columns read by name): decision node state with its reason and a state-change timeline, detection rate against the 15 FPS target (NFR-02) and latency, the most confident detection per frame, alerts and course tasks; 5 options (FPS target, latency warning, show timeline / alerts / AI), hover tooltips on the timeline, retrain and model buttons, responsive layout; details in [its README](plugins/autotrack-debug-panel/README.md#bonus-claims-meryem-betül-abdulrahman) |
| Test | Data source: 23 unit tests + 5 end-to-end tests · mock server: 11 tests · lane panel: 35 unit + 2 end-to-end tests · summary panel: 12 unit tests · debug panel: 44 unit + 4 end-to-end tests (one loads TensorFlow.js in Grafana) |
| GitHub | Public repository |
| Documentation | This README, one README per plugin, `docs/data-format.md`, `docs/sensor-stall-analysis.md` and `docs/perception-stall-analysis.md` |
| YouTube | Demo video: [https://youtu.be/10tni7-pGD8](https://youtu.be/10tni7-pGD8) |
| Very big bonus | Real data from our own autonomous vehicle; the analyses found the likely root cause of a real hardware issue (system-level sensor stalls) and its rhythm on the track day, then tested the hypothesis on three other days and revised it (the periodic stall is most likely in the recorder, not the car), with concrete next steps for the vehicle team; the debug panel showed that the detector runs at about 12 FPS, below the 15 FPS target |

## Demo video

[![AutoTrack Grafana plugins demo](https://img.youtube.com/vi/10tni7-pGD8/hqdefault.jpg)](https://youtu.be/10tni7-pGD8)

Watch on YouTube: https://youtu.be/10tni7-pGD8
