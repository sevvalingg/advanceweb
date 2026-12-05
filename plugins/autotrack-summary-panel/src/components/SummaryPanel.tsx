import React, { useMemo } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, PanelProps, dateTime } from '@grafana/data';
import { useStyles2, useTheme2 } from '@grafana/ui';
import { SummaryOptions } from '../types';
import { EventKind, RunEvent, fraction, readEvents, summarize } from '../summary';

type Props = PanelProps<SummaryOptions>;

const KIND_LABELS: Record<EventKind, string> = {
  state: 'Durum',
  lane: 'Şerit',
  detection: 'Tespit',
  other: 'Diğer',
};

const ROWS: EventKind[] = ['state', 'lane', 'detection'];

function timeOfDay(ms: number): string {
  return dateTime(ms).format('HH:mm:ss');
}

export const SummaryPanel: React.FC<Props> = ({ data, width, height, options, timeRange, onChangeTimeRange }) => {
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const events = useMemo(() => readEvents(data.series), [data.series]);

  const visible = useMemo(
    () =>
      (events ?? []).filter(
        (e) =>
          (e.kind === 'state' && options.showState) ||
          (e.kind === 'lane' && options.showLane) ||
          (e.kind === 'detection' && options.showDetections)
      ),
    [events, options.showState, options.showLane, options.showDetections]
  );
  const summary = useMemo(() => summarize(visible), [visible]);

  const colors: Record<EventKind, string> = {
    state: theme.visualization.getColorByName('blue'),
    lane: theme.visualization.getColorByName('orange'),
    detection: theme.visualization.getColorByName('purple'),
    other: theme.colors.text.secondary,
  };

  const from = timeRange.from.valueOf();
  const to = timeRange.to.valueOf();
  const zoomTo = (e: RunEvent) => {
    const half = Math.max(1, options.zoomSeconds) * 1000;
    onChangeTimeRange({ from: e.time - half, to: (e.timeEnd ?? e.time) + half });
  };

  const developer = (
    <div className={styles.developer} data-testid="summary-panel-developer">
      Developed by Meryem Esma Eröz · AutoTrack AI · Fall 2026
    </div>
  );

  if (events === undefined) {
    return (
      <div className={styles.wrapper} style={{ width, height }}>
        <div className={styles.empty}>
          Olay verisi yok. Sorguda AutoTrack telemetry data source&apos;unun <b>Events</b> topic&apos;ini seçin.
        </div>
        {developer}
      </div>
    );
  }

  const narrow = width < 560;
  const timelineWidth = Math.max(100, width - 90);
  const rowHeight = 22;
  const recent = [...visible].reverse().slice(0, Math.max(0, options.maxItems));

  return (
    <div className={styles.wrapper} style={{ width, height }}>
      <div className={styles.tiles} style={{ gridTemplateColumns: narrow ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)' }}>
        <Tile label="Durum değişimi" value={summary.counts.state} color={colors.state} />
        <Tile label="Duruş (STOP)" value={summary.stops} color={colors.state} />
        <Tile
          label="Şerit kaybı"
          value={summary.counts.lane}
          detail={summary.counts.lane > 0 ? `toplam ${summary.laneLostSeconds.toFixed(1)} s` : undefined}
          color={colors.lane}
        />
        <Tile label="Tespit edilen nesne" value={summary.counts.detection} color={colors.detection} />
      </div>

      <svg
        width={timelineWidth + 70}
        height={ROWS.length * rowHeight + 8}
        className={styles.timeline}
        data-testid="summary-timeline"
        role="img"
        aria-label="Olay zaman şeridi"
      >
        {ROWS.map((kind, row) => {
          const y = row * rowHeight + 4;
          return (
            <g key={kind}>
              <text x={0} y={y + 15} className={styles.rowLabel}>
                {KIND_LABELS[kind]}
              </text>
              <line x1={70} x2={70 + timelineWidth} y1={y + 11} y2={y + 11} className={styles.axis} />
              {visible
                .filter((e) => e.kind === kind)
                .map((e, i) => {
                  const x = 70 + fraction(e.time, from, to) * timelineWidth;
                  const label = `${timeOfDay(e.time)}  ${e.title}\n${e.text}`;
                  if (e.timeEnd !== undefined) {
                    const x2 = 70 + fraction(e.timeEnd, from, to) * timelineWidth;
                    return (
                      <rect
                        key={i}
                        x={x}
                        y={y + 3}
                        width={Math.max(3, x2 - x)}
                        height={16}
                        fill={colors[kind]}
                        opacity={0.7}
                        className={styles.marker}
                        onClick={() => zoomTo(e)}
                      >
                        <title>{label}</title>
                      </rect>
                    );
                  }
                  return (
                    <circle
                      key={i}
                      cx={x}
                      cy={y + 11}
                      r={5}
                      fill={colors[kind]}
                      className={styles.marker}
                      onClick={() => zoomTo(e)}
                    >
                      <title>{label}</title>
                    </circle>
                  );
                })}
            </g>
          );
        })}
      </svg>

      <div className={styles.columns} style={{ gridTemplateColumns: narrow ? '1fr' : '2fr 1fr' }}>
        <div>
          <div className={styles.heading}>Son olaylar (tıklayınca o ana yakınlaşır)</div>
          {recent.length === 0 && <div className={styles.muted}>Bu aralıkta olay yok.</div>}
          {recent.map((e, i) => (
            <button key={i} className={styles.eventRow} onClick={() => zoomTo(e)} data-testid="summary-event">
              <span className={styles.dot} style={{ background: colors[e.kind] }} />
              <span className={styles.muted}>{timeOfDay(e.time)}</span>
              <span className={styles.eventTitle}>{e.title}</span>
              <span className={styles.muted}>{e.text}</span>
            </button>
          ))}
        </div>
        {!narrow && (
          <div>
            <div className={styles.heading}>Neden durdu?</div>
            {summary.stopReasons.length === 0 && <div className={styles.muted}>Duruş yok.</div>}
            {summary.stopReasons.slice(0, 5).map(([reason, n]) => (
              <div key={reason} className={styles.rank}>
                <span>{reason}</span>
                <b>{n}</b>
              </div>
            ))}
            <div className={styles.heading}>En çok görülen</div>
            {summary.detectedClasses.length === 0 && <div className={styles.muted}>Tespit yok.</div>}
            {summary.detectedClasses.slice(0, 5).map(([name, n]) => (
              <div key={name} className={styles.rank}>
                <span>{name}</span>
                <b>{n}</b>
              </div>
            ))}
          </div>
        )}
      </div>
      {developer}
    </div>
  );
};

const Tile: React.FC<{ label: string; value: number; detail?: string; color: string }> = ({
  label,
  value,
  detail,
  color,
}) => {
  const styles = useStyles2(getStyles);
  return (
    <div className={styles.tile} style={{ borderTopColor: color }}>
      <div className={styles.muted}>{label}</div>
      <div className={styles.tileValue}>{value}</div>
      {detail && <div className={styles.muted}>{detail}</div>}
    </div>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  wrapper: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    overflow: 'auto',
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  tiles: css({ display: 'grid', gap: theme.spacing(1) }),
  tile: css({
    background: theme.colors.background.secondary,
    borderTop: '3px solid',
    borderRadius: theme.shape.radius.default,
    padding: theme.spacing(0.75, 1),
  }),
  tileValue: css({ fontSize: theme.typography.h3.fontSize, fontWeight: theme.typography.fontWeightMedium }),
  timeline: css({ flexShrink: 0 }),
  rowLabel: css({ fill: theme.colors.text.secondary, fontSize: 11 }),
  axis: css({ stroke: theme.colors.border.medium }),
  marker: css({ cursor: 'pointer', '&:hover': { opacity: 1, stroke: theme.colors.text.primary } }),
  columns: css({ display: 'grid', gap: theme.spacing(2) }),
  heading: css({ fontWeight: theme.typography.fontWeightMedium, margin: theme.spacing(0.5, 0) }),
  eventRow: css({
    display: 'flex',
    gap: theme.spacing(1),
    alignItems: 'center',
    width: '100%',
    background: 'none',
    border: 'none',
    padding: theme.spacing(0.25, 0),
    textAlign: 'left',
    color: theme.colors.text.primary,
    cursor: 'pointer',
    '&:hover': { background: theme.colors.action.hover },
  }),
  eventTitle: css({ fontWeight: theme.typography.fontWeightMedium, whiteSpace: 'nowrap' }),
  dot: css({ width: 8, height: 8, borderRadius: '50%', flexShrink: 0 }),
  rank: css({ display: 'flex', justifyContent: 'space-between', gap: theme.spacing(1) }),
  muted: css({ color: theme.colors.text.secondary }),
  empty: css({ color: theme.colors.text.secondary, padding: theme.spacing(1) }),
  developer: css({ marginTop: 'auto', color: theme.colors.text.secondary, fontSize: 11 }),
});
