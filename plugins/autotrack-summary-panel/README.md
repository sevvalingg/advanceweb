# AutoTrack run summary panel

Developed by **Meryem Esma Eröz** · AutoTrack AI · SEN0415 Advanced Web Programming, Fall 2026

A Grafana panel that summarises a run of our autonomous vehicle from the **Events** topic of the
[AutoTrack telemetry data source](../autotrack-telemetry-datasource): how often the decision node changed
state, how often and why the car stopped, how long it lost the lane, and which objects it detected. Every
event sits on a clickable timeline.

This is the group's additional panel; the required plugin of its developer is the data source.

## What it shows

| Part | Content |
|---|---|
| Tiles | State changes, stops (changes into `STOP`), lane losses with their total duration, detected objects |
| Timeline | One row per kind: state changes and detections as dots, lane losses as bars, placed on the dashboard's time range. Hover shows the time, title and reason |
| Latest events | The newest events with time, title and reason |
| Why did it stop? | Stop reasons as written on the car (`dur levhasi`, `engel cok yakin`, …), most frequent first |
| Most detected | Detected object classes, most frequent first |

**Interaction.** Clicking an event (dot, bar or list row) zooms the dashboard to it: the selected number of
seconds before and after. **Responsive.** On narrow panels the tiles wrap into two columns and the side lists
are hidden.

## Options

| Option | Default | Effect |
|---|---|---|
| Show state changes / lane losses / detections | on | Filters the event kinds in every part of the panel |
| Number of listed events | 8 | Length of the latest events list (0 hides it) |
| Zoom (s) | 10 | Seconds shown before and after an event when it is clicked |

## Data

Query the AutoTrack telemetry data source with the **Events** topic (server mode, a `telemetry_node` CSV run
such as the 23 November server on port 8081). The panel reads the fields `time`, `timeEnd`, `title`, `text`
and `tags`, the same frame Grafana uses for annotations. Without such a frame it says which topic to query.

## Build and run

```bash
npm install
npm run build
```

The data source's Grafana loads this panel next to the others and shows it on the **AutoTrack – Tüm paneller**
dashboard (see the main README). Build this panel first; a panel whose `dist` folder is missing is not loaded.

## Tests

```bash
npm run test:ci
```

12 unit tests: reading the events frame (order, point vs range events, tags as text, missing frame), the summary
(counts, stops, stop reasons including stops without a reason, lane-loss time, detected classes), the time
scale, and the panel (developer name, tiles and lists, click to zoom, option filters, narrow layout, empty
data).

## Bonus claims (Meryem Esma Eröz)

| Category | What |
|---|---|
| Additional panel | This panel, in addition to the data source plugin |
| Panel ops | Real data from a Grafana query (Events topic), 5 options, hover and click-to-zoom on the dashboard time range, responsive layout, stop-reason and detection rankings computed in the browser |
| Test | 12 unit tests |
