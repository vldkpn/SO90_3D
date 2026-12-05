/**
 * Математические, угловые, цветовые и вспомогательные утилиты.
 */

const TAU = Math.PI * 2;
const MAX_SHADE_BASE_COLORS = 128;
const MAX_SHADE_FACTOR_INDEX = 300;
const shadeCache = new Map();

/**
 * Компактный полифилл CanvasRenderingContext2D.prototype.roundRect для старых браузеров.
 */
export function initCanvasPolyfills() {
  if (typeof CanvasRenderingContext2D === 'undefined' || CanvasRenderingContext2D.prototype.roundRect) {
    return;
  }
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, radii = 0) {
    const sw = Math.max(0, w);
    const sh = Math.max(0, h);
    const maxR = Math.min(sw, sh) * 0.5;
    const list = Array.isArray(radii) ? radii : [radii];
    if (!list.length) return this;

    const clampR = (val) => Math.max(0, Math.min(Number(val) || 0, maxR));
    const tl = clampR(list[0]);
    const tr = clampR(list.length > 1 ? list[1] : list[0]);
    const br = clampR(list.length > 2 ? list[2] : list[0]);
    const bl = clampR(list.length > 3 ? list[3] : (list.length > 1 ? list[1] : list[0]));

    this.moveTo(x + tl, y);
    this.arcTo(x + sw, y, x + sw, y + sh, tr);
    this.arcTo(x + sw, y + sh, x, y + sh, br);
    this.arcTo(x, y + sh, x, y, bl);
    this.arcTo(x, y, x + sw, y, tl);
    this.closePath();
    return this;
  };
}

/**
 * Разбирает цвет #RRGGBB один раз и сохраняет базовые каналы и массив оттенков в двухуровневом кэше.
 */
function getParsedHexEntry(hex) {
  if (typeof hex !== 'string') return null;
  let entry = shadeCache.get(hex);
  if (entry) return entry;

  const clean = hex.charCodeAt(0) === 35 ? hex.slice(1) : hex;
  if (clean.length !== 6) return null;
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return null;

  entry = {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
    shades: []
  };
  if (shadeCache.size >= MAX_SHADE_BASE_COLORS) {
    shadeCache.delete(shadeCache.keys().next().value);
  }
  shadeCache.set(hex, entry);
  return entry;
}

export const MathUtil = {
  clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  },

  lerp(a, b, t) {
    return a + (b - a) * t;
  },

  /**
   * Зацикливает значение в полуинтервале [0, max) с быстрым выходом без деления по модулю.
   */
  wrap(val, max) {
    if (!(max > 0)) return 0;
    if (val >= 0 && val < max) return val + 0;
    const r = val % max;
    return r < 0 ? r + max : r + 0;
  },

  /**
   * Возвращает дробную позицию внутри шага total в диапазоне [0, 1) за 1 операцию % вместо 2.
   */
  percentRemaining(n, total) {
    if (!(total > 0)) return 0;
    const r = n % total;
    return (r < 0 ? r + total : r) / total;
  },

  /**
   * Приводит разность углов (в радианах) к кратчайшему интервалу [-PI, PI] без вызовов sin/cos/atan2.
   */
  normalizeAngle(rad) {
    let a = rad % TAU;
    if (a > Math.PI) a -= TAU;
    else if (a < -Math.PI) a += TAU;
    return a;
  },

  randomChoice(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  },

  overlap(x1, w1, x2, w2, percent = 1) {
    return Math.abs(x1 - x2) <= (w1 + w2) * percent * 0.5;
  },

  easeIn(a, b, percent) {
    return a + (b - a) * percent * percent;
  },

  easeInOut(a, b, percent) {
    return a + (b - a) * ((-Math.cos(percent * Math.PI) * 0.5) + 0.5);
  },

  exponentialFog(distance, density) {
    return 1 - Math.exp(-distance * distance * density);
  },

  expSmoothing(rate, dt) {
    return 1 - Math.exp(-rate * dt);
  },

  /**
   * Осветляет или затемняет базовый #hex-цвет с квантованием шага 0.01 и нулевыми аллокациями при попадании в кэш.
   */
  shadeHex(hex, factor) {
    const entry = getParsedHexEntry(hex);
    if (!entry) return hex;

    const safeFactor = Number.isFinite(factor) ? Math.max(0, factor) : 1;
    const qInt = Math.round(safeFactor * 100);

    if (qInt <= MAX_SHADE_FACTOR_INDEX) {
      const cached = entry.shades[qInt];
      if (cached !== undefined) return cached;
    }

    const qFactor = qInt * 0.01;
    const r = Math.min(255, Math.round(entry.r * qFactor));
    const g = Math.min(255, Math.round(entry.g * qFactor));
    const b = Math.min(255, Math.round(entry.b * qFactor));
    const res = `rgb(${r},${g},${b})`;

    if (qInt <= MAX_SHADE_FACTOR_INDEX) {
      entry.shades[qInt] = res;
    }
    return res;
  },

  /**
   * Линейно смешивает два #hex-цвета в строку rgb(r,g,b) (используется для предрасчёта палитр дымки без овердроу).
   */
  blendHex(hexA, hexB, t) {
    const a = getParsedHexEntry(hexA);
    const b = getParsedHexEntry(hexB);
    if (!a || !b) return hexA;
    const k = Math.max(0, Math.min(1, t));
    const r = Math.round(a.r + (b.r - a.r) * k);
    const g = Math.round(a.g + (b.g - a.g) * k);
    const bl = Math.round(a.b + (b.b - a.b) * k);
    return `rgb(${r},${g},${bl})`;
  }
};

/**
 * Форматирует время заезда в вид MM:SS.CC без лишних промежуточных аллокаций padStart.
 */
export function formatRaceTime(sec) {
  if (!Number.isFinite(sec)) return '00:00.00';
  const totalCs = Math.floor(Math.max(0, sec) * 100 + 1e-6);
  const mins = Math.floor(totalCs / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  const mm = mins < 10 ? `0${mins}` : `${mins}`;
  const ss = secs < 10 ? `0${secs}` : `${secs}`;
  const cc = cs < 10 ? `0${cs}` : `${cs}`;
  return `${mm}:${ss}.${cc}`;
}

/**
 * Кратчайшее знаковое расстояние по замкнутому кольцу [-totalLen/2, +totalLen/2].
 * Быстрый путь обходится без деления по модулю %, когда обе точки уже лежат в пределах половины круга.
 */
export function getShortestTrackDz(fromZ, toZ, totalLen) {
  if (!(totalLen > 0)) return 0;
  let dz = toZ - fromZ;
  const half = totalLen * 0.5;
  if (dz > -half && dz <= half) return dz;

  dz %= totalLen;
  if (dz > half) dz -= totalLen;
  else if (dz <= -half) dz += totalLen;
  return dz;
}

/**
 * Детерминированный ГПСЧ Mulberry32 для воспроизводимой генерации кольцевых трасс по сиду.
 */
export function createSeededRandom(seed) {
  let a = (Number(seed) | 0) >>> 0;
  return function nextSeededRandom() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}