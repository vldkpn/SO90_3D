/**
 * Главные настройки, пресеты графики и физические константы (SUNSET OVERDRIVE '90).
 * Координаты: X — в долях полуширины полотна (-1..+1), Y — высота, Z — продольная дистанция.
 */

/**
 * Рекурсивно замораживает конфигурационный объект для защиты от случайных мутаций в рантайме.
 */
function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    deepFreeze(obj[keys[i]]);
  }
  return obj;
}

/**
 * Фабрика описания ИИ-соперника кольцевого режима с едиными габаритами спорткара.
 */
const createRival = (name, num, primary, secondary, skill) => ({
  name,
  num,
  primary,
  secondary,
  w: 0.185,
  h: 0.96,
  lenZ: 265,
  skill
});

// Стартовая ведомость ИИ-соперников кольцевого Гран-при (от лидера к замыкающему)
const CIRCUIT_RIVALS = [
  createRival('VIPER',   '02', '#00f0ff', '#005f73', 0.97),
  createRival('BLAZE',   '03', '#ffbe0b', '#fb5607', 0.95),
  createRival('PHANTOM', '04', '#9b5de5', '#3c096c', 0.93),
  createRival('NITRO',   '05', '#39ff14', '#134e07', 0.91),
  createRival('COBRA',   '06', '#ff5400', '#6a040f', 0.89),
  createRival('PULSE',   '07', '#f72585', '#560bad', 0.87),
  createRival('DRIFT',   '08', '#4cc9f0', '#3a0ca3', 0.85)
];

// Базовый эталонный профиль графики (соответствует пресету High), от которого наследуются остальные уровни
const BASE_QUALITY = {
  renderScale: 1.0,
  drawDistance: 265,
  roadMergeMinSlicePx: 0.45,
  roadDetailMaxDist: 120,
  enableGrooves: true,
  enableNeonGrid: true,
  enableCoastalFoam: true,
  enableCameraRoll: true,
  enableAnamorphic: true,
  enableBodyLightSweep: true,
  enableSoftShadows: true,
  enableRoadHeadlights: true,
  fastCarWheels: false,
  carSilhouetteLodW: 8.5,
  carMidLodW: 14.0,
  buildingDetailMinSpanPx: 4.0,
  oceanWaveMult: 1.0,
  maxParticles: 260,
  initialTrafficCount: 34,
  maxTrafficCount: 68,
  maxSkidMarks: 640,
  hudUpdateIntervalMs: 16,
  defaultRoadSurface: 'wet',
  defaultLightStyle: 'hard',
  defaultParticles: true,
  disableAutoScale: false
};

/**
 * Пресеты производительности для слабых, средних и мощных устройств (наследуют BASE_QUALITY без дублирования).
 */
export const QUALITY_PRESETS = deepFreeze({
  low: {
    ...BASE_QUALITY,
    renderScale: 0.65,
    drawDistance: 120,
    roadMergeMinSlicePx: 1.35,
    roadDetailMaxDist: 50,
    enableGrooves: false,
    enableNeonGrid: false,
    enableCoastalFoam: false,
    enableCameraRoll: false,
    enableAnamorphic: false,
    enableBodyLightSweep: false,
    enableSoftShadows: false,
    enableRoadHeadlights: false,
    fastCarWheels: true,
    carSilhouetteLodW: 11.0,
    carMidLodW: 24.0,
    buildingDetailMinSpanPx: 14.0,
    oceanWaveMult: 0.30,
    maxParticles: 50,
    initialTrafficCount: 22,
    maxTrafficCount: 34,
    maxSkidMarks: 200,
    hudUpdateIntervalMs: 33,
    defaultRoadSurface: 'dry',
    defaultParticles: false
  },
  medium: {
    ...BASE_QUALITY,
    renderScale: 0.80,
    drawDistance: 195,
    roadMergeMinSlicePx: 0.85,
    roadDetailMaxDist: 80,
    enableCameraRoll: false,
    enableSoftShadows: false,
    fastCarWheels: true,
    carSilhouetteLodW: 10.0,
    carMidLodW: 20.0,
    buildingDetailMinSpanPx: 8.0,
    oceanWaveMult: 0.60,
    maxParticles: 130,
    initialTrafficCount: 28,
    maxTrafficCount: 48,
    maxSkidMarks: 360,
    hudUpdateIntervalMs: 33
  },
  high: {
    ...BASE_QUALITY
  },
  ultra: {
    ...BASE_QUALITY,
    drawDistance: 300,
    roadMergeMinSlicePx: 0,
    carSilhouetteLodW: 0,
    carMidLodW: 0,
    hudUpdateIntervalMs: 0,
    disableAutoScale: true
  }
});

/**
 * Единое дерево параметров экрана, дороги, физики, геймплея, трафика и визуальных эффектов.
 */
export const GAME_CONFIG = deepFreeze({
  screen: {
    aspectRatio: 16 / 9,
    mobileAspectRatio: 4 / 3,
    logicalHeight: 540,
    fieldOfView: 100,
    cameraHeight: 1150,
    drawDistance: 300,
    fogDensity: 0.6,
    starCount: 65,
    maxFrameDeltaSec: 0.05
  },

  qualityPresets: QUALITY_PRESETS,

  road: {
    width: 2000,
    segmentLength: 200,
    rumbleLength: 5,
    checkpointInterval: 450
  },

  physics: {
    baseMaxKmh: 320,
    speedPenaltyPerHitKmh: 20,
    minAllowedMaxKmh: 120,
    maxReverseKmh: 20,
    accelTimeToMaxSec: 5.2,
    reverseAccelRatio: 0.095,
    brakeHighSpeedRatio: 0.48,
    brakeLowSpeedRatio: 0.60,
    coastDecelDivisor: 10.5,
    offRoadDecelDivisor: 2.2,
    offRoadSpeedLimitRatio: 0.34,
    centrifugalForce: 0.34,
    steerSensitivity: 2.05,
    reverseSteerSensitivity: 0.42,
    maxLateralX: 2.35
  },

  gameplay: {
    defaultTrackMode: 'oneway',
    defaultDifficulty: 'arcade',
    initialTimeSec: 45.0,
    maxTimeSec: 99.0,
    checkpointBaseBonusSec: 24,
    checkpointMinBonusSec: 14,
    checkpointScoreBonus: 500,
    scorePerMeter: 5.85,
    oncomingScoreMultiplier: 2.0,
    collisionTimePenaltySec: 5.0,
    maxHardcoreCollisions: 5,
    headOnInstantWreckKmh: 100,
    obstacleInstantWreckKmh: 210,
    engineHeatRate: 21,
    engineCoolRate: 15,
    engineOverheatCoolRate: 19,
    engineOverheatRecoverPct: 35,
    overheatSpeedCapRatio: 0.54
  },

  traffic: {
    initialCount: 34,
    maxCount: 68,
    metersPerExtraCar: 38,
    progressionDistanceMeters: 860,
    carTypes: [
      { type: 'coupe', w: 0.18, h: 1.00, lenZ: 255, primary: '#00e5ff', secondary: '#0077b6', speedMult: 1.02 },
      { type: 'sport', w: 0.19, h: 0.94, lenZ: 265, primary: '#ffbe0b', secondary: '#fb5607', speedMult: 1.18 },
      { type: 'van',   w: 0.21, h: 1.28, lenZ: 295, primary: '#9b5de5', secondary: '#5a189a', speedMult: 0.80 },
      { type: 'sedan', w: 0.18, h: 1.04, lenZ: 260, primary: '#39ff14', secondary: '#1b7a0a', speedMult: 0.94 }
    ]
  },

  circuit: {
    totalLaps: 3,
    rivalsCount: CIRCUIT_RIVALS.length,
    minSegments: 520,
    maxSegments: 660,
    countdownSec: 2.7,
    finishGraceSec: 15.0,
    impactSlowdownRatio: 0.85,
    rearBumpSlowdownRatio: 0.78,
    obstacleSlowdownRatio: 0.45,
    guardrailCurveThreshold: 4.5,
    botMistakeChance: 0.28,
    botBumpChance: 0.35,
    slipstreamBoostRatio: 1.05,
    rivals: CIRCUIT_RIVALS
  },

  playerVisuals: {
    hitboxWidthNorm: 0.185,
    rearTireBottomOffsetPx: 25,
    carCenterBottomOffsetPx: 54,
    maxSkidMarks: 640,
    tireSmokeMinKmh: 50
  },

  synthwave: {
    neonGridSegments: 70,
    neonGridRowStep: 4,
    wetStreakMaxDistRatio: 0.35,
    wetStreakMinCarWidthPx: 14,
    bodyLightSweepRangeZ: 920,
    speedLinesMinKmh: 275,
    speedLinesCount: 8,
    lensFlareGhostCount: 3,
    autoScaleLowFps: 46,
    autoScaleHighFps: 56,
    autoScaleHoldSec: 1.00,
    autoScaleMinQuality: 0.40,
    autoScaleMinRenderScale: 0.55,
    autoScaleMinDrawDistance: 95
  },

  settings: {
    language: 'ru',
    graphicsQuality: 'high',
    particlesEnabled: true,
    lightStyle: 'hard',
    roadSurface: 'wet',
    soundEnabled: true,
    showFps: false,
    autoScaleEnabled: true
  },

  storage: {
    bestScoreKey: 'sunset_overdrive_best',
    bestLapSpeedKey: 'sunset_overdrive_best_lap_kmh',
    settingsKey: 'sunset_overdrive_settings'
  }
});

// Глобальные состояния экрана игры
export const STATE = Object.freeze({
  TITLE: 0,
  PLAYING: 1,
  GAMEOVER: 2
});

// Производные константы проекции, геометрии дороги и дистанций обнаружения по оси Z
export const LOGICAL_HEIGHT = GAME_CONFIG.screen.logicalHeight;
export const PROJ_HALF_WIDTH = LOGICAL_HEIGHT * GAME_CONFIG.screen.aspectRatio * 0.5;
export const ROAD_WIDTH = GAME_CONFIG.road.width;
export const SEGMENT_LENGTH = GAME_CONFIG.road.segmentLength;
export const RUMBLE_LENGTH = GAME_CONFIG.road.rumbleLength;
export const BASE_FOV = GAME_CONFIG.screen.fieldOfView;
export const CAMERA_HEIGHT = GAME_CONFIG.screen.cameraHeight;
export const DRAW_DISTANCE = GAME_CONFIG.screen.drawDistance;
export const FOG_DENSITY = GAME_CONFIG.screen.fogDensity;
export const CHECKPOINT_INTERVAL = GAME_CONFIG.road.checkpointInterval;
export const SYNTHWAVE_CONFIG = GAME_CONFIG.synthwave;

export const PLAYER_LEN_Z = SEGMENT_LENGTH * 1.325;
export const PLAYER_CENTER_OFFSET_Z = SEGMENT_LENGTH * 0.325;
export const TRAFFIC_SCAN_DIST_Z = SEGMENT_LENGTH * 9.75;
export const HEADLIGHT_BEAM_DIST_Z = SEGMENT_LENGTH * 21.0;
export const ONCOMING_DETECT_DIST_Z = SEGMENT_LENGTH * 21.0;
export const ONCOMING_HORN_DIST_Z = SEGMENT_LENGTH * 17.0;

// Эталонный масштаб скорости: при 320 км/ч автомобиль проходит 65 сегментов/сек (1 м = 146.25 мир. ед.)
export const WORLD_SPEED_SCALE = (SEGMENT_LENGTH * 65) / 320;
export const WORLD_UNITS_PER_METER = WORLD_SPEED_SCALE * 3.6;

// Производные кинематические параметры автомобиля игрока
export const BASE_MAX_KMH = GAME_CONFIG.physics.baseMaxKmh;
export const SPEED_PENALTY_PER_COLLISION_KMH = GAME_CONFIG.physics.speedPenaltyPerHitKmh;
export const MIN_ALLOWED_MAX_KMH = GAME_CONFIG.physics.minAllowedMaxKmh;
export const MAX_SPEED = BASE_MAX_KMH * WORLD_SPEED_SCALE;
export const MAX_REVERSE_SPEED = GAME_CONFIG.physics.maxReverseKmh * WORLD_SPEED_SCALE;
export const ACCEL = MAX_SPEED / GAME_CONFIG.physics.accelTimeToMaxSec;
export const REVERSE_ACCEL = MAX_SPEED * GAME_CONFIG.physics.reverseAccelRatio;
export const BRAKE_HIGH_SPEED = -MAX_SPEED * GAME_CONFIG.physics.brakeHighSpeedRatio;
export const BRAKE_LOW_SPEED = -MAX_SPEED * GAME_CONFIG.physics.brakeLowSpeedRatio;
export const DECEL = -MAX_SPEED / GAME_CONFIG.physics.coastDecelDivisor;
export const OFF_ROAD_DECEL = -MAX_SPEED / GAME_CONFIG.physics.offRoadDecelDivisor;
export const OFF_ROAD_LIMIT = MAX_SPEED * GAME_CONFIG.physics.offRoadSpeedLimitRatio;
export const CENTRIFUGAL_FORCE = GAME_CONFIG.physics.centrifugalForce;
export const STEER_SENSITIVITY = GAME_CONFIG.physics.steerSensitivity;
export const REVERSE_STEER_SENSITIVITY = GAME_CONFIG.physics.reverseSteerSensitivity;
export const PLAYER_MAX_LATERAL_X = GAME_CONFIG.physics.maxLateralX;
export const OFF_ROAD_THRESHOLD_X = 1.14;

// Алиасы правил геймплея, трафика и повреждений
export const COLLISION_TIME_PENALTY = GAME_CONFIG.gameplay.collisionTimePenaltySec;
export const SCORE_PER_METER = GAME_CONFIG.gameplay.scorePerMeter;
export const MAX_SKID_MARKS = GAME_CONFIG.playerVisuals.maxSkidMarks;
export const INITIAL_TRAFFIC_COUNT = GAME_CONFIG.traffic.initialCount;
export const MAX_TRAFFIC_COUNT = GAME_CONFIG.traffic.maxCount;
export const METERS_PER_EXTRA_CAR = GAME_CONFIG.traffic.metersPerExtraCar;
export const TRAFFIC_PROGRESSION_METERS = GAME_CONFIG.traffic.progressionDistanceMeters;
export const MAX_HARDCORE_COLLISIONS = GAME_CONFIG.gameplay.maxHardcoreCollisions;
export const PLAYER_WIDTH_NORM = GAME_CONFIG.playerVisuals.hitboxWidthNorm;
export const CAR_TYPES = GAME_CONFIG.traffic.carTypes;

// Проекционная привязка позиции машины игрока перед камерой и ширины следов задних шин
const halfLogicalH = LOGICAL_HEIGHT * 0.5;
const baseCameraDepth = 1 / Math.tan((BASE_FOV * 0.5) * Math.PI / 180);
const carCenterNormY = (halfLogicalH - GAME_CONFIG.playerVisuals.carCenterBottomOffsetPx) / halfLogicalH;
const rearTireScale = ((halfLogicalH - GAME_CONFIG.playerVisuals.rearTireBottomOffsetPx) / halfLogicalH) / CAMERA_HEIGHT;

export const PLAYER_Z = (CAMERA_HEIGHT * baseCameraDepth) / carCenterNormY;
export const WHEEL_TRACK_OFFSET = PLAYER_WIDTH_NORM * 0.375;
export const WHEEL_SKID_HALF_W = 11.5 / (rearTireScale * ROAD_WIDTH * PROJ_HALF_WIDTH);