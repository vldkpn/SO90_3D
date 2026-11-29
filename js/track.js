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

// Предельно допустимая кривизна кольцевой трассы (острые, но физически проходимые повороты)
const MAX_CIRCUIT_CURVE = 7.6;

// Параметры геометрии защитных отбойников в кольцевом режиме:
// расширенный запас до/после пика кривизны и склейка коротких разрывов устраняют внезапное появление секций
const GUARDRAIL_LEAD_PAD_SEGS = 6;
const GUARDRAIL_BRIDGE_GAP_SEGS = 4;
const GUARDRAIL_TAPER_SCALES = Object.freeze([0.38, 0.72, 0.90]);

// Переиспользуемые неизменяемые палитры сегментов (чистый асфальт, краевая разметка и спокойная асфальтовая обочина без двухцветного поребрика)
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

// Городская палитра для кольцевого Гран-при (тёмный ночной бетон/плитка тротуара вместо обочины)
const PALETTE_CITY_DARK = Object.freeze({
  ...PALETTE_DARK,
  grass: '#17122b'
});

const PALETTE_CITY_LIGHT = Object.freeze({
  ...PALETTE_LIGHT,
  grass: '#1e1836'
});

// Кольцевой индекс перезаписи следов торможения за O(1) вместо Array.shift()
let skidWriteIdx = 0;

/**
 * Обновляет сохранённую точку предыдущего сэмпла тормозного следа на месте без создания нового объекта в куче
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
 * Запись следов торможения для игрока (sampleOwner = null) или ИИ-соперника.
 * Использует кольцевой пул объектов с мономорфной формой (0 аллокаций и 0 смен hidden class в V8 после заполнения).
 */
export function recordSkidMarks(currZ, currX, alpha, fallbackBackDist = 0, sampleOwner = null) {
  const trackLength = state.trackLength;
  const totalSegs = state.segments.length;
  if (trackLength <= 0 || totalSegs === 0) return;

  if (state.skidMarksList.length === 0) {
    skidWriteIdx = 0;
  }

  let prev = sampleOwner ? sampleOwner.prevSkidSample : state.prevSkidSample;

  if (!prev) {
    if (fallbackBackDist > 1) {
      const startZ = (((currZ - fallbackBackDist) % trackLength) + trackLength) % trackLength;
      prev = updatePrevSkidSample(sampleOwner, null, startZ, currX);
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
    const offsetInSeg = (((curPos - segStart) % SEGMENT_LENGTH) + SEGMENT_LENGTH) % SEGMENT_LENGTH;
    const distToSegEnd = SEGMENT_LENGTH - offsetInSeg;
    const reachesSegEnd = rem >= distToSegEnd - 1e-4;
    const step = reachesSegEnd ? distToSegEnd : rem;

    // Пропускаем вырожденные микро-шаги на границах сегментов из-за погрешности float
    if (step >= 0.05) {
      const t1 = offsetInSeg / SEGMENT_LENGTH;
      const t2 = Math.min(1, (offsetInSeg + step) / SEGMENT_LENGTH);
      const frac1 = (dz - rem) / dz;
      const frac2 = Math.min(1, (dz - rem + step) / dz);

      const x1 = MathUtil.lerp(prev.x, currX, frac1);
      const x2 = MathUtil.lerp(prev.x, currX, frac2);

      if (state.skidMarksList.length < MAX_SKID_MARKS) {
        const mark = { seg, t1, x1, t2, x2, alpha, color: undefined };
        seg.skidMarks.push(mark);
        state.skidMarksList.push(mark);
      } else {
        // Переиспользуем старейший объект следа из кольцевого буфера с O(1) удалением swap-and-pop без сдвига массива
        const reused = state.skidMarksList[skidWriteIdx];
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
          state.skidMarksList[skidWriteIdx] = fallbackMark;
        }
        skidWriteIdx = (skidWriteIdx + 1) % MAX_SKID_MARKS;
      }
    }

    // При достижении границы переходим точно на начало следующего сегмента без накопления float-погрешности
    if (reachesSegEnd) {
      curPos = ((seg.index + 1) % totalSegs) * SEGMENT_LENGTH;
    } else {
      curPos = (curPos + step) % trackLength;
    }
    rem -= step;
  }

  updatePrevSkidSample(sampleOwner, prev, currZ, currX);
}

function lastY() {
  return state.segments.length === 0
    ? 0
    : state.segments[state.segments.length - 1].p2.world.y;
}

/**
 * Создаёт новый сегмент дорожного полотна с предрасчитанным продольным уклоном (slope),
 * флагом источника верхнего света (lightSource) и коэффициентами плавного скоса отбойников.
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
    curve: curve,
    // Предрасчитанный тангенс продольного уклона для бесшовной интерполяции наклона камеры (pitch)
    slope: (y - prevY) / SEGMENT_LENGTH,
    // Кэшированный тип верхнего источника света для бегущего блика по кузову: 0 — нет, 1 — фонарь, 2 — чекпоинт, 3 — старт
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

/**
 * Смыкает высоту последнего сегмента петли с нулевым сегментом и актуализирует его уклон (slope)
 */
function closeTrackElevationLoop(segments) {
  const totalSegs = segments.length;
  if (totalSegs === 0) return;
  const lastSeg = segments[totalSegs - 1];
  lastSeg.p2.world.y = segments[0].p1.world.y;
  lastSeg.slope = (lastSeg.p2.world.y - lastSeg.p1.world.y) / SEGMENT_LENGTH;
}

/**
 * Вычисляет суммарный вес кривизны одного участка addRoad(enter, hold, leave, 1.0) для точного замыкания курса петли
 */
function computeRoadUnitCurveWeight(enter, hold, leave) {
  let weight = hold;
  for (let n = 0; n < enter; n++) {
    weight += MathUtil.easeIn(0, 1, n / enter);
  }
  for (let n = 0; n < leave; n++) {
    weight += MathUtil.easeInOut(1, 0, n / leave);
  }
  return weight;
}

function addRoad(enter, hold, leave, curve, yDelta) {
  const startY = lastY();
  const endY = startY + yDelta * SEGMENT_LENGTH;
  const total = enter + hold + leave;
  for (let n = 0; n < enter; n++) {
    addSegment(
      MathUtil.easeIn(0, curve, n / enter),
      MathUtil.easeInOut(startY, endY, (n + 1) / total)
    );
  }
  for (let n = 0; n < hold; n++) {
    addSegment(
      curve,
      MathUtil.easeInOut(startY, endY, (enter + n + 1) / total)
    );
  }
  for (let n = 0; n < leave; n++) {
    addSegment(
      MathUtil.easeInOut(curve, 0, n / leave),
      MathUtil.easeInOut(startY, endY, (enter + hold + n + 1) / total)
    );
  }
}

/**
 * Добавляет придорожный спрайт к сегменту и помечает наличие источника освещения над трассой за O(1)
 */
function addSprite(segIndex, type, offset, variant = 0) {
  if (segIndex < 0 || segIndex >= state.segments.length) return;
  const seg = state.segments[segIndex];
  seg.sprites.push({ type, offset, variant });
  if (type === 'start_arch') {
    seg.lightSource = 3;
  } else if (type === 'checkpoint_arch') {
    seg.lightSource = 2;
  } else if (type === 'lamp' && seg.lightSource === 0) {
    seg.lightSource = 1;
  }
}

/**
 * Добавляет объёмное 3D-здание первого слоя (spanning startSegIndex..endIdx) на дальний сегмент endIdx
 * для точного порядка художника относительно фонарей, знаков и машин вдоль боковой стены.
 */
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

/**
 * Склеивает короткие разрывы между соседними секциями отбойника на одной стороне дороги,
 * чтобы ограждение не дробилось на мелкие куски внутри составного виража.
 */
function bridgeShortGuardrailGaps(segments, propName, maxGap) {
  const total = segments.length;
  for (let i = 0; i < total; i++) {
    if (!segments[i][propName]) continue;
    for (let gap = 1; gap <= maxGap; gap++) {
      const nextIdx = (i + gap + 1) % total;
      if (segments[nextIdx][propName]) {
        for (let fill = 1; fill <= gap; fill++) {
          segments[(i + fill) % total][propName] = true;
        }
        break;
      }
    }
  }
}

/**
 * Вычисляет плавный скос высоты (0.38 -> 0.72 -> 0.90 -> 1.0) на входных и выходных концах каждой
 * непрерывной ленты отбойника и синхронизирует поперечный отступ знаков шевронов с наличием барьера.
 */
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

    // Синхронизируем позицию знаков опасного поворота при переключении сложности в меню без пересборки трека
    if (seg.sprites.length > 0) {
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
}

/**
 * Расставляет внешние защитные отбойники на крутых виражах кольцевой трассы в режиме «Легко»
 */
export function applySharpTurnGuardrails(curveThreshold) {
  const segments = state.segments;
  if (!segments.length) return;
  const total = segments.length;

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
        if (isRightTurn) {
          segments[idx].guardrailLeft = true;
        } else {
          segments[idx].guardrailRight = true;
        }
      }
    }
  }

  bridgeShortGuardrailGaps(segments, 'guardrailLeft', GUARDRAIL_BRIDGE_GAP_SEGS);
  bridgeShortGuardrailGaps(segments, 'guardrailRight', GUARDRAIL_BRIDGE_GAP_SEGS);
  computeGuardrailScalesAndSyncChevrons(segments);
}

/**
 * Классическая бесконечная шоссейная петля для режимов свободного заезда ('oneway' и 'oncoming').
 * Интеграл кривизны и профиль высот точно замкнуты в ноль, исключая дрейф горизонта и солнца на последующих кругах.
 */
export function buildTrack() {
  state.segments = [];
  skidWriteIdx = 0;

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

  // Вычисляем точный замыкающий поворот, чтобы суммарный угловой сдвиг горизонта за круг был строго равен 0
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

  // Равномерная расстановка чекпоинтов с гарантированным совпадением последнего с сегментом 0
  const cpCount = Math.max(1, Math.round(totalSegs / CHECKPOINT_INTERVAL));
  for (let c = 1; c <= cpCount; c++) {
    const cpIdx = Math.round((c * totalSegs) / cpCount) % totalSegs;
    segments[cpIdx].isCheckpoint = true;
    addSprite(cpIdx, 'checkpoint_arch', 0);
  }

  for (let n = 0; n < totalSegs; n++) {
    // Расширенная чистая зона (±3 сегмента) вокруг арок исключает клиппинг пальм и фонарей с опорами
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

function evalCatmullRomAxis(v0, v1, v2, v3, t, t2, t3) {
  return 0.5 * (
    (2 * v1) +
    (-v0 + v2) * t +
    (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
    (-v0 + 3 * v1 - 3 * v2 + v3) * t3
  );
}

/**
 * Равномерная передискретизация замкнутого контура в типизированные буферы (без аллокации объектов)
 */
function resampleClosedLoopFlat(srcX, srcY, srcCount, dstX, dstY, numSegments, cumLenBuf) {
  cumLenBuf[0] = 0;
  let totalArc = 0;
  for (let i = 0; i < srcCount; i++) {
    const nextIdx = (i + 1) % srcCount;
    totalArc += Math.hypot(srcX[nextIdx] - srcX[i], srcY[nextIdx] - srcY[i]);
    cumLenBuf[i + 1] = totalArc;
  }

  let rawIdx = 0;
  for (let i = 0; i < numSegments; i++) {
    const targetS = (i / numSegments) * totalArc;
    while (rawIdx < srcCount - 1 && cumLenBuf[rawIdx + 1] < targetS) {
      rawIdx++;
    }
    const segStartS = cumLenBuf[rawIdx];
    const segEndS = cumLenBuf[rawIdx + 1];
    const frac = segEndS > segStartS ? (targetS - segStartS) / (segEndS - segStartS) : 0;
    const nextIdx = (rawIdx + 1) % srcCount;
    dstX[i] = MathUtil.lerp(srcX[rawIdx], srcX[nextIdx], frac);
    dstY[i] = MathUtil.lerp(srcY[rawIdx], srcY[nextIdx], frac);
  }
}

function computeClosedLoopTurnAnglesFlat(ptsX, ptsY, n, headingsOut, dThetasOut) {
  for (let i = 0; i < n; i++) {
    const nextIdx = (i + 1) % n;
    headingsOut[i] = Math.atan2(ptsY[nextIdx] - ptsY[i], ptsX[nextIdx] - ptsX[i]);
  }

  let maxAbsTurn = 0;
  for (let i = 0; i < n; i++) {
    const nextHeading = headingsOut[(i + 1) % n];
    const diff = nextHeading - headingsOut[i];
    const dt = Math.atan2(Math.sin(diff), Math.cos(diff));
    dThetasOut[i] = dt;
    const absDt = Math.abs(dt);
    if (absDt > maxAbsTurn) maxAbsTurn = absDt;
  }
  return maxAbsTurn;
}

/**
 * Процедурная генерация замкнутого кольцевого трека с гладким профилем высот и кривизны.
 * Полностью детерминирована от state.circuitSeedId (одинаковый ТРЕК #XXXX даёт идентичную трассу и рельеф).
 */
export function buildCircuitTrack(explicitSeed = null) {
  state.segments = [];
  state.minimapCacheKey = '';
  skidWriteIdx = 0;
  state.circuitSeedId = Number.isInteger(explicitSeed)
    ? explicitSeed
    : (1000 + Math.floor(Math.random() * 9000));

  const rand = createSeededRandom(state.circuitSeedId);
  const numCtrl = 12;
  const aspectStretch = 1.24 + rand() * 0.34;

  const weights = new Float64Array(numCtrl);
  let weightSum = 0;
  for (let k = 0; k < numCtrl; k++) {
    const isStartZone = k === 0 || k === 1 || k === numCtrl - 1;
    const w = isStartZone ? 1.15 : (0.84 + rand() * 0.38);
    weights[k] = w;
    weightSum += w;
  }

  const angles = new Float64Array(numCtrl);
  let accAngle = 0;
  for (let k = 0; k < numCtrl; k++) {
    angles[k] = accAngle;
    accAngle += (weights[k] / weightSum) * Math.PI * 2;
  }

  const radii = new Float64Array(numCtrl);
  radii.fill(1.0);
  let idx = 2;
  while (idx <= numCtrl - 3) {
    const featureRoll = rand();
    if (featureRoll < 0.44 && idx <= numCtrl - 5) {
      radii[idx] = 1.18 + rand() * 0.10;
      radii[idx + 1] = 0.68 + rand() * 0.10;
      radii[idx + 2] = 1.16 + rand() * 0.10;
      idx += 3;
    } else if (featureRoll < 0.76 && idx <= numCtrl - 6) {
      radii[idx] = 1.16 + rand() * 0.10;
      radii[idx + 1] = 0.72 + rand() * 0.10;
      radii[idx + 2] = 1.14 + rand() * 0.10;
      radii[idx + 3] = 0.70 + rand() * 0.10;
      idx += 4;
    } else {
      radii[idx] = rand() < 0.5 ? (0.70 + rand() * 0.10) : (1.18 + rand() * 0.10);
      idx += 1;
    }
  }

  const ctrlX = new Float64Array(numCtrl);
  const ctrlY = new Float64Array(numCtrl);
  for (let k = 0; k < numCtrl; k++) {
    const phi = angles[k];
    ctrlX[k] = Math.cos(phi) * radii[k] * aspectStretch;
    ctrlY[k] = Math.sin(phi) * radii[k];
  }

  const startStraightX = aspectStretch * 1.05;
  ctrlX[0] = startStraightX;
  ctrlY[0] = 0;
  ctrlX[1] = startStraightX;
  ctrlY[1] = Math.sin(angles[1]) * 1.05;
  ctrlX[numCtrl - 1] = startStraightX;
  ctrlY[numCtrl - 1] = Math.sin(angles[numCtrl - 1]) * 1.05;

  const samplesPerSpan = 220;
  const rawCount = numCtrl * samplesPerSpan;
  const rawX = new Float64Array(rawCount);
  const rawY = new Float64Array(rawCount);

  let rawWrite = 0;
  for (let i = 0; i < numCtrl; i++) {
    const i0 = (i - 1 + numCtrl) % numCtrl;
    const i1 = i;
    const i2 = (i + 1) % numCtrl;
    const i3 = (i + 2) % numCtrl;
    for (let s = 0; s < samplesPerSpan; s++) {
      const t = s / samplesPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      rawX[rawWrite] = evalCatmullRomAxis(ctrlX[i0], ctrlX[i1], ctrlX[i2], ctrlX[i3], t, t2, t3);
      rawY[rawWrite] = evalCatmullRomAxis(ctrlY[i0], ctrlY[i1], ctrlY[i2], ctrlY[i3], t, t2, t3);
      rawWrite++;
    }
  }

  // Квантуем длину круга кратно полному циклу пунктира разметки (2 * RUMBLE_LENGTH = 10) для бесшовного стыка
  const patternCycle = RUMBLE_LENGTH * 2;
  const minSegs = Math.ceil(GAME_CONFIG.circuit.minSegments / patternCycle) * patternCycle;
  const maxSegs = Math.floor(GAME_CONFIG.circuit.maxSegments / patternCycle) * patternCycle;
  const cycleSteps = Math.max(0, Math.floor((maxSegs - minSegs) / patternCycle));
  const numSegments = minSegs + Math.floor(rand() * (cycleSteps + 1)) * patternCycle;

  const loopX = new Float64Array(numSegments);
  const loopY = new Float64Array(numSegments);
  const smoothX = new Float64Array(numSegments);
  const smoothY = new Float64Array(numSegments);
  const rawCumLen = new Float64Array(rawCount + 1);
  const loopCumLen = new Float64Array(numSegments + 1);
  const headings = new Float64Array(numSegments);
  const dThetas = new Float64Array(numSegments);

  resampleClosedLoopFlat(rawX, rawY, rawCount, loopX, loopY, numSegments, rawCumLen);
  // Ограничиваем максимальную кривизну для честной физики и точного соответствия 3D-дороги контуру миникарты
  const maxAllowedTurnRad = MAX_CIRCUIT_CURVE / SEGMENT_LENGTH;
  let maxAbsTurn = computeClosedLoopTurnAnglesFlat(loopX, loopY, numSegments, headings, dThetas);
  let smoothPasses = 0;

  // Равномерное 7-точечное сглаживание [1, 3, 6, 8, 6, 3, 1]/28 быстро доводит углы контура до maxAllowedTurnRad
  while (maxAbsTurn > maxAllowedTurnRad && smoothPasses < 140) {
    smoothPasses++;
    for (let i = 0; i < numSegments; i++) {
      const m3 = (i - 3 + numSegments) % numSegments;
      const m2 = (i - 2 + numSegments) % numSegments;
      const m1 = (i - 1 + numSegments) % numSegments;
      const p1 = (i + 1) % numSegments;
      const p2 = (i + 2) % numSegments;
      const p3 = (i + 3) % numSegments;

      smoothX[i] = (
        loopX[m3] + 3 * loopX[m2] + 6 * loopX[m1] +
        8 * loopX[i] +
        6 * loopX[p1] + 3 * loopX[p2] + loopX[p3]
      ) / 28;
      smoothY[i] = (
        loopY[m3] + 3 * loopY[m2] + 6 * loopY[m1] +
        8 * loopY[i] +
        6 * loopY[p1] + 3 * loopY[p2] + loopY[p3]
      ) / 28;
    }
    resampleClosedLoopFlat(smoothX, smoothY, numSegments, loopX, loopY, numSegments, loopCumLen);
    maxAbsTurn = computeClosedLoopTurnAnglesFlat(loopX, loopY, numSegments, headings, dThetas);
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < numSegments; i++) {
    const px = loopX[i];
    const py = loopY[i];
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

  const hillPhase1 = rand() * Math.PI * 2;
  const hillPhase2 = rand() * Math.PI * 2;
  const hillAmp1 = (6 + rand() * 8) * SEGMENT_LENGTH;
  const hillAmp2 = (3 + rand() * 5) * SEGMENT_LENGTH;

  for (let i = 0; i < numSegments; i++) {
    const tNext = ((i + 1) % numSegments) / numSegments;
    const edgeDist = Math.min(tNext, 1 - tNext);
    const hillEnvelope = Math.min(1, Math.pow(edgeDist / 0.08, 2));
    const worldY = (
      hillAmp1 * Math.sin(2 * Math.PI * tNext + hillPhase1) +
      hillAmp2 * Math.sin(4 * Math.PI * tNext + hillPhase2)
    ) * hillEnvelope;

    const curveVal = MathUtil.clamp(dThetas[i] * SEGMENT_LENGTH, -MAX_CIRCUIT_CURVE, MAX_CIRCUIT_CURVE);
    addSegment(curveVal, worldY, true);

    const seg = state.segments[i];
    seg.mapX = (loopX[i] - minX + padX) / maxSpan;
    seg.mapY = (loopY[i] - minY + padY) / maxSpan;
    seg.mapHeading = headings[i];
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
    // Свободная от декораций зона ±3 сегмента вокруг стартовой арки исключает наложение фонарей на опоры
    const nearStartFinish = n <= 3 || n >= totalSegs - 3;

    if (!nearStartFinish && Math.abs(seg.curve) > 5.6 && n % 5 === 0) {
      const signSide = seg.curve > 0 ? -1 : 1;
      const sideHasRail = signSide < 0 ? seg.guardrailLeft : seg.guardrailRight;
      const signOffset = sideHasRail ? 1.38 : 1.30;
      addSprite(n, seg.curve > 0 ? 'chevron_right' : 'chevron_left', signSide * signOffset);
    }

    // В ночном городе уличные фонари стоят чуть плотнее, усиливая ритм и блики на асфальте
    if (!nearStartFinish && n % 16 === 6) {
      addSprite(n, 'lamp', -1.34);
      addSprite(n, 'lamp', 1.34);
    }

    // Второй слой застройки (спрайтовые небоскрёбы позади 3D-кварталов) с шахматным ритмом по обе стороны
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

  // Первый слой застройки (ближе к дороге): настоящие 3D-здания с переулками по обе стороны проспекта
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

      const alleyGap = 4 + ((blockIdx * 3 + sideIdx) % 3);
      cursor += depthSegs + alleyGap;
      blockIdx++;
    }
  }
}