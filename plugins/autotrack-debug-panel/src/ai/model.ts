// The autoencoder itself, built with TensorFlow.js. Every function takes the `tf` module as a parameter, so
// the panel can load TensorFlow.js only when the AI part is shown, and scripts/train-ai.ts can use the same
// code in Node. Only `import type` is allowed in this file (see core.ts).
import type * as TF from '@tensorflow/tfjs';
import type { AiWindow } from './core';

type Tf = typeof TF;

/** 60 inputs (10 rows × 6 features) → 24 → 6 → 24 → 60. */
export const LAYERS = [24, 6, 24] as const;

export interface TrainOptions {
  epochs?: number;
  seed?: number;
  batchSize?: number;
  learningRate?: number;
  /** Called after every epoch; returning a promise lets the browser repaint between epochs. */
  onEpoch?: (epoch: number, loss: number) => void | Promise<void>;
}

/** Weights and threshold of a trained model, small enough to ship inside the panel (about 4 000 numbers). */
export interface SavedModel {
  inputSize: number;
  layers: number[];
  threshold: number;
  weights: Array<{ shape: number[]; values: number[] }>;
  meta: Record<string, string | number>;
}

export function buildModel(tf: Tf, inputSize: number, seed = 0): TF.Sequential {
  const init = (i: number) => tf.initializers.glorotUniform({ seed: seed * 10 + i });
  const model = tf.sequential();
  LAYERS.forEach((units, i) => {
    model.add(
      tf.layers.dense({
        units,
        activation: 'relu',
        kernelInitializer: init(i),
        ...(i === 0 ? { inputShape: [inputSize] } : {}),
      })
    );
  });
  model.add(tf.layers.dense({ units: inputSize, kernelInitializer: init(LAYERS.length) }));
  return model;
}

/** Mean squared reconstruction error of every window. */
export function scoreWindows(tf: Tf, model: TF.LayersModel, windows: AiWindow[]): Float32Array {
  if (windows.length === 0) {
    return new Float32Array(0);
  }
  return tf.tidy(() => {
    const x = tf.tensor2d(windows.map((w) => w.features));
    const y = model.predict(x) as TF.Tensor;
    return tf.mean(tf.square(tf.sub(y, x)), 1).dataSync() as Float32Array;
  });
}

/**
 * Trains a new autoencoder on the windows. It learns what the car's normal driving looks like, so windows it
 * cannot reconstruct well are unusual. Returns the model and its training loss after the last epoch.
 */
export async function trainModel(
  tf: Tf,
  windows: AiWindow[],
  { epochs = 40, seed = 0, batchSize = 64, learningRate = 0.003, onEpoch }: TrainOptions = {}
): Promise<{ model: TF.Sequential; loss: number }> {
  const inputSize = windows[0].features.length;
  const model = buildModel(tf, inputSize, seed);
  model.compile({ optimizer: tf.train.adam(learningRate), loss: 'meanSquaredError' });
  const x = tf.tensor2d(windows.map((w) => w.features));
  let loss = NaN;
  try {
    await model.fit(x, x, {
      epochs,
      batchSize,
      shuffle: true,
      verbose: 0,
      callbacks: {
        onEpochEnd: async (epoch, logs) => {
          loss = logs?.loss ?? NaN;
          await onEpoch?.(epoch + 1, loss);
        },
      },
    });
  } finally {
    x.dispose();
  }
  return { model, loss };
}

export function saveModel(model: TF.LayersModel, threshold: number, meta: SavedModel['meta']): SavedModel {
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  const inputShape = model.inputs[0].shape;
  return {
    inputSize: Number(inputShape[1]),
    layers: [...LAYERS],
    threshold: round(threshold),
    weights: model.getWeights().map((w) => ({ shape: w.shape, values: Array.from(w.dataSync(), round) })),
    meta,
  };
}

/** Several models trained from different random starts (seeds); see ensembleRatios in core.ts. */
export interface SavedEnsemble {
  members: SavedModel[];
  meta: Record<string, string | number>;
}

export function loadModel(tf: Tf, saved: SavedModel): TF.Sequential {
  const model = buildModel(tf, saved.inputSize);
  const tensors = saved.weights.map((w) => tf.tensor(w.values, w.shape));
  model.setWeights(tensors);
  tensors.forEach((t) => t.dispose());
  return model;
}
