// Autoencoder anomaly detection: everything except the neural network itself.
// Pure TypeScript with no runtime imports, so the same code runs in the panel and in
// scripts/train-ai.ts (Node strips the types). Only `import type` is allowed in this file.

/** One time step (100 ms) of the run, with the signals the autoencoder looks at. */
export interface AiRow {
  t: number; // ms
  /** Lateral error in metres; null when no lane line is seen (line_count = 0) or the cell is empty. */
  lateral: number | null;
  steering: number | null; // rad, + = left
  heading: number | null; // rad
  lineCount: number | null; // 0, 1 or 2
  speed: number | null; // speed_out, m/s
  /** True when the decision node drives (DRIVE or SLOW_DOWN) and the driver does not hold LB. */
  autonomous: boolean;
  reasons: string | null;
}

/** A run of consecutive autonomous rows: indexes into the row array, inclusive. */
export interface Segment {
  start: number;
  end: number;
}

export interface AiWindow {
  /** Index of the last row of the window. */
  end: number;
  t: number;
  features: number[];
}

export const WINDOW = 10; // rows = 1 s at 10 Hz
export const FEATURES = ['lateral', 'steering', 'steering change', 'heading', 'line count', 'speed'] as const;
export const N_FEATURES = FEATURES.length;
/** Rows further apart than this start a new segment (a missing row or a manual takeover). */
export const MAX_GAP_MS = 150;

const clip = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * The feature vector of one row, every value scaled to roughly [-1, 1]:
 * lateral error / 30 cm (the lane measurement is clipped at 30 cm), steering / 0.34 rad (the steering limit),
 * steering change since the previous row / 0.1 rad, heading error / 0.3 rad, line count / 2, speed / 0.5 m/s.
 *
 * The change of the lateral error between two rows is deliberately NOT a feature: that is exactly what
 * the lane panel's jump rule measures, and the comparison with that rule would not be fair.
 */
export function rowFeatures(row: AiRow, previous: AiRow | undefined): number[] {
  const lateral = row.lateral === null ? 0 : clip((row.lateral * 100) / 30, -1, 1);
  const steering = row.steering ?? 0;
  const steeringChange = previous ? clip((steering - (previous.steering ?? 0)) / 0.1, -3, 3) : 0;
  return [
    lateral,
    steering / 0.34,
    steeringChange,
    clip((row.heading ?? 0) / 0.3, -2, 2),
    (row.lineCount ?? 0) / 2,
    (row.speed ?? 0) / 0.5,
  ];
}

export function autonomousSegments(rows: AiRow[]): Segment[] {
  const segments: Segment[] = [];
  let current: Segment | null = null;
  rows.forEach((row, i) => {
    if (!row.autonomous) {
      current = null;
      return;
    }
    if (current && row.t - rows[current.end].t <= MAX_GAP_MS) {
      current.end = i;
    } else {
      current = { start: i, end: i };
      segments.push(current);
    }
  });
  return segments;
}

/** Sliding windows of WINDOW rows inside each autonomous segment, one per row (stride 1). */
export function makeWindows(rows: AiRow[], segments: Segment[] = autonomousSegments(rows)): AiWindow[] {
  const windows: AiWindow[] = [];
  for (const segment of segments) {
    const features = rows.map(() => [] as number[]);
    for (let i = segment.start; i <= segment.end; i++) {
      features[i] = rowFeatures(rows[i], i > segment.start ? rows[i - 1] : undefined);
    }
    for (let end = segment.start + WINDOW - 1; end <= segment.end; end++) {
      windows.push({ end, t: rows[end].t, features: features.slice(end - WINDOW + 1, end + 1).flat() });
    }
  }
  return windows;
}

/** Threshold = this quantile of the reconstruction errors on the training windows (1 % flagged there). */
export const THRESHOLD_QUANTILE = 0.99;

export function quantile(values: number[], q: number): number {
  if (values.length === 0) {
    return NaN;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(q * (sorted.length - 1))];
}

/**
 * Combines several autoencoders: each window's error is divided by that model's threshold, and the ratios
 * are averaged. A window is unusual when the average is above 1. Averaging over models trained from
 * different random starts removes most of the differences between single models.
 */
export function ensembleRatios(scores: Array<ArrayLike<number>>, thresholds: number[]): Float32Array {
  const n = scores[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    scores.forEach((s, m) => (sum += s[i] / thresholds[m]));
    out[i] = sum / scores.length;
  }
  return out;
}

export interface TimeSpan {
  t0: number;
  t1: number;
}

export interface AiEvent extends TimeSpan {
  peak: number;
  peakT: number;
}

/** Flagged windows that touch or are less than this far apart become one event. */
export const MERGE_GAP_MS = 500;

/** Windows whose error is above the threshold, merged into events. A window covers its 10 rows. */
export function anomalyEvents(windows: AiWindow[], scores: ArrayLike<number>, threshold: number): AiEvent[] {
  const events: AiEvent[] = [];
  windows.forEach((w, i) => {
    const score = scores[i];
    if (!(score > threshold)) {
      return;
    }
    const t0 = w.t - (WINDOW - 1) * 100;
    const last = events[events.length - 1];
    if (last && t0 <= last.t1 + MERGE_GAP_MS) {
      last.t1 = Math.max(last.t1, w.t);
      if (score > last.peak) {
        last.peak = score;
        last.peakT = w.t;
      }
    } else {
      events.push({ t0, t1: w.t, peak: score, peakT: w.t });
    }
  });
  return events;
}

// ---------------------------------------------------------------------------------------------------
// The lane panel's rules (plugins/autotrack-lane-panel/src/laneMetrics.ts, by Şevval Boyraz), applied to
// the same autonomous segments: a jump is a change of more than 10 cm between two lane measurements in a
// row, a lane loss is a stretch of at least 500 ms without a lane measurement.

export const JUMP_CM = 10;
export const LANE_LOSS_MS = 500;

export interface RuleEvent extends TimeSpan {
  kind: 'jump' | 'lane loss';
}

export function ruleEvents(rows: AiRow[], segments: Segment[] = autonomousSegments(rows)): RuleEvent[] {
  const events: RuleEvent[] = [];
  for (const { start, end } of segments) {
    let previous: number | null = null;
    let lossStart: number | null = null;
    for (let i = start; i <= end; i++) {
      const row = rows[i];
      const cm = row.lateral === null ? null : row.lateral * 100;
      if (cm === null) {
        lossStart ??= row.t;
        previous = null; // the first measurement after a loss is not a jump
        continue;
      }
      if (lossStart !== null) {
        if (row.t - lossStart >= LANE_LOSS_MS) {
          events.push({ kind: 'lane loss', t0: lossStart, t1: row.t });
        }
        lossStart = null;
      }
      if (previous !== null && Math.abs(cm - previous) > JUMP_CM) {
        events.push({ kind: 'jump', t0: row.t, t1: row.t });
      }
      previous = cm;
    }
    if (lossStart !== null && rows[end].t - lossStart >= LANE_LOSS_MS) {
      events.push({ kind: 'lane loss', t0: lossStart, t1: rows[end].t });
    }
  }
  return events;
}

/** Two events count as the same moment when they overlap or are less than this far apart. */
export const MATCH_MS = 500;
export const overlaps = (a: TimeSpan, b: TimeSpan, pad = MATCH_MS) => a.t0 <= b.t1 + pad && b.t0 <= a.t1 + pad;

export interface Comparison {
  aiEvents: number;
  ruleEvents: number;
  /** Rule events that fall inside (or next to) an autoencoder event. */
  rulesFound: number;
  /** Autoencoder events with at least one rule event. */
  aiWithRule: number;
  /** Autoencoder events without any rule event: things only the autoencoder noticed. */
  aiOnly: AiEvent[];
}

export function compare(ai: AiEvent[], rules: RuleEvent[]): Comparison {
  const aiOnly = ai.filter((a) => !rules.some((r) => overlaps(a, r)));
  return {
    aiEvents: ai.length,
    ruleEvents: rules.length,
    rulesFound: rules.filter((r) => ai.some((a) => overlaps(a, r))).length,
    aiWithRule: ai.length - aiOnly.length,
    aiOnly,
  };
}

/** What the car was doing during an event, read from the rows it covers. */
export interface EventDetail {
  steeringMin: number | null;
  steeringMax: number | null;
  lateralMinCm: number | null;
  lateralMaxCm: number | null;
  /** Rows with steering at the measured limit (≥ 0.30 or ≤ -0.25 rad). */
  steeringAtLimit: number;
  rows: number;
  reasons: string[];
  rules: Array<RuleEvent['kind']>;
}

export function describeEvent(event: TimeSpan, rows: AiRow[], rules: RuleEvent[]): EventDetail {
  const inside = rows.filter((r) => r.t >= event.t0 && r.t <= event.t1);
  const steering = inside.map((r) => r.steering).filter((v): v is number => v !== null);
  const lateral = inside
    .map((r) => r.lateral)
    .filter((v): v is number => v !== null)
    .map((v) => v * 100);
  const min = (v: number[]) => (v.length ? Math.min(...v) : null);
  const max = (v: number[]) => (v.length ? Math.max(...v) : null);
  return {
    steeringMin: min(steering),
    steeringMax: max(steering),
    lateralMinCm: min(lateral),
    lateralMaxCm: max(lateral),
    steeringAtLimit: steering.filter((s) => s >= 0.3 || s <= -0.25).length,
    rows: inside.length,
    reasons: [...new Set(inside.flatMap((r) => splitReasons(r.reasons)))],
    rules: rules.filter((r) => overlaps(event, r)).map((r) => r.kind),
  };
}

/** `engel yaklasiyor; serit kayip (0.9 sn)` → ['engel yaklasiyor', 'serit kayip']: durations removed. */
export function splitReasons(text: string | null): string[] {
  return (text ?? '')
    .split(';')
    .map((part) => part.replace(/\(.*?\)/g, '').trim())
    .filter(Boolean);
}

export interface StruggleRow {
  reason: string;
  events: number;
  /** Seconds of autonomous driving with this reason, to put the event count in proportion. */
  seconds: number;
  perMinute: number;
}

/**
 * Where the car struggles: autoencoder events counted by the decision node's reason at the event's peak,
 * next to how long the car drove with that reason. The decision node does not report course tasks yet,
 * so its reasons ("yol acik", "engel yaklasiyor", "serit kayip", ...) are the closest thing to a task.
 */
export function struggleByReason(events: AiEvent[], rows: AiRow[], segments: Segment[]): StruggleRow[] {
  const seconds = new Map<string, number>();
  for (const { start, end } of segments) {
    for (let i = start; i <= end; i++) {
      for (const reason of splitReasons(rows[i].reasons)
        .slice(0, 1)
        .concat(rows[i].reasons ? [] : ['(none)'])) {
        seconds.set(reason, (seconds.get(reason) ?? 0) + 0.1);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const event of events) {
    const row = rows.find((r) => r.t === event.peakT);
    const reason = splitReasons(row?.reasons ?? null)[0] ?? '(none)';
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...seconds.entries()]
    .map(([reason, s]) => {
      const n = counts.get(reason) ?? 0;
      return { reason, events: n, seconds: Math.round(s), perMinute: s > 0 ? (n / s) * 60 : 0 };
    })
    .filter((r) => r.seconds >= 5 || r.events > 0)
    .sort((a, b) => b.perMinute - a.perMinute || b.events - a.events);
}
