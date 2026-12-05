import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { render, screen } from '@testing-library/react';
import * as tf from '@tensorflow/tfjs';
import { FieldType, createDataFrame } from '@grafana/data';
import { AiSection } from './AiSection';

beforeAll(async () => {
  await tf.setBackend('cpu');
});

function clip(file: string) {
  const [header, ...lines] = readFileSync(join(__dirname, '../../provisioning/data', file), 'utf8')
    .trim()
    .split(/\r?\n/);
  const rows = lines.map((l) => l.split(','));
  return createDataFrame({
    fields: header.split(',').map((name, i) => {
      const cells = rows.map((r) => (r[i] === '' || r[i] === undefined ? null : r[i]));
      const numeric = cells.every((c) => c === null || !Number.isNaN(Number(c)));
      return {
        name,
        type: numeric ? FieldType.number : FieldType.string,
        values: numeric ? cells.map((c) => (c === null ? null : Number(c))) : cells,
      };
    }),
  });
}

describe('AiSection', () => {
  it('says which signals are missing', () => {
    const frame = createDataFrame({
      fields: [
        { name: 't_s', type: FieldType.number, values: [0] },
        { name: 'state', type: FieldType.string, values: ['DRIVE'] },
      ],
    });
    render(<AiSection series={[frame]} width={600} />);
    expect(screen.getByText(/Needs `lateral_error_m`, `steering_cmd`/)).toBeInTheDocument();
  });

  it('scores the steering oscillation clip with the pretrained model and compares it with the rules', async () => {
    render(<AiSection series={[clip('03_direksiyon_salinimi.csv')]} width={800} />);
    expect(await screen.findByTestId('ai-stats', {}, { timeout: 20000 })).toHaveTextContent(/autoencoder events/);
    expect(screen.getByTestId('ai-stats')).toHaveTextContent(/lane rules: \d+ \(\d+ jumps/);
    expect(screen.getByTestId('ai-events')).toBeInTheDocument();
    expect(screen.getByTestId('ai-strip')).toBeInTheDocument();
    expect(screen.getByText(/pretrained ensemble of 5/)).toBeInTheDocument();
  }, 30000);
});
