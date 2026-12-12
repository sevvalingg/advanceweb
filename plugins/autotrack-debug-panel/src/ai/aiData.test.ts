import { FieldType, createDataFrame } from '@grafana/data';
import { buildAiInput } from './aiData';

describe('buildAiInput', () => {
  it('reads a telemetry_node CSV (TestData CSV content)', () => {
    const frame = createDataFrame({
      fields: [
        { name: 't_s', type: FieldType.number, values: [10.0, 10.1, 10.2] },
        { name: 'state', type: FieldType.string, values: ['DRIVE', 'SLOW_DOWN', 'STOP'] },
        { name: 'reasons', type: FieldType.string, values: ['yol acik', 'engel yaklasiyor', null] },
        { name: 'manual', type: FieldType.number, values: [0, 0, 0] },
        { name: 'steering_cmd', type: FieldType.number, values: [0.1, -0.2, 0] },
        { name: 'speed_out', type: FieldType.number, values: [0.3, 0.2, 0] },
        { name: 'lateral_error_m', type: FieldType.number, values: [0.05, 0.0, -0.1] },
        { name: 'heading_error_rad', type: FieldType.number, values: [0.01, 0, 0.02] },
        { name: 'line_count', type: FieldType.number, values: [2, 0, 1] },
      ],
    });
    const { rows, missing, noState } = buildAiInput([frame]);
    expect(missing).toEqual([]);
    expect(noState).toBe(false);
    expect(rows).toEqual([
      {
        t: 10000,
        lateral: 0.05,
        steering: 0.1,
        heading: 0.01,
        lineCount: 2,
        speed: 0.3,
        autonomous: true,
        reasons: 'yol acik',
      },
      // line_count 0: no lane measurement, even though the cell holds 0.0
      {
        t: 10100,
        lateral: null,
        steering: -0.2,
        heading: 0,
        lineCount: 0,
        speed: 0.2,
        autonomous: true,
        reasons: 'engel yaklasiyor',
      },
      { t: 10200, lateral: -0.1, steering: 0, heading: 0.02, lineCount: 1, speed: 0, autonomous: false, reasons: null },
    ]);
  });

  it('reads the telemetry data source: one frame per topic, readable labels, steering in degrees, state_code', () => {
    const times = [1700000000000, 1700000000100];
    const topic = (label: string, values: number[]) =>
      createDataFrame({
        name: label,
        fields: [
          { name: 'Time', type: FieldType.time, values: times },
          { name: label, type: FieldType.number, values },
        ],
      });
    const { rows, missing } = buildAiInput([
      topic('Lateral error (+ = lane centre right)', [0.05, 0.06]),
      topic('Steering command', [10, -20]),
      topic('Heading error', [0, 0.1]),
      topic('Lane lines seen', [2, 2]),
      topic('Speed after limiter', [0.3, 0.3]),
      topic('State (0 STOP, 1 DRIVE, 2 SLOW_DOWN, 3 MANUAL)', [1, 3]),
      topic('Manual control active', [0, 1]),
    ]);
    expect(missing).toEqual([]);
    expect(rows[0].steering).toBeCloseTo((10 * Math.PI) / 180);
    expect(rows.map((r) => r.autonomous)).toEqual([true, false]);
  });

  it('converts steering by the field unit, also when a straight stretch stays below 1 degree', () => {
    const times = [1700000000000, 1700000000100];
    const topic = (label: string, values: number[], unit?: string) =>
      createDataFrame({
        name: label,
        fields: [
          { name: 'Time', type: FieldType.time, values: times },
          { name: label, type: FieldType.number, values, config: unit ? { unit } : {} },
        ],
      });
    const { rows } = buildAiInput([
      topic('Lateral error (+ = lane centre right)', [0.05, 0.06]),
      topic('Steering command', [0.5, -0.8], 'degree'),
      topic('Heading error', [0, 0.1]),
      topic('Lane lines seen', [2, 2]),
      topic('Speed after limiter', [0.3, 0.3]),
    ]);
    expect(rows[0].steering).toBeCloseTo((0.5 * Math.PI) / 180);
    expect(rows[1].steering).toBeCloseTo((-0.8 * Math.PI) / 180);
  });

  it('lists the signals it needs that are missing', () => {
    const frame = createDataFrame({
      fields: [
        { name: 't_s', type: FieldType.number, values: [0] },
        { name: 'lateral_error_m', type: FieldType.number, values: [0] },
      ],
    });
    const result = buildAiInput([frame]);
    expect(result.missing).toEqual(['steering_cmd', 'heading_error_rad', 'line_count']);
    expect(result.rows).toEqual([]);
  });
});
