import { DataFrame, Field, FieldType } from '@grafana/data';

/**
 * Reads the events frame of the AutoTrack telemetry data source (topic "Events": fields time, timeEnd,
 * title, text, tags; see plugins/autotrack-telemetry-datasource/src/events.ts) and summarises a run.
 */

export type EventKind = 'state' | 'lane' | 'detection' | 'other';

export interface RunEvent {
  time: number;
  /** Only for events that last a while (lane lost). */
  timeEnd?: number;
  title: string;
  text: string;
  kind: EventKind;
  tags: string[];
}

export interface RunSummary {
  counts: Record<EventKind, number>;
  /** Number of changes into STOP. */
  stops: number;
  /** Why the car stopped, most frequent first. */
  stopReasons: Array<[string, number]>;
  /** Detected object classes, most frequent first. */
  detectedClasses: Array<[string, number]>;
  laneLostSeconds: number;
  longestLaneLostSeconds: number;
}

const KINDS: EventKind[] = ['state', 'lane', 'detection'];

function byName(frame: DataFrame, name: string): Field | undefined {
  return frame.fields.find((f) => f.name.toLowerCase() === name);
}

function toTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return value.split(',').map((t) => t.trim());
  }
  return [];
}

export function kindOf(tags: string[]): EventKind {
  return (KINDS.find((k) => tags[0] === k) as EventKind | undefined) ?? 'other';
}

/** Events of the first frame that looks like an events frame, oldest first; undefined if there is none. */
export function readEvents(series: DataFrame[]): RunEvent[] | undefined {
  for (const frame of series) {
    const title = byName(frame, 'title');
    const time = byName(frame, 'time') ?? frame.fields.find((f) => f.type === FieldType.time);
    if (!title || !time) {
      continue;
    }
    const timeEnd = byName(frame, 'timeend');
    const text = byName(frame, 'text');
    const tags = byName(frame, 'tags');
    const events: RunEvent[] = [];
    for (let i = 0; i < frame.length; i++) {
      const t = Number(time.values[i]);
      if (!Number.isFinite(t)) {
        continue;
      }
      const end = timeEnd ? Number(timeEnd.values[i]) : NaN;
      const eventTags = toTags(tags?.values[i]);
      events.push({
        time: t,
        timeEnd: Number.isFinite(end) && end > t ? end : undefined,
        title: String(title.values[i] ?? ''),
        text: String(text?.values[i] ?? ''),
        kind: kindOf(eventTags),
        tags: eventTags,
      });
    }
    return events.sort((a, b) => a.time - b.time);
  }
  return undefined;
}

function ranked(counts: Map<string, number>): Array<[string, number]> {
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function summarize(events: RunEvent[]): RunSummary {
  const counts: Record<EventKind, number> = { state: 0, lane: 0, detection: 0, other: 0 };
  const stopReasons = new Map<string, number>();
  const classes = new Map<string, number>();
  let stops = 0;
  let laneLostMs = 0;
  let longestMs = 0;

  for (const e of events) {
    counts[e.kind] += 1;
    if (e.kind === 'state' && /→\s*STOP$/.test(e.title)) {
      stops += 1;
      // The data source writes "STOP: <reasons>"; several reasons are separated by "; ".
      // Without a reason the text is just "STOP".
      const match = e.text.match(/^STOP(?::\s*(.*))?$/);
      const reasonText = match ? (match[1] ?? '') : e.text;
      const reasons = reasonText
        .split(';')
        .map((r) => r.trim())
        .filter(Boolean);
      for (const reason of reasons.length > 0 ? reasons : ['(no reason)']) {
        stopReasons.set(reason, (stopReasons.get(reason) ?? 0) + 1);
      }
    }
    if (e.kind === 'detection' && e.tags[1]) {
      classes.set(e.tags[1], (classes.get(e.tags[1]) ?? 0) + 1);
    }
    if (e.kind === 'lane' && e.timeEnd !== undefined) {
      const ms = e.timeEnd - e.time;
      laneLostMs += ms;
      longestMs = Math.max(longestMs, ms);
    }
  }

  return {
    counts,
    stops,
    stopReasons: ranked(stopReasons),
    detectedClasses: ranked(classes),
    laneLostSeconds: laneLostMs / 1000,
    longestLaneLostSeconds: longestMs / 1000,
  };
}

/** Position of a time in the range as a fraction 0..1, clamped. */
export function fraction(t: number, from: number, to: number): number {
  if (to <= from) {
    return 0;
  }
  return Math.min(1, Math.max(0, (t - from) / (to - from)));
}
