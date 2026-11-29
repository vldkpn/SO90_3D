import {
  GAME_CONFIG,
  QUALITY_PRESETS,
  STATE,
  LOGICAL_HEIGHT,
  BASE_FOV,
  SEGMENT_LENGTH,
  DRAW_DISTANCE,
  SYNTHWAVE_CONFIG,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  BASE_MAX_KMH,
  MAX_SPEED,
  OFF_ROAD_THRESHOLD_X,
  SPEED_PENALTY_PER_COLLISION_KMH,
  MIN_ALLOWED_MAX_KMH,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil } from './utils.js';

// Запас за краем экрана для плавного ухода/выхода светила и звёзд по единой угловой шкале
export const SUN_HORIZON_MARGIN_PX = 190;

// Допустимые значения пользовательской настройки профиля графики
const VALID_QUALITY_SETTINGS = Object.freeze({
  low: true,
  medium: true,
  high: true,
  ultra: true
});

export function queryTouchDevice() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse), (hover: none)').matches;
}

/**
 * Определяет узкий/портретный экран по реальному соотношению сторон окна
 * (смартфоны в ландшафтной ориентации сохраняют широкий обзор 16:9)
 */
export function isNarrowScreen() {
  if (typeof window === 'undefined') return false;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  return aspect < 1.35;
}

export function getActiveAspectRatio() {
  return isNarrowScreen()
    ? GAME_CONFIG.screen.mobileAspectRatio
    : GAME_CONFIG.screen.aspectRatio;
}

/**
 * Эвристический подбор стартового профиля графики при первом запуске или миграции старой настройки 'auto'.
 * Учитывает тип устройства, число логических ядер CPU и доступную память (navigator.deviceMemory).
 */
export function detectDefaultQualityTier() {
  const isTouch = queryTouchDevice();
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const cores = nav && Number.isFinite(nav.hardwareConcurrency) ? nav.hardwareConcurrency : 4;
  const memGb = nav && Number.isFinite(nav.deviceMemory) ? nav.deviceMemory : 0;

  if (isTouch) {
    if ((memGb > 0 && memGb <= 3) || cores <= 4) {
      return 'low';
    }
    return 'medium';
  }

  if ((memGb > 0 && memGb <= 2) || cores <= 2) {
    return 'low';
  }
  if ((memGb > 0 && memGb <= 4) || cores <= 4) {
    return 'medium';
  }
  return 'high';
}

/**
 * Создаёт мономорфный объект активного профиля рендера (обновляется на месте, 0 аллокаций в кадре)
 */
function createRenderProfile(tier) {
  const preset = QUALITY_PRESETS[tier] || QUALITY_PRESETS.high;
  return {
    tier,
    renderScale: preset.renderScale,
    drawDistance: preset.drawDistance,
    roadMergeMinSlicePx: preset.roadMergeMinSlicePx,
    roadDetailMaxDist: preset.roadDetailMaxDist,
    enableGrooves: preset.enableGrooves,
    enableNeonGrid: preset.enableNeonGrid,
    enableCoastalFoam: preset.enableCoastalFoam,
    enableCameraRoll: preset.enableCameraRoll,
    enableAnamorphic: preset.enableAnamorphic,
    enableBodyLightSweep: preset.enableBodyLightSweep,
    enableSoftShadows: preset.enableSoftShadows,
    carSilhouetteLodW: preset.carSilhouetteLodW,
    carMidLodW: preset.carMidLodW,
    buildingDetailMinSpanPx: preset.buildingDetailMinSpanPx,
    oceanWaveMult: preset.oceanWaveMult,
    maxParticles: preset.maxParticles,
    hudUpdateIntervalMs: preset.hudUpdateIntervalMs,
    disableAutoScale: Boolean(preset.disableAutoScale)
  };
}

/**
 * Создаёт мономорфный набор экранных якорей 3D-модели машины игрока (для привязки дыма, искр и выхлопа)
 */
function createPlayerScreenAnchors(logicalWidth) {
  const cx = logicalWidth * 0.5;
  const centerY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.carCenterBottomOffsetPx;
  const tireY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.rearTireBottomOffsetPx;
  return {
    rearCenterX: cx,
    rearCenterY: centerY + 8,
    rearGroundY: tireY + 2,
    centerX: cx,
    centerY: centerY,
    hoodX: cx,
    hoodY: centerY - 16,
    hoodW: 98,
    carW: 120,
    carH: 66,
    leftWheelX: cx - 45,
    leftWheelY: tireY,
    rightWheelX: cx + 45,
    rightWheelY: tireY,
    exhaustLeftX: cx - 30,
    exhaustRightX: cx + 30,
    exhaustY: tireY - 6
  };
}

/**
 * Единый источник начальных значений параметров заезда (используется и при старте, и в resetRunState)
 */
function createInitialRunState() {
  const startFov = BASE_FOV - 4;
  return {
    isPaused: false,
    isSlipstreaming: false,

    // Позиция, физика и статистика игрока
    position: 0,
    playerX: 0,
    playerVX: 0,
    speed: 0,
    steerVisual: 0,
    // Мировые координаты машины игрока на момент завершения заезда (камера продолжает путь без неё)
    stoppedPlayerZ: 0,
    stoppedPlayerX: 0,
    stoppedPlayerYaw: 0,
    playerCarPassedByCamera: false,

    // Динамика 3D-камеры
    cameraPitch: 0,
    cameraLagX: 0,
    cameraRoll: 0,
    currentFov: startFov,
    activeCameraDepth: 1 / Math.tan((startFov * 0.5) * Math.PI / 180),

    // Таймеры и статистика
    timeLeft: GAME_CONFIG.gameplay.initialTimeSec,
    score: 0,
    distanceMeters: 0,
    checkpointsPassed: 0,
    maxKmhReached: 0,

    // Кольцевой заезд
    circuitCurrentLap: 1,
    circuitTotalLaps: GAME_CONFIG.circuit.totalLaps,
    playerProgressZ: 0,
    raceElapsedTime: 0,
    currentLapStartTime: 0,
    bestLapTime: null,
    bestLapAvgKmh: null,
    playerRank: 1,
    raceCountdownTimer: 0,
    lastCountdownDigit: 0,
    rivalsFinishedCount: 0,
    raceFinishCountdown: 0,

    // Прогресс вперёд и защита одометра от заднего хода
    netForwardZ: PLAYER_Z + PLAYER_CENTER_OFFSET_Z,
    maxNetForwardZ: PLAYER_Z + PLAYER_CENTER_OFFSET_Z,
    passedCheckpointUids: new Set(),

    // Повреждения, перегрев и таймеры эффектов
    collisionCount: 0,
    collisionsLeft: MAX_HARDCORE_COLLISIONS,
    visualDamage: 0,
    frontDamage: 0,
    leftDamage: 0,
    rightDamage: 0,
    rearDamage: 0,
    // Зафиксированная сторона и стадия разрушения спойлера (0 — целый, 1 — погнут, 2 — 1 половина, 3 — оторван)
    spoilerDamageSide: 0,
    spoilerStage: 0,
    engineMisfireTimer: 0,
    engineMisfireCooldown: 0,
    engineHeat: 0,
    isOverheated: false,
    heatWarnCooldown: 0,
    spriteHitCooldown: 0,
    guardrailSoundCooldown: 0,
    offRoadWarnCooldown: 0,
    impactShake: 0,
    timePenaltyFlash: 0,

    // Параллакс фона
    skyOffset: 0,
    hillOffset: 0,
    cityOffset: 0,

    // Эффекты и центральный баннер уведомлений
    particles: [],
    bannerText: '',
    bannerColor: '#ffbe0b',
    bannerTimer: 0
  };
}

const initialAspect = getActiveAspectRatio();
const initialLogicalWidth = Math.round(LOGICAL_HEIGHT * initialAspect);
const initialTier = detectDefaultQualityTier();
const initialProfile = createRenderProfile(initialTier);

/**
 * Единое разделяемое состояние игры
 */
export const state = {
  // Экран и рендер
  aspectRatio: initialAspect,
  logicalWidth: initialLogicalWidth,
  renderScale: initialProfile.renderScale,
  activeDrawDistance: initialProfile.drawDistance,
  activeQualityTier: initialTier,
  renderProfile: initialProfile,
  cachedIsTouch: queryTouchDevice(),

  // Режимы и таймеры цикла
  gameState: STATE.TITLE,
  gameMode: GAME_CONFIG.gameplay.defaultTrackMode,
  difficulty: GAME_CONFIG.gameplay.defaultDifficulty,
  animClockMs: 0,
  frameCounter: 0,
  fpsValue: 60,

  // Автоматический микро-скейлер эффектов для профилей Low/Medium/High (полностью отключён на Ultra)
  fxQualityScale: 1.0,
  lowFpsDuration: 0,
  highFpsDuration: 0,

  // Пользовательские настройки (язык, профиль графики, эффекты, покрытие трассы и звук)
  settings: {
    language: GAME_CONFIG.settings.language,
    graphicsQuality: initialTier,
    particlesEnabled: GAME_CONFIG.settings.particlesEnabled,
    lightStyle: GAME_CONFIG.settings.lightStyle,
    roadSurface: GAME_CONFIG.settings.roadSurface,
    soundEnabled: GAME_CONFIG.settings.soundEnabled,
    showFps: GAME_CONFIG.settings.showFps
  },

  // Мир и сущности
  segments: [],
  trackLength: 0,
  cars: [],
  rivals: [],
  stars: [],
  skidMarksList: [],
  prevSkidSample: null,

  // Постоянные рекорды и кэш миникарты
  bestScore: 0,
  bestLapRecordKmh: null,
  circuitSeedId: 1000,
  minimapCacheKey: '',

  // Экранные якоря 3D-модели машины игрока
  playerScreenAnchors: createPlayerScreenAnchors(initialLogicalWidth),

  // Поля текущего заезда
  ...createInitialRunState(),

  // Состояние ввода
  input: {
    up: false,
    down: false,
    left: false,
    right: false
  },

  // Колбэк завершения игры (назначается в main.js во избежание циклических импортов)
  onGameOver: null
};

/**
 * Пересчитывает активный профиль рендера на месте (0 аллокаций) на основе выбранного пресета
 * и коэффициента fxQualityScale. Для пресета 'ultra' (disableAutoScale: true) авто-ухудшение
 * полностью отключено: фиксируются 100% разрешение, 300 сегментов дальности и нулевой средний LOD.
 * Возвращает true, если изменился масштаб буфера канваса renderScale (требует resize буфера).
 */
export function syncRenderProfile() {
  const setting = state.settings.graphicsQuality;
  const tier = QUALITY_PRESETS[setting] ? setting : GAME_CONFIG.settings.graphicsQuality;
  const preset = QUALITY_PRESETS[tier] || QUALITY_PRESETS.high;
  const p = state.renderProfile;
  const prevScale = state.renderScale;

  const isLockedMax = Boolean(preset.disableAutoScale);
  if (isLockedMax) {
    state.fxQualityScale = 1.0;
    state.lowFpsDuration = 0;
    state.highFpsDuration = 0;
  }

  const fx = isLockedMax
    ? 1.0
    : MathUtil.clamp(state.fxQualityScale || 1.0, SYNTHWAVE_CONFIG.autoScaleMinQuality, 1.0);
  const deficit = isLockedMax
    ? 0
    : Math.max(0, 1.0 - fx) / Math.max(0.05, 1.0 - SYNTHWAVE_CONFIG.autoScaleMinQuality);

  let quantizedScale = preset.renderScale;
  let activeDrawDist = preset.drawDistance;

  if (!isLockedMax && deficit > 0) {
    const rawScale = preset.renderScale - deficit * (preset.renderScale - SYNTHWAVE_CONFIG.autoScaleMinRenderScale) * 0.55;
    // Квантование шагом 0.05 исключает постоянное пересоздание бэкбуфера канваса при мелких колебаниях FPS
    quantizedScale = MathUtil.clamp(
      Math.round(rawScale * 20) / 20,
      SYNTHWAVE_CONFIG.autoScaleMinRenderScale,
      1.0
    );

    const rawDrawDist = Math.round(
      preset.drawDistance - deficit * (preset.drawDistance - SYNTHWAVE_CONFIG.autoScaleMinDrawDistance) * 0.45
    );
    activeDrawDist = MathUtil.clamp(
      rawDrawDist,
      SYNTHWAVE_CONFIG.autoScaleMinDrawDistance,
      DRAW_DISTANCE
    );
  }

  state.activeQualityTier = tier;
  state.renderScale = quantizedScale;
  state.activeDrawDistance = activeDrawDist;

  p.tier = tier;
  p.renderScale = quantizedScale;
  p.drawDistance = activeDrawDist;
  p.roadMergeMinSlicePx = isLockedMax
    ? preset.roadMergeMinSlicePx
    : (preset.roadMergeMinSlicePx > 0 ? preset.roadMergeMinSlicePx + deficit * 0.35 : 0);
  p.roadDetailMaxDist = isLockedMax
    ? preset.roadDetailMaxDist
    : Math.max(36, Math.round(preset.roadDetailMaxDist * (0.72 + 0.28 * fx)));
  p.enableGrooves = preset.enableGrooves && (isLockedMax || fx >= 0.65);
  p.enableNeonGrid = preset.enableNeonGrid;
  p.enableCoastalFoam = preset.enableCoastalFoam && (isLockedMax || fx >= 0.60);
  p.enableCameraRoll = preset.enableCameraRoll && (isLockedMax || fx >= 0.85);
  p.enableAnamorphic = preset.enableAnamorphic && (isLockedMax || fx >= 0.65);
  p.enableBodyLightSweep = preset.enableBodyLightSweep && (isLockedMax || fx >= 0.65);
  p.enableSoftShadows = preset.enableSoftShadows && (isLockedMax || fx >= 0.80);
  p.carSilhouetteLodW = isLockedMax ? preset.carSilhouetteLodW : (preset.carSilhouetteLodW + deficit * 4.0);
  p.carMidLodW = (isLockedMax || preset.carMidLodW <= 0) ? 0 : (preset.carMidLodW + deficit * 6.0);
  p.buildingDetailMinSpanPx = isLockedMax ? preset.buildingDetailMinSpanPx : (preset.buildingDetailMinSpanPx + deficit * 4.0);
  p.oceanWaveMult = isLockedMax ? preset.oceanWaveMult : MathUtil.clamp(preset.oceanWaveMult * (0.55 + 0.45 * fx), 0.25, 1.0);
  p.maxParticles = isLockedMax ? preset.maxParticles : Math.max(36, Math.round(preset.maxParticles * (0.65 + 0.35 * fx)));
  p.hudUpdateIntervalMs = preset.hudUpdateIntervalMs;
  p.disableAutoScale = isLockedMax;

  if (state.particles.length > p.maxParticles) {
    state.particles.length = p.maxParticles;
  }

  return Math.abs(prevScale - quantizedScale) > 1e-4;
}

/**
 * Быстрый доступ к текущему бюджету рендера для горячих циклов отрисовки
 */
export function getActiveRenderProfile() {
  return state.renderProfile;
}

export function initStars() {
  state.stars = [];
  for (let i = 0; i < GAME_CONFIG.screen.starCount; i++) {
    state.stars.push({
      x: Math.random(),
      y: Math.random() * 0.45,
      r: 0.7 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2
    });
  }
}

export function getBestScoreStorageKey() {
  return `${GAME_CONFIG.storage.bestScoreKey}_${state.gameMode}_${state.difficulty}`;
}

/**
 * Раздельный ключ рекорда средней скорости круга по уровню сложности
 */
export function getBestLapStorageKey() {
  return `${GAME_CONFIG.storage.bestLapSpeedKey}_${state.difficulty}`;
}

export function loadSavedRecords() {
  try {
    const modeKey = getBestScoreStorageKey();
    const saved = localStorage.getItem(modeKey);
    state.bestScore = parseInt(saved || '0', 10) || 0;
  } catch (e) {
    state.bestScore = 0;
  }

  try {
    const lapKey = getBestLapStorageKey();
    const savedLapKmh = parseFloat(localStorage.getItem(lapKey) || '0');
    if (savedLapKmh > 0 && Number.isFinite(savedLapKmh)) {
      state.bestLapRecordKmh = savedLapKmh;
    } else {
      state.bestLapRecordKmh = null;
    }
  } catch (e) {
    state.bestLapRecordKmh = null;
  }
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(GAME_CONFIG.storage.settingsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.language === 'ru' || parsed.language === 'en') {
        state.settings.language = parsed.language;
      }
      if (typeof parsed.graphicsQuality === 'string') {
        if (VALID_QUALITY_SETTINGS[parsed.graphicsQuality]) {
          state.settings.graphicsQuality = parsed.graphicsQuality;
        } else if (parsed.graphicsQuality === 'auto') {
          // Мягкая миграция прежней настройки 'auto' на стартовый профиль устройства
          state.settings.graphicsQuality = detectDefaultQualityTier();
        }
      }
      if (typeof parsed.particlesEnabled === 'boolean') {
        state.settings.particlesEnabled = parsed.particlesEnabled;
      }
      if (parsed.lightStyle === 'hard' || parsed.lightStyle === 'soft') {
        state.settings.lightStyle = parsed.lightStyle;
      }
      if (parsed.roadSurface === 'dry' || parsed.roadSurface === 'wet') {
        state.settings.roadSurface = parsed.roadSurface;
      }
      if (typeof parsed.soundEnabled === 'boolean') {
        state.settings.soundEnabled = parsed.soundEnabled;
      }
      if (typeof parsed.showFps === 'boolean') {
        state.settings.showFps = parsed.showFps;
      }
    }
  } catch (e) {}

  syncRenderProfile();
}

export function saveSettings() {
  try {
    localStorage.setItem(GAME_CONFIG.storage.settingsKey, JSON.stringify(state.settings));
  } catch (e) {}
}

/**
 * Быстрая проверка активности режима мокрого неонового покрытия трассы
 */
export function isWetRoadActive() {
  return state.settings.roadSurface === 'wet';
}

/**
 * Сбрасывает состояние и таймеры микро-скейлера к полному качеству выбранного профиля
 */
export function resetFxQualityScaler() {
  state.fxQualityScale = 1.0;
  state.lowFpsDuration = 0;
  state.highFpsDuration = 0;
  syncRenderProfile();
}

export function isOncomingBonusActive() {
  if (state.gameMode !== 'oncoming') return false;
  if (state.playerX >= -0.06 || Math.abs(state.playerX) > OFF_ROAD_THRESHOLD_X) return false;

  // Порог бонуса масштабируется от текущего лимита скорости, чтобы на повреждённой машине в «Легко» бонус оставался доступен
  const currentMaxSpeed = MAX_SPEED * (getCurrentMaxAllowedKmh() / BASE_MAX_KMH);
  return currentMaxSpeed > 0 && state.speed > currentMaxSpeed * 0.45;
}

/**
 * Экранная X-координата закатного солнца, жёстко синхронизированная со звёздным небом (skyOffset * 0.5).
 * Движется строго монотонно в направлении параллакса без разворота на длинных дугах.
 */
export function getSunX() {
  const span = state.logicalWidth + SUN_HORIZON_MARGIN_PX * 2;
  const baseFrac = (state.logicalWidth * 0.42 + SUN_HORIZON_MARGIN_PX) / span;
  const frac = MathUtil.wrap(baseFrac - state.skyOffset * 0.5, 1);
  return -SUN_HORIZON_MARGIN_PX + frac * span;
}

export function getPlayerWorldZ() {
  if (state.trackLength <= 0) return 0;
  return MathUtil.wrap(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z, state.trackLength);
}

export function getCurrentMaxAllowedKmh() {
  if (state.gameMode === 'circuit') return BASE_MAX_KMH;
  return Math.max(
    MIN_ALLOWED_MAX_KMH,
    BASE_MAX_KMH - state.collisionCount * SPEED_PENALTY_PER_COLLISION_KMH
  );
}

export function showBanner(text, color = '#ffbe0b', duration = 2.0) {
  state.bannerText = text;
  state.bannerColor = color;
  state.bannerTimer = duration;
}

export function findSegment(z) {
  const len = state.segments.length;
  if (!len || !Number.isFinite(z)) return null;
  const idx = ((Math.floor(z / SEGMENT_LENGTH) % len) + len) % len;
  return state.segments[idx];
}

export function resetPlayerScreenAnchors() {
  Object.assign(state.playerScreenAnchors, createPlayerScreenAnchors(state.logicalWidth));
}

export function clearSkidMarks() {
  state.skidMarksList = [];
  state.prevSkidSample = null;
  for (let i = 0; i < state.segments.length; i++) {
    state.segments[i].skidMarks = [];
  }
  for (let i = 0; i < state.rivals.length; i++) {
    state.rivals[i].prevSkidSample = null;
  }
}

export function spawnParticles(
  x,
  y,
  count,
  color,
  vxSpread,
  vyBase,
  sizeRange,
  lifeRange,
  gravity = 260,
  expandRate = 0
) {
  if (!state.settings.particlesEnabled) return;
  const maxParticles = state.renderProfile ? state.renderProfile.maxParticles : 260;
  const available = maxParticles - state.particles.length;
  if (available <= 0) return;

  const spawnCount = Math.min(count, available);
  for (let i = 0; i < spawnCount; i++) {
    const life = lifeRange[0] + Math.random() * (lifeRange[1] - lifeRange[0]);
    state.particles.push({
      x: x + (Math.random() - 0.5) * 18,
      y: y + (Math.random() - 0.5) * 8,
      vx: (Math.random() - 0.5) * vxSpread,
      vy: -vyBase * (0.45 + Math.random() * 0.75),
      size: sizeRange[0] + Math.random() * (sizeRange[1] - sizeRange[0]),
      life: life,
      // maxLife равен фактическому времени жизни частицы, чтобы затухание прозрачности всегда шло от 1.0 до 0.0
      maxLife: life,
      color: color,
      gravity: gravity,
      expandRate: expandRate,
      isHood: false
    });
  }
}

export function resetRunState() {
  Object.assign(state, createInitialRunState());
  resetPlayerScreenAnchors();
  clearSkidMarks();
}