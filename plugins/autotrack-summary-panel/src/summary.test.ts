import { FieldType, toDataFrame } from '@grafana/data';
import { fraction, readEvents, summarize } from './summary';
import { eventsFrame } from './testFixtures';

describe('readEvents', () => {
  it('reads the data source events frame, oldest first', () => {
    const events = readEvents([eventsFrame()]);
    expect(events?.map((e) => e.time)).toEqual([1000, 2000, 3000, 4000, 5000, 6000]);
    expect(events?.[0]).toMatchObject({ kind: 'detection', title: 'Detected sign_stop' });
    expect(events?.[2]).toMatchObject({ kind: 'lane', timeEnd: 3500 });
    expect(events?.[1].timeEnd).toBeUndefined(); // point event: timeEnd equals time
  });

  it('returns undefined when no frame looks like an events frame', () => {
    const other = toDataFrame({
      fields: [
        { name: 'Time', type: FieldType.time, values: [1] },
        { name: 'speed', values: [1] },
      ],
    });
    expect(readEvents([other])).toBeUndefined();
  });

  it('accepts tags written as text', () => {
    const frame = toDataFrame({
      fields: [
        { name: 'time', type: FieldType.time, values: [1] },
        { name: 'title', type: FieldType.string, values: ['Lane lost'] },
        { name: 'tags', type: FieldType.string, values: ['lane'] },
      ],
    });
    expect(readEvents([frame])?.[0].kind).toBe('lane');
  });
});

describe('summarize', () => {
  it('counts events, stops, their reasons, lane loss time and detected classes', () => {
    const summary = summarize(readEvents([eventsFrame()]) ?? []);
    expect(summary.counts).toEqual({ state: 4, lane: 1, detection: 1, other: 0 });
    expect(summary.stops).toBe(3);
    expect(summary.stopReasons).toEqual([
      ['dur levhasi', 2],
      ['(no reason)', 1],
      ['engel cok yakin', 1],
    ]);
    expect(summary.detectedClasses).toEqual([['sign_stop', 1]]);
    expect(summary.laneLostSeconds).toBeCloseTo(0.5);
  });

  it('handles an empty run', () => {
    expect(summarize([]).stops).toBe(0);
  });
});

describe('fraction', () => {
  it('places a time in the range and clamps it', () => {
    expect(fraction(15, 10, 20)).toBe(0.5);
    expect(fraction(5, 10, 20)).toBe(0);
    expect(fraction(25, 10, 20)).toBe(1);
    expect(fraction(5, 10, 10)).toBe(0);
  });
});
