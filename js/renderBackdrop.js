import {
  LOGICAL_HEIGHT,
  SEGMENT_LENGTH,
  CAMERA_HEIGHT,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z
} from './config.js';
import { MathUtil } from './utils.js';
import { state, findSegment, getSunX, getActiveRenderProfile, SUN_HORIZON_MARGIN_PX } from './state.js';
import { fillQuad } from './renderCore.js';

// Внешняя кромка воды на прибрежном шоссе (используется также в renderRoad.js и renderer.js)
export const OCEAN_SHORE_NORM = 2.66;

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
const OCEAN_WAVE_STEP_Z = SEGMENT_LENGTH * 2;

const STAR_PHASE_OFFSETS = Object.freeze([0.0, 1.5708, 3.1416, 4.7124]);
const HORIZON_COAST_CLOSED_COLOR = '#180932';

// Предрасчитанные LUT-таблицы искрящихся бликов волн и ночной ряби (0 аллокаций строк в кадре)
const OCEAN_GLINT_CORE_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 242, 186, ${(i * 0.056).toFixed(3)})`)
);
const OCEAN_GLINT_PINK_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(255, 128, 194, ${(i * 0.042).toFixed(3)})`)
);
const OCEAN_RIPPLE_LUT = Object.freeze(
  Array.from({ length: 12 }, (_, i) => `rgba(56, 214, 255, ${(i * 0.022).toFixed(3)})`)
);

// Компактные плоские массивы вершин гор [x, y, ...] и башен [x, w, h, spire, ...]
const BACK_MOUNTAIN_PTS = Object.freeze([
  0, 34, 38, 42, 78, 28, 116, 48, 164, 62, 202, 54, 242, 74, 286, 58,
  326, 36, 372, 52, 418, 82, 456, 66, 496, 72, 540, 44, 588, 56, 640, 34
]);

const FRONT_MOUNTAIN_PTS = Object.freeze([
  0, 22, 26, 30, 52, 24, 84, 52, 108, 66, 134, 46, 156, 54, 186, 26, 220, 38, 260, 18, 298, 44,
  334, 88, 362, 68, 386, 76, 420, 40, 454, 48, 486, 22, 526, 58, 556, 42, 584, 62, 612, 32, 640, 22
]);

const MOUNTAIN_FACETS = Object.freeze([
  108, 66, 52, 24, 118,
  334, 88, 260, 18, 348,
  386, 76, 356, 54, 396,
  526, 58, 486, 22, 534,
  584, 62, 556, 42, 594
]);

const CIRCUIT_FAR_TOWERS = Object.freeze([
  0, 32, 48, 0, 34, 26, 72, 0, 62, 38, 56, 0, 102, 28, 88, 12, 132, 36, 64, 0, 170, 30, 46, 0,
  204, 40, 78, 0, 246, 26, 94, 14, 276, 34, 58, 0, 314, 42, 68, 0, 358, 28, 84, 0, 390, 36, 52, 0,
  430, 30, 90, 12, 464, 38, 62, 0, 506, 32, 76, 0, 542, 28, 54, 0, 574, 36, 82, 0, 612, 28, 48, 0
]);

const CIRCUIT_NEAR_TOWERS = Object.freeze([
  4, 34, 54, 0, 42, 28, 84, 12, 74, 44, 62, 0, 122, 30, 98, 16, 156, 38, 72, 0, 198, 34, 48, 0,
  236, 42, 90, 10, 282, 28, 66, 0, 314, 46, 104, 18, 364, 32, 58, 0, 400, 38, 82, 0, 442, 30, 94, 14,
  476, 44, 68, 0, 524, 32, 88, 10, 560, 36, 52, 0, 600, 38, 74, 0
]);

let skyLutCanvas = null;
let nightSkyLutCanvas = null;
let sunSpriteCanvas = null;
let highwayPanoramaCanvas = null;
let circuitSkylineFarCanvas = null;
let circuitSkylineNearCanvas = null;
let oceanLutCanvas = null;
let oceanSunGlowCanvas = null;
let oceanHorizonMistCanvas = null;

let cachedSeaTrackRef = null;
let cachedSeaFirstSeg = null;
let cachedSeaTrackLen = 0;
let cachedSeaLevelY = -140;

function bakeVerticalGradientCanvas(height, stops) {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = height;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createLinearGradient(0, 0, 0, height);
    for (let i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
    g.fillStyle = grad;
    g.fillRect(0, 0, 2, height);
  }
  return c;
}

function traceRidge(ctx, baseY, flatPts, closeToBase) {
  ctx.beginPath();
  if (closeToBase) ctx.moveTo(0, baseY);
  for (let i = 0; i < flatPts.length; i += 2) {
    const x = flatPts[i];
    const y = baseY - flatPts[i + 1];
    if (i === 0 && !closeToBase) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (closeToBase) {
    ctx.lineTo(MOUNTAIN_TILE_W, baseY);
    ctx.closePath();
  }
}

/**
 * Универсальный рендерер силуэтов башен со шпилями, маячками и сеткой окон (общий для шоссе и кольца).
 */
function drawBuildingPass(g, baseY, list, cfg) {
  const trims = cfg.trims;
  const wins = cfg.wins;
  const altWins = cfg.altWins;
  const beacons = cfg.beacons;

  for (let i = 0, idx = 0; i < list.length; i += 4, idx++) {
    const bx = list[i];
    const bw = list[i + 1];
    const bh = list[i + 2];
    const spire = list[i + 3];
    const by = baseY - bh;

    g.fillStyle = cfg.body;
    g.fillRect(bx, by, bw, bh);

    g.fillStyle = trims[idx % trims.length];
    g.fillRect(bx, by, bw, cfg.trimH);

    if (spire > 0 && beacons) {
      const sx = bx + bw * 0.5;
      g.fillStyle = cfg.spireColor;
      g.fillRect(sx - cfg.spireW * 0.5, by - spire, cfg.spireW, spire);
      g.fillStyle = beacons[idx % beacons.length];
      g.fillRect(sx - cfg.beaconSize * 0.5, by - spire - cfg.beaconSize * 0.5, cfg.beaconSize, cfg.beaconSize);
    }

    if (wins) {
      const mainWin = wins[idx % wins.length];
      const altWin = altWins ? altWins[idx % altWins.length] : mainWin;
      for (let wy = by + cfg.winTop, row = 0; wy < baseY - cfg.winBot; wy += cfg.winStepY, row++) {
        for (let wx = bx + cfg.winPadX, col = 0; wx <= bx + bw - cfg.winMarginR; wx += cfg.winStepX, col++) {
          const seed = (row * 5 + col * 3 + idx * 7) % cfg.winMod;
          if (seed >= cfg.winMinSeed) {
            g.fillStyle = seed === cfg.altSeed ? altWin : mainWin;
            g.fillRect(wx, wy, cfg.winW, cfg.winH);
          }
        }
      }
    }
  }
}

function buildProceduralTowers(width, wBase, wMod, f1, a1, ph1, f2, a2, hBase, hMod, minH, maxH, gapMod, spireMinH) {
  const out = [];
  for (let x = 0, idx = 0; x < width; idx++) {
    const w = Math.min(wBase + ((idx * 5 + 3) % wMod), width - x);
    const wave = Math.sin((x / width) * Math.PI * f1 + ph1) * a1 + Math.cos((x / width) * Math.PI * f2) * a2;
    const h = Math.round(MathUtil.clamp(hBase + wave + ((idx * 13) % hMod), minH, maxH));
    const spire = (spireMinH > 0 && h >= spireMinH && w >= 9 && idx % 3 !== 2) ? (5 + (idx % 6)) : 0;
    out.push(x, w, h, spire);
    x += w + (idx % gapMod === 0 ? 1 : 0);
  }
  return out;
}

function bakeSkylineCanvas(width, height, glowTop, glowStops, passes, mistH = 0) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  if (!g) return c;

  if (glowStops) {
    const glow = g.createLinearGradient(0, height - glowTop, 0, height);
    for (let i = 0; i < glowStops.length; i++) glow.addColorStop(glowStops[i][0], glowStops[i][1]);
    g.fillStyle = glow;
    g.fillRect(0, height - glowTop, width, glowTop);
  }

  for (let i = 0; i < passes.length; i++) {
    drawBuildingPass(g, height, passes[i].towers, passes[i].cfg);
  }

  if (mistH > 0) {
    const mist = g.createLinearGradient(0, height - mistH, 0, height);
    mist.addColorStop(0.0, 'rgba(26, 9, 52, 0)');
    mist.addColorStop(1.0, 'rgba(26, 9, 52, 0.36)');
    g.fillStyle = mist;
    g.fillRect(0, height - mistH, width, mistH);
  }
  return c;
}

function fillHorizontalGlowRow(gctx, cx, y, halfW, edgeRgb, midRgb, edgeA, midA) {
  const grad = gctx.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
  grad.addColorStop(0.00, `rgba(${edgeRgb}, 0)`);
  grad.addColorStop(0.33, `rgba(${edgeRgb}, ${edgeA.toFixed(3)})`);
  grad.addColorStop(0.50, `rgba(${midRgb}, ${midA.toFixed(3)})`);
  grad.addColorStop(0.67, `rgba(${edgeRgb}, ${edgeA.toFixed(3)})`);
  grad.addColorStop(1.00, `rgba(${edgeRgb}, 0)`);
  gctx.fillStyle = grad;
  gctx.fillRect(cx - halfW, y, halfW * 2, 1);
}

/**
 * Однократная ленивая выпечка всех offscreen-слоёв неба, солнца, гор, скайлайнов и океана.
 */
function ensureBackdropCaches() {
  if (skyLutCanvas && oceanSunGlowCanvas && circuitSkylineNearCanvas) return;

  try {
    skyLutCanvas = bakeVerticalGradientCanvas(SKY_LUT_H, [
      [0.00, '#060114'], [0.38, '#1a063d'], [0.72, '#621164'], [0.92, '#d82b78'], [1.00, '#ff4785']
    ]);
    nightSkyLutCanvas = bakeVerticalGradientCanvas(SKY_LUT_H, [
      [0.00, '#02010a'], [0.42, '#07041c'], [0.74, '#110930'], [0.92, '#1c0f44'], [1.00, '#281658']
    ]);
    oceanLutCanvas = bakeVerticalGradientCanvas(SKY_LUT_H, [
      [0.00, '#2a124c'], [0.10, '#181044'], [0.32, '#0d143d'], [0.68, '#070e2e'], [1.00, '#04081c']
    ]);
    oceanHorizonMistCanvas = bakeVerticalGradientCanvas(32, [
      [0.00, 'rgba(42, 14, 72, 0.88)'], [0.35, 'rgba(32, 12, 60, 0.45)'], [1.00, 'rgba(26, 9, 52, 0.00)']
    ]);

    // Ретро-солнце в один холст: нарезаем диск на полосы между прорезями без временного второго canvas
    const sunC = document.createElement('canvas');
    sunC.width = SUN_SPRITE_SIZE;
    sunC.height = SUN_SPRITE_SIZE;
    const uctx = sunC.getContext('2d');
    if (uctx) {
      const cx = SUN_SPRITE_HALF;
      const sunR = SUN_RADIUS;
      const glow = uctx.createRadialGradient(cx, cx, sunR * 0.42, cx, cx, sunR * 2.1);
      glow.addColorStop(0.0, 'rgba(255, 190, 11, 0.44)');
      glow.addColorStop(0.5, 'rgba(255, 42, 133, 0.22)');
      glow.addColorStop(1.0, 'rgba(255, 42, 133, 0)');
      uctx.fillStyle = glow;
      uctx.beginPath();
      uctx.arc(cx, cx, sunR * 2.1, 0, Math.PI * 2);
      uctx.fill();

      uctx.save();
      uctx.beginPath();
      uctx.arc(cx, cx, sunR, 0, Math.PI * 2);
      uctx.clip();
      const sunGrad = uctx.createLinearGradient(0, cx - sunR, 0, cx + sunR);
      sunGrad.addColorStop(0.00, '#fff6bd');
      sunGrad.addColorStop(0.42, '#ffbe0b');
      sunGrad.addColorStop(0.78, '#ff4d6d');
      sunGrad.addColorStop(1.00, '#ff1e7a');
      uctx.fillStyle = sunGrad;

      let sliceTop = cx - sunR;
      for (let s = 0; s < 6; s++) {
        const gapTop = cx + 10 + s * 13;
        uctx.fillRect(cx - sunR, sliceTop, sunR * 2, gapTop - sliceTop);
        sliceTop = gapTop + 1.9 + s * 1.25;
      }
      uctx.fillRect(cx - sunR, sliceTop, sunR * 2, cx + sunR - sliceTop);
      uctx.restore();
    }
    sunSpriteCanvas = sunC;

    // Единая панорама горных хребтов и далёкого прибрежного города на шоссе
    const mc = document.createElement('canvas');
    mc.width = MOUNTAIN_TILE_W;
    mc.height = MOUNTAIN_TILE_H;
    const mctx = mc.getContext('2d');
    if (mctx) {
      const baseY = MOUNTAIN_TILE_H;
      traceRidge(mctx, baseY, BACK_MOUNTAIN_PTS, true);
      mctx.fillStyle = '#180538';
      mctx.fill();
      traceRidge(mctx, baseY, BACK_MOUNTAIN_PTS, false);
      mctx.strokeStyle = 'rgba(255, 74, 158, 0.22)';
      mctx.lineWidth = 1.1;
      mctx.stroke();

      traceRidge(mctx, baseY, FRONT_MOUNTAIN_PTS, true);
      mctx.fillStyle = '#0f0326';
      mctx.fill();

      mctx.lineWidth = 1;
      for (let i = 0; i < MOUNTAIN_FACETS.length; i += 5) {
        const px = MOUNTAIN_FACETS[i];
        const topY = baseY - MOUNTAIN_FACETS[i + 1];
        const mx = MOUNTAIN_FACETS[i + 4];
        mctx.fillStyle = 'rgba(72, 20, 118, 0.42)';
        mctx.beginPath();
        mctx.moveTo(px, topY);
        mctx.lineTo(MOUNTAIN_FACETS[i + 2], baseY - MOUNTAIN_FACETS[i + 3]);
        mctx.lineTo(mx, baseY);
        mctx.closePath();
        mctx.fill();
        mctx.strokeStyle = 'rgba(0, 240, 255, 0.16)';
        mctx.beginPath();
        mctx.moveTo(px, topY);
        mctx.lineTo(mx, baseY);
        mctx.stroke();
      }

      traceRidge(mctx, baseY, FRONT_MOUNTAIN_PTS, false);
      mctx.strokeStyle = 'rgba(0, 240, 255, 0.32)';
      mctx.lineWidth = 1.2;
      mctx.stroke();

      const hwyCity = bakeSkylineCanvas(
        HIGHWAY_CITY_W,
        HIGHWAY_CITY_H,
        60,
        [[0.0, 'rgba(255, 42, 133, 0)'], [0.55, 'rgba(255, 58, 152, 0.28)'], [1.0, 'rgba(0, 230, 255, 0.26)']],
        [
          {
            towers: buildProceduralTowers(HIGHWAY_CITY_W, 10, 7, 6, 10, 0, 10, 6, 32, 17, 18, 56, 3, 0),
            cfg: {
              body: '#220d52', trimH: 1,
              trims: ['rgba(255, 72, 165, 0.36)', 'rgba(0, 240, 255, 0.32)'],
              wins: ['rgba(255, 198, 42, 0.40)', 'rgba(128, 244, 255, 0.38)'],
              winTop: 3, winBot: 12, winPadX: 2, winMarginR: 2, winStepX: 3, winStepY: 4,
              winW: 1.4, winH: 1.5, winMod: 3, winMinSeed: 2, altSeed: -1
            }
          },
          {
            towers: buildProceduralTowers(HIGHWAY_CITY_W, 8, 7, 8, 11, 0.8, 14, 5, 28, 16, 15, 53, 4, 38),
            cfg: {
              body: '#11062e', trimH: 1.3,
              trims: ['rgba(0, 245, 255, 0.86)', 'rgba(255, 62, 154, 0.86)', 'rgba(255, 206, 48, 0.82)'],
              spireColor: '#3b1d78', spireW: 1, beaconSize: 2.2, beacons: ['#ff3b9a', '#00f5ff'],
              wins: ['rgba(64, 246, 255, 0.88)', 'rgba(255, 212, 64, 0.86)', 'rgba(255, 118, 196, 0.84)'],
              altWins: ['rgba(255, 232, 148, 0.84)', 'rgba(130, 248, 255, 0.84)', 'rgba(130, 248, 255, 0.84)'],
              winTop: 3, winBot: 3, winPadX: 1.5, winMarginR: 2.8, winStepX: 2.8, winStepY: 3.5,
              winW: 1.5, winH: 1.8, winMod: 7, winMinSeed: 2, altSeed: 6
            }
          }
        ],
        10
      );
      mctx.drawImage(hwyCity, 0, MOUNTAIN_TILE_H - HIGHWAY_CITY_H - 1);
    }
    highwayPanoramaCanvas = mc;

    // Дальний и ближний круговые скайлайны ночного мегаполиса для кольцевого режима
    circuitSkylineFarCanvas = bakeSkylineCanvas(
      CIRCUIT_SKYLINE_W,
      CIRCUIT_SKYLINE_FAR_H,
      76,
      [[0.0, 'rgba(255, 42, 133, 0)'], [0.65, 'rgba(255, 42, 133, 0.16)'], [1.0, 'rgba(0, 210, 255, 0.24)']],
      [{
        towers: CIRCUIT_FAR_TOWERS,
        cfg: {
          body: '#150636', trimH: 1.2, trims: ['rgba(0, 240, 255, 0.18)'],
          spireColor: '#2d125c', spireW: 1.2, beaconSize: 2.4, beacons: ['rgba(255, 42, 133, 0.85)']
        }
      }]
    );

    circuitSkylineNearCanvas = bakeSkylineCanvas(
      CIRCUIT_SKYLINE_W,
      CIRCUIT_SKYLINE_NEAR_H,
      0,
      null,
      [{
        towers: CIRCUIT_NEAR_TOWERS,
        cfg: {
          body: '#0a021d', trimH: 1.5,
          trims: ['rgba(0, 240, 255, 0.65)', 'rgba(255, 42, 133, 0.65)', 'rgba(255, 190, 11, 0.58)'],
          spireColor: '#25104d', spireW: 1.4, beaconSize: 3.0, beacons: ['#ff2a85'],
          wins: ['rgba(0, 240, 255, 0.55)', 'rgba(255, 190, 11, 0.50)', 'rgba(255, 92, 168, 0.48)'],
          winTop: 6, winBot: 6, winPadX: 4, winMarginR: 5, winStepX: 6, winStepY: 6,
          winW: 2.6, winH: 3.2, winMod: 4, winMinSeed: 1, altSeed: -1
        }
      }]
    );

    // Перспективный конус розово-золотого отсвета закатного солнца на воде
    const gc = document.createElement('canvas');
    gc.width = OCEAN_GLOW_W;
    gc.height = OCEAN_GLOW_H;
    const gctx = gc.getContext('2d');
    if (gctx) {
      const cx = OCEAN_GLOW_W * 0.5;
      for (let y = 0; y < OCEAN_GLOW_H; y++) {
        const t = y / (OCEAN_GLOW_H - 1);
        const fadeY = (t < 0.04 ? t / 0.04 : 1) * (1 - t * 0.34);
        fillHorizontalGlowRow(gctx, cx, y, MathUtil.lerp(42, 126, Math.pow(t, 0.72)), '255, 58, 148', '255, 76, 152', 0.18 * fadeY, 0.28 * fadeY);
        fillHorizontalGlowRow(gctx, cx, y, MathUtil.lerp(20, 82, Math.pow(t, 0.78)), '255, 186, 72', '255, 224, 128', 0.16 * fadeY, 0.30 * fadeY);
      }
    }
    oceanSunGlowCanvas = gc;
  } catch (e) {
    skyLutCanvas = nightSkyLutCanvas = sunSpriteCanvas = highwayPanoramaCanvas = null;
    circuitSkylineFarCanvas = circuitSkylineNearCanvas = oceanLutCanvas = oceanSunGlowCanvas = oceanHorizonMistCanvas = null;
  }
}

function drawTiledLayer(ctx, tileCanvas, tileW, normOffset, topY, logicalWidth, marginX) {
  let x = -MathUtil.wrap(normOffset * tileW, tileW);
  if (x > -marginX) x -= tileW;
  const maxX = logicalWidth + marginX;
  while (x < maxX) {
    ctx.drawImage(tileCanvas, x, topY);
    x += tileW;
  }
}

export function getTrackSeaLevelY() {
  const segments = state.segments;
  if (!segments || !segments.length) return -140;
  if (cachedSeaTrackRef === segments && cachedSeaTrackLen === segments.length && cachedSeaFirstSeg === segments[0]) {
    return cachedSeaLevelY;
  }
  let minY = Infinity;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].p1.world.y < minY) minY = segments[i].p1.world.y;
  }
  cachedSeaTrackRef = segments;
  cachedSeaFirstSeg = segments[0];
  cachedSeaTrackLen = segments.length;
  cachedSeaLevelY = (Number.isFinite(minY) ? minY : 0) - 140;
  return cachedSeaLevelY;
}

function resolveCameraWorldY(passedCameraWorldY) {
  if (typeof passedCameraWorldY === 'number' && Number.isFinite(passedCameraWorldY)) return passedCameraWorldY;
  if (!state.segments.length) return CAMERA_HEIGHT;
  const focusZ = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const seg = findSegment(focusZ);
  if (!seg) return CAMERA_HEIGHT;
  return MathUtil.lerp(seg.p1.world.y, seg.p2.world.y, MathUtil.percentRemaining(focusZ, SEGMENT_LENGTH)) + CAMERA_HEIGHT;
}

function drawFlatOceanWaveRow(ctx, waveId, camZ, camAboveSea, horizonY, visBottom, leftEdge, rightEdge, sunX, waveTime, oceanSpanH, isLowTier) {
  const wy = horizonY + (state.activeCameraDepth / camZ) * camAboveSea * (LOGICAL_HEIGHT * 0.5);
  if (wy <= horizonY + 1.2 || wy > visBottom) return;

  const dy = wy - horizonY;
  const farFade = MathUtil.clamp(dy / 20, 0, 1);
  if (farFade <= 0.04) return;

  const yFrac = MathUtil.clamp(dy / Math.max(1, oceanSpanH), 0, 1);
  const depthT = 1 - yFrac;
  const glintH = MathUtil.clamp(0.85 + yFrac * 3.6, 0.85, 4.2);
  const hash1 = Math.sin(waveId * 1.73 + waveTime * 2.5);
  const hash2 = Math.cos(waveId * 2.89 - waveTime * 1.8);

  const goldHalf = MathUtil.lerp(280, 74, depthT);
  const goldL = Math.max(leftEdge, sunX - goldHalf);
  const goldR = Math.min(rightEdge, sunX + goldHalf);
  if (goldR > goldL + 3 && hash1 > -0.32) {
    const spanW = goldR - goldL;
    const glintW = Math.max(2.5, Math.min(spanW * 0.72, MathUtil.lerp(72, 14, depthT) * (0.28 + 0.34 * (0.5 + 0.5 * hash2))));
    const bias = MathUtil.clamp((sunX - goldL) / Math.max(1, spanW), 0.12, 0.90);
    const cx = goldL + spanW * MathUtil.clamp(bias + hash1 * 0.32, 0.06, 0.94);
    const gx1 = Math.max(goldL, cx - glintW * 0.5);
    const gx2 = Math.min(goldR, cx + glintW * 0.5);
    if (gx2 > gx1 + 1.0) {
      ctx.fillStyle = OCEAN_GLINT_CORE_LUT[MathUtil.clamp(Math.round((7 + 7 * Math.max(0, hash1)) * farFade), 1, 15)];
      ctx.fillRect(gx1, wy - glintH * 0.5, gx2 - gx1, glintH);
    }
  }

  if (isLowTier) return;

  const pinkHalf = MathUtil.lerp(420, 128, depthT);
  const pinkL = Math.max(leftEdge, sunX - pinkHalf);
  const pinkR = Math.min(rightEdge, sunX + pinkHalf);
  if (pinkR > pinkL + 6 && hash2 > -0.22) {
    const spanW = pinkR - pinkL;
    const glintW = Math.max(2.5, Math.min(spanW * 0.54, MathUtil.lerp(88, 18, depthT) * (0.26 + 0.30 * Math.abs(hash1))));
    const cx = pinkL + spanW * (0.18 + 0.64 * (0.5 + 0.5 * hash2));
    const gx1 = Math.max(pinkL, cx - glintW * 0.5);
    const gx2 = Math.min(pinkR, cx + glintW * 0.5);
    if (gx2 > gx1 + 1.0) {
      ctx.fillStyle = OCEAN_GLINT_PINK_LUT[MathUtil.clamp(Math.round((6 + 6 * Math.max(0, hash2)) * farFade), 1, 15)];
      ctx.fillRect(gx1, wy, gx2 - gx1, Math.max(0.85, glintH * 0.72));
    }
  }

  if ((waveId & 1) === 0 && yFrac > 0.08) {
    const ripSpan = Math.max(0, Math.min(rightEdge - 6, pinkL + 70) - leftEdge);
    if (ripSpan > 36) {
      const rx = leftEdge + ripSpan * (0.10 + 0.78 * (0.5 + 0.5 * Math.sin(waveId * 2.13 - waveTime * 1.6)));
      const drawW = Math.min(MathUtil.lerp(72, 16, depthT), rightEdge - rx - 2);
      if (drawW > 1.5) {
        ctx.fillStyle = OCEAN_RIPPLE_LUT[MathUtil.clamp(Math.round(9 * yFrac * farFade), 1, 11)];
        ctx.fillRect(rx, wy, drawW, Math.max(0.85, glintH * 0.65));
      }
    }
  }
}

function renderFlatOcean(ctx, horizonY, cameraWorldY, profile, marginX, oceanMaxX, oceanMaxY) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const isLowTier = profile.tier === 'low';
  const oceanBottom = LOGICAL_HEIGHT + (profile.enableCameraRoll ? 84 : 24);
  const oceanSpanH = Math.max(24, oceanBottom - horizonY);
  const leftEdge = -marginX;
  const rightEdge = Number.isFinite(oceanMaxX) ? Math.min(LOGICAL_WIDTH + marginX, oceanMaxX) : (LOGICAL_WIDTH + marginX);
  const visBottom = (marginX === 0 && Number.isFinite(oceanMaxY)) ? Math.min(oceanBottom, oceanMaxY) : oceanBottom;
  const visW = rightEdge - leftEdge;
  const visH = visBottom - horizonY;
  if (visW <= 0.5 || visH <= 0.5) return;

  const vRatio = MathUtil.clamp(visH / oceanSpanH, 0.01, 1.0);
  const camAboveSea = Math.max(CAMERA_HEIGHT * 0.7, cameraWorldY - getTrackSeaLevelY());

  if (oceanLutCanvas) {
    if (vRatio < 0.999) ctx.drawImage(oceanLutCanvas, 0, 0, 2, Math.max(1, vRatio * SKY_LUT_H), leftEdge, horizonY, visW, visH);
    else ctx.drawImage(oceanLutCanvas, leftEdge, horizonY, visW, oceanSpanH);
  } else {
    ctx.fillStyle = '#070d2e';
    ctx.fillRect(leftEdge, horizonY, visW, visH);
  }

  const sunX = getSunX();
  if (oceanSunGlowCanvas && (!isLowTier || (state.fxQualityScale || 1.0) >= 0.65)) {
    const glowW = Math.max(680, LOGICAL_WIDTH * 0.92);
    const glowLeft = sunX - glowW * 0.5;
    const drawL = Math.max(leftEdge, glowLeft);
    const drawW = Math.min(rightEdge, glowLeft + glowW) - drawL;
    if (drawW > 1.0) {
      if (drawW < glowW - 0.5 || vRatio < 0.999) {
        ctx.drawImage(
          oceanSunGlowCanvas,
          ((drawL - glowLeft) / glowW) * OCEAN_GLOW_W, 0,
          Math.max(1, (drawW / glowW) * OCEAN_GLOW_W), Math.max(1, vRatio * OCEAN_GLOW_H),
          drawL, horizonY, drawW, visH
        );
      } else {
        ctx.drawImage(oceanSunGlowCanvas, glowLeft, horizonY, glowW, oceanSpanH);
      }
    }
  }

  if (isLowTier && (sunX - 280 >= rightEdge || sunX + 280 <= leftEdge)) return;

  const totalWaves = state.trackLength > 0 ? Math.max(1, Math.round(state.trackLength / OCEAN_WAVE_STEP_Z)) : 1000;
  const minCamZ = Math.max(120, (state.activeCameraDepth * camAboveSea * (LOGICAL_HEIGHT * 0.5)) / Math.max(6, visH));
  const waveTime = state.animClockMs * 0.0022;
  const waveMult = profile.oceanWaveMult || 1.0;

  const firstNearIdx = Math.floor((state.position + minCamZ) / OCEAN_WAVE_STEP_Z);
  const nearStep = isLowTier ? 2 : 1;
  const nearCount = Math.max(4, Math.round((34 * waveMult) / nearStep));
  const midStartIdx = Math.ceil((firstNearIdx + nearCount * nearStep) / 3) * 3;
  const midCount = Math.max(3, Math.round(16 * waveMult));
  const farStartIdx = Math.ceil((midStartIdx + midCount * 3) / 9) * 9;
  const farCount = isLowTier ? 0 : Math.max(3, Math.round(10 * waveMult));

  const renderBand = (startIdx, count, step) => {
    for (let k = 0; k < count; k++) {
      const rawIdx = startIdx + k * step;
      const camZ = rawIdx * OCEAN_WAVE_STEP_Z - state.position;
      if (camZ < 80) continue;
      let waveId = rawIdx % totalWaves;
      if (waveId < 0) waveId += totalWaves;
      drawFlatOceanWaveRow(ctx, waveId, camZ, camAboveSea, horizonY, visBottom, leftEdge, rightEdge, sunX, waveTime, oceanSpanH, isLowTier);
    }
  };

  renderBand(firstNearIdx, nearCount, nearStep);
  renderBand(midStartIdx, midCount, 3);
  if (farCount > 0) renderBand(farStartIdx, farCount, 9);

  if (!isLowTier && oceanHorizonMistCanvas && visH > 1) {
    ctx.drawImage(oceanHorizonMistCanvas, leftEdge, horizonY, visW, Math.min(22, visH));
  }
}

function renderStarsBatched(ctx, logicalWidth, horizonY, isCircuit, isLowTier) {
  const stars = state.stars;
  if (!stars.length) return;

  const now = state.animClockMs * 0.002;
  const starSpanX = logicalWidth + SUN_HORIZON_MARGIN_PX * 2;
  const starSpanY = Math.max(40, horizonY) * (isCircuit ? 1.38 : 1.0);
  const skyShift = state.skyOffset * 0.5;
  const prevAlpha = ctx.globalAlpha;
  const phaseStep = isLowTier ? 2 : 1;
  const baseA = isLowTier ? (isCircuit ? 0.58 : 0.50) : (isCircuit ? 0.55 : 0.45);
  const ampA = isLowTier ? (isCircuit ? 0.36 : 0.42) : (isCircuit ? 0.45 : 0.55);

  ctx.fillStyle = isCircuit ? '#e8f4ff' : '#ffffff';
  for (let b = 0; b < 4; b += phaseStep) {
    ctx.globalAlpha = prevAlpha * (baseA + ampA * Math.sin(now + STAR_PHASE_OFFSETS[b]));
    ctx.beginPath();
    for (let i = b; i < stars.length; i += 4) {
      const s = stars[i];
      let frac = s.x - skyShift;
      frac -= Math.floor(frac);
      const sx = -SUN_HORIZON_MARGIN_PX + frac * starSpanX;
      const sy = s.y * starSpanY;
      if (sx >= -4 && sx <= logicalWidth + 4 && sy <= horizonY - 2) {
        ctx.rect(sx, sy, s.r * 1.6, s.r * 1.6);
      }
    }
    ctx.fill();
  }
  ctx.globalAlpha = prevAlpha;
}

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
  const skyH = Math.max(16, horizonY + topPad + 6);

  if (activeSkyLut) ctx.drawImage(activeSkyLut, -marginX, -topPad, LOGICAL_WIDTH + marginX * 2, skyH);
  else {
    ctx.fillStyle = isCircuit ? '#07041c' : '#1d0642';
    ctx.fillRect(-marginX, -topPad, LOGICAL_WIDTH + marginX * 2, skyH);
  }

  renderStarsBatched(ctx, LOGICAL_WIDTH, horizonY, isCircuit, isLowTier);

  if (isCircuit) {
    if (!isLowTier && circuitSkylineFarCanvas) {
      drawTiledLayer(ctx, circuitSkylineFarCanvas, CIRCUIT_SKYLINE_W, state.hillOffset, horizonY - CIRCUIT_SKYLINE_FAR_H + 4, LOGICAL_WIDTH, marginX);
    }
    if (circuitSkylineNearCanvas) {
      drawTiledLayer(ctx, circuitSkylineNearCanvas, CIRCUIT_SKYLINE_W, state.cityOffset, horizonY - CIRCUIT_SKYLINE_NEAR_H + 4, LOGICAL_WIDTH, marginX);
    }
    ctx.fillStyle = '#0f0b1f';
    ctx.fillRect(-marginX, horizonY, LOGICAL_WIDTH + marginX * 2, LOGICAL_HEIGHT - horizonY + (profile.enableCameraRoll ? 84 : 24));
    return;
  }

  const sunX = getSunX();
  if (sunSpriteCanvas && sunX + SUN_SPRITE_HALF > -marginX && sunX - SUN_SPRITE_HALF < LOGICAL_WIDTH + marginX) {
    ctx.drawImage(sunSpriteCanvas, sunX - SUN_SPRITE_HALF, horizonY - 26 - SUN_SPRITE_HALF);
  }
  if (highwayPanoramaCanvas) {
    drawTiledLayer(ctx, highwayPanoramaCanvas, MOUNTAIN_TILE_W, state.hillOffset, horizonY - MOUNTAIN_TILE_H + 4, LOGICAL_WIDTH, marginX);
  }
  renderFlatOcean(ctx, horizonY, resolveCameraWorldY(cameraWorldY), profile, marginX, oceanMaxX, oceanMaxY);
}

export function renderHorizonCoastClosure(ctx, farSeg) {
  if (state.gameMode === 'circuit' || !farSeg || farSeg.projectedFrame !== state.frameCounter) return;
  const p2 = farSeg.p2;
  if (p2.camera.z <= state.activeCameraDepth) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const seaLevelY = getTrackSeaLevelY();
  const seaCamY = seaLevelY - (farSeg.p1.world.y - farSeg.p1.camera.y);
  const seaY2 = MathUtil.clamp(Math.max(p2.screen.y, horizonY - p2.screen.scale * seaCamY * (LOGICAL_HEIGHT * 0.5)), -16000, 16000);
  if (seaY2 <= horizonY + 0.5) return;

  const slopeOut2 = Math.min(2.1, Math.max(0, Math.max(0, p2.world.y - seaLevelY) - 180) * 0.00055);
  const shoreX2 = p2.screen.x - p2.screen.w * (OCEAN_SHORE_NORM + slopeOut2);
  const rightEdge = LOGICAL_WIDTH + 48;
  const horizonShoreX = MathUtil.clamp(shoreX2 + MathUtil.clamp((p2.screen.x - farSeg.p1.screen.x) * 6, -90, 90), -48, rightEdge);

  if (Math.min(shoreX2, horizonShoreX) < rightEdge) {
    fillQuad(ctx, shoreX2, seaY2, rightEdge, seaY2, rightEdge, horizonY, horizonShoreX, horizonY, HORIZON_COAST_CLOSED_COLOR);
  }
}