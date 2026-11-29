import {
  STATE,
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  ROAD_WIDTH,
  SEGMENT_LENGTH,
  CAMERA_HEIGHT,
  DRAW_DISTANCE,
  FOG_DENSITY,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  PLAYER_LEN_Z,
  PLAYER_WIDTH_NORM,
  HEADLIGHT_BEAM_DIST_Z,
  MAX_HARDCORE_COLLISIONS,
  WHEEL_TRACK_OFFSET,
  WHEEL_SKID_HALF_W,
  BASE_MAX_KMH,
  MAX_SPEED,
  OFF_ROAD_THRESHOLD_X,
  SYNTHWAVE_CONFIG
} from './config.js';
import { MathUtil } from './utils.js';
import { state, findSegment, getSunX, isWetRoadActive, SUN_HORIZON_MARGIN_PX } from './state.js';

// Базовое смещение опор арок от центра дороги (синхронизировано с хитбоксами в js/physics.js)
const ARCH_TOWER_OFFSET_NORM = 1.28;
// Коэффициент сохранения визуального размера придорожных спрайтов без искажения от динамического FOV
const SPRITE_SCALE_RATIO = 0.84;
// Внешняя граница асфальтовой обочины за краевой разметкой (синхронизирована с OFF_ROAD_THRESHOLD_X = 1.14)
const SHOULDER_OUTER_NORM = OFF_ROAD_THRESHOLD_X;

// Безопасные ближние плоскости отсечения по Z (устраняют взрыв масштаба и 1-кадровые полосы-артефакты)
export const MIN_SAMPLE_CAM_Z = 24;
export const MIN_GUARDRAIL_CAM_Z = 80;
export const MIN_SPRITE_CAM_Z = 120;
export const MIN_CAR_CAM_Z = 160;
const MIN_BUILDING_CAM_Z = 60;

// Идентификаторы предзапечённых текстур шлейфов на мокром асфальте и анаморфных лучей
export const WET_STREAK_TYPE = Object.freeze({
  RED: 0,
  CYAN: 1,
  PINK: 2,
  AMBER: 3,
  WHITE: 4
});

export const ANAMORPHIC_TYPE = Object.freeze({
  CYAN: 0,
  PINK: 1,
  AMBER: 2
});

// Размеры кэшируемых offscreen-тайлов фона и спрайтов освещения
const MOUNTAIN_TILE_W = 640;
const MOUNTAIN_TILE_H = 112;
const HIGHWAY_CITY_W = 300;
const HIGHWAY_CITY_H = 66;
const CIRCUIT_SKYLINE_W = 640;
const CIRCUIT_SKYLINE_FAR_H = 112;
const CIRCUIT_SKYLINE_NEAR_H = 132;
const CITY_FACADE_W = 96;
const CITY_FACADE_H = 192;
const SUN_RADIUS = 88;
const SUN_SPRITE_HALF = Math.ceil(SUN_RADIUS * 2.15);
const SUN_SPRITE_SIZE = SUN_SPRITE_HALF * 2;
const MOON_RADIUS = 30;
const MOON_SPRITE_HALF = Math.ceil(MOON_RADIUS * 2.6);
const MOON_SPRITE_SIZE = MOON_SPRITE_HALF * 2;
const SKY_LUT_H = 256;
const HALO_SPRITE_SIZE = 64;
const WET_STREAK_TEX_W = 32;
const WET_STREAK_TEX_H = 64;
const ANAMORPHIC_TEX_W = 128;
const ANAMORPHIC_TEX_H = 12;

// Параметры мип-кэша надписей для щитов и арок (устраняют дрожание шрифта и ступенчатые скачки размера)
const SIGN_TEXT_BASE_H = 96;
const SIGN_TEXT_BASE_FONT_PX = 68;
const SIGN_TEXT_FONT_RATIO = SIGN_TEXT_BASE_FONT_PX / SIGN_TEXT_BASE_H;

// Постоянные массивы разметки, колей и продольных линий неоновой сетки на обочине
const GROOVES_ONCOMING = Object.freeze([-0.66, -0.23, 0.23, 0.66]);
const GROOVES_CIRCUIT = Object.freeze([-0.45, 0.45]);
const GROOVES_ONEWAY = Object.freeze([-0.64, 0, 0.64]);
const LANES_ONCOMING = Object.freeze([-0.45, 0.45]);
const LANES_CIRCUIT = Object.freeze([0]);
const LANES_ONEWAY = Object.freeze([-0.33, 0.33]);
const WHEEL_SIDES = Object.freeze([-WHEEL_TRACK_OFFSET, WHEEL_TRACK_OFFSET]);
// Продольные линии неоновой сетки остаются на суше справа, чтобы не перекрывать океан слева
const GRID_LONG_OFFSETS = Object.freeze([1.62, 2.48, 3.75, 5.4]);
// Симметричные продольные линии тротуарной сетки в городском кольцевом режиме
const GRID_CITY_OFFSETS = Object.freeze([1.56, 2.15]);

// Профили 6 процедурных вариантов высоток для кольцевого Гран-при (1-й слой — 3D-блоки, 2-й слой — высокие спрайты)
const CITY_BUILDING_SPECS = Object.freeze([
  Object.freeze({ wMult: 1.08, hMult: 2.05, rows: 5, body: '#120829', side: '#090318', accent: '#00f0ff', winA: '#00f0ff', winB: '#90e0ef', spire: 0.28 }),
  Object.freeze({ wMult: 1.24, hMult: 1.70, rows: 4, body: '#170933', side: '#0b041f', accent: '#ff2a85', winA: '#ff66b2', winB: '#ffbe0b', spire: 0.00 }),
  Object.freeze({ wMult: 0.96, hMult: 2.45, rows: 6, body: '#100724', side: '#070214', accent: '#ffbe0b', winA: '#ffbe0b', winB: '#00f0ff', spire: 0.38 }),
  Object.freeze({ wMult: 1.32, hMult: 1.50, rows: 4, body: '#190b38', side: '#0c0420', accent: '#39ff14', winA: '#80f4ff', winB: '#ff5ca8', spire: 0.00 }),
  Object.freeze({ wMult: 1.04, hMult: 2.20, rows: 5, body: '#14082e', side: '#09031a', accent: '#ff2a85', winA: '#00e5ff', winB: '#ffbe0b', spire: 0.22 }),
  Object.freeze({ wMult: 1.18, hMult: 1.88, rows: 5, body: '#110829', side: '#080318', accent: '#00f0ff', winA: '#ffbe0b', winB: '#ff5ca8', spire: 0.16 })
]);

// Параметры прибрежной полосы, пляжа и океана слева:
// граница воды (2.66 ± 0.05) расположена левее предельного выезда игрока (2.35 + полуширина кузова ≈ 2.44)
const BEACH_START_NORM = 1.38;
const BEACH_WET_NORM = 2.45;
const OCEAN_SHORE_NORM = 2.66;
// Шаг 3D-гребней волн на ровном океане (кратен 2 * SEGMENT_LENGTH для бесшовного цикла на стыке круга)
const OCEAN_WAVE_STEP_Z = SEGMENT_LENGTH * 2;

// Сумеречная палитра сухого пляжа и плавные LUT-таблицы перехода «влажный берег -> прибрежный утёс» (смягчённый контраст без «дощатой» полосатости)
const BEACH_DRY_DARK = '#4b3242';
const BEACH_DRY_LIGHT = '#503646';

function buildColorLerpLut(c0, c1, steps) {
  const arr = new Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const r = Math.round(MathUtil.lerp(c0[0], c1[0], t));
    const g = Math.round(MathUtil.lerp(c0[1], c1[1], t));
    const b = Math.round(MathUtil.lerp(c0[2], c1[2], t));
    arr[i] = `rgb(${r},${g},${b})`;
  }
  return Object.freeze(arr);
}

const COAST_BLEND_STEPS = 16;
const COAST_UPPER_DARK_LUT = buildColorLerpLut([42, 25, 50], [43, 24, 56], COAST_BLEND_STEPS);
const COAST_UPPER_LIGHT_LUT = buildColorLerpLut([46, 28, 54], [48, 27, 61], COAST_BLEND_STEPS);
const COAST_LOWER_DARK_LUT = buildColorLerpLut([42, 25, 50], [25, 13, 42], COAST_BLEND_STEPS);
const COAST_LOWER_LIGHT_LUT = buildColorLerpLut([46, 28, 54], [28, 15, 47], COAST_BLEND_STEPS);

// Углы периферийных штрихов скорости (верхне-боковые и боковые сектора, оставляют центр дороги чистым)
const SPEED_LINE_ANGLES = Object.freeze([
  -2.92, -2.56, -2.18, -0.96, -0.58, -0.22, 0.16, 2.98
]);

// Предрасчитанная тригонометрия кроны пальм (убирает ~1400 вызовов sin/cos за кадр)
const PALM_BASE_ANGLES = [-2.6, -1.9, -1.2, -0.5, 0.2, 0.7];
const PALM_FRONDS = Object.freeze(
  PALM_BASE_ANGLES.map((ang, idx) => Object.freeze({
    cos: Math.cos(ang),
    sin: Math.sin(ang),
    shCos: Math.cos(ang + 0.14),
    shSin: Math.sin(ang + 0.14),
    color: idx % 2 === 0 ? '#00e6b8' : '#00b4e6'
  }))
);

// Неизменяемые пресеты радиальных градиентов световых ореолов (ключи WeakMap-кэша offscreen-спрайтов)
export const HALO_STOPS = Object.freeze({
  beaconStart: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 248, 200, 0.82)']),
    Object.freeze([0.35, 'rgba(255, 190, 11, 0.45)']),
    Object.freeze([1.0, 'rgba(255, 190, 11, 0.0)'])
  ]),
  beaconCheckpoint: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 220, 240, 0.82)']),
    Object.freeze([0.35, 'rgba(255, 42, 133, 0.48)']),
    Object.freeze([1.0, 'rgba(255, 42, 133, 0.0)'])
  ]),
  streetLamp: Object.freeze([
    Object.freeze([0.0, 'rgba(215, 252, 255, 0.72)']),
    Object.freeze([0.35, 'rgba(0, 240, 255, 0.34)']),
    Object.freeze([1.0, 'rgba(0, 240, 255, 0.0)'])
  ]),
  headlightPool: Object.freeze([
    Object.freeze([0.0, 'rgba(215, 250, 255, 0.20)']),
    Object.freeze([0.55, 'rgba(165, 238, 255, 0.08)']),
    Object.freeze([1.0, 'rgba(140, 225, 255, 0.0)'])
  ]),
  backfire: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 252, 225, 0.96)']),
    Object.freeze([0.28, 'rgba(255, 165, 20, 0.78)']),
    Object.freeze([0.62, 'rgba(255, 72, 0, 0.34)']),
    Object.freeze([1.0, 'rgba(255, 45, 0, 0.0)'])
  ]),
  flameSlipstream: Object.freeze([
    Object.freeze([0.0, 'rgba(235, 255, 230, 0.95)']),
    Object.freeze([0.30, 'rgba(57, 255, 20, 0.72)']),
    Object.freeze([0.65, 'rgba(20, 210, 45, 0.28)']),
    Object.freeze([1.0, 'rgba(0, 180, 40, 0.0)'])
  ]),
  flameNormal: Object.freeze([
    Object.freeze([0.0, 'rgba(235, 253, 255, 0.95)']),
    Object.freeze([0.30, 'rgba(0, 240, 255, 0.72)']),
    Object.freeze([0.65, 'rgba(0, 150, 255, 0.26)']),
    Object.freeze([1.0, 'rgba(0, 110, 255, 0.0)'])
  ]),
  oncomingHighBeam: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 255, 255, 0.95)']),
    Object.freeze([0.32, 'rgba(200, 250, 255, 0.62)']),
    Object.freeze([0.68, 'rgba(120, 235, 255, 0.22)']),
    Object.freeze([1.0, 'rgba(120, 235, 255, 0.0)'])
  ]),
  oncomingLowBeam: Object.freeze([
    Object.freeze([0.0, 'rgba(240, 252, 255, 0.72)']),
    Object.freeze([0.38, 'rgba(180, 242, 255, 0.34)']),
    Object.freeze([1.0, 'rgba(140, 225, 255, 0.0)'])
  ]),
  brakeLight: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 195, 210, 0.82)']),
    Object.freeze([0.34, 'rgba(255, 42, 95, 0.50)']),
    Object.freeze([1.0, 'rgba(255, 20, 75, 0.0)'])
  ]),
  reverseLight: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 255, 255, 0.90)']),
    Object.freeze([0.35, 'rgba(200, 245, 255, 0.48)']),
    Object.freeze([1.0, 'rgba(180, 240, 255, 0.0)'])
  ]),
  turnSignal: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 250, 215, 0.95)']),
    Object.freeze([0.26, 'rgba(255, 195, 20, 0.62)']),
    Object.freeze([0.58, 'rgba(255, 115, 0, 0.24)']),
    Object.freeze([1.0, 'rgba(255, 90, 0, 0.0)'])
  ])
});

// Предрасчитанные кэши строк цветов (0 строковых аллокаций в горячем цикле сегментов)
export const FOG_COLOR_CACHE = Object.freeze(
  Array.from({ length: 101 }, (_, i) => `rgba(26, 9, 52, ${(i / 100).toFixed(2)})`)
);
const SKID_COLOR_CACHE = Object.freeze(
  Array.from({ length: 101 }, (_, i) => `rgba(5, 3, 12, ${(i / 100).toFixed(2)})`)
);
const GROOVE_COLOR_CACHE = Object.freeze(
  Array.from({ length: 29 }, (_, i) => `rgba(6, 3, 16, ${(i / 100).toFixed(2)})`)
);
const WET_SUN_GLARE_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(255, 108, 146, ${(i / 215).toFixed(3)})`)
);
const WET_SUN_CORE_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(255, 212, 134, ${(i / 225).toFixed(3)})`)
);
const WET_SKY_SHEEN_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(225, 76, 175, ${(i / 110).toFixed(3)})`)
);
const WET_NIGHT_SHEEN_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(38, 124, 198, ${(i / 145).toFixed(3)})`)
);

// Предрасчитанные LUT-таблицы искрящихся бликов волн, ряби и пены прибоя (0 строковых аллокаций в кадре)
const OCEAN_GLINT_CORE_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 242, 186, ${(i * 0.056).toFixed(3)})`)
);
const OCEAN_GLINT_PINK_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 128, 194, ${(i * 0.042).toFixed(3)})`)
);
const OCEAN_RIPPLE_LUT = Object.freeze(
  Array.from({ length: 12 }, (_, i) => `rgba(56, 214, 255, ${(i * 0.022).toFixed(3)})`)
);
const OCEAN_FOAM_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(176, 248, 255, ${(i * 0.044).toFixed(3)})`)
);

// Слои мягкого конуса фар игрока (используют единый кэшированный градиент без ежекадровых аллокаций)
const SOFT_HEADLIGHT_LAYERS = Object.freeze([
  Object.freeze({ startMult: 1.55, spreadMult: 1.65, alpha: 0.22 }),
  Object.freeze({ startMult: 1.25, spreadMult: 1.28, alpha: 0.27 }),
  Object.freeze({ startMult: 0.96, spreadMult: 0.94, alpha: 0.32 }),
  Object.freeze({ startMult: 0.65, spreadMult: 0.56, alpha: 0.34 })
]);

// Offscreen-кэши слоёв фона, ровного океана, световых шлейфов и анаморфных лучей
let skyLutCanvas = null;
let nightSkyLutCanvas = null;
let sunSpriteCanvas = null;
let moonSpriteCanvas = null;
let mountainTileCanvas = null;
let highwayCityCanvas = null;
let circuitSkylineFarCanvas = null;
let circuitSkylineNearCanvas = null;
let cityBuildingFacades = null;
let oceanLutCanvas = null;
let oceanSunGlowCanvas = null;
let oceanHorizonMistCanvas = null;
let wetStreakSprites = null;
let anamorphicSprites = null;

// Кэш постоянного уровня моря для текущей трассы (чуть ниже минимальной высоты полотна)
let cachedSeaTrackRef = null;
let cachedSeaTrackLen = 0;
let cachedSeaLevelY = -140;

// Кэшированный градиент лучей фар
let cachedHeadlightGrad = null;
let cachedHeadlightNearKey = NaN;
let cachedHeadlightFarKey = NaN;

const haloWeakCache = new WeakMap();
const haloStringCache = new Map();
const signLabelCache = new Map();

// Типизированные плоские пакетные буферы спецэффектов (0 аллокаций и 1 смена compositeOp за кадр)
const MAX_WET_STREAKS = 128;
const WET_STREAK_STRIDE = 7;
const _wetStreakBuf = new Float32Array(MAX_WET_STREAKS * WET_STREAK_STRIDE);
let _wetStreakCount = 0;

const MAX_ANAMORPHIC_FLARES = 64;
const ANAMORPHIC_STRIDE = 6;
const _anamorphicBuf = new Float32Array(MAX_ANAMORPHIC_FLARES * ANAMORPHIC_STRIDE);
let _anamorphicCount = 0;

// Переиспользуемые scratch-буферы для устранения аллокаций в расчёте света фар, берега и геометрии арок
const HEADLIGHT_STEPS = 20;
const _hlSliceDz = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceScale = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceY = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlLeftX = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlRightX = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlFrontSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _hlStepSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _bldgNearSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _carReflSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _coastBounds = {
  minX: -48,
  maxY: 0,
  wetX1: 0,
  wetX2: 0,
  shoreX1: 0,
  shoreX2: 0,
  seaY1: 0,
  seaY2: 0
};

const _archLayout = {
  archH: 0,
  towerW: 0,
  sideDepthW: 0,
  bannerH: 0,
  topY: 0,
  bannerBottomY: 0,
  leftTowerCenterX: 0,
  rightTowerCenterX: 0,
  leftOuterX: 0,
  leftInnerX: 0,
  rightInnerX: 0,
  rightOuterX: 0,
  accentColor: '',
  secondaryColor: '',
  darkFrameColor: '#120326',
  sideShadeColor: '#080114',
  lineW: 1.2
};

/**
 * Сброс пакетных очередей спецэффектов в начале каждого кадра (вызывается из renderer.js)
 */
export function resetSynthwaveFxBatches() {
  _wetStreakCount = 0;
  _anamorphicCount = 0;
}

/**
 * Создаёт один предзапечённый вертикальный спрайт отражения огня на мокром асфальте (32 × 64 px)
 */
function buildWetStreakTexture(coreRgb, glowRgb) {
  const c = document.createElement('canvas');
  c.width = WET_STREAK_TEX_W;
  c.height = WET_STREAK_TEX_H;
  const g = c.getContext('2d');
  if (!g) return c;

  const cx = WET_STREAK_TEX_W * 0.5;
  const vGrad = g.createLinearGradient(0, 0, 0, WET_STREAK_TEX_H);
  vGrad.addColorStop(0.00, `rgba(${coreRgb}, 0.00)`);
  vGrad.addColorStop(0.10, `rgba(${coreRgb}, 0.86)`);
  vGrad.addColorStop(0.30, `rgba(${glowRgb}, 0.52)`);
  vGrad.addColorStop(0.66, `rgba(${glowRgb}, 0.20)`);
  vGrad.addColorStop(1.00, `rgba(${glowRgb}, 0.00)`);
  g.fillStyle = vGrad;
  g.fillRect(0, 0, WET_STREAK_TEX_W, WET_STREAK_TEX_H);

  // Мягкое горизонтальное скругление краёв мазка (destination-in) для естественного рассеивания на воде
  g.globalCompositeOperation = 'destination-in';
  const hGrad = g.createLinearGradient(0, 0, WET_STREAK_TEX_W, 0);
  hGrad.addColorStop(0.00, 'rgba(0,0,0,0)');
  hGrad.addColorStop(0.24, 'rgba(0,0,0,0.62)');
  hGrad.addColorStop(0.50, 'rgba(0,0,0,1)');
  hGrad.addColorStop(0.76, 'rgba(0,0,0,0.62)');
  hGrad.addColorStop(1.00, 'rgba(0,0,0,0)');
  g.fillStyle = hGrad;
  g.fillRect(0, 0, WET_STREAK_TEX_W, WET_STREAK_TEX_H);

  // Деликатная зернистость мокрого асфальта (горизонтальные микро-перепады)
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = 'rgba(0,0,0,0.14)';
  for (let y = 5; y < WET_STREAK_TEX_H; y += 6) {
    g.fillRect(0, y, WET_STREAK_TEX_W, 1.4);
  }

  // Мягкое эллиптическое световое ядро без резкой прямоугольной кромки
  g.globalCompositeOperation = 'source-over';
  const coreGrad = g.createRadialGradient(cx, 10, 1, cx, 11, 8.5);
  coreGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.34)');
  coreGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  g.fillStyle = coreGrad;
  g.beginPath();
  g.ellipse(cx, 11, 5.5, 9.5, 0, 0, Math.PI * 2);
  g.fill();
  return c;
}

/**
 * Создаёт один предзапечённый спрайт горизонтальной анаморфной иглы света 80-х (128 × 12 px)
 */
function buildAnamorphicTexture(midRgb, tailRgb) {
  const c = document.createElement('canvas');
  c.width = ANAMORPHIC_TEX_W;
  c.height = ANAMORPHIC_TEX_H;
  const g = c.getContext('2d');
  if (!g) return c;

  const cy = ANAMORPHIC_TEX_H * 0.5;
  const hGrad = g.createLinearGradient(0, 0, ANAMORPHIC_TEX_W, 0);
  hGrad.addColorStop(0.00, `rgba(${tailRgb}, 0.0)`);
  hGrad.addColorStop(0.24, `rgba(${tailRgb}, 0.22)`);
  hGrad.addColorStop(0.43, `rgba(${midRgb}, 0.68)`);
  hGrad.addColorStop(0.50, 'rgba(255, 255, 255, 0.94)');
  hGrad.addColorStop(0.57, `rgba(${midRgb}, 0.68)`);
  hGrad.addColorStop(0.76, `rgba(${tailRgb}, 0.22)`);
  hGrad.addColorStop(1.00, `rgba(${tailRgb}, 0.0)`);

  g.fillStyle = hGrad;
  g.beginPath();
  g.moveTo(0, cy);
  g.quadraticCurveTo(ANAMORPHIC_TEX_W * 0.5, 1.0, ANAMORPHIC_TEX_W, cy);
  g.quadraticCurveTo(ANAMORPHIC_TEX_W * 0.5, ANAMORPHIC_TEX_H - 1.0, 0, cy);
  g.closePath();
  g.fill();

  return c;
}

/**
 * Гарантирует однократное запекание текстур мокрых шлейфов и анаморфных лучей
 */
function ensureSynthwaveFxCaches() {
  if (!wetStreakSprites) {
    try {
      wetStreakSprites = [
        buildWetStreakTexture('255, 110, 140', '255, 34, 92'),   // RED
        buildWetStreakTexture('210, 252, 255', '0, 224, 255'),   // CYAN
        buildWetStreakTexture('255, 160, 220', '255, 42, 133'),  // PINK
        buildWetStreakTexture('255, 240, 175', '255, 182, 18'),  // AMBER
        buildWetStreakTexture('255, 255, 255', '196, 238, 255')  // WHITE
      ];
    } catch (e) {
      wetStreakSprites = null;
    }
  }
  if (!anamorphicSprites) {
    try {
      anamorphicSprites = [
        buildAnamorphicTexture('120, 245, 255', '0, 180, 255'),  // CYAN
        buildAnamorphicTexture('255, 130, 200', '255, 30, 125'), // PINK
        buildAnamorphicTexture('255, 228, 130', '255, 138, 0')   // AMBER
      ];
    } catch (e) {
      anamorphicSprites = null;
    }
  }
}

/**
 * Добавляет вертикальный световой шлейф мокрого асфальта в плоский пакетный буфер
 */
export function queueWetStreak(type, x, y, w, h, alpha, clipY = LOGICAL_HEIGHT + 24) {
  if (_wetStreakCount >= MAX_WET_STREAKS || alpha <= 0.01 || w <= 0.5 || h <= 0.5) return;
  const idx = _wetStreakCount * WET_STREAK_STRIDE;
  _wetStreakBuf[idx] = type;
  _wetStreakBuf[idx + 1] = x;
  _wetStreakBuf[idx + 2] = y;
  _wetStreakBuf[idx + 3] = w;
  _wetStreakBuf[idx + 4] = h;
  _wetStreakBuf[idx + 5] = alpha;
  _wetStreakBuf[idx + 6] = clipY;
  _wetStreakCount++;
}

/**
 * Отрисовка всех накопленных шлейфов на мокром асфальте за один пакетный проход
 */
export function flushWetStreaks(ctx) {
  if (_wetStreakCount === 0) return;
  ensureSynthwaveFxCaches();
  if (!wetStreakSprites) {
    _wetStreakCount = 0;
    return;
  }

  const isSoftLight = state.settings.lightStyle === 'soft';
  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;

  if (isSoftLight) {
    ctx.globalCompositeOperation = 'screen';
  }

  for (let i = 0; i < _wetStreakCount; i++) {
    const idx = i * WET_STREAK_STRIDE;
    const tex = wetStreakSprites[_wetStreakBuf[idx] | 0];
    if (!tex) continue;

    const x = _wetStreakBuf[idx + 1];
    const y = _wetStreakBuf[idx + 2];
    const w = _wetStreakBuf[idx + 3];
    const h = _wetStreakBuf[idx + 4];
    const alpha = _wetStreakBuf[idx + 5];
    const clipY = _wetStreakBuf[idx + 6];

    const maxH = clipY - y;
    if (maxH <= 1) continue;

    const drawH = maxH < h ? maxH : h;
    ctx.globalAlpha = prevAlpha * (isSoftLight ? alpha : alpha * 0.85);
    if (drawH < h) {
      const srcH = Math.max(1, (drawH / h) * WET_STREAK_TEX_H);
      ctx.drawImage(tex, 0, 0, WET_STREAK_TEX_W, srcH, x - w * 0.5, y, w, drawH);
    } else {
      ctx.drawImage(tex, x - w * 0.5, y, w, h);
    }
  }

  ctx.globalAlpha = prevAlpha;
  if (isSoftLight) {
    ctx.globalCompositeOperation = prevComp;
  }
  _wetStreakCount = 0;
}

/**
 * Немедленная отрисовка горизонтальной анаморфной иглы света строго на 3D-глубине источника
 * (ближние автомобили, арки и 3D-дома честно перекрывают лучи от более дальних огней).
 */
export function drawAnamorphicFlareImmediate(ctx, type, cx, cy, w, h, alpha) {
  if (alpha <= 0.01 || w <= 2 || h <= 0.5) return;
  ensureSynthwaveFxCaches();
  if (!anamorphicSprites) return;
  const tex = anamorphicSprites[type | 0];
  if (!tex) return;

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = prevAlpha * alpha;
  ctx.drawImage(tex, cx - w * 0.5, cy - h * 0.5, w, h);
  ctx.globalAlpha = prevAlpha;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
}

/**
 * Добавляет горизонтальный анаморфный блик оптики 80-х в плоский пакетный буфер
 */
export function queueAnamorphicFlare(type, cx, cy, w, h, alpha) {
  if (_anamorphicCount >= MAX_ANAMORPHIC_FLARES || alpha <= 0.01 || w <= 2 || h <= 0.5) return;
  const idx = _anamorphicCount * ANAMORPHIC_STRIDE;
  _anamorphicBuf[idx] = type;
  _anamorphicBuf[idx + 1] = cx;
  _anamorphicBuf[idx + 2] = cy;
  _anamorphicBuf[idx + 3] = w;
  _anamorphicBuf[idx + 4] = h;
  _anamorphicBuf[idx + 5] = alpha;
  _anamorphicCount++;
}

/**
 * Отрисовка всех накопленных анаморфных лучей за единственный пакетный проход
 */
export function flushAnamorphicFlares(ctx) {
  if (_anamorphicCount === 0) return;
  ensureSynthwaveFxCaches();
  if (!anamorphicSprites) {
    _anamorphicCount = 0;
    return;
  }

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  ctx.globalCompositeOperation = 'screen';

  for (let i = 0; i < _anamorphicCount; i++) {
    const idx = i * ANAMORPHIC_STRIDE;
    const tex = anamorphicSprites[_anamorphicBuf[idx] | 0];
    if (!tex) continue;

    const cx = _anamorphicBuf[idx + 1];
    const cy = _anamorphicBuf[idx + 2];
    const w = _anamorphicBuf[idx + 3];
    const h = _anamorphicBuf[idx + 4];
    const alpha = _anamorphicBuf[idx + 5];

    ctx.globalAlpha = prevAlpha * alpha;
    ctx.drawImage(tex, cx - w * 0.5, cy - h * 0.5, w, h);
  }

  ctx.globalAlpha = prevAlpha;
  ctx.globalCompositeOperation = prevComp;
  _anamorphicCount = 0;
}

/**
 * Однократная генерация offscreen-текстур неба, ретро-солнца со сквозными прорезями,
 * двухплановых горных хребтов, бесшовной панорамы далёкого города, городского кольца,
 * синхронизированных по этажности фасадов 3D-домов и ровного ночного океана.
 */
function ensureBackgroundCaches() {
  if (
    skyLutCanvas &&
    nightSkyLutCanvas &&
    sunSpriteCanvas &&
    moonSpriteCanvas &&
    mountainTileCanvas &&
    highwayCityCanvas &&
    circuitSkylineFarCanvas &&
    circuitSkylineNearCanvas &&
    cityBuildingFacades &&
    oceanLutCanvas &&
    oceanSunGlowCanvas &&
    oceanHorizonMistCanvas
  ) {
    return;
  }

  try {
    // 1. Закатное небо (для прибрежного шоссе)
    if (!skyLutCanvas) {
      const sc = document.createElement('canvas');
      sc.width = 2;
      sc.height = SKY_LUT_H;
      const sctx = sc.getContext('2d');
      if (sctx) {
        const skyGrad = sctx.createLinearGradient(0, 0, 0, SKY_LUT_H);
        skyGrad.addColorStop(0.00, '#060114');
        skyGrad.addColorStop(0.38, '#1a063d');
        skyGrad.addColorStop(0.72, '#621164');
        skyGrad.addColorStop(0.92, '#d82b78');
        skyGrad.addColorStop(1.00, '#ff4785');
        sctx.fillStyle = skyGrad;
        sctx.fillRect(0, 0, 2, SKY_LUT_H);
      }
      skyLutCanvas = sc;
    }

    // 1б. Глубокое ночное небо с холодным заревом мегаполиса у горизонта (для кольцевого Гран-при)
    if (!nightSkyLutCanvas) {
      const nsc = document.createElement('canvas');
      nsc.width = 2;
      nsc.height = SKY_LUT_H;
      const nsctx = nsc.getContext('2d');
      if (nsctx) {
        const nightGrad = nsctx.createLinearGradient(0, 0, 0, SKY_LUT_H);
        nightGrad.addColorStop(0.00, '#02010a');
        nightGrad.addColorStop(0.42, '#07041c');
        nightGrad.addColorStop(0.74, '#110930');
        nightGrad.addColorStop(0.92, '#1c0f44');
        nightGrad.addColorStop(1.00, '#281658');
        nsctx.fillStyle = nightGrad;
        nsctx.fillRect(0, 0, 2, SKY_LUT_H);
      }
      nightSkyLutCanvas = nsc;
    }

    // 2. Ретро-солнце со сквозными прозрачными прорезями (destination-out: сквозь диск видно небо и звёзды)
    if (!sunSpriteCanvas) {
      const sunC = document.createElement('canvas');
      sunC.width = SUN_SPRITE_SIZE;
      sunC.height = SUN_SPRITE_SIZE;
      const uctx = sunC.getContext('2d');
      if (uctx) {
        const cx = SUN_SPRITE_HALF;
        const cy = SUN_SPRITE_HALF;
        const sunR = SUN_RADIUS;

        const glowGrad = uctx.createRadialGradient(cx, cy, sunR * 0.42, cx, cy, sunR * 2.1);
        glowGrad.addColorStop(0.0, 'rgba(255, 190, 11, 0.44)');
        glowGrad.addColorStop(0.5, 'rgba(255, 42, 133, 0.22)');
        glowGrad.addColorStop(1.0, 'rgba(255, 42, 133, 0)');
        uctx.fillStyle = glowGrad;
        uctx.beginPath();
        uctx.arc(cx, cy, sunR * 2.1, 0, Math.PI * 2);
        uctx.fill();

        const discC = document.createElement('canvas');
        discC.width = sunR * 2 + 4;
        discC.height = sunR * 2 + 4;
        const dctx = discC.getContext('2d');
        if (dctx) {
          const dcx = sunR + 2;
          const dcy = sunR + 2;

          dctx.save();
          dctx.beginPath();
          dctx.arc(dcx, dcy, sunR, 0, Math.PI * 2);
          dctx.clip();

          const sunGrad = dctx.createLinearGradient(0, dcy - sunR, 0, dcy + sunR);
          sunGrad.addColorStop(0.00, '#fff6bd');
          sunGrad.addColorStop(0.42, '#ffbe0b');
          sunGrad.addColorStop(0.78, '#ff4d6d');
          sunGrad.addColorStop(1.00, '#ff1e7a');
          dctx.fillStyle = sunGrad;
          dctx.fillRect(dcx - sunR, dcy - sunR, sunR * 2, sunR * 2);

          // Прозрачные сквозные прорези вместо глухих фиолетовых полос
          dctx.globalCompositeOperation = 'destination-out';
          dctx.fillStyle = '#000000';
          for (let stripe = 0; stripe < 6; stripe++) {
            const sy = dcy + 10 + stripe * 13;
            const sh = 1.9 + stripe * 1.25;
            dctx.fillRect(dcx - sunR - 2, sy, sunR * 2 + 4, sh);
          }
          dctx.restore();

          uctx.drawImage(discC, cx - dcx, cy - dcy);
        }
      }
      sunSpriteCanvas = sunC;
    }

    // 2б. Холодная ночная луна с мягким серебристо-циановым ореолом (для ночного города в кольцевой гонке)
    if (!moonSpriteCanvas) {
      const moonC = document.createElement('canvas');
      moonC.width = MOON_SPRITE_SIZE;
      moonC.height = MOON_SPRITE_SIZE;
      const mctx = moonC.getContext('2d');
      if (mctx) {
        const cx = MOON_SPRITE_HALF;
        const cy = MOON_SPRITE_HALF;
        const r = MOON_RADIUS;

        const halo = mctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r * 2.5);
        halo.addColorStop(0.0, 'rgba(182, 232, 255, 0.28)');
        halo.addColorStop(0.45, 'rgba(98, 152, 255, 0.11)');
        halo.addColorStop(1.0, 'rgba(40, 72, 160, 0.0)');
        mctx.fillStyle = halo;
        mctx.beginPath();
        mctx.arc(cx, cy, r * 2.5, 0, Math.PI * 2);
        mctx.fill();

        mctx.save();
        mctx.beginPath();
        mctx.arc(cx, cy, r, 0, Math.PI * 2);
        mctx.clip();

        const discGrad = mctx.createRadialGradient(cx - r * 0.25, cy - r * 0.25, r * 0.15, cx, cy, r);
        discGrad.addColorStop(0.0, '#f5fbff');
        discGrad.addColorStop(0.62, '#d4e9ff');
        discGrad.addColorStop(1.0, '#8fb8df');
        mctx.fillStyle = discGrad;
        mctx.fillRect(cx - r, cy - r, r * 2, r * 2);

        // Деликатные лунные моря для читаемого ночного силуэта
        mctx.fillStyle = 'rgba(72, 108, 156, 0.22)';
        mctx.beginPath();
        mctx.arc(cx - r * 0.26, cy - r * 0.14, r * 0.30, 0, Math.PI * 2);
        mctx.arc(cx + r * 0.24, cy + r * 0.20, r * 0.24, 0, Math.PI * 2);
        mctx.arc(cx + r * 0.12, cy - r * 0.36, r * 0.16, 0, Math.PI * 2);
        mctx.fill();
        mctx.restore();
      }
      moonSpriteCanvas = moonC;
    }

    // 3. Двухплановые асимметричные горные хребты (640 × 112 px, бесшовный тайл, без «пирамид»)
    if (!mountainTileCanvas) {
      const mc = document.createElement('canvas');
      mc.width = MOUNTAIN_TILE_W;
      mc.height = MOUNTAIN_TILE_H;
      const mctx = mc.getContext('2d');
      if (mctx) {
        const baseY = MOUNTAIN_TILE_H;

        // Дальний мягкий горный хребет
        const backPts = [
          [0, 34], [38, 42], [78, 28], [116, 48], [164, 62], [202, 54],
          [242, 74], [286, 58], [326, 36], [372, 52], [418, 82], [456, 66],
          [496, 72], [540, 44], [588, 56], [640, 34]
        ];
        mctx.fillStyle = '#180538';
        mctx.beginPath();
        mctx.moveTo(0, baseY);
        for (let i = 0; i < backPts.length; i++) {
          mctx.lineTo(backPts[i][0], baseY - backPts[i][1]);
        }
        mctx.lineTo(MOUNTAIN_TILE_W, baseY);
        mctx.closePath();
        mctx.fill();

        mctx.strokeStyle = 'rgba(255, 74, 158, 0.22)';
        mctx.lineWidth = 1.1;
        mctx.beginPath();
        for (let i = 0; i < backPts.length; i++) {
          if (i === 0) mctx.moveTo(backPts[i][0], baseY - backPts[i][1]);
          else mctx.lineTo(backPts[i][0], baseY - backPts[i][1]);
        }
        mctx.stroke();

        // Передний рельефный хребет с гранями склонов и естественной асимметрией
        const frontRidge = [
          [0, 22], [26, 30], [52, 24], [84, 52], [108, 66], [134, 46],
          [156, 54], [186, 26], [220, 38], [260, 18], [298, 44], [334, 88],
          [362, 68], [386, 76], [420, 40], [454, 48], [486, 22], [526, 58],
          [556, 42], [584, 62], [612, 32], [640, 22]
        ];

        mctx.fillStyle = '#0f0326';
        mctx.beginPath();
        mctx.moveTo(0, baseY);
        for (let i = 0; i < frontRidge.length; i++) {
          mctx.lineTo(frontRidge[i][0], baseY - frontRidge[i][1]);
        }
        mctx.lineTo(MOUNTAIN_TILE_W, baseY);
        mctx.closePath();
        mctx.fill();

        // Освещённые закатом и теневые грани от вершин хребта
        const facets = [
          { px: 108, py: 66, lx: 52, ly: 24, rx: 148, ry: 34, mx: 118 },
          { px: 334, py: 88, lx: 260, ly: 18, rx: 404, ry: 28, mx: 348 },
          { px: 386, py: 76, lx: 356, ly: 54, rx: 432, ry: 24, mx: 396 },
          { px: 526, py: 58, lx: 486, ly: 22, rx: 562, ry: 30, mx: 534 },
          { px: 584, py: 62, lx: 556, ly: 42, rx: 622, ry: 20, mx: 594 }
        ];

        for (let f = 0; f < facets.length; f++) {
          const fc = facets[f];
          const topY = baseY - fc.py;
          // Левый склон, ловящий розовато-фиолетовый свет заката
          mctx.fillStyle = 'rgba(72, 20, 118, 0.42)';
          mctx.beginPath();
          mctx.moveTo(fc.px, topY);
          mctx.lineTo(fc.lx, baseY - fc.ly);
          mctx.lineTo(fc.mx, baseY);
          mctx.closePath();
          mctx.fill();

          // Внутреннее ребро излома скалы
          mctx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
          mctx.lineWidth = 1;
          mctx.beginPath();
          mctx.moveTo(fc.px, topY);
          mctx.lineTo(fc.mx, baseY);
          mctx.stroke();
        }

        // Тонкий неоново-циановый гребень переднего хребта
        mctx.strokeStyle = 'rgba(0, 240, 255, 0.32)';
        mctx.lineWidth = 1.2;
        mctx.beginPath();
        for (let i = 0; i < frontRidge.length; i++) {
          if (i === 0) mctx.moveTo(frontRidge[i][0], baseY - frontRidge[i][1]);
          else mctx.lineTo(frontRidge[i][0], baseY - frontRidge[i][1]);
        }
        mctx.stroke();
      }
      mountainTileCanvas = mc;
    }

    // 4. Один далёкий прибрежный мегаполис на горизонте (300 × 66 px) с плавным угловым параллаксом
    if (!highwayCityCanvas) {
      const cc = document.createElement('canvas');
      cc.width = HIGHWAY_CITY_W;
      cc.height = HIGHWAY_CITY_H;
      const cctx = cc.getContext('2d');
      if (cctx) {
        const baseY = HIGHWAY_CITY_H;
        const cx = HIGHWAY_CITY_W * 0.5;

        const cityGlow = cctx.createRadialGradient(cx, baseY - 2, 12, cx, baseY - 4, HIGHWAY_CITY_W * 0.46);
        cityGlow.addColorStop(0.0, 'rgba(255, 42, 133, 0.26)');
        cityGlow.addColorStop(0.55, 'rgba(0, 210, 255, 0.12)');
        cityGlow.addColorStop(1.0, 'rgba(13, 3, 34, 0)');
        cctx.fillStyle = cityGlow;
        cctx.fillRect(0, 0, HIGHWAY_CITY_W, HIGHWAY_CITY_H);

        const backTowers = [
          { x: 40, w: 14, h: 14 }, { x: 58, w: 16, h: 22 }, { x: 78, w: 18, h: 32 },
          { x: 100, w: 20, h: 42 }, { x: 124, w: 18, h: 36 }, { x: 146, w: 20, h: 46 },
          { x: 170, w: 18, h: 38 }, { x: 192, w: 18, h: 28 }, { x: 214, w: 16, h: 20 },
          { x: 234, w: 14, h: 13 }
        ];
        cctx.fillStyle = '#18083b';
        for (let i = 0; i < backTowers.length; i++) {
          const b = backTowers[i];
          cctx.fillRect(b.x, baseY - b.h, b.w, b.h);
        }

        const frontTowers = [
          { x: 28, w: 12, h: 10 }, { x: 44, w: 14, h: 17 }, { x: 62, w: 16, h: 26 },
          { x: 82, w: 18, h: 38, spire: 6 }, { x: 104, w: 16, h: 30 },
          { x: 124, w: 20, h: 48, spire: 10 }, { x: 148, w: 16, h: 34 },
          { x: 168, w: 18, h: 42, spire: 8 }, { x: 190, w: 16, h: 28 },
          { x: 210, w: 14, h: 20 }, { x: 228, w: 14, h: 14 }, { x: 246, w: 12, h: 9 }
        ];

        for (let i = 0; i < frontTowers.length; i++) {
          const b = frontTowers[i];
          const by = baseY - b.h;
          cctx.fillStyle = '#0d0424';
          cctx.fillRect(b.x, by, b.w, b.h);

          if (b.h >= 24) {
            cctx.fillStyle = i % 2 === 0 ? 'rgba(0, 240, 255, 0.42)' : 'rgba(255, 42, 133, 0.42)';
            cctx.fillRect(b.x, by, b.w, 1);
          }

          if (b.spire) {
            const sx = b.x + b.w * 0.5;
            cctx.fillStyle = '#25104d';
            cctx.fillRect(sx - 0.5, by - b.spire, 1, b.spire);
            cctx.fillStyle = 'rgba(255, 42, 133, 0.84)';
            cctx.fillRect(sx - 1, by - b.spire - 1, 2, 2);
          }

          cctx.fillStyle = (i % 3 === 0)
            ? 'rgba(0, 240, 255, 0.46)'
            : ((i % 3 === 1) ? 'rgba(255, 190, 11, 0.42)' : 'rgba(255, 92, 168, 0.40)');
          let row = 0;
          for (let wy = by + 3; wy < baseY - 5; wy += 4, row++) {
            let col = 0;
            for (let wx = b.x + 2; wx < b.x + b.w - 3; wx += 4, col++) {
              if ((row + col + i) % 3 !== 0) {
                cctx.fillRect(wx, wy, 1.6, 1.8);
              }
            }
          }
        }

        // Мягкое слияние основания дальних зданий с сумеречной дымкой горизонта
        const baseMist = cctx.createLinearGradient(0, baseY - 14, 0, baseY);
        baseMist.addColorStop(0.0, 'rgba(26, 9, 52, 0)');
        baseMist.addColorStop(1.0, 'rgba(26, 9, 52, 0.72)');
        cctx.fillStyle = baseMist;
        cctx.fillRect(0, baseY - 14, HIGHWAY_CITY_W, 14);
      }
      highwayCityCanvas = cc;
    }

    // 5. Гладкий вертикальный градиент плоского ночного океана (от линии горизонта вниз)
    if (!oceanLutCanvas) {
      const oc = document.createElement('canvas');
      oc.width = 2;
      oc.height = SKY_LUT_H;
      const octx = oc.getContext('2d');
      if (octx) {
        const seaGrad = octx.createLinearGradient(0, 0, 0, SKY_LUT_H);
        seaGrad.addColorStop(0.00, '#2a124c');
        seaGrad.addColorStop(0.10, '#181044');
        seaGrad.addColorStop(0.32, '#0d143d');
        seaGrad.addColorStop(0.68, '#070e2e');
        seaGrad.addColorStop(1.00, '#04081c');
        octx.fillStyle = seaGrad;
        octx.fillRect(0, 0, 2, SKY_LUT_H);
      }
      oceanLutCanvas = oc;
    }

    // 5б. Мягкая сумеречная дымка у самой линии горизонта океана (сглаживает стык неба и воды)
    if (!oceanHorizonMistCanvas) {
      const hm = document.createElement('canvas');
      hm.width = 2;
      hm.height = 32;
      const hctx = hm.getContext('2d');
      if (hctx) {
        const mistGrad = hctx.createLinearGradient(0, 0, 0, 32);
        mistGrad.addColorStop(0.00, 'rgba(42, 14, 72, 0.88)');
        mistGrad.addColorStop(0.35, 'rgba(32, 12, 60, 0.45)');
        mistGrad.addColorStop(1.00, 'rgba(26, 9, 52, 0.00)');
        hctx.fillStyle = mistGrad;
        hctx.fillRect(0, 0, 2, 32);
      }
      oceanHorizonMistCanvas = hm;
    }

    // 6. Запечённый перспективный конус розово-золотого солнечного отсвета на плоской воде (256 × 128 px)
    if (!oceanSunGlowCanvas) {
      const gc = document.createElement('canvas');
      gc.width = 256;
      gc.height = 128;
      const gctx = gc.getContext('2d');
      if (gctx) {
        const cx = 128;
        for (let y = 0; y < 128; y++) {
          const t = y / 127;
          // Конус мягко расширяется от горизонта (t=0) к зрителю (t=1)
          const halfPink = MathUtil.lerp(42, 126, Math.pow(t, 0.72));
          const halfGold = MathUtil.lerp(20, 82, Math.pow(t, 0.78));
          const fadeY = (t < 0.04 ? t / 0.04 : 1) * (1 - t * 0.34);

          const pGrad = gctx.createLinearGradient(cx - halfPink, 0, cx + halfPink, 0);
          pGrad.addColorStop(0.00, 'rgba(255, 58, 148, 0)');
          pGrad.addColorStop(0.32, `rgba(255, 58, 148, ${(0.18 * fadeY).toFixed(3)})`);
          pGrad.addColorStop(0.50, `rgba(255, 76, 152, ${(0.28 * fadeY).toFixed(3)})`);
          pGrad.addColorStop(0.68, `rgba(255, 58, 148, ${(0.18 * fadeY).toFixed(3)})`);
          pGrad.addColorStop(1.00, 'rgba(255, 58, 148, 0)');
          gctx.fillStyle = pGrad;
          gctx.fillRect(cx - halfPink, y, halfPink * 2, 1);

          const gGrad = gctx.createLinearGradient(cx - halfGold, 0, cx + halfGold, 0);
          gGrad.addColorStop(0.00, 'rgba(255, 186, 72, 0)');
          gGrad.addColorStop(0.34, `rgba(255, 186, 72, ${(0.16 * fadeY).toFixed(3)})`);
          gGrad.addColorStop(0.50, `rgba(255, 224, 128, ${(0.30 * fadeY).toFixed(3)})`);
          gGrad.addColorStop(0.66, `rgba(255, 186, 72, ${(0.16 * fadeY).toFixed(3)})`);
          gGrad.addColorStop(1.00, 'rgba(255, 186, 72, 0)');
          gctx.fillStyle = gGrad;
          gctx.fillRect(cx - halfGold, y, halfGold * 2, 1);
        }
      }
      oceanSunGlowCanvas = gc;
    }

    // 7. Дальний круговой горизонт мегаполиса для кольцевого режима (640 × 112 px, бесшовный тайл)
    if (!circuitSkylineFarCanvas) {
      const fc = document.createElement('canvas');
      fc.width = CIRCUIT_SKYLINE_W;
      fc.height = CIRCUIT_SKYLINE_FAR_H;
      const fctx = fc.getContext('2d');
      if (fctx) {
        const baseY = CIRCUIT_SKYLINE_FAR_H;
        const glow = fctx.createLinearGradient(0, baseY - 76, 0, baseY);
        glow.addColorStop(0.0, 'rgba(255, 42, 133, 0)');
        glow.addColorStop(0.65, 'rgba(255, 42, 133, 0.16)');
        glow.addColorStop(1.0, 'rgba(0, 210, 255, 0.24)');
        fctx.fillStyle = glow;
        fctx.fillRect(0, baseY - 76, CIRCUIT_SKYLINE_W, 76);

        const farBuildings = [
          { x: 0, w: 32, h: 48 }, { x: 34, w: 26, h: 72 }, { x: 62, w: 38, h: 56 },
          { x: 102, w: 28, h: 88, spire: 12 }, { x: 132, w: 36, h: 64 }, { x: 170, w: 30, h: 46 },
          { x: 204, w: 40, h: 78 }, { x: 246, w: 26, h: 94, spire: 14 }, { x: 276, w: 34, h: 58 },
          { x: 314, w: 42, h: 68 }, { x: 358, w: 28, h: 84 }, { x: 390, w: 36, h: 52 },
          { x: 430, w: 30, h: 90, spire: 12 }, { x: 464, w: 38, h: 62 }, { x: 506, w: 32, h: 76 },
          { x: 542, w: 28, h: 54 }, { x: 574, w: 36, h: 82 }, { x: 612, w: 28, h: 48 }
        ];

        for (let i = 0; i < farBuildings.length; i++) {
          const b = farBuildings[i];
          const by = baseY - b.h;
          fctx.fillStyle = '#150636';
          fctx.fillRect(b.x, by, b.w, b.h);
          fctx.fillStyle = 'rgba(0, 240, 255, 0.18)';
          fctx.fillRect(b.x, by, b.w, 1.2);
          if (b.spire) {
            const sx = b.x + b.w * 0.5;
            fctx.fillStyle = '#2d125c';
            fctx.fillRect(sx - 0.6, by - b.spire, 1.2, b.spire);
            fctx.fillStyle = 'rgba(255, 42, 133, 0.85)';
            fctx.fillRect(sx - 1.2, by - b.spire - 1.2, 2.4, 2.4);
          }
        }
      }
      circuitSkylineFarCanvas = fc;
    }

    // 8. Ближний круговой горизонт небоскрёбов с окнами и неоном для кольцевого режима (640 × 132 px)
    if (!circuitSkylineNearCanvas) {
      const nc = document.createElement('canvas');
      nc.width = CIRCUIT_SKYLINE_W;
      nc.height = CIRCUIT_SKYLINE_NEAR_H;
      const nctx = nc.getContext('2d');
      if (nctx) {
        const baseY = CIRCUIT_SKYLINE_NEAR_H;
        const nearBuildings = [
          { x: 4, w: 34, h: 54 }, { x: 42, w: 28, h: 84, spire: 12 }, { x: 74, w: 44, h: 62 },
          { x: 122, w: 30, h: 98, spire: 16 }, { x: 156, w: 38, h: 72 }, { x: 198, w: 34, h: 48 },
          { x: 236, w: 42, h: 90, spire: 10 }, { x: 282, w: 28, h: 66 }, { x: 314, w: 46, h: 104, spire: 18 },
          { x: 364, w: 32, h: 58 }, { x: 400, w: 38, h: 82 }, { x: 442, w: 30, h: 94, spire: 14 },
          { x: 476, w: 44, h: 68 }, { x: 524, w: 32, h: 88, spire: 10 }, { x: 560, w: 36, h: 52 },
          { x: 600, w: 38, h: 74 }
        ];

        for (let i = 0; i < nearBuildings.length; i++) {
          const b = nearBuildings[i];
          const by = baseY - b.h;
          nctx.fillStyle = '#0a021d';
          nctx.fillRect(b.x, by, b.w, b.h);

          // Неоновый кант крыши
          nctx.fillStyle = i % 3 === 0
            ? 'rgba(0, 240, 255, 0.65)'
            : (i % 3 === 1 ? 'rgba(255, 42, 133, 0.65)' : 'rgba(255, 190, 11, 0.58)');
          nctx.fillRect(b.x, by, b.w, 1.5);

          if (b.spire) {
            const sx = b.x + b.w * 0.5;
            nctx.fillStyle = '#25104d';
            nctx.fillRect(sx - 0.7, by - b.spire, 1.4, b.spire);
            nctx.fillStyle = '#ff2a85';
            nctx.fillRect(sx - 1.5, by - b.spire - 1.5, 3, 3);
          }

          nctx.fillStyle = (i % 3 === 0)
            ? 'rgba(0, 240, 255, 0.55)'
            : ((i % 3 === 1) ? 'rgba(255, 190, 11, 0.50)' : 'rgba(255, 92, 168, 0.48)');
          let row = 0;
          for (let wy = by + 6; wy < baseY - 6; wy += 6, row++) {
            let col = 0;
            for (let wx = b.x + 4; wx < b.x + b.w - 5; wx += 6, col++) {
              if ((row * 3 + col + i) % 4 !== 0) {
                nctx.fillRect(wx, wy, 2.6, 3.2);
              }
            }
          }
        }
      }
      circuitSkylineNearCanvas = nc;
    }

    // 9. Предзапечённые фасады 6 вариантов 3D-высоток (этажность 1:1 синхронизирована с боковой стеной spec.rows)
    if (!cityBuildingFacades) {
      cityBuildingFacades = [];
      for (let v = 0; v < CITY_BUILDING_SPECS.length; v++) {
        const spec = CITY_BUILDING_SPECS[v];
        const bc = document.createElement('canvas');
        bc.width = CITY_FACADE_W;
        bc.height = CITY_FACADE_H;
        const bctx = bc.getContext('2d');
        if (bctx) {
          bctx.fillStyle = spec.body;
          bctx.fillRect(0, 0, CITY_FACADE_W, CITY_FACADE_H);

          // Вертикальные архитектурные рёбра по краям фасада
          bctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
          bctx.fillRect(0, 0, 5, CITY_FACADE_H);
          bctx.fillRect(CITY_FACADE_W - 5, 0, 5, CITY_FACADE_H);

          // Неоновый карниз крыши (0..0.032 высоты — точно стыкуется с боковой стеной)
          const corniceH = Math.round(CITY_FACADE_H * 0.032);
          bctx.fillStyle = spec.accent;
          bctx.fillRect(0, 0, CITY_FACADE_W, corniceH);
          bctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
          bctx.fillRect(4, 1, CITY_FACADE_W - 8, 1.5);

          // Неоновая горизонтальная лента над первым этажом (0.81..0.845 высоты — встык с боковой стеной)
          const bandTop = Math.round(CITY_FACADE_H * 0.81);
          const bandH = Math.max(5, Math.round(CITY_FACADE_H * 0.035));
          bctx.fillStyle = '#070214';
          bctx.fillRect(4, bandTop - 2, CITY_FACADE_W - 8, bandH + 4);
          bctx.fillStyle = spec.accent;
          bctx.fillRect(6, bandTop, CITY_FACADE_W - 12, bandH);

          // Тёмный цоколь первого этажа и витрины (0.87..1.00 высоты — встык с боковой стеной)
          const plinthY = Math.round(CITY_FACADE_H * 0.87);
          const shopTop = Math.round(CITY_FACADE_H * 0.905);
          const shopH = Math.round(CITY_FACADE_H * 0.07);
          bctx.fillStyle = '#060212';
          bctx.fillRect(0, plinthY, CITY_FACADE_W, CITY_FACADE_H - plinthY);
          bctx.fillStyle = 'rgba(0, 240, 255, 0.28)';
          bctx.fillRect(10, shopTop, 30, shopH);
          bctx.fillRect(CITY_FACADE_W - 40, shopTop, 30, shopH);

          // Сетка горящих окон по этажам: строго spec.rows в диапазоне 0.11..0.76 (пиксель-в-пиксель с боковой стеной)
          const cols = v % 2 === 0 ? 4 : 3;
          const padX = 11;
          const colStep = (CITY_FACADE_W - padX * 2) / cols;
          const winW = Math.max(8, colStep * 0.62);
          const rowCount = spec.rows;
          const vStart = 0.11;
          const vEnd = 0.76;
          const vStep = (vEnd - vStart) / rowCount;
          const winH = CITY_FACADE_H * vStep * 0.50;

          for (let r = 0; r < rowCount; r++) {
            const wy = CITY_FACADE_H * (vStart + r * vStep);
            const rowDefaultColor = ((r + v) % 3 === 0) ? spec.winB : spec.winA;
            for (let c = 0; c < cols; c++) {
              const seed = (r * 7 + c * 13 + v * 5) % 11;
              const wx = padX + c * colStep + (colStep - winW) * 0.5;
              if (seed < 2) {
                bctx.fillStyle = 'rgba(10, 4, 24, 0.72)';
                bctx.globalAlpha = 1.0;
              } else {
                bctx.fillStyle = seed === 9 ? spec.winB : rowDefaultColor;
                bctx.globalAlpha = r % 2 === 0 ? 0.64 : 0.48;
              }
              bctx.fillRect(wx, wy, winW, winH);
              bctx.globalAlpha = 1.0;
            }
          }
        }
        cityBuildingFacades.push(bc);
      }
    }
  } catch (e) {
    skyLutCanvas = null;
    nightSkyLutCanvas = null;
    sunSpriteCanvas = null;
    moonSpriteCanvas = null;
    mountainTileCanvas = null;
    highwayCityCanvas = null;
    circuitSkylineFarCanvas = null;
    circuitSkylineNearCanvas = null;
    cityBuildingFacades = null;
    oceanLutCanvas = null;
    oceanSunGlowCanvas = null;
    oceanHorizonMistCanvas = null;
  }
}

/**
 * Возвращает постоянную мировую высоту уровня моря для текущей трассы (ниже самой низкой точки полотна)
 */
export function getTrackSeaLevelY() {
  const segments = state.segments;
  if (!segments || !segments.length) return -140;
  if (cachedSeaTrackRef === segments && cachedSeaTrackLen === segments.length) {
    return cachedSeaLevelY;
  }
  let minY = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const y = segments[i].p1.world.y;
    if (y < minY) minY = y;
  }
  cachedSeaTrackRef = segments;
  cachedSeaTrackLen = segments.length;
  cachedSeaLevelY = (Number.isFinite(minY) ? minY : 0) - 140;
  return cachedSeaLevelY;
}

/**
 * Вычисляет текущую мировую высоту камеры (использует переданное значение или рассчитывает по state.position)
 */
function resolveCameraWorldY(passedCameraWorldY) {
  if (typeof passedCameraWorldY === 'number' && Number.isFinite(passedCameraWorldY)) {
    return passedCameraWorldY;
  }
  if (!state.segments.length) return CAMERA_HEIGHT;
  const playerFocusZ = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const playerSegment = findSegment(playerFocusZ);
  if (!playerSegment) return CAMERA_HEIGHT;
  const playerPercent = MathUtil.percentRemaining(playerFocusZ, SEGMENT_LENGTH);
  const playerY = MathUtil.lerp(playerSegment.p1.world.y, playerSegment.p2.world.y, playerPercent);
  return playerY + CAMERA_HEIGHT;
}

/**
 * Возвращает кэшированный offscreen-спрайт мягкого светового ореола (запекается 1 раз на пресет).
 * Заменяет десятки тяжёлых createRadialGradient() на быстрый аппаратный drawImage().
 */
function getLightHaloSprite(softStops) {
  if (!softStops || !softStops.length) return null;

  const fromWeak = haloWeakCache.get(softStops);
  if (fromWeak) return fromWeak;

  let key = '';
  for (let i = 0; i < softStops.length; i++) {
    key += `${softStops[i][0]}:${softStops[i][1]}|`;
  }
  const fromMap = haloStringCache.get(key);
  if (fromMap) {
    haloWeakCache.set(softStops, fromMap);
    return fromMap;
  }

  const size = HALO_SPRITE_SIZE;
  const half = size * 0.5;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (octx) {
    const grad = octx.createRadialGradient(half, half, half * 0.08, half, half, half);
    for (let i = 0; i < softStops.length; i++) {
      grad.addColorStop(softStops[i][0], softStops[i][1]);
    }
    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(half, half, half, 0, Math.PI * 2);
    octx.fill();
  }

  if (haloStringCache.size >= 32) {
    haloStringCache.delete(haloStringCache.keys().next().value);
  }
  haloStringCache.set(key, off);
  haloWeakCache.set(softStops, off);
  return off;
}

/**
 * Однократно запекает надпись дорожного баннера/арки в цепочку из 5 мип-уровней (96 -> 48 -> 24 -> 12 -> 6 px).
 * Исключает ежекадровую растеризацию шрифта на CPU и квантование глифов fillText при масштабировании в 3D.
 */
function getSignLabelMipEntry(key, text, color) {
  const cached = signLabelCache.get(key);
  if (cached) return cached;

  try {
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = 32;
    baseCanvas.height = 32;
    const bctx = baseCanvas.getContext('2d');
    if (!bctx) return null;

    const fontSpec = `900 ${SIGN_TEXT_BASE_FONT_PX}px sans-serif`;
    bctx.font = fontSpec;
    const rawW = Math.max(64, Math.ceil(bctx.measureText(text).width + 36));
    // Кратность 16 гарантирует точное целочисленное деление пополам на всех 5 мип-уровнях без искажения пропорций
    const baseW = Math.ceil(rawW / 16) * 16;

    baseCanvas.width = baseW;
    baseCanvas.height = SIGN_TEXT_BASE_H;
    bctx.font = fontSpec;
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.fillStyle = color;
    bctx.fillText(text, baseW * 0.5, SIGN_TEXT_BASE_H * 0.53);

    const levels = [baseCanvas];
    let prevCanvas = baseCanvas;
    let mw = baseW;
    let mh = SIGN_TEXT_BASE_H;

    for (let m = 1; m <= 4; m++) {
      mw >>= 1;
      mh >>= 1;
      const mipCanvas = document.createElement('canvas');
      mipCanvas.width = mw;
      mipCanvas.height = mh;
      const mctx = mipCanvas.getContext('2d');
      if (mctx) {
        mctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in mctx) {
          mctx.imageSmoothingQuality = 'high';
        }
        mctx.drawImage(prevCanvas, 0, 0, mw, mh);
      }
      levels.push(mipCanvas);
      prevCanvas = mipCanvas;
    }

    const entry = { levels, aspect: baseW / SIGN_TEXT_BASE_H };
    signLabelCache.set(key, entry);
    return entry;
  } catch (e) {
    return null;
  }
}

/**
 * Субпиксельная отрисовка текста на 3D-объектах мира (арках и рекламных щитах) через мип-спрайт
 */
function drawWorldSignText(ctx, key, text, color, centerX, centerY, targetFontPx, maxWidth, alpha = 1) {
  if (alpha <= 0.01 || targetFontPx < 0.9 || maxWidth <= 2) return;

  const entry = getSignLabelMipEntry(key, text, color);
  if (!entry) return;

  let drawH = targetFontPx / SIGN_TEXT_FONT_RATIO;
  let drawW = drawH * entry.aspect;

  if (drawW > maxWidth) {
    const fitScale = maxWidth / drawW;
    drawW = maxWidth;
    drawH *= fitScale;
  }
  if (drawH < 1.0) return;

  const levels = entry.levels;
  let mip = levels[0];
  if (drawH < 6) mip = levels[4];
  else if (drawH < 12) mip = levels[3];
  else if (drawH < 24) mip = levels[2];
  else if (drawH < 48) mip = levels[1];

  const prevAlpha = ctx.globalAlpha;
  if (alpha < 0.999) {
    ctx.globalAlpha = prevAlpha * alpha;
  }
  ctx.drawImage(mip, centerX - drawW * 0.5, centerY - drawH * 0.5, drawW, drawH);
  ctx.globalAlpha = prevAlpha;
}

/**
 * Перспективная проекция мировой точки в экранные координаты
 */
export function project(p, cameraX, cameraY, cameraZ, cameraDepth, width, height, roadWidth, pitchOffset = 0) {
  p.camera.x = (p.world.x || 0) - cameraX;
  p.camera.y = (p.world.y || 0) - cameraY;
  p.camera.z = (p.world.z || 0) - cameraZ;
  p.screen.scale = cameraDepth / Math.max(1, p.camera.z);
  p.screen.x = (width * 0.5) + (p.screen.scale * p.camera.x * PROJ_HALF_WIDTH);
  p.screen.y = (height * 0.5) + pitchOffset - (p.screen.scale * p.camera.y * height * 0.5);
  p.screen.w = p.screen.scale * roadWidth * PROJ_HALF_WIDTH;
}

/**
 * Вычисляет экранное положение оси дороги в произвольной продольной координате worldZ.
 * Поддерживает передачу выходного объекта out для работы с нулевыми аллокациями в горячем цикле.
 */
export function sampleRoadAtZ(worldZ, out = null) {
  const seg = findSegment(worldZ);
  if (!seg || seg.projectedFrame !== state.frameCounter) return null;

  const wrappedZ = ((worldZ % state.trackLength) + state.trackLength) % state.trackLength;
  const t = MathUtil.percentRemaining(wrappedZ, SEGMENT_LENGTH);

  const camX = MathUtil.lerp(seg.p1.camera.x, seg.p2.camera.x, t);
  const camY = MathUtil.lerp(seg.p1.camera.y, seg.p2.camera.y, t);
  const camZ = MathUtil.lerp(seg.p1.camera.z, seg.p2.camera.z, t);
  if (camZ <= MIN_SAMPLE_CAM_Z) return null;

  const scale = state.activeCameraDepth / camZ;
  const target = out || { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
  target.camZ = camZ;
  target.scale = scale;
  target.roadCenterX = (state.logicalWidth * 0.5) + scale * camX * PROJ_HALF_WIDTH;
  target.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch - scale * camY * (LOGICAL_HEIGHT * 0.5);
  target.clipY = seg.clip;
  return target;
}

/**
 * Применяет отсечение по гребню рельефа (clipY) с запасом сверху на случай крена камеры
 */
export function beginHorizonClip(ctx, clipY) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(-48, -64, state.logicalWidth + 96, Math.max(0, clipY + 64));
  ctx.clip();
}

export function renderPolygon(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  const by1 = y1 + 0.55;
  const by2 = y2 + 0.55;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, by1);
  ctx.lineTo(x2, by2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
  ctx.fill();
}

/**
 * Отрисовка трапеции дорожной разметки с перспективным нахлёстом вверх (1 px) на непрерывных стыках сегментов.
 * Полностью перекрывает антиалиасинговый шов от тёмного асфальта ближнего сегмента без поперечных серых полос.
 */
function renderRoadMarking(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color, extendTop) {
  const by1 = y1 + 0.55;
  const by2 = y2 + 0.55;
  let tx3 = x3;
  let ty3 = y3;
  let tx4 = x4;
  let ty4 = y4;

  if (extendTop) {
    const dy = y1 - y4;
    if (dy > 0.1) {
      const extPx = 1.0;
      const extFrac = Math.min(1.5, extPx / Math.max(0.5, dy));
      const candX3 = x3 + (x3 - x2) * extFrac;
      const candX4 = x4 + (x4 - x1) * extFrac;
      ty3 = y3 - extPx;
      ty4 = y4 - extPx;
      if (candX3 - candX4 >= 0.4) {
        tx3 = candX3;
        tx4 = candX4;
      }
    }
  }

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, by1);
  ctx.lineTo(x2, by2);
  ctx.lineTo(tx3, ty3);
  ctx.lineTo(tx4, ty4);
  ctx.closePath();
  ctx.fill();
}

/**
 * Заливка берегового полигона с автоматическим направлением 0.6px-нахлёста вдоль нижней кромки.
 * Устраняет субпиксельные просветы и на прямых склонах (y1 >= y2), и на обратных склонах за холмом (y2 > y1).
 */
function renderSlopedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  const padNear = (y1 + y2) >= (y3 + y4);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, padNear ? y1 + 0.6 : y1);
  ctx.lineTo(x2, padNear ? y2 + 0.6 : y2);
  ctx.lineTo(x3, padNear ? y3 : y3 + 0.6);
  ctx.lineTo(x4, padNear ? y4 : y4 + 0.6);
  ctx.closePath();
  ctx.fill();
}

export function fillQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
  ctx.fill();
}

/**
 * Отрисовка четырёхугольника со скруглёнными углами в перспективе (для мягкой тени автомобилей)
 */
export function fillRoundedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, roundFrac, color) {
  const r = MathUtil.clamp(roundFrac, 0, 0.48);
  const inv = 1 - r;

  const ax1 = x1 * inv + x2 * r;
  const ay1 = y1 * inv + y2 * r;
  const bx1 = x1 * r + x2 * inv;
  const by1 = y1 * r + y2 * inv;

  const ax2 = x2 * inv + x3 * r;
  const ay2 = y2 * inv + y3 * r;
  const bx2 = x2 * r + x3 * inv;
  const by2 = y2 * r + y3 * inv;

  const ax3 = x3 * inv + x4 * r;
  const ay3 = y3 * inv + y4 * r;
  const bx3 = x3 * r + x4 * inv;
  const by3 = y3 * r + y4 * inv;

  const ax4 = x4 * inv + x1 * r;
  const ay4 = y4 * inv + y1 * r;
  const bx4 = x4 * r + x1 * inv;
  const by4 = y4 * r + y1 * inv;

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(ax1, ay1);
  ctx.lineTo(bx1, by1);
  ctx.quadraticCurveTo(x2, y2, ax2, ay2);
  ctx.lineTo(bx2, by2);
  ctx.quadraticCurveTo(x3, y3, ax3, ay3);
  ctx.lineTo(bx3, by3);
  ctx.quadraticCurveTo(x4, y4, ax4, ay4);
  ctx.lineTo(bx4, by4);
  ctx.quadraticCurveTo(x1, y1, ax1, ay1);
  ctx.closePath();
  ctx.fill();
}

/**
 * Отрисовка ореола источника света без накладных расходов ctx.save()/restore() и без создания градиентов
 */
export function drawLightHalo(ctx, x, y, hardRadius, hardColor, softRadius, softStops, alphaScale = 1) {
  const clampedAlpha = MathUtil.clamp(alphaScale, 0, 1);
  if (clampedAlpha <= 0.01) return;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * clampedAlpha;

  if (state.settings.lightStyle === 'soft') {
    const r = Math.max(2, softRadius);
    const sprite = getLightHaloSprite(softStops);
    if (sprite) {
      const prevComp = ctx.globalCompositeOperation;
      if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
      ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
      if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
      ctx.globalAlpha = prevAlpha;
      return;
    }
  }

  ctx.fillStyle = hardColor;
  ctx.beginPath();
  ctx.arc(x, y, hardRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = prevAlpha;
}

/**
 * Отрисовка одной 3D-перспективной линии волн на идеально ровной плоскости океана
 */
function drawFlatOceanWaveRow(
  ctx,
  waveId,
  camZ,
  camAboveSea,
  horizonY,
  sunX,
  waveTime,
  oceanSpanH,
  logicalWidth
) {
  const halfH = LOGICAL_HEIGHT * 0.5;
  const scale = state.activeCameraDepth / camZ;
  const wy = horizonY + scale * camAboveSea * halfH;
  if (wy <= horizonY + 1.2 || wy > LOGICAL_HEIGHT + 34) return;

  const dy = wy - horizonY;
  const yFrac = MathUtil.clamp(dy / Math.max(1, oceanSpanH), 0, 1);
  const depthT = 1 - yFrac;
  const farFade = MathUtil.clamp(dy / 20, 0, 1);
  if (farFade <= 0.04) return;

  const glintH = MathUtil.clamp(0.85 + yFrac * 3.6, 0.85, 4.2);
  const rowRightLimit = logicalWidth + 48;

  const hash1 = Math.sin(waveId * 1.73 + waveTime * 2.5);
  const hash2 = Math.cos(waveId * 2.89 - waveTime * 1.8);

  // Золото-кремовый искрящийся блик на гребне волны под солнцем
  const goldHalf = MathUtil.lerp(280, 74, depthT);
  const goldL = Math.max(-48, sunX - goldHalf);
  const goldR = Math.min(rowRightLimit, sunX + goldHalf);
  if (goldR > goldL + 3 && hash1 > -0.32) {
    const spanW = goldR - goldL;
    const glintW = Math.max(2.5, Math.min(spanW * 0.72, MathUtil.lerp(72, 14, depthT) * (0.28 + 0.34 * (0.5 + 0.5 * hash2))));
    const bias = MathUtil.clamp((sunX - goldL) / Math.max(1, spanW), 0.12, 0.90);
    const centerX = goldL + spanW * MathUtil.clamp(bias + hash1 * 0.32, 0.06, 0.94);
    const gx1 = Math.max(goldL, centerX - glintW * 0.5);
    const gx2 = Math.min(goldR, centerX + glintW * 0.5);
    if (gx2 > gx1 + 1.0) {
      const coreIdx = MathUtil.clamp(Math.round((7 + 7 * Math.max(0, hash1)) * farFade), 1, 15);
      ctx.fillStyle = OCEAN_GLINT_CORE_LUT[coreIdx];
      ctx.fillRect(gx1, wy - glintH * 0.5, gx2 - gx1, glintH);
    }
  }

  // Вторичный розовый закатный блик чуть шире оси солнца
  const pinkHalf = MathUtil.lerp(420, 128, depthT);
  const pinkL = Math.max(-48, sunX - pinkHalf);
  const pinkR = Math.min(rowRightLimit, sunX + pinkHalf);
  if (pinkR > pinkL + 6 && hash2 > -0.22) {
    const spanW = pinkR - pinkL;
    const glintW = Math.max(2.5, Math.min(spanW * 0.54, MathUtil.lerp(88, 18, depthT) * (0.26 + 0.30 * Math.abs(hash1))));
    const centerX = pinkL + spanW * (0.18 + 0.64 * (0.5 + 0.5 * hash2));
    const gx1 = Math.max(pinkL, centerX - glintW * 0.5);
    const gx2 = Math.min(pinkR, centerX + glintW * 0.5);
    if (gx2 > gx1 + 1.0) {
      const secIdx = MathUtil.clamp(Math.round((6 + 6 * Math.max(0, hash2)) * farFade), 1, 15);
      ctx.fillStyle = OCEAN_GLINT_PINK_LUT[secIdx];
      ctx.fillRect(gx1, wy, gx2 - gx1, Math.max(0.85, glintH * 0.72));
    }
  }

  // Деликатная ночная циановая рябь на тёмной воде левее солнечной дорожки
  if ((waveId & 1) === 0 && yFrac > 0.08) {
    const ripSpan = Math.max(0, Math.min(rowRightLimit - 14, pinkL + 70) + 48);
    if (ripSpan > 36) {
      const rWave = 0.5 + 0.5 * Math.sin(waveId * 2.13 - waveTime * 1.6);
      const rW = MathUtil.lerp(72, 16, depthT);
      const rx = -48 + ripSpan * (0.10 + 0.78 * rWave);
      const ripIdx = MathUtil.clamp(Math.round(9 * yFrac * farFade), 1, 11);
      ctx.fillStyle = OCEAN_RIPPLE_LUT[ripIdx];
      ctx.fillRect(rx, wy, Math.min(rW, rowRightLimit - rx - 4), Math.max(0.85, glintH * 0.65));
    }
  }
}

/**
 * Отрисовка идеально плоского ночного океана от линии горизонта вниз.
 * Поверхность воды строго горизонтальна и не изгибается вслед за холмами трассы;
 * при подъёме камеры на холм меняется только перспектива обзора воды вниз.
 */
function renderFlatOcean(ctx, horizonY, cameraWorldY) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const oceanBottom = LOGICAL_HEIGHT + 84;
  const oceanSpanH = Math.max(24, oceanBottom - horizonY);
  const seaLevelY = getTrackSeaLevelY();
  const camAboveSea = Math.max(CAMERA_HEIGHT * 0.7, cameraWorldY - seaLevelY);

  // 1. Гладкий ночной градиент водной глади до самого горизонта
  if (oceanLutCanvas) {
    ctx.drawImage(oceanLutCanvas, -48, horizonY, LOGICAL_WIDTH + 96, oceanSpanH);
  } else {
    ctx.fillStyle = '#070d2e';
    ctx.fillRect(-48, horizonY, LOGICAL_WIDTH + 96, oceanSpanH);
  }

  // 2. Плавный перспективный конус розово-золотого отсвета солнца на ровной воде
  const sunX = getSunX();
  if (oceanSunGlowCanvas) {
    const glowW = Math.max(680, LOGICAL_WIDTH * 0.92);
    ctx.drawImage(oceanSunGlowCanvas, sunX - glowW * 0.5, horizonY, glowW, oceanSpanH);
  }

  // 3. Живые 3D-перспективные блики волн, непрерывно бегущие по мировому Z (3 пояса дальности)
  const trackLength = state.trackLength;
  const totalWaves = trackLength > 0 ? Math.max(1, Math.round(trackLength / OCEAN_WAVE_STEP_Z)) : 1000;
  const halfH = LOGICAL_HEIGHT * 0.5;
  const bottomDy = Math.max(20, (LOGICAL_HEIGHT + 34) - horizonY);
  const minCamZ = Math.max(120, (state.activeCameraDepth * camAboveSea * halfH) / bottomDy);
  const waveTime = state.animClockMs * 0.0022;
  const quality = state.fxQualityScale || 1.0;

  const firstNearIdx = Math.floor((state.position + minCamZ) / OCEAN_WAVE_STEP_Z);
  const nearCount = quality < 0.7 ? 24 : 34;

  for (let k = 0; k < nearCount; k++) {
    const rawIdx = firstNearIdx + k;
    const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
    if (camZ < 80) continue;
    const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
    drawFlatOceanWaveRow(ctx, waveId, camZ, camAboveSea, horizonY, sunX, waveTime, oceanSpanH, LOGICAL_WIDTH);
  }

  const midStartIdx = Math.ceil((firstNearIdx + nearCount) / 3) * 3;
  const midCount = quality < 0.7 ? 12 : 16;
  for (let k = 0; k < midCount; k++) {
    const rawIdx = midStartIdx + k * 3;
    const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
    const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
    drawFlatOceanWaveRow(ctx, waveId, camZ, camAboveSea, horizonY, sunX, waveTime, oceanSpanH, LOGICAL_WIDTH);
  }

  const farStartIdx = Math.ceil((midStartIdx + midCount * 3) / 9) * 9;
  const farCount = quality < 0.7 ? 6 : 10;
  for (let k = 0; k < farCount; k++) {
    const rawIdx = farStartIdx + k * 9;
    const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
    const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
    drawFlatOceanWaveRow(ctx, waveId, camZ, camAboveSea, horizonY, sunX, waveTime, oceanSpanH, LOGICAL_WIDTH);
  }

  // 4. Мягкая сумеречная дымка у линии горизонта океана (без резких прямоугольных заплаток)
  if (oceanHorizonMistCanvas) {
    ctx.drawImage(oceanHorizonMistCanvas, -48, horizonY, LOGICAL_WIDTH + 96, 22);
  }
}

/**
 * Отрисовка неба, мерцающих звёзд, ретро-солнца со сквозными прорезями,
 * горных хребтов + бесшовной панорамы далёкого города + океана (на шоссе) или кругового мегаполиса (в кольце).
 */
export function renderBackground(ctx, cameraWorldY = null) {
  ensureBackgroundCaches();

  const LOGICAL_WIDTH = state.logicalWidth;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const isCircuit = state.gameMode === 'circuit';

  const activeSkyLut = isCircuit ? nightSkyLutCanvas : skyLutCanvas;
  if (activeSkyLut) {
    ctx.drawImage(activeSkyLut, -48, -64, LOGICAL_WIDTH + 96, Math.max(16, horizonY + 70));
  } else {
    ctx.fillStyle = isCircuit ? '#07041c' : '#1d0642';
    ctx.fillRect(-48, -64, LOGICAL_WIDTH + 96, Math.max(16, horizonY + 70));
  }

  // Звёзды и светило делят единую угловую ширину span, поэтому звёзды никогда не «плывут» относительно солнца/луны
  const now = state.animClockMs * 0.002;
  const starSpanX = LOGICAL_WIDTH + SUN_HORIZON_MARGIN_PX * 2;
  const starSpanY = Math.max(40, horizonY) * (isCircuit ? 1.38 : 1.0);
  const prevAlpha = ctx.globalAlpha;
  ctx.fillStyle = isCircuit ? '#e8f4ff' : '#ffffff';
  for (let i = 0; i < state.stars.length; i++) {
    const s = state.stars[i];
    const sx = -SUN_HORIZON_MARGIN_PX + (((s.x - state.skyOffset * 0.5) % 1) + 1) % 1 * starSpanX;
    if (sx < -4 || sx > LOGICAL_WIDTH + 4) continue;
    const sy = s.y * starSpanY;
    if (sy > horizonY - 2) continue;
    ctx.globalAlpha = (isCircuit ? 0.55 : 0.45) + (isCircuit ? 0.45 : 0.55) * Math.sin(now + s.phase);
    ctx.fillRect(sx, sy, s.r * 1.6, s.r * 1.6);
  }
  ctx.globalAlpha = prevAlpha;

  const celestialX = getSunX();

  // Кольцевой режим: ночной мегаполис на 360° с луной, звёздным небом и без закатного солнца
  if (isCircuit) {
    const moonY = Math.max(38, horizonY - 128);
    if (moonSpriteCanvas) {
      ctx.drawImage(moonSpriteCanvas, celestialX - MOON_SPRITE_HALF, moonY - MOON_SPRITE_HALF);
    }

    const farShift = (((state.hillOffset * CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W) + CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W;
    const farTopY = horizonY - CIRCUIT_SKYLINE_FAR_H + 4;
    if (circuitSkylineFarCanvas) {
      for (let x = -farShift - CIRCUIT_SKYLINE_W; x < LOGICAL_WIDTH + CIRCUIT_SKYLINE_W; x += CIRCUIT_SKYLINE_W) {
        ctx.drawImage(circuitSkylineFarCanvas, x, farTopY);
      }
    }

    const nearShift = (((state.cityOffset * CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W) + CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W;
    const nearTopY = horizonY - CIRCUIT_SKYLINE_NEAR_H + 4;
    if (circuitSkylineNearCanvas) {
      for (let x = -nearShift - CIRCUIT_SKYLINE_W; x < LOGICAL_WIDTH + CIRCUIT_SKYLINE_W; x += CIRCUIT_SKYLINE_W) {
        ctx.drawImage(circuitSkylineNearCanvas, x, nearTopY);
      }
    }

    ctx.fillStyle = '#0f0b1f';
    ctx.fillRect(-48, horizonY, LOGICAL_WIDTH + 96, LOGICAL_HEIGHT - horizonY + 84);
    return;
  }

  // Шоссейные режимы: закатное солнце, прибрежные горы, один далёкий город перед горами и ровный океан
  const sunY = horizonY - 26;
  if (sunSpriteCanvas) {
    ctx.drawImage(sunSpriteCanvas, celestialX - SUN_SPRITE_HALF, sunY - SUN_SPRITE_HALF);
  }

  const mShift = (((state.hillOffset * MOUNTAIN_TILE_W) % MOUNTAIN_TILE_W) + MOUNTAIN_TILE_W) % MOUNTAIN_TILE_W;
  const mountainTopY = horizonY - MOUNTAIN_TILE_H + 4;
  if (mountainTileCanvas) {
    for (let x = -mShift - MOUNTAIN_TILE_W; x < LOGICAL_WIDTH + MOUNTAIN_TILE_W; x += MOUNTAIN_TILE_W) {
      ctx.drawImage(mountainTileCanvas, x, mountainTopY);
    }
  }

  if (highwayCityCanvas) {
    // Город стоит перед горным хребтом, поэтому его угловой параллакс (~107 px) чуть быстрее гор (~96 px) и быстрее солнца (~44 px)
    const signedSkyAngle = MathUtil.wrap(state.skyOffset + 1, 2) - 1;
    const cityCenterX = LOGICAL_WIDTH * 0.66 - signedSkyAngle * 1650;
    const cityX = cityCenterX - HIGHWAY_CITY_W * 0.5;
    if (cityX + HIGHWAY_CITY_W > -48 && cityX < LOGICAL_WIDTH + 48) {
      ctx.drawImage(highwayCityCanvas, cityX, horizonY - HIGHWAY_CITY_H + 3);
    }
  }

  // Идеально ровный плоский океан под горизонтом (не деформируется на холмах трассы)
  renderFlatOcean(ctx, horizonY, resolveCameraWorldY(cameraWorldY));
}

/**
 * Бесшовное смыкание дальней береговой линии и суши от границы DRAW_DISTANCE до линии горизонта horizonY.
 * Полностью устраняет обрыв дороги и пляжа в открытую воду при взгляде с высоких холмов.
 */
export function renderHorizonCoastClosure(ctx, farSeg) {
  if (state.gameMode === 'circuit' || !farSeg || farSeg.projectedFrame !== state.frameCounter) return;
  const p2 = farSeg.p2;
  if (p2.camera.z <= state.activeCameraDepth) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const halfH = LOGICAL_HEIGHT * 0.5;
  const seaLevelY = getTrackSeaLevelY();
  const camWorldY = farSeg.p1.world.y - farSeg.p1.camera.y;
  const seaCamY = seaLevelY - camWorldY;

  const x2 = p2.screen.x;
  const y2 = p2.screen.y;
  const w2 = p2.screen.w;
  const rawSeaY2 = horizonY - p2.screen.scale * seaCamY * halfH;
  const seaY2 = MathUtil.clamp(Math.max(y2, rawSeaY2), -16000, 16000);

  if (seaY2 <= horizonY + 0.5) return;

  const elev2 = Math.max(0, p2.world.y - seaLevelY);
  const slopeOut2 = Math.min(2.1, Math.max(0, elev2 - 180) * 0.00055);
  const shoreX2 = x2 - w2 * (OCEAN_SHORE_NORM + slopeOut2);
  const rightEdge = LOGICAL_WIDTH + 48;

  // Умеренное сведение дальнего мыса к линии горизонта без вылета клина в открытый океан на крутых дугах
  const dxSeg = MathUtil.clamp((x2 - farSeg.p1.screen.x) * 6, -90, 90);
  const horizonShoreX = MathUtil.clamp(shoreX2 + dxSeg, -48, rightEdge);

  if (Math.min(shoreX2, horizonShoreX) < rightEdge) {
    fillQuad(
      ctx,
      shoreX2, seaY2,
      rightEdge, seaY2,
      rightEdge, horizonY,
      horizonShoreX, horizonY,
      '#15082e'
    );
    fillQuad(
      ctx,
      shoreX2, seaY2,
      rightEdge, seaY2,
      rightEdge, horizonY,
      horizonShoreX, horizonY,
      FOG_COLOR_CACHE[68]
    );
  }
}

/**
 * Отрисовка прибрежного откоса (спускающегося с высоты холма до ровного уровня моря) и пены прибоя.
 * Заполняет переиспользуемый _coastBounds точными вершинами берега для наложения дымки без выхода на океан.
 */
function renderCoastalSlopeAndFoam(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2) {
  const seaLevelY = getTrackSeaLevelY();
  const camWorldY = seg.p1.world.y - seg.p1.camera.y;
  const seaCamY = seaLevelY - camWorldY;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const halfH = LOGICAL_HEIGHT * 0.5;

  const rawSeaY1 = horizonY - seg.p1.screen.scale * seaCamY * halfH;
  const rawSeaY2 = horizonY - seg.p2.screen.scale * seaCamY * halfH;
  const seaY1 = MathUtil.clamp(Math.max(y1, rawSeaY1), -16000, 16000);
  const seaY2 = MathUtil.clamp(Math.max(y2, rawSeaY2), -16000, 16000);

  const elev1 = Math.max(0, seg.p1.world.y - seaLevelY);
  const elev2 = Math.max(0, seg.p2.world.y - seaLevelY);
  const waveTime = state.animClockMs * 0.0022;
  // Затухание колебаний кромки прибоя с дистанцией убирает зубчатую «пилу» у горизонта
  const swayFade = MathUtil.clamp(1 - distIndex / 140, 0, 1);
  const waveSway1 = Math.sin(seg.index * 0.35 - waveTime * 1.4) * 0.05 * swayFade;
  const waveSway2 = Math.sin((seg.index + 1) * 0.35 - waveTime * 1.4) * 0.05 * swayFade;

  // При подъёме дороги на холм подножие откоса плавно выносится левее в море под естественным углом
  const slopeOut1 = Math.min(2.1, Math.max(0, elev1 - 180) * 0.00055);
  const slopeOut2 = Math.min(2.1, Math.max(0, elev2 - 180) * 0.00055);

  const wetEdgeX1 = x1 - w1 * (BEACH_WET_NORM + waveSway1 * 0.45);
  const wetEdgeX2 = x2 - w2 * (BEACH_WET_NORM + waveSway2 * 0.45);
  const shoreX1 = x1 - w1 * (OCEAN_SHORE_NORM + waveSway1 + slopeOut1);
  const shoreX2 = x2 - w2 * (OCEAN_SHORE_NORM + waveSway2 + slopeOut2);

  const isDark = Boolean(seg.color.isDark);
  const maxWetX = Math.max(wetEdgeX1, wetEdgeX2);

  if (maxWetX > -48) {
    // Плавный переход «влажный пляж -> двухтоновый скальный откос» вместо резкого булева скачка на elev > 340
    const avgElev = (elev1 + elev2) * 0.5;
    const cliffBlend = MathUtil.clamp((avgElev - 180) / 300, 0, 1);
    const lutIdx = Math.round(cliffBlend * COAST_BLEND_STEPS);
    const upperCol = isDark ? COAST_UPPER_DARK_LUT[lutIdx] : COAST_UPPER_LIGHT_LUT[lutIdx];
    const lowerCol = isDark ? COAST_LOWER_DARK_LUT[lutIdx] : COAST_LOWER_LIGHT_LUT[lutIdx];

    if (cliffBlend > 0.06 && (seaY1 > y1 + 1.0 || seaY2 > y2 + 1.0)) {
      const midX1 = MathUtil.lerp(wetEdgeX1, shoreX1, 0.62);
      const midY1 = MathUtil.lerp(y1, seaY1, 0.62);
      const midX2 = MathUtil.lerp(wetEdgeX2, shoreX2, 0.62);
      const midY2 = MathUtil.lerp(y2, seaY2, 0.62);

      renderSlopedQuad(ctx, shoreX1, seaY1, midX1 + 0.8, midY1, midX2 + 0.8, midY2, shoreX2, seaY2, lowerCol);
      renderSlopedQuad(ctx, midX1, midY1, wetEdgeX1 + 1, y1, wetEdgeX2 + 1, y2, midX2, midY2, upperCol);
    } else {
      renderSlopedQuad(ctx, shoreX1, seaY1, wetEdgeX1 + 1, y1, wetEdgeX2 + 1, y2, shoreX2, seaY2, upperCol);
    }

    // Анимированная пена прибоя (fillQuad без +0.55px нахлёста, чтобы не было тёмных швов между сегментами)
    const maxShoreX = Math.max(shoreX1, shoreX2);
    if (maxShoreX > -48 && distIndex < 150 && w1 >= 4) {
      const foamFade = distIndex > 95 ? MathUtil.clamp((150 - distIndex) / 55, 0, 1) : 1.0;
      const foamPulse1 = 0.08 + 0.032 * Math.sin(seg.index * 0.55 - waveTime * 2.4) * swayFade;
      const foamPulse2 = 0.08 + 0.032 * Math.sin((seg.index + 1) * 0.55 - waveTime * 2.4) * swayFade;
      const foamW1 = Math.max(1.2, w1 * foamPulse1);
      const foamW2 = Math.max(0.8, w2 * foamPulse2);
      const foamIdx = MathUtil.clamp(Math.round((isDark ? 9 : 12) * foamFade), 1, 15);
      fillQuad(
        ctx,
        shoreX1 - foamW1, seaY1,
        shoreX1 + foamW1 * 0.25, seaY1,
        shoreX2 + foamW2 * 0.25, seaY2,
        shoreX2 - foamW2, seaY2,
        OCEAN_FOAM_LUT[foamIdx]
      );
    }
  }

  _coastBounds.minX = Math.min(wetEdgeX1, wetEdgeX2, shoreX1, shoreX2);
  _coastBounds.maxY = Math.max(y1, y2, seaY1, seaY2);
  _coastBounds.wetX1 = wetEdgeX1;
  _coastBounds.wetX2 = wetEdgeX2;
  _coastBounds.shoreX1 = shoreX1;
  _coastBounds.shoreX2 = shoreX2;
  _coastBounds.seaY1 = seaY1;
  _coastBounds.seaY2 = seaY2;
  return _coastBounds;
}

/**
 * Отрисовка левой береговой зоны суши сегмента (откос к уровню моря, сухой пляж и узкая обочина).
 * Сам океан рисуется отдельно как ровная плоскость в renderFlatOcean и не деформируется на холмах.
 */
function renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner) {
  const waveTime = state.animClockMs * 0.0022;
  const swayFade = MathUtil.clamp(1 - distIndex / 140, 0, 1);
  const waveSway1 = Math.sin(seg.index * 0.35 - waveTime * 1.4) * 0.05 * swayFade;
  const waveSway2 = Math.sin((seg.index + 1) * 0.35 - waveTime * 1.4) * 0.05 * swayFade;

  const beachStartX1 = x1 - w1 * BEACH_START_NORM;
  const beachStartX2 = x2 - w2 * BEACH_START_NORM;
  const wetEdgeX1 = x1 - w1 * (BEACH_WET_NORM + waveSway1 * 0.45);
  const wetEdgeX2 = x2 - w2 * (BEACH_WET_NORM + waveSway2 * 0.45);

  const isDark = Boolean(seg.color.isDark);

  // 1. Прибрежный откос к ровному уровню моря и пена прибоя
  const bounds = renderCoastalSlopeAndFoam(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2);

  // 2. Зона сухого пляжного песка между обочиной трассы и бровкой берега
  if (Math.max(beachStartX1, beachStartX2) > -48) {
    renderSlopedQuad(
      ctx,
      wetEdgeX1, y1,
      beachStartX1 + 1, y1,
      beachStartX2 + 1, y2,
      wetEdgeX2, y2,
      isDark ? BEACH_DRY_DARK : BEACH_DRY_LIGHT
    );
  }

  // 3. Узкая придорожная полоса земли между асфальтовой обочиной (1.14 * w) и началом пляжа (1.38 * w)
  if (leftShoulderInner + 1 > -48) {
    renderSlopedQuad(
      ctx,
      beachStartX1, y1,
      x1 - w1 * SHOULDER_OUTER_NORM + 1, y1,
      x2 - w2 * SHOULDER_OUTER_NORM + 1, y2,
      beachStartX2, y2,
      seg.color.grass
    );
  }

  return bounds;
}

/**
 * Дорисовка видимого со стороны моря берегового откоса и прилегающего пляжа на спуске за гребнем холма.
 * Рисуется в обратном проходе художника без обрезки по clipY (ближний холм перекрывает всё, что реально за ним),
 * полностью устраняя провалы с просвечивающим океаном за перегибами рельефа.
 */
export function renderCoastalBackface(ctx, seg, distIndex = 0, fogAlpha = 0) {
  if (state.gameMode === 'circuit') return;

  const x1 = seg.p1.screen.x;
  const y1 = seg.p1.screen.y;
  const w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x;
  const y2 = seg.p2.screen.y;
  const w2 = seg.p2.screen.w;
  if (w1 < 1.0 || w2 < 0.4) return;

  const shW1 = w1 * SHOULDER_OUTER_NORM;
  const shW2 = w2 * SHOULDER_OUTER_NORM;
  const leftShoulderInner = Math.max(x1 - shW1, x2 - shW2);

  // Рисуем полный левый береговой профиль (откос, сухой пляж и обочину до кромки дороги) без дыр между берегом и холмом
  const b = renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner);

  // Точный полигональный туман строго по граням берега и пляжа (ни один пиксель дымки не заходит на воду)
  const farBoost = distIndex > 205
    ? Math.pow(MathUtil.clamp((distIndex - 205) / (DRAW_DISTANCE - 205), 0, 1), 1.6) * 0.78
    : 0;
  const effectiveFog = Math.min(0.86, Math.max(fogAlpha, farBoost));
  if (effectiveFog > 0.01) {
    const fogColor = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    fillQuad(ctx, b.shoreX1, b.seaY1, b.wetX1, y1, b.wetX2, y2, b.shoreX2, b.seaY2, fogColor);
    fillQuad(ctx, b.wetX1, y1, x1 - shW1 + 1, y1, x2 - shW2 + 1, y2, b.wetX2, y2, fogColor);
  }
}

/**
 * Отрисовка одного сегмента дорожного полотна (чистая краевая разметка и спокойная асфальтовая обочина без поребрика)
 */
export function renderSegment(ctx, seg, distIndex = 0, fogAlpha = 0) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const x1 = seg.p1.screen.x;
  const y1 = seg.p1.screen.y;
  const w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x;
  const y2 = seg.p2.screen.y;
  const w2 = seg.p2.screen.w;
  const sliceH = y1 - y2;
  const isWet = isWetRoadActive();
  const isCircuit = state.gameMode === 'circuit';

  const shW1 = w1 * SHOULDER_OUTER_NORM;
  const shW2 = w2 * SHOULDER_OUTER_NORM;
  const leftShoulderInner = Math.max(x1 - shW1, x2 - shW2);
  const rightShoulderInner = Math.min(x1 + shW1, x2 + shW2);
  let coastBounds = null;

  if (isCircuit) {
    // Городской проспект: симметричные тротуары и тёмная зона застройки за линией зданий
    ctx.fillStyle = seg.color.grass;
    if (leftShoulderInner < rightShoulderInner) {
      if (leftShoulderInner + 1 > -48) {
        ctx.fillRect(-48, y2 - 0.5, leftShoulderInner + 49, sliceH + 0.55);
      }
      if (rightShoulderInner - 1 < LOGICAL_WIDTH + 48) {
        ctx.fillRect(rightShoulderInner - 1, y2 - 0.5, (LOGICAL_WIDTH + 49) - rightShoulderInner, sliceH + 0.55);
      }
    } else {
      ctx.fillRect(-48, y2 - 0.5, LOGICAL_WIDTH + 96, sliceH + 0.55);
    }

    // Затемнённая прифасадная полоса за краем тротуара (±2.18) для чёткой посадки 3D-высоток
    if (w1 >= 6) {
      const lotColor = seg.color.isDark ? '#0d071c' : '#120a26';
      const leftLotX1 = x1 - w1 * 2.18;
      const leftLotX2 = x2 - w2 * 2.18;
      if (Math.max(leftLotX1, leftLotX2) > -48) {
        renderPolygon(ctx, -48, y1, leftLotX1, y1, leftLotX2, y2, -48, y2, lotColor);
      }
      const rightLotX1 = x1 + w1 * 2.18;
      const rightLotX2 = x2 + w2 * 2.18;
      if (Math.min(rightLotX1, rightLotX2) < LOGICAL_WIDTH + 48) {
        renderPolygon(ctx, rightLotX1, y1, LOGICAL_WIDTH + 48, y1, LOGICAL_WIDTH + 48, y2, rightLotX2, y2, lotColor);
      }
    }
  } else {
    // Шоссе: слева — пляж и береговой склон к ровному уровню моря, справа — суша с неоновой сеткой
    coastBounds = renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner);

    ctx.fillStyle = seg.color.grass;
    if (rightShoulderInner - 1 < LOGICAL_WIDTH + 48) {
      const rightStart = Math.max(-48, rightShoulderInner - 1);
      ctx.fillRect(rightStart, y2 - 0.5, (LOGICAL_WIDTH + 48) - rightStart, sliceH + 0.55);
    }
  }

  // Асфальтовая обочина за краевой разметкой (±1.00 .. ±1.14 * w) — спокойный тёмный асфальт без мигающего поребрика
  const shoulderFill = isWet
    ? (seg.color.wetShoulder || (seg.color.isDark ? '#0c0e1d' : '#111428'))
    : (seg.color.shoulder || (seg.color.isDark ? '#111324' : '#16192e'));
  renderPolygon(ctx, x1 - shW1, y1, x1 + shW1, y1, x2 + shW2, y2, x2 - shW2, y2, shoulderFill);

  // Основная проезжая часть (±1.00 * w)
  const roadFill = isWet ? (seg.color.wetRoad || seg.color.road) : seg.color.road;
  renderPolygon(ctx, x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, roadFill);
  // Глянец неба на дальних участках мокрого асфальта (на шоссе — закатный, в кольце — холодный ночной)
  if (isWet && distIndex >= 36 && distIndex < 175 && sliceH >= 0.45) {
    const sheenT = distIndex < 88
      ? (distIndex - 36) / 52
      : MathUtil.clamp((175 - distIndex) / 87, 0, 1);
    const sheenIdx = MathUtil.clamp(Math.round(sheenT * (isCircuit ? 8 : 10)), 0, 16);
    if (sheenIdx > 0) {
      const sheenColor = isCircuit ? WET_NIGHT_SHEEN_CACHE[sheenIdx] : WET_SKY_SHEEN_CACHE[sheenIdx];
      fillQuad(ctx, x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, sheenColor);
    }
  }

  // Гладкий мягкий отсвет закатного солнца на мокром асфальте (только на закатном шоссе; в ночном городе не рисуется)
  if (!isCircuit && isWet && distIndex >= 8 && distIndex < 165 && sliceH >= 0.65) {
    const sunX = getSunX();
    const nearFade = distIndex < 28 ? (distIndex - 8) / 20 : 1.0;
    const farFade = distIndex > 110 ? MathUtil.clamp((165 - distIndex) / 55, 0, 1) : 1.0;
    const roadSunOffset = Math.abs(sunX - x1) / Math.max(24, w1 * 1.45);
    const alignFade = MathUtil.clamp(1.15 - roadSunOffset * 0.55, 0, 1);
    const distFade = nearFade * farFade * alignFade;

    if (distFade > 0.05) {
      const minRoad1 = x1 - w1 * 0.94;
      const maxRoad1 = x1 + w1 * 0.94;
      const minRoad2 = x2 - w2 * 0.94;
      const maxRoad2 = x2 + w2 * 0.94;

      // Широкий мягкий розовый отсвет
      const outerHalf1 = w1 * 0.30;
      const outerHalf2 = w2 * 0.30;
      const ol1 = MathUtil.clamp(sunX - outerHalf1, minRoad1, maxRoad1);
      const or1 = MathUtil.clamp(sunX + outerHalf1, minRoad1, maxRoad1);
      const ol2 = MathUtil.clamp(sunX - outerHalf2, minRoad2, maxRoad2);
      const or2 = MathUtil.clamp(sunX + outerHalf2, minRoad2, maxRoad2);

      if (or1 - ol1 > 1.2 && or2 - ol2 > 0.8) {
        const outerIdx = MathUtil.clamp(Math.round(7.5 * distFade), 0, 16);
        if (outerIdx > 0) {
          fillQuad(ctx, ol1, y1, or1, y1, or2, y2, ol2, y2, WET_SUN_GLARE_CACHE[outerIdx]);
        }

        // Тёплое золотистое ядро дорожки солнца
        const innerHalf1 = w1 * 0.12;
        const innerHalf2 = w2 * 0.12;
        const il1 = MathUtil.clamp(sunX - innerHalf1, minRoad1, maxRoad1);
        const ir1 = MathUtil.clamp(sunX + innerHalf1, minRoad1, maxRoad1);
        const il2 = MathUtil.clamp(sunX - innerHalf2, minRoad2, maxRoad2);
        const ir2 = MathUtil.clamp(sunX + innerHalf2, minRoad2, maxRoad2);
        if (ir1 - il1 > 1.0 && ir2 - il2 > 0.6) {
          const innerIdx = MathUtil.clamp(Math.round(8.5 * distFade), 0, 16);
          if (innerIdx > 0) {
            fillQuad(ctx, il1, y1, ir1, y1, ir2, y2, il2, y2, WET_SUN_CORE_CACHE[innerIdx]);
          }
        }
      }
    }
  }

  // LOD накатанной колеи (fillQuad без нахлёста — 0 поперечных швов на полупрозрачном слое)
  if (distIndex < 95 && sliceH >= 0.6) {
    const grooveFade = distIndex <= 60 ? 1 : (95 - distIndex) / 35;
    const maxGrooveIdx = isWet ? 22 : 16;
    const grooveAlphaIdx = Math.round(maxGrooveIdx * grooveFade);
    if (grooveAlphaIdx > 0) {
      const grooveColor = GROOVE_COLOR_CACHE[grooveAlphaIdx];
      const grooveCenters = state.gameMode === 'oncoming'
        ? GROOVES_ONCOMING
        : (state.gameMode === 'circuit' ? GROOVES_CIRCUIT : GROOVES_ONEWAY);
      const gw1 = w1 * 0.13;
      const gw2 = w2 * 0.13;
      for (let g = 0; g < grooveCenters.length; g++) {
        const gc = grooveCenters[g];
        fillQuad(
          ctx,
          x1 + w1 * gc - gw1, y1,
          x1 + w1 * gc + gw1, y1,
          x2 + w2 * gc + gw2, y2,
          x2 + w2 * gc - gw2, y2,
          grooveColor
        );
      }
    }
  }

  // Чёткие сплошные краевые линии разметки между проезжей частью (±1.00 * w) и асфальтовой обочиной
  const segments = state.segments;
  const nextSeg = segments.length > 0 ? segments[(seg.index + 1) % segments.length] : null;
  const canExtendSolidUp = Boolean(
    distIndex < DRAW_DISTANCE - 1 &&
    nextSeg &&
    nextSeg.projectedFrame === state.frameCounter &&
    nextSeg.p2.screen.y < nextSeg.p1.screen.y &&
    !nextSeg.isStartFinish &&
    !nextSeg.isCheckpoint
  );

  if (w1 >= 8) {
    const edgeW1 = Math.max(0.65, w1 * 0.028);
    const edgeW2 = Math.max(0.55, w2 * 0.028);
    renderRoadMarking(ctx, x1 - w1, y1, x1 - w1 + edgeW1, y1, x2 - w2 + edgeW2, y2, x2 - w2, y2, seg.color.edge, canExtendSolidUp);
    renderRoadMarking(ctx, x1 + w1 - edgeW1, y1, x1 + w1, y1, x2 + w2, y2, x2 + w2 - edgeW2, y2, seg.color.edge, canExtendSolidUp);
  }

  const canExtendLaneUp = canExtendSolidUp && Boolean(nextSeg && nextSeg.color.lane);

  if (state.gameMode === 'oncoming') {
    const divW1 = w1 * 0.017;
    const divW2 = w2 * 0.017;
    const divGap1 = w1 * 0.032;
    const divGap2 = w2 * 0.032;
    renderRoadMarking(ctx, x1 - divGap1 - divW1, y1, x1 - divGap1 + divW1, y1, x2 - divGap2 + divW2, y2, x2 - divGap2 - divW2, y2, '#ffbe0b', canExtendSolidUp);
    renderRoadMarking(ctx, x1 + divGap1 - divW1, y1, x1 + divGap1 + divW1, y1, x2 + divGap2 + divW2, y2, x2 + divGap2 - divW2, y2, '#ffbe0b', canExtendSolidUp);

    if (seg.color.lane && w1 >= 14) {
      const lw1 = w1 * 0.018;
      const lw2 = w2 * 0.018;
      for (let i = 0; i < LANES_ONCOMING.length; i++) {
        const laneNorm = LANES_ONCOMING[i];
        const lx1 = x1 + w1 * laneNorm;
        const lx2 = x2 + w2 * laneNorm;
        renderRoadMarking(ctx, lx1 - lw1, y1, lx1 + lw1, y1, lx2 + lw2, y2, lx2 - lw2, y2, seg.color.lane, canExtendLaneUp);
      }
    }
  } else if (seg.color.lane && w1 >= 14) {
    const lw1 = w1 * 0.020;
    const lw2 = w2 * 0.020;
    const lanesNorm = state.gameMode === 'circuit' ? LANES_CIRCUIT : LANES_ONEWAY;
    for (let i = 0; i < lanesNorm.length; i++) {
      const laneNorm = lanesNorm[i];
      const lx1 = x1 + w1 * laneNorm;
      const lx2 = x2 + w2 * laneNorm;
      renderRoadMarking(ctx, lx1 - lw1, y1, lx1 + lw1, y1, lx2 + lw2, y2, lx2 - lw2, y2, seg.color.lane, canExtendLaneUp);
    }
  }

  // Линия старта/финиша с дистанционным упрощением шахматной сетки вдали
  if (seg.isStartFinish) {
    if (w1 >= 48) {
      const cols = 12;
      const midY = (y1 + y2) * 0.5;
      const midX = (x1 + x2) * 0.5;
      const midW = (w1 + w2) * 0.5;
      for (let c = 0; c < cols; c++) {
        const f1 = -1 + (2 * c) / cols;
        const f2 = -1 + (2 * (c + 1)) / cols;
        const isWhite = c % 2 === 0;
        renderPolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, midX + midW * f2, midY, midX + midW * f1, midY, isWhite ? '#ffffff' : '#090314');
        renderPolygon(ctx, midX + midW * f1, midY, midX + midW * f2, midY, x2 + w2 * f2, y2, x2 + w2 * f1, y2, isWhite ? '#090314' : '#ffffff');
      }
    } else {
      const cols = 6;
      for (let c = 0; c < cols; c++) {
        const f1 = -1 + (2 * c) / cols;
        const f2 = -1 + (2 * (c + 1)) / cols;
        renderPolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, x2 + w2 * f2, y2, x2 + w2 * f1, y2, c % 2 === 0 ? '#ffffff' : '#090314');
      }
    }
  }

  // Аккуратная двойная линия створа чекпоинта вместо глухой жёлтой заливки всего сегмента
  if (seg.isCheckpoint) {
    const tA0 = 0.08, tA1 = 0.34;
    const tB0 = 0.54, tB1 = 0.78;
    const xa0 = MathUtil.lerp(x1, x2, tA0), ya0 = MathUtil.lerp(y1, y2, tA0), wa0 = MathUtil.lerp(w1, w2, tA0);
    const xa1 = MathUtil.lerp(x1, x2, tA1), ya1 = MathUtil.lerp(y1, y2, tA1), wa1 = MathUtil.lerp(w1, w2, tA1);
    renderPolygon(ctx, xa0 - wa0 * 0.98, ya0, xa0 + wa0 * 0.98, ya0, xa1 + wa1 * 0.98, ya1, xa1 - wa1 * 0.98, ya1, '#ffbe0b');

    if (sliceH >= 2.2) {
      const xb0 = MathUtil.lerp(x1, x2, tB0), yb0 = MathUtil.lerp(y1, y2, tB0), wb0 = MathUtil.lerp(w1, w2, tB0);
      const xb1 = MathUtil.lerp(x1, x2, tB1), yb1 = MathUtil.lerp(y1, y2, tB1), wb1 = MathUtil.lerp(w1, w2, tB1);
      renderPolygon(ctx, xb0 - wb0 * 0.98, yb0, xb0 + wb0 * 0.98, yb0, xb1 + wb1 * 0.98, yb1, xb1 - wb1 * 0.98, yb1, '#00f0ff');
    }
  }

  // Следы шин рисуются на дистанциях, где их ширина превышает ~0.5 px (fillQuad без двойного нахлёста альфы)
  if (distIndex < 120 && w1 >= 22 && seg.skidMarks && seg.skidMarks.length > 0) {
    for (let i = 0; i < seg.skidMarks.length; i++) {
      const sm = seg.skidMarks[i];
      const sx1 = MathUtil.lerp(x1, x2, sm.t1);
      const sy1 = MathUtil.lerp(y1, y2, sm.t1);
      const sw1 = MathUtil.lerp(w1, w2, sm.t1);

      const sx2 = MathUtil.lerp(x1, x2, sm.t2);
      const sy2 = MathUtil.lerp(y1, y2, sm.t2);
      const sw2 = MathUtil.lerp(w1, w2, sm.t2);

      const hw1 = sw1 * WHEEL_SKID_HALF_W;
      const hw2 = sw2 * WHEEL_SKID_HALF_W;
      const alphaIdx = MathUtil.clamp(Math.round(sm.alpha * 100), 0, 100);
      const trackColor = sm.color || SKID_COLOR_CACHE[alphaIdx];

      for (let w = 0; w < 2; w++) {
        const wheelSide = WHEEL_SIDES[w];
        const cx1 = sx1 + sw1 * (sm.x1 + wheelSide);
        const cx2 = sx2 + sw2 * (sm.x2 + wheelSide);
        fillQuad(ctx, cx1 - hw1, sy1, cx1 + hw1, sy1, cx2 + hw2, sy2, cx2 - hw2, sy2, trackColor);
      }
    }
  }

  // Атмосферная дымка горизонта: накладывается точными полигонами по геометрии суши и берегового откоса,
  // полностью исключая появление тёмных прямоугольных ступенек над открытым океаном слева.
  const farBoost = distIndex > 205
    ? Math.pow(MathUtil.clamp((distIndex - 205) / (DRAW_DISTANCE - 205), 0, 1), 1.6) * 0.78
    : 0;
  const effectiveFog = Math.min(0.86, Math.max(fogAlpha, farBoost));
  if (effectiveFog > 0.01) {
    const fogColor = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    if (isCircuit) {
      if (sliceH > 0.05) {
        ctx.fillStyle = fogColor;
        ctx.fillRect(-48, y2, LOGICAL_WIDTH + 96, sliceH);
      }
    } else if (coastBounds) {
      const rightEdge = LOGICAL_WIDTH + 48;
      // 1. Точный полигон дымки по наклонному береговому откосу (от линии прибоя до бровки пляжа)
      fillQuad(
        ctx,
        coastBounds.shoreX1, coastBounds.seaY1,
        coastBounds.wetX1, y1,
        coastBounds.wetX2, y2,
        coastBounds.shoreX2, coastBounds.seaY2,
        fogColor
      );
      // 2. Точный полигон дымки по пляжу, дороге и правой суше (от бровки пляжа до правого края экрана)
      if (sliceH > 0.05 && Math.min(coastBounds.wetX1, coastBounds.wetX2) < rightEdge) {
        fillQuad(
          ctx,
          coastBounds.wetX1, y1,
          rightEdge, y1,
          rightEdge, y2,
          coastBounds.wetX2, y2,
          fogColor
        );
      }
    }
  }
}

/**
 * Пакетная перспективная неоновая сетка на обочине (OutRun / Tron Grid).
 * В городском кольцевом режиме рисует симметричную тротуарную сетку по обе стороны проспекта.
 */
export function renderNeonGroundGrid(ctx, baseSegment) {
  const segments = state.segments;
  const totalSegs = segments.length;
  if (!totalSegs || !baseSegment) return;

  const isCircuit = state.gameMode === 'circuit';
  const quality = state.fxQualityScale || 1.0;
  const maxSegs = Math.min(
    DRAW_DISTANCE,
    Math.max(24, Math.round(SYNTHWAVE_CONFIG.neonGridSegments * quality))
  );
  const rowStep = quality < 0.7
    ? SYNTHWAVE_CONFIG.neonGridRowStep + 2
    : SYNTHWAVE_CONFIG.neonGridRowStep;

  const LOGICAL_WIDTH = state.logicalWidth;
  const frameId = state.frameCounter;
  const activeDepth = state.activeCameraDepth;
  const alphaBoost = isWetRoadActive() ? 1.0 : 0.78;
  const longOffsets = isCircuit ? GRID_CITY_OFFSETS : GRID_LONG_OFFSETS;

  const band1End = Math.floor(maxSegs * 0.36);
  const band2End = Math.floor(maxSegs * 0.70);

  ctx.save();
  ctx.lineWidth = 1.1;

  for (let band = 0; band < 3; band++) {
    const startN = band === 0 ? 0 : (band === 1 ? band1End : band2End);
    const endN = band === 0 ? band1End : (band === 1 ? band2End : maxSegs);
    if (startN >= endN) continue;

    const bandAlpha = (band === 0 ? 0.21 : (band === 1 ? 0.13 : 0.06)) * alphaBoost;
    ctx.strokeStyle = isCircuit
      ? `rgba(0, 240, 255, ${(bandAlpha * 0.78).toFixed(3)})`
      : `rgba(255, 42, 133, ${bandAlpha.toFixed(3)})`;
    ctx.beginPath();

    for (let n = startN; n < endN; n++) {
      const seg = segments[(baseSegment.index + n) % totalSegs];
      if (
        seg.projectedFrame !== frameId ||
        seg.p1.camera.z <= activeDepth ||
        seg.p2.screen.y >= seg.p1.screen.y ||
        seg.p2.screen.y >= seg.clip
      ) {
        continue;
      }

      const x1 = seg.p1.screen.x;
      const y1 = seg.p1.screen.y;
      const w1 = seg.p1.screen.w;
      const x2 = seg.p2.screen.x;
      const y2 = seg.p2.screen.y;
      const w2 = seg.p2.screen.w;
      const clipY = seg.clip;

      // Поперечные линии разметки: в городе на обоих тротуарах до линии фасадов, на шоссе — справа от асфальтовой обочины
      if (seg.index % rowStep === 0 && y1 <= clipY + 0.5 && y1 <= LOGICAL_HEIGHT + 18) {
        if (isCircuit) {
          const leftOuter = Math.max(-48, x1 - w1 * 2.18);
          const leftInner = x1 - w1 * 1.15;
          if (leftInner > leftOuter + 1) {
            ctx.moveTo(leftOuter, y1);
            ctx.lineTo(leftInner, y1);
          }
          const rightInner = x1 + w1 * 1.15;
          const rightOuter = Math.min(LOGICAL_WIDTH + 48, x1 + w1 * 2.18);
          if (rightOuter > rightInner + 1) {
            ctx.moveTo(rightInner, y1);
            ctx.lineTo(rightOuter, y1);
          }
        } else {
          const rightEdge = x1 + w1 * 1.15;
          if (rightEdge < LOGICAL_WIDTH + 48) {
            ctx.moveTo(rightEdge, y1);
            ctx.lineTo(LOGICAL_WIDTH + 48, y1);
          }
        }
      }

      // Продольные перспективные линии по фиксированным отступам от оси дороги
      const needsClipY = y1 > clipY;
      const clipFrac = needsClipY ? (clipY - y2) / Math.max(0.001, y1 - y2) : 1;
      const drawY1 = needsClipY ? clipY : y1;

      for (let g = 0; g < longOffsets.length; g++) {
        const off = longOffsets[g];
        if (isCircuit) {
          for (let side = -1; side <= 1; side += 2) {
            const rawX1 = x1 + side * w1 * off;
            const lx2 = x2 + side * w2 * off;
            const lx1 = needsClipY ? MathUtil.lerp(lx2, rawX1, clipFrac) : rawX1;
            if ((lx1 < -64 && lx2 < -64) || (lx1 > LOGICAL_WIDTH + 64 && lx2 > LOGICAL_WIDTH + 64)) {
              continue;
            }
            ctx.moveTo(lx1, drawY1);
            ctx.lineTo(lx2, y2);
          }
        } else {
          const rawX1 = x1 + w1 * off;
          const lx2 = x2 + w2 * off;
          const lx1 = needsClipY ? MathUtil.lerp(lx2, rawX1, clipFrac) : rawX1;

          if ((lx1 < -64 && lx2 < -64) || (lx1 > LOGICAL_WIDTH + 64 && lx2 > LOGICAL_WIDTH + 64)) {
            continue;
          }
          ctx.moveTo(lx1, drawY1);
          ctx.lineTo(lx2, y2);
        }
      }
    }

    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Вычисляет нижнюю границу отсечения (clipY) для вертикального отражения на мокром асфальте:
 * позволяет блику естественно расти в перспективе до низа экрана, но аккуратно обрезает его по гребню ближнего холма.
 */
export function findRoadReflectionClipY(baseIdx, segOffsetN, sy, targetBottomY) {
  const segments = state.segments;
  const totalSegs = segments.length;
  const maxScreenY = Math.min(LOGICAL_HEIGHT + 24, targetBottomY);
  const frameId = state.frameCounter;
  const activeDepth = state.activeCameraDepth;

  let lowestVisibleY = sy;
  for (let k = segOffsetN - 1; k >= 0; k--) {
    const s = segments[(baseIdx + k) % totalSegs];
    if (s.projectedFrame !== frameId) continue;
    if (s.p1.camera.z <= activeDepth) {
      return maxScreenY;
    }

    const isFrontFacing = s.p2.screen.y < s.p1.screen.y && s.p2.screen.y < s.clip;
    if (!isFrontFacing) {
      return lowestVisibleY;
    }

    const visibleBottom = Math.min(s.p1.screen.y, s.clip);
    if (visibleBottom > lowestVisibleY) {
      lowestVisibleY = visibleBottom;
    }
    if (lowestVisibleY >= maxScreenY) {
      return maxScreenY;
    }
  }
  return maxScreenY;
}

/**
 * Сбор и пакетная отрисовка вертикальных световых шлейфов от уличных фонарей, арок и оптики машин
 * на мокром асфальте строго ПОД тенями и кузовами автомобилей.
 */
export function renderWetRoadReflections(ctx, baseSegment) {
  if (!isWetRoadActive() || !baseSegment) return;

  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  if (!totalSegs || trackLength <= 0) return;

  const quality = state.fxQualityScale || 1.0;
  const maxSegs = Math.min(
    DRAW_DISTANCE,
    Math.max(24, Math.round(DRAW_DISTANCE * SYNTHWAVE_CONFIG.wetStreakMaxDistRatio * quality))
  );
  const frameId = state.frameCounter;
  const isCircuit = state.gameMode === 'circuit';
  // Позиция шлейфа фонаря выровнена под реальный вылет плафона (1.24 - 0.151 ≈ 1.08 / 1.34 - 0.151 ≈ 1.18)
  const lampEdgeOffset = isCircuit ? 1.11 : 1.06;
  const minCarW = SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14;

  for (let n = 0; n < maxSegs; n++) {
    const seg = segments[(baseSegment.index + n) % totalSegs];
    if (seg.projectedFrame !== frameId) continue;

    // 1. Отражения уличных фонарей и арок на влажном асфальте с полноценным перспективным масштабированием
    if (
      seg.lightSource > 0 &&
      seg.p1.camera.z > MIN_SPRITE_CAM_Z &&
      seg.p1.screen.y <= seg.clip + 2 &&
      seg.p1.screen.y < LOGICAL_HEIGHT + 12
    ) {
      const w1 = seg.p1.screen.w;
      const sx = seg.p1.screen.x;
      const sy = seg.p1.screen.y;
      const distFade = MathUtil.clamp(1 - n / maxSegs, 0, 1);

      if (seg.lightSource === 1 && w1 >= 12) {
        const wFade = MathUtil.clamp((w1 - 12) / 24, 0, 1);
        const streakW = Math.max(3.5, w1 * 0.17);
        const streakH = Math.max(12, w1 * 0.64);
        const alpha = 0.34 * distFade * wFade;
        const clipY = findRoadReflectionClipY(baseSegment.index, n, sy, sy + streakH);

        queueWetStreak(WET_STREAK_TYPE.CYAN, sx - w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(WET_STREAK_TYPE.CYAN, sx + w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
      } else if (seg.lightSource >= 2 && w1 >= 10) {
        const isStart = seg.lightSource === 3;
        const streakType = isStart ? WET_STREAK_TYPE.AMBER : WET_STREAK_TYPE.PINK;
        const wFade = MathUtil.clamp((w1 - 10) / 20, 0, 1);
        const streakW = Math.max(5, w1 * 0.24);
        const streakH = Math.max(16, w1 * 0.72);
        const alpha = 0.36 * distFade * wFade;
        const clipY = findRoadReflectionClipY(baseSegment.index, n, sy, sy + streakH);

        queueWetStreak(streakType, sx - w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(streakType, sx + w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(streakType, sx, sy, streakW * 1.4, streakH * 0.85, alpha * 0.52, clipY);
      }
    }

    // 2. Отражения оптики трафика и соперников на мокром асфальте по точной координате car.z (без рывков по сегментам)
    if (seg.cars.length > 0 && seg.p1.camera.z > MIN_CAR_CAM_Z * 0.6) {
      const distFade = MathUtil.clamp(1 - n / maxSegs, 0, 1);
      if (distFade > 0.04) {
        for (let i = 0; i < seg.cars.length; i++) {
          const car = seg.cars[i];
          const carNormX = car.x / ROAD_WIDTH;
          if (Math.abs(carNormX) > OFF_ROAD_THRESHOLD_X) continue;

          const halfLen = (car.lenZ || SEGMENT_LENGTH * 1.3) * 0.5;
          const nearEndZ = MathUtil.wrap(car.z - halfLen, trackLength);
          const sample = sampleRoadAtZ(nearEndZ, _carReflSample);
          if (!sample || sample.camZ <= MIN_CAR_CAM_Z * 0.7 || sample.roadY > sample.clipY + 2 || sample.roadY >= LOGICAL_HEIGHT + 16) {
            continue;
          }

          const roadW = sample.scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
          const carYaw = car.yaw || 0;
          const carScreenW = car.w * roadW * Math.cos(carYaw);
          if (carScreenW < minCarW) continue;

          const nearWorldX = car.x - halfLen * Math.tan(carYaw);
          const carCx = sample.roadCenterX + sample.scale * nearWorldX * PROJ_HALF_WIDTH;
          const carY = sample.roadY;
          const lampSpan = carScreenW * 0.34;
          const turnSpan = carScreenW * 0.42;
          const wFade = MathUtil.clamp((carScreenW - minCarW) / 26, 0, 1);
          const streakW = Math.max(3.2, carScreenW * 0.28);

          const nearSeg = findSegment(nearEndZ);
          const reflSegOffset = nearSeg
            ? ((nearSeg.index - baseSegment.index + totalSegs) % totalSegs)
            : n;

          if (car.dir === -1) {
            if (!car.damagedByPlayer) {
              const isHighBeam = car.highBeamFlashTimer > 0 && (Math.floor(state.animClockMs / 95) % 2 === 0);
              const streakH = Math.max(14, carScreenW * (isHighBeam ? 1.55 : 1.05));
              const alpha = (isHighBeam ? 0.42 : 0.28) * distFade * wFade;
              const clipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + streakH);
              const streakType = isHighBeam ? WET_STREAK_TYPE.WHITE : WET_STREAK_TYPE.CYAN;

              queueWetStreak(streakType, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
              queueWetStreak(streakType, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
            }
          } else {
            const isBraking = Boolean(car.braking || car.speed < 25 || car.damagedByPlayer);
            const streakH = Math.max(10, carScreenW * (isBraking ? 1.15 : 0.72));
            const alpha = (isBraking ? 0.36 : 0.17) * distFade * wFade;
            const clipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + streakH);

            queueWetStreak(WET_STREAK_TYPE.RED, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
            queueWetStreak(WET_STREAK_TYPE.RED, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
          }

          // Янтарные отражения поворотников при перестроении и аварийной сигнализации у повреждённых машин трафика
          if (!car.isRival) {
            const hazardOn = car.damagedByPlayer && (Math.floor(state.animClockMs / 260) % 2 === 0);
            const signalOn = !car.damagedByPlayer && car.turnSignal !== 0 && (Math.floor((car.signalElapsed || 0) / 0.18) % 2 === 0);
            if (hazardOn || signalOn) {
              const amberH = Math.max(9, carScreenW * 0.85);
              const amberW = Math.max(2.8, carScreenW * 0.22);
              const amberAlpha = 0.34 * distFade * wFade;
              const amberClipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + amberH);
              if (hazardOn || car.turnSignal === -1) {
                queueWetStreak(WET_STREAK_TYPE.AMBER, carCx - turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
              }
              if (hazardOn || car.turnSignal === 1) {
                queueWetStreak(WET_STREAK_TYPE.AMBER, carCx + turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
              }
            }
          }
        }
      }
    }
  }

  flushWetStreaks(ctx);
}

/**
 * Статическая функция отрисовки одного полигона луча фары (0 замыканий на кадр)
 */
function drawHeadlightBeamPoly(
  ctx,
  grad,
  sliceCount,
  logicalWidth,
  bumperRelCamX,
  yawSlope,
  sideSign,
  lampLateralWorld,
  lampStartHalfW,
  startWidthMult,
  spreadMult,
  alphaScale
) {
  const halfW = logicalWidth * 0.5;
  for (let i = 0; i < sliceCount; i++) {
    const dZ = _hlSliceDz[i];
    const scale = _hlSliceScale[i];
    const rayCenterRelCamX = bumperRelCamX + dZ * yawSlope + sideSign * lampLateralWorld;
    const halfWWorld = lampStartHalfW * startWidthMult + dZ * 0.082 * spreadMult;

    _hlLeftX[i] = halfW + scale * (rayCenterRelCamX - halfWWorld) * PROJ_HALF_WIDTH;
    _hlRightX[i] = halfW + scale * (rayCenterRelCamX + halfWWorld) * PROJ_HALF_WIDTH;
  }

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alphaScale;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(_hlLeftX[0], _hlSliceY[0]);
  for (let i = 1; i < sliceCount; i++) {
    ctx.lineTo(_hlLeftX[i], _hlSliceY[i]);
  }
  for (let i = sliceCount - 1; i >= 0; i--) {
    ctx.lineTo(_hlRightX[i], _hlSliceY[i]);
  }
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = prevAlpha;
}

/**
 * Возвращает кэшированный базовый вертикальный градиент фар (обновляется только при сдвиге > 2px)
 */
function getSharedHeadlightGradient(ctx, nearY, farY) {
  const nearKey = Math.round(nearY * 0.5);
  const farKey = Math.round(farY * 0.5);
  if (!cachedHeadlightGrad || nearKey !== cachedHeadlightNearKey || farKey !== cachedHeadlightFarKey) {
    const grad = ctx.createLinearGradient(0, nearY, 0, farY);
    grad.addColorStop(0.0, 'rgba(210, 248, 255, 0.25)');
    grad.addColorStop(0.32, 'rgba(175, 240, 255, 0.125)');
    grad.addColorStop(0.72, 'rgba(140, 225, 255, 0.036)');
    grad.addColorStop(1.0, 'rgba(140, 225, 255, 0.0)');
    cachedHeadlightGrad = grad;
    cachedHeadlightNearKey = nearKey;
    cachedHeadlightFarKey = farKey;
  }
  return cachedHeadlightGrad;
}

/**
 * Отрисовка световых конусов фар автомобиля игрока на дорожном полотне (без ежекадровых замыканий и градиентов)
 */
export function renderRoadHeadlights(ctx) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const isTotalWreck = state.gameMode !== 'circuit' && state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  if (isTotalWreck || (state.gameState !== STATE.PLAYING && state.gameState !== STATE.TITLE)) return;

  const hasDamageSystem = state.gameMode !== 'circuit';
  const flickerPhase = Math.floor(state.animClockMs / 95);
  const rightBroken = hasDamageSystem && (state.frontDamage >= 3 || state.rightDamage >= 3 || state.visualDamage >= 4);
  const leftBroken = hasDamageSystem && state.leftDamage >= 3;
  const leftFlicker = !leftBroken && hasDamageSystem && (state.frontDamage >= 2 || state.leftDamage >= 2 || state.visualDamage >= 4) && (flickerPhase % 4 === 0);
  const rightFlicker = !rightBroken && hasDamageSystem && (state.frontDamage >= 1 || state.rightDamage >= 2) && (flickerPhase % 5 === 2);
  if ((leftBroken || leftFlicker) && (rightBroken || rightFlicker)) return;

  const halfLen = PLAYER_LEN_Z * 0.5;
  const frontBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z + halfLen;
  const playerYaw = MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
  const yawSlope = Math.tan(playerYaw);

  let frontSample = sampleRoadAtZ(state.position + frontBumperCamZ, _hlFrontSample);
  if (!frontSample) {
    const effectiveCamX = (state.playerX - state.cameraLagX) * ROAD_WIDTH;
    const scale = state.activeCameraDepth / frontBumperCamZ;
    _hlFrontSample.camZ = frontBumperCamZ;
    _hlFrontSample.scale = scale;
    _hlFrontSample.roadCenterX = (LOGICAL_WIDTH * 0.5) + scale * (-effectiveCamX) * PROJ_HALF_WIDTH;
    _hlFrontSample.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch - scale * (-CAMERA_HEIGHT) * (LOGICAL_HEIGHT * 0.5);
    _hlFrontSample.clipY = LOGICAL_HEIGHT;
    frontSample = _hlFrontSample;
  }
  if (frontSample.scale <= 0) return;

  const frontWorldX = state.playerX * ROAD_WIDTH + halfLen * yawSlope;
  const frontCenterScreenX = frontSample.roadCenterX + frontSample.scale * frontWorldX * PROJ_HALF_WIDTH;
  const bumperRelCamX = (frontCenterScreenX - LOGICAL_WIDTH * 0.5) / (frontSample.scale * PROJ_HALF_WIDTH);

  let sliceCount = 0;
  let minYSoFar = Infinity;

  for (let i = 0; i <= HEADLIGHT_STEPS; i++) {
    const dZ = (i / HEADLIGHT_STEPS) * HEADLIGHT_BEAM_DIST_Z;
    const camZ = frontBumperCamZ + dZ;
    const s = i === 0 ? frontSample : sampleRoadAtZ(state.position + camZ, _hlStepSample);
    if (!s || s.scale <= 0) break;
    // Прерываем луч за гребнем холма, чтобы свет фар не просвечивал сквозь рельеф
    if (i > 0 && (s.roadY >= minYSoFar - 0.2 || s.roadY > s.clipY + 1)) break;
    minYSoFar = s.roadY;
    _hlSliceDz[sliceCount] = dZ;
    _hlSliceScale[sliceCount] = s.scale;
    _hlSliceY[sliceCount] = s.roadY;
    sliceCount++;
  }

  if (sliceCount < 2) return;
  const nearY = _hlSliceY[0];
  const farY = _hlSliceY[sliceCount - 1];
  if (nearY <= farY + 4) return;

  const carHalfWWorld = PLAYER_WIDTH_NORM * ROAD_WIDTH * 0.5;
  const lampLateralWorld = carHalfWWorld * 0.68;
  const lampStartHalfW = carHalfWWorld * 0.17;
  const isSoftLight = state.settings.lightStyle === 'soft';
  const beamGrad = getSharedHeadlightGradient(ctx, nearY, farY);
  const wetBoost = isWetRoadActive() ? 1.15 : 1.0;

  ctx.save();
  ctx.globalCompositeOperation = 'screen';

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const sideSign = sideIdx === 0 ? -1 : 1;
    if (sideSign < 0 && (leftBroken || leftFlicker)) continue;
    if (sideSign > 0 && (rightBroken || rightFlicker)) continue;

    if (isSoftLight) {
      for (let l = 0; l < SOFT_HEADLIGHT_LAYERS.length; l++) {
        const layer = SOFT_HEADLIGHT_LAYERS[l];
        drawHeadlightBeamPoly(
          ctx,
          beamGrad,
          sliceCount,
          LOGICAL_WIDTH,
          bumperRelCamX,
          yawSlope,
          sideSign,
          lampLateralWorld,
          lampStartHalfW,
          layer.startMult,
          layer.spreadMult,
          layer.alpha * wetBoost
        );
      }

      const scale0 = _hlSliceScale[0];
      const poolX = (LOGICAL_WIDTH * 0.5) + scale0 * (bumperRelCamX + sideSign * lampLateralWorld) * PROJ_HALF_WIDTH;
      const poolR = Math.max(12, scale0 * carHalfWWorld * 1.05 * PROJ_HALF_WIDTH);
      const poolSprite = getLightHaloSprite(HALO_STOPS.headlightPool);
      if (poolSprite) {
        ctx.drawImage(poolSprite, poolX - poolR, (_hlSliceY[0] - poolR * 0.18) - poolR * 0.42, poolR * 2, poolR * 0.84);
      }
    } else {
      drawHeadlightBeamPoly(
        ctx,
        beamGrad,
        sliceCount,
        LOGICAL_WIDTH,
        bumperRelCamX,
        yawSlope,
        sideSign,
        lampLateralWorld,
        lampStartHalfW,
        1.0,
        1.0,
        wetBoost
      );
    }
  }

  ctx.restore();
}

/**
 * Отрисовка 3D-отбойников в кольцевом режиме с точным отсечением по seg.clip и плавным скосом краёв
 */
export function renderGuardrail(ctx, seg, distRatio = 0, drawShadow = true) {
  if (!seg.guardrailLeft && !seg.guardrailRight) return;

  // Плавное проявление отбойников из дымки горизонта на дальних 20% DRAW_DISTANCE
  const horizonFade = distRatio > 0.80 ? MathUtil.clamp((1 - distRatio) / 0.20, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const x1 = seg.p1.screen.x;
  const y1 = seg.p1.screen.y;
  const w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x;
  const y2 = seg.p2.screen.y;
  const w2 = seg.p2.screen.w;

  if (w1 < 1.2 || w2 <= 0.5) return;

  const segments = state.segments;
  const totalSegs = segments.length;
  const prevSeg = totalSegs > 0 ? segments[(seg.index - 1 + totalSegs) % totalSegs] : null;
  const nextSeg = totalSegs > 0 ? segments[(seg.index + 1) % totalSegs] : null;
  const clipY = seg.clip;
  const hasClipLimit = clipY !== null && clipY !== undefined;

  const isReflectorSeg = seg.index % 2 === 0;
  const railTopColor = isReflectorSeg ? '#ffe066' : '#f8fafc';
  const railColor = isReflectorSeg ? '#ffbe0b' : '#cbd5e1';
  const railLowerColor = isReflectorSeg ? '#ff2a85' : '#64748b';

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) {
    ctx.globalAlpha = prevAlpha * horizonFade;
  }

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const dir = sideIdx === 0 ? -1 : 1;
    const isLeft = dir < 0;
    if (isLeft ? !seg.guardrailLeft : !seg.guardrailRight) continue;

    const gx1 = x1 + dir * w1 * 1.15;
    const gx2 = x2 + dir * w2 * 1.15;
    const gxOuter1 = x1 + dir * w1 * 1.195;
    const gxOuter2 = x2 + dir * w2 * 1.195;

    const maxX = Math.max(gx1, gx2, gxOuter1, gxOuter2);
    const minX = Math.min(gx1, gx2, gxOuter1, gxOuter2);
    if (maxX < -48 || minX > LOGICAL_WIDTH + 48) continue;

    // Согласованные коэффициенты высоты на стыках p1 и p2 дают бесшовный наклонный скос на концах барьера
    const currScale = (isLeft ? seg.guardrailLeftScale : seg.guardrailRightScale) || 1;
    const prevHas = prevSeg ? (isLeft ? prevSeg.guardrailLeft : prevSeg.guardrailRight) : true;
    const nextHas = nextSeg ? (isLeft ? nextSeg.guardrailLeft : nextSeg.guardrailRight) : true;
    const prevScale = prevHas ? ((isLeft ? prevSeg.guardrailLeftScale : prevSeg.guardrailRightScale) || 1) : 0;
    const nextScale = nextHas ? ((isLeft ? nextSeg.guardrailLeftScale : nextSeg.guardrailRightScale) || 1) : 0;

    const scale1 = prevHas ? (prevScale + currScale) * 0.5 : 0.18;
    const scale2 = nextHas ? (currScale + nextScale) * 0.5 : 0.18;

    const h1 = Math.max(1.5, w1 * 0.21) * scale1;
    const h2 = Math.max(1.2, w2 * 0.21) * scale2;
    const beamTop1 = y1 - h1;
    const beamBot1 = y1 - h1 * 0.42;
    const beamTop2 = y2 - h2;
    const beamBot2 = y2 - h2 * 0.42;

    const minTopY = Math.min(beamTop1, beamTop2);
    const maxBotY = Math.max(y1, y2);

    // Если даже верхняя кромка барьера ниже гребня ближнего холма — отбойник полностью скрыт
    if (hasClipLimit && minTopY >= clipY - 0.2) continue;

    // Включаем stencil/rect clip ТОЛЬКО когда секция реально пересекает линию горизонта рельефа
    const needsClip = hasClipLimit && maxBotY > clipY + 0.5;
    if (needsClip) {
      beginHorizonClip(ctx, clipY);
    }

    // Тень на обочине рисуется только на видимом склоне полотна (y1 > y2) и вблизи/на средней дистанции
    if (drawShadow && y1 > y2 + 0.3 && w1 >= 10) {
      fillQuad(
        ctx,
        gx1 - dir * w1 * 0.03, y1,
        gxOuter1, y1,
        gxOuter2, y2,
        gx2 - dir * w2 * 0.03, y2,
        'rgba(6, 2, 16, 0.45)'
      );
    }

    if (w1 >= 8) {
      const postW = Math.max(1.8, w1 * 0.034);
      ctx.fillStyle = '#334155';
      ctx.fillRect(gx1 - postW * 0.5, beamTop1, postW, y1 - beamTop1);
    }

    renderPolygon(ctx, gx1, beamBot1, gx1, y1 - h1 * 0.24, gx2, y2 - h2 * 0.24, gx2, beamBot2, railLowerColor);
    renderPolygon(ctx, gx1, beamTop1, gx1, beamBot1, gx2, beamBot2, gx2, beamTop2, railColor);
    renderPolygon(ctx, gx1, beamTop1, gxOuter1, beamTop1, gxOuter2, beamTop2, gx2, beamTop2, railTopColor);

    if (needsClip) {
      ctx.restore();
    }
  }

  ctx.globalAlpha = prevAlpha;
}

/**
 * Заполняет переиспользуемый буфер геометрии арки старта/чекпоинта (0 аллокаций объектов)
 */
function computeArchLayout(destX, destY, roadHalfPx, isStartFinish) {
  const L = _archLayout;
  const archH = roadHalfPx * 0.72;
  const towerCenterOffset = roadHalfPx * ARCH_TOWER_OFFSET_NORM;
  const towerW = Math.max(4, roadHalfPx * 0.11);
  const sideDepthW = towerW * 0.36;
  const bannerH = archH * 0.25;
  const topY = destY - archH;

  L.archH = archH;
  L.towerW = towerW;
  L.sideDepthW = sideDepthW;
  L.bannerH = bannerH;
  L.topY = topY;
  L.bannerBottomY = topY + bannerH;
  L.leftTowerCenterX = destX - towerCenterOffset;
  L.rightTowerCenterX = destX + towerCenterOffset;
  L.leftOuterX = L.leftTowerCenterX - towerW * 0.5;
  L.leftInnerX = L.leftTowerCenterX + towerW * 0.5;
  L.rightInnerX = L.rightTowerCenterX - towerW * 0.5;
  L.rightOuterX = L.rightTowerCenterX + towerW * 0.5;
  L.accentColor = isStartFinish ? '#39ff14' : '#00f0ff';
  L.secondaryColor = isStartFinish ? '#ffbe0b' : '#ff2a85';
  L.lineW = MathUtil.clamp(towerW * 0.14, 1.2, 8.0);
  return L;
}

function renderOverheadArchPillars(ctx, destX, destY, roadHalfPx, isStartFinish, drawShadow = true) {
  const L = computeArchLayout(destX, destY, roadHalfPx, isStartFinish);
  if (L.archH < 3 || destY < -40 || L.topY > LOGICAL_HEIGHT + 40) return;

  if (drawShadow) {
    const shadowLen = roadHalfPx * 0.20;
    fillQuad(ctx, L.leftOuterX, destY, L.leftInnerX + L.sideDepthW, destY, L.leftInnerX + L.sideDepthW + L.towerW * 0.25, destY + shadowLen, L.leftOuterX - L.towerW * 0.15, destY + shadowLen, 'rgba(6, 2, 16, 0.45)');
    fillQuad(ctx, L.rightInnerX - L.sideDepthW, destY, L.rightOuterX, destY, L.rightOuterX + L.towerW * 0.15, destY + shadowLen, L.rightInnerX - L.sideDepthW - L.towerW * 0.25, destY + shadowLen, 'rgba(6, 2, 16, 0.45)');
  }

  const baseW = L.towerW * 1.42;
  const baseH = Math.max(2, L.archH * 0.055);
  ctx.fillStyle = '#24183b';
  ctx.fillRect(L.leftTowerCenterX - baseW * 0.5, destY - baseH, baseW, baseH);
  ctx.fillRect(L.rightTowerCenterX - baseW * 0.5, destY - baseH, baseW, baseH);

  if (L.sideDepthW > 1.5) {
    fillQuad(ctx, L.leftInnerX, L.topY + L.bannerH, L.leftInnerX + L.sideDepthW, L.topY + L.bannerH + L.sideDepthW * 0.45, L.leftInnerX + L.sideDepthW, destY - L.sideDepthW * 0.35, L.leftInnerX, destY, L.sideShadeColor);
    fillQuad(ctx, L.rightInnerX - L.sideDepthW, L.topY + L.bannerH + L.sideDepthW * 0.45, L.rightInnerX, L.topY + L.bannerH, L.rightInnerX, destY, L.rightInnerX - L.sideDepthW, destY - L.sideDepthW * 0.35, L.sideShadeColor);
  }

  for (let t = 0; t < 2; t++) {
    const tx = t === 0 ? L.leftOuterX : L.rightOuterX;
    ctx.fillStyle = L.darkFrameColor;
    ctx.fillRect(tx, L.topY, L.towerW, L.archH);

    ctx.strokeStyle = L.accentColor;
    ctx.lineWidth = L.lineW;
    ctx.strokeRect(tx, L.topY, L.towerW, L.archH);

    if (L.towerW >= 6 && L.archH > 22) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = Math.max(1, L.lineW * 0.65);
      ctx.beginPath();
      const steps = 4;
      const stepH = (L.archH - L.bannerH) / steps;
      for (let s = 0; s < steps; s++) {
        const sy1 = L.bannerBottomY + s * stepH;
        const sy2 = sy1 + stepH;
        if (s % 2 === 0) {
          ctx.moveTo(tx + L.lineW, sy1);
          ctx.lineTo(tx + L.towerW - L.lineW, sy2);
        } else {
          ctx.moveTo(tx + L.towerW - L.lineW, sy1);
          ctx.lineTo(tx + L.lineW, sy2);
        }
      }
      ctx.stroke();
    }
  }

  // Угловые раскосы жёсткости между стойками и верхней балкой арки
  const gussetSpan = Math.min(roadHalfPx * 0.20, L.bannerH * 1.15);
  const gussetDrop = L.bannerH * 0.85;
  if (gussetSpan > 4) {
    ctx.fillStyle = L.darkFrameColor;
    ctx.strokeStyle = L.accentColor;
    ctx.lineWidth = L.lineW;

    ctx.beginPath();
    ctx.moveTo(L.leftInnerX, L.bannerBottomY - 1);
    ctx.lineTo(L.leftInnerX + gussetSpan, L.bannerBottomY - 1);
    ctx.lineTo(L.leftInnerX, L.bannerBottomY + gussetDrop);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(L.rightInnerX, L.bannerBottomY - 1);
    ctx.lineTo(L.rightInnerX - gussetSpan, L.bannerBottomY - 1);
    ctx.lineTo(L.rightInnerX, L.bannerBottomY + gussetDrop);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}

export function renderOverheadArchPillarsClipped(ctx, scale, destX, destY, clipY, isStartFinish, drawShadow = true, distRatio = 0) {
  if (scale <= 0) return;
  const archFade = distRatio > 0.88 ? MathUtil.clamp((1 - distRatio) / 0.12, 0, 1) : 1;
  if (archFade <= 0.01) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const horizontalBound = roadHalfPx * 1.55;
  if (roadHalfPx < 1.2 || destX + horizontalBound < -48 || destX - horizontalBound > LOGICAL_WIDTH + 48) {
    return;
  }

  const archTopY = destY - roadHalfPx * 0.72;
  const archBotY = drawShadow ? (destY + roadHalfPx * 0.20) : destY;
  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && archTopY >= clipY - 0.2) return;

  const needsClip = hasClip && archBotY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const prevAlpha = ctx.globalAlpha;
  if (archFade < 0.999) ctx.globalAlpha = prevAlpha * archFade;

  renderOverheadArchPillars(ctx, destX, destY, roadHalfPx, isStartFinish, drawShadow);

  ctx.globalAlpha = prevAlpha;
  if (needsClip) ctx.restore();
}

export function renderOverheadArchBeam(ctx, scale, destX, destY, clipY, isStartFinish, distRatio = 0) {
  if (scale <= 0) return;
  const archFade = distRatio > 0.88 ? MathUtil.clamp((1 - distRatio) / 0.12, 0, 1) : 1;
  if (archFade <= 0.01) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const horizontalBound = roadHalfPx * 1.55;
  if (roadHalfPx < 1.2 || destX + horizontalBound < -48 || destX - horizontalBound > LOGICAL_WIDTH + 48) {
    return;
  }

  const L = computeArchLayout(destX, destY, roadHalfPx, isStartFinish);
  const soffitH = Math.max(1.2, L.bannerH * 0.16);
  const rawBeaconR = L.towerW * 0.34;
  const beaconR = MathUtil.clamp(rawBeaconR, 1.5, 22);
  const topBoundY = L.topY - beaconR * 2.5;
  const botBoundY = L.bannerBottomY + soffitH;

  if (L.archH < 3 || botBoundY < -48 || topBoundY > LOGICAL_HEIGHT + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && topBoundY >= clipY - 0.2) return;

  const needsClip = hasClip && botBoundY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const prevAlpha = ctx.globalAlpha;
  if (archFade < 0.999) ctx.globalAlpha = prevAlpha * archFade;

  const beamOverhang = L.towerW * 0.16;
  const beamLeftX = L.leftOuterX - beamOverhang;
  const beamWidth = (L.rightOuterX + beamOverhang) - beamLeftX;

  fillQuad(ctx, beamLeftX, L.bannerBottomY, beamLeftX + beamWidth, L.bannerBottomY, beamLeftX + beamWidth - L.sideDepthW, L.bannerBottomY + soffitH, beamLeftX + L.sideDepthW, L.bannerBottomY + soffitH, L.sideShadeColor);

  ctx.fillStyle = L.darkFrameColor;
  ctx.fillRect(beamLeftX, L.topY, beamWidth, L.bannerH);

  // Пропорциональная толщина канта не перекрывает тёмное поле баннера на дальних дистанциях
  const trimH = Math.max(0.5, L.bannerH * 0.15);
  if (isStartFinish) {
    if (L.bannerH >= 3.5) {
      const checkCols = 16;
      const cellW = beamWidth / checkCols;
      for (let c = 0; c < checkCols; c++) {
        ctx.fillStyle = c % 2 === 0 ? '#ffffff' : '#140326';
        ctx.fillRect(beamLeftX + c * cellW, L.topY, cellW + 0.4, trimH);
        ctx.fillStyle = c % 2 === 1 ? '#ffffff' : '#140326';
        ctx.fillRect(beamLeftX + c * cellW, L.bannerBottomY - trimH, cellW + 0.4, trimH);
      }
    } else {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(beamLeftX, L.topY, beamWidth, trimH);
      ctx.fillRect(beamLeftX, L.bannerBottomY - trimH, beamWidth, trimH);
    }
  } else {
    ctx.fillStyle = L.secondaryColor;
    ctx.fillRect(beamLeftX, L.topY, beamWidth, trimH);
    ctx.fillRect(beamLeftX, L.bannerBottomY - trimH, beamWidth, trimH);
  }

  const beaconY = L.topY - beaconR * 0.85;
  ctx.fillStyle = L.secondaryColor;
  ctx.beginPath();
  ctx.arc(L.leftTowerCenterX, beaconY, beaconR, 0, Math.PI * 2);
  ctx.arc(L.rightTowerCenterX, beaconY, beaconR, 0, Math.PI * 2);
  ctx.fill();

  const beaconHaloFade = MathUtil.clamp((rawBeaconR - 0.5) / 1.8, 0, 1) * archFade;
  if (state.settings.lightStyle === 'soft' && beaconHaloFade > 0.01) {
    const beaconStops = isStartFinish ? HALO_STOPS.beaconStart : HALO_STOPS.beaconCheckpoint;
    const haloBaseR = MathUtil.clamp(rawBeaconR, 1.2, 22);
    drawLightHalo(ctx, L.leftTowerCenterX, beaconY, haloBaseR, L.secondaryColor, haloBaseR * 3.2, beaconStops, beaconHaloFade);
    drawLightHalo(ctx, L.rightTowerCenterX, beaconY, haloBaseR, L.secondaryColor, haloBaseR * 3.2, beaconStops, beaconHaloFade);
  }

  // Деликатные анаморфные лучи на маячках арки рисуются строго на 3D-глубине арки (не просвечивают сквозь ближние авто)
  if (distRatio < 0.36 && rawBeaconR >= 1.8 && (!hasClip || beaconY < clipY)) {
    const flareType = isStartFinish ? ANAMORPHIC_TYPE.AMBER : ANAMORPHIC_TYPE.PINK;
    const flareW = MathUtil.clamp(beaconR * 9.5, 22, 128);
    const flareH = MathUtil.clamp(beaconR * 1.2, 2.4, 11);
    const flareAlpha = MathUtil.clamp((1 - distRatio / 0.36) * 0.58, 0, 0.58) * archFade;
    drawAnamorphicFlareImmediate(ctx, flareType, L.leftTowerCenterX, beaconY, flareW, flareH, flareAlpha);
    drawAnamorphicFlareImmediate(ctx, flareType, L.rightTowerCenterX, beaconY, flareW, flareH, flareAlpha);
  }

  // Плавное проявление текста арки издалека
  if (L.bannerH >= 2.0 && L.bannerH < 900) {
    const textAlpha = MathUtil.clamp((L.bannerH - 2.0) / 1.8, 0, 1);
    drawWorldSignText(
      ctx,
      isStartFinish ? 'arch_start' : 'arch_cp',
      isStartFinish ? 'START / FINISH' : 'CHECKPOINT',
      isStartFinish ? '#39ff14' : '#ffffff',
      destX,
      L.topY + L.bannerH * 0.50,
      L.bannerH * 0.52,
      beamWidth * 0.88,
      textAlpha
    );
  }

  ctx.globalAlpha = prevAlpha;
  if (needsClip) ctx.restore();
}

/**
 * Отрисовка только плоской наземной тени придорожного объекта или опор арки (для объектов переднего плана)
 */
export function renderSpriteGroundShadow(ctx, sprite, scale, destX, destY, clipY) {
  if (scale <= 0 || destY > LOGICAL_HEIGHT + 24) return;
  if (sprite.type === 'city_building_3d' || sprite.type === 'city_building_bg') return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const unit = roadHalfPx * SPRITE_SCALE_RATIO;
  const isFullArch = sprite.type === 'start_arch' || sprite.type === 'checkpoint_arch';
  const horizontalBound = isFullArch ? roadHalfPx * 1.55 : unit * 1.25;

  if (
    roadHalfPx < 1.2 ||
    destX + horizontalBound < -48 ||
    destX - horizontalBound > LOGICAL_WIDTH + 48
  ) {
    return;
  }

  const shadowSpanY = isFullArch ? roadHalfPx * 0.22 : unit * 0.36;
  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && destY >= clipY - 0.2) return;

  const needsClip = hasClip && (destY + shadowSpanY) > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const sunX = getSunX();
  const shadowDirX = (destX - sunX) * 0.0005;

  if (isFullArch) {
    const L = computeArchLayout(destX, destY, roadHalfPx, sprite.type === 'start_arch');
    if (L.archH >= 5) {
      const shadowLen = roadHalfPx * 0.20;
      fillQuad(ctx, L.leftOuterX, destY, L.leftInnerX + L.sideDepthW, destY, L.leftInnerX + L.sideDepthW + L.towerW * 0.25, destY + shadowLen, L.leftOuterX - L.towerW * 0.15, destY + shadowLen, 'rgba(6, 2, 16, 0.45)');
      fillQuad(ctx, L.rightInnerX - L.sideDepthW, destY, L.rightOuterX, destY, L.rightOuterX + L.towerW * 0.15, destY + shadowLen, L.rightInnerX - L.sideDepthW - L.towerW * 0.25, destY + shadowLen, 'rgba(6, 2, 16, 0.45)');
    }
  } else if (sprite.type === 'palm') {
    if (unit >= 10) {
      const trunkW = MathUtil.clamp(unit * 0.055, 1.8, 42);
      const shadowLen = unit * 0.34;
      ctx.strokeStyle = 'rgba(6, 2, 16, 0.42)';
      ctx.lineWidth = MathUtil.clamp(trunkW * 1.2, 2, 48);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(destX, destY);
      ctx.lineTo(destX + shadowDirX * shadowLen * 12, destY + shadowLen);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
  } else if (sprite.type === 'lamp') {
    if (unit >= 11) {
      const poleW = MathUtil.clamp(unit * 0.028, 1.8, 24);
      const shadowLen = unit * 0.28;
      ctx.strokeStyle = 'rgba(6, 2, 16, 0.40)';
      ctx.lineWidth = MathUtil.clamp(poleW * 1.1, 1.5, 26);
      ctx.beginPath();
      ctx.moveTo(destX, destY);
      ctx.lineTo(destX + shadowDirX * shadowLen * 10, destY + shadowLen);
      ctx.stroke();
    }
  } else if (sprite.type === 'billboard') {
    if (unit >= 10) {
      const boardW = unit * 0.56;
      const bx = destX - boardW * 0.5;
      fillQuad(ctx, bx, destY, bx + boardW, destY, bx + boardW + shadowDirX * unit * 3, destY + unit * 0.22, bx + shadowDirX * unit * 3, destY + unit * 0.22, 'rgba(6, 2, 16, 0.42)');
    }
  } else if (sprite.type === 'chevron_left' || sprite.type === 'chevron_right') {
    if (unit >= 10) {
      const signW = unit * 0.22;
      const sx = destX - signW * 0.5;
      fillQuad(ctx, sx, destY, sx + signW, destY, sx + signW, destY + unit * 0.14, sx, destY + unit * 0.14, 'rgba(6, 2, 16, 0.38)');
    }
  }

  if (needsClip) ctx.restore();
}

/**
 * Перспективная 3D-отрисовка здания первого слоя застройки вдоль проспекта (фронтальный фасад + объёмная боковая стена).
 * Поддерживает плавное отсечение ближней плоскости у камеры (MIN_BUILDING_CAM_Z) и точную 1/z-проекцию окон без «плавания».
 */
export function render3DBuilding(ctx, sprite, farSeg, distRatio = 0) {
  if (!farSeg || farSeg.projectedFrame !== state.frameCounter) return;

  const farCamZ = farSeg.p1.camera.z;
  if (farCamZ <= MIN_BUILDING_CAM_Z) return;

  const horizonFade = distRatio > 0.84 ? MathUtil.clamp((1 - distRatio) / 0.16, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const trackLength = state.trackLength;
  if (trackLength <= 0) return;

  const depthSegs = sprite.depthSegs || 6;
  const depthZ = depthSegs * SEGMENT_LENGTH;
  const nearCamZOrig = farCamZ - depthZ;
  const isNearClipped = nearCamZOrig < MIN_BUILDING_CAM_Z;
  const clipDeltaZ = isNearClipped ? (MIN_BUILDING_CAM_Z - nearCamZOrig) : 0;
  const nearFrac = MathUtil.clamp(clipDeltaZ / Math.max(1, depthZ), 0, 0.995);

  const zNearOrig = sprite.startIdx * SEGMENT_LENGTH;
  const nearVisWorldZ = MathUtil.wrap(zNearOrig + clipDeltaZ, trackLength);
  const nearRoad = sampleRoadAtZ(nearVisWorldZ, _bldgNearSample);
  if (!nearRoad || nearRoad.scale <= 0) return;

  const farScale = farSeg.p1.screen.scale;
  const farRoadX = farSeg.p1.screen.x;
  const farRoadY = farSeg.p1.screen.y;
  const farRoadW = farSeg.p1.screen.w;
  if (farScale <= 0 || farRoadW < 0.8) return;

  const nearScale = nearRoad.scale;
  const nearRoadX = nearRoad.roadCenterX;
  const nearRoadY = nearRoad.roadY;
  const nearRoadW = nearScale * ROAD_WIDTH * PROJ_HALF_WIDTH;

  const variantIdx = (sprite.variant || 0) % CITY_BUILDING_SPECS.length;
  const spec = CITY_BUILDING_SPECS[variantIdx];
  const sideSign = sprite.offset < 0 ? -1 : 1;
  const innerNorm = Math.abs(sprite.offset);
  const outerNorm = innerNorm + (sprite.widthNorm || spec.wMult);

  const nInX = nearRoadX + sideSign * nearRoadW * innerNorm;
  const nOutX = nearRoadX + sideSign * nearRoadW * outerNorm;
  const fInX = farRoadX + sideSign * farRoadW * innerNorm;
  const fOutX = farRoadX + sideSign * farRoadW * outerNorm;

  const LOGICAL_WIDTH = state.logicalWidth;
  if (
    Math.max(nInX, nOutX, fInX, fOutX) < -48 ||
    Math.min(nInX, nOutX, fInX, fOutX) > LOGICAL_WIDTH + 48
  ) {
    return;
  }

  const nH = nearRoadW * SPRITE_SCALE_RATIO * spec.hMult;
  const fH = farRoadW * SPRITE_SCALE_RATIO * spec.hMult;
  const nBotY = nearRoadY;
  const nTopY = nearRoadY - nH;
  const fBotY = farRoadY;
  const fTopY = farRoadY - fH;

  const spirePad = (!isNearClipped && spec.spire > 0) ? (nearRoadW * SPRITE_SCALE_RATIO * spec.spire) : 0;
  const approxTopY = Math.min(nTopY - spirePad, fTopY);
  const approxBotY = Math.max(nBotY, fBotY);
  if (approxTopY > LOGICAL_HEIGHT + 48) return;

  const clipY = nearRoad.clipY;
  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && approxTopY >= clipY - 0.3) return;

  const needsClip = hasClip && approxBotY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) {
    ctx.globalAlpha = prevAlpha * horizonFade;
  }

  ensureBackgroundCaches();

  const showInnerWall = sideSign * (nInX - fInX) > 0.5;
  const showOuterWall = sideSign * (fOutX - nOutX) > 0.5;

  // 1. Внешняя боковая грань (проявляется только на крутых внутренних виражах)
  if (showOuterWall) {
    fillQuad(ctx, nOutX, nTopY, fOutX, fTopY, fOutX, fBotY, nOutX, nBotY, spec.side);
  }

  // 2. Внутренняя боковая 3D-стена, обращённая к проспекту (с 1/z перспективной сеткой окон и неоновыми поясами)
  if (showInnerWall) {
    // Лёгкая контактная тень у основания стены на тротуаре
    if (nearRoadW >= 10) {
      const shInN = nearRoadX + sideSign * nearRoadW * (innerNorm - 0.14);
      const shInF = farRoadX + sideSign * farRoadW * (innerNorm - 0.14);
      fillQuad(ctx, nInX, nBotY, fInX, fBotY, shInF, fBotY + 1.5, shInN, nBotY + 2.5, 'rgba(5, 2, 14, 0.42)');
    }

    fillQuad(ctx, nInX, nTopY, fInX, fTopY, fInX, fBotY, nInX, nBotY, spec.side);

    const sideSpanPx = Math.abs(nInX - fInX);
    if (sideSpanPx >= 4) {
      // Неоновый карниз крыши
      const nCornY = nTopY + nH * 0.032;
      const fCornY = fTopY + fH * 0.032;
      fillQuad(ctx, nInX, nTopY, fInX, fTopY, fInX, fCornY, nInX, nCornY, spec.accent);

      // Тёмный цоколь первого этажа и светящаяся витринная полоса
      const nPlinthY = nBotY - nH * 0.13;
      const fPlinthY = fBotY - fH * 0.13;
      fillQuad(ctx, nInX, nPlinthY, fInX, fPlinthY, fInX, fBotY, nInX, nBotY, '#060212');

      // Плавное проявление окон и витрин боковой стены без порогового скачка этажности
      const sideDetailAlpha = MathUtil.clamp((sideSpanPx - 4) / 14, 0, 1);
      if (sideDetailAlpha > 0.02) {
        // Неоновая горизонтальная лента над первым этажом
        const nBandTop = nBotY - nH * 0.19;
        const nBandBot = nBotY - nH * 0.155;
        const fBandTop = fBotY - fH * 0.19;
        const fBandBot = fBotY - fH * 0.155;
        ctx.globalAlpha = prevAlpha * horizonFade * sideDetailAlpha;
        fillQuad(ctx, nInX, nBandTop, fInX, fBandTop, fInX, fBandBot, nInX, nBandBot, spec.accent);

        // Витринное свечение первого этажа
        const nShopTop = nBotY - nH * 0.095;
        const nShopBot = nBotY - nH * 0.025;
        const fShopTop = fBotY - fH * 0.095;
        const fShopBot = fBotY - fH * 0.025;
        fillQuad(ctx, nInX, nShopTop, fInX, fShopTop, fInX, fShopBot, nInX, nShopBot, 'rgba(0, 240, 255, 0.24)');

        // Фиксированное количество этажей окон (spec.rows) — 1:1 синхронизировано с фронтальным фасадом
        const rowCount = spec.rows;
        const vStart = 0.11;
        const vEnd = 0.76;
        const vStep = (vEnd - vStart) / rowCount;
        const vWinH = vStep * 0.50;

        for (let r = 0; r < rowCount; r++) {
          const v0 = vStart + r * vStep;
          const v1 = v0 + vWinH;
          const winColor = ((r + variantIdx) % 3 === 0) ? spec.winB : spec.winA;
          ctx.globalAlpha = prevAlpha * horizonFade * sideDetailAlpha * (r % 2 === 0 ? 0.58 : 0.44);
          fillQuad(
            ctx,
            nInX, nTopY + nH * v0,
            fInX, fTopY + fH * v0,
            fInX, fTopY + fH * v1,
            nInX, nTopY + nH * v1,
            winColor
          );
        }
        ctx.globalAlpha = prevAlpha * horizonFade;

        // Перспективно-точные (1/z) вертикальные простенки, фиксирующие окна на стене при пролёте мимо
        const bayCount = Math.max(3, Math.min(6, depthSegs));
        const visSpan = Math.max(0.01, 1 - nearFrac);
        const pillarHalfT = 0.036;
        const winTopFrac = 0.07;
        const winBotFrac = 0.80;

        for (let b = 0; b <= bayCount; b++) {
          const tCenter = b / bayCount;
          const t0 = Math.max(nearFrac, tCenter - pillarHalfT);
          const t1 = Math.min(1, tCenter + pillarHalfT);
          if (t1 <= t0 + 0.003) continue;

          const u0 = (t0 - nearFrac) / visSpan;
          const u1 = (t1 - nearFrac) / visSpan;
          const p0 = (u0 * nearScale) / Math.max(1e-6, (1 - u0) * farScale + u0 * nearScale);
          const p1 = (u1 * nearScale) / Math.max(1e-6, (1 - u1) * farScale + u1 * nearScale);

          const x0 = MathUtil.lerp(nInX, fInX, p0);
          const x1 = MathUtil.lerp(nInX, fInX, p1);
          const top0 = MathUtil.lerp(nTopY, fTopY, p0);
          const bot0 = MathUtil.lerp(nBotY, fBotY, p0);
          const top1 = MathUtil.lerp(nTopY, fTopY, p1);
          const bot1 = MathUtil.lerp(nBotY, fBotY, p1);

          fillQuad(
            ctx,
            x0, MathUtil.lerp(top0, bot0, winTopFrac),
            x1, MathUtil.lerp(top1, bot1, winTopFrac),
            x1, MathUtil.lerp(top1, bot1, winBotFrac),
            x0, MathUtil.lerp(top0, bot0, winBotFrac),
            spec.side
          );
        }
      }
    }
  }

  // 3. Ближний фронтальный фасад здания (рисуется целиком, пока не ушёл за камеру)
  if (!isNearClipped) {
    const frontX = Math.min(nInX, nOutX);
    const frontW = Math.abs(nOutX - nInX);

    const facadeTex = cityBuildingFacades && cityBuildingFacades[variantIdx];
    if (facadeTex && frontW >= 2) {
      ctx.drawImage(facadeTex, frontX, nTopY, frontW, nH);
    } else {
      ctx.fillStyle = spec.body;
      ctx.fillRect(frontX, nTopY, frontW, nH);
      ctx.fillStyle = spec.accent;
      ctx.fillRect(frontX, nTopY, frontW, Math.max(1, nH * 0.03));
    }

    // Яркое неоновое вертикальное ребро на углу со стороны проспекта
    if (frontW >= 8) {
      ctx.strokeStyle = spec.accent;
      ctx.lineWidth = MathUtil.clamp(frontW * 0.018, 1.0, 3.2);
      ctx.beginPath();
      ctx.moveTo(nInX, nTopY);
      ctx.lineTo(nInX, nBotY);
      ctx.stroke();
    }

    // Антенна-шпиль и авиационный маячок на крыше
    if (spec.spire > 0 && frontW >= 8) {
      const spireH = nearRoadW * SPRITE_SCALE_RATIO * spec.spire;
      const sx = frontX + frontW * 0.5;
      const spireW = Math.max(1.5, frontW * 0.04);
      ctx.fillStyle = '#24144a';
      ctx.fillRect(sx - spireW * 0.5, nTopY - spireH, spireW, spireH);
      const beaconR = MathUtil.clamp(frontW * 0.036, 1.3, 5.5);
      ctx.fillStyle = '#ff2a85';
      ctx.beginPath();
      ctx.arc(sx, nTopY - spireH, beaconR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.globalAlpha = prevAlpha;
  if (needsClip) ctx.restore();
}

/**
 * Отрисовка придорожных объектов (пальмы, фонари, щиты, фоновые высотки 2-го слоя, арки) с отсечением за холмами и LOD
 */
export function renderSprite(ctx, sprite, scale, destX, destY, clipY, distRatio = 0, drawShadow = true) {
  if (scale <= 0 || sprite.type === 'city_building_3d') return;

  const isFullArch = sprite.type === 'start_arch' || sprite.type === 'checkpoint_arch';
  const isCityBg = sprite.type === 'city_building_bg';
  const horizonFade = isFullArch
    ? (distRatio > 0.88 ? MathUtil.clamp((1 - distRatio) / 0.12, 0, 1) : 1)
    : (distRatio > 0.84 ? MathUtil.clamp((1 - distRatio) / 0.16, 0, 1) : 1);
  if (horizonFade <= 0.01) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const unit = roadHalfPx * SPRITE_SCALE_RATIO;
  const horizontalBound = isFullArch
    ? roadHalfPx * 1.55
    : (isCityBg ? unit * 2.10 : unit * 1.25);

  if (
    roadHalfPx < 1.2 ||
    destX + horizontalBound < -48 ||
    destX - horizontalBound > LOGICAL_WIDTH + 48
  ) {
    return;
  }

  let approxTopY = isFullArch ? (destY - roadHalfPx * 0.78) : (destY - unit * 1.18);
  if (isCityBg) {
    const spec = CITY_BUILDING_SPECS[(sprite.variant || 0) % CITY_BUILDING_SPECS.length];
    approxTopY = destY - unit * (spec.hMult * 1.55 + spec.spire * 1.35 + 0.18);
  }
  const approxBotY = drawShadow ? (destY + (isFullArch ? roadHalfPx * 0.22 : unit * 0.36)) : destY;

  if (approxTopY > LOGICAL_HEIGHT + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && approxTopY >= clipY - 0.3) return;

  const needsClip = hasClip && approxBotY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) {
    ctx.globalAlpha = prevAlpha * horizonFade;
  }

  const sunX = getSunX();
  const shadowDirX = (destX - sunX) * 0.0005;

  if (isFullArch) {
    renderOverheadArchPillars(ctx, destX, destY, roadHalfPx, sprite.type === 'start_arch', drawShadow);
  } else if (isCityBg) {
    // Второй слой городской застройки: высокие спрайтовые небоскрёбы позади 3D-кварталов
    ensureBackgroundCaches();
    const variantIdx = (sprite.variant || 0) % CITY_BUILDING_SPECS.length;
    const spec = CITY_BUILDING_SPECS[variantIdx];
    const bw = unit * spec.wMult * 1.45;
    const bh = unit * spec.hMult * 1.55;
    const bx = destX - bw * 0.5;
    const by = destY - bh;

    const facadeTex = cityBuildingFacades && cityBuildingFacades[variantIdx];
    if (facadeTex && bw >= 6) {
      ctx.drawImage(facadeTex, bx, by, bw, bh);
    } else {
      ctx.fillStyle = spec.body;
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = spec.accent;
      ctx.fillRect(bx, by, bw, Math.max(1, bh * 0.025));
    }

    // Мягкая ночная атмосферная дымка отделяет 2-й спрайтовый план от ближайших 3D-зданий
    ctx.fillStyle = 'rgba(14, 5, 36, 0.36)';
    ctx.fillRect(bx, by, bw, bh);

    // Высокий шпиль с маячком, выступающий над силуэтом кварталов 1-го слоя
    if (spec.spire > 0 && bw >= 8) {
      const spireH = unit * spec.spire * 1.35;
      const sx = destX;
      const spireW = Math.max(1.4, bw * 0.032);
      ctx.fillStyle = '#201042';
      ctx.fillRect(sx - spireW * 0.5, by - spireH, spireW, spireH);
      const beaconR = MathUtil.clamp(bw * 0.028, 1.2, 5.0);
      ctx.fillStyle = '#ff2a85';
      ctx.beginPath();
      ctx.arc(sx, by - spireH, beaconR, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (sprite.type === 'palm') {
    const trunkW = MathUtil.clamp(unit * 0.055, 1.8, 42);
    const trunkH = unit * 0.85;
    const topX = destX + (sprite.offset < 0 ? -unit * 0.06 : unit * 0.06);
    const topY = destY - trunkH;
    const sunSide = sunX >= destX ? 1 : -1;

    if (drawShadow && unit >= 10) {
      const shadowLen = unit * 0.34;
      ctx.strokeStyle = 'rgba(6, 2, 16, 0.42)';
      ctx.lineWidth = MathUtil.clamp(trunkW * 1.2, 2, 48);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(destX, destY);
      ctx.lineTo(destX + shadowDirX * shadowLen * 12, destY + shadowLen);
      ctx.stroke();
    }

    // Ночной фиолетово-древесный ствол с мягким закатным кантом со стороны солнца
    ctx.strokeStyle = '#3b1c3e';
    ctx.lineWidth = trunkW;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(destX, destY);
    if (unit >= 12) {
      ctx.quadraticCurveTo(destX, destY - trunkH * 0.55, topX, topY);
    } else {
      ctx.lineTo(topX, topY);
    }
    ctx.stroke();

    if (unit >= 12) {
      const rimShift = sunSide * trunkW * 0.30;
      ctx.strokeStyle = 'rgba(182, 66, 134, 0.52)';
      ctx.lineWidth = Math.max(1.0, trunkW * 0.24);
      ctx.beginPath();
      ctx.moveTo(destX + rimShift, destY);
      ctx.quadraticCurveTo(destX + rimShift, destY - trunkH * 0.55, topX + rimShift * 0.85, topY);
      ctx.stroke();
    }

    const leafLen = unit * 0.36;
    const frondWidth = Math.max(1.4, trunkW * 0.65);

    if (unit >= 14) {
      // Глубокий теневой подслой кроны для объёма
      ctx.strokeStyle = '#0c2348';
      ctx.lineWidth = Math.max(1.4, trunkW * 0.62);
      ctx.beginPath();
      for (let i = 0; i < PALM_FRONDS.length; i++) {
        const f = PALM_FRONDS[i];
        const lx = topX + f.shCos * leafLen * 0.92;
        const ly = topY + f.shSin * leafLen * 0.62 + leafLen * 0.24;
        ctx.moveTo(topX, topY + trunkW * 0.35);
        ctx.quadraticCurveTo((topX + lx) * 0.5, topY - leafLen * 0.08, lx, ly);
      }
      ctx.stroke();

      // Сочная ночная изумрудно-бирюзовая крона в гармонии с неоновыми фонарями
      ctx.lineWidth = frondWidth;
      for (let i = 0; i < PALM_FRONDS.length; i++) {
        const f = PALM_FRONDS[i];
        const lx = topX + f.cos * leafLen;
        const ly = topY + f.sin * leafLen * 0.65 + leafLen * 0.18;
        ctx.strokeStyle = f.color;
        ctx.beginPath();
        ctx.moveTo(topX, topY);
        ctx.quadraticCurveTo((topX + lx) * 0.5, topY - leafLen * 0.18, lx, ly);
        ctx.stroke();
      }
    } else {
      // Дальний LOD кроны: единый пакетный бирюзово-изумрудный силуэт
      ctx.strokeStyle = '#00d1bd';
      ctx.lineWidth = frondWidth;
      ctx.beginPath();
      for (let i = 0; i < PALM_FRONDS.length; i++) {
        const f = PALM_FRONDS[i];
        ctx.moveTo(topX, topY);
        ctx.lineTo(topX + f.cos * leafLen, topY + f.sin * leafLen * 0.65 + leafLen * 0.18);
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  } else if (sprite.type === 'lamp') {
    const poleW = MathUtil.clamp(unit * 0.028, 1.8, 24);
    const poleH = unit * 0.78;
    const armDir = sprite.offset < 0 ? 1 : -1;
    const armLen = unit * 0.18 * armDir;

    if (drawShadow && unit >= 11) {
      const shadowLen = unit * 0.28;
      ctx.strokeStyle = 'rgba(6, 2, 16, 0.40)';
      ctx.lineWidth = MathUtil.clamp(poleW * 1.1, 1.5, 26);
      ctx.beginPath();
      ctx.moveTo(destX, destY);
      ctx.lineTo(destX + shadowDirX * shadowLen * 10, destY + shadowLen);
      ctx.stroke();
    }

    ctx.strokeStyle = '#8d99ae';
    ctx.lineWidth = poleW;
    ctx.beginPath();
    ctx.moveTo(destX, destY);
    ctx.lineTo(destX, destY - poleH);
    ctx.lineTo(destX + armLen, destY - poleH);
    ctx.stroke();

    const lampX = destX + armLen;
    const lampY = destY - poleH;
    const rawLampR = unit * 0.032;
    const lampR = MathUtil.clamp(rawLampR, 1.4, 24);
    ctx.fillStyle = '#00f0ff';
    ctx.beginPath();
    ctx.arc(lampX, lampY, lampR, 0, Math.PI * 2);
    ctx.fill();

    const lampHaloFade = MathUtil.clamp((rawLampR - 0.45) / 2.6, 0, 1) * horizonFade;
    if (lampHaloFade > 0.01) {
      const haloBaseR = MathUtil.clamp(rawLampR, 1.1, 24);
      drawLightHalo(
        ctx,
        lampX,
        lampY,
        haloBaseR * 2.6,
        'rgba(0, 240, 255, 0.22)',
        haloBaseR * 4.4,
        HALO_STOPS.streetLamp,
        lampHaloFade
      );
    }

    // Деликатная анаморфная игла у ближайших фонарей рисуется строго на глубине фонаря (перекрывается ближними объектами)
    if (distRatio < 0.22 && rawLampR >= 2.4 && (!hasClip || lampY < clipY)) {
      const flareAlpha = MathUtil.clamp((1 - distRatio / 0.22) * 0.36, 0, 0.36) * horizonFade;
      drawAnamorphicFlareImmediate(
        ctx,
        ANAMORPHIC_TYPE.CYAN,
        lampX,
        lampY,
        MathUtil.clamp(lampR * 8.5, 20, 96),
        MathUtil.clamp(lampR * 1.05, 2.0, 8.5),
        flareAlpha
      );
    }
  } else if (sprite.type === 'billboard') {
    const boardW = unit * 0.56;
    const boardH = unit * 0.30;
    const legH = unit * 0.34;
    const bx = destX - boardW * 0.5;
    const by = destY - legH - boardH;
    const depthW = Math.max(0.8, boardW * 0.08);
    const sideSign = sprite.offset < 0 ? -1 : 1;

    if (drawShadow && unit >= 10) {
      fillQuad(ctx, bx, destY, bx + boardW, destY, bx + boardW + shadowDirX * unit * 3, destY + unit * 0.22, bx + shadowDirX * unit * 3, destY + unit * 0.22, 'rgba(6, 2, 16, 0.42)');
    }

    ctx.fillStyle = '#4a4e69';
    const legW = Math.max(1.2, boardW * 0.08);
    ctx.fillRect(bx + boardW * 0.2, destY - legH, legW, legH);
    ctx.fillRect(bx + boardW * 0.72, destY - legH, legW, legH);

    const outerEdgeX = sideSign < 0 ? bx : (bx + boardW);
    fillQuad(ctx, outerEdgeX, by, outerEdgeX + sideSign * depthW, by + depthW * 0.35, outerEdgeX + sideSign * depthW, by + boardH + depthW * 0.35, outerEdgeX, by + boardH, '#090117');
    fillQuad(ctx, bx, by, bx + boardW, by, bx + boardW + (sideSign > 0 ? depthW : 0), by - depthW * 0.22, bx + (sideSign < 0 ? -depthW : 0), by - depthW * 0.22, '#2b0959');

    ctx.fillStyle = '#14042e';
    ctx.fillRect(bx, by, boardW, boardH);
    ctx.strokeStyle = '#ff2a85';
    ctx.lineWidth = MathUtil.clamp(unit * 0.015, 0.75, 10);
    ctx.strokeRect(bx, by, boardW, boardH);

    if (boardH >= 2.6 && boardH < 900) {
      const textAlpha = MathUtil.clamp((boardH - 2.6) / 2.2, 0, 1);
      drawWorldSignText(
        ctx,
        'billboard_turbo90',
        'TURBO 90',
        '#ffbe0b',
        destX,
        by + boardH * 0.50,
        boardH * 0.36,
        boardW * 0.84,
        textAlpha
      );
    }
  } else if (sprite.type === 'chevron_left' || sprite.type === 'chevron_right') {
    const signW = unit * 0.22;
    const signH = unit * 0.18;
    const legH = unit * 0.22;
    const sx = destX - signW * 0.5;
    const sy = destY - legH - signH;
    const depthW = Math.max(1.5, signW * 0.10);
    const sideSign = sprite.offset < 0 ? -1 : 1;

    if (drawShadow && unit >= 10) {
      fillQuad(ctx, sx, destY, sx + signW, destY, sx + signW, destY + unit * 0.14, sx, destY + unit * 0.14, 'rgba(6, 2, 16, 0.38)');
    }

    ctx.fillStyle = '#6c757d';
    ctx.fillRect(destX - Math.max(1.5, signW * 0.08), destY - legH, Math.max(3, signW * 0.16), legH);

    const outerEdgeX = sideSign < 0 ? sx : (sx + signW);
    fillQuad(ctx, outerEdgeX, sy, outerEdgeX + sideSign * depthW, sy + depthW * 0.35, outerEdgeX + sideSign * depthW, sy + signH + depthW * 0.35, outerEdgeX, sy + signH, '#090117');

    ctx.fillStyle = '#140326';
    ctx.fillRect(sx, sy, signW, signH);
    ctx.strokeStyle = '#ffbe0b';
    ctx.lineWidth = MathUtil.clamp(unit * 0.012, 1.2, 8);
    ctx.strokeRect(sx, sy, signW, signH);

    const dir = sprite.type === 'chevron_right' ? 1 : -1;
    ctx.strokeStyle = '#ff2a85';
    ctx.lineWidth = MathUtil.clamp(signH * 0.16, 2, 18);
    ctx.beginPath();
    ctx.moveTo(destX - dir * signW * 0.18, sy + signH * 0.24);
    ctx.lineTo(destX + dir * signW * 0.18, sy + signH * 0.50);
    ctx.lineTo(destX - dir * signW * 0.18, sy + signH * 0.76);
    ctx.stroke();
  }

  ctx.globalAlpha = prevAlpha;
  if (needsClip) ctx.restore();
}

/**
 * Периферийные неоновые штрихи рассекаемого воздуха на максимальной скорости (> 275 км/ч) или в слипстриме.
 * Не заходят в центральную зону обзора дороги и рисуются за один пакетный stroke().
 */
export function renderSpeedLines(ctx) {
  if (state.gameState !== STATE.PLAYING || state.isPaused) return;

  const currentKmh = (Math.max(0, state.speed) / MAX_SPEED) * BASE_MAX_KMH;
  const minKmh = SYNTHWAVE_CONFIG.speedLinesMinKmh;
  if (!state.isSlipstreaming && currentKmh < minKmh) return;

  const speedIntensity = state.isSlipstreaming
    ? 0.92
    : MathUtil.clamp((currentKmh - minKmh) / Math.max(1, BASE_MAX_KMH - minKmh), 0, 1);
  if (speedIntensity <= 0.02) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const quality = state.fxQualityScale || 1.0;
  const lineCount = Math.min(
    SPEED_LINE_ANGLES.length,
    Math.max(4, Math.round(SYNTHWAVE_CONFIG.speedLinesCount * quality))
  );

  const vanishX = LOGICAL_WIDTH * 0.5 - state.cameraLagX * 45;
  const vanishY = LOGICAL_HEIGHT * 0.48 + state.cameraPitch;
  const maxR = Math.hypot(LOGICAL_WIDTH * 0.55, LOGICAL_HEIGHT * 0.55);
  const timePhase = state.animClockMs * 0.0055 * (0.8 + speedIntensity * 0.7);

  ctx.save();
  ctx.lineWidth = state.isSlipstreaming ? 1.8 : 1.4;
  ctx.lineCap = 'round';
  ctx.strokeStyle = state.isSlipstreaming
    ? `rgba(57, 255, 20, ${(0.34 * speedIntensity).toFixed(2)})`
    : `rgba(0, 240, 255, ${(0.28 * speedIntensity).toFixed(2)})`;

  ctx.beginPath();
  for (let i = 0; i < lineCount; i++) {
    const ang = SPEED_LINE_ANGLES[i];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    // Циклическое вылетание штриха только во внешней периферийной зоне (от 0.62 до 1.05 maxR)
    const phase = (timePhase + i * 0.37) % 1;
    const r0 = maxR * (0.62 + phase * 0.34);
    const len = maxR * (0.08 + speedIntensity * 0.09);
    const r1 = r0 + len;

    ctx.moveTo(vanishX + cosA * r0, vanishY + sinA * r0);
    ctx.lineTo(vanishX + cosA * r1, vanishY + sinA * r1);
  }
  ctx.stroke();
  ctx.restore();
}