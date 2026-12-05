import {
  AiRow,
  WINDOW,
  anomalyEvents,
  autonomousSegments,
  compare,
  ensembleRatios,
  makeWindows,
  quantile,
  rowFeatures,
  ruleEvents,
  splitReasons,
  struggleByReason,
} from './core';

/** n rows, 100 ms apart, starting at t0 ms; override fields per row with `patch`. */
function rows(n: number, patch: (i: number) => Partial<AiRow> = () => ({}), t0 = 0): AiRow[] {
  return Array.from({ length: n }, (_, i) => ({
    t: t0 + i * 100,
    lateral: 0.02,
    steering: 0,
    heading: 0,
    lineCount: 2,
    speed: 0.3,
    autonomous: true,
    reasons: 'yol acik',
    ...patch(i),
  }));
}

describe('features', () => {
  it('scales every signal to about [-1, 1] and leaves out the lateral change', () => {
    const previous = rows(1)[0];
    const row = { ...previous, t: 100, lateral: 0.6, steering: 0.34, heading: -0.9, lineCount: 1, speed: 0.25 };
    expect(rowFeatures(row, { ...previous, steering: 0.24 })).toEqual([1, 1, expect.closeTo(1, 6), -2, 0.5, 0.5]);
    expect(rowFeatures({ ...row, lateral: null }, undefined)[0]).toBe(0);
    expect(rowFeatures(row, undefined)[2]).toBe(0); // no previous row: no steering change
  });
});

describe('segments and windows', () => {
  it('splits at manual driving and at gaps longer than 150 ms', () => {
    const data = [
      ...rows(30, (i) => ({ autonomous: i < 12 || i >= 15 })),
      ...rows(20, () => ({}), 3500), // 500 ms after the last row
    ];
    expect(autonomousSegments(data)).toEqual([
      { start: 0, end: 11 },
      { start: 15, end: 29 },
      { start: 30, end: 49 },
    ]);
  });

  it('makes one window per row once a segment has 10 rows', () => {
    const data = rows(25);
    const windows = makeWindows(data);
    expect(windows).toHaveLength(25 - WINDOW + 1);
    expect(windows[0].end).toBe(WINDOW - 1);
    expect(windows[0].features).toHaveLength(WINDOW * 6);
  });
});

describe('lane panel rules', () => {
  it('finds jumps over 10 cm and lane losses of at least 500 ms, like the lane panel', () => {
    const data = rows(40, (i) => {
      if (i === 10) {
        return { lateral: 0.2 };
      } // jump +18 cm, then jump back
      if (i >= 20 && i < 26) {
        return { lateral: null, lineCount: 0 };
      } // 600 ms without a lane
      if (i >= 30 && i < 33) {
        return { lateral: null, lineCount: 0 };
      } // 300 ms: too short
      return {};
    });
    const events = ruleEvents(data);
    expect(events.map((e) => [e.kind, e.t0])).toEqual([
      ['jump', 1000],
      ['jump', 1100],
      ['lane loss', 2000],
    ]);
  });

  it('counts a lane loss that lasts until the end of the segment', () => {
    const data = rows(20, (i) => (i >= 12 ? { lateral: null, lineCount: 0 } : {}));
    expect(ruleEvents(data)).toEqual([{ kind: 'lane loss', t0: 1200, t1: 1900 }]);
  });
});

describe('events and comparison', () => {
  const windows = rows(40).map((r, i) => ({ end: i, t: r.t, features: [] }));

  it('merges flagged windows that are close together into one event', () => {
    const scores = windows.map((_, i) => (i === 12 || i === 13 || i === 18 || i === 35 ? 2 : 0.1));
    const events = anomalyEvents(windows, scores, 1);
    expect(events.map((e) => [e.t0, e.t1])).toEqual([
      [300, 1800],
      [2600, 3500],
    ]);
    expect(events[0].peakT).toBe(1200);
  });

  it('counts which rule events the autoencoder found and what only it noticed', () => {
    const ai = [
      { t0: 1000, t1: 2000, peak: 2, peakT: 1500 },
      { t0: 8000, t1: 9000, peak: 1.5, peakT: 8500 },
    ];
    const rules = [
      { kind: 'jump' as const, t0: 2300, t1: 2300 }, // 300 ms after the first event: same moment
      { kind: 'lane loss' as const, t0: 5000, t1: 5600 },
    ];
    const result = compare(ai, rules);
    expect(result).toMatchObject({ aiEvents: 2, ruleEvents: 2, rulesFound: 1, aiWithRule: 1 });
    expect(result.aiOnly.map((e) => e.t0)).toEqual([8000]);
  });

  it('averages error ratios over the models of an ensemble', () => {
    // window 0: (1/2 + 3/1) / 2 = 1.75, window 1: (4/2 + 2/1) / 2 = 2
    expect(
      Array.from(
        ensembleRatios(
          [
            [1, 4],
            [3, 2],
          ],
          [2, 1]
        )
      )
    ).toEqual([1.75, 2]);
  });

  it('takes quantiles of the training errors', () => {
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(quantile([], 0.99)).toBeNaN();
  });
});

describe('where the car struggles', () => {
  it('removes durations from reasons', () => {
    expect(splitReasons('engel yaklasiyor; serit kayip (0.9 sn)')).toEqual(['engel yaklasiyor', 'serit kayip']);
  });

  it('puts the events of each reason in proportion to how long the car drove with it', () => {
    const data = rows(1200, (i) => ({ reasons: i < 600 ? 'yol acik' : 'engel yaklasiyor' }));
    const events = [
      { t0: 0, t1: 0, peak: 2, peakT: 70000 },
      { t0: 0, t1: 0, peak: 2, peakT: 80000 },
      { t0: 0, t1: 0, peak: 2, peakT: 10000 },
    ];
    const result = struggleByReason(events, data, autonomousSegments(data));
    expect(result.map((r) => [r.reason, r.events, r.seconds])).toEqual([
      ['engel yaklasiyor', 2, 60],
      ['yol acik', 1, 60],
    ]);
    expect(result[0].perMinute).toBeCloseTo(2);
  });
});
