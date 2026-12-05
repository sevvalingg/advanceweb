import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FieldType, LoadingState, dateTime, toDataFrame } from '@grafana/data';
import { SummaryPanel } from './SummaryPanel';
import { eventsFrame } from '../testFixtures';

const OPTIONS = { showState: true, showLane: true, showDetections: true, maxItems: 8, zoomSeconds: 10 };

function renderPanel(series = [eventsFrame()], options = {}, width = 900) {
  const props: any = {
    data: { series, state: LoadingState.Done },
    timeRange: { from: dateTime(0), to: dateTime(10000), raw: { from: 'now-1h', to: 'now' } },
    width,
    height: 500,
    options: { ...OPTIONS, ...options },
    onChangeTimeRange: jest.fn(),
  };
  render(<SummaryPanel {...props} />);
  return props;
}

describe('SummaryPanel', () => {
  it("shows the developer's name", () => {
    renderPanel();
    expect(screen.getByTestId('summary-panel-developer')).toHaveTextContent('Developed by Meryem Esma Eröz');
  });

  it('shows counts, stop reasons and detected classes', () => {
    renderPanel();
    expect(screen.getByText('Duruş (STOP)').nextSibling).toHaveTextContent('3');
    expect(screen.getByText('toplam 0.5 s')).toBeInTheDocument();
    expect(screen.getByText('dur levhasi')).toBeInTheDocument();
    expect(screen.getByText('sign_stop')).toBeInTheDocument();
    expect(screen.getByTestId('summary-timeline')).toBeInTheDocument();
  });

  it('zooms the dashboard to an event when it is clicked', () => {
    const props = renderPanel();
    // newest first: the first row is the SLOW_DOWN → STOP at 6 s
    fireEvent.click(screen.getAllByTestId('summary-event')[0]);
    expect(props.onChangeTimeRange).toHaveBeenCalledWith({ from: -4000, to: 16000 });
  });

  it('hides an event kind when its option is off', () => {
    renderPanel(undefined, { showDetections: false });
    expect(screen.getByText('Tespit edilen nesne').nextSibling).toHaveTextContent('0');
    expect(screen.queryByText('Detected sign_stop')).not.toBeInTheDocument();
  });

  it('stacks into one column on a narrow panel', () => {
    renderPanel(undefined, {}, 400);
    expect(screen.queryByText('Neden durdu?')).not.toBeInTheDocument();
  });

  it('explains what to query when there are no events', () => {
    renderPanel([toDataFrame({ fields: [{ name: 'Time', type: FieldType.time, values: [1] }] })]);
    expect(screen.getByText(/Events/)).toBeInTheDocument();
    expect(screen.getByTestId('summary-panel-developer')).toBeInTheDocument();
  });
});
