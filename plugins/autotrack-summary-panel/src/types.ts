export interface SummaryOptions {
  showState: boolean;
  showLane: boolean;
  showDetections: boolean;
  /** How many of the latest events are listed. */
  maxItems: number;
  /** Seconds shown before and after an event when it is clicked. */
  zoomSeconds: number;
}
