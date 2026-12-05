import { PipelineState, Sample, analyzePipelineHealth, autocorrelation, findPeriod } from './pipelineHealth';

const HEALTHY_FPS = 14;

/** One sample every 100 ms for `seconds` seconds; the listed seconds have a rate of 0. */
function rates(seconds: number, stalled: Set<number>, healthy = HEALTHY_FPS): Sample[] {
  const out: Sample[] = [];
  for (let i = 0; i < seconds * 10; i++) {
    const s = Math.floor(i / 10);
    out.push([i * 100, stalled.has(s) ? 0 : healthy]);
  }
  return out;
}

/** Bursts of three stalled seconds, 3 s apart, every `period` seconds (the 23 November pattern). */
function burstyStalls(seconds: number, period = 30): Set<number> {
  const out = new Set<number>();
  for (let start = 10; start < seconds; start += period) {
    [0, 3, 6].forEach((d) => start + d < seconds && out.add(start + d));
  }
  return out;
}

describe('autocorrelation and findPeriod', () => {
  it('finds the period of a regular signal and ignores a flat one', () => {
    const signal = Array.from({ length: 200 }, (_, i) => (i % 20 === 0 ? 1 : 0));
    expect(autocorrelation(signal, 20)).toBeCloseTo(1, 5);
    expect(findPeriod(signal, 10, 60)?.lag).toBe(20);
    expect(findPeriod(Array(200).fill(0), 10, 60)).toBeUndefined();
  });

  it('needs at least three repeats', () => {
    const signal = Array.from({ length: 50 }, (_, i) => (i % 20 === 0 ? 1 : 0));
    expect(findPeriod(signal, 20, 60)).toBeUndefined();
  });
});

describe('analyzePipelineHealth', () => {
  it('reports a shared camera pipeline stall with its rhythm', () => {
    const stalled = burstyStalls(300);
    const result = analyzePipelineHealth({ laneFps: rates(300, stalled), detectionsFps: rates(300, stalled) });

    expect(result.overlap).toBe(1);
    expect(result.stalledSeconds.either).toBe(stalled.size);
    expect(result.period?.lag).toBe(30);
    expect(result.burstSpacing?.lag).toBe(3);
    expect(result.states.find(([t]) => t === 10_000)?.[1]).toBe(PipelineState.BothStalled);
    expect(result.diagnosis).toContain('upstream of both detectors');
    expect(result.diagnosis).toContain('every 30 s');
  });

  it('reports no stalls on a healthy run', () => {
    const result = analyzePipelineHealth({ laneFps: rates(120, new Set()), detectionsFps: rates(120, new Set()) });
    expect(result.stalledSeconds.either).toBe(0);
    expect(result.severity).toBe('info');
    expect(result.period).toBeUndefined();
  });

  it('names the detector that stalls when the stalls are separate', () => {
    const result = analyzePipelineHealth({
      laneFps: rates(200, new Set([20, 60, 100, 140])),
      detectionsFps: rates(200, new Set([30, 31, 70, 71, 110, 111, 150, 151, 190])),
    });
    expect(result.overlap).toBe(0);
    expect(result.diagnosis).toContain('mostly separate');
    expect(result.diagnosis).toContain('object detector stalls most');
  });

  it('detects frozen lane data while the car keeps driving', () => {
    const stalled = burstyStalls(300);
    // The lane error changes every 100 ms, except during stalls, where the last value is repeated.
    let last = 0;
    const lateralError: Sample[] = [];
    for (let i = 0; i < 3000; i++) {
      if (!stalled.has(Math.floor(i / 10))) {
        last = Math.sin(i / 7) / 10;
      }
      lateralError.push([i * 100, last]);
    }
    const speed: Sample[] = lateralError.map(([t]) => [t, 0.2]);
    const state: Sample[] = lateralError.map(([t]) => [t, 'DRIVE']);

    const result = analyzePipelineHealth({
      laneFps: rates(300, stalled),
      detectionsFps: rates(300, stalled),
      lateralError,
      speed,
      state,
    });
    expect(result.frozenDuringStalls).toBeGreaterThan(0.85);
    expect(result.frozenNormally).toBeLessThan(0.1);
    expect(result.blindDriveSeconds).toBe(stalled.size);
    expect(result.diagnosis).toContain('stale data');
    expect(result.systemWide).toBe(false); // no LiDAR data given
  });

  it('calls the stall system-wide when the LiDAR data freezes in the same seconds', () => {
    const stalled = burstyStalls(300);
    const changing = (frozenInStalls: boolean): Sample[] => {
      let last = 0;
      return Array.from({ length: 3000 }, (_, i) => {
        if (!(frozenInStalls && stalled.has(Math.floor(i / 10)))) {
          last = Math.cos(i / 5);
        }
        return [i * 100, last] as Sample;
      });
    };
    const base = { laneFps: rates(300, stalled), detectionsFps: rates(300, stalled), lateralError: changing(true) };

    const systemWide = analyzePipelineHealth({ ...base, obstacle: changing(true) });
    expect(systemWide.systemWide).toBe(true);
    expect(systemWide.diagnosis).toContain('system-wide');

    const cameraOnly = analyzePipelineHealth({ ...base, obstacle: changing(false) });
    expect(cameraOnly.systemWide).toBe(false);
    expect(cameraOnly.diagnosis).not.toContain('system-wide');
  });

  it('compares stall rates when moving and when standing', () => {
    const stalled = burstyStalls(300);
    const speed: Sample[] = rates(300, new Set()).map(([t]) => [t, t < 150_000 ? 0.2 : 0]);
    const result = analyzePipelineHealth({ laneFps: rates(300, stalled), detectionsFps: rates(300, stalled), speed });
    expect(result.stallRateMoving).toBeCloseTo(result.stallRateStanding ?? -1, 1);
    expect(result.diagnosis).toContain('periodic system task');
  });
});
