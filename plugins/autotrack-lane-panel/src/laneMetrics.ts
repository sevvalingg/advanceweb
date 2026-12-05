// AutoTrack AI – şerit sapması hesapları (Grafana'dan bağımsız, test edilebilir)
// Developed by Şevval Boyraz

// Pist ve araç ölçüleri (WP8 Test ve Doğrulama Belgesi, 19 Kasım 2026)
export const LANE_WIDTH_CM = 67.5; // bant ortasından bant ortasına
export const CLIP_CM = 30; // şerit ölçümü bu değerde kırpılıyor
export const STEER_LEFT_RAD = 0.31; // ölçülen sola direksiyon sınırı
export const STEER_RIGHT_RAD = -0.26; // ölçülen sağa direksiyon sınırı
const STEER_MARGIN_RAD = 0.01;

/** Bir ölçüm: zaman (ms) ve değer. Değer yoksa (şerit bulunamadı) null. */
export interface Sample {
  t: number;
  v: number | null;
}

const isNum = (v: number | null): v is number => v !== null && Number.isFinite(v);

/** Değerler metre cinsindeyse (hepsi |v| <= 1,5) santimetreye çevirir. */
export function toCm(samples: Sample[]): Sample[] {
  const maxAbs = samples.reduce((m, s) => (isNum(s.v) ? Math.max(m, Math.abs(s.v)) : m), 0);
  const factor = maxAbs > 0 && maxAbs <= 1.5 ? 100 : 1;
  return samples.map((s) => ({ t: s.t, v: isNum(s.v) ? s.v * factor : null }));
}

/**
 * Direksiyon serisinin radyana çevirme çarpanı. Serideki en büyük |değer| 1'den büyükse
 * seri derece kabul edilir (±0,34 rad sınırı derecede ±19,5 eder).
 */
export function radFactor(samples: Sample[]): number {
  const maxAbs = samples.reduce((m, s) => (isNum(s.v) ? Math.max(m, Math.abs(s.v)) : m), 0);
  return maxAbs > 1 ? Math.PI / 180 : 1;
}

/** Direksiyon ölçülen sınıra dayanmış mı? */
export function steeringAtLimit(rad: number): 'left' | 'right' | null {
  if (rad >= STEER_LEFT_RAD - STEER_MARGIN_RAD) {
    return 'left';
  }
  if (rad <= STEER_RIGHT_RAD + STEER_MARGIN_RAD) {
    return 'right';
  }
  return null;
}

/**
 * Zıplamaları bulur: art arda iki geçerli ölçüm arasındaki fark eşikten büyükse
 * ikinci ölçümün indeksini döndürür. 0,3 m/s'de bir karede 10 cm'lik değişim fiziksel olarak imkânsız.
 */
export function findJumps(samples: Sample[], thresholdCm: number): number[] {
  const jumps: number[] = [];
  let prev: number | null = null;
  samples.forEach((s, i) => {
    if (!isNum(s.v)) {
      prev = null; // şerit kaybından sonraki ilk ölçüm zıplama sayılmaz
      return;
    }
    if (prev !== null && Math.abs(s.v - prev) > thresholdCm) {
      jumps.push(i);
    }
    prev = s.v;
  });
  return jumps;
}

/** Şerit kaybı aralığı (ms). */
export interface Span {
  t0: number;
  t1: number;
}

/**
 * Şerit kaybı aralıklarını bulur: en az minMs süren ölçümsüz bölümler.
 * Daha kısa boşluklar (tek tük kaçan kareler) kayıp sayılmaz.
 */
export function laneLossSpans(samples: Sample[], minMs = 500): Span[] {
  const spans: Span[] = [];
  let start: number | null = null;
  samples.forEach((s, i) => {
    const valid = isNum(s.v);
    if (!valid && start === null) {
      start = s.t;
    }
    const end = valid ? s.t : i === samples.length - 1 ? s.t : null;
    if (start !== null && end !== null) {
      if (end - start >= minMs) {
        spans.push({ t0: start, t1: end });
      }
      if (valid) {
        start = null;
      }
    }
  });
  return spans;
}

/** Şerit kaybı sayısı: en az minMs süren ölçümsüz bölümlerin sayısı. */
export function countLaneLosses(samples: Sample[], minMs = 500): number {
  return laneLossSpans(samples, minMs).length;
}

export interface LaneSummary {
  samples: number; // toplam ölçüm
  validPct: number; // şeridin bulunduğu ölçümlerin yüzdesi
  inBandPct: number; // |sapma| < bant olan ölçümlerin yüzdesi (geçerliler içinde)
  meanAbsCm: number;
  rmsCm: number;
  p95Cm: number;
  maxAbsCm: number;
  clippedPct: number; // kırpma sınırına dayanan ölçümlerin yüzdesi
  jumps: number;
  laneLosses: number;
}

/** analyze_run.py'deki sürüş karnesinin tarayıcı versiyonu. Girdi santimetre cinsinden olmalı. */
export function summarize(samples: Sample[], bandCm: number, jumpThresholdCm: number): LaneSummary {
  return summarizeSegments([samples], bandCm, jumpThresholdCm);
}

/**
 * Birden çok kesintisiz bölümün (örneğin yalnızca otonom sürüş anlarının) ortak karnesi.
 * Zıplama ve şerit kaybı her bölümün içinde ayrı aranır; bölümler arası geçişler zıplama sayılmaz.
 */
export function summarizeSegments(segments: Sample[][], bandCm: number, jumpThresholdCm: number): LaneSummary {
  const all = segments.flat();
  const valid = all.map((s) => s.v).filter(isNum);
  const abs = valid.map((v) => Math.abs(v)).sort((a, b) => a - b);
  const n = abs.length;
  const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

  return {
    samples: all.length,
    validPct: pct(n, all.length),
    inBandPct: pct(abs.filter((a) => a < bandCm).length, n),
    meanAbsCm: n ? abs.reduce((a, b) => a + b, 0) / n : 0,
    rmsCm: n ? Math.sqrt(valid.reduce((a, v) => a + v * v, 0) / n) : 0,
    p95Cm: n ? abs[Math.min(n - 1, Math.ceil(n * 0.95) - 1)] : 0,
    maxAbsCm: n ? abs[n - 1] : 0,
    clippedPct: pct(abs.filter((a) => a >= CLIP_CM - 0.5).length, n),
    jumps: segments.reduce((a, seg) => a + findJumps(seg, jumpThresholdCm).length, 0),
    laneLosses: segments.reduce((a, seg) => a + countLaneLosses(seg), 0),
  };
}

/** Bir ölçüm için, zamanı ondan önce ya da aynı olan en son referans değeri (iki işaretçiyle, sıralı veri). */
function alignLatest(samples: Sample[], ref: Sample[]): Array<number | null> {
  let j = -1;
  return samples.map((s) => {
    while (j + 1 < ref.length && ref[j + 1].t <= s.t) {
      j++;
    }
    return j >= 0 ? ref[j].v : null;
  });
}

/**
 * Ölçümleri, active serisi 1 olan kesintisiz bölümlere ayırır (örneğin otonom sürüş anları).
 * active serisi boşsa tüm ölçümler tek bölüm sayılır.
 */
export function splitByActive(samples: Sample[], active: Sample[]): Sample[][] {
  if (!active.length) {
    return [samples];
  }
  const flags = alignLatest(samples, active);
  const segments: Sample[][] = [];
  let cur: Sample[] = [];
  samples.forEach((s, i) => {
    if (flags[i] === 1) {
      cur.push(s);
    } else if (cur.length) {
      segments.push(cur);
      cur = [];
    }
  });
  if (cur.length) {
    segments.push(cur);
  }
  return segments;
}

/**
 * Otonom sürüş serisi (1 = otonom, 0 = değil): durum otonomsa (state ya da state_code serisinden gelen 1)
 * VE sürücü LB ile devralmamışsa (manual ≠ 1). Debug panelindeki AI karşılaştırmasıyla aynı tanım.
 * Durum verisi yoksa yalnızca manual serisine bakılır; ikisi de yoksa boş seri döner (tüm kayıt sayılır).
 */
export function combineActive(stateActive: Sample[], manual: Sample[]): Sample[] {
  if (!stateActive.length) {
    return manual.map((m) => ({ t: m.t, v: m.v === null ? null : m.v === 1 ? 0 : 1 }));
  }
  if (!manual.length) {
    return stateActive;
  }
  const manualAt = alignLatest(stateActive, manual);
  return stateActive.map((s, i) => ({ t: s.t, v: s.v === null ? null : s.v === 1 && manualAt[i] !== 1 ? 1 : 0 }));
}

/** Otonom sürüş durumları (karar düğümünün aracı sürdüğü anlar). */
export const AUTONOMOUS_STATES = ['DRIVE', 'SLOW_DOWN'];
/** Data source'un state_code kodlaması: 0 STOP, 1 DRIVE, 2 SLOW_DOWN, 3 MANUAL_OVERRIDE. */
export const AUTONOMOUS_STATE_CODES = [1, 2];

/** Zaman sırasındaki en yakın ölçümün indeksi (ikili arama). */
export function nearestIndex(samples: Sample[], t: number): number {
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t < t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0 && Math.abs(samples[lo - 1].t - t) < Math.abs(samples[lo].t - t)) {
    return lo - 1;
  }
  return lo;
}

/**
 * Çizgi sayısı 0 olan anlardaki sapma ölçümlerini "şerit yok" (null) yapar.
 * Her sapma ölçümü için, zamanı ondan önce ya da aynı olan en son çizgi sayısına bakılır.
 */
export function maskByLineCount(lane: Sample[], lines: Sample[]): Sample[] {
  if (!lines.length) {
    return lane;
  }
  const counts = alignLatest(lane, lines);
  return lane.map((s, i) => (counts[i] === 0 ? { t: s.t, v: null } : s));
}

/** Grafik için en fazla maxPoints ölçüm bırakır (zıplamaları kaybetmemek için indeksleri korur). */
export function downsample(samples: Sample[], maxPoints: number): Array<Sample & { i: number }> {
  const step = Math.max(1, Math.ceil(samples.length / maxPoints));
  const out: Array<Sample & { i: number }> = [];
  for (let i = 0; i < samples.length; i += step) {
    out.push({ ...samples[i], i });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Analizler: direksiyon tepkisi, çizgi sayısına göre karne, karnenin Markdown hali

/** Pearson korelasyonu; en az 3 çift yoksa ya da değerlerden biri sabitse NaN. */
export function pearson(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) {
    return NaN;
  }
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}

export interface LagCorrelation {
  lagMs: number;
  r: number;
  n: number;
}

/**
 * Direksiyon tepkisi: bir andaki direksiyon komutu ile sapmanın lagMs sonraki değişimi arasındaki korelasyon.
 * Sola direksiyon (+) aracı sola götürür, sapma (+ = araç solda) büyür; yani sağlıklı bir kontrolde r pozitiftir
 * ve tepkinin en güçlü olduğu gecikme, aracın komuta ne kadar sürede cevap verdiğini gösterir.
 * WP8 belgesindeki 16 Kasım ölçümü: 0,5 sn'de r = +0,30. Girdiler: sapma cm, direksiyon herhangi bir birimde.
 */
export function steeringResponse(segments: Sample[][], steer: Sample[], lagsMs: number[]): LagCorrelation[] {
  return lagsMs.map((lagMs) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const seg of segments) {
      const steerAt = alignLatest(seg, steer);
      let j = 0;
      for (let i = 0; i < seg.length; i++) {
        const a = seg[i];
        const s = steerAt[i];
        if (a.v === null || s === null) {
          continue;
        }
        j = Math.max(j, i);
        while (j < seg.length && seg[j].t < a.t + lagMs) {
          j++;
        }
        if (j >= seg.length) {
          break;
        }
        const b = seg[j];
        // Hedef an, gecikmeden en fazla 150 ms sonra olmalı (ölçüm boşluklarında eşleştirme yapılmaz)
        if (b.v === null || b.t - (a.t + lagMs) > 150) {
          continue;
        }
        xs.push(s);
        ys.push(b.v - a.v);
      }
    }
    return { lagMs, r: pearson(xs, ys), n: xs.length };
  });
}

export interface LineCountStat {
  lines: number;
  sharePct: number; // geçerli ölçümler içindeki payı
  meanAbsCm: number;
  over20Pct: number; // |sapma| > 20 cm olan ölçümlerin yüzdesi
  jumps: number;
}

/**
 * Karneyi kameranın gördüğü çizgi sayısına (1 ya da 2) göre ayırır. WP8 belgesinde 20 cm'yi aşan sapmalar
 * tek çizgili karelerde iki çizgililere göre üç kat daha sık görülmüştü; bu tablo aynı soruyu her kayıt için sorar.
 */
export function lineCountBreakdown(segments: Sample[][], lines: Sample[], jumpThresholdCm: number): LineCountStat[] {
  const rows = new Map<number, { abs: number[]; jumps: number }>();
  let valid = 0;
  for (const seg of segments) {
    const counts = alignLatest(seg, lines);
    const jumpSet = new Set(findJumps(seg, jumpThresholdCm));
    seg.forEach((s, i) => {
      const c = counts[i];
      if (s.v === null || c === null || c <= 0) {
        return;
      }
      valid++;
      const row = rows.get(c) ?? { abs: [], jumps: 0 };
      row.abs.push(Math.abs(s.v));
      if (jumpSet.has(i)) {
        row.jumps++;
      }
      rows.set(c, row);
    });
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([lines, row]) => ({
      lines,
      sharePct: valid ? (row.abs.length / valid) * 100 : 0,
      meanAbsCm: row.abs.reduce((a, b) => a + b, 0) / row.abs.length,
      over20Pct: (row.abs.filter((a) => a > 20).length / row.abs.length) * 100,
      jumps: row.jumps,
    }));
}

const md = (v: number, digits = 1) => v.toFixed(digits);

/** Karneyi WP8 belgesine ya da test kâğıdına yapıştırılacak bir Markdown tablosu olarak yazar. */
export function scorecardMarkdown(
  title: string,
  s: LaneSummary,
  bandCm: number,
  byLines: LineCountStat[] = [],
  response?: LagCorrelation
): string {
  const lines = [
    `### ${title}`,
    '',
    '| Ölçüt | Değer |',
    '|---|---|',
    `| Şeritte kalma (< ${bandCm} cm) | %${md(s.inBandPct)} |`,
    `| Şerit bulunma | %${md(s.validPct)} |`,
    `| Ortalama / RMS / %95 / en büyük sapma | ${md(s.meanAbsCm)} / ${md(s.rmsCm)} / ${md(s.p95Cm)} / ${md(s.maxAbsCm)} cm |`,
    `| Kırpma sınırında | %${md(s.clippedPct)} |`,
    `| Zıplama (> 10 cm/kare) | ${s.jumps < 0 ? '– (veri seyreltilmiş)' : s.jumps} |`,
    `| Şerit kaybı (≥ 0,5 sn) | ${s.laneLosses} |`,
  ];
  if (response && Number.isFinite(response.r)) {
    lines.push(`| Direksiyon tepkisi | r = ${md(response.r, 2)}, ${md(response.lagMs / 1000)} sn sonra |`);
  }
  if (byLines.length) {
    lines.push('', '| Görülen çizgi | Süre payı | Ort. sapma | > 20 cm | Zıplama |', '|---|---|---|---|---|');
    for (const b of byLines) {
      lines.push(`| ${b.lines} | %${md(b.sharePct)} | ${md(b.meanAbsCm)} cm | %${md(b.over20Pct)} | ${b.jumps} |`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * Ardışık ölçümler arasındaki ortanca süre (ms). telemetry_node 100 ms'de bir yazar; bundan çok daha büyükse veri
 * Grafana'nın "Max data points" sınırı yüzünden seyreltilmiştir ve zıplama ile direksiyon tepkisi anlamsızlaşır.
 */
export function medianIntervalMs(samples: Sample[]): number {
  const d: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    d.push(samples[i].t - samples[i - 1].t);
  }
  if (!d.length) {
    return 0;
  }
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}

/** Bu süreden seyrek ölçümlerde zıplama ve direksiyon tepkisi hesaplanmaz. */
export const SPARSE_INTERVAL_MS = 250;
