import { DataSourceJsonData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

/** Where the data comes from. */
export type SourceMode = 'mock' | 'server';

export const DEFAULT_SERVER_URL = 'http://localhost:8080';

/** Synthetic signals generated in the browser (mock mode). */
export type TelemetryTopic = 'speed' | 'steering' | 'battery_4s' | 'battery_3s';

export interface TopicMeta {
  label: string;
  unit: string; // Grafana unit id
  description: string;
}

export const TOPICS: Record<TelemetryTopic, TopicMeta> = {
  speed: { label: 'Speed', unit: 'velocityms', description: 'Vehicle speed (m/s), limited to 1 m/s' },
  steering: { label: 'Steering angle', unit: 'degree', description: 'Front wheel steering angle (°)' },
  battery_4s: { label: 'Battery 4S (Jetson)', unit: 'volt', description: '4S pack powering the Jetson' },
  battery_3s: { label: 'Battery 3S (Motor)', unit: 'volt', description: '3S pack powering the motor via VESC' },
};

/** A topic as listed by the AutoTrack server's /topics endpoint. */
export interface ServerTopic {
  id: string;
  label: string;
  unit: string;
}

/** Response of the AutoTrack server's /telemetry endpoint. */
export interface TelemetryResponse {
  topic: string;
  label: string;
  unit: string;
  /** Numbers for most topics; strings for the text topics (state, reasons, detections). */
  points: Array<[number, TelemetryValue]>;
}

/** One value sent by the server. */
export type TelemetryValue = number | string;

export interface MyQuery extends DataQuery {
  topic: string;
  intervalMs?: number;
  /** Server mode only: keep the panel updated over a WebSocket. */
  live?: boolean;
}

/** Message pushed by the AutoTrack server's /stream WebSocket. */
export interface StreamMessage {
  topic: string;
  points: Array<[number, TelemetryValue]>;
}

/**
 * These are options configured for each DataSource instance
 */
export interface MyDataSourceOptions extends DataSourceJsonData {
  mode?: SourceMode;
  serverUrl?: string;
}

/** Topics computed in the browser by the AI sensor health analysis (server mode only). */
export const AI_HEALTH_TOPIC = 'ai_sensor_health';
export const AI_DIAGNOSIS_TOPIC = 'ai_diagnosis';
/** Events of the run (state changes, lane losses, detections), built in the browser; usable as annotations. */
export const EVENTS_TOPIC = 'events';
export const EVENT_TOPICS: ServerTopic[] = [
  { id: EVENTS_TOPIC, label: 'Events (state changes, lane lost, detections)', unit: 'none' },
];

/** Perception pipeline health (telemetry_node CSV runs: lane_fps, detections_fps). */
export const AI_PIPELINE_HEALTH_TOPIC = 'ai_pipeline_health';
export const AI_PIPELINE_DIAGNOSIS_TOPIC = 'ai_pipeline_diagnosis';
export const AI_TOPICS: ServerTopic[] = [
  { id: AI_HEALTH_TOPIC, label: 'AI: Sensor health timeline', unit: 'none' },
  { id: AI_DIAGNOSIS_TOPIC, label: 'AI: Stall diagnosis', unit: 'none' },
  { id: AI_PIPELINE_HEALTH_TOPIC, label: 'AI: Perception pipeline timeline (CSV runs)', unit: 'none' },
  { id: AI_PIPELINE_DIAGNOSIS_TOPIC, label: 'AI: Perception pipeline diagnosis (CSV runs)', unit: 'none' },
];
