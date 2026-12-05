import { buildEvents, detectionClasses, detectionEvents, laneLostEvents, stateChangeEvents } from './events';

describe('stateChangeEvents', () => {
  it('marks each change of state and gives the reason written on the car', () => {
    const events = stateChangeEvents(
      [
        [0, 'DRIVE'],
        [100, 'DRIVE'],
        [200, 'STOP'],
        [300, 'DRIVE'],
      ],
      [
        [200, 'dur levhasi'],
        [300, 'yol acik'],
      ]
    );
    expect(events.map((e) => [e.time, e.title, e.text])).toEqual([
      [200, 'DRIVE → STOP', 'STOP: dur levhasi'],
      [300, 'STOP → DRIVE', 'DRIVE: yol acik'],
    ]);
    expect(events[0].tags).toEqual(['state', 'stop']);
  });

  it('does not mark the first sample and skips empty cells', () => {
    expect(
      stateChangeEvents(
        [
          [0, 'STOP'],
          [100, ''],
          [200, 'STOP'],
        ],
        []
      )
    ).toEqual([]);
  });
});

describe('laneLostEvents', () => {
  it('turns a long enough loss into a region that ends when a line is seen again', () => {
    const events = laneLostEvents([
      [0, 0],
      [100, 1],
      [200, 1],
      [300, 1],
      [400, 1],
      [500, 0],
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ time: 100, timeEnd: 500, title: 'Lane lost' });
    expect(events[0].text).toBe('No lane line seen for 0.4 s');
  });

  it('ignores single-frame flicker', () => {
    expect(
      laneLostEvents([
        [0, 1],
        [100, 0],
      ])
    ).toEqual([]);
  });

  it('closes a loss that lasts until the end of the range', () => {
    const events = laneLostEvents([
      [0, 0],
      [100, 1],
      [500, 1],
    ]);
    expect(events[0]).toMatchObject({ time: 100, timeEnd: 500 });
  });
});

describe('detections', () => {
  it('splits a cell on spaces (telemetry_node joins objects with a space)', () => {
    expect(detectionClasses('sign_stop:0.95 light_red:0.80')).toEqual([
      { name: 'sign_stop', score: 0.95 },
      { name: 'light_red', score: 0.8 },
    ]);
    expect(detectionClasses('')).toEqual([]);
  });

  it('marks a class when it appears, not on every frame it stays visible', () => {
    const events = detectionEvents([
      [0, 'sign_stop:0.90'],
      [100, 'sign_stop:0.91'],
      [200, 'sign_stop:0.92 light_red:0.80'],
      [300, ''],
      [5000, 'sign_stop:0.88'], // seen again after a long gap
    ]);
    expect(events.map((e) => [e.time, e.title])).toEqual([
      [0, 'Detected sign_stop'],
      [200, 'Detected light_red'],
      [5000, 'Detected sign_stop'],
    ]);
    expect(events[0].text).toBe('sign_stop (score 0.90)');
  });
});

describe('buildEvents', () => {
  it('merges every kind of event in time order and tolerates missing topics', () => {
    const events = buildEvents({
      state: [
        [0, 'DRIVE'],
        [300, 'STOP'],
      ],
      detections: [[250, 'sign_stop:0.95']],
    });
    expect(events.map((e) => e.title)).toEqual(['Detected sign_stop', 'DRIVE → STOP']);
    expect(buildEvents({})).toEqual([]);
  });
});
