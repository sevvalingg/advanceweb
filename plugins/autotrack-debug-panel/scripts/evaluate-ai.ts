// Evaluates the autoencoder that ships with the panel (src/ai/pretrained.json) on the held-out part of the
// 23 November track day, without training anything. Unlike scripts/train-ai.ts, whose training shuffle is not
// seeded, this gives the same numbers on every run; they are the ones in the README.
//
//   node --experimental-strip-types scripts/evaluate-ai.ts [path/to/run.csv] [--all]
//
// Same data, split and rules as train-ai.ts: test part = autonomous driving with t < 500 s.
// --all uses the whole run as test data: for runs of other days (for example the telemetry_node files of
// 3 December), which the model has never seen.
import { readFileSync } from 'node:fs';
import * as tf from '@tensorflow/tfjs';
import {
  anomalyEvents,
  autonomousSegments,
  compare,
  describeEvent,
  ensembleRatios,
  makeWindows,
  ruleEvents,
  type AiRow,
} from '../src/ai/core.ts';
import { loadModel, scoreWindows, type SavedEnsemble } from '../src/ai/model.ts';

const SPLIT_S = 500;
const args = process.argv.slice(2);
const wholeRun = args.includes('--all');
const file =
  args.find((a) => !a.startsWith('--')) ??
  new URL('../../../mock-server/data/23kasim/00_tam_kayit_23kasim.csv', import.meta.url).pathname;

function readRows(path: string): AiRow[] {
  // Files copied off the Jetson while telemetry_node was still writing can end in NUL bytes.
  const [header, ...lines] = readFileSync(path, 'utf8').replace(/\0/g, '').trim().split(/\r?\n/);
  const col = Object.fromEntries(header.split(',').map((name, i) => [name, i]));
  const num = (cell: string | undefined) => (cell === undefined || cell === '' ? null : Number(cell));
  return lines
    .filter((line) => line.trim() !== '')
    .map((line) => {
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
const isTest = (t: number) => wholeRun || t < SPLIT_S * 1000;
const test = makeWindows(rows, segments).filter((w) => isTest(w.t));
const testSegments = segments.filter((s) => isTest(rows[s.start].t));
const rules = ruleEvents(rows, testSegments);

const ensemble: SavedEnsemble = JSON.parse(readFileSync(new URL('../src/ai/pretrained.json', import.meta.url), 'utf8'));
const scores = ensemble.members.map((member) => {
  const model = loadModel(tf, member);
  const s = scoreWindows(tf, model, test);
  model.dispose();
  return s;
});
const ratios = ensembleRatios(
  scores,
  ensemble.members.map((m) => m.threshold)
);
const events = anomalyEvents(test, ratios, 1);
const result = compare(events, rules);
const flagged = Array.from(ratios).filter((r) => r > 1).length;

console.log(`shipped model: ensemble of ${ensemble.members.length} (${ensemble.meta.trainedOn})`);
console.log(`${wholeRun ? 'whole run' : 'test part (t < 500 s)'} of ${file.split('/').pop()}`);
console.log(
  `test part: ${test.length} windows, ${rules.length} rule events (${rules.filter((r) => r.kind === 'jump').length} jumps)`
);
console.log(`test windows flagged: ${flagged} (${((100 * flagged) / test.length).toFixed(1)} %)`);
console.log(`autoencoder events: ${result.aiEvents}`);
console.log(`rule events inside an autoencoder event: ${result.rulesFound} / ${result.ruleEvents}`);
console.log(`autoencoder events with a rule event: ${result.aiWithRule} / ${result.aiEvents}`);
console.log(`autoencoder only: ${result.aiOnly.length}`);
console.log('\nevents:');
for (const e of events) {
  const d = describeEvent(e, rows, rules);
  console.log(
    `  ${(e.t0 / 1000).toFixed(1)}–${(e.t1 / 1000).toFixed(1)} s  peak ${e.peak.toFixed(2)}  rules: ${[...new Set(d.rules)].join(', ') || '–'}`
  );
}
