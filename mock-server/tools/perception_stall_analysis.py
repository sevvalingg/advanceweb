"""Perception pipeline stall study on a telemetry_node CSV run (docs/perception-stall-analysis.md).

Usage:  python tools/perception_stall_analysis.py data/23kasim/00_tam_kayit_23kasim.csv
        python tools/perception_stall_analysis.py data/run_2026-10-20_1735.json   (second day, section 5)

A JSON run from bag_to_json.py has no detector rates, but it has the per-second LiDAR scan rate and
camera frame rate. For it the same stall method runs on those two rates (overlap and rhythm only).

Standard library only. Uses the same method as the plugin (src/ai/pipelineHealth.ts): per-second mean
rates, a stall threshold learned with 1-D k-means (k = 2), Jaccard overlap, autocorrelation of the stall
signal, and the share of frozen lane-error samples inside and outside stalled seconds.
"""

import csv
import json
import math
import sys
from collections import defaultdict

MOVING_SPEED = 0.05


def kmeans_threshold(rates, iterations=50, min_separation=0.25):
    low, high = min(rates), max(rates)
    for _ in range(iterations):
        if low >= high:
            break
        boundary = (low + high) / 2
        lows = [r for r in rates if r <= boundary]
        highs = [r for r in rates if r > boundary]
        new_low, new_high = sum(lows) / len(lows), sum(highs) / len(highs)
        if (new_low, new_high) == (low, high):
            break
        low, high = new_low, new_high
    return (low + high) / 2 if high > 0 and low <= min_separation * high else -math.inf


def autocorrelation(x, lag):
    a, b = x[:-lag], x[lag:]
    ma, mb = sum(a) / len(a), sum(b) / len(b)
    cov = sum((p - ma) * (q - mb) for p, q in zip(a, b))
    va = sum((p - ma) ** 2 for p in a)
    vb = sum((q - mb) ** 2 for q in b)
    return cov / math.sqrt(va * vb) if va and vb else 0.0


def number(cell):
    try:
        return float(cell) if cell.strip() != "" else None
    except ValueError:
        return None


def main(path):
    # Files copied off the Jetson while telemetry_node was still writing can end in NUL bytes; skip those rows.
    text = open(path, encoding="utf-8", errors="replace").read().replace("\x00", "")
    rows = [r for r in csv.DictReader(text.splitlines()) if number(r.get("t_s") or "") is not None]
    per_sec = defaultdict(lambda: defaultdict(list))
    for r in rows:
        s = int(float(r["t_s"]))
        for col in ("lane_fps", "detections_fps", "speed_out"):
            v = number(r[col])
            if v is not None:
                per_sec[s][col].append(v)
        if r["state"].strip():
            per_sec[s]["state"] = r["state"].strip()

    secs = sorted(s for s in per_sec if per_sec[s]["lane_fps"] and per_sec[s]["detections_fps"])
    mean = lambda xs: sum(xs) / len(xs)
    lane = [mean(per_sec[s]["lane_fps"]) for s in secs]
    det = [mean(per_sec[s]["detections_fps"]) for s in secs]
    t_lane, t_det = kmeans_threshold(lane), kmeans_threshold(det)
    lane_st = [v <= t_lane for v in lane]
    det_st = [v <= t_det for v in det]
    either = [a or b for a, b in zip(lane_st, det_st)]
    both = sum(a and b for a, b in zip(lane_st, det_st))
    stalled = {s for s, e in zip(secs, either) if e}

    print(f"Seconds: {len(secs)}")
    print(f"Learned thresholds: lane {t_lane:.1f} FPS, detector {t_det:.1f} FPS")
    print(f"Stalled seconds: lane {sum(lane_st)}, detector {sum(det_st)}, both {both}, either {sum(either)}")
    if sum(either) == 0:
        print("No stalls: k-means found no separate low-rate cluster (both detectors ran steadily).")
        return
    print(f"Jaccard overlap: {both / sum(either):.2f}")

    signal = [1 if e else 0 for e in either]
    acs = {lag: autocorrelation(signal, lag) for lag in range(2, 121)}
    print("Strongest autocorrelation lags:", ", ".join(f"{k} s: {v:.2f}" for k, v in sorted(acs.items(), key=lambda kv: -kv[1])[:6]))

    starts = [s for i, s in enumerate(secs) if either[i] and (i == 0 or not either[i - 1])]
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    print("Most common gaps between stall starts (s):", sorted({g: gaps.count(g) for g in gaps}.items(), key=lambda kv: -kv[1])[:6])

    speed = {s: mean(per_sec[s]["speed_out"]) for s in secs if per_sec[s]["speed_out"]}
    moving = [s for s in secs if speed.get(s, 0) > MOVING_SPEED]
    standing = [s for s in secs if speed.get(s, 0) <= MOVING_SPEED]
    rate = lambda xs: sum(s in stalled for s in xs) / len(xs) if xs else 0.0
    print(f"Stall rate: moving {rate(moving):.1%} of {len(moving)} s, standing {rate(standing):.1%} of {len(standing)} s")

    if "heading_error_rad" not in rows[0]:
        pass  # older telemetry_node files (16 Nov) have no heading column; nothing below needs it
    frozen = {True: [0, 0], False: [0, 0]}
    prev = None
    for r in rows:
        v = number(r["lateral_error_m"])
        if v is None:
            prev = None
            continue
        if prev is not None:
            bucket = frozen[int(float(r["t_s"])) in stalled]
            bucket[0] += v == prev
            bucket[1] += 1
        prev = v
    share = lambda b: f"{b[0] / b[1]:.1%}" if b[1] else "n/a"
    print(f"Lane error frozen: {share(frozen[True])} of samples in stalled seconds, {share(frozen[False])} otherwise")

    blind = sum(1 for s in stalled if per_sec[s].get("state") == "DRIVE" and speed.get(s, 0) > MOVING_SPEED)
    print(f"Stalled seconds moving in DRIVE (driving on stale lane data): {blind}")

    lost_starts = []
    was = False
    for r in rows:
        now = "serit kayip" in r["reasons"]
        if now and not was:
            lost_starts.append(int(float(r["t_s"])))
        was = now
    near = sum(any(s - d in stalled for d in range(0, 3)) for s in lost_starts)
    print(f"'serit kayip' episodes: {len(lost_starts)}, of which {near} start within 2 s after a stall")


def rhythm_report(rates_a, rates_b, name_a, name_b):
    """Thresholds, overlap and rhythm for two per-second rate series."""
    t_a, t_b = kmeans_threshold(rates_a), kmeans_threshold(rates_b)
    st_a = [v <= t_a for v in rates_a]
    st_b = [v <= t_b for v in rates_b]
    either = [a or b for a, b in zip(st_a, st_b)]
    both = sum(a and b for a, b in zip(st_a, st_b))
    print(f"Seconds: {len(either)}")
    print(f"Learned thresholds: {name_a} {t_a:.1f}, {name_b} {t_b:.1f}")
    print(f"Stalled seconds: {name_a} {sum(st_a)}, {name_b} {sum(st_b)}, both {both}, either {sum(either)} "
          f"({sum(either) / len(either):.0%} of the run)")
    print(f"Jaccard overlap: {both / sum(either):.2f}")
    signal = [1 if e else 0 for e in either]
    max_lag = min(120, len(signal) // 3)  # at least three repeats, as in the plugin
    acs = {lag: autocorrelation(signal, lag) for lag in range(2, max_lag + 1)}
    print("Strongest autocorrelation lags:", ", ".join(f"{k} s: {v:.2f}" for k, v in sorted(acs.items(), key=lambda kv: -kv[1])[:6]))
    starts = [i for i, e in enumerate(either) if e and (i == 0 or not either[i - 1])]
    lengths = []
    for i in starts:
        n = 0
        while i + n < len(either) and either[i + n]:
            n += 1
        lengths.append(n)
    gaps = [b - a for a, b in zip(starts, starts[1:])]
    print(f"Stall episodes: {len(starts)}, lengths (s): {lengths}, gaps between starts (s): {gaps}")


def main_json(path):
    series = json.load(open(path, encoding="utf-8"))["series"]
    lidar = [v for _, v in series["lidar_hz"]]
    camera = [v for _, v in series["camera_fps"]]
    rhythm_report(lidar, camera, "LiDAR Hz", "camera FPS")


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else "data/23kasim/00_tam_kayit_23kasim.csv"
    main_json(path) if path.endswith(".json") else main(path)
