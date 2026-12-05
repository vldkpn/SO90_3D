import {
  GAME_CONFIG,
  LOGICAL_HEIGHT,
  SEGMENT_LENGTH,
  RUMBLE_LENGTH,
  CHECKPOINT_INTERVAL,
  MAX_SKID_MARKS
} from './config.js';
import { MathUtil, getShortestTrackDz, createSeededRandom } from './utils.js';
import { state, findSegment } from './state.js';

const TAU = Math.PI * 2;

// Предельно допустимая кривизна кольцевой трассы (крутые, но физически проходимые шпильки)
const MAX_CIRCUIT_CURVE = 7.6;
const MAX_SMOOTH_HALF_WIN = 18;

// Параметры геометрии защитных отбойников в кольцевом режиме
const GUARDRAIL_LEAD_PAD_SEGS = 6;
const GUARDRAIL_BRIDGE_GAP_SEGS = 4;
const GUARDRAIL_TAPER_SCALES = Object.freeze([0.38, 0.72, 0.90]);

// Неизменяемые палитры сегментов шоссе и ночного городского проспекта
const PALETTE_DARK = Object.freeze({
  isDark: true,
  road: '#16182b',
  wetRoad: '#101224',
  shoulder: '#111324',
  wetShoulder: '#0c0e1d',
  grass: '#0d0420',
  edge: '#f0f7ff',
  lane: '#ffffff'
});

const PALETTE_LIGHT = Object.freeze({
  isDark: false,
  road: '#1d2038',
  wetRoad: '#161930',
  shoulder: '#16192e',
  wetShoulder: '#111428',
  grass: '#13072c',
  edge: '#f0f7ff',
  lane: null
});

const PALETTE_CITY_DARK = Object.freeze({
  ...PALETTE_DARK,
  grass: '#17122b'
});

const PALETTE_CITY_LIGHT = Object.freeze({
  ...PALETTE_LIGHT,
  grass: '#1e1836'
});

// Таблицы весов выбора гоночных связок по 6 архетипам трасс:
// [hairpin, infield, esses, chicane, sweeper, doubleApex, kinkStraight]
const CIRCUIT_STYLE_WEIGHTS = Object.freeze([
  Object.freeze([0.20, 0.06, 0.08, 0.24, 0.14, 0.06, 0.22]), // 0: Скоростной автодром (длинные прямые и шиканы)
  Object.freeze([0.12, 0.10, 0.28, 0.10, 0.18, 0.16, 0.06]), // 1: Техничный Гран-при (ритмичные S-связки и дуги)
  Object.freeze([0.16, 0.22, 0.10, 0.20, 0.08, 0.14, 0.10]), // 2: Городская гавань (кварталы, шиканы и стадион)
  Object.freeze([0.28, 0.18, 0.08, 0.12, 0.08, 0.08, 0.18]), // 3: Арена обгонов (прямые с жёсткими шпильками)
  Object.freeze([0.10, 0.12, 0.24, 0.12, 0.24, 0.12, 0.06]), // 4: Скоростной серпантин (затяжные виражи и змейки)
  Object.freeze([0.15, 0.14, 0.15, 0.15, 0.14, 0.14, 0.13])  // 5: Сбалансированный смешанный автодром
]);

// Переиспользуемые типизированные scratch-буферы генератора кольца (0 повторных аллокаций при рестартах)
let _scratchRawCap = 0;
let _rawX = null;
let _rawY = null;
let _rawCumLen = null;

let _scratchSegCap = 0;
let _loopX = null;
let _loopY = null;
let _smoothX = null;
let _smoothY = null;
let _loopCumLen = null;
let _headings = null;
let _dThetas = null;
let _prefX = null;
let _prefY = null;
let _winHalf = null;

function ensureTrackScratchBuffers(rawCount, numSegments) {
  if (rawCount > _scratchRawCap) {
    _scratchRawCap = Math.max(rawCount, 4096);
    _rawX = new Float64Array(_scratchRawCap);
    _rawY = new Float64Array(_scratchRawCap);
    _rawCumLen = new Float64Array(_scratchRawCap + 1);
  }
  if (numSegments > _scratchSegCap) {
    _scratchSegCap = Math.max(numSegments, 2560);
    _loopX = new Float64Array(_scratchSegCap);
    _loopY = new Float64Array(_scratchSegCap);
    _smoothX = new Float64Array(_scratchSegCap);
    _smoothY = new Float64Array(_scratchSegCap);
    _loopCumLen = new Float64Array(_scratchSegCap + 1);
    _headings = new Float64Array(_scratchSegCap);
    _dThetas = new Float64Array(_scratchSegCap);
    _prefX = new Float64Array(_scratchSegCap + MAX_SMOOTH_HALF_WIN * 2 + 2);
    _prefY = new Float64Array(_scratchSegCap + MAX_SMOOTH_HALF_WIN * 2 + 2);
    _winHalf = new Int32Array(_scratchSegCap);
  }
}

/**
 * Обновляет предыдущую точку сэмпла тормозного следа на месте без аллокации объекта.
 */
function updatePrevSkidSample(sampleOwner, prev, z, x) {
  if (prev) {
    prev.z = z;
    prev.x = x;
    return prev;
  }
  const created = { z, x };
  if (sampleOwner) sampleOwner.prevSkidSample = created;
  else state.prevSkidSample = created;
  return created;
}

/**
 * Записывает следы шин в кольцевой буфер с учётом активного лимита state.renderProfile.maxSkidMarks.
 */
export function recordSkidMarks(currZ, currX, alpha, fallbackBackDist = 0, sampleOwner = null) {
  const trackLength = state.trackLength;
  const totalSegs = state.segments.length;
  if (trackLength <= 0 || totalSegs === 0) return;

  const maxMarks = (state.renderProfile && state.renderProfile.maxSkidMarks) || MAX_SKID_MARKS;
  if (maxMarks <= 0) return;

  if (state.skidMarksList.length === 0) {
    state.skidWriteIdx = 0;
  }

  let prev = sampleOwner ? sampleOwner.prevSkidSample : state.prevSkidSample;
  if (!prev) {
    if (fallbackBackDist > 1) {
      prev = updatePrevSkidSample(sampleOwner, null, MathUtil.wrap(currZ - fallbackBackDist, trackLength), currX);
    } else {
      updatePrevSkidSample(sampleOwner, null, currZ, currX);
      return;
    }
  }

  const dz = getShortestTrackDz(prev.z, currZ, trackLength);
  if (dz <= 0.5 || dz > SEGMENT_LENGTH * 6) {
    updatePrevSkidSample(sampleOwner, prev, currZ, currX);
    return;
  }

  let rem = dz;
  let curPos = prev.z;
  let safety = 0;

  while (rem > 0.05 && safety < 16) {
    safety++;
    const seg = findSegment(curPos);
    if (!seg) break;

    const segStart = seg.index * SEGMENT_LENGTH;
    const offsetInSeg = MathUtil.wrap(curPos - segStart, SEGMENT_LENGTH);
    const distToSegEnd = SEGMENT_LENGTH - offsetInSeg;
    const reachesSegEnd = rem >= distToSegEnd - 1e-4;
    const step = reachesSegEnd ? distToSegEnd : rem;

    if (step >= 0.05) {
      const t1 = offsetInSeg / SEGMENT_LENGTH;
      const t2 = Math.min(1, (offsetInSeg + step) / SEGMENT_LENGTH);
      const frac1 = (dz - rem) / dz;
      const frac2 = Math.min(1, (dz - rem + step) / dz);
      const x1 = MathUtil.lerp(prev.x, currX, frac1);
      const x2 = MathUtil.lerp(prev.x, currX, frac2);

      if (state.skidMarksList.length < maxMarks) {
        const mark = { seg, t1, x1, t2, x2, alpha, color: undefined };
        seg.skidMarks.push(mark);
        state.skidMarksList.push(mark);
      } else {
        const writeIdx = state.skidWriteIdx % maxMarks;
        const reused = state.skidMarksList[writeIdx];
        if (reused && reused.seg) {
          const segList = reused.seg.skidMarks;
          const idx = segList.indexOf(reused);
          if (idx !== -1) {
            const lastIdx = segList.length - 1;
            if (idx !== lastIdx) segList[idx] = segList[lastIdx];
            segList.pop();
          }
        }
        if (reused) {
          reused.seg = seg;
          reused.t1 = t1;
          reused.x1 = x1;
          reused.t2 = t2;
          reused.x2 = x2;
          reused.alpha = alpha;
          reused.color = undefined;
          seg.skidMarks.push(reused);
        } else {
          const fallbackMark = { seg, t1, x1, t2, x2, alpha, color: undefined };
          seg.skidMarks.push(fallbackMark);
          state.skidMarksList[writeIdx] = fallbackMark;
        }
        state.skidWriteIdx = (writeIdx + 1) % maxMarks;
      }
    }

    curPos = reachesSegEnd
      ? ((seg.index + 1) % totalSegs) * SEGMENT_LENGTH
      : (curPos + step) % trackLength;
    rem -= step;
  }

  updatePrevSkidSample(sampleOwner, prev, currZ, currX);
}

function lastY() {
  const segs = state.segments;
  return segs.length === 0 ? 0 : segs[segs.length - 1].p2.world.y;
}

/**
 * Добавляет сегмент дорожного полотна с предрасчитанным уклоном (slope) и мономорфным набором полей.
 */
function addSegment(curve, y, isCity = false) {
  const n = state.segments.length;
  const prevY = lastY();
  const isDark = Math.floor(n / RUMBLE_LENGTH) % 2 === 1;
  const palette = isCity
    ? (isDark ? PALETTE_CITY_DARK : PALETTE_CITY_LIGHT)
    : (isDark ? PALETTE_DARK : PALETTE_LIGHT);

  state.segments.push({
    index: n,
    p1: { world: { x: 0, y: prevY, z: n * SEGMENT_LENGTH }, camera: {}, screen: {} },
    p2: { world: { x: 0, y: y, z: (n + 1) * SEGMENT_LENGTH }, camera: {}, screen: {} },
    curve,
    slope: (y - prevY) / SEGMENT_LENGTH,
    lightSource: 0,
    sprites: [],
    cars: [],
    skidMarks: [],
    isCheckpoint: false,
    isStartFinish: false,
    guardrailLeft: false,
    guardrailRight: false,
    guardrailLeftScale: 0,
    guardrailRightScale: 0,
    mapX: 0.5,
    mapY: 0.5,
    mapHeading: 0,
    clip: LOGICAL_HEIGHT,
    projectedFrame: -1,
    color: palette
  });
}

function closeTrackElevationLoop(segments) {
  const totalSegs = segments.length;
  if (totalSegs === 0) return;
  const lastSeg = segments[totalSegs - 1];
  lastSeg.p2.world.y = segments[0].p1.world.y;
  lastSeg.slope = (lastSeg.p2.world.y - lastSeg.p1.world.y) / SEGMENT_LENGTH;
}

function computeRoadUnitCurveWeight(enter, hold, leave) {
  let weight = hold;
  for (let n = 0; n < enter; n++) weight += MathUtil.easeIn(0, 1, n / enter);
  for (let n = 0; n < leave; n++) weight += MathUtil.easeInOut(1, 0, n / leave);
  return weight;
}

function addRoad(enter, hold, leave, curve, yDelta) {
  const startY = lastY();
  const endY = startY + yDelta * SEGMENT_LENGTH;
  const total = enter + hold + leave;
  for (let n = 0; n < enter; n++) {
    addSegment(MathUtil.easeIn(0, curve, n / enter), MathUtil.easeInOut(startY, endY, (n + 1) / total));
  }
  for (let n = 0; n < hold; n++) {
    addSegment(curve, MathUtil.easeInOut(startY, endY, (enter + n + 1) / total));
  }
  for (let n = 0; n < leave; n++) {
    addSegment(MathUtil.easeInOut(curve, 0, n / leave), MathUtil.easeInOut(startY, endY, (enter + hold + n + 1) / total));
  }
}

function addSprite(segIndex, type, offset, variant = 0) {
  if (segIndex < 0 || segIndex >= state.segments.length) return;
  const seg = state.segments[segIndex];
  seg.sprites.push({ type, offset, variant });
  if (type === 'start_arch') seg.lightSource = 3;
  else if (type === 'checkpoint_arch') seg.lightSource = 2;
  else if (type === 'lamp' && seg.lightSource === 0) seg.lightSource = 1;
}

function addCityBuilding3D(startSegIndex, sideSign, innerOffset, variant, depthSegs, widthNorm) {
  const total = state.segments.length;
  if (!total) return;
  const startIdx = ((startSegIndex % total) + total) % total;
  const endIdx = (startIdx + depthSegs) % total;
  state.segments[endIdx].sprites.push({
    type: 'city_building_3d',
    offset: sideSign * innerOffset,
    variant,
    startIdx,
    depthSegs,
    widthNorm
  });
}

function bridgeShortGuardrailGaps(segments, propName, maxGap) {
  const total = segments.length;
  for (let i = 0; i < total; i++) {
    if (!segments[i][propName]) continue;
    for (let gap = 1; gap <= maxGap; gap++) {
      if (segments[(i + gap + 1) % total][propName]) {
        for (let fill = 1; fill <= gap; fill++) {
          segments[(i + fill) % total][propName] = true;
        }
        break;
      }
    }
  }
}

function computeGuardrailScalesAndSyncChevrons(segments) {
  const total = segments.length;
  const taperLen = GUARDRAIL_TAPER_SCALES.length;

  for (let i = 0; i < total; i++) {
    const seg = segments[i];

    if (!seg.guardrailLeft) {
      seg.guardrailLeftScale = 0;
    } else {
      let scaleL = 1.0;
      for (let d = 1; d <= taperLen; d++) {
        if (!segments[(i - d + total) % total].guardrailLeft || !segments[(i + d) % total].guardrailLeft) {
          scaleL = GUARDRAIL_TAPER_SCALES[d - 1];
          break;
        }
      }
      seg.guardrailLeftScale = scaleL;
    }

    if (!seg.guardrailRight) {
      seg.guardrailRightScale = 0;
    } else {
      let scaleR = 1.0;
      for (let d = 1; d <= taperLen; d++) {
        if (!segments[(i - d + total) % total].guardrailRight || !segments[(i + d) % total].guardrailRight) {
          scaleR = GUARDRAIL_TAPER_SCALES[d - 1];
          break;
        }
      }
      seg.guardrailRightScale = scaleR;
    }

    for (let s = 0; s < seg.sprites.length; s++) {
      const sp = seg.sprites[s];
      if (sp.type === 'chevron_right' || sp.type === 'chevron_left') {
        const signSide = sp.offset < 0 ? -1 : 1;
        const sideHasRail = signSide < 0 ? seg.guardrailLeft : seg.guardrailRight;
        sp.offset = signSide * (sideHasRail ? 1.38 : 1.30);
      }
    }
  }
}

/**
 * Расставляет защитные отбойники на внешних радиусах крутых поворотов кольцевой трассы в режиме «Легко».
 */
export function applySharpTurnGuardrails(curveThreshold) {
  const segments = state.segments;
  const total = segments.length;
  if (!total) return;

  for (let i = 0; i < total; i++) {
    segments[i].guardrailLeft = false;
    segments[i].guardrailRight = false;
    segments[i].guardrailLeftScale = 0;
    segments[i].guardrailRightScale = 0;
  }

  if (state.gameMode !== 'circuit' || state.difficulty !== 'arcade') {
    computeGuardrailScalesAndSyncChevrons(segments);
    return;
  }

  for (let n = 0; n < total; n++) {
    const seg = segments[n];
    if (Math.abs(seg.curve) >= curveThreshold) {
      const isRightTurn = seg.curve > 0;
      for (let pad = -GUARDRAIL_LEAD_PAD_SEGS; pad <= GUARDRAIL_LEAD_PAD_SEGS; pad++) {
        const idx = (n + pad + total) % total;
        if (isRightTurn) segments[idx].guardrailLeft = true;
        else segments[idx].guardrailRight = true;
      }
    }
  }

  bridgeShortGuardrailGaps(segments, 'guardrailLeft', GUARDRAIL_BRIDGE_GAP_SEGS);
  bridgeShortGuardrailGaps(segments, 'guardrailRight', GUARDRAIL_BRIDGE_GAP_SEGS);
  computeGuardrailScalesAndSyncChevrons(segments);
}

/**
 * Генерирует замкнутую петлю прибрежного шоссе для режимов 'oneway' и 'oncoming'.
 */
export function buildTrack() {
  state.segments = [];
  state.skidWriteIdx = 0;

  addRoad(15, 65, 15, 0, 0);
  addRoad(40, 85, 40, 2.1, 8);
  addRoad(25, 50, 25, 0, -6);
  addRoad(35, 85, 35, -3.2, 5);
  addRoad(35, 55, 35, 1.3, 10);
  addRoad(35, 55, 35, -1.5, -12);
  addRoad(30, 50, 30, 0, 8);
  addRoad(35, 75, 35, 3.0, -5);
  addRoad(35, 75, 35, -3.1, -5);
  addRoad(50, 110, 50, 2.5, 9);

  let sumCurve = 0;
  for (let i = 0; i < state.segments.length; i++) {
    sumCurve += state.segments[i].curve;
  }
  const closingCurve = -sumCurve / computeRoadUnitCurveWeight(45, 95, 45);
  const remainingY = -lastY() / SEGMENT_LENGTH;
  addRoad(45, 95, 45, closingCurve, remainingY);
  addRoad(20, 60, 20, 0, 0);

  const segments = state.segments;
  const totalSegs = segments.length;
  closeTrackElevationLoop(segments);
  state.trackLength = totalSegs * SEGMENT_LENGTH;

  const cpCount = Math.max(1, Math.round(totalSegs / CHECKPOINT_INTERVAL));
  for (let c = 1; c <= cpCount; c++) {
    const cpIdx = Math.round((c * totalSegs) / cpCount) % totalSegs;
    segments[cpIdx].isCheckpoint = true;
    addSprite(cpIdx, 'checkpoint_arch', 0);
  }

  for (let n = 0; n < totalSegs; n++) {
    let nearCheckpoint = false;
    for (let pad = -3; pad <= 3; pad++) {
      if (segments[(n + pad + totalSegs) % totalSegs].isCheckpoint) {
        nearCheckpoint = true;
        break;
      }
    }
    if (nearCheckpoint) continue;

    if (n % 7 === 0) {
      addSprite(n, 'palm', -1.42 - Math.random() * 0.45);
      addSprite(n, 'palm', 1.42 + Math.random() * 0.45);
    }
    if (n % 18 === 4) {
      addSprite(n, 'lamp', -1.24);
      addSprite(n, 'lamp', 1.24);
    }
    if (n % 55 === 20) {
      const side = (Math.floor(n / 55) % 2 === 0) ? -1.62 : 1.62;
      addSprite(n, 'billboard', side);
    }
  }
}

/**
 * Равномерная передискретизация замкнутого полигона по длине дуги в типизированные буферы.
 */
function resampleClosedLoopFlat(srcX, srcY, srcCount, dstX, dstY, numSegments, cumLenBuf) {
  cumLenBuf[0] = 0;
  let totalArc = 0;
  for (let i = 0; i < srcCount; i++) {
    const nextIdx = i + 1 === srcCount ? 0 : i + 1;
    totalArc += Math.hypot(srcX[nextIdx] - srcX[i], srcY[nextIdx] - srcY[i]);
    cumLenBuf[i + 1] = totalArc;
  }

  let rawIdx = 0;
  const stepArc = totalArc / numSegments;
  for (let i = 0; i < numSegments; i++) {
    const targetS = i * stepArc;
    while (rawIdx < srcCount - 1 && cumLenBuf[rawIdx + 1] < targetS) {
      rawIdx++;
    }
    const segStartS = cumLenBuf[rawIdx];
    const spanS = cumLenBuf[rawIdx + 1] - segStartS;
    const frac = spanS > 1e-9 ? (targetS - segStartS) / spanS : 0;
    const nextIdx = rawIdx + 1 === srcCount ? 0 : rawIdx + 1;
    dstX[i] = srcX[rawIdx] + (srcX[nextIdx] - srcX[rawIdx]) * frac;
    dstY[i] = srcY[rawIdx] + (srcY[nextIdx] - srcY[rawIdx]) * frac;
  }
}

/**
 * Вычисляет путевые углы и межсегментные приращения курса за O(N) без тригонометрического вызова sin/cos.
 */
function computeClosedLoopTurnAnglesFlat(ptsX, ptsY, n, headingsOut, dThetasOut) {
  for (let i = 0; i < n; i++) {
    const nextIdx = i + 1 === n ? 0 : i + 1;
    headingsOut[i] = Math.atan2(ptsY[nextIdx] - ptsY[i], ptsX[nextIdx] - ptsX[i]);
  }

  let maxAbsTurn = 0;
  for (let i = 0; i < n; i++) {
    const nextIdx = i + 1 === n ? 0 : i + 1;
    const dt = MathUtil.normalizeAngle(headingsOut[nextIdx] - headingsOut[i]);
    dThetasOut[i] = dt;
    const absDt = Math.abs(dt);
    if (absDt > maxAbsTurn) maxAbsTurn = absDt;
  }
  return maxAbsTurn;
}

/**
 * Линейное O(N) сглаживание контура скользящим окном через префиксные суммы:
 * позволяет задавать как глобальное окно, так и локальное расширение окна winBuf[i] только на острых пиках,
 * сохраняя прямые, шиканы и S-связки чёткими без размытия всей трассы в овал.
 */
function smoothClosedLoopPrefix(srcX, srcY, dstX, dstY, n, fixedHalfWin, winBuf) {
  const pad = MAX_SMOOTH_HALF_WIN;
  const totalPref = n + pad * 2;
  _prefX[0] = 0;
  _prefY[0] = 0;

  for (let k = 0; k < totalPref; k++) {
    let idx = k - pad;
    if (idx < 0) idx += n;
    else if (idx >= n) idx -= n;
    _prefX[k + 1] = _prefX[k] + srcX[idx];
    _prefY[k + 1] = _prefY[k] + srcY[idx];
  }

  for (let i = 0; i < n; i++) {
    const w = winBuf ? winBuf[i] : fixedHalfWin;
    const inv = 1 / (2 * w + 1);
    const center = i + pad;
    dstX[i] = (_prefX[center + w + 1] - _prefX[center - w]) * inv;
    dstY[i] = (_prefY[center + w + 1] - _prefY[center - w]) * inv;
  }
}

function pickWeightedFeature(weights, rand, prevFeature) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const roll = rand();
    let acc = 0;
    let chosen = weights.length - 1;
    for (let i = 0; i < weights.length; i++) {
      acc += weights[i];
      if (roll <= acc) {
        chosen = i;
        break;
      }
    }
    if (chosen !== prevFeature || attempt === 4) return chosen;
  }
  return 0;
}

/**
 * Строит последовательность угловых вершин гоночных секторов:
 * комбинирует прямые хорды, глубокие шпильки, стадионные секции, S-эски, шиканы и затяжные дуги.
 * Монотонность полярного угла гарантирует 0 самопересечений на любом сиде.
 */
function buildCircuitSectorNodes(rand, styleIdx) {
  const weights = CIRCUIT_STYLE_WEIGHTS[styleIdx] || CIRCUIT_STYLE_WEIGHTS[5];
  const featureCount = 7 + Math.floor(rand() * 3); // 7..9 разнообразных секторов помимо стартовой прямой
  const nodes = [];
  let prevFeature = -1;

  const pushNode = (w, r, isArc = false) => {
    nodes.push({ w, r: MathUtil.clamp(r, 0.38, 1.34), isArc });
  };

  for (let f = 0; f < featureCount; f++) {
    const feat = pickWeightedFeature(weights, rand, prevFeature);
    prevFeature = feat;

    if (feat === 0) {
      // 0: Скоростная прямая с жёстким торможением в глубокую шпильку
      const outerR = 1.12 + rand() * 0.14;
      const apexR = 0.42 + rand() * 0.16;
      pushNode(0.46 + rand() * 0.18, outerR, false);
      pushNode(0.14 + rand() * 0.05, apexR, false);
      pushNode(0.06 + rand() * 0.03, apexR + (rand() - 0.5) * 0.04, true);
      pushNode(0.24 + rand() * 0.10, 1.06 + rand() * 0.14, false);
    } else if (feat === 1) {
      // 1: Внутренний стадионный комплекс (поворот внутрь -> внутренняя дуга -> шпилька -> выход)
      const innerR = 0.58 + rand() * 0.12;
      pushNode(0.32 + rand() * 0.10, 1.14 + rand() * 0.10, false);
      pushNode(0.13, innerR, false);
      pushNode(0.14, innerR + 0.06, true);
      pushNode(0.14, innerR - 0.10, true);
      pushNode(0.26 + rand() * 0.08, 1.10 + rand() * 0.12, false);
    } else if (feat === 2) {
      // 2: Ритмичная змейка S-поворотов (Esses)
      const swings = 3 + Math.floor(rand() * 3); // 3..5 перекладок руля подряд
      let highSide = rand() < 0.5;
      for (let s = 0; s < swings; s++) {
        const r = highSide ? (1.10 + rand() * 0.14) : (0.72 + rand() * 0.12);
        pushNode(0.15 + rand() * 0.04, r, false);
        highSide = !highSide;
      }
    } else if (feat === 3) {
      // 3: Прямая с перекладкой «автобусная остановка» (шикана)
      const baseR = 1.04 + rand() * 0.12;
      const dirSign = rand() < 0.5 ? 1 : -1;
      pushNode(0.34 + rand() * 0.12, baseR, false);
      pushNode(0.075, baseR - dirSign * 0.20, false);
      pushNode(0.075, baseR + dirSign * 0.18, false);
      pushNode(0.32 + rand() * 0.12, 1.06 + rand() * 0.12, false);
    } else if (feat === 4) {
      // 4: Затяжной скоростной вираж (Parabolica — открывающийся или закрывающийся радиус)
      const rStart = 0.96 + rand() * 0.26;
      const rEnd = 0.96 + rand() * 0.26;
      const steps = 4;
      for (let s = 1; s <= steps; s++) {
        pushNode(0.16, MathUtil.lerp(rStart, rEnd, s / steps), true);
      }
    } else if (feat === 5) {
      // 5: Двойной апекс с коротким прямиком между вершинами
      const peakR = 1.14 + rand() * 0.12;
      pushNode(0.26 + rand() * 0.08, peakR, false);
      pushNode(0.15, peakR - (0.20 + rand() * 0.08), false);
      pushNode(0.15, peakR + (rand() - 0.5) * 0.06, false);
      pushNode(0.22, 1.02 + rand() * 0.10, false);
    } else {
      // 6: Длинная слипстрим-прямая с быстрым изломом (kink) и крутым торможением в конце
      pushNode(0.42 + rand() * 0.14, 1.02 + rand() * 0.10, false);
      pushNode(0.40 + rand() * 0.14, 1.18 + rand() * 0.12, false);
      pushNode(0.14, 0.88 + rand() * 0.12, false);
    }
  }

  return nodes;
}

/**
 * Процедурная генерация протяжённого кольцевого трека (~2.4–3.2 км, ~32–44 сек на круг):
 * полностью детерминирована от state.circuitSeedId, поддерживает случайное направление обхода (CW/CCW),
 * произвольную ориентацию стартовой прямой, 6 макро-форм и разнообразные комбинации поворотов.
 */
export function buildCircuitTrack(explicitSeed = null) {
  state.segments = [];
  state.minimapCacheKey = '';
  state.skidWriteIdx = 0;
  state.circuitSeedId = Number.isInteger(explicitSeed)
    ? explicitSeed
    : (1000 + Math.floor(Math.random() * 9000));

  const rand = createSeededRandom(state.circuitSeedId);

  // Протяжённость круга увеличена в ~3.45x относительно старых 520..660 сегментов (~1800..2350 сегментов)
  const patternCycle = RUMBLE_LENGTH * 2;
  const cfgMin = GAME_CONFIG.circuit.minSegments || 1800;
  const cfgMax = GAME_CONFIG.circuit.maxSegments || 2350;
  const effMin = cfgMin < 1000 ? Math.round(cfgMin * 3.45) : cfgMin;
  const effMax = cfgMax < 1000 ? Math.round(cfgMax * 3.55) : cfgMax;
  const minSegs = Math.ceil(effMin / patternCycle) * patternCycle;
  const maxSegs = Math.floor(Math.max(minSegs, effMax) / patternCycle) * patternCycle;
  const cycleSteps = Math.max(0, Math.floor((maxSegs - minSegs) / patternCycle));
  const numSegments = minSegs + Math.floor(rand() * (cycleSteps + 1)) * patternCycle;

  // Макро-геометрия автодрома: стиль, направление движения (CW/CCW), поворот на карте, пропорции и сдвиг
  const styleIdx = Math.floor(rand() * CIRCUIT_STYLE_WEIGHTS.length);
  const turnDir = rand() < 0.5 ? 1 : -1;
  const baseRot = rand() * TAU;
  const aspectX = 1.06 + rand() * 0.42;
  const aspectY = 0.86 + rand() * 0.30;
  const shearX = (rand() - 0.5) * 0.28;

  // Гармоники общей формы (треугольная, L-образная, фасолевидная, гантелевидная и т.д.)
  const envA1 = 0.06 + rand() * 0.14;
  const envA2 = 0.08 + rand() * 0.16;
  const envA3 = (styleIdx === 1 || styleIdx === 3 ? 0.10 : 0.03) + rand() * 0.11;
  const envP1 = rand() * TAU;
  const envP2 = rand() * TAU;
  const envP3 = rand() * TAU;

  const evalMacroPoint = (phi, rNorm, outObj) => {
    const env = MathUtil.clamp(
      1.0 +
        envA1 * Math.cos(phi + envP1) +
        envA2 * Math.cos(2 * phi + envP2) +
        envA3 * Math.cos(3 * phi + envP3),
      0.68,
      1.38
    );
    const ang = baseRot + turnDir * phi;
    const rad = rNorm * env;
    const y = Math.sin(ang) * rad * aspectY;
    const x = Math.cos(ang) * rad * aspectX + y * shearX;
    outObj.x = x;
    outObj.y = y;
  };

  // Стартовая прямая занимает умеренные ~8–10% круга (достаточно для решётки из 8 болидов и разгона к 1-му виражу)
  const startSpanRad = 0.44 + rand() * 0.12;
  const startGridFrac = 0.42; // 42% прямой позади линии старта под решётку, 58% впереди до 1-го поворота
  const startPhiA = -startSpanRad * startGridFrac;
  const startPhiB = startSpanRad * (1 - startGridFrac);
  const startR = 1.06 + rand() * 0.08;

  const sectorNodes = buildCircuitSectorNodes(rand, styleIdx);
  let weightSum = 0;
  for (let i = 0; i < sectorNodes.length; i++) {
    weightSum += sectorNodes[i].w;
  }

  // Строим опорные вершины секторов по кругу от конца стартовой прямой (startPhiB) до её начала (TAU + startPhiA)
  const availAngle = TAU - startSpanRad;
  const anchors = [];
  const tmpPt = { x: 0, y: 0 };

  evalMacroPoint(startPhiA, startR, tmpPt);
  const startPtA = { x: tmpPt.x, y: tmpPt.y, phi: startPhiA, r: startR, isArc: false };

  evalMacroPoint(startPhiB, startR, tmpPt);
  const startPtB = { x: tmpPt.x, y: tmpPt.y, phi: startPhiB, r: startR, isArc: false };

  anchors.push(startPtB);
  let accPhi = startPhiB;
  for (let i = 0; i < sectorNodes.length; i++) {
    const nd = sectorNodes[i];
    accPhi += (nd.w / weightSum) * availAngle;
    // Последний узел перед возвратом на стартовую прямую плавно подводит к началу стартовой хорды startPtA
    if (i === sectorNodes.length - 1) {
      anchors.push({
        x: startPtA.x,
        y: startPtA.y,
        phi: TAU + startPhiA,
        r: startR,
        isArc: false
      });
    } else {
      evalMacroPoint(accPhi, nd.r, tmpPt);
      anchors.push({ x: tmpPt.x, y: tmpPt.y, phi: accPhi, r: nd.r, isArc: nd.isArc });
    }
  }

  // Дискретизация контура с началом строго на линии старта/финиша (42% вдоль стартовой прямой)
  const subPerEdge = 36;
  const startPostSteps = 28;
  const startPreSteps = 20;
  const rawCount = startPostSteps + (anchors.length - 1) * subPerEdge + startPreSteps;
  ensureTrackScratchBuffers(rawCount, numSegments);

  const startLineX = MathUtil.lerp(startPtA.x, startPtB.x, startGridFrac);
  const startLineY = MathUtil.lerp(startPtA.y, startPtB.y, startGridFrac);

  let rawWrite = 0;
  // 1) Часть стартовой прямой после линии старта до входа в 1-й поворот
  for (let s = 0; s < startPostSteps; s++) {
    const t = s / startPostSteps;
    _rawX[rawWrite] = MathUtil.lerp(startLineX, startPtB.x, t);
    _rawY[rawWrite] = MathUtil.lerp(startLineY, startPtB.y, t);
    rawWrite++;
  }

  // 2) Все гоночные сектора по кругу (прямые хорды дают нулевую кривизну, дуги — плавные виражи)
  for (let i = 0; i < anchors.length - 1; i++) {
    const a0 = anchors[i];
    const a1 = anchors[i + 1];
    for (let s = 0; s < subPerEdge; s++) {
      const t = s / subPerEdge;
      if (a1.isArc) {
        const phi = MathUtil.lerp(a0.phi, a1.phi, t);
        const r = MathUtil.easeInOut(a0.r, a1.r, t);
        evalMacroPoint(phi, r, tmpPt);
        _rawX[rawWrite] = tmpPt.x;
        _rawY[rawWrite] = tmpPt.y;
      } else {
        _rawX[rawWrite] = a0.x + (a1.x - a0.x) * t;
        _rawY[rawWrite] = a0.y + (a1.y - a0.y) * t;
      }
      rawWrite++;
    }
  }

  // 3) Выход на стартовую прямую и зона стартовой решётки до замыкания в seg[0]
  for (let s = 0; s < startPreSteps; s++) {
    const t = s / startPreSteps;
    _rawX[rawWrite] = MathUtil.lerp(startPtA.x, startLineX, t);
    _rawY[rawWrite] = MathUtil.lerp(startPtA.y, startLineY, t);
    rawWrite++;
  }

  resampleClosedLoopFlat(_rawX, _rawY, rawCount, _loopX, _loopY, numSegments, _rawCumLen);

  // Лёгкая начальная полировка входов/выходов виражей (3 прохода малого окна сохраняют прямые и шиканы)
  for (let p = 0; p < 3; p++) {
    smoothClosedLoopPrefix(_loopX, _loopY, _smoothX, _smoothY, numSegments, 4, null);
    const tmpX = _loopX; _loopX = _smoothX; _smoothX = tmpX;
    const tmpY = _loopY; _loopY = _smoothY; _smoothY = tmpY;
  }
  resampleClosedLoopFlat(_loopX, _loopY, numSegments, _smoothX, _smoothY, numSegments, _loopCumLen);
  {
    const tmpX = _loopX; _loopX = _smoothX; _smoothX = tmpX;
    const tmpY = _loopY; _loopY = _smoothY; _smoothY = tmpY;
  }

  // Адаптивное сглаживание по локальному бюджету кривизны: скругляет только слишком узкие пики шпилек,
  // не размывая прямые, шиканы и S-связки на остальной части трассы
  const maxAllowedTurnRad = (MAX_CIRCUIT_CURVE * 0.98) / SEGMENT_LENGTH;
  let maxAbsTurn = computeClosedLoopTurnAnglesFlat(_loopX, _loopY, numSegments, _headings, _dThetas);
  let adaptPass = 0;

  while (maxAbsTurn > maxAllowedTurnRad && adaptPass < 24) {
    adaptPass++;
    for (let i = 0; i < numSegments; i++) {
      const absDt = Math.abs(_dThetas[i]);
      if (absDt > maxAllowedTurnRad * 0.90) {
        const excess = Math.min(1, (absDt - maxAllowedTurnRad * 0.85) / (maxAllowedTurnRad * 1.5));
        _winHalf[i] = Math.round(6 + excess * (MAX_SMOOTH_HALF_WIN - 6));
      } else {
        _winHalf[i] = 1;
      }
    }

    // Двухпроходная пирамидальная огибающая гарантирует |win[i+1] - win[i]| <= 1 без изломов кривизны
    for (let k = 0; k < numSegments * 2; k++) {
      const curr = k % numSegments;
      const prev = curr === 0 ? numSegments - 1 : curr - 1;
      if (_winHalf[prev] - 1 > _winHalf[curr]) _winHalf[curr] = _winHalf[prev] - 1;
    }
    for (let k = numSegments * 2 - 1; k >= 0; k--) {
      const curr = k % numSegments;
      const next = curr + 1 === numSegments ? 0 : curr + 1;
      if (_winHalf[next] - 1 > _winHalf[curr]) _winHalf[curr] = _winHalf[next] - 1;
    }

    smoothClosedLoopPrefix(_loopX, _loopY, _smoothX, _smoothY, numSegments, 0, _winHalf);
    if (adaptPass % 4 === 0) {
      resampleClosedLoopFlat(_smoothX, _smoothY, numSegments, _loopX, _loopY, numSegments, _loopCumLen);
    } else {
      const tmpX = _loopX; _loopX = _smoothX; _smoothX = tmpX;
      const tmpY = _loopY; _loopY = _smoothY; _smoothY = tmpY;
    }
    maxAbsTurn = computeClosedLoopTurnAnglesFlat(_loopX, _loopY, numSegments, _headings, _dThetas);
  }

  // Финальная равномерная передискретизация и микро-сглаживание C2-переходов
  smoothClosedLoopPrefix(_loopX, _loopY, _smoothX, _smoothY, numSegments, 2, null);
  resampleClosedLoopFlat(_smoothX, _smoothY, numSegments, _loopX, _loopY, numSegments, _loopCumLen);
  computeClosedLoopTurnAnglesFlat(_loopX, _loopY, numSegments, _headings, _dThetas);

  // Вписываем контур в нормализованный квадрат [0..1] × [0..1] для миникарты HUD
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < numSegments; i++) {
    const px = _loopX[i];
    const py = _loopY[i];
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);
  const maxSpan = Math.max(spanX, spanY);
  const padX = (maxSpan - spanX) * 0.5;
  const padY = (maxSpan - spanY) * 0.5;

  // Многочастотный рельеф высот, масштабированный под 3.5x длину круга (живые подъёмы и гребни)
  const freq1 = 2 + Math.floor(rand() * 2); // 2..3 длинные волны
  const freq2 = 5 + Math.floor(rand() * 2); // 5..6 средних холмов
  const freq3 = 8 + Math.floor(rand() * 3); // 8..10 локальных перегибов
  const phase1 = rand() * TAU;
  const phase2 = rand() * TAU;
  const phase3 = rand() * TAU;
  const amp1 = (11 + rand() * 11) * SEGMENT_LENGTH;
  const amp2 = (6 + rand() * 7) * SEGMENT_LENGTH;
  const amp3 = (2.5 + rand() * 3.5) * SEGMENT_LENGTH;

  for (let i = 0; i < numSegments; i++) {
    const tNext = ((i + 1) % numSegments) / numSegments;
    const edgeDist = Math.min(tNext, 1 - tNext);
    // Горизонтальная площадка в зоне стартовой решётки (~60 сегментов вокруг линии старта)
    const hillEnvelope = Math.min(1, Math.pow(edgeDist / 0.032, 2));
    const worldY = (
      amp1 * Math.sin(TAU * freq1 * tNext + phase1) +
      amp2 * Math.sin(TAU * freq2 * tNext + phase2) +
      amp3 * Math.sin(TAU * freq3 * tNext + phase3)
    ) * hillEnvelope;

    const curveVal = MathUtil.clamp(_dThetas[i] * SEGMENT_LENGTH, -MAX_CIRCUIT_CURVE, MAX_CIRCUIT_CURVE);
    addSegment(curveVal, worldY, true);

    const seg = state.segments[i];
    seg.mapX = (_loopX[i] - minX + padX) / maxSpan;
    seg.mapY = (_loopY[i] - minY + padY) / maxSpan;
    seg.mapHeading = _headings[i];
  }

  const segments = state.segments;
  closeTrackElevationLoop(segments);

  state.trackLength = segments.length * SEGMENT_LENGTH;
  applySharpTurnGuardrails(GAME_CONFIG.circuit.guardrailCurveThreshold);

  segments[0].isStartFinish = true;
  addSprite(0, 'start_arch', 0);

  const totalSegs = segments.length;

  for (let n = 0; n < totalSegs; n++) {
    const seg = segments[n];
    const nearStartFinish = n <= 3 || n >= totalSegs - 3;

    if (!nearStartFinish && Math.abs(seg.curve) > 5.4 && n % 5 === 0) {
      const signSide = seg.curve > 0 ? -1 : 1;
      const sideHasRail = signSide < 0 ? seg.guardrailLeft : seg.guardrailRight;
      const signOffset = sideHasRail ? 1.38 : 1.30;
      addSprite(n, seg.curve > 0 ? 'chevron_right' : 'chevron_left', signSide * signOffset);
    }

    if (!nearStartFinish && n % 16 === 6) {
      addSprite(n, 'lamp', -1.34);
      addSprite(n, 'lamp', 1.34);
    }

    if (n % 8 === 2) {
      const bgLeftVar = (n * 5 + state.circuitSeedId) % 6;
      addSprite(n, 'city_building_bg', -(3.85 + (bgLeftVar % 3) * 0.24), bgLeftVar);
    }
    if (n % 8 === 6) {
      const bgRightVar = (n * 7 + state.circuitSeedId + 2) % 6;
      addSprite(n, 'city_building_bg', 3.85 + (bgRightVar % 3) * 0.24, bgRightVar);
    }

    if (n > 20 && n < totalSegs - 20 && n % 65 === 23) {
      const side = (Math.floor(n / 65) % 2 === 0) ? -1.62 : 1.62;
      addSprite(n, 'billboard', side);
    }
  }

  // Первый слой 3D-кварталов вдоль проспекта с переулками и открытыми городскими площадями
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const sideSign = sideIdx === 0 ? -1 : 1;
    let cursor = sideIdx === 0 ? 4 : 8;
    let blockIdx = 0;

    while (cursor < totalSegs - 8) {
      const variant = (blockIdx * 7 + state.circuitSeedId + sideIdx * 3) % 6;
      const depthSegs = 5 + ((blockIdx + sideIdx) % 3);
      if (cursor + depthSegs > totalSegs - 3) break;

      const innerOffset = 2.18 + (variant % 3) * 0.05;
      const widthNorm = 1.08 + (variant % 4) * 0.09;
      addCityBuilding3D(cursor, sideSign, innerOffset, variant, depthSegs, widthNorm);

      const isPlazaGap = (blockIdx + sideIdx * 4) % 9 === 6;
      const alleyGap = isPlazaGap ? (10 + (blockIdx % 4)) : (4 + ((blockIdx * 3 + sideIdx) % 3));
      cursor += depthSegs + alleyGap;
      blockIdx++;
    }
  }
}