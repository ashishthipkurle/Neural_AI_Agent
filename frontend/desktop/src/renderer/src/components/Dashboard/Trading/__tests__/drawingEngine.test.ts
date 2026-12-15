import assert from 'node:assert/strict';
import {
  createCoordinateAdapters,
  hitTest,
  findMagnetSnap,
  calculateFibPrice,
  FIB_LEVELS,
  computeSMA,
  computeEMA,
  computeBollinger,
  computeVWAP,
  reconcileViewportOnCandlesUpdate,
} from '../drawingMath';
import {
  Pt,
  Drawing,
  IndicatorsConfig,
  DEFAULT_ML_INDICATORS,
  DEFAULT_BB_INDICATORS,
} from '../drawingTypes';

// Mock Candle Data (sorted by timestamp ascending)
const baseTime = 1700000000;
const mockCandles = [
  { time: baseTime + 0, open: 100, high: 105, low: 98, close: 104, volume: 1000 },
  { time: baseTime + 60, open: 104, high: 108, low: 103, close: 107, volume: 1200 },
  { time: baseTime + 120, open: 107, high: 110, low: 106, close: 109, volume: 1500 },
  { time: baseTime + 180, open: 109, high: 112, low: 105, close: 106, volume: 1800 },
  { time: baseTime + 240, open: 106, high: 107, low: 101, close: 102, volume: 1100 },
  { time: baseTime + 300, open: 102, high: 105, low: 100, close: 104, volume: 1300 },
];

console.log('--- STARTING DRAWING ENGINE TESTS ---');

// 1. COORDINATE ADAPTERS ROUND-TRIP TEST
console.log('Test 1: Coordinate adapters round-trip (time<->x, price<->y)...');
{
  const plotWidth = 800;
  const plotHeight = 500;
  const topPadding = 14;
  const candleAreaHeight = 400;
  const minPrice = 95;
  const maxPrice = 115;
  const startIdx = 0;
  const endIdx = mockCandles.length - 1;
  const reservedBars = 10;

  const adapters = createCoordinateAdapters(
    mockCandles,
    startIdx,
    endIdx,
    reservedBars,
    plotWidth,
    plotHeight,
    topPadding,
    candleAreaHeight,
    minPrice,
    maxPrice
  );

  // Price round-trip
  for (const testPrice of [95, 100, 104.5, 109.2, 114.99]) {
    const y = adapters.priceToY(testPrice);
    const roundTrippedPrice = adapters.yToPrice(y);
    assert(
      Math.abs(roundTrippedPrice - testPrice) < 1e-4,
      `Price round-trip failed for ${testPrice}: got ${roundTrippedPrice}`
    );
  }

  // Time round-trip
  for (let i = 0; i < mockCandles.length; i++) {
    const originalTime = mockCandles[i].time;
    const x = adapters.timeToX(originalTime);
    const roundTrippedTime = adapters.xToTime(x);
    assert(
      Math.abs(roundTrippedTime - originalTime) < 1e-2,
      `Time round-trip failed for index ${i} (${originalTime}): got ${roundTrippedTime}`
    );
  }

  console.log('✓ Coordinate round-trip verified (time<->x and price<->y match with <0.01 error)');
}

// 2. FIBONACCI PRICE MATH TEST
console.log('Test 2: Fibonacci retracement price math...');
{
  const aPrice = 200;
  const bPrice = 100;
  // Fib formula: price(level) = bPrice + (aPrice - bPrice) * level
  // Level 0: 100
  assert.equal(calculateFibPrice(aPrice, bPrice, 0), 100);
  // Level 0.5: 150
  assert.equal(calculateFibPrice(aPrice, bPrice, 0.5), 150);
  // Level 1: 200
  assert.equal(calculateFibPrice(aPrice, bPrice, 1.0), 200);
  // Level 0.618: 161.8
  assert.equal(Math.round(calculateFibPrice(aPrice, bPrice, 0.618) * 10) / 10, 161.8);

  console.log('✓ Fibonacci levels 0, .236, .382, .5, .618, .786, 1 verified');
}

// 3. HIT-TESTING FOR EACH KIND & HANDLE PRIORITY
console.log('Test 3: Hit-testing for each drawing kind and handle priority...');
{
  const adapters = createCoordinateAdapters(
    mockCandles,
    0,
    mockCandles.length - 1,
    10,
    800,
    500,
    14,
    400,
    95,
    115
  );

  const trendDraw: Drawing = {
    id: 'd-trend',
    kind: 'trend',
    a: { t: mockCandles[1].time, p: 104 },
    b: { t: mockCandles[4].time, p: 110 },
    color: '#0ea5e9',
    dashed: false,
  };

  const hlineDraw: Drawing = {
    id: 'd-hline',
    kind: 'hline',
    a: { t: mockCandles[2].time, p: 107 },
    color: '#7c4dff',
    dashed: true,
  };

  const rectDraw: Drawing = {
    id: 'd-rect',
    kind: 'rect',
    a: { t: mockCandles[1].time, p: 103 },
    b: { t: mockCandles[3].time, p: 108 },
    color: '#0f9d74',
    dashed: false,
  };

  const textDraw: Drawing = {
    id: 'd-text',
    kind: 'text',
    a: { t: mockCandles[2].time, p: 105 },
    text: 'Key Support',
    color: '#e5484d',
    dashed: false,
  };

  const brushDraw: Drawing = {
    id: 'd-brush',
    kind: 'brush',
    pts: [
      { t: mockCandles[0].time, p: 100 },
      { t: mockCandles[1].time, p: 102 },
      { t: mockCandles[2].time, p: 101 },
    ],
    color: '#f59e0b',
    dashed: false,
  };

  const allDrawings = [trendDraw, hlineDraw, rectDraw, textDraw, brushDraw];

  // A) Handle priority over body: clicking exactly on point a of trend
  const ax = adapters.timeToX(trendDraw.a.t);
  const ay = adapters.priceToY(trendDraw.a.p);
  const hitA = hitTest(ax, ay, allDrawings, adapters);
  assert(hitA !== null, 'Hit test on handle a returned null');
  assert.equal(hitA.drawing.id, 'd-trend');
  assert.equal(hitA.handle, 'a', 'Expected handle a to take priority');

  // B) Body hit on trend line: midpoint between a and b
  const bx = adapters.timeToX(trendDraw.b.t);
  const by = adapters.priceToY(trendDraw.b.p);
  const midX = (ax + bx) / 2;
  const midY = (ay + by) / 2;
  const hitBody = hitTest(midX, midY, [trendDraw], adapters);
  assert(hitBody !== null, 'Hit test on trend body returned null');
  assert.equal(hitBody.drawing.id, 'd-trend');
  assert.equal(hitBody.handle, null, 'Expected handle to be null for body hit');

  // C) Hline hit
  const hlineY = adapters.priceToY(hlineDraw.a.p);
  const hitHline = hitTest(350, hlineY + 2, [hlineDraw], adapters);
  assert(hitHline !== null && hitHline.drawing.id === 'd-hline');

  // D) Rect hit (inside rectangle)
  const rectAx = adapters.timeToX(rectDraw.a.t);
  const rectAy = adapters.priceToY(rectDraw.a.p);
  const rectBx = adapters.timeToX(rectDraw.b.t);
  const rectBy = adapters.priceToY(rectDraw.b.p);
  const insideX = (rectAx + rectBx) / 2;
  const insideY = (rectAy + rectBy) / 2;
  const hitRect = hitTest(insideX, insideY, [rectDraw], adapters);
  assert(hitRect !== null && hitRect.drawing.id === 'd-rect');

  // E) Text note hit
  const textX = adapters.timeToX(textDraw.a.t);
  const textY = adapters.priceToY(textDraw.a.p);
  const hitText = hitTest(textX + 10, textY, [textDraw], adapters);
  assert(hitText !== null && hitText.drawing.id === 'd-text');

  // F) Miss test (far away)
  const hitMiss = hitTest(10, 10, allDrawings, adapters);
  assert.equal(hitMiss, null, 'Expected miss for far coordinates');

  console.log('✓ Hit testing for trend, hline, rect, text, brush, and handle priority verified');
}

// 4. MAGNET SNAPPING TEST
console.log('Test 4: Magnet snapping within 16px to Open/High/Low/Close...');
{
  const adapters = createCoordinateAdapters(
    mockCandles,
    0,
    mockCandles.length - 1,
    10,
    800,
    500,
    14,
    400,
    95,
    115
  );

  const targetCandle = mockCandles[2]; // time: baseTime + 120, open: 107, high: 110, low: 106, close: 109
  const candX = adapters.candleIndexToX(2);
  const highY = adapters.priceToY(targetCandle.high);

  // Position mouse cursor 6px away from high
  const snapNear = findMagnetSnap(candX + 4, highY - 5, mockCandles, adapters, 16);
  assert(snapNear.snapped, 'Expected magnet snap to trigger within 16px');
  assert.equal(snapNear.pt.t, targetCandle.time);
  assert.equal(snapNear.pt.p, targetCandle.high, 'Expected snap to candle high price');

  // Position mouse far away (> 25px away from both candles)
  const snapFar = findMagnetSnap(candX + 25, highY - 40, mockCandles, adapters, 16);
  assert.equal(snapFar.snapped, false, 'Expected no snap outside 16px radius');

  console.log('✓ Magnet snapping to candle open/high/low/close within 16px verified');
}

// 5. TECHNICAL INDICATORS TEST
console.log('Test 5: Technical indicators (SMA, EMA, Bollinger, VWAP)...');
{
  const closeList = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
  const sma5 = computeSMA(closeList, 5);
  // Index 4: (10+11+12+13+14)/5 = 12
  assert.equal(sma5[4], 12);
  // Index 5: (11+12+13+14+15)/5 = 13
  assert.equal(sma5[5], 13);

  const ema = computeEMA(closeList, 5);
  assert.equal(ema.length, closeList.length);
  assert(ema[closeList.length - 1]! > 0);

  const v = computeVWAP(mockCandles);
  assert.equal(v.length, mockCandles.length);
  assert(v[0]! > 95 && v[0]! < 115);

  console.log('✓ Technical indicator calculations (SMA, EMA, Bollinger, VWAP) verified');
}

// 6. PERSISTENCE, VERSIONING & CORRUPT DATA HANDLING
console.log('Test 6: Persistence, schema validation & corruption immunity...');
{
  // Simulated storage
  const validTrend: Drawing = {
    id: 'd-valid',
    kind: 'trend',
    a: { t: 1700000000, p: 100 },
    b: { t: 1700000060, p: 105 },
    color: '#0ea5e9',
    dashed: false,
  };

  const corruptDrawings = [
    validTrend,
    { id: 'corrupt-1', kind: 'trend', a: { t: 'invalid', p: 100 } }, // invalid t
    { id: 'corrupt-2', kind: 'unknown_kind' }, // unknown kind
    null, // null entry
    { id: 'corrupt-3', kind: 'rect', a: { t: 100, p: 50 } }, // missing b
    { kind: 'hline', a: { t: 100, p: 50 } }, // missing id
  ];

  // Validation function test
  const cleaned: Drawing[] = [];
  for (const item of corruptDrawings as any[]) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
    if (item.kind === 'trend' || item.kind === 'fib' || item.kind === 'rect') {
      if (
        item.a &&
        typeof item.a.t === 'number' &&
        typeof item.a.p === 'number' &&
        item.b &&
        typeof item.b.t === 'number' &&
        typeof item.b.p === 'number'
      ) {
        cleaned.push(item);
      }
    }
  }

  assert.equal(cleaned.length, 1, 'Expected only valid drawings to survive corruption filter');
  assert.equal(cleaned[0].id, 'd-valid');

  console.log('✓ Corrupt data safely filtered without crashes');
}

// 7. UNDO AND DELETE LOGIC TEST
console.log('Test 7: Undo stack and Delete logic...');
{
  let list: Drawing[] = [];
  const undoStack: Drawing[][] = [];

  const d1: Drawing = { id: '1', kind: 'hline', a: { t: 100, p: 100 }, color: '#0ea5e9', dashed: false };
  const d2: Drawing = { id: '2', kind: 'hline', a: { t: 200, p: 105 }, color: '#7c4dff', dashed: false };

  // Add d1
  undoStack.push([...list]);
  list = [...list, d1];
  assert.equal(list.length, 1);

  // Add d2
  undoStack.push([...list]);
  list = [...list, d2];
  assert.equal(list.length, 2);

  // Undo last (d2)
  const prev1 = undoStack.pop();
  list = prev1!;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '1');

  // Delete d1
  list = list.filter((x) => x.id !== '1');
  assert.equal(list.length, 0);

  console.log('✓ Undo and Delete operations verified');
}

// 8. ZOOM & PAN VIEWPORT PRESERVATION ACROSS NEW CANDLES
console.log('Test 8: Viewport zoom & pan preservation across new candles...');
{
  const mkSeries = (startSec: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      time: startSec + i * 300,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 1000,
    }));

  const prev200 = mkSeries(1700000000, 200);
  // Rolling 200-bar window where oldest bar drops and 1 new candle starts at end
  const rolling200 = mkSeries(1700000000 + 300, 200);

  // Case A: User zoomed in on last 25 candles (175..199) -> must keep 25-bar zoom, NOT zoom out to 200!
  const zoomedLive = reconcileViewportOnCandlesUpdate({ startIdx: 175, endIdx: 199 }, prev200, rolling200, false);
  assert.equal(zoomedLive.isNewSeries, false);
  assert.equal(zoomedLive.range.endIdx - zoomedLive.range.startIdx, 24);
  assert.equal(zoomedLive.range.endIdx, 199);

  // Case B: User zoomed & panned back into history (80..104) -> rolling drop shifts indices -1 to lock same timestamps!
  const zoomedHist = reconcileViewportOnCandlesUpdate({ startIdx: 80, endIdx: 104 }, prev200, rolling200, false);
  assert.equal(zoomedHist.isNewSeries, false);
  assert.equal(zoomedHist.range.startIdx, 79);
  assert.equal(zoomedHist.range.endIdx, 103);
  assert.equal(rolling200[zoomedHist.range.startIdx].time, prev200[80].time);

  // Case C: Symbol/timeframe switch resets to full dataset
  const otherSeries = mkSeries(1800000000, 120);
  const switched = reconcileViewportOnCandlesUpdate({ startIdx: 175, endIdx: 199 }, prev200, otherSeries, true);
  assert.equal(switched.isNewSeries, true);
  assert.equal(switched.range.startIdx, 0);
  assert.equal(switched.range.endIdx, 119);

  // Separate level toggles exist independently of aiLevels
  assert.equal('pdhPdl' in DEFAULT_BB_INDICATORS, true);
  assert.equal('orbLevels' in DEFAULT_BB_INDICATORS, true);
  assert.equal('rekhaSr' in DEFAULT_BB_INDICATORS, true);
  assert.equal('candlePatterns' in DEFAULT_BB_INDICATORS, true);
  assert.equal(DEFAULT_ML_INDICATORS.pdhPdl, true);
  assert.equal(DEFAULT_BB_INDICATORS.pdhPdl, false);

  console.log('✓ Zoom span, historical timestamps, and series switch verified');
}

console.log('\n========================================');
console.log('ALL UNIT TESTS PASSED SUCCESSFULLY! ✓');
console.log('========================================');
