# AutoTrack Lane panel

Grafana panel plugin for **AutoTrack AI**, our NVIDIA Jetson autonomous car. It shows how well the car
follows its lane: the lane offset over time with the moments where the lane measurement jumps or is lost,
a top-down view of the car in the 67.5 cm lane, speed, steering, and a drive scorecard computed in the browser.

**Developer:** Şevval Boyraz (shown in the panel footer: *Developed by Şevval Boyraz · AutoTrack AI · Fall 2026*).

![Lane panel with the 23 November track data](../../docs/lane-panel-03-dashboard.png)

## What it shows

| Part | What it means |
|---|---|
| **Lane offset** | Current offset in cm, coloured green (< 10 cm), orange (< 30 cm) or red, with "car left / right" and the number of lane lines the camera sees. "Şerit yok" when no line is seen. |
| **Speed** | Speed after the speed limiter (`speed_out`); `odom_speed_mps` is not used because the VESC reports it unreliably at low speed. |
| **Steering** | Steering command in rad and degrees with a turning wheel. The card turns orange when the command reaches the measured limits of the car (+0.31 rad left, −0.26 rad right). |
| **Offset chart** | Green band: ±10 cm. Dashed lines: lane edges (±33.75 cm). Dotted orange lines: ±30 cm, where the old lane measurement was clipped. **Red lines: jumps**, where two consecutive measurements differ by more than 10 cm (at 0.3 m/s the car cannot move that far in one frame, so this is a measurement error). **Grey areas: lane lost** for at least 0.5 s. |
| **Top-down view** | The car drawn inside the 67.5 cm lane at its offset, turned by the heading error. |
| **Event marks** | Dashboard annotations (state changes and detections from the telemetry data source) as small marks on top of the chart; hovering shows them. |
| **Drive scorecard** | The browser version of the team's `analyze_run.py`: time within ±10 cm, lane found %, mean / RMS / 95th percentile / max offset, % at the clipping limit, number of jumps and lane losses. By default it counts only the moments when the car drives itself: state `DRIVE` / `SLOW_DOWN` and the driver has not taken over with LB (`manual ≠ 1`), the same definition as the debug panel's AI comparison. Waiting and manual driving would distort the numbers. |

| **Steering response** | Correlation between the steering command and the change of the offset 0–1.5 s later. On a healthy car the car follows its steering, so the correlation is positive, and the lag with the strongest response shows how fast the car reacts. |
| **By lane lines seen** | The scorecard split by the number of lane lines the camera sees (1 or 2): share of time, mean offset, share over 20 cm, jumps. |

## Interactivity

- **Hover** over the chart: time, offset and number of lane lines at that moment.
- **Click** on the chart: zoom to ±5 s around that moment. A click near a jump or a lane loss snaps to it.
  - With the telemetry data source (real clock time) the **whole dashboard** zooms, so the other panels show
    the same moment.
  - With a recorded CSV (time since the start of the run) only this panel zooms; **Tümünü göster** resets it.
- **Karneyi kopyala** copies the scorecard (with the steering response and the lane-line table) as a Markdown
  table, ready to paste into the team's test report.
- The layout adapts to the panel size (cards wrap, the top-down view moves under the chart on narrow panels).

## Data

The panel finds every value by name, so it works with both data paths of the project:

| Value | telemetry_node column ([`docs/data-format.md`](../../docs/data-format.md)) | Label from the AutoTrack telemetry data source |
|---|---|---|
| Lane offset | `lateral_error_m` | Lateral error (+ = lane centre right) |
| Heading error | `heading_error_rad` | Heading error |
| Lane lines seen | `line_count` | Lane lines seen |
| Speed | `speed_out` (fallback `speed_cmd`) | Speed after limiter |
| Steering | `steering_cmd` (rad or degrees, detected from the values) | Steering command |
| Driving state | `state` (text) | State (0 STOP, 1 DRIVE, 2 SLOW_DOWN, 3 MANUAL) |
| Manual takeover | `manual` (0 / 1) | Manual control active |
| Time | Grafana time field, or `t_s` / `time_ms` | Grafana time field |

**Sign convention:** `lateral_error_m > 0` means the lane centre is to the right of the car, i.e. the **car is
left** of the centre. The panel draws it that way. Moments with `line_count = 0` count as "lane lost", not as
an offset of 0.

**Long time ranges:** Grafana thins out the data to the panel's *Max data points*. The car writes a row every
100 ms; when the panel receives measurements much further apart, two consecutive points are seconds apart and a
"jump" or a steering response would only show the thinning. The panel then skips both and says so. The
"AutoTrack – Tüm paneller" dashboard sets *Max data points* to 20 000 for the lane panel (30 minutes at 10 Hz).

## Options

| Option | Default | |
|---|---|---|
| İyi bölge (cm) | 10 | Width of the green band and of "within the lane" in the scorecard |
| Zıplama eşiği (cm) | 10 | A change larger than this between two measurements is marked as a jump |
| Karneyi yalnızca otonom sürüşten hesapla | on | Count only `DRIVE` / `SLOW_DOWN` moments without a manual takeover in the scorecard |
| Sapma işaretini ters çevir | off | For a data source whose positive offset means "car right" |

## Run it

On its own, with three clips of the real 23 November track day (Grafana's TestData "CSV content"):

```bash
cd plugins/autotrack-lane-panel
npm install
npm run build        # or: npm run dev (rebuilds on every change)
docker compose up -d
```

Open <http://localhost:3000> → Dashboards → **AutoTrack Lane panel (23 Kasım pist verisi)**.

Together with the data source and the debug panel, reading the same run live over the telemetry data source:
see **"All panels together"** in the [main README](../../README.md). Only one Grafana can use port 3000, so stop
this one first with `docker compose down`.

## Tests

```bash
npm run test:ci      # 35 unit tests
npm run e2e          # 2 end-to-end tests against a running Grafana (docker compose up -d first)
```

- `src/laneMetrics.test.ts` (27): unit conversion (m → cm, rad / degrees), steering limits, jump detection,
  lane-loss spans (≥ 0.5 s), masking with `line_count`, scorecard, autonomous moments (state and manual
  takeover), splitting into autonomous segments, correlation and steering response, lane-line breakdown,
  Markdown scorecard, sample interval.
- `src/components/SimplePanel.test.tsx` (8): developer name, offset and direction, autonomous-only scorecard and
  jump count, click zoom and reset, hover tooltip, lane-line table and copy button, dashboard events in the tooltip, warning on thinned-out data.
- `tests/panel.spec.ts` (2): the provisioned dashboard shows the name and the chart; click zoom works in Grafana.

The calculations are in `src/laneMetrics.ts`, separate from the React code, so they are tested without Grafana.

## What it showed on the real data

The panel was built while the team was fixing the lane detection of the car, and it shows the problems the
team's test report (WP8) describes:

- In the curve clip of 23 November (t 220–255 s) the lane measurement **jumps 16 times** by more than 10 cm in
  one frame and the lane is lost 4 times for ≥ 0.5 s; only 64 % of the time is within ±10 cm.
- In the busiest 2 minutes of autonomous driving the camera sees one lane line in some frames and none in the
  next, so the lane is found only ~40 % of the time, and the car drives about 12 cm right of the centre.

- Over the whole run (795 s of autonomous driving), the camera sees **only one lane line 45 % of the time**, and
  then the offset is much worse: **17.2 cm on average and over 20 cm 18 % of the time**, against 2.4 cm and 1 %
  with two lines. So the lane problems come mostly from the single-line case, which is where the lane detection
  has to improve.
- The car does follow its steering: the strongest response is **0.7 s after the command (r = +0.28)**, close to
  the team's measurement on 16 November (0.5 s, r = +0.30). The weak correlation means the noise of the lane
  measurement hides much of the steering's effect.

These are the two open lane problems of the car (measurement jumps and the lane node dropping its output).

## Bonus claims (Şevval Boyraz)

| Category | What the lane panel does |
|---|---|
| Panel ops | Renders real data from a Grafana query (telemetry data source or TestData CSV) and the dashboard's annotations; 4 panel options; hover tooltip, click-to-zoom (dashboard time range or panel-local) and copy-to-clipboard; responsive layout; scorecard, jump / lane-loss detection, steering response and lane-line breakdown computed in the browser |
| Datasource usage | Reads the group's telemetry data source in the "AutoTrack – Tüm paneller" dashboard |
| Test | 35 unit tests and 2 end-to-end tests |
| Documentation | This README |

## Screenshots

| | |
|---|---|
| First build: the plugin loads and shows the name | ![](../../docs/lane-panel-01-first-build.png) |
| Speed and steering from the telemetry data source | ![](../../docs/lane-panel-02-speed-steering.png) |
| 23 November track data | ![](../../docs/lane-panel-03-dashboard.png) |
| All panels together | ![](../../docs/lane-panel-04-all-panels.png) |
