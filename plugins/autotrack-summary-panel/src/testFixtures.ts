import { FieldType, toDataFrame } from '@grafana/data';

// Same shape as the events frame of the AutoTrack telemetry data source (src/events.ts there).
export function eventsFrame() {
  return toDataFrame({
    name: 'AutoTrack events',
    fields: [
      { name: 'time', type: FieldType.time, values: [5000, 1000, 2000, 3000, 4000, 6000] },
      { name: 'timeEnd', type: FieldType.time, values: [5000, 1000, 2000, 3500, 4000, 6000] },
      {
        name: 'title',
        type: FieldType.string,
        values: ['DRIVE → STOP', 'Detected sign_stop', 'DRIVE → STOP', 'Lane lost', 'STOP → DRIVE', 'SLOW_DOWN → STOP'],
      },
      {
        name: 'text',
        type: FieldType.string,
        values: [
          'STOP: engel cok yakin; dur levhasi',
          'sign_stop (score 0.95)',
          'STOP: dur levhasi',
          'No lane line seen for 0.5 s',
          'DRIVE: yol acik',
          'STOP',
        ],
      },
      {
        name: 'tags',
        type: FieldType.other,
        values: [
          ['state', 'stop'],
          ['detection', 'sign_stop'],
          ['state', 'stop'],
          ['lane'],
          ['state', 'drive'],
          ['state', 'stop'],
        ],
      },
    ],
  });
}
