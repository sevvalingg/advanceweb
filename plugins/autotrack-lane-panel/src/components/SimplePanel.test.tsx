import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FieldType, LoadingState, getDefaultTimeRange, toDataFrame } from '@grafana/data';
import { SimplePanel } from './SimplePanel';

// telemetry_node sütunlarıyla küçük bir kayıt (TestData "CSV content" ile gelen tek seri gibi)
function csvFrame() {
  const n = 40;
  const t_s = Array.from({ length: n }, (_, i) => 100 + i * 0.1);
  return toDataFrame({
    fields: [
      { name: 't_s', type: FieldType.number, values: t_s },
      { name: 'state', type: FieldType.string, values: t_s.map((_, i) => (i < 30 ? 'DRIVE' : 'STOP')) },
      // - = şerit ortası aracın solunda, yani araç sağda
      { name: 'lateral_error_m', type: FieldType.number, values: t_s.map((_, i) => (i === 20 ? -0.3 : -0.12)) },
      { name: 'line_count', type: FieldType.number, values: t_s.map(() => 1) },
      { name: 'speed_out', type: FieldType.number, values: t_s.map(() => 0.26) },
      { name: 'steering_cmd', type: FieldType.number, values: t_s.map(() => 0.05) },
    ],
  });
}

function renderPanel(options = {}, annotations?: any[]) {
  const props: any = {
    data: { series: [csvFrame()], annotations, state: LoadingState.Done, timeRange: getDefaultTimeRange() },
    width: 900,
    height: 600,
    options: { goodBandCm: 10, jumpThresholdCm: 10, invertOffset: false, autonomousOnly: true, ...options },
    onChangeTimeRange: jest.fn(),
  };
  render(<SimplePanel {...props} />);
  return props;
}

describe('SimplePanel', () => {
  it('geliştiricinin adını gösterir', () => {
    renderPanel();
    expect(screen.getByTestId('lane-panel-developer')).toHaveTextContent('Developed by Şevval Boyraz');
  });

  it('sapmayı santimetre ve yönüyle gösterir', () => {
    renderPanel();
    expect(screen.getByText('-12,0 cm')).toBeInTheDocument();
    expect(screen.getByText(/Araç sağda/)).toBeInTheDocument();
    expect(screen.getByText('0,26 m/s')).toBeInTheDocument();
  });

  it('karneyi yalnızca otonom sürüşten hesaplar ve zıplamaları sayar', () => {
    renderPanel();
    expect(screen.getByText(/yalnızca otonom sürüş/)).toBeInTheDocument();
    // -12 → -30 → -12: iki zıplama (18 cm'lik değişimler)
    expect(screen.getByText(/2 zıplama/)).toBeInTheDocument();
  });

  it('kayıt içi zamanda tıklayınca paneli yakınlaştırır, düğmeyle geri döner', () => {
    const props = renderPanel();
    fireEvent.click(screen.getByTestId('lane-chart'));
    expect(props.onChangeTimeRange).not.toHaveBeenCalled();
    const reset = screen.getByRole('button', { name: /Tümünü göster/ });
    fireEvent.click(reset);
    expect(screen.queryByRole('button', { name: /Tümünü göster/ })).not.toBeInTheDocument();
  });

  it('fare grafiğin üstündeyken o anın değerini gösterir', () => {
    renderPanel();
    fireEvent.mouseMove(screen.getByTestId('lane-chart'), { clientX: 0 });
    expect(screen.getByTestId('lane-chart-tooltip')).toHaveTextContent('cm');
  });

  it('çizgi sayısına göre tabloyu ve karne kopyalama düğmesini gösterir', () => {
    renderPanel();
    expect(screen.getByTestId('lane-line-breakdown')).toHaveTextContent('Görülen çizgi sayısına göre');
    expect(screen.getByRole('button', { name: /Karneyi kopyala/ })).toBeInTheDocument();
  });

  it('dashboard olaylarını grafikteki ipucunda gösterir', () => {
    const events = toDataFrame({
      fields: [
        { name: 'time', type: FieldType.time, values: [100000] },
        { name: 'title', type: FieldType.string, values: ['DRIVE → STOP'] },
        { name: 'text', type: FieldType.string, values: ['STOP: sign_stop'] },
      ],
    });
    renderPanel({}, [events]);
    fireEvent.mouseMove(screen.getByTestId('lane-chart'), { clientX: 0 });
    expect(screen.getByTestId('lane-chart-tooltip')).toHaveTextContent('DRIVE → STOP');
  });

  it('seyreltilmiş veride zıplama hesaplamaz ve uyarı gösterir', () => {
    const frame = csvFrame();
    const t = frame.fields.find((f) => f.name === 't_s')!;
    t.values = t.values.map((_: number, i: number) => 100 + i * 2); // 2 sn arayla
    const props: any = {
      data: { series: [frame], state: LoadingState.Done, timeRange: getDefaultTimeRange() },
      width: 900,
      height: 600,
      options: { goodBandCm: 10, jumpThresholdCm: 10, invertOffset: false, autonomousOnly: true },
      onChangeTimeRange: jest.fn(),
    };
    render(<SimplePanel {...props} />);
    expect(screen.getByTestId('lane-sparse-warning')).toHaveTextContent('Veri seyreltilmiş');
    expect(screen.getByText(/0 zıplama/)).toBeInTheDocument();
  });
});
