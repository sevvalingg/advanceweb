import * as tf from '@tensorflow/tfjs';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { AiRow, anomalyEvents, compare, ensembleRatios, makeWindows, ruleEvents, autonomousSegments } from './core';
import { SavedEnsemble, loadModel, saveModel, scoreWindows, trainModel } from './model';
import pretrained from './pretrained.json';

const ensemble = pretrained as unknown as SavedEnsemble;

beforeAll(async () => {
  await tf.setBackend('cpu');
});

/** Rows of a telemetry_node CSV (only the columns the autoencoder uses). */
function readRun(path: string): AiRow[] {
  const [header, ...lines] = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  const col = Object.fromEntries(header.split(',').map((name, i) => [name, i]));
  const num = (c: string | undefined) => (c === undefined || c === '' ? null : Number(c));
  return lines.map((line) => {
    const c = line.split(',');
    const lineCount = num(c[col.line_count]);
    return {
      t: Math.round(Number(c[col.t_s]) * 1000),
      lateral: lineCount === 0 ? null : num(c[col.lateral_error_m]),
      steering: num(c[col.steering_cmd]),
      heading: num(c[col.heading_error_rad]),
      lineCount,
      speed: num(c[col.speed_out]),
      autonomous: ['DRIVE', 'SLOW_DOWN'].includes(c[col.state]) && c[col.manual] !== '1',
      reasons: c[col.reasons] || null,
    };
  });
}

function scoreRun(rows: AiRow[]) {
  const segments = autonomousSegments(rows);
  const windows = makeWindows(rows, segments);
  const models = ensemble.members.map((m) => loadModel(tf, m));
  const ratios = ensembleRatios(
    models.map((m) => scoreWindows(tf, m, windows)),
    ensemble.members.map((m) => m.threshold)
  );
  models.forEach((m) => m.dispose());
  const events = anomalyEvents(windows, ratios, 1);
  return { windows, ratios, events, rules: ruleEvents(rows, segments) };
}

const clips = join(__dirname, '../../provisioning/data');

describe('autoencoder model', () => {
  it('ships an ensemble of five small models with a threshold each', () => {
    expect(ensemble.members).toHaveLength(5);
    for (const member of ensemble.members) {
      expect(member.inputSize).toBe(60);
      expect(member.threshold).toBeGreaterThan(0);
      const parameters = member.weights.reduce((n, w) => n + w.values.length, 0);
      expect(parameters).toBe(60 * 24 + 24 + 24 * 6 + 6 + 6 * 24 + 24 + 24 * 60 + 60);
    }
  });

  it('gives the same scores after saving and loading', () => {
    const windows = makeWindows(readRun(join(clips, '04_dur_levhasi.csv'))).slice(0, 50);
    const model = loadModel(tf, ensemble.members[0]);
    const again = loadModel(tf, saveModel(model, ensemble.members[0].threshold, {}));
    const a = scoreWindows(tf, model, windows);
    const b = scoreWindows(tf, again, windows);
    a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 3));
    model.dispose();
    again.dispose();
  });

  it('learns to reconstruct simple driving windows', async () => {
    const windows = makeWindows(
      Array.from({ length: 300 }, (_, i) => ({
        t: i * 100,
        lateral: 0.05 * Math.sin(i / 10),
        steering: 0.1 * Math.cos(i / 10),
        heading: 0,
        lineCount: 2,
        speed: 0.3,
        autonomous: true,
        reasons: null,
      }))
    );
    const losses: number[] = [];
    const { model } = await trainModel(tf, windows, {
      epochs: 8,
      seed: 1,
      onEpoch: (_, loss) => void losses.push(loss),
    });
    expect(losses).toHaveLength(8);
    expect(losses[7]).toBeLessThan(losses[0]);
    model.dispose();
  });
});

describe('pretrained ensemble on the 23 November clips (not used for training)', () => {
  it('marks the steering oscillation in the second curve', () => {
    const { events, rules } = scoreRun(readRun(join(clips, '03_direksiyon_salinimi.csv')));
    expect(events.length).toBeGreaterThan(0);
    // the oscillation between t 340 s and 347 s
    expect(events.some((e) => e.t0 <= 345000 && e.t1 >= 341000)).toBe(true);
    expect(compare(events, rules).rulesFound).toBeGreaterThan(0);
  });

  it('flags little on the normal straight-road clip', () => {
    const { windows, ratios } = scoreRun(readRun(join(clips, '01_duz_yol_normal.csv')));
    const flagged = Array.from(ratios).filter((r) => r > 1).length;
    expect(flagged / windows.length).toBeLessThan(0.05);
  });
});

const fullRun = join(__dirname, '../../../../mock-server/data/23kasim/00_tam_kayit_23kasim.csv');
(existsSync(fullRun) ? describe : describe.skip)('evaluation on the held-out part of 23 November (t < 500 s)', () => {
  it('finds most rule events and most of its events have one', () => {
    const rows = readRun(fullRun).filter((r) => r.t < 500000);
    const { events, rules } = scoreRun(rows);
    const result = compare(events, rules);
    // Measured with scripts/train-ai.ts: 66 / 103 rule events found, 15 / 17 events with a rule event.
    expect(result.rulesFound / result.ruleEvents).toBeGreaterThan(0.5);
    expect(result.aiWithRule / result.aiEvents).toBeGreaterThan(0.7);
  });
});
