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
  getActiveRenderProfile,
  showBanner,
  spawnParticles
} from './state.js';
import { recordSkidMarks } from './track.js';
import { t } from './i18n.js';

// Конфигурации полос для встречного и одностороннего режимов шоссе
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

// Динамические интервалы безопасности между бамперами в потоке
const MIN_CLEAR_BUMPER_GAP_Z = SEGMENT_LENGTH * 0.95;
const MAX_CLEAR_BUMPER_GAP_Z = SEGMENT_LENGTH * 3.15;
const HEADWAY_TIME_SEC = 0.055;

const RIVAL_VX_DECAY_RATE = -Math.log(0.04);
// Внутренний предел положения ИИ-соперника вдоль защитного отбойника в режиме «Легко»
export const RIVAL_GUARDRAIL_EDGE_NORM = 1.055;

const RANGE_BOT_SPARK_SIZE = Object.freeze([2, 4]);
const RANGE_BOT_SPARK_LIFE = Object.freeze([0.2, 0.4]);
const _laneCounts = new Int32Array(8);
const _laneCandidates = new Int32Array(8);
const _movedForReindex = [];

/**
 * Удаляет автомобиль из неупорядоченного списка за O(1) методом swap-and-pop.
 */
function removeCarFromList(list, car) {
  const idx = list.indexOf(car);
  if (idx !== -1) {
    const lastIdx = list.length - 1;
    if (idx !== lastIdx) list[idx] = list[lastIdx];
    list.pop();
  }
}

/**
 * Создаёт мономорфный экземпляр автомобиля с фиксированным порядком полей (единый скрытый класс V8
 * для гражданского трафика и ИИ-соперников без 24 позиционных аргументов и без мёртвого поля plate).
 */
function createBaseCar(segment) {
  return {
    isRival: false,
    name: '',
    num: '',
    type: 'sport',
    primary: '#00e5ff',
    secondary: '#0077b6',
    w: 0.185,
    h: 0.96,
    lenZ: 260,
    x: 0,
    targetX: 0,
    latVel: 0,
    vx: 0,
    yaw: 0,
    z: 0,
    progressZ: 0,
    dir: 1,
    speed: 0,
    baseSpeed: 0,
    brakeForce: MAX_SPEED * 0.65,
    braking: false,
    brakeHoldTimer: 0,
    damagedByPlayer: false,
    hitCooldown: 0,
    prevLaneIndex: 0,
    laneIndex: 0,
    laneCooldown: 0,
    laneChangeTimer: 0,
    turnSignal: 0,
    signalPreDelay: 0,
    signalHoldAfter: 0,
    signalElapsed: 0,
    highBeamFlashTimer: 0,
    hornCooldown: 0,
    skill: 0,
    finished: false,
    finishTime: null,
    prevSkidSample: null,
    aiDecisionTimer: 0,
    lineBias: 0,
    mistakeCooldown: 0,
    mistakeTimer: 0,
    mistakeType: 'none',
    mistakeSeverity: 0,
    bumpCooldown: 0,
    segment,
    _frameCamZ: 0,
    _renderedFrame: -1,
    _pairOrder: 0
  };
}

/**
 * Ограничивает поперечное положение соперника с учётом защитных отбойников в режиме «Легко».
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
  for (let i = 0; i < laneCount; i++) _laneCounts[i] = 0;

  for (let i = 0; i < state.cars.length; i++) {
    const idx = state.cars[i].laneIndex;
    if (idx >= 0 && idx < laneCount) _laneCounts[idx]++;
  }

  let minCount = Infinity;
  for (let i = 0; i < laneCount; i++) {
    if (requiredDir !== 0 && lanes[i].dir !== requiredDir) continue;
    if (_laneCounts[i] < minCount) minCount = _laneCounts[i];
  }

  let candLen = 0;
  for (let i = 0; i < laneCount; i++) {
    if (requiredDir !== 0 && lanes[i].dir !== requiredDir) continue;
    if (_laneCounts[i] <= minCount + 1) _laneCandidates[candLen++] = i;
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

/**
 * Пытается заспавнить одиночную машину гражданского потока с гарантией проходимого «коридора» для игрока.
 */
export function spawnSingleCar(targetZ, avoidPlayerZone = false, preferredLaneIdx = null, allowBehindCamera = false) {
  const segments = state.segments;
  const totalSegs = segments.length;
  if (!totalSegs) return false;

  const lanes = getLaneConfigs();
  const requiredDir = allowBehindCamera ? 1 : 0;
  const laneIndex = preferredLaneIdx !== null ? preferredLaneIdx : pickBalancedLane(lanes, requiredDir);
  const lane = lanes[laneIndex];
  if (!lane || (requiredDir !== 0 && lane.dir !== requiredDir)) return false;

  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const wrappedZ = MathUtil.wrap(targetZ, state.trackLength);

  if (avoidPlayerZone) {
    const dzFromCam = getShortestTrackDz(state.position, wrappedZ, state.trackLength);
    const minRejectZ = allowBehindCamera ? -18 * SEGMENT_LENGTH : -85 * SEGMENT_LENGTH;
    if (dzFromCam > minRejectZ && dzFromCam < (activeDrawDist + 6) * SEGMENT_LENGTH) {
      return false;
    }
  }

  const seg = findSegment(wrappedZ);
  if (!seg) return false;

  let sameDirTotal = 0;
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i].dir === lane.dir) sameDirTotal++;
  }

  let sameDirOccupiedMask = 0;
  let sameDirOccupiedCount = 0;
  let checkIdx = seg.index - 12;
  if (checkIdx < 0) checkIdx += totalSegs;

  for (let offset = -12; offset <= 12; offset++) {
    const neighborCars = segments[checkIdx].cars;
    if (++checkIdx >= totalSegs) checkIdx = 0;
    if (neighborCars.length === 0) continue;

    for (let i = 0; i < neighborCars.length; i++) {
      const other = neighborCars[i];
      if (
        other.laneIndex === laneIndex ||
        Math.abs((other.x / ROAD_WIDTH) - lane.laneX) < 0.28 ||
        Math.abs((other.targetX / ROAD_WIDTH) - lane.laneX) < 0.28
      ) {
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

  const archetype = MathUtil.randomChoice(CAR_TYPES);
  const progressionBoost = Math.min(0.14, (state.distanceMeters / TRAFFIC_PROGRESSION_METERS) * 0.14);
  const oncomingTypeMult = 0.85 + 0.15 * archetype.speedMult;
  const baseSpeed = lane.dir === 1
    ? MAX_SPEED * (0.28 + Math.random() * (0.30 + progressionBoost)) * archetype.speedMult
    : MAX_SPEED * (0.32 + Math.random() * (0.24 + progressionBoost)) * oncomingTypeMult;
  const worldX = lane.laneX * ROAD_WIDTH;

  const car = createBaseCar(seg);
  car.type = archetype.type;
  car.primary = archetype.primary;
  car.secondary = archetype.secondary;
  car.w = archetype.w;
  car.h = archetype.h;
  car.lenZ = archetype.lenZ || Math.round(SEGMENT_LENGTH * 1.3);
  car.x = worldX;
  car.targetX = worldX;
  car.z = wrappedZ;
  car.dir = lane.dir;
  car.speed = baseSpeed;
  car.baseSpeed = baseSpeed;
  car.prevLaneIndex = laneIndex;
  car.laneIndex = laneIndex;
  car.laneCooldown = 0.4 + Math.random() * 0.9;

  seg.cars.push(car);
  state.cars.push(car);
  return true;
}

function removeCarAt(index) {
  const cars = state.cars;
  const car = cars[index];
  if (car && car.segment) {
    removeCarFromList(car.segment.cars, car);
    car.segment = null;
  }
  const lastIdx = cars.length - 1;
  if (index !== lastIdx) cars[index] = cars[lastIdx];
  cars.pop();
}

/**
 * Очищает машины на треке за O(активных машин) без обхода всех тысяч сегментов трассы.
 */
function clearAllTrackCars() {
  for (let i = 0; i < state.cars.length; i++) {
    const car = state.cars[i];
    if (car.segment) {
      car.segment.cars.length = 0;
      car.segment = null;
    }
  }
  state.cars.length = 0;
  state.rivals.length = 0;
}

export function resetTraffic(count) {
  clearAllTrackCars();

  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const aheadSpan = profile.tier === 'low' ? 85 : (profile.tier === 'medium' ? 120 : 145);
  const maxSpawnSegs = Math.min(410, activeDrawDist + aheadSpan);
  const targetCount = count !== undefined
    ? count
    : (profile.initialTrafficCount || INITIAL_TRAFFIC_COUNT);

  const lanes = getLaneConfigs();
  let attempts = 0;
  while (state.cars.length < targetCount && attempts < targetCount * 18) {
    attempts++;
    const laneIdx = state.cars.length % lanes.length;
    const z = state.position + (42 + Math.random() * maxSpawnSegs) * SEGMENT_LENGTH;
    spawnSingleCar(z, false, laneIdx);
  }
}

/**
 * Возвращает поперечную и продольную позицию слота на шахматной стартовой решётке (8 машин в 2 ряда).
 */
export function getCircuitGridSlotPose(slotIndex) {
  return {
    gridCol: slotIndex % 2 === 0 ? -0.38 : 0.38,
    backFromStartLine: (1.8 + slotIndex * 1.55) * SEGMENT_LENGTH
  };
}

export function resetCircuitRivals(playerGridSlot = null) {
  clearAllTrackCars();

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
    const wrappedZ = MathUtil.wrap(state.trackLength + startProgressZ, state.trackLength);
    const seg = findSegment(wrappedZ);
    const worldX = gridCol * ROAD_WIDTH;

    const rival = createBaseCar(seg);
    rival.isRival = true;
    rival.name = def.name;
    rival.num = def.num;
    rival.type = 'sport';
    rival.primary = def.primary;
    rival.secondary = def.secondary;
    rival.w = def.w;
    rival.h = def.h;
    rival.lenZ = def.lenZ || Math.round(SEGMENT_LENGTH * 1.325);
    rival.x = worldX;
    rival.targetX = worldX;
    rival.z = wrappedZ;
    rival.progressZ = startProgressZ;
    rival.baseSpeed = MAX_SPEED * def.skill;
    rival.prevLaneIndex = -1;
    rival.laneIndex = -1;
    rival.skill = def.skill;
    rival.aiDecisionTimer = Math.random() * 0.3;
    rival.lineBias = (Math.random() - 0.5) * 0.24;
    rival.mistakeCooldown = 2.0 + Math.random() * 3.5;
    rival.bumpCooldown = 1.0 + Math.random() * 2.0;

    if (seg) seg.cars.push(rival);
    state.cars.push(rival);
    state.rivals.push(rival);
  }
}

/**
 * Поддерживает плотность потока вокруг активного окна видимости камеры.
 */
export function maintainTrafficDensity() {
  if (state.gameMode === 'circuit') return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const behindSegs = isLowTier ? 48 : (profile.tier === 'medium' ? 68 : 85);
  const aheadExtraSegs = isLowTier ? 95 : (profile.tier === 'medium' ? 135 : 170);

  const behindLimit = behindSegs * SEGMENT_LENGTH;
  const aheadLimit = (activeDrawDist + aheadExtraSegs) * SEGMENT_LENGTH;

  const initCount = profile.initialTrafficCount || INITIAL_TRAFFIC_COUNT;
  const maxCount = profile.maxTrafficCount || MAX_TRAFFIC_COUNT;
  const targetCount = Math.min(
    maxCount,
    initCount + Math.floor(state.distanceMeters / METERS_PER_EXTRA_CAR)
  );

  const safeCullBehind = -18 * SEGMENT_LENGTH;
  const safeCullAhead = (activeDrawDist + 8) * SEGMENT_LENGTH;

  for (let i = state.cars.length - 1; i >= 0; i--) {
    const car = state.cars[i];
    const dzFromCam = getShortestTrackDz(state.position, car.z, state.trackLength);
    if (dzFromCam < -behindLimit || dzFromCam > aheadLimit) {
      removeCarAt(i);
    } else if (state.cars.length > targetCount && (dzFromCam < safeCullBehind || dzFromCam > safeCullAhead)) {
      removeCarAt(i);
    }
  }

  const activeCamSpeed = state.gameState === STATE.PLAYING ? state.speed : MAX_SPEED * 0.26;
  const slowCamera = activeCamSpeed < MAX_SPEED * 0.36;
  const maxSpawnTries = isLowTier ? 6 : 10;
  const behindSpawnSpan = Math.max(16, behindSegs - 28);
  const aheadSpawnSpan = Math.max(45, aheadExtraSegs - 22);

  let tries = 0;
  while (state.cars.length < targetCount && tries < maxSpawnTries) {
    tries++;
    const spawnBehind = slowCamera && Math.random() < (state.gameMode === 'oncoming' ? 0.32 : 0.55);
    if (spawnBehind) {
      const behindZ = state.position - (20 + Math.random() * behindSpawnSpan) * SEGMENT_LENGTH;
      spawnSingleCar(behindZ, true, null, true);
    } else {
      const spawnZ = state.position + (activeDrawDist + 10 + Math.random() * aheadSpawnSpan) * SEGMENT_LENGTH;
      spawnSingleCar(spawnZ, true, null, false);
    }
  }
}

/**
 * Проверяет безопасность перестроения в соседнюю полосу локальным обходом окна сегментов (±28 сегментов)
 * вместо линейного перебора всего массива state.cars.
 */
function canChangeToLane(car, targetLaneIdx, lanes, playerWorldZ, checkPlayerObstacle = true) {
  const targetLane = lanes[targetLaneIdx];
  if (!targetLane || targetLane.dir !== car.dir) return false;

  const targetX = targetLane.laneX * ROAD_WIDTH;
  const laneHalfMargin = ROAD_WIDTH * 0.26;
  const mergeDuration = 0.78;
  const carLen = car.lenZ || SEGMENT_LENGTH * 1.3;

  const segments = state.segments;
  const totalSegs = segments.length;
  const baseIdx = car.segment ? car.segment.index : -1;

  if (baseIdx >= 0 && totalSegs > 0) {
    const halfSpan = Math.min(28, totalSegs >> 1);
    let scanIdx = baseIdx - halfSpan;
    if (scanIdx < 0) scanIdx += totalSegs;

    for (let offset = -halfSpan; offset <= halfSpan; offset++) {
      const segCars = segments[scanIdx].cars;
      if (++scanIdx >= totalSegs) scanIdx = 0;
      if (segCars.length === 0) continue;

      for (let j = 0; j < segCars.length; j++) {
        const other = segCars[j];
        if (other === car) continue;

        if (Math.abs(other.x - targetX) >= laneHalfMargin && Math.abs(other.targetX - targetX) >= laneHalfMargin) {
          continue;
        }

        const relDz = getShortestTrackDz(car.z, other.z, state.trackLength) * car.dir;
        const bodySpan = (carLen + (other.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
        if (relDz > -(bodySpan + SEGMENT_LENGTH * 1.35) && relDz < bodySpan + SEGMENT_LENGTH * 1.75) {
          return false;
        }

        const otherForwardVel = other.dir === car.dir ? other.speed : -other.speed;
        const stepMergeDur = car.speed < MAX_SPEED * 0.15 ? 1.15 : mergeDuration;
        const futureRelDz = relDz - (car.speed - otherForwardVel) * stepMergeDur;
        const minDz = Math.min(relDz, futureRelDz);
        const maxDz = Math.max(relDz, futureRelDz);
        if (maxDz > -(bodySpan + SEGMENT_LENGTH * 1.15) && minDz < bodySpan + SEGMENT_LENGTH * 1.45) {
          return false;
        }
      }
    }
  }

  // Поперечный допуск масштабирован под реальную ширину полос (включая шаг 0.43 в режиме встречки)
  const playerClearLat = (car.w + PLAYER_WIDTH_NORM) * 0.5 + 0.07;
  const distToTargetPlayerX = Math.abs(state.playerX - targetLane.laneX);
  if (checkPlayerObstacle && distToTargetPlayerX < playerClearLat + 0.03) {
    const playerRelDz = getShortestTrackDz(car.z, playerWorldZ, state.trackLength) * car.dir;
    const playerForwardVel = state.speed * car.dir;
    const futurePlayerRelDz = playerRelDz - (car.speed - playerForwardVel) * 0.95;
    const minPlayerDz = Math.min(playerRelDz, futurePlayerRelDz);
    const maxPlayerDz = Math.max(playerRelDz, futurePlayerRelDz);

    if (
      distToTargetPlayerX < playerClearLat &&
      maxPlayerDz > -SEGMENT_LENGTH * 3.4 &&
      minPlayerDz < SEGMENT_LENGTH * 2.7
    ) {
      return false;
    }

    if (playerRelDz < 0) {
      const closingSpeed = playerForwardVel - car.speed;
      if (closingSpeed > 0 && (-playerRelDz) / closingSpeed < 1.35) return false;
    } else {
      const closingSpeed = car.speed - playerForwardVel;
      if (closingSpeed > 0 && playerRelDz / closingSpeed < 1.35) return false;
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
    let checkIdx = baseIdx - 3;
    if (checkIdx < 0) checkIdx += totalSegs;

    for (let offset = -3; offset <= 3; offset++) {
      const segCars = segments[checkIdx].cars;
      if (++checkIdx >= totalSegs) checkIdx = 0;
      if (segCars.length === 0) continue;

      for (let j = 0; j < segCars.length; j++) {
        const other = segCars[j];
        if (other === car) continue;
        const minLat = (car.w + other.w) * 0.52 * ROAD_WIDTH;
        const nextDist = Math.abs(nextX - other.x);
        if (nextDist >= minLat || nextDist > Math.abs(car.x - other.x)) continue;

        const bodySpan = (carLen + (other.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
        if (Math.abs(getShortestTrackDz(car.z, other.z, state.trackLength)) < bodySpan + 45) {
          return true;
        }
      }
    }
  }

  if (checkPlayerObstacle) {
    const playerWorldX = state.playerX * ROAD_WIDTH;
    const minPlayerLat = (car.w + PLAYER_WIDTH_NORM) * 0.52 * ROAD_WIDTH;
    const nextDist = Math.abs(nextX - playerWorldX);
    if (nextDist < minPlayerLat && nextDist <= Math.abs(car.x - playerWorldX)) {
      const playerDz = Math.abs(getShortestTrackDz(car.z, playerWorldZ, state.trackLength));
      if (playerDz < (carLen + PLAYER_LEN_Z) * 0.5 + 45) return true;
    }
  }
  return false;
}

/**
 * Переносит автомобиль между сегментами за O(1) без Array.splice().
 */
export function moveCarToSegment(car) {
  const oldSeg = car.segment;
  const newSeg = findSegment(car.z);
  if (newSeg && newSeg !== oldSeg) {
    if (oldSeg) removeCarFromList(oldSeg.cars, car);
    newSeg.cars.push(car);
    car.segment = newSeg;
  }
}

/**
 * Симуляция ИИ-соперников в кольцевом Гран-при (выбор траектории, ошибки на торможении, обгоны и борьба).
 */
export function updateCircuitRivals(dt, isDemo = false) {
  const rivals = state.rivals;
  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  const playerWorldZ = getPlayerWorldZ();
  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const activeDrawDistZ = (profile.drawDistance || DRAW_DISTANCE) * SEGMENT_LENGTH;
  const isHardcoreCircuit = state.difficulty === 'hardcore';
  const diffSpeedMult = isDemo ? 0.76 : (isHardcoreCircuit ? 1.015 : 0.975);
  const mistakeChance = isHardcoreCircuit
    ? GAME_CONFIG.circuit.botMistakeChance * 0.75
    : GAME_CONFIG.circuit.botMistakeChance;

  const steerResponsiveness = MathUtil.expSmoothing(7.8, dt);
  const yawResponsiveness = MathUtil.expSmoothing(10.5, dt);
  const vxDecayMult = Math.exp(-RIVAL_VX_DECAY_RATE * dt);

  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    if (r.hitCooldown > 0) r.hitCooldown = Math.max(0, r.hitCooldown - dt);
    if (r.mistakeCooldown > 0) r.mistakeCooldown = Math.max(0, r.mistakeCooldown - dt);
    if (r.bumpCooldown > 0) r.bumpCooldown = Math.max(0, r.bumpCooldown - dt);

    let maxAheadCurve = 0;
    let peakAheadCurve = 0;
    let steerCurve = 0;
    let maxNearAbsCurve = 0;

    if (r.segment && totalSegs > 0) {
      let lookIdx = r.segment.index + 1;
      if (lookIdx >= totalSegs) lookIdx = 0;
      for (let look = 1; look <= 28; look++) {
        const s = segments[lookIdx];
        if (++lookIdx >= totalSegs) lookIdx = 0;

        const absC = Math.abs(s.curve);
        if (absC > maxAheadCurve) {
          maxAheadCurve = absC;
          peakAheadCurve = s.curve;
        }
        if (look <= 8 && absC > maxNearAbsCurve) {
          maxNearAbsCurve = absC;
          steerCurve = s.curve;
        }
      }
    }

    // Опорный знак кривизны виража: даже на прямой перед входом в шпильку знает реальную сторону поворота
    const refTurnCurve = maxNearAbsCurve > 0.5 ? steerCurve : peakAheadCurve;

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
      if (gapToPlayer > 60 * SEGMENT_LENGTH) {
        paceBoost = isHardcoreCircuit ? 0.98 : 0.95;
      } else if (gapToPlayer < -45 * SEGMENT_LENGTH) {
        paceBoost = isHardcoreCircuit ? 1.03 : 1.015;
      }
    }

    const cornerBrakeSensitivity = isHardcoreCircuit ? 0.036 : 0.044;
    let cornerFactor = MathUtil.clamp(1.0 - Math.max(0, maxAheadCurve - 2.2) * cornerBrakeSensitivity, 0.50, 1.0);
    if (r.mistakeType === 'late_brake') {
      cornerFactor = Math.min(1.0, cornerFactor + 0.22 * r.mistakeSeverity);
    } else if (r.mistakeType === 'early_apex') {
      cornerFactor *= 0.88;
    }

    let targetSpeed = Math.min(MAX_SPEED * 0.995, MAX_SPEED * r.skill * diffSpeedMult * paceBoost * cornerFactor);

    let closestDirectGap = Infinity;
    let directLeaderSpeed = targetSpeed;
    const rLen = r.lenZ || PLAYER_LEN_Z;

    for (let j = 0; j < rivals.length; j++) {
      if (i === j) continue;
      const other = rivals[j];
      if (Math.abs((r.x - other.x) / ROAD_WIDTH) >= (r.w + other.w) * 0.55) continue;

      const dz = getShortestTrackDz(r.z, other.z, trackLength);
      if (dz > 35 && dz < SEGMENT_LENGTH * 3.4 && dz < closestDirectGap) {
        closestDirectGap = dz;
        directLeaderSpeed = other.speed;
      }
    }

    // Учитываем впереди идущего игрока, если бот заблокирован по полосе и не успел сместиться для обгона
    if (!isDemo && r.mistakeType !== 'late_brake') {
      if (Math.abs((r.x / ROAD_WIDTH) - state.playerX) < (r.w + PLAYER_WIDTH_NORM) * 0.50) {
        const pDz = getShortestTrackDz(r.z, playerWorldZ, trackLength);
        if (pDz > 35 && pDz < SEGMENT_LENGTH * 2.4 && pDz < closestDirectGap) {
          closestDirectGap = pDz;
          directLeaderSpeed = Math.max(0, state.speed);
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
        const outsideDir = refTurnCurve === 0 ? (r.lineBias >= 0 ? 1 : -1) : (refTurnCurve > 0 ? -1 : 1);
        desiredNormX = MathUtil.clamp(outsideDir * (0.76 + 0.24 * r.mistakeSeverity), -0.96, 0.96);
      } else if (r.mistakeType === 'early_apex') {
        const insideDir = refTurnCurve === 0 ? (r.lineBias >= 0 ? -1 : 1) : (refTurnCurve > 0 ? 1 : -1);
        desiredNormX = MathUtil.clamp(insideDir * (0.82 + 0.22 * r.mistakeSeverity), -0.98, 0.98);
      }

      let blockerNormX = null;
      let closestBlockDist = SEGMENT_LENGTH * 6.4;

      for (let j = 0; j < rivals.length; j++) {
        if (i === j) continue;
        const other = rivals[j];
        if (Math.abs((r.x - other.x) / ROAD_WIDTH) >= (r.w + other.w) * 0.68) continue;

        const dz = getShortestTrackDz(r.z, other.z, trackLength);
        if (dz > 45 && dz < closestBlockDist) {
          closestBlockDist = dz;
          blockerNormX = other.x / ROAD_WIDTH;
        }
      }

      if (!isDemo && Math.abs((r.x / ROAD_WIDTH) - state.playerX) < (r.w + PLAYER_WIDTH_NORM) * 0.72) {
        const pDz = getShortestTrackDz(r.z, playerWorldZ, trackLength);
        if (pDz > 45 && pDz < closestBlockDist) {
          closestBlockDist = pDz;
          blockerNormX = state.playerX;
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
    r.latVel = MathUtil.lerp(r.latVel, desiredLatVel, steerResponsiveness);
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

    const dzFromCam = getShortestTrackDz(state.position, r.z, trackLength);
    const isNearVisible = dzFromCam > -4 * SEGMENT_LENGTH && dzFromCam < activeDrawDistZ + 4 * SEGMENT_LENGTH;

    if (isNearVisible) {
      const forwardRefSpeed = Math.max(420, r.speed);
      const latCombined = r.latVel + r.vx * ROAD_WIDTH * 0.32;
      const steerYaw = Math.abs(latCombined) > 0.5 ? Math.atan2(latCombined, forwardRefSpeed) * 1.50 : 0;
      const cornerYaw = r.segment
        ? MathUtil.clamp(r.segment.curve * 0.019 * (r.speed / MAX_SPEED), -0.11, 0.11)
        : 0;
      const driftCurve = r.segment && Math.abs(r.segment.curve) > 0.3 ? r.segment.curve : refTurnCurve;
      const driftYaw = (r.mistakeType === 'late_brake' || r.mistakeType === 'wide_entry')
        ? Math.sign(driftCurve) * 0.095 * r.mistakeSeverity
        : 0;
      const targetYaw = r.speed > 20 ? MathUtil.clamp(steerYaw + cornerYaw + driftYaw, -0.36, 0.36) : 0;
      r.yaw = MathUtil.lerp(r.yaw, targetYaw, yawResponsiveness);
    } else {
      r.yaw = 0;
    }

    const dzMove = r.speed * dt;
    r.progressZ += dzMove;
    r.z = MathUtil.wrap(r.z + dzMove, trackLength);
    moveCarToSegment(r);

    const rivalNormX = r.x / ROAD_WIDTH;
    if (
      !isDemo &&
      !isLowTier &&
      isNearVisible &&
      Math.abs(rivalNormX) <= OFF_ROAD_THRESHOLD_X &&
      r.speed > MAX_SPEED * 0.35 &&
      (r.braking || r.mistakeType === 'late_brake')
    ) {
      recordSkidMarks(MathUtil.wrap(r.z - rLen * 0.42, trackLength), rivalNormX, 0.44, Math.max(18, dzMove), r);
    } else {
      r.prevSkidSample = null;
    }

    if (!isDemo && !r.finished && r.progressZ >= state.circuitTotalLaps * trackLength) {
      r.finished = true;
      r.finishTime = state.raceElapsedTime;
      state.rivalsFinishedCount++;
      if (state.rivalsFinishedCount === 1) {
        // Адаптивное льготное время на финиш с учётом протяжённости сгенерированного кольца
        state.raceFinishCountdown = Math.max(
          GAME_CONFIG.circuit.finishGraceSec,
          Math.min(30, Math.round(totalSegs / 75))
        );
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

  // Силовая борьба и разрешение контактов между ИИ-соперниками
  for (let i = 0; i < rivals.length; i++) {
    const a = rivals[i];
    const aLen = a.lenZ || PLAYER_LEN_Z;
    for (let j = i + 1; j < rivals.length; j++) {
      const b = rivals[j];
      const minLat = (a.w + b.w) * 0.54 * ROAD_WIDTH;
      const dx = a.x - b.x;
      if (Math.abs(dx) >= minLat) continue;

      const bodySpan = (aLen + (b.lenZ || PLAYER_LEN_Z)) * 0.5;
      const dz = getShortestTrackDz(a.z, b.z, trackLength);
      const absDz = Math.abs(dz);
      if (absDz >= bodySpan + 16) continue;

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

        const dzFromPlayer = getShortestTrackDz(playerWorldZ, a.z, trackLength);
        if (
          dzFromPlayer > 0 &&
          dzFromPlayer < activeDrawDistZ * 0.65 &&
          a.segment &&
          a.segment.projectedFrame >= state.frameCounter - 1
        ) {
          const screenScale = a.segment.p1.screen.scale || 0;
          const baseScreenY = a.segment.p1.screen.y;
          const screenX = a.segment.p1.screen.x + screenScale * ((a.x + b.x) * 0.5) * PROJ_HALF_WIDTH;
          if (screenScale > 0 && screenX > 0 && screenX < state.logicalWidth && baseScreenY <= a.segment.clip) {
            if (state.settings.particlesEnabled) {
              const sparkLift = Math.min(18, screenScale * ROAD_WIDTH * PROJ_HALF_WIDTH * 0.06);
              spawnParticles(
                screenX,
                baseScreenY - sparkLift,
                isLowTier ? 5 : 9,
                '#ffbe0b',
                160,
                100,
                RANGE_BOT_SPARK_SIZE,
                RANGE_BOT_SPARK_LIFE
              );
            }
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
          trailer.z = MathUtil.wrap(trailer.z - sep, trackLength);
          trailer.progressZ -= sep;
          moveCarToSegment(trailer);
        }
      }
    }
  }
}

/**
 * Покадровое обновление гражданского потока (или вызов updateCircuitRivals в кольцевом режиме).
 */
export function updateTrafficOnly(dt, checkPlayerObstacle = false) {
  if (state.gameMode === 'circuit') {
    updateCircuitRivals(dt, !checkPlayerObstacle || state.gameState !== STATE.PLAYING);
    return;
  }

  const cars = state.cars;
  const carCount = cars.length;
  if (carCount === 0) return;

  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  const playerWorldZ = getPlayerWorldZ();
  const lanes = getLaneConfigs();

  const dmgLatSmooth = MathUtil.expSmoothing(8.0, dt);
  const dmgYawSmooth = MathUtil.expSmoothing(6.0, dt);
  const preDelayLatSmooth = MathUtil.expSmoothing(10.0, dt);
  const mergeLatSmooth = MathUtil.expSmoothing(6.5, dt);
  const centerXSmooth = MathUtil.expSmoothing(14.0, dt);
  const settleLatSmooth = MathUtil.expSmoothing(12.0, dt);
  const yawSmooth = MathUtil.expSmoothing(10.5, dt);

  for (let i = 0; i < carCount; i++) {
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
      // Остановившаяся машина не скользит поперёк асфальта и не доворачивает кузов на месте
      if (car.speed > 8) {
        const moveScale = MathUtil.clamp(car.speed / 180, 0, 1);
        car.latVel = MathUtil.lerp(car.latVel, 0, dmgLatSmooth);
        car.yaw = MathUtil.lerp(car.yaw, 0, dmgYawSmooth * moveScale);
      } else {
        car.latVel = 0;
      }
      car.braking = true;
      if (car.speed > 0) {
        car.speed = Math.max(0, car.speed - car.brakeForce * dt);
        if (car.speed > 0) {
          car.z = MathUtil.wrap(car.z + car.dir * car.speed * dt, trackLength);
          moveCarToSegment(car);
        }
      }
      continue;
    }

    if (car.laneCooldown > 0) car.laneCooldown = Math.max(0, car.laneCooldown - dt);
    car.signalElapsed = car.turnSignal !== 0 ? car.signalElapsed + dt : 0;

    // Разрешаем руление с места только при активном выезде в свободную полосу (стоячие машины в полосе неподвижны)
    const isChangingLane = Math.abs(car.x - car.targetX) > 2.5;
    const isPullingOut = isChangingLane && car.signalPreDelay <= 0;
    const steerMotionScale = car.speed > 8
      ? MathUtil.clamp(car.speed / (MAX_SPEED * 0.16), isPullingOut ? 0.52 : 0, 1)
      : (isPullingOut ? 0.50 : 0);

    if (isChangingLane) {
      if (steerMotionScale > 0 || car.signalPreDelay > 0) car.laneChangeTimer += dt;
      if (car.laneChangeTimer > 2.8) abortLaneChange(car, lanes, 0.6);
    } else {
      car.laneChangeTimer = 0;
    }

    if (steerMotionScale === 0 && car.signalPreDelay <= 0) {
      car.latVel = 0;
    } else if (car.signalPreDelay > 0 && isChangingLane) {
      car.signalPreDelay = Math.max(0, car.signalPreDelay - dt);
      car.latVel = MathUtil.lerp(car.latVel, 0, preDelayLatSmooth);
      if (hasImmediateSideConflict(car, (car.x + car.targetX) * 0.5, playerWorldZ, checkPlayerObstacle)) {
        abortLaneChange(car, lanes, 0.45);
      }
    } else if (isChangingLane) {
      const diff = car.targetX - car.x;
      const maxLaneChangeSpeed = ROAD_WIDTH * 0.74 * steerMotionScale;
      const desiredLatVel = MathUtil.clamp(diff * 3.1, -maxLaneChangeSpeed, maxLaneChangeSpeed);
      car.latVel = MathUtil.lerp(car.latVel, desiredLatVel, mergeLatSmooth);
      const candidateX = car.x + car.latVel * dt;

      const prevLane = lanes[car.prevLaneIndex];
      const totalSpan = prevLane ? Math.abs(car.targetX - prevLane.laneX * ROAD_WIDTH) : 0;
      const isRealLaneMerge = totalSpan > 1;
      const movedSpan = prevLane ? Math.abs(car.x - prevLane.laneX * ROAD_WIDTH) : 0;
      const progressRatio = isRealLaneMerge ? (movedSpan / totalSpan) : 0;

      if (hasImmediateSideConflict(car, candidateX, playerWorldZ, checkPlayerObstacle)) {
        if (isRealLaneMerge && progressRatio < 0.85) abortLaneChange(car, lanes, 0.5);
        else car.latVel = 0;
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
      if (car.x !== car.targetX && !hasImmediateSideConflict(car, car.targetX, playerWorldZ, checkPlayerObstacle)) {
        car.x = MathUtil.lerp(car.x, car.targetX, centerXSmooth * steerMotionScale);
        if (Math.abs(car.x - car.targetX) < 0.5) car.x = car.targetX;
      }
      if (car.latVel !== 0) {
        car.latVel = MathUtil.lerp(car.latVel, 0, settleLatSmooth);
        if (Math.abs(car.latVel) < 0.25) car.latVel = 0;
      }
      if (car.signalHoldAfter > 0) {
        car.signalHoldAfter = Math.max(0, car.signalHoldAfter - dt);
        if (car.signalHoldAfter <= 0) car.turnSignal = 0;
      } else {
        car.turnSignal = 0;
      }
    }

    if (steerMotionScale > 0) {
      const laneChangeYaw = Math.abs(car.latVel) > 0.5
        ? Math.atan2(car.latVel, Math.max(380, car.speed)) * car.dir * 1.48
        : 0;
      const roadCurveYaw = car.segment && car.segment.curve !== 0
        ? MathUtil.clamp(car.segment.curve * 0.015 * (car.speed / MAX_SPEED), -0.09, 0.09) * car.dir
        : 0;
      const targetYaw = (car.speed > 15 || isPullingOut)
        ? MathUtil.clamp(laneChangeYaw + roadCurveYaw, -0.34, 0.34)
        : 0;
      const effYawSmooth = yawSmooth * steerMotionScale;
      car.yaw = Math.abs(car.yaw - targetYaw) > 1e-4 ? MathUtil.lerp(car.yaw, targetYaw, effYawSmooth) : targetYaw;
    }

    // Сканирование помех впереди с разделением текущей и целевой полосы (для плавного объезда стоячих препятствий)
    let closestGap = Infinity;
    let obstacleSpeed = 0;
    let obstacleLenZ = SEGMENT_LENGTH * 1.3;
    let obstacleWorldX = car.x;
    let obstacleMinClearLat = ROAD_WIDTH * 0.22;
    let obstacleBlocksTargetLane = true;
    let blockedByOncomingPlayer = false;

    const carLen = car.lenZ || SEGMENT_LENGTH * 1.3;
    const baseSegIdx = car.segment ? car.segment.index : -1;
    if (baseSegIdx >= 0 && totalSegs > 0) {
      const dirStep = car.dir;
      let scanIdx = baseSegIdx - dirStep;
      if (scanIdx < 0) scanIdx += totalSegs;
      else if (scanIdx >= totalSegs) scanIdx -= totalSegs;

      for (let step = -1; step <= 11; step++) {
        const segCars = segments[scanIdx].cars;
        scanIdx += dirStep;
        if (scanIdx < 0) scanIdx += totalSegs;
        else if (scanIdx >= totalSegs) scanIdx -= totalSegs;

        if (segCars.length === 0) continue;

        for (let j = 0; j < segCars.length; j++) {
          const other = segCars[j];
          if (other === car) continue;

          const minLatWorld = (car.w + other.w) * 0.56 * ROAD_WIDTH;
          const distCurrX = Math.abs(car.x - other.x);
          const distTargX = isChangingLane ? Math.abs(car.targetX - other.x) : distCurrX;
          if (Math.min(distCurrX, distTargX) >= minLatWorld) continue;

          const bodySpanOther = (carLen + (other.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
          const forwardDist = getShortestTrackDz(car.z, other.z, trackLength) * dirStep;
          if (forwardDist > bodySpanOther * 0.55 && forwardDist < TRAFFIC_SCAN_DIST_Z && forwardDist < closestGap) {
            closestGap = forwardDist;
            obstacleSpeed = other.dir === dirStep ? other.speed : 0;
            obstacleLenZ = other.lenZ || SEGMENT_LENGTH * 1.3;
            obstacleWorldX = other.x;
            obstacleMinClearLat = minLatWorld;
            obstacleBlocksTargetLane = distTargX < minLatWorld;
          }
        }
      }
    }

    if (checkPlayerObstacle) {
      const playerWorldX = state.playerX * ROAD_WIDTH;
      const actualLat = Math.abs((car.x / ROAD_WIDTH) - state.playerX);
      const targetLat = isChangingLane ? Math.abs((car.targetX / ROAD_WIDTH) - state.playerX) : actualLat;
      const effectivePlayerLat = Math.min(actualLat, targetLat);
      const bodySpanPlayer = (carLen + PLAYER_LEN_Z) * 0.5;
      const clearPullOutLatNorm = (car.w + PLAYER_WIDTH_NORM) * 0.57;

      if (effectivePlayerLat < clearPullOutLatNorm) {
        const playerForwardDist = getShortestTrackDz(car.z, playerWorldZ, trackLength) * car.dir;
        const oncomingDetectRange = car.dir === -1 ? ONCOMING_DETECT_DIST_Z : TRAFFIC_SCAN_DIST_Z;

        if (playerForwardDist > bodySpanPlayer * 0.55 && playerForwardDist < oncomingDetectRange) {
          const brakeLatThreshold = isChangingLane ? clearPullOutLatNorm : (car.w + PLAYER_WIDTH_NORM) * 0.52;
          const isOncomingThreat = car.dir === -1 && (state.playerX < -0.02 || effectivePlayerLat < brakeLatThreshold);
          const playerVelAlongDir = state.speed * car.dir;
          const isPlayerPullingAwayFast =
            car.dir === 1 && playerVelAlongDir > Math.max(car.speed, car.baseSpeed) + MAX_SPEED * 0.06;

          if ((car.dir === 1 || isOncomingThreat) && !isPlayerPullingAwayFast && effectivePlayerLat < brakeLatThreshold) {
            if (playerForwardDist < TRAFFIC_SCAN_DIST_Z && playerForwardDist < closestGap) {
              closestGap = playerForwardDist;
              obstacleSpeed = Math.max(0, playerVelAlongDir);
              obstacleLenZ = PLAYER_LEN_Z;
              obstacleWorldX = playerWorldX;
              obstacleMinClearLat = clearPullOutLatNorm * ROAD_WIDTH;
              obstacleBlocksTargetLane = targetLat < (car.w + PLAYER_WIDTH_NORM) * 0.52;
              if (car.dir === -1) blockedByOncomingPlayer = true;
            }
          }

          if (state.gameState === STATE.PLAYING) {
            if (isOncomingThreat) {
              car.highBeamFlashTimer = Math.max(car.highBeamFlashTimer, 0.45);
              if (car.hornCooldown <= 0 && playerForwardDist < ONCOMING_HORN_DIST_Z) {
                car.hornCooldown = 2.6 + Math.random() * 1.2;
                audio.playOncomingHorn(car.type);
              }
            } else if (
              car.dir === 1 &&
              actualLat < (car.w + PLAYER_WIDTH_NORM) * 0.52 &&
              playerForwardDist < SEGMENT_LENGTH * 9.5 &&
              (playerVelAlongDir <= MAX_SPEED * 0.08 ||
                (playerVelAlongDir < car.baseSpeed * 0.55 &&
                  (car.speed - playerVelAlongDir > MAX_SPEED * 0.10 || car.speed < car.baseSpeed * 0.35)))
            ) {
              // Попутный водитель сигналит стоящему или резко замедлившемуся перед ним игроку
              car.highBeamFlashTimer = Math.max(car.highBeamFlashTimer, 0.35);
              if (car.hornCooldown <= 0) {
                car.hornCooldown = 2.4 + Math.random() * 1.3;
                audio.playOncomingHorn(car.type);
              }
            }
          }
        }
      }
    }

    const bodySpanObstacle = (carLen + obstacleLenZ) * 0.5;
    if (
      closestGap < TRAFFIC_SCAN_DIST_Z &&
      closestGap > bodySpanObstacle * 0.92 &&
      car.baseSpeed > obstacleSpeed * 1.03 &&
      !blockedByOncomingPlayer &&
      car.laneCooldown <= 0 &&
      !isChangingLane
    ) {
      // Предпочитаем объезд в сторону, где больше поперечный запас от препятствия
      const offsetFromObstacle = car.x - obstacleWorldX;
      const firstShift = Math.abs(offsetFromObstacle) > 20
        ? (offsetFromObstacle > 0 ? 1 : -1)
        : (Math.random() < 0.5 ? -1 : 1);
      let startedLaneChange = false;

      for (let k = 0; k < 2; k++) {
        const candIdx = car.laneIndex + (k === 0 ? firstShift : -firstShift);
        if (canChangeToLane(car, candIdx, lanes, playerWorldZ, checkPlayerObstacle)) {
          const newTargetX = lanes[candIdx].laneX * ROAD_WIDTH;
          car.prevLaneIndex = car.laneIndex;
          car.laneIndex = candIdx;
          car.targetX = newTargetX;
          car.turnSignal = Math.sign(newTargetX - car.x);
          car.signalPreDelay = car.speed < MAX_SPEED * 0.05 ? 0.18 : 0.20;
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

    if (closestGap < TRAFFIC_SCAN_DIST_Z) {
      const bodySpan = bodySpanObstacle;
      const isStoppedObstacle = obstacleSpeed <= 10;
      const isPullingOutAroundObstacle = isPullingOut && !obstacleBlocksTargetLane;

      if (isPullingOutAroundObstacle) {
        // Плавный выезд из-за стоячей/медленной машины: рассчитываем скорость так, чтобы гарантированно обойти её угол
        const pullOutRunway = closestGap - (bodySpan + 38);
        if (pullOutRunway <= 0) {
          car.speed = Math.max(0, Math.min(car.speed, obstacleSpeed) - MAX_SPEED * 1.8 * dt);
        } else {
          const remLat = Math.max(0, obstacleMinClearLat - Math.abs(car.x - obstacleWorldX)) + 24;
          const timeToClear = Math.max(0.20, remLat / (ROAD_WIDTH * 0.50));
          const pullOutTargetSpeed = Math.min(car.baseSpeed, obstacleSpeed + (pullOutRunway * 0.80) / timeToClear);
          if (car.speed < pullOutTargetSpeed) {
            car.braking = false;
            car.speed = Math.min(car.baseSpeed, pullOutTargetSpeed, car.speed + MAX_SPEED * 0.32 * dt);
          } else {
            car.braking = car.speed > pullOutTargetSpeed + 60;
            car.speed = Math.max(pullOutTargetSpeed, car.speed - MAX_SPEED * 1.2 * dt);
          }
        }
      } else {
        const minClearGap = isStoppedObstacle ? SEGMENT_LENGTH * 1.15 : MIN_CLEAR_BUMPER_GAP_Z;
        const targetClearGap = MathUtil.clamp(
          minClearGap + obstacleSpeed * HEADWAY_TIME_SEC,
          minClearGap,
          MAX_CLEAR_BUMPER_GAP_Z
        );
        const desiredCenterGap = bodySpan + targetClearGap;
        const emergencyCenterGap = bodySpan + (isStoppedObstacle ? 115 : 85);
        const gapError = closestGap - desiredCenterGap;

        if (closestGap <= emergencyCenterGap) {
          if (isStoppedObstacle && car.speed <= 10) {
            car.speed = 0;
            car.braking = true;
            car.brakeHoldTimer = 0.24;
          } else if (car.speed > obstacleSpeed) {
            car.braking = true;
            car.brakeHoldTimer = 0.24;
            const safeRetreatSpeed = isStoppedObstacle
              ? 0
              : Math.min(car.speed, Math.max(0, obstacleSpeed - MAX_SPEED * 0.08));
            car.speed = Math.max(safeRetreatSpeed, car.speed - MAX_SPEED * 2.2 * dt);
            if (isStoppedObstacle && closestGap <= bodySpan + 55) car.speed = 0;
          } else {
            if (car.brakeHoldTimer <= 0) car.braking = false;
            if (car.speed < car.baseSpeed) {
              car.speed = Math.min(car.baseSpeed, car.speed + MAX_SPEED * 0.28 * dt);
            }
          }
        } else {
          let desiredSpeed;
          if (isStoppedObstacle) {
            desiredSpeed = (gapError <= 12 || (car.speed <= 8 && gapError < SEGMENT_LENGTH * 0.95))
              ? 0
              : Math.sqrt(2 * (MAX_SPEED * 0.50) * gapError);
          } else {
            desiredSpeed = gapError >= 0
              ? obstacleSpeed + gapError * 1.15
              : Math.max(0, obstacleSpeed + gapError * 1.45);
          }

          if (desiredSpeed <= 0) {
            car.braking = true;
            car.brakeHoldTimer = 0.22;
            car.speed = Math.max(0, car.speed - MAX_SPEED * 0.95 * dt);
          } else if (car.speed > desiredSpeed + (isStoppedObstacle ? 0 : 35)) {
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
            if (car.brakeHoldTimer <= 0) car.braking = false;
            if (car.speed <= car.baseSpeed) {
              car.speed = Math.min(car.baseSpeed, desiredSpeed, car.speed + MAX_SPEED * 0.34 * dt);
            } else {
              car.speed = Math.max(car.baseSpeed, car.speed - MAX_SPEED * 0.22 * dt);
            }
          }
        }
      }
    } else {
      if (car.brakeHoldTimer <= 0) car.braking = false;
      if (car.speed < car.baseSpeed) {
        car.speed = Math.min(car.baseSpeed, car.speed + MAX_SPEED * 0.34 * dt);
      } else if (car.speed > car.baseSpeed) {
        car.speed = Math.max(car.baseSpeed, car.speed - MAX_SPEED * 0.22 * dt);
      }
    }

    if (car.speed > 0) {
      car.z = MathUtil.wrap(car.z + car.dir * car.speed * dt, trackLength);
      moveCarToSegment(car);
    }
  }

  // Локальный пост-проход непересечения машин по окну ±2 сегмента
  _movedForReindex.length = 0;
  for (let i = 0; i < carCount; i++) cars[i]._pairOrder = i;

  for (let i = 0; i < carCount; i++) {
    const a = cars[i];
    if (!a.segment || totalSegs === 0) continue;
    const aLen = a.lenZ || SEGMENT_LENGTH * 1.3;
    const aChanging = Math.abs(a.x - a.targetX) > 3;

    let checkIdx = a.segment.index - 2;
    if (checkIdx < 0) checkIdx += totalSegs;

    for (let offset = -2; offset <= 2; offset++) {
      const segCars = segments[checkIdx].cars;
      if (++checkIdx >= totalSegs) checkIdx = 0;
      if (segCars.length === 0 || (offset === 0 && segCars.length === 1)) continue;

      for (let j = 0; j < segCars.length; j++) {
        const b = segCars[j];
        if (b._pairOrder <= a._pairOrder || (a.damagedByPlayer && b.damagedByPlayer)) continue;

        const minLat = (a.w + b.w) * 0.54 * ROAD_WIDTH;
        const dx = a.x - b.x;
        const absDx = Math.abs(dx);
        if (absDx >= minLat) continue;

        const bodySpan = (aLen + (b.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5;
        const minLongitudinalGap = bodySpan + 26;
        const dz = getShortestTrackDz(a.z, b.z, trackLength);
        const absDz = Math.abs(dz);
        if (absDz >= minLongitudinalGap) continue;

        const bChanging = Math.abs(b.x - b.targetX) > 3;
        const latOverlap = minLat - absDx;
        const longOverlap = minLongitudinalGap - absDz;
        const aMovable = !a.damagedByPlayer && a.speed > 8;
        const bMovable = !b.damagedByPlayer && b.speed > 8;

        if ((aChanging || bChanging) && absDz < bodySpan * 0.95) {
          if (aChanging && !a.damagedByPlayer) abortLaneChange(a, lanes, 0.55);
          if (bChanging && !b.damagedByPlayer) abortLaneChange(b, lanes, 0.55);
          const sign = dx >= 0 ? 1 : -1;
          if (aMovable && bMovable) {
            const push = sign * latOverlap * 0.55;
            a.x = MathUtil.clamp(a.x + push, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
            b.x = MathUtil.clamp(b.x - push, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
          } else if (aMovable) {
            a.x = MathUtil.clamp(a.x + sign * latOverlap, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
          } else if (bMovable) {
            b.x = MathUtil.clamp(b.x - sign * latOverlap, -ROAD_WIDTH * 0.84, ROAD_WIDTH * 0.84);
          }
        } else if (!aChanging && !bChanging && absDz < bodySpan * 0.72 && latOverlap <= longOverlap * 0.75) {
          const sign = dx >= 0 ? 1 : -1;
          if (aMovable && bMovable) {
            const push = sign * latOverlap * 0.52;
            a.x = MathUtil.clamp(a.x + push, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
            b.x = MathUtil.clamp(b.x - push, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          } else if (aMovable) {
            a.x = MathUtil.clamp(a.x + sign * latOverlap * 0.9, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          } else if (bMovable) {
            b.x = MathUtil.clamp(b.x - sign * latOverlap * 0.9, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          }
        } else if (a.dir === b.dir) {
          const aIsAhead = dz * a.dir < 0;
          const leader = aIsAhead ? a : b;
          const trailer = aIsAhead ? b : a;
          if (!trailer.damagedByPlayer) {
            trailer.speed = Math.min(trailer.speed, leader.speed * 0.92);
            trailer.braking = true;
            trailer.brakeHoldTimer = 0.25;
            if (absDz < bodySpan + 12) {
              trailer.z = MathUtil.wrap(leader.z - leader.dir * (bodySpan + 14), trackLength);
              _movedForReindex.push(trailer);
            }
          }
        } else if (a.damagedByPlayer || b.damagedByPlayer) {
          const activeCar = a.damagedByPlayer ? b : a;
          const wreckedCar = a.damagedByPlayer ? a : b;
          if (activeCar.speed > 8) {
            const pushSign = activeCar.x >= wreckedCar.x ? 1 : -1;
            activeCar.x = MathUtil.clamp(activeCar.x + pushSign * latOverlap * 0.65, -ROAD_WIDTH * 0.88, ROAD_WIDTH * 0.88);
          }
          activeCar.latVel = 0;
        }
      }
    }
  }

  for (let i = 0; i < _movedForReindex.length; i++) {
    moveCarToSegment(_movedForReindex[i]);
  }
}