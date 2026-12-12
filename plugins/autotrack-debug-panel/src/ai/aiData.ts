import { DataFrame } from '@grafana/data';
import { Sample, readByNames, unitByNames } from '../data/readFrames';
import { AiRow } from './core';

function readNumbers(series: DataFrame[], names: readonly string[]): Array<Sample<number>> | undefined {
  return readByNames(series, names)?.map(({ t, v }) => {
    const n = typeof v === 'number' ? v : v === null ? NaN : Number(v);
    return { t, v: Number.isFinite(n) ? n : null };
  });
}

function readStrings(series: DataFrame[], names: readonly string[]): Array<Sample<string>> | undefined {
  return readByNames(series, names)?.map(({ t, v }) => ({ t, v: v === null ? null : String(v) }));
}

/**
 * Names of each signal the autoencoder needs: the telemetry_node column, and the label the AutoTrack
 * telemetry data source gives the same topic (mock-server/server.ts), so the AI part works both with a
 * CSV through TestData and with the data source (which already serves all of these as numbers).
 */
export const AI_SIGNALS = {
  lateral: ['lateral_error_m', 'Lateral error (+ = lane centre right)'],
  steering: ['steering_cmd', 'Steering command'],
  heading: ['heading_error_rad', 'Heading error'],
  lineCount: ['line_count', 'Lane lines seen'],
  speed: ['speed_out', 'Speed after limiter'],
  manual: ['manual', 'manual_active', 'Manual control active'],
  state: ['state'],
  stateCode: ['state_code', 'State (0 STOP, 1 DRIVE, 2 SLOW_DOWN, 3 MANUAL)'],
  reasons: ['reasons'],
} as const;

const AUTONOMOUS_STATES = ['DRIVE', 'SLOW_DOWN'];
const AUTONOMOUS_CODES = [1, 2];

export interface AiInput {
  rows: AiRow[];
  /** Signals the autoencoder needs that are not in the data. */
  missing: string[];
  /** True when neither `state` nor `state_code` is in the data, so every row is treated as autonomous. */
  noState: boolean;
}

// Samples are matched by time on a 100 ms grid, so frames from different topics line up.
const key = (t: number) => Math.round(t / 100);

function byTime<T>(samples: Array<Sample<T>> | undefined): Map<number, T | null> {
  return new Map((samples ?? []).map((s) => [key(s.t), s.v]));
}

/**
 * Steering arrives in rad from a CSV and in degrees from the data source. The field's unit decides; without
 * one, |values| above 1 mean degrees (a short straight stretch in degrees could otherwise pass as radians).
 */
function toRad(samples: Array<Sample<number>>, unit: string | undefined): Array<Sample<number>> {
  const maxAbs = samples.reduce((m, s) => (s.v === null ? m : Math.max(m, Math.abs(s.v))), 0);
  const degrees = unit === 'degree' || (unit !== 'radian' && maxAbs > 1);
  const factor = degrees ? Math.PI / 180 : 1;
  return samples.map((s) => ({ t: s.t, v: s.v === null ? null : s.v * factor }));
}

export function buildAiInput(series: DataFrame[]): AiInput {
  const lateral = readNumbers(series, AI_SIGNALS.lateral);
  const steering = readNumbers(series, AI_SIGNALS.steering);
  const heading = readNumbers(series, AI_SIGNALS.heading);
  const lineCount = readNumbers(series, AI_SIGNALS.lineCount);
  const speed = readNumbers(series, AI_SIGNALS.speed);
  const manual = readNumbers(series, AI_SIGNALS.manual);
  const state = readStrings(series, AI_SIGNALS.state);
  const stateCode = readNumbers(series, AI_SIGNALS.stateCode);
  const reasons = readStrings(series, AI_SIGNALS.reasons);

  const required = {
    lateral_error_m: lateral,
    steering_cmd: steering,
    heading_error_rad: heading,
    line_count: lineCount,
  };
  const missing = Object.entries(required)
    .filter(([, samples]) => samples === undefined)
    .map(([name]) => name);
  if (missing.length > 0 || !lateral) {
    return { rows: [], missing, noState: state === undefined && stateCode === undefined };
  }

  const maps = {
    steering: byTime(steering ? toRad(steering, unitByNames(series, AI_SIGNALS.steering)) : undefined),
    heading: byTime(heading),
    lineCount: byTime(lineCount),
    speed: byTime(speed),
    manual: byTime(manual),
    state: byTime(state),
    stateCode: byTime(stateCode),
    reasons: byTime(reasons),
  };
  const noState = state === undefined && stateCode === undefined;

  const rows: AiRow[] = lateral.map(({ t, v }) => {
    const k = key(t);
    const lines = maps.lineCount.get(k) ?? null;
    const s = maps.state.get(k);
    const code = maps.stateCode.get(k);
    const autonomousState = noState
      ? true
      : (typeof s === 'string' && AUTONOMOUS_STATES.includes(s)) ||
        (typeof code === 'number' && AUTONOMOUS_CODES.includes(code));
    return {
      t,
      lateral: lines === 0 ? null : v, // like the lane panel: no lane line seen means no lane measurement
      steering: maps.steering.get(k) ?? null,
      heading: maps.heading.get(k) ?? null,
      lineCount: lines,
      speed: maps.speed.get(k) ?? null,
      autonomous: autonomousState && maps.manual.get(k) !== 1,
      reasons: maps.reasons.get(k) ?? null,
    };
  });
  return { rows, missing, noState };
}
