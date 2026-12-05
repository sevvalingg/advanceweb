import React, { useRef, useState } from 'react';
import { DataFrame, Field, FieldType, GrafanaTheme2, PanelProps, getFieldDisplayName } from '@grafana/data';
import { Button, useStyles2, useTheme2 } from '@grafana/ui';
import { css } from '@emotion/css';
import { SimpleOptions } from 'types';
import {
  AUTONOMOUS_STATES,
  AUTONOMOUS_STATE_CODES,
  CLIP_CM,
  combineActive,
  LANE_WIDTH_CM,
  Sample,
  Span,
  downsample,
  findJumps,
  laneLossSpans,
  lineCountBreakdown,
  maskByLineCount,
  medianIntervalMs,
  SPARSE_INTERVAL_MS,
  nearestIndex,
  radFactor,
  scorecardMarkdown,
  splitByActive,
  steeringAtLimit,
  steeringResponse,
  summarizeSegments,
  toCm,
} from '../laneMetrics';

interface Props extends PanelProps<SimpleOptions> {}

interface Signal {
  name: string;
  samples: Sample[];
}

interface TextSignal {
  name: string;
  samples: Array<{ t: number; s: string | null }>;
}

// Zamanı veren sütunlar: Grafana zaman alanı yoksa telemetry_node'un t_s (saniye) ya da time_ms sütunu
const TIME_COLUMNS: Record<string, number> = { t_s: 1000, time_ms: 1 };

/**
 * Tüm veri serilerindeki sayısal ve metin alanlarını zamanlarıyla birlikte okur.
 * İki veri yolunu da destekler: AutoTrack telemetry data source (her topic ayrı seri, Grafana zaman alanı)
 * ve TestData "CSV content" (tek seri, telemetry_node sütunları, zaman t_s sütununda).
 */
function readData(frames: DataFrame[]): { numeric: Signal[]; text: TextSignal[] } {
  const numeric: Signal[] = [];
  const text: TextSignal[] = [];
  for (const frame of frames) {
    const timeField = frame.fields.find((f) => f.type === FieldType.time);
    const timeCol = timeField ? undefined : frame.fields.find((f) => f.name in TIME_COLUMNS);
    const timeAt = (i: number): number => {
      if (timeField) {
        return Number(timeField.values[i]);
      }
      if (timeCol) {
        return Number(timeCol.values[i]) * TIME_COLUMNS[timeCol.name];
      }
      return i * 100; // telemetry_node: satır başına 100 ms
    };
    for (const field of frame.fields) {
      if (field === timeField || field === timeCol) {
        continue;
      }
      const name = getFieldDisplayName(field, frame, frames);
      if (field.type === FieldType.number) {
        numeric.push({ name, samples: readNumbers(field, timeAt) });
      } else if (field.type === FieldType.string) {
        const samples = [];
        for (let i = 0; i < field.values.length; i++) {
          const raw = field.values[i];
          samples.push({ t: timeAt(i), s: typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null });
        }
        text.push({ name, samples });
      }
    }
  }
  return { numeric, text };
}

function readNumbers(field: Field, timeAt: (i: number) => number): Sample[] {
  const samples: Sample[] = [];
  for (let i = 0; i < field.values.length; i++) {
    const raw = field.values[i];
    samples.push({ t: timeAt(i), v: typeof raw === 'number' && Number.isFinite(raw) ? raw : null });
  }
  return samples;
}

/** Dashboard olayları (annotation): AutoTrack data source'unun durum değişimleri ve tespitleri gibi. */
interface PanelEvent {
  t: number;
  title: string;
  text: string;
}

function readEvents(frames: DataFrame[] | undefined): PanelEvent[] {
  const out: PanelEvent[] = [];
  for (const frame of frames ?? []) {
    const byName = (n: string) => frame.fields.find((f) => f.name === n);
    const time = byName('time');
    if (!time) {
      continue;
    }
    const title = byName('title');
    const text = byName('text');
    for (let i = 0; i < time.values.length; i++) {
      const t = Number(time.values[i]);
      const ttl = String(title?.values[i] ?? '');
      // Şerit kaybını panel kendisi çiziyor (gri alanlar); aynısını işaret olarak tekrar etme
      if (Number.isFinite(t) && !/lane lost/i.test(ttl)) {
        out.push({ t, title: ttl, text: String(text?.values[i] ?? '') });
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Verilen zamandan önceki ya da o andaki son geçerli değer. */
const valueAt = (samples: Sample[], t: number): number | null => {
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].t <= t && samples[i].v !== null) {
      return samples[i].v;
    }
  }
  return null;
};

// Önce ortak formattaki kesin sütun adına, sonra data source'un okunur etiketine, en son genel adlara bakar
function pick<T extends { name: string }>(signals: T[], patterns: RegExp[]): T | undefined {
  for (const p of patterns) {
    const found = signals.find((s) => p.test(s.name));
    if (found) {
      return found;
    }
  }
  return undefined;
}

const fmt = (v: number, digits = 1) =>
  v.toLocaleString('tr-TR', { maximumFractionDigits: digits, minimumFractionDigits: digits });

const isEpoch = (t: number) => t > 1e11; // 1973'ten sonrası: gerçek saat; değilse kayıt başından beri geçen süre

const formatTime = (t: number) => (isEpoch(t) ? new Date(t).toLocaleTimeString('tr-TR') : `${fmt(t / 1000)} sn`);

// ---------- Şerit sapması grafiği ----------
const Y_RANGE_CM = 40;
const CHART_W = 1000;
const CHART_H = 200;
const ZOOM_HALF_MS = 5000;

const LaneChart = ({
  samples,
  lines,
  jumps,
  losses,
  events,
  bandCm,
  theme,
  onPick,
}: {
  samples: Sample[];
  lines: Sample[];
  jumps: number[];
  losses: Span[];
  events: PanelEvent[];
  bandCm: number;
  theme: GrafanaTheme2;
  onPick: (t: number) => void;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [hoverT, setHoverT] = useState<number | null>(null);
  if (samples.length < 2) {
    return null;
  }
  const t0 = samples[0].t;
  const t1 = samples[samples.length - 1].t;
  const span = t1 - t0 || 1;
  const x = (t: number) => ((t - t0) / span) * CHART_W;
  const y = (v: number) => ((Y_RANGE_CM - Math.max(-Y_RANGE_CM, Math.min(Y_RANGE_CM, v))) / (2 * Y_RANGE_CM)) * CHART_H;

  const tAtClient = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || r.width === 0) {
      return t0;
    }
    return t0 + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * span;
  };

  // Tıklanan yer bir zıplamaya ya da şerit kaybına yakınsa onu seç
  const snap = (t: number) => {
    const tol = span * 0.01;
    const jump = jumps.find((i) => Math.abs(samples[i].t - t) <= tol);
    if (jump !== undefined) {
      return samples[jump].t;
    }
    const loss = losses.find((l) => t >= l.t0 - tol && t <= l.t1 + tol);
    return loss ? (loss.t0 + loss.t1) / 2 : t;
  };

  // Kısa boşlukları çizgiyle birleştir, uzun şerit kayıplarında çizgiyi kes. Uzun kayıtlarda grafik seyreltildiği
  // için birleştirme eşiği seyreltme adımına göre büyür (yoksa 25 dakikalık kayıtta çizgi hiç çizilmez).
  const shown = downsample(samples, 1500);
  const stepMs = (span / Math.max(1, samples.length - 1)) * Math.ceil(samples.length / 1500);
  const joinMs = Math.max(500, stepMs * 1.5);
  let path = '';
  let lastT: number | null = null;
  for (const s of shown) {
    if (s.v === null) {
      continue;
    }
    const join = lastT !== null && s.t - lastT < joinMs;
    path += `${join ? 'L' : 'M'}${x(s.t).toFixed(1)},${y(s.v).toFixed(1)} `;
    lastT = s.t;
  }

  const hLine = (v: number, color: string, dash?: string) => (
    <line
      x1={0}
      x2={CHART_W}
      y1={y(v)}
      y2={y(v)}
      stroke={color}
      strokeDasharray={dash}
      vectorEffect="non-scaling-stroke"
    />
  );
  const label = (v: number, text: string, right = false) => (
    <span
      style={{
        position: 'absolute',
        [right ? 'right' : 'left']: 4,
        top: `calc(${(y(v) / CHART_H) * 100}% - 8px)`,
        fontSize: 10,
        color: theme.colors.text.secondary,
        pointerEvents: 'none',
      }}
    >
      {text}
    </span>
  );
  const half = LANE_WIDTH_CM / 2;

  const hoverIdx = hoverT === null ? null : nearestIndex(samples, hoverT);
  const hoverSample = hoverIdx === null ? null : samples[hoverIdx];
  const hoverLines = hoverSample === null ? null : valueAt(lines, hoverSample.t);
  const hoverLeftPct = hoverSample === null ? 0 : (x(hoverSample.t) / CHART_W) * 100;
  const hoverEvents =
    hoverSample === null ? [] : events.filter((ev) => Math.abs(ev.t - hoverSample.t) <= Math.max(300, span * 0.005));

  return (
    <div
      ref={ref}
      data-testid="lane-chart"
      style={{ position: 'relative', width: '100%', height: CHART_H, cursor: 'zoom-in' }}
      onMouseMove={(e) => setHoverT(tAtClient(e.clientX))}
      onMouseLeave={() => setHoverT(null)}
      onClick={(e) => onPick(snap(tAtClient(e.clientX)))}
    >
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" width="100%" height={CHART_H}>
        <rect
          x={0}
          width={CHART_W}
          y={y(bandCm)}
          height={y(-bandCm) - y(bandCm)}
          fill={theme.colors.success.main}
          opacity={0.12}
        />
        {losses.map((l) => (
          <rect
            key={l.t0}
            x={x(l.t0)}
            width={Math.max(1, x(l.t1) - x(l.t0))}
            y={0}
            height={CHART_H}
            fill={theme.colors.text.disabled}
            opacity={0.25}
          />
        ))}
        {hLine(half, theme.colors.text.primary, '6 4')}
        {hLine(-half, theme.colors.text.primary, '6 4')}
        {hLine(CLIP_CM, theme.colors.warning.main, '2 3')}
        {hLine(-CLIP_CM, theme.colors.warning.main, '2 3')}
        {hLine(0, theme.colors.border.medium)}
        {jumps.map((i) => (
          <line
            key={i}
            x1={x(samples[i].t)}
            x2={x(samples[i].t)}
            y1={0}
            y2={CHART_H}
            stroke={theme.colors.error.main}
            opacity={0.45}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path
          d={path}
          fill="none"
          stroke={theme.colors.primary.main}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
        {hoverSample && (
          <line
            x1={x(hoverSample.t)}
            x2={x(hoverSample.t)}
            y1={0}
            y2={CHART_H}
            stroke={theme.colors.text.primary}
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {label(half, 'şerit kenarı')}
      {label(CLIP_CM, 'kırpma ±30', true)}
      {label(0, '0')}
      {hoverSample && (
        <div
          data-testid="lane-chart-tooltip"
          style={{
            position: 'absolute',
            top: 4,
            left: hoverLeftPct > 60 ? undefined : `calc(${hoverLeftPct}% + 8px)`,
            right: hoverLeftPct > 60 ? `calc(${100 - hoverLeftPct}% + 8px)` : undefined,
            background: theme.colors.background.primary,
            border: `1px solid ${theme.colors.border.medium}`,
            borderRadius: theme.shape.radius.default,
            padding: '2px 6px',
            fontSize: 11,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          {formatTime(hoverSample.t)} · {hoverSample.v === null ? 'şerit yok' : `${fmt(hoverSample.v)} cm`}
          {hoverLines === null ? '' : ` · ${hoverLines} çizgi`}
          {hoverEvents.slice(0, 2).map((ev, i) => (
            <div key={i}>{ev.title}</div>
          ))}
        </div>
      )}
    </div>
  );
};

// ---------- Yukarıdan görünüş ----------
const TopDown = ({
  offsetCm,
  headingRad,
  bandCm,
  theme,
}: {
  offsetCm: number | null;
  headingRad: number | null;
  bandCm: number;
  theme: GrafanaTheme2;
}) => {
  const half = LANE_WIDTH_CM / 2;
  const tape = 5.5;
  const carW = 20;
  const carL = 34;
  const color =
    offsetCm === null
      ? theme.colors.text.disabled
      : Math.abs(offsetCm) < bandCm
        ? theme.colors.success.main
        : Math.abs(offsetCm) < CLIP_CM
          ? theme.colors.warning.main
          : theme.colors.error.main;
  // Pozitif sapma = araç solda, bu yüzden çizimde x ekseni ters
  const cx = offsetCm === null ? 0 : -Math.max(-half, Math.min(half, offsetCm));
  // Pozitif açı = sola; SVG'de saat yönü pozitif olduğu için işaret ters. ±60° ile sınırlı.
  const rot = headingRad === null ? 0 : Math.max(-60, Math.min(60, (-headingRad * 180) / Math.PI));

  return (
    <svg viewBox="-48 0 96 110" width="100%" height={170}>
      <rect x={-half - tape / 2} y={0} width={tape} height={110} fill={theme.colors.text.primary} opacity={0.8} />
      <rect x={half - tape / 2} y={0} width={tape} height={110} fill={theme.colors.text.primary} opacity={0.8} />
      <line
        x1={0}
        x2={0}
        y1={0}
        y2={110}
        stroke={theme.colors.text.secondary}
        strokeDasharray="4 4"
        strokeWidth={0.6}
      />
      {offsetCm === null ? (
        <text x={0} y={58} textAnchor="middle" fontSize={7} fill={theme.colors.text.secondary}>
          Şerit bulunamadı
        </text>
      ) : (
        <g transform={`translate(${cx}, 55) rotate(${rot})`}>
          <rect x={-carW / 2} y={-carL / 2} width={carW} height={carL} rx={3} fill={color} opacity={0.85} />
          <polygon points={`0,${-carL / 2 - 5} -4,${-carL / 2} 4,${-carL / 2}`} fill={color} />
        </g>
      )}
    </svg>
  );
};

// ---------- Direksiyon simidi ----------
const SteeringWheel = ({ rad, color }: { rad: number; color: string }) => {
  // Sola artı radyan; SVG'de saat yönü artı olduğu için işaret ters. Görünür olsun diye 3 katı.
  const deg = (-rad * 180 * 3) / Math.PI;
  return (
    <svg viewBox="-50 -50 100 100" width={80} height={80}>
      <g transform={`rotate(${deg})`}>
        <circle r={40} fill="none" stroke={color} strokeWidth={7} />
        <line x1={-40} y1={0} x2={40} y2={0} stroke={color} strokeWidth={6} />
        <line x1={0} y1={0} x2={0} y2={40} stroke={color} strokeWidth={6} />
        <circle cx={0} cy={-40} r={6} fill="#f2495c" />
      </g>
    </svg>
  );
};

// ---------- Direksiyon tepkisi çubukları ----------
const ResponseBars = ({
  response,
  best,
  theme,
}: {
  response: Array<{ lagMs: number; r: number }>;
  best?: { lagMs: number };
  theme: GrafanaTheme2;
}) => {
  const W = 320;
  const H = 70;
  const bw = W / response.length;
  // Korelasyonlar genelde küçük (0,2–0,4); çubuklar görünsün diye ölçek en büyük |r|'ye göre (en az 0,3)
  const scale = Math.max(0.3, ...response.filter((r) => Number.isFinite(r.r)).map((r) => Math.abs(r.r)));
  const y = (r: number) => H / 2 - (Math.max(-scale, Math.min(scale, r)) / scale) * (H / 2);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none">
        <line
          x1={0}
          x2={W}
          y1={H / 2}
          y2={H / 2}
          stroke={theme.colors.border.medium}
          vectorEffect="non-scaling-stroke"
        />
        {response.map((r, i) =>
          Number.isFinite(r.r) ? (
            <rect
              key={r.lagMs}
              x={i * bw + 1}
              width={bw - 2}
              y={Math.min(y(r.r), H / 2)}
              height={Math.abs(y(r.r) - H / 2)}
              fill={best && r.lagMs === best.lagMs ? theme.colors.success.main : theme.colors.primary.main}
              opacity={best && r.lagMs === best.lagMs ? 1 : 0.6}
            />
          ) : null
        )}
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 10,
          color: theme.colors.text.secondary,
        }}
      >
        <span>0 sn</span>
        <span>gecikme →</span>
        <span>{fmt(response[response.length - 1].lagMs / 1000)} sn</span>
      </div>
    </div>
  );
};

export const SimplePanel: React.FC<Props> = ({ data, width, height, options, onChangeTimeRange }) => {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const [zoom, setZoom] = useState<{ from: number; to: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const bandCm = options.goodBandCm ?? 10;
  const jumpCm = options.jumpThresholdCm ?? 10;

  const { numeric, text } = readData(data.series);
  // Ortak veri formatı (docs/data-format.md): telemetry_node sütun adları ve telemetry data source etiketleri
  const laneSig = pick(numeric, [/\blateral_error_m\b/i, /lateral|lane.?error|sapma|offset|deviation/i]);
  const headingSig = pick(numeric, [/\bheading_error_rad\b/i, /heading/i]);
  const linesSig = pick(numeric, [/\bline_count\b/i, /lines seen|line.?count|çizgi/i]);
  const speedSig = pick(numeric, [
    /\bspeed_out\b/i,
    /speed after limiter/i,
    /\bspeed_cmd\b/i,
    /speed command/i,
    /^(?!.*odom).*(speed|hız|hiz)/i,
  ]);
  const steerSig = pick(numeric, [/\bsteering_cmd\b/i, /steer|direksiyon/i]);
  const stateText = pick(text, [/^state$/i]);
  const stateCode = pick(numeric, [/\bstate_code\b/i, /^state \(/i]);
  const manualSig = pick(numeric, [/^manual$/i, /\bmanual_active\b/i, /manual control/i]);

  // Otonom sürüş anları: durum DRIVE / SLOW_DOWN (state metni ya da state_code) ve sürücü devralmamış (manual ≠ 1)
  const stateActive: Sample[] = stateText
    ? stateText.samples.map((s) => ({ t: s.t, v: s.s === null ? null : AUTONOMOUS_STATES.includes(s.s) ? 1 : 0 }))
    : stateCode
      ? stateCode.samples.map((s) => ({
          t: s.t,
          v: s.v === null ? null : AUTONOMOUS_STATE_CODES.includes(s.v) ? 1 : 0,
        }))
      : [];
  const active = combineActive(stateActive, manualSig ? manualSig.samples : []);

  // Sapma: pozitif = araç şerit ortasının solunda. Çizgi görülmeyen anlar "şerit yok".
  const sign = options.invertOffset ? -1 : 1;
  const laneAll = laneSig
    ? maskByLineCount(toCm(laneSig.samples), linesSig ? linesSig.samples : []).map((s) => ({
        t: s.t,
        v: s.v === null ? null : sign * s.v,
      }))
    : [];
  const lane = zoom ? laneAll.filter((s) => s.t >= zoom.from && s.t <= zoom.to) : laneAll;
  const endT = lane.length ? lane[lane.length - 1].t : Infinity;

  // Grafana uzun aralıklarda veriyi seyreltir (Max data points); o zaman ardışık iki ölçüm arasında saniyeler olur
  // ve zıplama ile direksiyon tepkisi ölçüm hatasını değil seyreltmeyi gösterir. Bu durumda ikisini hesaplamıyoruz.
  const intervalMs = medianIntervalMs(lane);
  const sparse = intervalMs > SPARSE_INTERVAL_MS;
  const jumps = sparse ? [] : findJumps(lane, jumpCm);
  const losses = laneLossSpans(lane, 500);
  const useActive = options.autonomousOnly !== false && active.length > 0;
  const segments = useActive ? splitByActive(lane, active) : [lane];
  const activeSeconds =
    segments.reduce((a, seg) => a + (seg.length > 1 ? seg[seg.length - 1].t - seg[0].t : 0), 0) / 1000;
  const rawSummary = lane.length ? summarizeSegments(segments, bandCm, jumpCm) : null;
  const summary = rawSummary && sparse ? { ...rawSummary, jumps: -1 } : rawSummary;
  const events = readEvents(data.annotations);

  // Analizler: direksiyon tepkisi (0–1,5 sn gecikme) ve çizgi sayısına göre karne
  const lags = Array.from({ length: 16 }, (_, i) => i * 100);
  const response = steerSig && lane.length && !sparse ? steeringResponse(segments, steerSig.samples, lags) : [];
  const usable = response.filter((r) => Number.isFinite(r.r) && r.n >= 30);
  const bestResponse = usable.length ? usable.reduce((a, b) => (b.r > a.r ? b : a)) : undefined;
  const byLines =
    linesSig && lane.length ? lineCountBreakdown(segments, linesSig.samples, sparse ? Infinity : jumpCm) : [];

  const copyScorecard = async () => {
    if (!summary) {
      return;
    }
    const title = `Lane panel karnesi${useActive ? ' (yalnızca otonom sürüş)' : ''}`;
    try {
      await navigator.clipboard.writeText(scorecardMarkdown(title, summary, bandCm, byLines, bestResponse));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const laneNow = lane.length ? lane[lane.length - 1].v : null;
  const headingRaw = headingSig ? valueAt(headingSig.samples, endT) : null;
  const headingRad = headingRaw === null || !headingSig ? null : sign * headingRaw * radFactor(headingSig.samples);
  const linesNow = linesSig ? valueAt(linesSig.samples, endT) : null;
  const speed = speedSig ? valueAt(speedSig.samples, endT) : null;
  const steerRaw = steerSig ? valueAt(steerSig.samples, endT) : null;
  const steerRad = steerRaw === null || !steerSig ? null : steerRaw * radFactor(steerSig.samples);
  const limit = steerRad === null ? null : steeringAtLimit(steerRad);

  // Tıklama: gerçek saatli veride dashboard'un zaman aralığını (tüm paneller), kayıt içi zamanda yalnız bu paneli yakınlaştır
  const onPick = (t: number) => {
    const range = { from: t - ZOOM_HALF_MS, to: t + ZOOM_HALF_MS };
    if (isEpoch(t)) {
      onChangeTimeRange(range);
    } else {
      setZoom(range);
    }
  };

  const laneColor =
    laneNow === null
      ? theme.colors.text.disabled
      : Math.abs(laneNow) < bandCm
        ? theme.colors.success.text
        : Math.abs(laneNow) < CLIP_CM
          ? theme.colors.warning.text
          : theme.colors.error.text;

  const tile = (labelText: string, value: string, good?: boolean) => (
    <div className={styles.tile}>
      <div className={styles.tileLabel}>{labelText}</div>
      <div
        className={styles.tileValue}
        style={good === undefined ? undefined : { color: good ? theme.colors.success.text : theme.colors.warning.text }}
      >
        {value}
      </div>
    </div>
  );

  return (
    <div className={styles.wrapper} style={{ width, height }}>
      {/* Anlık değerler */}
      <div className={styles.row}>
        <div className={styles.card}>
          <div className={styles.title}>Şerit sapması</div>
          {laneSig ? (
            <div className={styles.big} style={{ color: laneColor }}>
              {laneNow === null ? 'Şerit yok' : `${fmt(laneNow)} cm`}
            </div>
          ) : (
            <div className={styles.empty}>Sapma verisi yok</div>
          )}
          {laneSig && (
            <div className={styles.sub}>
              {laneNow === null ? '' : laneNow > 0 ? 'Araç solda · ' : laneNow < 0 ? 'Araç sağda · ' : ''}
              {linesNow === null ? '' : `${linesNow} çizgi görülüyor`}
            </div>
          )}
        </div>
        <div className={styles.card}>
          <div className={styles.title}>Hız</div>
          <div className={styles.big}>{speed === null ? '–' : `${fmt(speed, 2)} m/s`}</div>
        </div>
        <div className={styles.card} style={limit ? { outline: `2px solid ${theme.colors.warning.main}` } : undefined}>
          <div className={styles.title}>Direksiyon</div>
          {steerRad === null ? (
            <div className={styles.empty}>Direksiyon verisi yok</div>
          ) : (
            <div className={styles.steer}>
              <SteeringWheel rad={steerRad} color={limit ? theme.colors.warning.main : theme.colors.primary.main} />
              <div>
                <div className={styles.big}>{fmt(steerRad, 2)} rad</div>
                <div className={styles.sub}>
                  {limit ? `Sınırda (${limit === 'left' ? 'sol' : 'sağ'})` : `${fmt((steerRad * 180) / Math.PI)}°`}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Grafik ve yukarıdan görünüş */}
      {laneSig && (
        <div className={styles.chartRow}>
          <div className={styles.card}>
            <div className={styles.chartHeader}>
              <div className={styles.title}>
                Sapma (cm) · yeşil bant ±{bandCm} cm · kırmızı: {jumps.length} zıplama (&gt;{jumpCm} cm/kare) · gri:
                şerit kaybı (≥ 0,5 sn) · tıkla: o ana yakınlaş
              </div>
              {zoom && (
                <Button size="sm" variant="secondary" icon="search-minus" onClick={() => setZoom(null)}>
                  Tümünü göster
                </Button>
              )}
            </div>
            {sparse && (
              <div className={styles.warning} data-testid="lane-sparse-warning">
                Veri seyreltilmiş (ölçümler arası ~{fmt(intervalMs / 1000)} sn, kayıtta 0,1 sn): zıplama ve direksiyon
                tepkisi hesaplanmadı. Zaman aralığını daraltın ya da panelin Query options → Max data points değerini
                artırın.
              </div>
            )}
            <LaneChart
              samples={lane}
              lines={linesSig ? linesSig.samples : []}
              jumps={jumps}
              losses={losses}
              events={events}
              bandCm={bandCm}
              theme={theme}
              onPick={onPick}
            />
          </div>
          <div className={styles.card}>
            <div className={styles.title}>Yukarıdan görünüş · şerit {fmt(LANE_WIDTH_CM)} cm</div>
            <TopDown
              offsetCm={laneNow}
              headingRad={laneNow === null ? null : headingRad}
              bandCm={bandCm}
              theme={theme}
            />
          </div>
        </div>
      )}

      {/* Sürüş karnesi */}
      {summary && (
        <div className={styles.card}>
          <div className={styles.chartHeader}>
            <div className={styles.title}>
              Sürüş karnesi ·{' '}
              {useActive
                ? `yalnızca otonom sürüş (DRIVE / SLOW_DOWN, devralma yok), ${fmt(activeSeconds, 0)} sn`
                : active.length
                  ? 'tüm kayıt'
                  : 'tüm kayıt (durum verisi yok)'}
              {zoom ? ' · yakınlaştırılmış aralık' : ''}
            </div>
            <Button size="sm" variant="secondary" icon={copied ? 'check' : 'copy'} onClick={copyScorecard}>
              {copied ? 'Kopyalandı' : 'Karneyi kopyala'}
            </Button>
          </div>
          <div className={styles.tiles}>
            {tile(`Şeritte kalma (< ${bandCm} cm)`, `%${fmt(summary.inBandPct)}`, summary.inBandPct >= 80)}
            {tile('Şerit bulunma', `%${fmt(summary.validPct)}`, summary.validPct >= 95)}
            {tile('Ortalama |sapma|', `${fmt(summary.meanAbsCm)} cm`)}
            {tile('RMS', `${fmt(summary.rmsCm)} cm`)}
            {tile('%95', `${fmt(summary.p95Cm)} cm`)}
            {tile('En büyük', `${fmt(summary.maxAbsCm)} cm`)}
            {tile('Kırpmada', `%${fmt(summary.clippedPct)}`, summary.clippedPct < 5)}
            {tile(
              'Zıplama',
              summary.jumps < 0 ? '–' : `${summary.jumps}`,
              summary.jumps < 0 ? undefined : summary.jumps === 0
            )}
            {tile('Şerit kaybı (≥ 0,5 sn)', `${summary.laneLosses}`, summary.laneLosses === 0)}
          </div>
        </div>
      )}

      {/* Analizler */}
      {summary && (bestResponse || byLines.length > 0) && (
        <div className={styles.chartRow}>
          {response.length > 0 && (
            <div className={styles.card} data-testid="lane-steering-response">
              <div className={styles.title}>
                Direksiyon tepkisi · direksiyon komutu ile sapmanın sonraki değişimi arasındaki korelasyon
              </div>
              <ResponseBars response={response} best={bestResponse} theme={theme} />
              <div className={styles.sub}>
                {bestResponse
                  ? `En güçlü tepki ${fmt(bestResponse.lagMs / 1000)} sn sonra: r = ${fmt(bestResponse.r, 2)} (${bestResponse.n} ölçüm). ${
                      bestResponse.r > 0.2
                        ? 'Araç direksiyona beklenen yönde cevap veriyor.'
                        : bestResponse.r > 0
                          ? 'Tepki zayıf: sapma ölçümündeki gürültü direksiyonun etkisini örtüyor olabilir.'
                          : 'Beklenen yönde tepki yok: işaret kuralını ya da ölçümü kontrol edin.'
                    }`
                  : 'Hesap için yeterli otonom sürüş verisi yok.'}
              </div>
            </div>
          )}
          {byLines.length > 0 && (
            <div className={styles.card} data-testid="lane-line-breakdown">
              <div className={styles.title}>Görülen çizgi sayısına göre</div>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Çizgi</th>
                    <th>Süre</th>
                    <th>Ort.</th>
                    <th>&gt; 20 cm</th>
                    <th>Zıplama</th>
                  </tr>
                </thead>
                <tbody>
                  {byLines.map((b) => (
                    <tr key={b.lines}>
                      <td>{b.lines}</td>
                      <td>%{fmt(b.sharePct, 0)}</td>
                      <td>{fmt(b.meanAbsCm)} cm</td>
                      <td>%{fmt(b.over20Pct, 0)}</td>
                      <td>{b.jumps}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className={styles.footer} data-testid="lane-panel-developer">
        Developed by Şevval Boyraz · AutoTrack AI · Fall 2026
      </div>
    </div>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  wrapper: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    overflow: auto;
  `,
  row: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: ${theme.spacing(1)};
  `,
  chartRow: css`
    display: grid;
    grid-template-columns: minmax(0, 3fr) minmax(160px, 1fr);
    gap: ${theme.spacing(1)};
    @media (max-width: 700px) {
      grid-template-columns: 1fr;
    }
  `,
  chartHeader: css`
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: ${theme.spacing(1)};
  `,
  card: css`
    background: ${theme.colors.background.secondary};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(1, 1.5)};
    min-width: 0;
  `,
  title: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  big: css`
    font-size: 24px;
    font-weight: ${theme.typography.fontWeightMedium};
    font-variant-numeric: tabular-nums;
  `,
  sub: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  steer: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1.5)};
  `,
  empty: css`
    color: ${theme.colors.text.disabled};
    padding: ${theme.spacing(1, 0)};
  `,
  tiles: css`
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
    gap: ${theme.spacing(1)};
  `,
  tile: css`
    background: ${theme.colors.background.canvas};
    border-radius: ${theme.shape.radius.default};
    padding: ${theme.spacing(0.75, 1)};
  `,
  tileLabel: css`
    color: ${theme.colors.text.secondary};
    font-size: 11px;
  `,
  tileValue: css`
    font-size: 18px;
    font-weight: ${theme.typography.fontWeightMedium};
    font-variant-numeric: tabular-nums;
  `,
  warning: css`
    color: ${theme.colors.warning.text};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin-bottom: ${theme.spacing(0.5)};
  `,
  table: css`
    width: 100%;
    border-collapse: collapse;
    font-size: ${theme.typography.bodySmall.fontSize};
    font-variant-numeric: tabular-nums;
    th,
    td {
      text-align: left;
      padding: ${theme.spacing(0.25, 0.75)};
      border-bottom: 1px solid ${theme.colors.border.weak};
    }
    th {
      color: ${theme.colors.text.secondary};
      font-weight: normal;
    }
  `,
  footer: css`
    text-align: right;
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
