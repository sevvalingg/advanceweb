export interface DebugOptions {
  /** NFR-02: the perception pipeline must reach at least this many frames per second. */
  fpsTarget: number;
  /** Perception latency above this is shown as a warning. */
  latencyWarnMs: number;
  showTimeline: boolean;
  showAlerts: boolean;
  /** AI part: TF.js autoencoder anomaly detection, compared with the lane panel's rules. */
  showAi: boolean;
}

export const DEFAULT_OPTIONS: DebugOptions = {
  fpsTarget: 15,
  latencyWarnMs: 100,
  showTimeline: true,
  showAlerts: true,
  showAi: true,
};
