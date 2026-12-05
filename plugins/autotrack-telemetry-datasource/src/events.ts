import { TelemetryValue } from './types';

/**
 * Events found in a recorded AutoTrack run, shown in Grafana as annotations (vertical markers on every
 * time series panel) or as a table. Built in the browser from the text topics the server sends
 * (state, reasons, detections) and from lane_lost.
 *
 *   - state change: the decision node moved to another state; the text says why (the `reasons` cell)
 *   - lane lost:    no lane line was seen for at least MIN_LANE_LOST_MS; shown as a region
 *   - detection:    an object class appears that was not seen in the last DETECTION_GAP_MS
 */

export type Series = Array<[number, TelemetryValue]>;

export interface TelemetryEvent {
  time: number;
  /** Set for events that last a while (lane lost); point events have no end. */
  timeEnd?: number;
  title: string;
  text: string;
  tags: string[];
}

/** Shorter lane losses are single-frame flicker of the lane detector, not worth a marker. */
export const MIN_LANE_LOST_MS = 300;
/** A class seen again after this long counts as a new sighting. */
export const DETECTION_GAP_MS = 2000;

function text(value: TelemetryValue | undefined): string {
  return value === undefined ? '' : String(value).trim();
}

function sorted(series: Series): Series {
  return [...series].sort((a, b) => a[0] - b[0]);
}

/** One event each time the state differs from the previous sample. The first sample has nothing to compare with. */
export function stateChangeEvents(state: Series, reasons: Series): TelemetryEvent[] {
  const reasonAt = new Map(reasons.map(([t, v]) => [t, text(v)]));
  const events: TelemetryEvent[] = [];
  let previous: string | undefined;
  for (const [t, value] of sorted(state)) {
    const current = text(value);
    if (current === '') {
      continue;
    }
    if (previous !== undefined && current !== previous) {
      const reason = reasonAt.get(t);
      events.push({
        time: t,
        title: `${previous} → ${current}`,
        text: reason ? `${current}: ${reason}` : current,
        tags: ['state', current.toLowerCase()],
      });
    }
    previous = current;
  }
  return events;
}

/** One region per stretch of lane_lost = 1 that lasts at least `minMs`. */
export function laneLostEvents(laneLost: Series, minMs = MIN_LANE_LOST_MS): TelemetryEvent[] {
  const events: TelemetryEvent[] = [];
  let start: number | undefined;
  let last = 0;

  const close = (end: number) => {
    if (start !== undefined && end - start >= minMs) {
      events.push({
        time: start,
        timeEnd: end,
        title: 'Lane lost',
        text: `No lane line seen for ${((end - start) / 1000).toFixed(1)} s`,
        tags: ['lane'],
      });
    }
    start = undefined;
  };

  for (const [t, value] of sorted(laneLost)) {
    if (Number(value) === 1) {
      start ??= t;
    } else {
      close(t); // the loss ends when a line is seen again
    }
    last = t;
  }
  close(last); // still lost at the end of the range
  return events;
}

/** Class names in a detections cell: "sign_stop:0.95 light_red:0.80" -> sign_stop, light_red (space separated). */
export function detectionClasses(cell: TelemetryValue | undefined): Array<{ name: string; score?: number }> {
  return text(cell)
    .split(/\s+/)
    .filter(Boolean)
    .map((item) => {
      const [name, score] = item.split(':');
      const parsed = Number(score);
      return { name, score: Number.isFinite(parsed) ? parsed : undefined };
    });
}

/** One event when a class appears, ignoring the frame-to-frame flicker of the detector. */
export function detectionEvents(detections: Series, gapMs = DETECTION_GAP_MS): TelemetryEvent[] {
  const lastSeen = new Map<string, number>();
  const events: TelemetryEvent[] = [];
  for (const [t, cell] of sorted(detections)) {
    for (const { name, score } of detectionClasses(cell)) {
      const seen = lastSeen.get(name);
      if (seen === undefined || t - seen > gapMs) {
        events.push({
          time: t,
          title: `Detected ${name}`,
          text: score === undefined ? name : `${name} (score ${score.toFixed(2)})`,
          tags: ['detection', name],
        });
      }
      lastSeen.set(name, t);
    }
  }
  return events;
}

export interface EventInput {
  state?: Series;
  reasons?: Series;
  laneLost?: Series;
  detections?: Series;
}

/** All events of a run, oldest first. Missing topics (e.g. JSON runs without a state) are simply skipped. */
export function buildEvents(input: EventInput): TelemetryEvent[] {
  return [
    ...stateChangeEvents(input.state ?? [], input.reasons ?? []),
    ...laneLostEvents(input.laneLost ?? []),
    ...detectionEvents(input.detections ?? []),
  ].sort((a, b) => a.time - b.time);
}
