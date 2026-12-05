import type * as TF from '@tensorflow/tfjs';
import {
  AiEvent,
  AiRow,
  AiWindow,
  Comparison,
  EventDetail,
  RuleEvent,
  Segment,
  StruggleRow,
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
} from './core';
import { SavedEnsemble, loadModel, scoreWindows, trainModel } from './model';

type Tf = typeof TF;

let tfPromise: Promise<Tf> | undefined;

/** TensorFlow.js is large, so it is loaded only when the AI part of the panel is shown. */
export function loadTf(): Promise<Tf> {
  tfPromise ??= import(/* webpackChunkName: "tfjs" */ '@tensorflow/tfjs').then(async (tf) => {
    await tf.ready();
    return tf;
  });
  return tfPromise;
}

export async function loadPretrained(): Promise<SavedEnsemble> {
  const module = await import(/* webpackChunkName: "pretrained-model" */ './pretrained.json');
  return (module.default ?? module) as unknown as SavedEnsemble;
}

export interface ActiveModels {
  models: TF.LayersModel[];
  thresholds: number[];
  /** Where the models come from, shown in the panel. */
  label: string;
}

export interface AiResult {
  windows: AiWindow[];
  /** Ensemble error ratio of each window: above 1 means unusual. */
  ratios: Float32Array;
  events: AiEvent[];
  details: EventDetail[];
  rules: RuleEvent[];
  comparison: Comparison;
  struggle: StruggleRow[];
  segments: Segment[];
  autonomousSeconds: number;
}

export function analyse(tf: Tf, rows: AiRow[], active: ActiveModels): AiResult {
  const segments = autonomousSegments(rows);
  const windows = makeWindows(rows, segments);
  const ratios = ensembleRatios(
    active.models.map((m) => scoreWindows(tf, m, windows)),
    active.thresholds
  );
  const events = anomalyEvents(windows, ratios, 1);
  const rules = ruleEvents(rows, segments);
  return {
    windows,
    ratios,
    events,
    details: events.map((e) => describeEvent(e, rows, rules)),
    rules,
    comparison: compare(events, rules),
    struggle: struggleByReason(events, rows, segments),
    segments,
    autonomousSeconds: segments.reduce((sum, s) => sum + (rows[s.end].t - rows[s.start].t) / 1000, 0),
  };
}

export async function pretrainedModels(tf: Tf): Promise<ActiveModels> {
  const saved = await loadPretrained();
  return {
    models: saved.members.map((m) => loadModel(tf, m)),
    thresholds: saved.members.map((m) => m.threshold),
    label: `pretrained ensemble of ${saved.members.length} (${saved.meta.trainedOn})`,
  };
}

/**
 * Trains one new autoencoder in the browser on the autonomous windows of the data on screen. Its threshold
 * is the 99th percentile of its own errors, so about 1 % of these windows will be flagged by definition:
 * this shows what is unusual within this recording, not compared with the 23 November training day.
 */
export async function retrainInBrowser(
  tf: Tf,
  rows: AiRow[],
  onEpoch: (epoch: number, epochs: number, loss: number) => void,
  epochs = 30
): Promise<ActiveModels> {
  const windows = makeWindows(rows);
  if (windows.length < 100) {
    throw new Error(`Only ${windows.length} windows of autonomous driving; at least 100 (10 s) are needed to train.`);
  }
  const { model } = await trainModel(tf, windows, {
    epochs,
    seed: Date.now() % 1000,
    onEpoch: async (epoch, loss) => {
      onEpoch(epoch, epochs, loss);
      await tf.nextFrame(); // let the browser repaint the progress
    },
  });
  const threshold = quantile(Array.from(scoreWindows(tf, model, windows)), THRESHOLD_QUANTILE);
  return { models: [model], thresholds: [threshold], label: `trained in this browser on ${windows.length} windows` };
}
