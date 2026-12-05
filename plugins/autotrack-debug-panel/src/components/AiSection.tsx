import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DataFrame, GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';
import { Button, useStyles2, useTheme2 } from '@grafana/ui';
import { buildAiInput } from '../ai/aiData';
import { AiResult, ActiveModels, analyse, loadTf, pretrainedModels, retrainInBrowser } from '../ai/runAi';
import { formatDuration, formatTime } from '../data/debugState';

interface Props {
  series: DataFrame[];
  width: number;
}

type Status =
  | { kind: 'loading' }
  | { kind: 'ready'; result: AiResult; label: string }
  | { kind: 'training'; epoch: number; epochs: number; loss: number }
  | { kind: 'error'; message: string };

const getStyles = (theme: GrafanaTheme2) => ({
  section: css`
    border-top: 1px solid ${theme.colors.border.weak};
    padding-top: ${theme.spacing(1)};
  `,
  heading: css`
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: ${theme.spacing(1)};
    color: ${theme.colors.text.secondary};
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-bottom: ${theme.spacing(0.5)};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
  stats: css`
    display: flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(0.5, 2)};
    margin: ${theme.spacing(0.5, 0)};
  `,
  table: css`
    width: 100%;
    border-collapse: collapse;
    font-family: ${theme.typography.fontFamilyMonospace};
    td,
    th {
      padding: ${theme.spacing(0.25, 1.5, 0.25, 0)};
      text-align: left;
      vertical-align: top;
      white-space: nowrap;
    }
    th {
      color: ${theme.colors.text.secondary};
      font-weight: ${theme.typography.fontWeightRegular};
    }
  `,
  badge: css`
    padding: 0 ${theme.spacing(0.5)};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.warning.transparent};
    color: ${theme.colors.warning.text};
  `,
  columns: css`
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: ${theme.spacing(1, 4)};
    > * {
      flex: 0 1 auto;
      width: auto;
    }
  `,
});

/** Error ratio of every window over the autonomous driving, with the autoencoder's and the rules' events. */
function ScoreStrip({ result, width }: { result: AiResult; width: number }) {
  const theme = useTheme2();
  const { windows, ratios, events, rules } = result;
  const height = 70;
  const n = windows.length;
  if (n < 2) {
    return null;
  }
  const maxRatio = 3;
  const x = (i: number) => (i / (n - 1)) * width;
  const y = (r: number) => height - 14 - (Math.min(r, maxRatio) / maxRatio) * (height - 18);
  // Index of the window nearest to a time (windows are sorted by time).
  const indexAt = (t: number) => {
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (windows[mid].t < t) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  };
  // At most one point per pixel keeps the path small for long runs.
  const step = Math.max(1, Math.floor(n / width));
  let path = '';
  for (let i = 0; i < n; i += step) {
    let peak = 0;
    for (let j = i; j < Math.min(n, i + step); j++) {
      peak = Math.max(peak, ratios[j]);
    }
    path += `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(peak).toFixed(1)}`;
  }
  return (
    <svg width={width} height={height} role="img" aria-label="Anomaly score over time" data-testid="ai-strip">
      {events.map((e) => (
        <rect
          key={e.t0}
          x={x(indexAt(e.t0))}
          y={0}
          width={Math.max(2, x(indexAt(e.t1)) - x(indexAt(e.t0)))}
          height={height - 12}
          fill={theme.colors.error.transparent}
        />
      ))}
      <line x1={0} x2={width} y1={y(1)} y2={y(1)} stroke={theme.colors.error.main} strokeDasharray="4 3" />
      <path d={path} fill="none" stroke={theme.colors.primary.main} strokeWidth={1} />
      {rules.map((r, i) => (
        <rect
          key={i}
          x={x(indexAt(r.t0))}
          y={height - 8}
          width={Math.max(1.5, x(indexAt(r.t1)) - x(indexAt(r.t0)))}
          height={6}
          fill={r.kind === 'jump' ? theme.colors.warning.main : theme.colors.text.secondary}
        />
      ))}
    </svg>
  );
}

export function AiSection({ series, width }: Props) {
  const styles = useStyles2(getStyles);
  const input = useMemo(() => buildAiInput(series), [series]);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [own, setOwn] = useState<ActiveModels | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (input.missing.length > 0 || input.rows.length === 0) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const tf = await loadTf();
        const active = own ?? (await pretrainedModels(tf));
        const result = analyse(tf, input.rows, active);
        if (!cancelled) {
          setStatus({ kind: 'ready', result, label: active.label });
        }
      } catch (error) {
        if (!cancelled) {
          setStatus({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [input, own]);

  const retrain = async () => {
    try {
      const tf = await loadTf();
      const models = await retrainInBrowser(tf, input.rows, (epoch, epochs, loss) => {
        if (alive.current) {
          setStatus({ kind: 'training', epoch, epochs, loss });
        }
      });
      if (alive.current) {
        setOwn(models);
      }
    } catch (error) {
      setStatus({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  };

  const heading = (
    <div className={styles.heading}>
      <span>AI · anomalies found by a TF.js autoencoder in this browser</span>
      {status.kind === 'ready' && (
        <span>
          {own && (
            <Button size="sm" variant="secondary" fill="text" onClick={() => setOwn(null)}>
              Use pretrained model
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={retrain}
            tooltip="Train a new autoencoder on the data on screen"
          >
            Retrain in browser
          </Button>
        </span>
      )}
    </div>
  );

  if (input.missing.length > 0) {
    return (
      <div className={styles.section} data-testid="debug-ai">
        {heading}
        <div className={styles.muted}>Needs {input.missing.map((m) => `\`${m}\``).join(', ')} in the data.</div>
      </div>
    );
  }
  if (status.kind === 'loading') {
    return (
      <div className={styles.section} data-testid="debug-ai">
        {heading}
        <div className={styles.muted}>Loading TensorFlow.js and the model…</div>
      </div>
    );
  }
  if (status.kind === 'training') {
    return (
      <div className={styles.section} data-testid="debug-ai">
        {heading}
        <div className={styles.muted}>
          Training in the browser: epoch {status.epoch} / {status.epochs}, loss {status.loss.toFixed(4)}
        </div>
      </div>
    );
  }
  if (status.kind === 'error') {
    return (
      <div className={styles.section} data-testid="debug-ai">
        {heading}
        <div className={styles.muted}>{status.message}</div>
      </div>
    );
  }

  const { result, label } = status;
  const c = result.comparison;
  const jumps = result.rules.filter((r) => r.kind === 'jump').length;
  const top = result.events
    .map((e, i) => ({ e, d: result.details[i], only: !result.details[i].rules.length }))
    .sort((a, b) => b.e.peak - a.e.peak)
    .slice(0, 6)
    .sort((a, b) => a.e.t0 - b.e.t0);

  return (
    <div className={styles.section} data-testid="debug-ai">
      {heading}
      {result.windows.length === 0 ? (
        <div className={styles.muted}>
          No autonomous driving (DRIVE or SLOW_DOWN without LB) of at least 1 s in this data.
        </div>
      ) : (
        <>
          <ScoreStrip result={result} width={Math.max(100, width - 4)} />
          <div className={styles.stats} data-testid="ai-stats">
            <span>
              <b>{c.aiEvents}</b> autoencoder events in {formatDuration(result.autonomousSeconds * 1000)} of autonomous
              driving
            </span>
            <span>
              lane rules: <b>{c.ruleEvents}</b> ({jumps} jumps, {c.ruleEvents - jumps} lane losses)
            </span>
            <span>
              rule events inside an autoencoder event: <b>{c.rulesFound}</b> / {c.ruleEvents}
            </span>
            <span>
              autoencoder events with a rule event: <b>{c.aiWithRule}</b> / {c.aiEvents}
            </span>
            <span>
              only the autoencoder: <b>{c.aiOnly.length}</b>
            </span>
          </div>
          <div className={styles.columns}>
            {top.length > 0 && (
              <table className={styles.table} data-testid="ai-events">
                <thead>
                  <tr>
                    <th>time</th>
                    <th>score</th>
                    <th>steering (rad)</th>
                    <th>lateral (cm)</th>
                    <th>lane rules</th>
                  </tr>
                </thead>
                <tbody>
                  {top.map(({ e, d, only }) => (
                    <tr key={e.t0}>
                      <td>
                        {formatTime(e.t0)} <span className={styles.muted}>{formatDuration(e.t1 - e.t0)}</span>
                      </td>
                      <td>{e.peak.toFixed(2)}</td>
                      <td>
                        {d.steeringMin?.toFixed(2)}…{d.steeringMax?.toFixed(2)}
                      </td>
                      <td>
                        {d.lateralMinCm?.toFixed(0) ?? '–'}…{d.lateralMaxCm?.toFixed(0) ?? '–'}
                      </td>
                      <td>{only ? <span className={styles.badge}>only AI</span> : [...new Set(d.rules)].join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {result.struggle.length > 0 && (
              <table className={styles.table} data-testid="ai-struggle">
                <thead>
                  <tr>
                    <th>where it struggles (reason)</th>
                    <th>events</th>
                    <th>per min</th>
                  </tr>
                </thead>
                <tbody>
                  {result.struggle.slice(0, 5).map((r) => (
                    <tr key={r.reason}>
                      <td>{r.reason}</td>
                      <td>
                        {r.events} <span className={styles.muted}>in {r.seconds} s</span>
                      </td>
                      <td>{r.perMinute.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className={styles.muted}>
            Model: {label}. Score = reconstruction error ÷ the model&apos;s threshold; above 1 (dashed line) is unusual.
            Ticks below: lane panel rules (orange = jump &gt; 10 cm, grey = lane loss ≥ 0.5 s).
            {input.noState && ' No state column: every row is treated as autonomous.'}
          </div>
        </>
      )}
    </div>
  );
}
