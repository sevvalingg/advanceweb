// Trains the autoencoder that ships with the panel and measures how it compares with the lane panel's rules.
//
//   node --experimental-strip-types scripts/train-ai.ts [path/to/run.csv]
//
// Default input: the 23 November track day (mock-server/data/23kasim/00_tam_kayit_23kasim.csv).
// Split by time, so the evaluation never looks at windows the model was trained on:
//   training  t >= 500 s  (about 520 s of autonomous driving)
//   test      t <  500 s  (about 270 s, with the curve lane loss and steering oscillation clips)
// Writes src/ai/pretrained.json (seed 0) and prints the comparison for seeds 0–4.
import { readFileSync, writeFileSync } from 'node:fs';
import * as tf from '@tensorflow/tfjs';
import {
  THRESHOLD_QUANTILE,
  anomalyEvents,
  autonomousSegments,
  compare,
  describeEvent,
  ensembleRatios,
  makeWindows,
  quantile,
  ruleEvents,
  struggleByReason,
  type AiRow,
} from '../src/ai/core.ts';
import { saveModel, scoreWindows, trainModel, type SavedModel } from '../src/ai/model.ts';

const SPLIT_S = 500;
const EPOCHS = 40;
const SEEDS = [0, 1, 2, 3, 4];
const file =
  process.argv[2] ?? new URL('../../../mock-server/data/23kasim/00_tam_kayit_23kasim.csv', import.meta.url).pathname;

function readRows(path: string): AiRow[] {
  const [header, ...lines] = readFileSync(path, 'utf8').trim().split(/\r?\n/);
  const col = Object.fromEntries(header.split(',').map((name, i) => [name, i]));
  const num = (cell: string | undefined) => (cell === undefined || cell === '' ? null : Number(cell));
  return lines.map((line) => {
    const c = line.split(',');
    const lineCount = num(c[col.line_count]);
    const state = c[col.state];
    return {
      t: Math.round(Number(c[col.t_s]) * 1000),
      lateral: lineCount === 0 ? null : num(c[col.lateral_error_m]),
      steering: num(c[col.steering_cmd]),
      heading: num(c[col.heading_error_rad]),
      lineCount,
      speed: num(c[col.speed_out]),
      autonomous: (state === 'DRIVE' || state === 'SLOW_DOWN') && c[col.manual] !== '1',
      reasons: c[col.reasons] || null,
    };
  });
}

const rows = readRows(file);
const segments = autonomousSegments(rows);
const windows = makeWindows(rows, segments);
const isTrain = (t: number) => t >= SPLIT_S * 1000;
const train = windows.filter((w) => isTrain(w.t));
const test = windows.filter((w) => !isTrain(w.t));
const testSegments = segments.filter((s) => !isTrain(rows[s.start].t));
const trainSegments = segments.filter((s) => isTrain(rows[s.start].t));
const rulesTest = ruleEvents(rows, testSegments);
const rulesTrain = ruleEvents(rows, trainSegments);
console.log(
  `${rows.length} rows, ${segments.length} autonomous segments, ${train.length} training and ${test.length} test windows`
);
console.log(
  `rule events: test ${rulesTest.length} (${rulesTest.filter((r) => r.kind === 'jump').length} jumps), training ${rulesTrain.length}\n`
);

const table: string[] = [
  '| seed | training loss | threshold | test windows flagged | AE events | rule events found | AE events with a rule | AE only |',
  '|---|---|---|---|---|---|---|---|',
];
const aiOnlyTimes = new Map<number, number>();
const members: SavedModel[] = [];
const testScores: Float32Array[] = [];
for (const seed of SEEDS) {
  const started = Date.now();
  const { model, loss } = await trainModel(tf, train, { epochs: EPOCHS, seed });
  const threshold = quantile(Array.from(scoreWindows(tf, model, train)), THRESHOLD_QUANTILE);
  const scores = scoreWindows(tf, model, test);
  const events = anomalyEvents(test, scores, threshold);
  const result = compare(events, rulesTest);
  const flagged = Array.from(scores).filter((s) => s > threshold).length;
  table.push(
    `| ${seed} | ${loss.toFixed(4)} | ${threshold.toFixed(3)} | ${flagged} / ${test.length} (${((100 * flagged) / test.length).toFixed(1)} %) | ${result.aiEvents} | ${result.rulesFound} / ${result.ruleEvents} | ${result.aiWithRule} / ${result.aiEvents} | ${result.aiOnly.length} |`
  );
  for (const e of result.aiOnly) {
    const second = Math.round(e.peakT / 1000);
    aiOnlyTimes.set(second, (aiOnlyTimes.get(second) ?? 0) + 1);
  }
  console.log(`seed ${seed}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  testScores.push(scores);
  // The shipped models are trained on the training part only, so the panel's demo clips (t < 500 s) are unseen.
  members.push(
    saveModel(model, threshold, {
      seed,
      epochs: EPOCHS,
      windows: train.length,
      trainingLoss: Math.round(loss * 1e4) / 1e4,
    })
  );
  model.dispose();
}

// Ensemble of all seeds: the model that ships with the panel.
const ratios = ensembleRatios(
  testScores,
  members.map((m) => m.threshold)
);
const events = anomalyEvents(test, ratios, 1);
const result = compare(events, rulesTest);
const flagged = Array.from(ratios).filter((r) => r > 1).length;
table.push(
  `| **ensemble of ${SEEDS.length}** | | 1 (ratio) | ${flagged} / ${test.length} (${((100 * flagged) / test.length).toFixed(1)} %) | ${result.aiEvents} | ${result.rulesFound} / ${result.ruleEvents} | ${result.aiWithRule} / ${result.aiEvents} | ${result.aiOnly.length} |`
);
console.log(table.join('\n'));
console.log('\nautoencoder-only events of single models (peak second: in how many of the 5 seeds):');
console.log(
  [...aiOnlyTimes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([sec, n]) => `${sec} s: ${n}`)
    .join(', ')
);

console.log('\nensemble, test events:');
for (const e of events) {
  const d = describeEvent(e, rows, rulesTest);
  console.log(
    `  ${(e.t0 / 1000).toFixed(1)}–${(e.t1 / 1000).toFixed(1)} s  peak ${e.peak.toFixed(2)}  steering ${d.steeringMin?.toFixed(2)}…${d.steeringMax?.toFixed(2)} rad (${d.steeringAtLimit}/${d.rows} rows at the limit)  lateral ${d.lateralMinCm?.toFixed(0)}…${d.lateralMaxCm?.toFixed(0)} cm  rules: ${[...new Set(d.rules)].join(', ') || '–'}`
  );
}
console.log('\nensemble, where the car struggles (test part):');
for (const r of struggleByReason(events, rows, testSegments)) {
  console.log(`  ${r.reason}: ${r.events} events in ${r.seconds} s (${r.perMinute.toFixed(1)} / min)`);
}

const saved = {
  members,
  meta: {
    trainedOn: '23 November track day, autonomous driving with t >= 500 s',
    split: `training t >= ${SPLIT_S} s, test t < ${SPLIT_S} s`,
    thresholdQuantile: THRESHOLD_QUANTILE,
    seeds: SEEDS.join(','),
  },
};
writeFileSync(new URL('../src/ai/pretrained.json', import.meta.url), JSON.stringify(saved) + '\n');
console.log('\nwrote src/ai/pretrained.json');
