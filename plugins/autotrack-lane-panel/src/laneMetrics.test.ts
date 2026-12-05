import {
  combineActive,
  medianIntervalMs,
  lineCountBreakdown,
  pearson,
  scorecardMarkdown,
  steeringResponse,
  countLaneLosses,
  findJumps,
  maskByLineCount,
  nearestIndex,
  radFactor,
  Sample,
  splitByActive,
  steeringAtLimit,
  summarize,
  summarizeSegments,
  toCm,
} from './laneMetrics';

const s = (values: Array<number | null>): Sample[] => values.map((v, i) => ({ t: i * 66, v }));

describe('toCm', () => {
  it('metre değerlerini santimetreye çevirir', () => {
    expect(toCm(s([0.1, -0.3])).map((x) => x.v)).toEqual([10, -30]);
  });
  it('zaten santimetre olan değerlere dokunmaz', () => {
    expect(toCm(s([12, -25])).map((x) => x.v)).toEqual([12, -25]);
  });
  it('eksik ölçümleri null bırakır', () => {
    expect(toCm(s([0.1, null])).map((x) => x.v)).toEqual([10, null]);
  });
});

describe('radFactor ve steeringAtLimit', () => {
  it('derece serisini tanır, küçük derece değerlerini radyan sanmaz', () => {
    expect(radFactor(s([0.5, 18, -12]))).toBeCloseTo(Math.PI / 180);
    expect(radFactor(s([0.2, -0.3]))).toBe(1);
  });
  it('ölçülen sınırları tanır', () => {
    expect(steeringAtLimit(0.31)).toBe('left');
    expect(steeringAtLimit(-0.26)).toBe('right');
    expect(steeringAtLimit(0.1)).toBeNull();
  });
});

describe('findJumps', () => {
  it('bir karede eşikten büyük değişimi bulur', () => {
    expect(findJumps(s([0, 2, 25, 24, 3]), 10)).toEqual([2, 4]);
  });
  it('şerit kaybından sonraki ilk ölçümü zıplama saymaz', () => {
    expect(findJumps(s([0, null, 25]), 10)).toEqual([]);
  });
});

describe('countLaneLosses', () => {
  // s() örnekleri 66 ms arayla üretir
  it('kısa boşlukları değil, en az 500 ms süren kayıpları sayar', () => {
    const v = [1, null, 2, ...Array(10).fill(null), 3];
    expect(countLaneLosses(s(v))).toBe(1);
  });
  it('eşik verilirse ona göre sayar', () => {
    expect(countLaneLosses(s([1, null, null, 2, null, 3]), 0)).toBe(2);
  });
});

describe('summarize', () => {
  it('sürüş karnesini hesaplar', () => {
    const r = summarize(s([5, -5, 20, null, 30]), 10, 10);
    expect(r.samples).toBe(5);
    expect(r.validPct).toBe(80);
    expect(r.inBandPct).toBe(50);
    expect(r.maxAbsCm).toBe(30);
    expect(r.meanAbsCm).toBe(15);
    expect(r.clippedPct).toBe(25);
    expect(r.jumps).toBe(1); // -5→20 zıplama; 5→-5 değil (fark 10, eşikten büyük değil)
    expect(r.laneLosses).toBe(0); // tek karelik boşluk kayıp sayılmaz
  });
  it('boş veride hata vermez', () => {
    expect(summarize([], 10, 10).rmsCm).toBe(0);
  });
});

describe('maskByLineCount', () => {
  it('çizgi sayısı 0 olan anlardaki ölçümü şerit yok sayar', () => {
    const lane = s([0.1, 0.2, 0.0, 0.1]);
    const lines = s([2, 1, 0, 2]);
    expect(maskByLineCount(lane, lines).map((x) => x.v)).toEqual([0.1, 0.2, null, 0.1]);
  });
  it('çizgi sayısı yoksa ölçümlere dokunmaz', () => {
    expect(maskByLineCount(s([0.1]), []).map((x) => x.v)).toEqual([0.1]);
  });
});

describe('splitByActive', () => {
  it('yalnızca otonom anları kesintisiz bölümlere ayırır', () => {
    const lane = s([1, 2, 3, 4, 5, 6]);
    const active = s([1, 1, 0, 0, 1, 1]);
    expect(splitByActive(lane, active).map((seg) => seg.map((x) => x.v))).toEqual([
      [1, 2],
      [5, 6],
    ]);
  });
  it('durum verisi yoksa tüm kaydı tek bölüm sayar', () => {
    expect(splitByActive(s([1, 2]), [])).toHaveLength(1);
  });
});

describe('summarizeSegments', () => {
  it('bölümler arası geçişi zıplama saymaz', () => {
    const segments = [s([0, 1]), s([30, 31])];
    expect(summarizeSegments(segments, 10, 10).jumps).toBe(0);
    expect(summarize(s([0, 1, 30, 31]), 10, 10).jumps).toBe(1);
  });
});

describe('nearestIndex', () => {
  it('verilen zamana en yakın ölçümü bulur', () => {
    const x = s([0, 0, 0, 0]); // t: 0, 66, 132, 198
    expect(nearestIndex(x, 70)).toBe(1);
    expect(nearestIndex(x, 120)).toBe(2);
    expect(nearestIndex(x, 999)).toBe(3);
  });
});

describe('combineActive', () => {
  it('durum otonom olsa da sürücü devraldıysa (manual = 1) otonom saymaz', () => {
    const state = s([1, 1, 1, 0]);
    const manual = s([0, 1, 0, 0]);
    expect(combineActive(state, manual).map((x) => x.v)).toEqual([1, 0, 1, 0]);
  });
  it('manual verisi yoksa durumu olduğu gibi kullanır', () => {
    expect(combineActive(s([1, 0]), []).map((x) => x.v)).toEqual([1, 0]);
  });
  it('durum verisi yoksa yalnızca manual serisine bakar', () => {
    expect(combineActive([], s([0, 1])).map((x) => x.v)).toEqual([1, 0]);
  });
  it('ikisi de yoksa boş döner', () => {
    expect(combineActive([], [])).toEqual([]);
  });
});

describe('pearson', () => {
  it('doğrusal ilişkide 1, ters ilişkide -1 verir', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1);
  });
  it('sabit seride NaN verir', () => {
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNaN();
  });
});

describe('steeringResponse', () => {
  it('direksiyonun sapmayı bir gecikmeyle değiştirdiği durumu bulur', () => {
    // 100 ms'de bir ölçüm; sapmanın değişimi 300 ms önceki direksiyonu izliyor
    const n = 200;
    const steer: Sample[] = [];
    const lane: Sample[] = [];
    let offset = 0;
    const st = (i: number) => Math.sin(i / 5);
    for (let i = 0; i < n; i++) {
      steer.push({ t: i * 100, v: st(i) });
      offset += i >= 3 ? st(i - 3) : 0;
      lane.push({ t: i * 100, v: offset });
    }
    const res = steeringResponse([lane], steer, [0, 300, 1500]);
    expect(res[0].r).toBeNaN(); // gecikme 0'da sapma değişimi hep 0
    const best = res.filter((x) => Number.isFinite(x.r)).reduce((a, b) => (b.r > a.r ? b : a));
    expect(best.lagMs).toBe(300);
    expect(best.r).toBeGreaterThan(0.9);
  });
});

describe('lineCountBreakdown', () => {
  it('ölçümleri görülen çizgi sayısına göre ayırır', () => {
    const lane = s([5, 25, 30, 4]);
    const lines = s([2, 1, 1, 2]);
    const res = lineCountBreakdown([lane], lines, 10);
    expect(res.map((r) => r.lines)).toEqual([1, 2]);
    expect(res[0].sharePct).toBe(50);
    expect(res[0].over20Pct).toBe(100);
    expect(res[1].meanAbsCm).toBe(4.5);
    expect(res[0].jumps).toBe(1); // 5 → 25
    expect(res[1].jumps).toBe(1); // 30 → 4
  });
});

describe('scorecardMarkdown', () => {
  it('karneyi Markdown tablosu olarak yazar', () => {
    const text = scorecardMarkdown('23 Kasım', summarize(s([5, -5, 20]), 10, 10), 10, [], {
      lagMs: 500,
      r: 0.3,
      n: 10,
    });
    expect(text).toContain('### 23 Kasım');
    expect(text).toContain('| Şeritte kalma (< 10 cm) | %66.7 |');
    expect(text).toContain('r = 0.30, 0.5 sn sonra');
  });
});

describe('medianIntervalMs', () => {
  it('ölçümler arası ortanca süreyi verir', () => {
    expect(medianIntervalMs(s([1, 2, 3, 4]))).toBe(66);
    expect(medianIntervalMs([])).toBe(0);
  });
});
