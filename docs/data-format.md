# AutoTrack telemetry CSV format

> **Status: agreed by the team** (questions 1–3 answered on 5 December). This version replaced the first draft. Instead of inventing new
> column names, it adopts the columns that AutoTrack's `telemetry_node` already writes on the Jetson, as
> Esma proposed, so a run recorded on the track is read by every plugin without converting it.
> Real examples: `mock-server/data/23kasim/` (PR #4). Open questions are at the end.

## 1. File layout

- One run = one CSV file (`run_*.csv` on the Jetson), UTF-8, comma separated, first line is the header.
- **One row every 100 ms (10 Hz).** The sources are faster or about the same (lane ~15 Hz, detections
  ~11 Hz, LiDAR 10 Hz, VESC 50 Hz), so 10 Hz is enough for the dashboards.
- **An empty cell means "no data"**, never `0`. A missing LiDAR reading and a reading of 0 m are different.
- Text values (`state`, `reasons`, `detections`) contain no commas.
- Not every run has every column. A plugin ignores columns it does not know and treats a missing column
  like an empty one.

## 2. Columns written by telemetry_node

| # | Column | Unit | Source topic | Notes |
|---|---|---|---|---|
| 1 | `t_s` | s | – | Time since the start of the run |
| 2 | `state` | – | `/autotrack/state` | `STOP`, `DRIVE`, `SLOW_DOWN`, `MANUAL_OVERRIDE` |
| 3 | `reasons` | – | `/autotrack/reasons` | Why the decision node is in this state, Turkish, several separated by `;` (e.g. `engel yaklasiyor; serit kayip (0.9 sn)`) |
| 4 | `manual` | 0/1 | `/joy` | 1 while LB is held |
| 5 | `speed_cmd` | m/s | `/drive_raw` | Speed requested by the decision node |
| 6 | `steering_cmd` | rad | `/drive_raw` | **+ = left** |
| 7 | `speed_out` | m/s | `/drive` | After the speed limiter and curve slow-down. **Use this for speed charts** |
| 8 | `lateral_error_m` | m | `/lane_error` x | **+ = lane centre is to the RIGHT of the car**, i.e. the car is left of it (section 3) |
| 9 | `heading_error_rad` | rad | `/lane_error` y | |
| 10 | `line_count` | 0/1/2 | `/lane_error` z | Lane lines seen; 0 = lane lost (the lane panel counts these rows as lane loss) |
| 11 | `obstacle_m` | m | `/autotrack/obstacle` x | Nearest obstacle ahead, from the LiDAR |
| 12 | `obstacle_valid` | 0/1 | `/autotrack/obstacle` y | |
| 13 | `detections` | – | `/autotrack/detections` | `class:confidence`, several separated by **one space** (`" ".join` in telemetry_node), e.g. `light_red:0.91 sign_stop:0.88`; empty = nothing seen |
| 14 | `odom_speed_mps` | m/s | `/odom` | **Not reliable**: the VESC reports a constant 0.864 at 0.2–0.3 m/s and 0 at 0.15 m/s. Only "is the motor turning" |
| 15 | `camera_fps` | Hz | camera | Empty when the camera is not recorded |
| 16 | `lane_fps` | Hz | `/lane_error` | Messages in the last 1 s |
| 17 | `detections_fps` | Hz | `/autotrack/detections` | Messages in the last 1 s (NFR-02 target: 15) |
| 18 | `detection_latency_ms` | ms | `/autotrack/detections` | Camera frame to detection result |

Detection classes, same names and order as `configs/classes.txt` in the AutoTrack repository:
`sign_stop`, `sign_pedestrian_crossing`, `sign_speed_limit`, `light_red`, `light_yellow`, `light_green`,
`pedestrian`.

Things to know when reading a run:

- **Lane width: 67.5 cm** (centre of one tape to the centre of the other, measured on the track). Lane
  detection gives only `lateral_error_m`, `heading_error_rad` and `line_count`, no separate distances to
  the left and right boundary. When `line_count` = 2 they can be derived: left = 33.75 cm − car offset,
  right = 33.75 cm + car offset, where the car offset is `lateral_error_m` (+ = car left of the centre).
  If a separate measurement is needed, Şevval can add it to `lane_node`.

- `state = DRIVE` does not always mean the car is moving: when RB is released the car stops, but the
  decision node may stay in DRIVE and keep computing a steering angle. Use `speed_out` and `manual` too.
- Runs made from a rosbag (like `23kasim/`) use the bag's receive time; `telemetry_node` uses its own
  clock. If a node was restarted during the run there can be gaps of a few seconds.

## 3. Sign conventions

One rule for the whole format: **+ = left** (ROS REP 103).

- `steering_cmd`: + = steering to the left.
- `lateral_error_m`: `telemetry_node` describes it as "+ = lane centre is to the RIGHT of the car". That is
  the same as "+ = the car is LEFT of the lane centre", so it already follows the + = left rule.
  **No conversion is needed**, neither in the data source nor in a panel that reads the CSV directly.
  Example: `lateral_error_m = 0.05` means the lane centre is 5 cm to the right, i.e. the car is 5 cm left.
- The data source only converts units: `steering_cmd` from rad to degrees (× 180 / π, already in PR #4).

## 4. Battery (not in telemetry_node yet)

| Column | Unit | Source topic | Notes |
|---|---|---|---|
| `battery_drive_v` | V | `/sensors/core` `state.voltage_input` | 3S motor pack (11.1 V nominal), measured by the VESC at 50 Hz. Same value as "Sürüş aküsü" in the Driver Station |

The 4S Jetson pack cannot be measured: its level is only on the power box's LCD, no data reaches the Jetson.

## 5. Columns the panels could use later (proposal)

These are not written by any node today. The panels show "no `task` column" until they exist.

| Column | Type | Description |
|---|---|---|
| `task` | text | Course task the car is working on: `lane_following`, `traffic_sign`, `traffic_light`, `pedestrian`, `obstacle`, `overtaking`, `parking`, `road_works` |
| `tasks_done` | text | Finished tasks, separated by `;` |

## 6. Alerts (computed by the data source, not stored in the CSV)

The data source derives alerts from the columns and sends them to the panels as a separate frame with
`t_s`, `level` and `message`, and as Grafana annotations. State changes and detections are found the same
way, by comparing a row with the one before it.

| Alert | Rule | Level |
|---|---|---|
| Low drive battery | `battery_drive_v` < 10.5 V (3.5 V per cell) for 2 s | warning; critical below 10.2 V |
| Connection lost | live: no new row for 1 s; replay: gap in `t_s` > 0.5 s | critical |
| Lane lost | `line_count` = 0 for 0.5 s | warning |
| Detector too slow | `detections_fps` < 15 for 2 s (NFR-02) | warning |
| Sensor stall | `lidar_hz` or `camera_fps` = 0 (existing AI sensor health analysis, JSON runs only) | warning |

## 7. How the plugins read the format

- **Data source** (Esma): reads a CSV run with `mock-server/telemetry_csv.ts` (PR #4) and serves the
  numeric columns as topics, and `state`, `reasons` and `detections` as string fields with the same names
  (PR #6).
- **Lane panel** (Şevval): `speed_out`, `steering_cmd`, `lateral_error_m`, `heading_error_rad`, `line_count`.
- **Debug panel** (Meryem Betül): `state`, `reasons`, `detections`, `detections_fps`,
  `detection_latency_ms`, `camera_fps`, and `task` / `tasks_done` when they exist; for its AI part also
  `lateral_error_m`, `steering_cmd`, `heading_error_rad`, `line_count`, `speed_out` and `manual`. It reads
  the CSV directly through TestData too, and recognises the data source's field labels.

## 8. Decisions and open questions

Answered:

1. **`detections` separator: a space.** Esma checked `telemetry_node`: the objects are joined with
   `" ".join`, e.g. `light_red:0.91 sign_stop:0.88`. (An earlier message said `;`; that was a mistake.)
2. **Text fields:** the data source serves `state`, `reasons` and `detections` as string fields, next to
   `state_code` (PR #6).
3. **`lateral_error_m` needs no sign conversion** (section 3). Esma and Şevval agreed; the data source
   serves the raw value.

Still open:

4. **To ask Meryem Nur (AutoTrack decision engine):** could the decision node publish the current course
   task, so `task` and `tasks_done` can be written? Until then the debug panel cannot show task progress.
