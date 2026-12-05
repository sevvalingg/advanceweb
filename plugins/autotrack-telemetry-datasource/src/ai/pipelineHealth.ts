/**
 * AI section, part 2: perception pipeline health on real track data (telemetry_node CSV runs).
 * Runs entirely in the browser on the topics the plugin receives from the AutoTrack server.
 *
 * The sensor-health analysis (sensorHealth.ts) needs the LiDAR rate, which the CSV runs do not have.
 * The CSV runs do have the output rates of the two camera consumers: the lane detector (lane_fps) and
 * the object detector (detections_fps). This module asks four questions of them:
 *
 * 1. When does each detector stall? The threshold is learned per detector with 1-D k-means (k = 2),
 *    reusing learnRateClusters from the sensor-health module.
 * 2. Do they stall together (shared camera pipeline) or separately (one detector)? Jaccard overlap.
 * 3. Is there a rhythm? Autocorrelation of the per-second stall signal finds a repeat period and the
 *    spacing of stalls inside a burst. A steady rhythm that is the same whether the car moves or stands
 *    points to a periodic system task rather than to the driving.
 * 4. Is it the camera or the whole system? If the LiDAR obstacle distance freezes in the same seconds,
 *    the stall is system-wide (as in the 20 October sensor study), not a camera problem.
 * 5. Does it matter for driving? During a stall the lane error stops changing. Seconds in which the car
 *    kept moving in DRIVE are seconds in which it may have steered on stale data.
 *
 * The study behind it is in docs/perception-stall-analysis.md.
 */

import { RateClusters, learnRateClusters } from './sensorHealth';

export type Sample = [number, number | string];

export enum PipelineState {
  Healthy = 0,
  LaneStalled = 1,
  DetectorStalled = 2,
  BothStalled = 3,
}

export interface Periodicity {
  /** Seconds between repeats. */
  lag: number;
  /** Autocorrelation of the stall signal at that lag (-1..1). */
  strength: number;
}

export interface PipelineInput {
  laneFps: Sample[];
  detectionsFps: Sample[];
  /** Optional: used for the "frozen lane data" check. */
  lateralError?: Sample[];
  /** Optional: speed after the limiter, to tell moving from standing seconds. */
  speed?: Sample[];
  /** Optional: decision node state, to count seconds driven in DRIVE during stalls. */
  state?: Sample[];
  /** Optional: LiDAR obstacle distance, to tell a camera-only stall from a system-wide one. */
  obstacle?: Sample[];
}

export interface PipelineAnalysis {
  /** [second start in ms, PipelineState] */
  states: Array<[number, number]>;
  seconds: number;
  lane: RateClusters;
  detector: RateClusters;
  stalledSeconds: { lane: number; detector: number; both: number; either: number };
  /** Jaccard index of the stalled seconds of both detectors (0..1). */
  overlap: number;
  /** Repeat period of stalls (10 s or more), if the rhythm is clear enough. */
  period?: Periodicity;
  /** Spacing of stalls inside one burst (2 to 9 s), if clear enough. */
  burstSpacing?: Periodicity;
  /** Share of moving / standing seconds that have a stall; undefined without speed data. */
  stallRateMoving?: number;
  stallRateStanding?: number;
  /** Share of lane-error samples equal to the previous one, inside and outside stalled seconds. */
  frozenDuringStalls?: number;
  frozenNormally?: number;
  /** The same shares for the LiDAR obstacle distance. */
  obstacleFrozenDuringStalls?: number;
  obstacleFrozenNormally?: number;
  /** True when the LiDAR data freezes in the stalled seconds too. */
  systemWide: boolean;
  /** Stalled seconds in which the car was moving in DRIVE. */
  blindDriveSeconds: number;
  diagnosis: string;
  severity: 'info' | 'warning';
}

const MOVING_SPEED = 0.05; // m/s
const MIN_PERIODICITY = 0.2;
const MIN_REPEATS = 3;
const SHARED_OVERLAP = 0.8;
/** LiDAR data counts as frozen with the camera when its frozen share rises by at least this much. */
const SYSTEM_WIDE_RISE = 0.15;

function toNumber(value: number | string | undefined): number | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function secondOf(t: number): number {
  return Math.floor(t / 1000) * 1000;
}

/** Mean of the numeric samples in each whole second. */
export function perSecondMean(samples: Sample[]): Map<number, number> {
  const sums = new Map<number, { sum: number; n: number }>();
  for (const [t, value] of samples) {
    const v = toNumber(value);
    if (v === undefined) {
      continue;
    }
    const s = secondOf(t);
    const acc = sums.get(s) ?? { sum: 0, n: 0 };
    acc.sum += v;
    acc.n += 1;
    sums.set(s, acc);
  }
  return new Map([...sums].map(([s, { sum, n }]) => [s, sum / n]));
}

/** Pearson autocorrelation of a 0/1 series at one lag. */
export function autocorrelation(series: number[], lag: number): number {
  const n = series.length - lag;
  if (n < 2) {
    return 0;
  }
  const a = series.slice(0, n);
  const b = series.slice(lag);
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const ma = mean(a);
  const mb = mean(b);
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

/** Strongest autocorrelation between minLag and maxLag, if it is clear and repeats often enough. */
export function findPeriod(series: number[], minLag: number, maxLag: number): Periodicity | undefined {
  let best: Periodicity | undefined;
  const upper = Math.min(maxLag, Math.floor(series.length / MIN_REPEATS));
  for (let lag = minLag; lag <= upper; lag++) {
    const strength = autocorrelation(series, lag);
    if (strength >= MIN_PERIODICITY && (!best || strength > best.strength)) {
      best = { lag, strength };
    }
  }
  return best;
}

function toState(lane: boolean, detector: boolean): PipelineState {
  if (lane && detector) {
    return PipelineState.BothStalled;
  }
  if (lane) {
    return PipelineState.LaneStalled;
  }
  return detector ? PipelineState.DetectorStalled : PipelineState.Healthy;
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}

function diagnose(
  a: Omit<PipelineAnalysis, 'diagnosis' | 'severity'>
): Pick<PipelineAnalysis, 'diagnosis' | 'severity'> {
  const { stalledSeconds: s, seconds } = a;
  if (s.either === 0) {
    return { diagnosis: `No perception stalls in the last ${seconds} s.`, severity: 'info' };
  }
  const parts: string[] = [];
  if (a.overlap >= SHARED_OVERLAP) {
    parts.push(
      `Lane and object detectors stall together (${pct(a.overlap)} overlap, ${s.both} of ${seconds} s): ` +
        `the cause is upstream of both detectors, not one detector.`
    );
  } else {
    const worse = s.lane >= s.detector ? 'lane detector' : 'object detector';
    parts.push(
      `Detector stalls are mostly separate (${pct(a.overlap)} overlap); the ${worse} stalls most ` +
        `(${Math.max(s.lane, s.detector)} s).`
    );
  }
  if (a.period) {
    const burst = a.burstSpacing ? `, in bursts ${a.burstSpacing.lag} s apart` : '';
    parts.push(
      `Stalls repeat about every ${a.period.lag} s${burst} (autocorrelation ${a.period.strength.toFixed(2)}).`
    );
  }
  if (a.stallRateMoving !== undefined && a.stallRateStanding !== undefined) {
    const ratio = a.stallRateStanding > 0 ? a.stallRateMoving / a.stallRateStanding : Infinity;
    if (ratio >= 0.5 && ratio <= 2) {
      parts.push(
        `They are as frequent when standing (${pct(a.stallRateStanding)} of seconds) as when moving ` +
          `(${pct(a.stallRateMoving)})${a.period ? ': a periodic system task is more likely than the driving' : ''}.`
      );
    } else {
      const more = ratio > 2 ? 'moving' : 'standing';
      parts.push(
        `They are more frequent when ${more} (moving ${pct(a.stallRateMoving)}, standing ${pct(a.stallRateStanding)}).`
      );
    }
  }
  if (a.frozenDuringStalls !== undefined && a.frozenNormally !== undefined && a.frozenDuringStalls > a.frozenNormally) {
    let text = `In stalled seconds the lane error stays frozen (${pct(a.frozenDuringStalls)} of samples vs ${pct(a.frozenNormally)} normally)`;
    if (a.systemWide && a.obstacleFrozenDuringStalls !== undefined && a.obstacleFrozenNormally !== undefined) {
      text +=
        `, and so does the LiDAR obstacle distance (${pct(a.obstacleFrozenDuringStalls)} vs ${pct(a.obstacleFrozenNormally)}): ` +
        `the stall is system-wide (camera and LiDAR), not a camera problem`;
    }
    parts.push(text + '.');
  }
  if (a.blindDriveSeconds > 0) {
    parts.push(
      `The car was moving in DRIVE during ${a.blindDriveSeconds} stalled seconds; if the stall happens on the car ` +
        `and not only in the recording, it steered on stale data then.`
    );
  }
  return { diagnosis: parts.join(' '), severity: 'warning' };
}

/** Last non-empty text of each second. */
function perSecondLast(samples: Sample[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const [t, value] of [...samples].sort((x, y) => x[0] - y[0])) {
    const text = String(value).trim();
    if (text !== '') {
      out.set(secondOf(t), text);
    }
  }
  return out;
}

/** Share of lane-error samples equal to the previous one, split by stalled / normal second. */
function frozenShares(lateral: Sample[], stalled: Set<number>): { during?: number; normally?: number } {
  const counts = { during: [0, 0], normally: [0, 0] }; // [frozen, total]
  let previous: number | undefined;
  for (const [t, value] of [...lateral].sort((x, y) => x[0] - y[0])) {
    const v = toNumber(value);
    if (v === undefined) {
      previous = undefined;
      continue;
    }
    if (previous !== undefined) {
      const bucket = stalled.has(secondOf(t)) ? counts.during : counts.normally;
      bucket[0] += v === previous ? 1 : 0;
      bucket[1] += 1;
    }
    previous = v;
  }
  const share = ([frozen, total]: number[]) => (total > 0 ? frozen / total : undefined);
  return { during: share(counts.during), normally: share(counts.normally) };
}

export function analyzePipelineHealth(input: PipelineInput): PipelineAnalysis {
  const lane = perSecondMean(input.laneFps);
  const detector = perSecondMean(input.detectionsFps);
  const seconds = [...lane.keys()].filter((s) => detector.has(s)).sort((a, b) => a - b);

  const laneClusters = learnRateClusters(seconds.map((s) => lane.get(s) ?? 0));
  const detectorClusters = learnRateClusters(seconds.map((s) => detector.get(s) ?? 0));
  const laneStalled = seconds.map((s) => (lane.get(s) ?? 0) <= laneClusters.threshold);
  const detectorStalled = seconds.map((s) => (detector.get(s) ?? 0) <= detectorClusters.threshold);
  const eitherStalled = seconds.map((_, i) => laneStalled[i] || detectorStalled[i]);

  const both = laneStalled.filter((x, i) => x && detectorStalled[i]).length;
  const either = eitherStalled.filter(Boolean).length;
  const stalledSet = new Set(seconds.filter((_, i) => eitherStalled[i]));

  const signal = eitherStalled.map((x) => (x ? 1 : 0));
  const period = either > 0 ? findPeriod(signal, 10, 120) : undefined;
  const burstSpacing = either > 0 ? findPeriod(signal, 2, 9) : undefined;

  let stallRateMoving: number | undefined;
  let stallRateStanding: number | undefined;
  if (input.speed?.length) {
    const speed = perSecondMean(input.speed);
    const moving = seconds.filter((s) => (speed.get(s) ?? 0) > MOVING_SPEED);
    const standing = seconds.filter((s) => (speed.get(s) ?? 0) <= MOVING_SPEED);
    const rate = (xs: number[]) => (xs.length > 0 ? xs.filter((s) => stalledSet.has(s)).length / xs.length : undefined);
    stallRateMoving = rate(moving);
    stallRateStanding = rate(standing);
  }

  const frozen = input.lateralError?.length ? frozenShares(input.lateralError, stalledSet) : {};
  const obstacleFrozen = input.obstacle?.length ? frozenShares(input.obstacle, stalledSet) : {};
  const systemWide =
    obstacleFrozen.during !== undefined &&
    obstacleFrozen.normally !== undefined &&
    obstacleFrozen.during - obstacleFrozen.normally >= SYSTEM_WIDE_RISE;

  let blindDriveSeconds = 0;
  if (input.state?.length && input.speed?.length) {
    const state = perSecondLast(input.state);
    const speed = perSecondMean(input.speed);
    blindDriveSeconds = [...stalledSet].filter(
      (s) => state.get(s) === 'DRIVE' && (speed.get(s) ?? 0) > MOVING_SPEED
    ).length;
  }

  const analysis = {
    states: seconds.map((s, i) => [s, toState(laneStalled[i], detectorStalled[i])] as [number, number]),
    seconds: seconds.length,
    lane: laneClusters,
    detector: detectorClusters,
    stalledSeconds: {
      lane: laneStalled.filter(Boolean).length,
      detector: detectorStalled.filter(Boolean).length,
      both,
      either,
    },
    overlap: either > 0 ? both / either : 0,
    period,
    burstSpacing,
    stallRateMoving,
    stallRateStanding,
    frozenDuringStalls: frozen.during,
    frozenNormally: frozen.normally,
    obstacleFrozenDuringStalls: obstacleFrozen.during,
    obstacleFrozenNormally: obstacleFrozen.normally,
    systemWide,
    blindDriveSeconds,
  };
  return { ...analysis, ...diagnose(analysis) };
}
