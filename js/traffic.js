import {
  GAME_CONFIG,
  STATE,
  ROAD_WIDTH,
  SEGMENT_LENGTH,
  DRAW_DISTANCE,
  PROJ_HALF_WIDTH,
  PLAYER_LEN_Z,
  PLAYER_WIDTH_NORM,
  TRAFFIC_SCAN_DIST_Z,
  ONCOMING_DETECT_DIST_Z,
  ONCOMING_HORN_DIST_Z,
  MAX_SPEED,
  ACCEL,
  OFF_ROAD_LIMIT,
  OFF_ROAD_THRESHOLD_X,
  INITIAL_TRAFFIC_COUNT,
  MAX_TRAFFIC_COUNT,
  METERS_PER_EXTRA_CAR,
  TRAFFIC_PROGRESSION_METERS,
  CAR_TYPES
} from './config.js';
import { MathUtil, getShortestTrackDz } from './utils.js';
import { audio } from './audio.js';
import {
  state,
  findSegment,
  getPlayerWorldZ,
  showBanner,
  spawnParticles
} from './state.js';
import { recordSkidMarks } from './track.js';
import { t } from './i18n.js';

// Кэшированные конфигурации полос (без ежекадровых аллокаций)
const LANES_ONCOMING = Object.freeze([
  Object.freeze({ laneX: -0.66, dir: -1 }),
  Object.freeze({ laneX: -0.23, dir: -1 }),
  Object.freeze({ laneX:  0.23, dir:  1 }),
  Object.freeze({ laneX:  0.66, dir:  1 })
]);

const LANES_ONEWAY = Object.freeze([
  Object.freeze({ laneX: -0.64, dir: 1 }),
  Object.freeze({ laneX:  0.00, dir: 1 }),
  Object.freeze({ laneX:  0.64, dir: 1 })
]);

// Базовая минимальная дистанция чистого асфальта между бамперами (~0.75 корпуса) и динамический интервал по скорости
const MIN_CLEAR_BUMPER_GAP_Z = SEGMENT_LENGTH * 0.95;
const MAX_CLEAR_BUMPER_GAP_Z = SEGMENT_LENGTH * 3.15;
const HEADWAY_TIME_SEC = 0.055;

// Коэффициент экспоненциального затухания бокового импульса соперников (заменяет Math.pow в горячем цикле)
const RIVAL_VX_DECAY_RATE = -Math.log(0.04);
// Внутренний предел положения ИИ-соперника вдоль защитного отбойника в режиме «Легко»
const RIVAL_GUARDRAIL_EDGE_NORM = 1.055;

// Постоянные кортежи параметров искр и переиспользуемые буферы (0 аллокаций в горячем цикле трафика)
const RANGE_BOT_SPARK_SIZE = Object.freeze([2, 4]);
const RANGE_BOT_SPARK_LIFE = Object.freeze([0.2, 0.4]);
const _laneCounts = new Int32Array(8);
const _laneCandidates = new Int32Array(8);
const _movedForReindex = [];

const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTUVWXYZ';

function generateTrafficPlate() {
  const letter = PLATE_LETTERS[Math.floor(Math.random() * PLATE_LETTERS.length)];
  const digits = String(100 + Math.floor(Math.random() * 900));
  return `${letter}${digits}`;
}

/**
 * Мономорфная фабрика сущности автомобиля (общий скрытый класс V8 для гражданского трафика и ИИ-соперников)
 */
function createCarEntity(
  isRival,
  name,
  num,
  plate,
  type,
  primary,
  secondary,
  w,
  h,
  lenZ,
  worldX,
  z,
  progressZ,
  dir,
  speed,
  baseSpeed,
  laneIndex,
  laneCooldown,
  skill,
  aiDecisionTimer,
  lineBias,
  mistakeCooldown,
  bumpCooldown,
  segment
) {
  return {
    isRival,
    name,
    num,
    plate,
    type,
    primary,
    secondary,
    w,
    h,
    lenZ,
    x: worldX,
    targetX: worldX,
    latVel: 0,
    vx: 0,
    yaw: 0,
    z,
    progressZ,
    dir,
    speed,
    baseSpeed,
    brakeForce: MAX_SPEED * 0.65,
    braking: false,
    brakeHoldTimer: 0,
    damagedByPlayer: false,
    hitCooldown: 0,
    prevLaneIndex: laneIndex,
    laneIndex,
    laneCooldown,
    laneChangeTimer: 0,
    turnSignal: 0,
    signalPreDelay: 0,
    signalHoldAfter: 0,
    signalElapsed: 0,
    highBeamFlashTimer: 0,
    hornCooldown: 0,
    skill,
    finished: false,
    finishTime: null,
    prevSkidSample: null,
    aiDecisionTimer,
    lineBias,
    mistakeCooldown,
    mistakeTimer: 0,
    mistakeType: 'none',
    mistakeSeverity: 0,
    bumpCooldown,
    segment,
    // Предварительно объявленные служебные поля рендера и сортировки (исключают полиморфизм в V8)
    _frameCamZ: 0,
    _renderedFrame: -1,
    _pairOrder: 0
  };
}

/**
 * Ограничивает поперечную координату X соперника с учётом защитных отбойников в режиме «Легко»
 */
function clampRivalLateralX(rival, candidateX, maxAbsNorm) {
  let minX = -ROAD_WIDTH * maxAbsNorm;
  let maxX = ROAD_WIDTH * maxAbsNorm;
  if (state.gameMode === 'circuit' && state.difficulty === 'arcade' && rival.segment) {
    const railEdgeWorld = ROAD_WIDTH * RIVAL_GUARDRAIL_EDGE_NORM;
    if (rival.segment.guardrailLeft) minX = Math.max(minX, -railEdgeWorld);
    if (rival.segment.guardrailRight) maxX = Math.min(maxX, railEdgeWorld);
  }
  return MathUtil.clamp(candidateX, minX, maxX);
}

export function getLaneConfigs() {
  return state.gameMode === 'oncoming' ? LANES_ONCOMING : LANES_ONEWAY;
}

function pickBalancedLane(lanes, requiredDir = 0) {
  const laneCount = lanes.length;
  for (let i = 0; i < laneCount; i++) {
    _laneCounts[i] = 0;
  }
  for (let i = 0; i < state.cars.length; i++) {
    const idx = state.cars[i].laneIndex;
    if (idx >= 0 && idx < laneCount) {
      _laneCounts[idx]++;
    }
  }
  let minCount = Infinity;
  for (let i = 0; i < laneCount; i++) {
    if (requiredDir !== 0 && lanes[i].dir !== requiredDir) continue;
    if (_laneCounts[i] < minCount) minCount = _laneCounts[i];
  }
  let candLen = 0;
  for (let i = 0; i < laneCount; i++) {
    if (requiredDir !== 0 && lanes[i].dir !== requiredDir) continue;
    if (_laneCounts[i] <= minCount + 1) {
      _laneCandidates[candLen++] = i;
    }
  }
  return candLen > 0 ? _laneCandidates[Math.floor(Math.random() * candLen)] : 0;
}

function abortLaneChange(car, lanes, cooldown) {
  const fallbackLane = lanes[car.prevLaneIndex] || lanes[car.laneIndex];
  if (fallbackLane) {
    car.laneIndex = car.prevLaneIndex;
    car.targetX = fallbackLane.laneX * ROAD_WIDTH;
  }
  car.signalPreDelay = 0;
  car.signalHoldAfter = 0;
  car.turnSignal = 0;
  car.laneChangeTimer = 0;
  car.laneCooldown = cooldown;
}

export function spawnSingleCar(targetZ, avoidPlayerZone = false, preferredLaneIdx = null, allowBehindCamera = false) {
  const segments = state.segments;
  if (!segments.length) return false;

  const lanes = getLaneConfigs();
  const requiredDir = allowBehindCamera ? 1 : 0;
  const laneIndex = preferredLaneIdx !== null ? preferredLaneIdx : pickBalancedLane(lanes, requiredDir);
  const lane = lanes[laneIndex];
  if (!lane || (requiredDir !== 0 && lane.dir !== requiredDir)) return false;

  const archetype = MathUtil.randomChoice(CAR_TYPES);

  const wrappedZ = ((targetZ % state.trackLength) + state.trackLength) % state.trackLength;
  if (avoidPlayerZone) {
    const dzFromPlayer = getShortestTrackDz(state.position, wrappedZ, state.trackLength);
    const minRejectZ = allowBehindCamera ? -18 * SEGMENT_LENGTH : -90 * SEGMENT_LENGTH;
    if (dzFromPlayer > minRejectZ && dzFromPlayer < (DRAW_DISTANCE + 8) * SEGMENT_LENGTH) {
      return false;
    }
  }

  const seg = findSegment(wrappedZ);
  if (!seg) return false;

  let sameDirTotal = 0;
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i].dir === lane.dir) sameDirTotal++;
  }

  // Битовая маска занятых попутных полос вместо new Set() (0 аллокаций при повторных попытках спавна)
  let sameDirOccupiedMask = 0;
  let sameDirOccupiedCount = 0;

  for (let offset = -12; offset <= 12; offset++) {
    const checkIdx = (seg.index + offset + segments.length) % segments.length;
    const neighborSeg = segments[checkIdx];
    for (let i = 0; i < neighborSeg.cars.length; i++) {
      const other = neighborSeg.cars[i];
      const sameLane =
        other.laneIndex === laneIndex ||
        Math.abs((other.x / ROAD_WIDTH) - lane.laneX) < 0.28 ||
        Math.abs((other.targetX / ROAD_WIDTH) - lane.laneX) < 0.28;
      if (sameLane) {
        return false;
      }
      if (Math.abs(offset) <= 5 && other.dir === lane.dir && other.laneIndex >= 0 && other.laneIndex < 16) {
        const bit = 1 << other.laneIndex;
        if ((sameDirOccupiedMask & bit) === 0) {
          sameDirOccupiedMask |= bit;
          sameDirOccupiedCount++;
        }
      }
    }
  }

  if (sameDirOccupiedCount >= Math.max(1, sameDirTotal - 1)) {
    return false;
  }

  // Прогрессия скорости трафика привязана к реальному масштабу дистанции из config.js
  const progressionBoost = Math.min(0.14, (state.distanceMeters / TRAFFIC_PROGRESSION_METERS) * 0.14);
  const oncomingTypeMult = 0.85 + 0.15 * archetype.speedMult;
  const baseSpeed = lane.dir === 1
    ? MAX_SPEED * (0.28 + Math.random() * (0.30 + progressionBoost)) * archetype.speedMult
    : MAX_SPEED * (0.32 + Math.random() * (0.24 + progressionBoost)) * oncomingTypeMult;

  const car = createCarEntity(
    false,
    '',
    '',
    generateTrafficPlate(),
    archetype.type,
    archetype.primary,
    archetype.secondary,
    archetype.w,
    archetype.h,
    archetype.lenZ || Math.round(SEGMENT_LENGTH * 1.3),
    lane.laneX * ROAD_WIDTH,
    wrappedZ,
    0,
    lane.dir,
    baseSpeed,
    baseSpeed,
    laneIndex,
    0.4 + Math.random() * 0.9,
    0,
    0,
    0,
    0,
    0,
    seg
  );

  seg.cars.push(car);
  state.cars.push(car);
  return true;
}

function removeCarAt(index) {
  const car = state.cars[index];
  if (car && car.segment) {
    const segIdx = car.segment.cars.indexOf(car);
    if (segIdx !== -1) car.segment.cars.splice(segIdx, 1);
  }
  state.cars.splice(index, 1);
}

export function resetTraffic(count) {
  state.cars = [];
  state.rivals = [];
  for (let i = 0; i < state.segments.length; i++) {
    state.segments[i].cars = [];
  }
  const lanes = getLaneConfigs();
  let attempts = 0;
  while (state.cars.length < count && attempts < count * 18) {
    attempts++;
    const laneIdx = state.cars.length % lanes.length;
    const z = state.position + (45 + Math.random() * 410) * SEGMENT_LENGTH;
    spawnSingleCar(z, false, laneIdx);
  }
}

/**
 * Координаты слота на стартовой решётке (8 машин в 2 шахматных ряда: левый -0.38 и правый +0.38)
 */
export function getCircuitGridSlotPose(slotIndex) {
  const gridCol = slotIndex % 2 === 0 ? -0.38 : 0.38;
  // Шаг 1.55 сегмента гарантирует, что машина позади в том же ряду не перекрывает обзор машины игрока на старте
  const backFromStartLine = (1.8 + slotIndex * 1.55) * SEGMENT_LENGTH;
  return { gridCol, backFromStartLine };
}

export function resetCircuitRivals(playerGridSlot = null) {
  state.cars = [];
  state.rivals = [];
  for (let i = 0; i < state.segments.length; i++) {
    state.segments[i].cars = [];
  }

  const rivalDefs = GAME_CONFIG.circuit.rivals;
  const count = Math.min(GAME_CONFIG.circuit.rivalsCount || rivalDefs.length, rivalDefs.length);
  const totalGridSlots = count + 1;
  const reservedPlayerSlot =
    Number.isInteger(playerGridSlot) && playerGridSlot >= 0 && playerGridSlot < totalGridSlots
      ? playerGridSlot
      : -1;

  let slotCursor = 0;
  for (let i = 0; i < count; i++) {
    if (slotCursor === reservedPlayerSlot) slotCursor++;
    const slotIndex = slotCursor++;
    const def = rivalDefs[i];
    const { gridCol, backFromStartLine } = getCircuitGridSlotPose(slotIndex);
    const startProgressZ = -backFromStartLine;
    const wrappedZ = (((state.trackLength + startProgressZ) % state.trackLength) + state.trackLength) % state.trackLength;
    const seg = findSegment(wrappedZ);

    const rival = createCarEntity(
      true,
      def.name,
      def.num,
      '',
      'sport',
      def.primary,
      def.secondary,
      def.w,
      def.h,
      def.lenZ || Math.round(SEGMENT_LENGTH * 1.325),
      gridCol * ROAD_WIDTH,
      wrappedZ,
      startProgressZ,
      1,
      0,
      MAX_SPEED * def.skill,
      -1,
      0,
      def.skill,
      Math.random() * 0.3,
      (Math.random() - 0.5) * 0.24,
      2.0 + Math.random() * 3.5,
      1.0 + Math.random() * 2.0,
      seg
    );

    if (seg) seg.cars.push(rival);
    state.cars.push(rival);
    state.rivals.push(rival);
  }
}

export function maintainTrafficDensity() {
  if (state.gameMode === 'circuit') return;

  const behindLimit = 85 * SEGMENT_LENGTH;
  const aheadLimit = (DRAW_DISTANCE + 170) * SEGMENT_LENGTH;

  for (let i = state.cars.length - 1; i >= 0; i--) {
    const car = state.cars[i];
    const dzFromPlayer = getShortestTrackDz(state.position, car.z, state.trackLength);
    if (dzFromPlayer < -behindLimit || dzFromPlayer > aheadLimit) {
      removeCarAt(i);
    }
  }

  const targetCount = Math.min(
    MAX_TRAFFIC_COUNT,
    INITIAL_TRAFFIC_COUNT + Math.floor(state.distanceMeters / METERS_PER_EXTRA_CAR)
  );

  // В демо-режиме или при медленной езде/остановке часть попутных машин спавнится позади камеры,
  // чтобы поток естественно догонял игрока и шоссе не пустело на стартовом экране
  const activeCamSpeed = state.gameState === STATE.PLAYING ? state.speed : MAX_SPEED * 0.26;
  const slowCamera = activeCamSpeed < MAX_SPEED * 0.36;

  let tries = 0;
  while (state.cars.length < targetCount && tries < 10) {
    tries++;
    const spawnBehind = slowCamera && Math.random() < (state.gameMode === 'oncoming' ? 0.32 : 0.55);
    if (spawnBehind) {
      const behindZ = state.position - (22 + Math.random() * 52) * SEGMENT_LENGTH;
      spawnSingleCar(behindZ, true, null, true);
    } else {
      const spawnZ = state.position + (DRAW_DISTANCE + 14 + Math.random() * 145) * SEGMENT_LENGTH;
      spawnSingleCar(spawnZ, true, null, false);
    }
  }
}

function canChangeToLane(car, targetLaneIdx, lanes, playerWorldZ, checkPlayerObstacle = true) {
  const targetLane = lanes[targetLaneIdx];
  if (!targetLane || targetLane.dir !== car.dir) return false;

  const targetX = targetLane.laneX * ROAD_WIDTH;
  const laneHalfMargin = ROAD_WIDTH * 0.26;
  const mergeDuration = 0.78;
  const carLen = car.lenZ || SEGMENT_LENGTH * 1.3;

  for (let j = 0; j < state.cars.length; j++) {
    const other = state.cars[j];
    if (other === car) continue;

    const inTargetNow = Math.abs(other.x - targetX) < laneHalfMargin;
    const movingIntoTarget = Math.abs(other.targetX - targetX) < laneHalfMargin;
    if (!inTargetNow && !movingIntoTarget) continue;

    const relDz = getShortestTrackDz(car.z, other.z, state.trackLength) * car.dir;
    const bodySpan = (carLen + (other.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
    const rearMargin = bodySpan + SEGMENT_LENGTH * 1.35;
    const frontMargin = bodySpan + SEGMENT_LENGTH * 1.75;

    if (relDz > -rearMargin && relDz < frontMargin) {
      return false;
    }

    const otherForwardVel = other.dir === car.dir ? other.speed : -other.speed;
    const futureRelDz = relDz - (car.speed - otherForwardVel) * mergeDuration;
    const minDz = Math.min(relDz, futureRelDz);
    const maxDz = Math.max(relDz, futureRelDz);
    if (maxDz > -(bodySpan + SEGMENT_LENGTH * 1.15) && minDz < (bodySpan + SEGMENT_LENGTH * 1.45)) {
      return false;
    }
  }

  // Учитываем машину игрока при выборе полосы, только если она реально присутствует на трассе как препятствие
  if (checkPlayerObstacle) {
    const playerRelDz = getShortestTrackDz(car.z, playerWorldZ, state.trackLength) * car.dir;
    const playerForwardVel = car.dir === 1 ? Math.max(0, state.speed) : -Math.max(0, state.speed);
    const futurePlayerRelDz = playerRelDz - (car.speed - playerForwardVel) * 0.85;
    const minPlayerDz = Math.min(playerRelDz, futurePlayerRelDz);
    const maxPlayerDz = Math.max(playerRelDz, futurePlayerRelDz);
    if (
      Math.abs(state.playerX - targetLane.laneX) < 0.34 &&
      maxPlayerDz > -SEGMENT_LENGTH * 3.4 &&
      minPlayerDz < SEGMENT_LENGTH * 2.7
    ) {
      return false;
    }

    if (Math.abs(state.playerX - targetLane.laneX) < 0.38) {
      if (car.dir === 1 && playerRelDz < 0) {
        const closingSpeed = Math.max(0, state.speed) - car.speed;
        if (closingSpeed > 0 && Math.abs(playerRelDz) / closingSpeed < 1.35) {
          return false;
        }
      } else if (car.dir === -1 && playerRelDz > 0) {
        const closingSpeed = Math.max(0, state.speed) + car.speed;
        if (closingSpeed > 0 && playerRelDz / closingSpeed < 1.35) {
          return false;
        }
      }
    }
  }

  return true;
}

function hasImmediateSideConflict(car, nextX, playerWorldZ, checkPlayerObstacle = true) {
  const segments = state.segments;
  const totalSegs = segments.length;
  const baseIdx = car.segment ? car.segment.index : -1;
  const carLen = car.lenZ || SEGMENT_LENGTH * 1.3;

  if (baseIdx >= 0 && totalSegs > 0) {
    for (let offset = -3; offset <= 3; offset++) {
      const segCars = segments[(baseIdx + offset + totalSegs) % totalSegs].cars;
      for (let j = 0; j < segCars.length; j++) {
        const other = segCars[j];
        if (other === car) continue;
        const bodySpan = (carLen + (other.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
        const dz = Math.abs(getShortestTrackDz(car.z, other.z, state.trackLength));
        if (dz < bodySpan + 45) {
          const minLat = (car.w + other.w) * 0.54 * ROAD_WIDTH;
          if (Math.abs(nextX - other.x) < minLat) {
            return true;
          }
        }
      }
    }
  }

  if (checkPlayerObstacle) {
    const playerDz = Math.abs(getShortestTrackDz(car.z, playerWorldZ, state.trackLength));
    const playerBodySpan = (carLen + PLAYER_LEN_Z) * 0.5;
    if (playerDz < playerBodySpan + 45) {
      const minPlayerLat = (car.w + PLAYER_WIDTH_NORM) * 0.55 * ROAD_WIDTH;
      if (Math.abs(nextX - state.playerX * ROAD_WIDTH) < minPlayerLat) {
        return true;
      }
    }
  }
  return false;
}

export function moveCarToSegment(car) {
  const oldSeg = car.segment;
  const newSeg = findSegment(car.z);
  if (newSeg && newSeg !== oldSeg) {
    if (oldSeg) {
      const idx = oldSeg.cars.indexOf(car);
      if (idx !== -1) oldSeg.cars.splice(idx, 1);
    }
    newSeg.cars.push(car);
    car.segment = newSeg;
  }
}

export function updateCircuitRivals(dt, isDemo = false) {
  const rivals = state.rivals;
  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  const playerWorldZ = getPlayerWorldZ();
  const isHardcoreCircuit = state.difficulty === 'hardcore';
  const diffSpeedMult = isDemo ? 0.76 : (isHardcoreCircuit ? 1.015 : 0.975);
  const mistakeChance = isHardcoreCircuit
    ? GAME_CONFIG.circuit.botMistakeChance * 0.75
    : GAME_CONFIG.circuit.botMistakeChance;

  // Частотно-независимые коэффициенты сглаживания (одинаковое поведение ИИ на 20/60/144/240 Гц)
  const steerResponsiveness = MathUtil.expSmoothing(7.8, dt);
  const yawResponsiveness = MathUtil.expSmoothing(10.5, dt);
  const vxDecayMult = Math.exp(-RIVAL_VX_DECAY_RATE * dt);

  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    if (r.hitCooldown > 0) r.hitCooldown = Math.max(0, r.hitCooldown - dt);
    if (r.mistakeCooldown > 0) r.mistakeCooldown = Math.max(0, r.mistakeCooldown - dt);
    if (r.bumpCooldown > 0) r.bumpCooldown = Math.max(0, r.bumpCooldown - dt);

    // Разделяем обзор: дальний (1..24) — для скорости в повороте, ближний (1..7) — для руления в S-связках
    let maxAheadCurve = 0;
    let steerCurve = 0;
    let maxNearAbsCurve = 0;
    if (r.segment && totalSegs > 0) {
      for (let look = 1; look <= 24; look++) {
        const s = segments[(r.segment.index + look) % totalSegs];
        const absC = Math.abs(s.curve);
        if (absC > maxAheadCurve) {
          maxAheadCurve = absC;
        }
        if (look <= 7 && absC > maxNearAbsCurve) {
          maxNearAbsCurve = absC;
          steerCurve = s.curve;
        }
      }
    }

    if (r.mistakeTimer > 0) {
      r.mistakeTimer = Math.max(0, r.mistakeTimer - dt);
      if (r.mistakeTimer === 0) {
        r.mistakeType = 'none';
        r.mistakeSeverity = 0;
      }
    } else if (maxAheadCurve > 4.6 && r.mistakeCooldown <= 0 && r.speed > MAX_SPEED * 0.62) {
      r.mistakeCooldown = 3.2 + Math.random() * 4.5;
      if (Math.random() < mistakeChance) {
        const roll = Math.random();
        if (roll < 0.45) {
          r.mistakeType = 'late_brake';
          r.mistakeSeverity = 0.65 + Math.random() * 0.35;
          r.mistakeTimer = 0.85 + Math.random() * 0.55;
        } else if (roll < 0.78) {
          r.mistakeType = 'wide_entry';
          r.mistakeSeverity = 0.60 + Math.random() * 0.40;
          r.mistakeTimer = 0.90 + Math.random() * 0.50;
        } else {
          r.mistakeType = 'early_apex';
          r.mistakeSeverity = 0.55 + Math.random() * 0.35;
          r.mistakeTimer = 0.75 + Math.random() * 0.45;
        }
      }
    }

    let paceBoost = r.finished ? 0.86 : 1.0;
    if (!isDemo && !r.finished) {
      const gapToPlayer = r.progressZ - state.playerProgressZ;
      if (gapToPlayer > 34 * SEGMENT_LENGTH) {
        paceBoost = isHardcoreCircuit ? 0.98 : 0.95;
      } else if (gapToPlayer < -24 * SEGMENT_LENGTH) {
        paceBoost = isHardcoreCircuit ? 1.03 : 1.01;
      }
    }

    const cornerBrakeSensitivity = isHardcoreCircuit ? 0.036 : 0.044;
    let cornerFactor = MathUtil.clamp(1.0 - Math.max(0, maxAheadCurve - 2.2) * cornerBrakeSensitivity, 0.50, 1.0);
    if (r.mistakeType === 'late_brake') {
      cornerFactor = Math.min(1.0, cornerFactor + 0.22 * r.mistakeSeverity);
    } else if (r.mistakeType === 'early_apex') {
      cornerFactor *= 0.88;
    }

    const rawTargetSpeed = MAX_SPEED * r.skill * diffSpeedMult * paceBoost * cornerFactor;
    let targetSpeed = Math.min(MAX_SPEED * 0.995, rawTargetSpeed);

    // Контроль безопасной дистанции, если прямо впереди идёт другой соперник в том же створе
    let closestDirectGap = Infinity;
    let directLeaderSpeed = targetSpeed;
    const rLen = r.lenZ || PLAYER_LEN_Z;
    for (let j = 0; j < rivals.length; j++) {
      if (i === j) continue;
      const other = rivals[j];
      const dz = getShortestTrackDz(r.z, other.z, trackLength);
      if (dz > 35 && dz < SEGMENT_LENGTH * 3.4) {
        const latDiff = Math.abs((r.x - other.x) / ROAD_WIDTH);
        if (latDiff < (r.w + other.w) * 0.55 && dz < closestDirectGap) {
          closestDirectGap = dz;
          directLeaderSpeed = other.speed;
        }
      }
    }
    const rivalSafeCenterGap = rLen + SEGMENT_LENGTH * 0.72;
    if (closestDirectGap < rivalSafeCenterGap) {
      const gapErr = closestDirectGap - rivalSafeCenterGap;
      targetSpeed = Math.min(targetSpeed, Math.max(0, directLeaderSpeed + gapErr * 1.4));
    }

    if (r.speed > targetSpeed + 80) {
      r.braking = true;
      r.speed = Math.max(targetSpeed, r.speed - MAX_SPEED * 0.72 * dt);
    } else {
      r.braking = false;
      r.speed = Math.min(targetSpeed, r.speed + ACCEL * (0.96 + r.skill * 0.08) * dt);
    }

    r.aiDecisionTimer -= dt;
    if (r.aiDecisionTimer <= 0) {
      r.aiDecisionTimer = 0.14 + Math.random() * 0.12;

      let desiredNormX = MathUtil.clamp(-steerCurve * 0.068 + r.lineBias * 0.35, -0.70, 0.70);

      if (r.mistakeType === 'wide_entry' || r.mistakeType === 'late_brake') {
        const outsideDir = steerCurve >= 0 ? -1 : 1;
        desiredNormX = MathUtil.clamp(outsideDir * (0.76 + 0.24 * r.mistakeSeverity), -0.96, 0.96);
      } else if (r.mistakeType === 'early_apex') {
        const insideDir = steerCurve >= 0 ? 1 : -1;
        desiredNormX = MathUtil.clamp(insideDir * (0.82 + 0.22 * r.mistakeSeverity), -0.98, 0.98);
      }

      let blockerNormX = null;
      let closestBlockDist = SEGMENT_LENGTH * 6.4;

      for (let j = 0; j < rivals.length; j++) {
        if (i === j) continue;
        const other = rivals[j];
        const dz = getShortestTrackDz(r.z, other.z, trackLength);
        if (dz > 45 && dz < closestBlockDist) {
          const latDiff = Math.abs((r.x - other.x) / ROAD_WIDTH);
          if (latDiff < (r.w + other.w) * 0.68) {
            closestBlockDist = dz;
            blockerNormX = other.x / ROAD_WIDTH;
          }
        }
      }

      // В демо-режиме (титульный экран / Game Over) боты не объезжают призрачную позицию игрока
      if (!isDemo) {
        const pDz = getShortestTrackDz(r.z, playerWorldZ, trackLength);
        if (pDz > 45 && pDz < closestBlockDist) {
          const latDiff = Math.abs((r.x / ROAD_WIDTH) - state.playerX);
          if (latDiff < (r.w + PLAYER_WIDTH_NORM) * 0.72) {
            closestBlockDist = pDz;
            blockerNormX = state.playerX;
          }
        }
      }

      if (blockerNormX !== null && r.mistakeType === 'none') {
        desiredNormX = blockerNormX > 0
          ? Math.max(-0.78, blockerNormX - 0.54)
          : Math.min(0.78, blockerNormX + 0.54);
      }

      r.targetX = desiredNormX * ROAD_WIDTH;
    }

    const steerDiff = r.targetX - r.x;
    const maxLatSpeed = ROAD_WIDTH * (r.mistakeType === 'late_brake' ? 0.74 : 1.04);
    const desiredLatVel = MathUtil.clamp(steerDiff * 3.4, -maxLatSpeed, maxLatSpeed);
    r.latVel = MathUtil.lerp(r.latVel || 0, desiredLatVel, steerResponsiveness);
    r.x += r.latVel * dt;

    if (r.segment && r.mistakeType === 'late_brake') {
      const rSpeedRatio = r.speed / MAX_SPEED;
      r.x -= rSpeedRatio * rSpeedRatio * r.segment.curve * 0.32 * ROAD_WIDTH * dt;
    }

    if (Math.abs(r.vx) > 0.01) {
      r.x += r.vx * ROAD_WIDTH * dt;
      r.vx *= vxDecayMult;
      if (Math.abs(r.vx) < 0.01) r.vx = 0;
    }

    const normRX = r.x / ROAD_WIDTH;
    if (state.gameMode === 'circuit' && state.difficulty === 'arcade' && r.segment) {
      const railEdge = RIVAL_GUARDRAIL_EDGE_NORM;
      if (r.segment.guardrailLeft && normRX < -railEdge) {
        r.x = -railEdge * ROAD_WIDTH;
        r.latVel = Math.max(0, r.latVel);
        r.vx = Math.max(0.18, Math.abs(r.vx) * 0.5);
        r.speed *= 0.92;
      } else if (r.segment.guardrailRight && normRX > railEdge) {
        r.x = railEdge * ROAD_WIDTH;
        r.latVel = Math.min(0, r.latVel);
        r.vx = -Math.max(0.18, Math.abs(r.vx) * 0.5);
        r.speed *= 0.92;
      }
    }

    if (Math.abs(r.x / ROAD_WIDTH) > OFF_ROAD_THRESHOLD_X) {
      r.speed = Math.max(OFF_ROAD_LIMIT, r.speed - MAX_SPEED * 0.45 * dt);
    }

    r.x = clampRivalLateralX(r, r.x, 1.18);

    const forwardRefSpeed = Math.max(420, r.speed);
    const steerYaw = Math.atan2(r.latVel + r.vx * ROAD_WIDTH * 0.32, forwardRefSpeed) * 1.50;
    const cornerYaw = r.segment
      ? MathUtil.clamp(r.segment.curve * 0.019 * (r.speed / MAX_SPEED), -0.11, 0.11)
      : 0;
    const driftYaw = (r.mistakeType === 'late_brake' || r.mistakeType === 'wide_entry') && r.segment
      ? Math.sign(r.segment.curve) * 0.095 * r.mistakeSeverity
      : 0;
    const targetYaw = r.speed > 20
      ? MathUtil.clamp(steerYaw + cornerYaw + driftYaw, -0.36, 0.36)
      : 0;
    r.yaw = MathUtil.lerp(r.yaw || 0, targetYaw, yawResponsiveness);

    const dzMove = r.speed * dt;
    r.progressZ += dzMove;
    r.z = (((r.z + dzMove) % trackLength) + trackLength) % trackLength;
    moveCarToSegment(r);

    const rivalNormX = r.x / ROAD_WIDTH;
    if (
      !isDemo &&
      Math.abs(rivalNormX) <= OFF_ROAD_THRESHOLD_X &&
      r.speed > MAX_SPEED * 0.35 &&
      (r.braking || r.mistakeType === 'late_brake')
    ) {
      const rearZ = (((r.z - rLen * 0.42) % trackLength) + trackLength) % trackLength;
      recordSkidMarks(rearZ, rivalNormX, 0.44, Math.max(18, dzMove), r);
    } else {
      r.prevSkidSample = null;
    }

    if (!isDemo && !r.finished && r.progressZ >= state.circuitTotalLaps * trackLength) {
      r.finished = true;
      r.finishTime = state.raceElapsedTime;
      state.rivalsFinishedCount++;
      if (state.rivalsFinishedCount === 1) {
        state.raceFinishCountdown = GAME_CONFIG.circuit.finishGraceSec;
        showBanner(
          t('bannerRivalFinishedFirst', {
            name: r.name,
            sec: Math.round(state.raceFinishCountdown)
          }),
          '#ffbe0b',
          2.4
        );
      }
    }
  }

  // Взаимодействие между ботами (габариты соответствуют реальной длине кузова lenZ, с уважением границ отбойников)
  for (let i = 0; i < rivals.length; i++) {
    const a = rivals[i];
    const aLen = a.lenZ || PLAYER_LEN_Z;
    for (let j = i + 1; j < rivals.length; j++) {
      const b = rivals[j];
      const bLen = b.lenZ || PLAYER_LEN_Z;
      const bodySpan = (aLen + bLen) * 0.5;
      const minGapZ = bodySpan + 16;

      const dz = getShortestTrackDz(a.z, b.z, trackLength);
      const absDz = Math.abs(dz);
      if (absDz >= minGapZ) continue;

      const minLat = (a.w + b.w) * 0.54 * ROAD_WIDTH;
      const dx = a.x - b.x;
      if (Math.abs(dx) >= minLat) continue;

      if (
        !isDemo &&
        a.bumpCooldown <= 0 &&
        b.bumpCooldown <= 0 &&
        Math.random() < GAME_CONFIG.circuit.botBumpChance
      ) {
        a.bumpCooldown = 3.5 + Math.random() * 3.0;
        b.bumpCooldown = 3.5 + Math.random() * 3.0;

        const pushSign = dx >= 0 ? 1 : -1;
        a.vx += pushSign * 0.75;
        b.vx -= pushSign * 0.75;

        if (absDz >= bodySpan * 0.65) {
          const leader = dz < 0 ? a : b;
          const trailer = dz < 0 ? b : a;
          trailer.speed *= 0.76;
          trailer.braking = true;
          leader.speed = Math.min(MAX_SPEED * 0.995, leader.speed * 1.02);
        } else {
          a.speed *= 0.86;
          b.speed *= 0.86;
        }

        // Проверяем видимость контакта над линией отсечения холма ДО вертикального сдвига искр
        const dzFromPlayer = getShortestTrackDz(playerWorldZ, a.z, trackLength);
        if (
          dzFromPlayer > 0 &&
          dzFromPlayer < DRAW_DISTANCE * SEGMENT_LENGTH * 0.65 &&
          a.segment &&
          a.segment.projectedFrame >= state.frameCounter - 1
        ) {
          const screenScale = a.segment.p1.screen.scale || 0;
          const baseScreenY = a.segment.p1.screen.y;
          const midX = (a.x + b.x) * 0.5;
          const screenX = a.segment.p1.screen.x + screenScale * midX * PROJ_HALF_WIDTH;
          if (screenScale > 0 && screenX > 0 && screenX < state.logicalWidth && baseScreenY <= a.segment.clip) {
            const sparkLift = Math.min(18, screenScale * ROAD_WIDTH * PROJ_HALF_WIDTH * 0.06);
            spawnParticles(
              screenX,
              baseScreenY - sparkLift,
              9,
              '#ffbe0b',
              160,
              100,
              RANGE_BOT_SPARK_SIZE,
              RANGE_BOT_SPARK_LIFE
            );
            if (dzFromPlayer < 26 * SEGMENT_LENGTH) {
              audio.playCrash(0.42);
            }
          }
        }
      }

      if (absDz < bodySpan * 0.72) {
        const push = (dx >= 0 ? 1 : -1) * (minLat - Math.abs(dx)) * 0.54;
        a.x = clampRivalLateralX(a, a.x + push, 1.12);
        b.x = clampRivalLateralX(b, b.x - push, 1.12);
      } else {
        const leader = dz < 0 ? a : b;
        const trailer = dz < 0 ? b : a;
        trailer.speed = Math.min(trailer.speed, leader.speed * 0.92);
        trailer.braking = true;
        if (absDz < bodySpan) {
          const sep = bodySpan - absDz;
          trailer.z = (((trailer.z - sep) % trackLength) + trackLength) % trackLength;
          trailer.progressZ -= sep;
          moveCarToSegment(trailer);
        }
      }
    }
  }
}

export function updateTrafficOnly(dt, checkPlayerObstacle = false) {
  if (state.gameMode === 'circuit') {
    updateCircuitRivals(dt, !checkPlayerObstacle || state.gameState !== STATE.PLAYING);
    return;
  }

  const cars = state.cars;
  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  const playerWorldZ = getPlayerWorldZ();
  const lanes = getLaneConfigs();

  // Предрасчитанные частотно-независимые коэффициенты сглаживания для всех машин потока
  const dmgLatSmooth = MathUtil.expSmoothing(8.0, dt);
  const dmgYawSmooth = MathUtil.expSmoothing(6.0, dt);
  const preDelayLatSmooth = MathUtil.expSmoothing(10.0, dt);
  const mergeLatSmooth = MathUtil.expSmoothing(6.5, dt);
  const centerXSmooth = MathUtil.expSmoothing(14.0, dt);
  const settleLatSmooth = MathUtil.expSmoothing(12.0, dt);
  const yawSmooth = MathUtil.expSmoothing(10.5, dt);

  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    if (car.hitCooldown > 0) car.hitCooldown = Math.max(0, car.hitCooldown - dt);
    if (car.brakeHoldTimer > 0) car.brakeHoldTimer = Math.max(0, car.brakeHoldTimer - dt);
    if (car.highBeamFlashTimer > 0) car.highBeamFlashTimer = Math.max(0, car.highBeamFlashTimer - dt);
    if (car.hornCooldown > 0) car.hornCooldown = Math.max(0, car.hornCooldown - dt);

    if (car.damagedByPlayer) {
      car.turnSignal = 0;
      car.signalPreDelay = 0;
      car.signalHoldAfter = 0;
      car.laneChangeTimer = 0;
      car.highBeamFlashTimer = 0;
      car.targetX = car.x;
      car.latVel = MathUtil.lerp(car.latVel || 0, 0, dmgLatSmooth);
      car.yaw = MathUtil.lerp(car.yaw || 0, 0, dmgYawSmooth);
      car.braking = true;
      if (car.speed > 0) {
        car.speed = Math.max(0, car.speed - car.brakeForce * dt);
        if (car.speed > 0) {
          car.z = (((car.z + car.dir * car.speed * dt) % trackLength) + trackLength) % trackLength;
          moveCarToSegment(car);
        }
      }
      continue;
    }

    if (car.laneCooldown > 0) {
      car.laneCooldown = Math.max(0, car.laneCooldown - dt);
    }

    if (car.turnSignal !== 0) {
      car.signalElapsed += dt;
    } else {
      car.signalElapsed = 0;
    }

    const isChangingLane = Math.abs(car.x - car.targetX) > 2.5;

    if (isChangingLane) {
      car.laneChangeTimer += dt;
      if (car.laneChangeTimer > 2.1) {
        abortLaneChange(car, lanes, 0.6);
      }
    } else {
      car.laneChangeTimer = 0;
    }

    if (car.signalPreDelay > 0 && isChangingLane) {
      car.signalPreDelay = Math.max(0, car.signalPreDelay - dt);
      car.latVel = MathUtil.lerp(car.latVel || 0, 0, preDelayLatSmooth);
      if (hasImmediateSideConflict(car, (car.x + car.targetX) * 0.5, playerWorldZ, checkPlayerObstacle)) {
        abortLaneChange(car, lanes, 0.45);
      }
    } else if (isChangingLane) {
      const diff = car.targetX - car.x;
      const maxLaneChangeSpeed = ROAD_WIDTH * 0.74;
      const desiredLatVel = MathUtil.clamp(diff * 3.1, -maxLaneChangeSpeed, maxLaneChangeSpeed);
      car.latVel = MathUtil.lerp(car.latVel || 0, desiredLatVel, mergeLatSmooth);
      const candidateX = car.x + car.latVel * dt;

      const prevLane = lanes[car.prevLaneIndex];
      const totalSpan = prevLane ? Math.abs(car.targetX - prevLane.laneX * ROAD_WIDTH) : 0;
      const isRealLaneMerge = totalSpan > 1;
      const movedSpan = prevLane ? Math.abs(car.x - prevLane.laneX * ROAD_WIDTH) : 0;
      const progressRatio = isRealLaneMerge ? (movedSpan / totalSpan) : 0;

      if (progressRatio < 0.85 && hasImmediateSideConflict(car, candidateX, playerWorldZ, checkPlayerObstacle)) {
        if (isRealLaneMerge) {
          abortLaneChange(car, lanes, 0.5);
        } else {
          // Если машина смещалась не в новую полосу (а была оттеснена от остова), просто гасим боковую скорость без дрожания
          car.latVel = 0;
        }
      } else {
        car.x = candidateX;
        if (Math.abs(car.x - car.targetX) <= 3.0 && Math.abs(car.latVel) < 42) {
          car.x = car.targetX;
          car.latVel = 0;
          car.prevLaneIndex = car.laneIndex;
          car.laneChangeTimer = 0;
          car.signalHoldAfter = isRealLaneMerge ? 0.24 : 0;
        }
      }
    } else {
      car.x = MathUtil.lerp(car.x, car.targetX, centerXSmooth);
      if (Math.abs(car.x - car.targetX) < 0.5) car.x = car.targetX;
      car.latVel = MathUtil.lerp(car.latVel || 0, 0, settleLatSmooth);
      if (car.signalHoldAfter > 0) {
        car.signalHoldAfter = Math.max(0, car.signalHoldAfter - dt);
        if (car.signalHoldAfter <= 0) {
          car.turnSignal = 0;
        }
      } else {
        car.turnSignal = 0;
      }
    }

    const forwardRefSpeed = Math.max(380, car.speed);
    const laneChangeYaw = Math.atan2(car.latVel || 0, forwardRefSpeed) * car.dir * 1.48;
    const roadCurveYaw = car.segment
      ? MathUtil.clamp(car.segment.curve * 0.015 * (car.speed / MAX_SPEED), -0.09, 0.09) * car.dir
      : 0;
    const targetYaw = car.speed > 15
      ? MathUtil.clamp(laneChangeYaw + roadCurveYaw, -0.34, 0.34)
      : 0;
    car.yaw = MathUtil.lerp(car.yaw || 0, targetYaw, yawSmooth);

    // Локальное сканирование препятствий впереди только по окну сегментов (-1..+11 по направлению движения)
    let closestGap = Infinity;
    let obstacleSpeed = 0;
    let obstacleLenZ = SEGMENT_LENGTH * 1.3;
    let blockedByOncomingPlayer = false;

    const carLen = car.lenZ || SEGMENT_LENGTH * 1.3;
    const baseSegIdx = car.segment ? car.segment.index : -1;
    if (baseSegIdx >= 0 && totalSegs > 0) {
      for (let step = -1; step <= 11; step++) {
        const segCars = segments[(baseSegIdx + step * car.dir + totalSegs) % totalSegs].cars;
        for (let j = 0; j < segCars.length; j++) {
          const other = segCars[j];
          if (other === car) continue;
          const forwardDist = getShortestTrackDz(car.z, other.z, trackLength) * car.dir;
          if (forwardDist > 10 && forwardDist < TRAFFIC_SCAN_DIST_Z) {
            const minLatNorm = (car.w + other.w) * 0.60;
            const dCurrCurr = Math.abs((car.x - other.x) / ROAD_WIDTH);
            const dTargCurr = Math.abs((car.targetX - other.x) / ROAD_WIDTH);
            const dCurrTarg = Math.abs((car.x - other.targetX) / ROAD_WIDTH);
            const dTargTarg = Math.abs((car.targetX - other.targetX) / ROAD_WIDTH);
            const effectiveLat = Math.min(dCurrCurr, dTargCurr, dCurrTarg, dTargTarg);

            if (effectiveLat < minLatNorm && forwardDist < closestGap) {
              closestGap = forwardDist;
              obstacleSpeed = other.dir === car.dir ? other.speed : 0;
              obstacleLenZ = other.lenZ || SEGMENT_LENGTH * 1.3;
            }
          }
        }
      }
    }

    if (checkPlayerObstacle) {
      const playerForwardDist = getShortestTrackDz(car.z, playerWorldZ, trackLength) * car.dir;
      const oncomingDetectRange = car.dir === -1 ? ONCOMING_DETECT_DIST_Z : TRAFFIC_SCAN_DIST_Z;
      if (playerForwardDist > 10 && playerForwardDist < oncomingDetectRange) {
        const latCurr = Math.abs((car.x / ROAD_WIDTH) - state.playerX);
        const latTarg = Math.abs((car.targetX / ROAD_WIDTH) - state.playerX);
        const playerLat = Math.min(latCurr, latTarg);

        // Встречные машины реагируют только при реальном заходе игрока за осевую на встречную половину
        const isOncomingThreat = car.dir === -1 && state.playerX < -0.05;
        const brakeLatThreshold = (car.w + PLAYER_WIDTH_NORM) * (car.dir === -1 ? 0.50 : 0.62);
        const warnLatThreshold = (car.w + PLAYER_WIDTH_NORM) * 0.58;

        if ((car.dir === 1 || isOncomingThreat) && playerLat < brakeLatThreshold) {
          if (playerForwardDist < TRAFFIC_SCAN_DIST_Z && playerForwardDist < closestGap) {
            closestGap = playerForwardDist;
            obstacleSpeed = car.dir === 1 ? Math.max(0, state.speed) : 0;
            obstacleLenZ = PLAYER_LEN_Z;
            if (car.dir === -1) {
              blockedByOncomingPlayer = true;
            }
          }
        }

        if (isOncomingThreat && playerLat < warnLatThreshold && state.gameState === STATE.PLAYING) {
          car.highBeamFlashTimer = Math.max(car.highBeamFlashTimer, 0.45);
          if (car.hornCooldown <= 0 && playerForwardDist < ONCOMING_HORN_DIST_Z) {
            car.hornCooldown = 2.6 + Math.random() * 1.2;
            audio.playOncomingHorn(car.type);
          }
        }
      }
    }

    const caughtSlowTraffic =
      closestGap < TRAFFIC_SCAN_DIST_Z &&
      car.baseSpeed > obstacleSpeed * 1.03;

    if (caughtSlowTraffic && !blockedByOncomingPlayer && car.laneCooldown <= 0 && !isChangingLane) {
      // Случайный выбор приоритета (левее/правее) устраняет перекос потока в левую полосу
      const firstShift = Math.random() < 0.5 ? -1 : 1;
      let startedLaneChange = false;

      for (let k = 0; k < 2; k++) {
        const candIdx = car.laneIndex + (k === 0 ? firstShift : -firstShift);
        if (canChangeToLane(car, candIdx, lanes, playerWorldZ, checkPlayerObstacle)) {
          const newTargetX = lanes[candIdx].laneX * ROAD_WIDTH;
          car.prevLaneIndex = car.laneIndex;
          car.laneIndex = candIdx;
          car.targetX = newTargetX;
          car.turnSignal = Math.sign(newTargetX - car.x);
          car.signalPreDelay = 0.20;
          car.signalElapsed = 0;
          car.laneChangeTimer = 0;
          car.laneCooldown = 1.1 + Math.random() * 0.7;
          startedLaneChange = true;
          break;
        }
      }

      if (!startedLaneChange) {
        car.laneCooldown = 0.32 + Math.random() * 0.30;
      }
    }

    // Регулятор безопасной дистанции с учётом реальных длин кузовов (lenZ) и скорости лидера
    if (closestGap < TRAFFIC_SCAN_DIST_Z) {
      const bodySpan = (carLen + obstacleLenZ) * 0.5;
      const targetClearGap = MathUtil.clamp(
        MIN_CLEAR_BUMPER_GAP_Z + obstacleSpeed * HEADWAY_TIME_SEC,
        MIN_CLEAR_BUMPER_GAP_Z,
        MAX_CLEAR_BUMPER_GAP_Z
      );
      const desiredCenterGap = bodySpan + targetClearGap;
      const emergencyCenterGap = bodySpan + 85;
      const gapError = closestGap - desiredCenterGap;

      if (closestGap <= emergencyCenterGap) {
        car.braking = true;
        car.brakeHoldTimer = 0.24;
        const safeRetreatSpeed = obstacleSpeed <= 5 ? 0 : Math.max(0, obstacleSpeed - MAX_SPEED * 0.08);
        car.speed = Math.max(safeRetreatSpeed, car.speed - MAX_SPEED * 2.2 * dt);
        if (obstacleSpeed <= 5 && closestGap <= bodySpan + 45) {
          car.speed = 0;
        }
      } else {
        const desiredSpeed = gapError >= 0
          ? obstacleSpeed + gapError * 1.15
          : Math.max(0, obstacleSpeed + gapError * 1.45);

        if (car.speed > desiredSpeed + 35) {
          car.braking = true;
          car.brakeHoldTimer = 0.22;
          const closingVel = Math.max(0, car.speed - obstacleSpeed);
          const safeRunway = Math.max(40, closestGap - emergencyCenterGap);
          const kinematicDecel = (closingVel * closingVel) / (2 * safeRunway);
          const decelRate = Math.max(
            MAX_SPEED * (gapError < 260 ? 1.25 : 0.78),
            Math.min(MAX_SPEED * 2.4, kinematicDecel * 1.18)
          );
          car.speed = Math.max(desiredSpeed, car.speed - decelRate * dt);
        } else if (car.speed > desiredSpeed && car.brakeHoldTimer > 0) {
          car.braking = true;
          car.speed = Math.max(desiredSpeed, car.speed - MAX_SPEED * 0.45 * dt);
        } else {
          if (car.brakeHoldTimer <= 0) {
            car.braking = false;
          }
          car.speed = Math.min(car.baseSpeed, desiredSpeed, car.speed + MAX_SPEED * 0.34 * dt);
        }
      }
    } else {
      if (car.brakeHoldTimer <= 0) {
        car.braking = false;
      }
      if (car.speed < car.baseSpeed) {
        car.speed = Math.min(car.baseSpeed, car.speed + MAX_SPEED * 0.34 * dt);
      }
    }

    if (car.speed > 0) {
      car.z = (((car.z + car.dir * car.speed * dt) % trackLength) + trackLength) % trackLength;
      moveCarToSegment(car);
    }
  }

  // Локальный пост-проход непересечения (O(N) по окну ±2 сегмента, без телепортаций при перестроении)
  _movedForReindex.length = 0;
  for (let i = 0; i < cars.length; i++) {
    cars[i]._pairOrder = i;
  }

  for (let i = 0; i < cars.length; i++) {
    const a = cars[i];
    if (!a.segment || totalSegs === 0) continue;
    const aLen = a.lenZ || SEGMENT_LENGTH * 1.3;
    const aChanging = Math.abs(a.x - a.targetX) > 3;

    for (let offset = -2; offset <= 2; offset++) {
      const segCars = segments[(a.segment.index + offset + totalSegs) % totalSegs].cars;
      for (let j = 0; j < segCars.length; j++) {
        const b = segCars[j];
        if (b._pairOrder <= a._pairOrder) continue;

        const bLen = b.lenZ || SEGMENT_LENGTH * 1.3;
        const bodySpan = (aLen + bLen) * 0.5;
        const minLongitudinalGap = bodySpan + 26;

        const dz = getShortestTrackDz(a.z, b.z, trackLength);
        const absDz = Math.abs(dz);
        if (absDz >= minLongitudinalGap) continue;

        const minLat = (a.w + b.w) * 0.54 * ROAD_WIDTH;
        const dx = a.x - b.x;
        const absDx = Math.abs(dx);
        if (absDx >= minLat) continue;

        // Оба автомобиля уже разбиты и стоят — не двигаем остовы
        if (a.damagedByPlayer && b.damagedByPlayer) continue;

        const bChanging = Math.abs(b.x - b.targetX) > 3;
        const latOverlap = minLat - absDx;
        const longOverlap = minLongitudinalGap - absDz;

        if ((aChanging || bChanging) && absDz < bodySpan * 0.95) {
          // При боковом конфликте во время перестроения отменяем манёвр и разводим по X без прыжка по Z
          if (aChanging && !a.damagedByPlayer) abortLaneChange(a, lanes, 0.55);
          if (bChanging && !b.damagedByPlayer) abortLaneChange(b, lanes, 0.55);
          const pushSign = dx >= 0 ? 1 : -1;
          const halfPush = latOverlap * 0.55;
          if (!a.damagedByPlayer) a.x = MathUtil.clamp(a.x + pushSign * halfPush, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
          if (!b.damagedByPlayer) b.x = MathUtil.clamp(b.x - pushSign * halfPush, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
        } else if (!aChanging && !bChanging && absDz < bodySpan * 0.72 && latOverlap <= longOverlap * 0.75) {
          const pushSign = dx >= 0 ? 1 : -1;
          const halfPush = latOverlap * 0.52;
          if (!a.damagedByPlayer) {
            a.x = MathUtil.clamp(a.x + pushSign * halfPush, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          }
          if (!b.damagedByPlayer) {
            b.x = MathUtil.clamp(b.x - pushSign * halfPush, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          }
        } else if (a.dir === b.dir) {
          const aIsAhead = dz * a.dir < 0;
          const leader = aIsAhead ? a : b;
          const trailer = aIsAhead ? b : a;
          if (!trailer.damagedByPlayer) {
            trailer.speed = Math.min(trailer.speed, leader.speed * 0.92);
            trailer.braking = true;
            trailer.brakeHoldTimer = 0.25;
            // Жёсткую правку Z применяем только при реальном пересечении бамперов
            if (absDz < bodySpan + 12) {
              trailer.z = (((leader.z - leader.dir * (bodySpan + 14)) % trackLength) + trackLength) % trackLength;
              _movedForReindex.push(trailer);
            }
          }
        } else if (a.damagedByPlayer || b.damagedByPlayer) {
          const activeCar = a.damagedByPlayer ? b : a;
          const wreckedCar = a.damagedByPlayer ? a : b;
          const pushSign = activeCar.x >= wreckedCar.x ? 1 : -1;
          activeCar.x = MathUtil.clamp(
            activeCar.x + pushSign * latOverlap * 0.65,
            -ROAD_WIDTH * 0.88,
            ROAD_WIDTH * 0.88
          );
          activeCar.latVel = 0;
        }
      }
    }
  }

  for (let i = 0; i < _movedForReindex.length; i++) {
    moveCarToSegment(_movedForReindex[i]);
  }
}