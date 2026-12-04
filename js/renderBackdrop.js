import {
  LOGICAL_HEIGHT,
  SEGMENT_LENGTH,
  CAMERA_HEIGHT,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z
} from './config.js';
import { MathUtil } from './utils.js';
import {
  state,
  findSegment,
  getSunX,
  getActiveRenderProfile,
  SUN_HORIZON_MARGIN_PX
} from './state.js';
import { fillQuad } from './renderCore.js';

// Внешняя кромка воды на прибрежном шоссе (используется также при отрисовке берегового откоса в renderRoad.js)
export const OCEAN_SHORE_NORM = 2.66;

// Размеры кэшируемых offscreen-тайлов фона и небесных тел
const MOUNTAIN_TILE_W = 640;
const MOUNTAIN_TILE_H = 112;
const HIGHWAY_CITY_W = 640;
const HIGHWAY_CITY_H = 68;
const CIRCUIT_SKYLINE_W = 640;
const CIRCUIT_SKYLINE_FAR_H = 112;
const CIRCUIT_SKYLINE_NEAR_H = 132;
const SUN_RADIUS = 88;
const SUN_SPRITE_HALF = Math.ceil(SUN_RADIUS * 2.15);
const SUN_SPRITE_SIZE = SUN_SPRITE_HALF * 2;
const SKY_LUT_H = 256;
const OCEAN_GLOW_W = 256;
const OCEAN_GLOW_H = 128;

// Шаг 3D-гребней волн на ровном океане (кратен 2 * SEGMENT_LENGTH для бесшовного цикла на стыке круга)
const OCEAN_WAVE_STEP_Z = SEGMENT_LENGTH * 2;

// 4 фазовых сдвига для пакетного мерцания звёзд (2..4 смены globalAlpha вместо 65 за кадр)
const STAR_PHASE_OFFSETS = Object.freeze([0.0, 1.5708, 3.1416, 4.7124]);

// Предрасчитанный цвет дальнего мыса (#15082e с наложенной дымкой rgba(26, 9, 52, 0.68) за 1 draw call)
const HORIZON_COAST_CLOSED_COLOR = '#180932';

// Предрасчитанные LUT-таблицы искрящихся бликов волн и ночной ряби (0 строковых аллокаций в кадре)
const OCEAN_GLINT_CORE_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 242, 186, ${(i * 0.056).toFixed(3)})`)
);
const OCEAN_GLINT_PINK_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 128, 194, ${(i * 0.042).toFixed(3)})`)
);
const OCEAN_RIPPLE_LUT = Object.freeze(
  Array.from({ length: 12 }, (_, i) => `rgba(56, 214, 255, ${(i * 0.022).toFixed(3)})`)
);

// Offscreen-кэши слоёв неба, объединённой панорамы шоссе (горы + далёкий город) и плоского океана
let skyLutCanvas = null;
let nightSkyLutCanvas = null;
let sunSpriteCanvas = null;
let highwayPanoramaCanvas = null;
let circuitSkylineFarCanvas = null;
let circuitSkylineNearCanvas = null;
let oceanLutCanvas = null;
let oceanSunGlowCanvas = null;
let oceanHorizonMistCanvas = null;

// Кэш постоянного уровня моря для текущей трассы (чуть ниже минимальной высоты полотна)
let cachedSeaTrackRef = null;
let cachedSeaTrackLen = 0;
let cachedSeaLevelY = -140;

/**
 * Отрисовка далёкого мегаполиса шоссе на переданный контекст панорамы (запекается 1 раз поверх скал,
 * исключая отдельный полноширинный проход альфа-композитинга города на каждом кадре)
 */
function bakeHighwayCityOntoPanorama(pctx, offsetY) {
  const c = document.createElement('canvas');
  c.width = HIGHWAY_CITY_W;
  c.height = HIGHWAY_CITY_H;
  const cctx = c.getContext('2d');
  if (!cctx) return;

  const baseY = HIGHWAY_CITY_H;

  const cityGlow = cctx.createLinearGradient(0, baseY - 60, 0, baseY);
  cityGlow.addColorStop(0.00, 'rgba(255, 42, 133, 0)');
  cityGlow.addColorStop(0.55, 'rgba(255, 58, 152, 0.28)');
  cityGlow.addColorStop(1.00, 'rgba(0, 230, 255, 0.26)');
  cctx.fillStyle = cityGlow;
  cctx.fillRect(0, baseY - 60, HIGHWAY_CITY_W, 60);

  let bx = 0;
  let bIdx = 0;
  while (bx < HIGHWAY_CITY_W) {
    const rawW = 10 + ((bIdx * 5 + 3) % 7);
    const drawW = Math.min(rawW, HIGHWAY_CITY_W - bx);
    const wave =
      Math.sin((bx / HIGHWAY_CITY_W) * Math.PI * 6) * 10 +
      Math.cos((bx / HIGHWAY_CITY_W) * Math.PI * 10) * 6;
    const h = Math.round(MathUtil.clamp(32 + wave + ((bIdx * 13) % 17), 18, 56));
    const by = baseY - h;

    cctx.fillStyle = '#220d52';
    cctx.fillRect(bx, by, drawW, h);

    cctx.fillStyle = bIdx % 2 === 0 ? 'rgba(255, 72, 165, 0.36)' : 'rgba(0, 240, 255, 0.32)';
    cctx.fillRect(bx, by, drawW, 1);

    cctx.fillStyle = bIdx % 2 === 0 ? 'rgba(255, 198, 42, 0.40)' : 'rgba(128, 244, 255, 0.38)';
    for (let wy = by + 3; wy < baseY - 12; wy += 4) {
      for (let wx = bx + 2; wx < bx + drawW - 2; wx += 3) {
        if ((wx + wy + bIdx) % 3 === 0) {
          cctx.fillRect(wx, wy, 1.4, 1.5);
        }
      }
    }

    bx += drawW + (bIdx % 3 === 0 ? 1 : 0);
    bIdx++;
  }

  let fx = 0;
  let fIdx = 0;
  while (fx < HIGHWAY_CITY_W) {
    const rawW = 8 + ((fIdx * 3 + 2) % 7);
    const drawW = Math.min(rawW, HIGHWAY_CITY_W - fx);
    const wave =
      Math.sin((fx / HIGHWAY_CITY_W) * Math.PI * 8 + 0.8) * 11 +
      Math.cos((fx / HIGHWAY_CITY_W) * Math.PI * 14) * 5;
    const h = Math.round(MathUtil.clamp(28 + wave + ((fIdx * 11) % 16), 15, 53));
    const by = baseY - h;

    cctx.fillStyle = '#11062e';
    cctx.fillRect(fx, by, drawW, h);

    const trimRoll = fIdx % 3;
    cctx.fillStyle = trimRoll === 0
      ? 'rgba(0, 245, 255, 0.86)'
      : (trimRoll === 1 ? 'rgba(255, 62, 154, 0.86)' : 'rgba(255, 206, 48, 0.82)');
    cctx.fillRect(fx, by, drawW, 1.3);

    if (h >= 38 && drawW >= 9 && fIdx % 3 !== 2) {
      const spireH = 5 + (fIdx % 6);
      const sx = fx + drawW * 0.5;
      cctx.fillStyle = '#3b1d78';
      cctx.fillRect(sx - 0.5, by - spireH, 1, spireH);
      cctx.fillStyle = fIdx % 2 === 0 ? '#ff3b9a' : '#00f5ff';
      cctx.fillRect(sx - 1.1, by - spireH - 1.1, 2.2, 2.2);
    }

    const winColor = trimRoll === 0
      ? 'rgba(64, 246, 255, 0.88)'
      : (trimRoll === 1 ? 'rgba(255, 212, 64, 0.86)' : 'rgba(255, 118, 196, 0.84)');
    const altColor = trimRoll === 0
      ? 'rgba(255, 232, 148, 0.84)'
      : 'rgba(130, 248, 255, 0.84)';

    let row = 0;
    for (let wy = by + 3; wy < baseY - 3; wy += 3.5, row++) {
      let col = 0;
      for (let wx = fx + 1.5; wx <= fx + drawW - 2.8; wx += 2.8, col++) {
        const seed = (row * 5 + col * 3 + fIdx * 7) % 7;
        if (seed !== 0 && seed !== 4) {
          cctx.fillStyle = seed === 6 ? altColor : winColor;
          cctx.fillRect(wx, wy, 1.5, 1.8);
        }
      }
    }

    fx += drawW + (fIdx % 4 === 0 ? 1 : 0);
    fIdx++;
  }

  const baseMist = cctx.createLinearGradient(0, baseY - 10, 0, baseY);
  baseMist.addColorStop(0.0, 'rgba(26, 9, 52, 0)');
  baseMist.addColorStop(1.0, 'rgba(26, 9, 52, 0.36)');
  cctx.fillStyle = baseMist;
  cctx.fillRect(0, baseY - 10, HIGHWAY_CITY_W, 10);

  pctx.drawImage(c, 0, offsetY);
}

/**
 * Однократная генерация offscreen-текстур закатного и ночного неба, ретро-солнца со сквозными прорезями,
 * объединённой панорамы гор и города на шоссе, кругового ночного мегаполиса и ровного океана.
 */
function ensureBackdropCaches() {
  if (
    skyLutCanvas &&
    nightSkyLutCanvas &&
    sunSpriteCanvas &&
    highwayPanoramaCanvas &&
    circuitSkylineFarCanvas &&
    circuitSkylineNearCanvas &&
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

    // 3+4. Единая предзапечённая панорама горных хребтов + далёкого мегаполиса (640 × 112 px, бесшовный тайл):
    // объединяет оба синхронных слоя горизонта в 1 текстуру, сокращая число drawImage и overdraw вдвое
    if (!highwayPanoramaCanvas) {
      const mc = document.createElement('canvas');
      mc.width = MOUNTAIN_TILE_W;
      mc.height = MOUNTAIN_TILE_H;
      const mctx = mc.getContext('2d');
      if (mctx) {
        const baseY = MOUNTAIN_TILE_H;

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
          mctx.fillStyle = 'rgba(72, 20, 118, 0.42)';
          mctx.beginPath();
          mctx.moveTo(fc.px, topY);
          mctx.lineTo(fc.lx, baseY - fc.ly);
          mctx.lineTo(fc.mx, baseY);
          mctx.closePath();
          mctx.fill();

          mctx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
          mctx.lineWidth = 1;
          mctx.beginPath();
          mctx.moveTo(fc.px, topY);
          mctx.lineTo(fc.mx, baseY);
          mctx.stroke();
        }

        mctx.strokeStyle = 'rgba(0, 240, 255, 0.32)';
        mctx.lineWidth = 1.2;
        mctx.beginPath();
        for (let i = 0; i < frontRidge.length; i++) {
          if (i === 0) mctx.moveTo(frontRidge[i][0], baseY - frontRidge[i][1]);
          else mctx.lineTo(frontRidge[i][0], baseY - frontRidge[i][1]);
        }
        mctx.stroke();

        // Впекаем панораму прибрежного города поверх подножия гор (сдвиг 43px соответствует cityTopY - mountainTopY)
        bakeHighwayCityOntoPanorama(mctx, MOUNTAIN_TILE_H - HIGHWAY_CITY_H - 1);
      }
      highwayPanoramaCanvas = mc;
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
      gc.width = OCEAN_GLOW_W;
      gc.height = OCEAN_GLOW_H;
      const gctx = gc.getContext('2d');
      if (gctx) {
        const cx = OCEAN_GLOW_W * 0.5;
        for (let y = 0; y < OCEAN_GLOW_H; y++) {
          const t = y / (OCEAN_GLOW_H - 1);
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

    // 7. Дальний круговой горизонт мегаполиса для ночного кольцевого режима (640 × 112 px)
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

    // 8. Ближний круговой горизонт небоскрёбов с окнами и неоном для ночного кольцевого режима (640 × 132 px)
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
  } catch (e) {
    skyLutCanvas = null;
    nightSkyLutCanvas = null;
    sunSpriteCanvas = null;
    highwayPanoramaCanvas = null;
    circuitSkylineFarCanvas = null;
    circuitSkylineNearCanvas = null;
    oceanLutCanvas = null;
    oceanSunGlowCanvas = null;
    oceanHorizonMistCanvas = null;
  }
}

/**
 * Рисует горизонтально зацикленный offscreen-тайл только в пределах видимого окна [-marginX .. logicalWidth + marginX]
 */
function drawTiledLayer(ctx, tileCanvas, tileW, shiftPx, topY, logicalWidth, marginX) {
  let x = -shiftPx;
  if (x > -marginX) x -= tileW;
  const maxX = logicalWidth + marginX;
  while (x < maxX) {
    ctx.drawImage(tileCanvas, x, topY);
    x += tileW;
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
 * Отрисовка одной 3D-перспективной линии волн строго в пределах видимого окна воды [leftEdge .. rightEdge] × [horizonY .. visBottom]
 */
function drawFlatOceanWaveRow(
  ctx,
  waveId,
  camZ,
  camAboveSea,
  horizonY,
  visBottom,
  leftEdge,
  rightEdge,
  sunX,
  waveTime,
  oceanSpanH,
  isLowTier
) {
  const halfH = LOGICAL_HEIGHT * 0.5;
  const scale = state.activeCameraDepth / camZ;
  const wy = horizonY + scale * camAboveSea * halfH;
  if (wy <= horizonY + 1.2 || wy > visBottom) return;

  const dy = wy - horizonY;
  const yFrac = MathUtil.clamp(dy / Math.max(1, oceanSpanH), 0, 1);
  const depthT = 1 - yFrac;
  const farFade = MathUtil.clamp(dy / 20, 0, 1);
  if (farFade <= 0.04) return;

  const glintH = MathUtil.clamp(0.85 + yFrac * 3.6, 0.85, 4.2);

  const hash1 = Math.sin(waveId * 1.73 + waveTime * 2.5);
  const hash2 = Math.cos(waveId * 2.89 - waveTime * 1.8);

  // Золото-кремовый искрящийся блик на гребне волны под солнцем (ограничен правой границей видимой воды)
  const goldHalf = MathUtil.lerp(280, 74, depthT);
  const goldL = Math.max(leftEdge, sunX - goldHalf);
  const goldR = Math.min(rightEdge, sunX + goldHalf);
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

  // На профиле Low оставляем только главные золотые блики
  if (isLowTier) return;

  // Вторичный розовый закатный блик чуть шире оси солнца
  const pinkHalf = MathUtil.lerp(420, 128, depthT);
  const pinkL = Math.max(leftEdge, sunX - pinkHalf);
  const pinkR = Math.min(rightEdge, sunX + pinkHalf);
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
    const ripRightLimit = Math.min(rightEdge - 6, pinkL + 70);
    const ripSpan = Math.max(0, ripRightLimit - leftEdge);
    if (ripSpan > 36) {
      const rWave = 0.5 + 0.5 * Math.sin(waveId * 2.13 - waveTime * 1.6);
      const rW = MathUtil.lerp(72, 16, depthT);
      const rx = leftEdge + ripSpan * (0.10 + 0.78 * rWave);
      const drawW = Math.min(rW, rightEdge - rx - 2);
      if (drawW > 1.5) {
        const ripIdx = MathUtil.clamp(Math.round(9 * yFrac * farFade), 1, 11);
        ctx.fillStyle = OCEAN_RIPPLE_LUT[ripIdx];
        ctx.fillRect(rx, wy, drawW, Math.max(0.85, glintH * 0.65));
      }
    }
  }
}

/**
 * Отрисовка плоского ночного океана строго в пределах видимого прямоугольника [leftEdge .. rightEdge] × [horizonY .. visBottom].
 * Исключает холостую заливку воды, солнечного ореола и волн под той частью экрана, которую перекрывают пляж и дорога.
 */
function renderFlatOcean(ctx, horizonY, cameraWorldY, profile, marginX, oceanMaxX, oceanMaxY) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const isLowTier = profile.tier === 'low';
  const oceanBottom = LOGICAL_HEIGHT + (profile.enableCameraRoll ? 84 : 24);
  const oceanSpanH = Math.max(24, oceanBottom - horizonY);

  const leftEdge = -marginX;
  const rightEdge = Number.isFinite(oceanMaxX)
    ? Math.min(LOGICAL_WIDTH + marginX, oceanMaxX)
    : (LOGICAL_WIDTH + marginX);
  // При активном вращении камеры (High/Ultra) сохраняем нижний запас углов, на Low/Medium отсекаем по точной границе суши
  const visBottom = (marginX === 0 && Number.isFinite(oceanMaxY))
    ? Math.min(oceanBottom, oceanMaxY)
    : oceanBottom;

  const visW = rightEdge - leftEdge;
  const visH = visBottom - horizonY;
  if (visW <= 0.5 || visH <= 0.5) return;

  const vRatio = MathUtil.clamp(visH / oceanSpanH, 0.01, 1.0);
  const seaLevelY = getTrackSeaLevelY();
  const camAboveSea = Math.max(CAMERA_HEIGHT * 0.7, cameraWorldY - seaLevelY);

  // 1. Ночной градиент воды с пропорциональной выборкой по высоте (без сжатия оттенков при отсечении низа)
  if (oceanLutCanvas) {
    if (vRatio < 0.999) {
      const srcH = Math.max(1, vRatio * SKY_LUT_H);
      ctx.drawImage(oceanLutCanvas, 0, 0, 2, srcH, leftEdge, horizonY, visW, visH);
    } else {
      ctx.drawImage(oceanLutCanvas, leftEdge, horizonY, visW, oceanSpanH);
    }
  } else {
    ctx.fillStyle = '#070d2e';
    ctx.fillRect(leftEdge, horizonY, visW, visH);
  }

  // 2. Перспективный конус солнечного отсвета с аппаратной подрезкой строго по видимому окну воды (0 овердроу под дорогой)
  const sunX = getSunX();
  const drawSunGlow = oceanSunGlowCanvas && (!isLowTier || (state.fxQualityScale || 1.0) >= 0.65);
  if (drawSunGlow) {
    const glowW = Math.max(680, LOGICAL_WIDTH * 0.92);
    const glowLeft = sunX - glowW * 0.5;
    const drawL = Math.max(leftEdge, glowLeft);
    const drawR = Math.min(rightEdge, glowLeft + glowW);
    const drawW = drawR - drawL;

    if (drawW > 1.0) {
      if (drawW < glowW - 0.5 || vRatio < 0.999) {
        const srcX = ((drawL - glowLeft) / glowW) * OCEAN_GLOW_W;
        const srcW = Math.max(1, (drawW / glowW) * OCEAN_GLOW_W);
        const srcH = Math.max(1, vRatio * OCEAN_GLOW_H);
        ctx.drawImage(oceanSunGlowCanvas, srcX, 0, srcW, srcH, drawL, horizonY, drawW, visH);
      } else {
        ctx.drawImage(oceanSunGlowCanvas, glowLeft, horizonY, glowW, oceanSpanH);
      }
    }
  }

  // 3. На профиле Low пропускаем весь цикл волн за O(1), если золотая дорожка солнца находится правее видимой воды
  if (isLowTier && (sunX - 280 >= rightEdge || sunX + 280 <= leftEdge)) {
    return;
  }

  // Перспективные ряды бликов волн начинаются строго от видимой нижней кромки воды visBottom (а не от низа экрана)
  const trackLength = state.trackLength;
  const totalWaves = trackLength > 0 ? Math.max(1, Math.round(trackLength / OCEAN_WAVE_STEP_Z)) : 1000;
  const halfH = LOGICAL_HEIGHT * 0.5;
  const bottomDy = Math.max(6, visH);
  const minCamZ = Math.max(120, (state.activeCameraDepth * camAboveSea * halfH) / bottomDy);
  const waveTime = state.animClockMs * 0.0022;
  const waveMult = profile.oceanWaveMult || 1.0;

  const firstNearIdx = Math.floor((state.position + minCamZ) / OCEAN_WAVE_STEP_Z);
  const nearStep = isLowTier ? 2 : 1;
  const nearCount = Math.max(4, Math.round(34 * waveMult / nearStep));

  for (let k = 0; k < nearCount; k++) {
    const rawIdx = firstNearIdx + k * nearStep;
    const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
    if (camZ < 80) continue;
    const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
    drawFlatOceanWaveRow(
      ctx, waveId, camZ, camAboveSea, horizonY, visBottom, leftEdge, rightEdge, sunX, waveTime, oceanSpanH, isLowTier
    );
  }

  const midStartIdx = Math.ceil((firstNearIdx + nearCount * nearStep) / 3) * 3;
  const midCount = Math.max(3, Math.round(16 * waveMult));
  for (let k = 0; k < midCount; k++) {
    const rawIdx = midStartIdx + k * 3;
    const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
    const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
    drawFlatOceanWaveRow(
      ctx, waveId, camZ, camAboveSea, horizonY, visBottom, leftEdge, rightEdge, sunX, waveTime, oceanSpanH, isLowTier
    );
  }

  if (!isLowTier) {
    const farStartIdx = Math.ceil((midStartIdx + midCount * 3) / 9) * 9;
    const farCount = Math.max(3, Math.round(10 * waveMult));
    for (let k = 0; k < farCount; k++) {
      const rawIdx = farStartIdx + k * 9;
      const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
      const waveId = ((rawIdx % totalWaves) + totalWaves) % totalWaves;
      drawFlatOceanWaveRow(
        ctx, waveId, camZ, camAboveSea, horizonY, visBottom, leftEdge, rightEdge, sunX, waveTime, oceanSpanH, false
      );
    }
  }

  // 4. Мягкая сумеречная дымка у линии горизонта океана (только по видимой ширине воды)
  if (!isLowTier && oceanHorizonMistCanvas) {
    const mistH = Math.min(22, visH);
    if (mistH > 1) {
      ctx.drawImage(oceanHorizonMistCanvas, leftEdge, horizonY, visW, mistH);
    }
  }
}

/**
 * Пакетная отрисовка мерцающих звёзд без деления по модулю в цикле.
 */
function renderStarsBatched(ctx, logicalWidth, horizonY, isCircuit, isLowTier) {
  const stars = state.stars;
  const starCount = stars.length;
  if (!starCount) return;

  const now = state.animClockMs * 0.002;
  const starSpanX = logicalWidth + SUN_HORIZON_MARGIN_PX * 2;
  const starSpanY = Math.max(40, horizonY) * (isCircuit ? 1.38 : 1.0);
  const skyShift = state.skyOffset * 0.5;
  const prevAlpha = ctx.globalAlpha;

  ctx.fillStyle = isCircuit ? '#e8f4ff' : '#ffffff';

  if (isLowTier) {
    // На профиле Low прореживаем звёзды вдвое (шаг 4 в 2 фазах = 33 звезды за 2 вызова fill)
    const baseA = isCircuit ? 0.58 : 0.50;
    const ampA = isCircuit ? 0.36 : 0.42;
    for (let b = 0; b < 2; b++) {
      ctx.globalAlpha = prevAlpha * (baseA + ampA * Math.sin(now + STAR_PHASE_OFFSETS[b * 2]));
      ctx.beginPath();
      for (let i = b * 2; i < starCount; i += 4) {
        const s = stars[i];
        let frac = s.x - skyShift;
        frac -= Math.floor(frac);
        const sx = -SUN_HORIZON_MARGIN_PX + frac * starSpanX;
        if (sx < -4 || sx > logicalWidth + 4) continue;
        const sy = s.y * starSpanY;
        if (sy > horizonY - 2) continue;
        const sz = s.r * 1.6;
        ctx.rect(sx, sy, sz, sz);
      }
      ctx.fill();
    }
  } else {
    const baseA = isCircuit ? 0.55 : 0.45;
    const ampA = isCircuit ? 0.45 : 0.55;
    for (let b = 0; b < 4; b++) {
      ctx.globalAlpha = prevAlpha * (baseA + ampA * Math.sin(now + STAR_PHASE_OFFSETS[b]));
      ctx.beginPath();
      for (let i = b; i < starCount; i += 4) {
        const s = stars[i];
        let frac = s.x - skyShift;
        frac -= Math.floor(frac);
        const sx = -SUN_HORIZON_MARGIN_PX + frac * starSpanX;
        if (sx < -4 || sx > logicalWidth + 4) continue;
        const sy = s.y * starSpanY;
        if (sy > horizonY - 2) continue;
        const sz = s.r * 1.6;
        ctx.rect(sx, sy, sz, sz);
      }
      ctx.fill();
    }
  }

  ctx.globalAlpha = prevAlpha;
}

/**
 * Отрисовка неба, мерцающих звёзд, закатного солнца + единой панорамы гор/города + усечённого по береговой кромке океана
 * (на шоссе) или глубокой звёздной ночи с круговой панорамой мегаполиса (в кольцевом режиме).
 */
export function renderBackground(ctx, cameraWorldY = null, oceanMaxX = Infinity, oceanMaxY = Infinity) {
  ensureBackdropCaches();

  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const marginX = profile.enableCameraRoll ? 48 : 0;
  const topPad = profile.enableCameraRoll ? 64 : 0;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const isCircuit = state.gameMode === 'circuit';

  const activeSkyLut = isCircuit ? nightSkyLutCanvas : skyLutCanvas;
  if (activeSkyLut) {
    ctx.drawImage(activeSkyLut, -marginX, -topPad, LOGICAL_WIDTH + marginX * 2, Math.max(16, horizonY + topPad + 6));
  } else {
    ctx.fillStyle = isCircuit ? '#07041c' : '#1d0642';
    ctx.fillRect(-marginX, -topPad, LOGICAL_WIDTH + marginX * 2, Math.max(16, horizonY + topPad + 6));
  }

  renderStarsBatched(ctx, LOGICAL_WIDTH, horizonY, isCircuit, isLowTier);

  // Кольцевой режим: чистое ночное звёздное небо и круговая панорама ночного мегаполиса
  if (isCircuit) {
    if (!isLowTier && circuitSkylineFarCanvas) {
      let farShift = (state.hillOffset * CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W;
      if (farShift < 0) farShift += CIRCUIT_SKYLINE_W;
      const farTopY = horizonY - CIRCUIT_SKYLINE_FAR_H + 4;
      drawTiledLayer(ctx, circuitSkylineFarCanvas, CIRCUIT_SKYLINE_W, farShift, farTopY, LOGICAL_WIDTH, marginX);
    }

    if (circuitSkylineNearCanvas) {
      let nearShift = (state.cityOffset * CIRCUIT_SKYLINE_W) % CIRCUIT_SKYLINE_W;
      if (nearShift < 0) nearShift += CIRCUIT_SKYLINE_W;
      const nearTopY = horizonY - CIRCUIT_SKYLINE_NEAR_H + 4;
      drawTiledLayer(ctx, circuitSkylineNearCanvas, CIRCUIT_SKYLINE_W, nearShift, nearTopY, LOGICAL_WIDTH, marginX);
    }

    ctx.fillStyle = '#0f0b1f';
    ctx.fillRect(-marginX, horizonY, LOGICAL_WIDTH + marginX * 2, LOGICAL_HEIGHT - horizonY + (profile.enableCameraRoll ? 84 : 24));
    return;
  }

  // Шоссейные режимы: закатное солнце, объединённая панорама гор+города за 1 проход и отсечённый по берегу океан
  const sunX = getSunX();
  const sunY = horizonY - 26;
  if (sunSpriteCanvas && sunX + SUN_SPRITE_HALF > -marginX && sunX - SUN_SPRITE_HALF < LOGICAL_WIDTH + marginX) {
    ctx.drawImage(sunSpriteCanvas, sunX - SUN_SPRITE_HALF, sunY - SUN_SPRITE_HALF);
  }

  if (highwayPanoramaCanvas) {
    let mShift = (state.hillOffset * MOUNTAIN_TILE_W) % MOUNTAIN_TILE_W;
    if (mShift < 0) mShift += MOUNTAIN_TILE_W;
    const panoramaTopY = horizonY - MOUNTAIN_TILE_H + 4;
    drawTiledLayer(ctx, highwayPanoramaCanvas, MOUNTAIN_TILE_W, mShift, panoramaTopY, LOGICAL_WIDTH, marginX);
  }

  renderFlatOcean(ctx, horizonY, resolveCameraWorldY(cameraWorldY), profile, marginX, oceanMaxX, oceanMaxY);
}

/**
 * Бесшовное смыкание дальней береговой линии и суши от границы activeDrawDistance до линии горизонта horizonY.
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

  const dxSeg = MathUtil.clamp((x2 - farSeg.p1.screen.x) * 6, -90, 90);
  const horizonShoreX = MathUtil.clamp(shoreX2 + dxSeg, -48, rightEdge);

  if (Math.min(shoreX2, horizonShoreX) < rightEdge) {
    fillQuad(
      ctx,
      shoreX2, seaY2,
      rightEdge, seaY2,
      rightEdge, horizonY,
      horizonShoreX, horizonY,
      HORIZON_COAST_CLOSED_COLOR
    );
  }
}