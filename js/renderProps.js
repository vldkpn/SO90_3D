import {
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  ROAD_WIDTH,
  SEGMENT_LENGTH
} from './config.js';
import { MathUtil } from './utils.js';
import { state, getSunX, getActiveRenderProfile } from './state.js';
import {
  MIN_BUILDING_CAM_Z,
  HALO_STOPS,
  ANAMORPHIC_TYPE,
  sampleRoadAtZ,
  beginHorizonClip,
  traceQuad,
  fillQuad,
  drawLightHalo,
  drawAnamorphicFlareImmediate
} from './renderCore.js';

// Поперечное смещение опор арок (синхронизировано с ARCH_PILLAR_HITBOX_OFFSET в js/physics.js)
const ARCH_TOWER_OFFSET_NORM = 1.28;
const SPRITE_SCALE_RATIO = 0.84;

const CITY_FACADE_W = 96;
const CITY_FACADE_H = 192;
const SIGN_TEXT_BASE_H = 96;
const SIGN_TEXT_BASE_FONT_PX = 68;
const SIGN_TEXT_FONT_RATIO = SIGN_TEXT_BASE_FONT_PX / SIGN_TEXT_BASE_H;

// Архитектурные профили 6 вариантов городских высоток кольцевого режима
const CITY_BUILDING_SPECS = Object.freeze([
  Object.freeze({ wMult: 1.08, hMult: 2.05, rows: 5, body: '#120829', side: '#090318', accent: '#00f0ff', winA: '#00f0ff', winB: '#90e0ef', spire: 0.28 }),
  Object.freeze({ wMult: 1.24, hMult: 1.70, rows: 4, body: '#170933', side: '#0b041f', accent: '#ff2a85', winA: '#ff66b2', winB: '#ffbe0b', spire: 0.00 }),
  Object.freeze({ wMult: 0.96, hMult: 2.45, rows: 6, body: '#100724', side: '#070214', accent: '#ffbe0b', winA: '#ffbe0b', winB: '#00f0ff', spire: 0.38 }),
  Object.freeze({ wMult: 1.32, hMult: 1.50, rows: 4, body: '#190b38', side: '#0c0420', accent: '#39ff14', winA: '#80f4ff', winB: '#ff5ca8', spire: 0.00 }),
  Object.freeze({ wMult: 1.04, hMult: 2.20, rows: 5, body: '#14082e', side: '#09031a', accent: '#ff2a85', winA: '#00e5ff', winB: '#ffbe0b', spire: 0.22 }),
  Object.freeze({ wMult: 1.18, hMult: 1.88, rows: 5, body: '#110829', side: '#080318', accent: '#00f0ff', winA: '#ffbe0b', winB: '#ff5ca8', spire: 0.16 })
]);

const PALM_FRONDS = Object.freeze(
  [-2.6, -1.9, -1.2, -0.5, 0.2, 0.7].map((ang, idx) => Object.freeze({
    cos: Math.cos(ang),
    sin: Math.sin(ang),
    shCos: Math.cos(ang + 0.14),
    shSin: Math.sin(ang + 0.14),
    color: idx % 2 === 0 ? '#00e6b8' : '#00b4e6'
  }))
);

let cityBuildingFacades = null;
let cityBgBuildingSprites = null;
let propSpriteAtlas = null;
const signLabelCache = new Map();

// Scratch-буферы аналитического клиппинга Сазерленда — Ходжмана и геометрии арок (0 аллокаций в кадре)
const _clipInX = new Float64Array(4);
const _clipInY = new Float64Array(4);
const _clipOutX = new Float64Array(8);
const _clipOutY = new Float64Array(8);
const _bldgNearSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _archLayout = {
  archH: 0, towerW: 0, sideDepthW: 0, bannerH: 0, topY: 0, bannerBottomY: 0,
  leftTowerCenterX: 0, rightTowerCenterX: 0, leftOuterX: 0, leftInnerX: 0,
  rightInnerX: 0, rightOuterX: 0, accentColor: '', secondaryColor: '',
  darkFrameColor: '#120326', sideShadeColor: '#080114', lineW: 1.2
};

// Аналитически отсекает четырёхугольник по горизонтали рельефа y <= clipLimit без ctx.clip()
function traceClippedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, clipLimit) {
  if (Math.min(y1, y2, y3, y4) >= clipLimit - 0.05) return false;
  if (Math.max(y1, y2, y3, y4) <= clipLimit + 0.05) {
    traceQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4);
    return true;
  }

  _clipInX[0] = x1; _clipInY[0] = y1;
  _clipInX[1] = x2; _clipInY[1] = y2;
  _clipInX[2] = x3; _clipInY[2] = y3;
  _clipInX[3] = x4; _clipInY[3] = y4;

  let outCount = 0, px = x4, py = y4, prevIn = py <= clipLimit;
  for (let i = 0; i < 4; i++) {
    const cx = _clipInX[i], cy = _clipInY[i], currIn = cy <= clipLimit;
    if (currIn !== prevIn) {
      const dy = cy - py;
      _clipOutX[outCount] = px + (cx - px) * (Math.abs(dy) > 1e-6 ? (clipLimit - py) / dy : 0);
      _clipOutY[outCount++] = clipLimit;
    }
    if (currIn) {
      _clipOutX[outCount] = cx;
      _clipOutY[outCount++] = cy;
    }
    px = cx; py = cy; prevIn = currIn;
  }

  if (outCount < 3) return false;
  ctx.moveTo(_clipOutX[0], _clipOutY[0]);
  for (let i = 1; i < outCount; i++) ctx.lineTo(_clipOutX[i], _clipOutY[i]);
  ctx.closePath();
  return true;
}

function fillClippedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color, clipLimit) {
  if (Math.min(y1, y2, y3, y4) >= clipLimit - 0.05) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (traceClippedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, clipLimit)) ctx.fill();
}

function renderClippedPolygon(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color, clipLimit) {
  fillClippedQuad(ctx, x1, y1 + 0.55, x2, y2 + 0.55, x3, y3, x4, y4, color, clipLimit);
}

function fillClippedRect(ctx, x, y, w, h, clipLimit) {
  if (w <= 0 || h <= 0 || y >= clipLimit - 0.05) return;
  const visH = y + h > clipLimit ? (clipLimit - y) : h;
  if (visH > 0.05) ctx.fillRect(x, y, w, visH);
}

function drawCroppedSprite(ctx, tex, drawX, drawY, drawW, drawH, clipY, hasClip) {
  if (drawW <= 0.4 || drawH <= 0.4) return;
  if (!hasClip || drawY + drawH <= clipY + 0.5) {
    ctx.drawImage(tex, drawX, drawY, drawW, drawH);
    return;
  }
  const visibleH = clipY - drawY;
  if (visibleH > 0.4) {
    ctx.drawImage(tex, 0, 0, tex.width, Math.max(1, (visibleH / drawH) * tex.height), drawX, drawY, drawW, visibleH);
  }
}

function drawSpireWithBeacon(ctx, sx, spireTopY, spireW, spireH, spireColor, beaconR, clipLimit) {
  ctx.fillStyle = spireColor;
  fillClippedRect(ctx, sx - spireW * 0.5, spireTopY, spireW, spireH, clipLimit);
  ctx.fillStyle = '#ff2a85';
  ctx.beginPath();
  ctx.arc(sx, spireTopY, beaconR, 0, Math.PI * 2);
  ctx.fill();
}

// Однократная выпечка фасадов 3D-зданий 1-го плана и спрайтовых небоскрёбов 2-го плана
function ensureBuildingFacadeCaches() {
  if (cityBuildingFacades && cityBgBuildingSprites) return;
  try {
    const facades = [];
    const bgSprites = [];
    for (let v = 0; v < CITY_BUILDING_SPECS.length; v++) {
      const spec = CITY_BUILDING_SPECS[v];
      const bc = document.createElement('canvas');
      bc.width = CITY_FACADE_W;
      bc.height = CITY_FACADE_H;
      const g = bc.getContext('2d');
      if (g) {
        g.fillStyle = spec.body;
        g.fillRect(0, 0, CITY_FACADE_W, CITY_FACADE_H);
        g.fillStyle = 'rgba(255, 255, 255, 0.05)';
        g.fillRect(0, 0, 5, CITY_FACADE_H);
        g.fillRect(CITY_FACADE_W - 5, 0, 5, CITY_FACADE_H);

        g.fillStyle = spec.accent;
        g.fillRect(0, 0, CITY_FACADE_W, Math.round(CITY_FACADE_H * 0.032));
        g.fillStyle = 'rgba(255, 255, 255, 0.55)';
        g.fillRect(4, 1, CITY_FACADE_W - 8, 1.5);

        const bandTop = Math.round(CITY_FACADE_H * 0.81), bandH = Math.max(5, Math.round(CITY_FACADE_H * 0.035));
        g.fillStyle = '#070214';
        g.fillRect(4, bandTop - 2, CITY_FACADE_W - 8, bandH + 4);
        g.fillStyle = spec.accent;
        g.fillRect(6, bandTop, CITY_FACADE_W - 12, bandH);

        const plinthY = Math.round(CITY_FACADE_H * 0.87), shopTop = Math.round(CITY_FACADE_H * 0.905), shopH = Math.round(CITY_FACADE_H * 0.07);
        g.fillStyle = '#060212';
        g.fillRect(0, plinthY, CITY_FACADE_W, CITY_FACADE_H - plinthY);
        g.fillStyle = 'rgba(0, 240, 255, 0.28)';
        g.fillRect(10, shopTop, 30, shopH);
        g.fillRect(CITY_FACADE_W - 40, shopTop, 30, shopH);

        const cols = (v & 1) === 0 ? 4 : 3;
        const colStep = (CITY_FACADE_W - 22) / cols, winW = Math.max(8, colStep * 0.62);
        const vStep = 0.65 / spec.rows, winH = CITY_FACADE_H * vStep * 0.50;
        for (let r = 0; r < spec.rows; r++) {
          const wy = CITY_FACADE_H * (0.11 + r * vStep);
          const rowCol = ((r + v) % 3 === 0) ? spec.winB : spec.winA;
          for (let c = 0; c < cols; c++) {
            const seed = (r * 7 + c * 13 + v * 5) % 11;
            const wx = 11 + c * colStep + (colStep - winW) * 0.5;
            g.globalAlpha = seed < 2 ? 1.0 : ((r & 1) === 0 ? 0.64 : 0.48);
            g.fillStyle = seed < 2 ? 'rgba(10, 4, 24, 0.72)' : (seed === 9 ? spec.winB : rowCol);
            g.fillRect(wx, wy, winW, winH);
          }
        }
        g.globalAlpha = 1.0;
      }
      facades.push(bc);

      const bodyHUnits = spec.hMult * 1.55;
      const spireUnits = spec.spire > 0 ? spec.spire * 1.35 : 0;
      const spirePxH = Math.round((spireUnits / bodyHUnits) * CITY_FACADE_H);
      const topPadPx = spec.spire > 0 ? 8 : 0;
      const bodyTopY = spirePxH + topPadPx;
      const bgC = document.createElement('canvas');
      bgC.width = CITY_FACADE_W;
      bgC.height = CITY_FACADE_H + bodyTopY;
      const bgCtx = bgC.getContext('2d');
      if (bgCtx) {
        bgCtx.drawImage(bc, 0, bodyTopY, CITY_FACADE_W, CITY_FACADE_H);
        bgCtx.fillStyle = 'rgba(14, 5, 36, 0.36)';
        bgCtx.fillRect(0, bodyTopY, CITY_FACADE_W, CITY_FACADE_H);
        if (spec.spire > 0 && spirePxH > 0) {
          drawSpireWithBeacon(bgCtx, CITY_FACADE_W * 0.5, topPadPx, Math.max(2, CITY_FACADE_W * 0.034), spirePxH, '#201042', Math.max(2.2, CITY_FACADE_W * 0.030), Infinity);
        }
      }
      bgSprites.push({ canvas: bgC, wUnits: spec.wMult * 1.45, hUnits: bodyHUnits + spireUnits + (spec.spire > 0 ? 0.08 : 0) });
    }
    cityBuildingFacades = facades;
    cityBgBuildingSprites = bgSprites;
  } catch (e) {
    cityBuildingFacades = cityBgBuildingSprites = null;
  }
}

function bakePropSprite(halfWUnits, topHUnits, botPadUnits, unitPx, minW, minH, drawFn) {
  const wUnits = halfWUnits * 2, hUnits = topHUnits + botPadUnits;
  const c = document.createElement('canvas');
  c.width = Math.max(minW, Math.ceil(wUnits * unitPx));
  c.height = Math.max(minH, Math.ceil(hUnits * unitPx));
  const g = c.getContext('2d');
  if (!g) return null;
  drawFn(g, halfWUnits * unitPx, topHUnits * unitPx);
  return { canvas: c, anchorXUnits: halfWUnits, anchorYUnits: topHUnits, wUnits, hUnits };
}

function buildPalmSprite(isLeftSide, unitPx, isLowMip) {
  return bakePropSprite(0.52, 1.18, 0.04, unitPx, 16, 16, (g, destX, destY) => {
    const trunkW = Math.max(isLowMip ? 2.4 : 2.8, unitPx * (isLowMip ? 0.066 : 0.056));
    const trunkH = unitPx * 0.85;
    const topX = destX + (isLeftSide ? -unitPx * 0.06 : unitPx * 0.06), topY = destY - trunkH;
    const rimShift = (isLeftSide ? 1 : -1) * trunkW * 0.30;

    g.strokeStyle = '#3b1c3e';
    g.lineWidth = trunkW;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(destX, destY);
    g.quadraticCurveTo(destX, destY - trunkH * 0.55, topX, topY);
    g.stroke();

    g.strokeStyle = 'rgba(182, 66, 134, 0.52)';
    g.lineWidth = Math.max(1.0, trunkW * 0.24);
    g.beginPath();
    g.moveTo(destX + rimShift, destY);
    g.quadraticCurveTo(destX + rimShift, destY - trunkH * 0.55, topX + rimShift * 0.85, topY);
    g.stroke();

    const leafLen = unitPx * 0.36;
    g.strokeStyle = '#0c2348';
    g.lineWidth = Math.max(1.5, trunkW * 0.62);
    g.beginPath();
    for (let i = 0; i < PALM_FRONDS.length; i++) {
      const f = PALM_FRONDS[i];
      const lx = topX + f.shCos * leafLen * 0.92, ly = topY + f.shSin * leafLen * 0.62 + leafLen * 0.24;
      g.moveTo(topX, topY + trunkW * 0.35);
      g.quadraticCurveTo((topX + lx) * 0.5, topY - leafLen * 0.08, lx, ly);
    }
    g.stroke();

    g.lineWidth = Math.max(isLowMip ? 1.8 : 2.0, trunkW * 0.65);
    for (let i = 0; i < PALM_FRONDS.length; i++) {
      const f = PALM_FRONDS[i];
      const lx = topX + f.cos * leafLen, ly = topY + f.sin * leafLen * 0.65 + leafLen * 0.18;
      g.strokeStyle = f.color;
      g.beginPath();
      g.moveTo(topX, topY);
      g.quadraticCurveTo((topX + lx) * 0.5, topY - leafLen * 0.18, lx, ly);
      g.stroke();
    }
  });
}

function buildLampSprite(isLeftSide, unitPx, isLowMip) {
  return bakePropSprite(0.28, 0.86, 0.02, unitPx, 12, 16, (g, destX, destY) => {
    const poleH = unitPx * 0.78, armLen = unitPx * 0.18 * (isLeftSide ? 1 : -1);
    g.strokeStyle = '#8d99ae';
    g.lineWidth = Math.max(isLowMip ? 1.8 : 2.2, unitPx * (isLowMip ? 0.036 : 0.029));
    g.beginPath();
    g.moveTo(destX, destY);
    g.lineTo(destX, destY - poleH);
    g.lineTo(destX + armLen, destY - poleH);
    g.stroke();

    g.fillStyle = '#00f0ff';
    g.beginPath();
    g.arc(destX + armLen, destY - poleH, Math.max(isLowMip ? 1.9 : 2.4, unitPx * (isLowMip ? 0.040 : 0.033)), 0, Math.PI * 2);
    g.fill();
  });
}

// Универсальный генератор 3D-щитов («TURBO 90») и дорожных знаков-шевронов с объёмной боковой фаской
function buildFramedSignSprite(isBillboard, arrowDir, isLeftSide, unitPx) {
  const halfW = isBillboard ? 0.36 : 0.16, topH = isBillboard ? 0.68 : 0.44;
  return bakePropSprite(halfW, topH, 0.02, unitPx, isBillboard ? 20 : 14, isBillboard ? 20 : 18, (g, destX, destY) => {
    const w = unitPx * (isBillboard ? 0.56 : 0.22);
    const h = unitPx * (isBillboard ? 0.30 : 0.18);
    const legH = unitPx * (isBillboard ? 0.34 : 0.22);
    const bx = destX - w * 0.5, by = destY - legH - h;
    const depthW = Math.max(isBillboard ? 1.2 : 1.4, w * (isBillboard ? 0.08 : 0.10));
    const sideSign = isLeftSide ? -1 : 1;
    const outerX = sideSign < 0 ? bx : (bx + w);

    g.fillStyle = isBillboard ? '#4a4e69' : '#6c757d';
    if (isBillboard) {
      const legW = Math.max(1.6, w * 0.08);
      g.fillRect(bx + w * 0.20, destY - legH, legW, legH);
      g.fillRect(bx + w * 0.72, destY - legH, legW, legH);
      fillQuad(g, bx, by, bx + w, by, bx + w + (sideSign > 0 ? depthW : 0), by - depthW * 0.22, bx + (sideSign < 0 ? -depthW : 0), by - depthW * 0.22, '#2b0959');
    } else {
      const postW = Math.max(3, w * 0.16);
      g.fillRect(destX - postW * 0.5, destY - legH, postW, legH);
    }

    fillQuad(g, outerX, by, outerX + sideSign * depthW, by + depthW * 0.35, outerX + sideSign * depthW, by + h + depthW * 0.35, outerX, by + h, '#090117');

    g.fillStyle = isBillboard ? '#14042e' : '#140326';
    g.fillRect(bx, by, w, h);
    g.strokeStyle = isBillboard ? '#ff2a85' : '#ffbe0b';
    g.lineWidth = Math.max(1.2, unitPx * (isBillboard ? 0.015 : 0.013));
    g.strokeRect(bx, by, w, h);

    if (isBillboard) {
      g.fillStyle = '#ffbe0b';
      g.font = `900 ${Math.round(h * 0.42)}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('TURBO 90', destX, by + h * 0.52, w * 0.84);
    } else {
      g.strokeStyle = '#ff2a85';
      g.lineWidth = Math.max(2.0, h * 0.16);
      g.beginPath();
      g.moveTo(destX - arrowDir * w * 0.18, by + h * 0.24);
      g.lineTo(destX + arrowDir * w * 0.18, by + h * 0.50);
      g.lineTo(destX - arrowDir * w * 0.18, by + h * 0.76);
      g.stroke();
    }
  });
}

function ensurePropSpriteAtlas() {
  if (propSpriteAtlas) return propSpriteAtlas;
  const pair = (fn) => [fn(true), fn(false)];
  try {
    propSpriteAtlas = {
      palmHi: pair((l) => buildPalmSprite(l, 128, false)),
      palmLo: pair((l) => buildPalmSprite(l, 44, true)),
      lampHi: pair((l) => buildLampSprite(l, 128, false)),
      lampLo: pair((l) => buildLampSprite(l, 44, true)),
      billboardHi: pair((l) => buildFramedSignSprite(true, 0, l, 176)),
      billboardLo: pair((l) => buildFramedSignSprite(true, 0, l, 64)),
      chevronRight: pair((l) => buildFramedSignSprite(false, 1, l, 128)),
      chevronLeft: pair((l) => buildFramedSignSprite(false, -1, l, 128))
    };
  } catch (e) {
    propSpriteAtlas = null;
  }
  return propSpriteAtlas;
}

function getSignLabelMipEntry(key, text, color) {
  const cached = signLabelCache.get(key);
  if (cached) return cached;
  try {
    const base = document.createElement('canvas');
    const bctx = base.getContext('2d');
    if (!bctx) return null;

    const fontSpec = `900 ${SIGN_TEXT_BASE_FONT_PX}px sans-serif`;
    bctx.font = fontSpec;
    const baseW = Math.ceil(Math.max(64, Math.ceil(bctx.measureText(text).width + 36)) / 16) * 16;
    base.width = baseW;
    base.height = SIGN_TEXT_BASE_H;
    bctx.font = fontSpec;
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.fillStyle = color;
    bctx.fillText(text, baseW * 0.5, SIGN_TEXT_BASE_H * 0.53);

    const levels = [base];
    let prev = base, mw = baseW, mh = SIGN_TEXT_BASE_H;
    for (let m = 1; m <= 4; m++) {
      mw >>= 1; mh >>= 1;
      const mip = document.createElement('canvas');
      mip.width = mw; mip.height = mh;
      const mctx = mip.getContext('2d');
      if (mctx) {
        mctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in mctx) mctx.imageSmoothingQuality = 'high';
        mctx.drawImage(prev, 0, 0, mw, mh);
      }
      levels.push(mip);
      prev = mip;
    }
    const entry = { levels, aspect: baseW / SIGN_TEXT_BASE_H };
    signLabelCache.set(key, entry);
    return entry;
  } catch (e) {
    return null;
  }
}

function drawWorldSignText(ctx, key, text, color, centerX, centerY, targetFontPx, maxWidth, alpha = 1) {
  if (alpha <= 0.01 || targetFontPx < 0.9 || maxWidth <= 2) return;
  const entry = getSignLabelMipEntry(key, text, color);
  if (!entry) return;

  let drawH = targetFontPx / SIGN_TEXT_FONT_RATIO;
  let drawW = drawH * entry.aspect;
  if (drawW > maxWidth) { drawH *= maxWidth / drawW; drawW = maxWidth; }
  if (drawH < 1.0) return;

  const lv = entry.levels;
  const mip = drawH < 6 ? lv[4] : (drawH < 12 ? lv[3] : (drawH < 24 ? lv[2] : (drawH < 48 ? lv[1] : lv[0])));
  const prevAlpha = ctx.globalAlpha;
  if (alpha < 0.999) ctx.globalAlpha = prevAlpha * alpha;
  ctx.drawImage(mip, centerX - drawW * 0.5, centerY - drawH * 0.5, drawW, drawH);
  ctx.globalAlpha = prevAlpha;
}

export function renderGuardrail(ctx, seg, distRatio = 0, drawShadow = true) {
  if (!seg.guardrailLeft && !seg.guardrailRight) return;
  const horizonFade = distRatio > 0.80 ? MathUtil.clamp((1 - distRatio) / 0.20, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low', isUltra = profile.tier === 'ultra';
  const x1 = seg.p1.screen.x, y1 = seg.p1.screen.y, w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x, y2 = seg.p2.screen.y, w2 = seg.p2.screen.w;
  if (w1 < (isLowTier ? 2.6 : 1.2) || w2 <= 0.5) return;

  const segments = state.segments, totalSegs = segments.length;
  const prevSeg = totalSegs > 0 ? segments[(seg.index - 1 + totalSegs) % totalSegs] : null;
  const nextSeg = totalSegs > 0 ? segments[(seg.index + 1) % totalSegs] : null;
  const clipY = seg.clip;
  const hasClipLimit = clipY !== null && clipY !== undefined;
  const clipLimit = hasClipLimit ? clipY : Infinity;

  const isReflector = (seg.index & 1) === 0;
  const railTopCol = isReflector ? '#ffe066' : '#f8fafc';
  const railCol = isReflector ? '#ffbe0b' : '#cbd5e1';
  const railLowCol = isReflector ? '#ff2a85' : '#64748b';

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) ctx.globalAlpha = prevAlpha * horizonFade;

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const dir = sideIdx === 0 ? -1 : 1, isLeft = dir < 0;
    if (isLeft ? !seg.guardrailLeft : !seg.guardrailRight) continue;

    const gx1 = x1 + dir * w1 * 1.15, gx2 = x2 + dir * w2 * 1.15;
    const gxOut1 = x1 + dir * w1 * 1.195, gxOut2 = x2 + dir * w2 * 1.195;
    if (Math.max(gx1, gx2, gxOut1, gxOut2) < -48 || Math.min(gx1, gx2, gxOut1, gxOut2) > LOGICAL_WIDTH + 48) continue;

    const currS = (isLeft ? seg.guardrailLeftScale : seg.guardrailRightScale) || 1;
    const prevHas = prevSeg ? (isLeft ? prevSeg.guardrailLeft : prevSeg.guardrailRight) : true;
    const nextHas = nextSeg ? (isLeft ? nextSeg.guardrailLeft : nextSeg.guardrailRight) : true;
    const prevS = prevHas ? ((isLeft ? prevSeg.guardrailLeftScale : prevSeg.guardrailRightScale) || 1) : 0;
    const nextS = nextHas ? ((isLeft ? nextSeg.guardrailLeftScale : nextSeg.guardrailRightScale) || 1) : 0;

    const h1 = Math.max(1.5, w1 * 0.21) * (prevHas ? (prevS + currS) * 0.5 : 0.18);
    const h2 = Math.max(1.2, w2 * 0.21) * (nextHas ? (currS + nextS) * 0.5 : 0.18);
    const beamTop1 = y1 - h1, beamTop2 = y2 - h2;
    if (hasClipLimit && Math.min(beamTop1, beamTop2) >= clipY - 0.2) continue;

    if (drawShadow && !isLowTier && y1 > y2 + 0.3 && w1 >= 10) {
      fillClippedQuad(ctx, gx1 - dir * w1 * 0.03, y1, gxOut1, y1, gxOut2, y2, gx2 - dir * w2 * 0.03, y2, 'rgba(6, 2, 16, 0.45)', clipLimit);
    }
    if (w1 >= (isLowTier ? 18 : 8)) {
      const postW = Math.max(1.8, w1 * 0.034);
      ctx.fillStyle = '#334155';
      fillClippedRect(ctx, gx1 - postW * 0.5, beamTop1, postW, y1 - beamTop1, clipLimit);
    }

    const railBot1 = y1 - h1 * 0.24, railBot2 = y2 - h2 * 0.24;
    if (!isUltra && (h1 < 4.5 || (isLowTier && w1 < 28))) {
      renderClippedPolygon(ctx, gx1, beamTop1, gx1, railBot1, gx2, railBot2, gx2, beamTop2, railCol, clipLimit);
    } else {
      const beamBot1 = y1 - h1 * 0.42, beamBot2 = y2 - h2 * 0.42;
      renderClippedPolygon(ctx, gx1, beamBot1, gx1, railBot1, gx2, railBot2, gx2, beamBot2, railLowCol, clipLimit);
      renderClippedPolygon(ctx, gx1, beamTop1, gx1, beamBot1, gx2, beamBot2, gx2, beamTop2, railCol, clipLimit);
      if (!isLowTier || w1 >= 32) {
        renderClippedPolygon(ctx, gx1, beamTop1, gxOut1, beamTop1, gxOut2, beamTop2, gx2, beamTop2, railTopCol, clipLimit);
      }
    }
  }
  ctx.globalAlpha = prevAlpha;
}

function computeArchLayout(destX, destY, roadHalfPx, isStartFinish) {
  const L = _archLayout;
  const archH = roadHalfPx * 0.72, towerOff = roadHalfPx * ARCH_TOWER_OFFSET_NORM;
  const towerW = Math.max(4, roadHalfPx * 0.11), bannerH = archH * 0.25, topY = destY - archH;
  L.archH = archH; L.towerW = towerW; L.sideDepthW = towerW * 0.36; L.bannerH = bannerH;
  L.topY = topY; L.bannerBottomY = topY + bannerH;
  L.leftTowerCenterX = destX - towerOff; L.rightTowerCenterX = destX + towerOff;
  L.leftOuterX = L.leftTowerCenterX - towerW * 0.5; L.leftInnerX = L.leftTowerCenterX + towerW * 0.5;
  L.rightInnerX = L.rightTowerCenterX - towerW * 0.5; L.rightOuterX = L.rightTowerCenterX + towerW * 0.5;
  L.accentColor = isStartFinish ? '#39ff14' : '#00f0ff';
  L.secondaryColor = isStartFinish ? '#ffbe0b' : '#ff2a85';
  L.lineW = MathUtil.clamp(towerW * 0.14, 1.2, 8.0);
  return L;
}

function drawArchTowerShadows(ctx, L, destY, roadHalfPx, clipLimit) {
  const shLen = roadHalfPx * 0.20;
  ctx.fillStyle = 'rgba(6, 2, 16, 0.45)';
  ctx.beginPath();
  const hasL = traceClippedQuad(ctx, L.leftOuterX, destY, L.leftInnerX + L.sideDepthW, destY, L.leftInnerX + L.sideDepthW + L.towerW * 0.25, destY + shLen, L.leftOuterX - L.towerW * 0.15, destY + shLen, clipLimit);
  const hasR = traceClippedQuad(ctx, L.rightInnerX - L.sideDepthW, destY, L.rightOuterX, destY, L.rightOuterX + L.towerW * 0.15, destY + shLen, L.rightInnerX - L.sideDepthW - L.towerW * 0.25, destY + shLen, clipLimit);
  if (hasL || hasR) ctx.fill();
}

export function renderOverheadArchPillarsClipped(ctx, scale, destX, destY, clipY, isStartFinish, drawShadow = true, distRatio = 0) {
  if (scale <= 0) return;
  const archFade = distRatio > 0.88 ? MathUtil.clamp((1 - distRatio) / 0.12, 0, 1) : 1;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  if (archFade <= 0.01 || roadHalfPx < 1.2 || destX + roadHalfPx * 1.55 < -48 || destX - roadHalfPx * 1.55 > state.logicalWidth + 48) return;

  const L = computeArchLayout(destX, destY, roadHalfPx, isStartFinish);
  if (L.archH < 3 || destY < -40 || L.topY > LOGICAL_HEIGHT + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && L.topY >= clipY - 0.2) return;
  const clipLimit = hasClip ? clipY : Infinity;
  const isLowTier = getActiveRenderProfile().tier === 'low';

  const prevAlpha = ctx.globalAlpha;
  if (archFade < 0.999) ctx.globalAlpha = prevAlpha * archFade;
  if (drawShadow && !isLowTier) drawArchTowerShadows(ctx, L, destY, roadHalfPx, clipLimit);

  const needsClip = hasClip && destY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const baseW = L.towerW * 1.42, baseH = Math.max(2, L.archH * 0.055);
  ctx.fillStyle = '#24183b';
  ctx.fillRect(L.leftTowerCenterX - baseW * 0.5, destY - baseH, baseW, baseH);
  ctx.fillRect(L.rightTowerCenterX - baseW * 0.5, destY - baseH, baseW, baseH);

  if (L.sideDepthW > 1.5) {
    ctx.fillStyle = L.sideShadeColor;
    ctx.beginPath();
    traceQuad(ctx, L.leftInnerX, L.bannerBottomY, L.leftInnerX + L.sideDepthW, L.bannerBottomY + L.sideDepthW * 0.45, L.leftInnerX + L.sideDepthW, destY - L.sideDepthW * 0.35, L.leftInnerX, destY);
    traceQuad(ctx, L.rightInnerX - L.sideDepthW, L.bannerBottomY + L.sideDepthW * 0.45, L.rightInnerX, L.bannerBottomY, L.rightInnerX, destY, L.rightInnerX - L.sideDepthW, destY - L.sideDepthW * 0.35);
    ctx.fill();
  }

  ctx.fillStyle = L.darkFrameColor;
  ctx.fillRect(L.leftOuterX, L.topY, L.towerW, L.archH);
  ctx.fillRect(L.rightOuterX, L.topY, L.towerW, L.archH);
  ctx.strokeStyle = L.accentColor;
  ctx.lineWidth = L.lineW;
  ctx.strokeRect(L.leftOuterX, L.topY, L.towerW, L.archH);
  ctx.strokeRect(L.rightOuterX, L.topY, L.towerW, L.archH);

  if (!isLowTier && L.towerW >= 6 && L.archH > 22) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = Math.max(1, L.lineW * 0.65);
    ctx.beginPath();
    const stepH = (L.archH - L.bannerH) * 0.25;
    for (let t = 0; t < 2; t++) {
      const tx = t === 0 ? L.leftOuterX : L.rightOuterX;
      for (let s = 0; s < 4; s++) {
        const sy1 = L.bannerBottomY + s * stepH;
        const even = (s & 1) === 0;
        ctx.moveTo(even ? tx + L.lineW : tx + L.towerW - L.lineW, sy1);
        ctx.lineTo(even ? tx + L.towerW - L.lineW : tx + L.lineW, sy1 + stepH);
      }
    }
    ctx.stroke();
  }

  const gussetSpan = Math.min(roadHalfPx * 0.20, L.bannerH * 1.15);
  if (gussetSpan > 4) {
    const gussetDrop = L.bannerH * 0.85;
    ctx.fillStyle = L.darkFrameColor;
    ctx.strokeStyle = L.accentColor;
    ctx.lineWidth = L.lineW;
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      const ix = side < 0 ? L.leftInnerX : L.rightInnerX;
      ctx.moveTo(ix, L.bannerBottomY - 1);
      ctx.lineTo(ix - side * gussetSpan, L.bannerBottomY - 1);
      ctx.lineTo(ix, L.bannerBottomY + gussetDrop);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
  }

  if (needsClip) ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

export function renderOverheadArchBeam(ctx, scale, destX, destY, clipY, isStartFinish, distRatio = 0) {
  if (scale <= 0) return;
  const archFade = distRatio > 0.88 ? MathUtil.clamp((1 - distRatio) / 0.12, 0, 1) : 1;
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  if (archFade <= 0.01 || roadHalfPx < 1.2 || destX + roadHalfPx * 1.55 < -48 || destX - roadHalfPx * 1.55 > state.logicalWidth + 48) return;

  const L = computeArchLayout(destX, destY, roadHalfPx, isStartFinish);
  const soffitH = Math.max(1.2, L.bannerH * 0.16);
  const rawBeaconR = L.towerW * 0.34, beaconR = MathUtil.clamp(rawBeaconR, 1.5, 22);
  const topBoundY = L.topY - beaconR * 2.5, botBoundY = L.bannerBottomY + soffitH;
  if (L.archH < 3 || botBoundY < -48 || topBoundY > LOGICAL_HEIGHT + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && topBoundY >= clipY - 0.2) return;
  const needsClip = hasClip && botBoundY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);

  const prevAlpha = ctx.globalAlpha;
  if (archFade < 0.999) ctx.globalAlpha = prevAlpha * archFade;

  const overhang = L.towerW * 0.16;
  const beamLeftX = L.leftOuterX - overhang, beamWidth = (L.rightOuterX + overhang) - beamLeftX;
  fillQuad(ctx, beamLeftX, L.bannerBottomY, beamLeftX + beamWidth, L.bannerBottomY, beamLeftX + beamWidth - L.sideDepthW, botBoundY, beamLeftX + L.sideDepthW, botBoundY, L.sideShadeColor);

  ctx.fillStyle = L.darkFrameColor;
  ctx.fillRect(beamLeftX, L.topY, beamWidth, L.bannerH);

  const trimH = Math.max(0.5, L.bannerH * 0.15);
  if (isStartFinish && L.bannerH >= 3.5) {
    const cellW = beamWidth / 16, botTrimY = L.bannerBottomY - trimH;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    for (let c = 0; c < 16; c++) ctx.rect(beamLeftX + c * cellW, (c & 1) === 0 ? L.topY : botTrimY, cellW + 0.4, trimH);
    ctx.fill();
  } else {
    ctx.fillStyle = isStartFinish ? '#cbd5e1' : L.secondaryColor;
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
    const stops = isStartFinish ? HALO_STOPS.beaconStart : HALO_STOPS.beaconCheckpoint;
    const haloR = MathUtil.clamp(rawBeaconR, 1.2, 22);
    drawLightHalo(ctx, L.leftTowerCenterX, beaconY, haloR, L.secondaryColor, haloR * 3.2, stops, beaconHaloFade);
    drawLightHalo(ctx, L.rightTowerCenterX, beaconY, haloR, L.secondaryColor, haloR * 3.2, stops, beaconHaloFade);
  }

  if (getActiveRenderProfile().enableAnamorphic && distRatio < 0.36 && rawBeaconR >= 1.8 && (!hasClip || beaconY < clipY)) {
    const flareType = isStartFinish ? ANAMORPHIC_TYPE.AMBER : ANAMORPHIC_TYPE.PINK;
    const flareW = MathUtil.clamp(beaconR * 9.5, 22, 128), flareH = MathUtil.clamp(beaconR * 1.2, 2.4, 11);
    const flareAlpha = MathUtil.clamp((1 - distRatio / 0.36) * 0.58, 0, 0.58) * archFade;
    drawAnamorphicFlareImmediate(ctx, flareType, L.leftTowerCenterX, beaconY, flareW, flareH, flareAlpha);
    drawAnamorphicFlareImmediate(ctx, flareType, L.rightTowerCenterX, beaconY, flareW, flareH, flareAlpha);
  }

  if (L.bannerH >= 2.0 && L.bannerH < 900) {
    drawWorldSignText(
      ctx, isStartFinish ? 'arch_start' : 'arch_cp', isStartFinish ? 'START / FINISH' : 'CHECKPOINT',
      isStartFinish ? '#39ff14' : '#ffffff', destX, L.topY + L.bannerH * 0.50,
      L.bannerH * 0.52, beamWidth * 0.88, MathUtil.clamp((L.bannerH - 2.0) / 1.8, 0, 1)
    );
  }

  if (needsClip) ctx.restore();
  ctx.globalAlpha = prevAlpha;
}

function drawPoleShadow(ctx, destX, destY, shadowLen, dxMult, shadowDirX, lineW, color, roundCap, clipLimit) {
  let endX = destX + shadowDirX * shadowLen * dxMult, endY = destY + shadowLen;
  if (endY > clipLimit) {
    endX = destX + (endX - destX) * ((clipLimit - destY) / Math.max(0.01, shadowLen));
    endY = clipLimit;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  if (roundCap) ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(destX, destY);
  ctx.lineTo(endX, endY);
  ctx.stroke();
  if (roundCap) ctx.lineCap = 'butt';
}

export function renderSpriteGroundShadow(ctx, sprite, scale, destX, destY, clipY) {
  if (scale <= 0 || destY > LOGICAL_HEIGHT + 24 || getActiveRenderProfile().tier === 'low') return;
  if (sprite.type === 'city_building_3d' || sprite.type === 'city_building_bg') return;

  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const unit = roadHalfPx * SPRITE_SCALE_RATIO;
  const isFullArch = sprite.type === 'start_arch' || sprite.type === 'checkpoint_arch';
  const bound = isFullArch ? roadHalfPx * 1.55 : unit * 1.25;
  if (roadHalfPx < 1.2 || destX + bound < -48 || destX - bound > state.logicalWidth + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (hasClip && destY >= clipY - 0.2) return;
  const clipLimit = hasClip ? clipY : Infinity;
  const shadowDirX = (destX - getSunX()) * 0.0005;

  if (isFullArch) {
    const L = computeArchLayout(destX, destY, roadHalfPx, sprite.type === 'start_arch');
    if (L.archH >= 5) drawArchTowerShadows(ctx, L, destY, roadHalfPx, clipLimit);
  } else if (sprite.type === 'palm' && unit >= 10) {
    drawPoleShadow(ctx, destX, destY, unit * 0.34, 12, shadowDirX, MathUtil.clamp(MathUtil.clamp(unit * 0.055, 1.8, 42) * 1.2, 2, 48), 'rgba(6, 2, 16, 0.42)', true, clipLimit);
  } else if (sprite.type === 'lamp' && unit >= 11) {
    drawPoleShadow(ctx, destX, destY, unit * 0.28, 10, shadowDirX, MathUtil.clamp(MathUtil.clamp(unit * 0.028, 1.8, 24) * 1.1, 1.5, 26), 'rgba(6, 2, 16, 0.40)', false, clipLimit);
  } else if (sprite.type === 'billboard' && unit >= 10) {
    const w = unit * 0.56, bx = destX - w * 0.5, shift = shadowDirX * unit * 3;
    fillClippedQuad(ctx, bx, destY, bx + w, destY, bx + w + shift, destY + unit * 0.22, bx + shift, destY + unit * 0.22, 'rgba(6, 2, 16, 0.42)', clipLimit);
  } else if ((sprite.type === 'chevron_left' || sprite.type === 'chevron_right') && unit >= 10) {
    const w = unit * 0.22, sx = destX - w * 0.5;
    fillClippedQuad(ctx, sx, destY, sx + w, destY, sx + w, destY + unit * 0.14, sx, destY + unit * 0.14, 'rgba(6, 2, 16, 0.38)', clipLimit);
  }
}

// Заливает горизонтальный пояс [v0..v1] перспективной боковой 3D-стены здания
function fillWallBand(ctx, nX, nTopY, nH, fX, fTopY, fH, v0, v1, color, clipLimit) {
  fillClippedQuad(ctx, nX, nTopY + nH * v0, fX, fTopY + fH * v0, fX, fTopY + fH * v1, nX, nTopY + nH * v1, color, clipLimit);
}

export function render3DBuilding(ctx, sprite, farSeg, distRatio = 0) {
  if (!farSeg || farSeg.projectedFrame !== state.frameCounter || farSeg.p1.camera.z <= MIN_BUILDING_CAM_Z) return;
  const horizonFade = distRatio > 0.84 ? MathUtil.clamp((1 - distRatio) / 0.16, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const farScale = farSeg.p1.screen.scale, farRoadW = farSeg.p1.screen.w, trackLength = state.trackLength;
  if (farScale <= 0 || farRoadW < (isLowTier ? 2.6 : 0.8) || trackLength <= 0) return;

  const depthSegs = sprite.depthSegs || 6, depthZ = depthSegs * SEGMENT_LENGTH;
  const nearCamZOrig = farSeg.p1.camera.z - depthZ;
  const isNearClipped = nearCamZOrig < MIN_BUILDING_CAM_Z;
  const clipDeltaZ = isNearClipped ? (MIN_BUILDING_CAM_Z - nearCamZOrig) : 0;
  const nearFrac = MathUtil.clamp(clipDeltaZ / Math.max(1, depthZ), 0, 0.995);

  const nearRoad = sampleRoadAtZ(MathUtil.wrap(sprite.startIdx * SEGMENT_LENGTH + clipDeltaZ, trackLength), _bldgNearSample);
  if (!nearRoad || nearRoad.scale <= 0) return;

  const farRoadX = farSeg.p1.screen.x, farRoadY = farSeg.p1.screen.y;
  const nearScale = nearRoad.scale, nearRoadX = nearRoad.roadCenterX, nearRoadY = nearRoad.roadY;
  const nearRoadW = nearScale * ROAD_WIDTH * PROJ_HALF_WIDTH;

  const variantIdx = (sprite.variant || 0) % CITY_BUILDING_SPECS.length;
  const spec = CITY_BUILDING_SPECS[variantIdx];
  const sideSign = sprite.offset < 0 ? -1 : 1;
  const innerNorm = Math.abs(sprite.offset), outerNorm = innerNorm + (sprite.widthNorm || spec.wMult);

  const nInX = nearRoadX + sideSign * nearRoadW * innerNorm, nOutX = nearRoadX + sideSign * nearRoadW * outerNorm;
  const fInX = farRoadX + sideSign * farRoadW * innerNorm, fOutX = farRoadX + sideSign * farRoadW * outerNorm;
  if (Math.max(nInX, nOutX, fInX, fOutX) < -48 || Math.min(nInX, nOutX, fInX, fOutX) > state.logicalWidth + 48) return;

  const nH = nearRoadW * SPRITE_SCALE_RATIO * spec.hMult, fH = farRoadW * SPRITE_SCALE_RATIO * spec.hMult;
  const nBotY = nearRoadY, nTopY = nearRoadY - nH, fBotY = farRoadY, fTopY = farRoadY - fH;
  const spirePad = (!isNearClipped && spec.spire > 0) ? (nearRoadW * SPRITE_SCALE_RATIO * spec.spire) : 0;
  const approxTopY = Math.min(nTopY - spirePad, fTopY);
  const clipY = nearRoad.clipY, hasClip = clipY !== null && clipY !== undefined;
  if (approxTopY > LOGICAL_HEIGHT + 48 || (hasClip && approxTopY >= clipY - 0.3)) return;
  const clipLimit = hasClip ? clipY : Infinity;

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) ctx.globalAlpha = prevAlpha * horizonFade;
  ensureBuildingFacadeCaches();

  if (sideSign * (fOutX - nOutX) > 0.5) {
    fillWallBand(ctx, nOutX, nTopY, nH, fOutX, fTopY, fH, 0, 1, spec.side, clipLimit);
  }

  if (sideSign * (nInX - fInX) > 0.5) {
    if (!isLowTier && nearRoadW >= 10) {
      fillClippedQuad(ctx, nInX, nBotY, fInX, fBotY, farRoadX + sideSign * farRoadW * (innerNorm - 0.14), fBotY + 1.5, nearRoadX + sideSign * nearRoadW * (innerNorm - 0.14), nBotY + 2.5, 'rgba(5, 2, 14, 0.42)', clipLimit);
    }
    fillWallBand(ctx, nInX, nTopY, nH, fInX, fTopY, fH, 0, 1, spec.side, clipLimit);

    const sideSpanPx = Math.abs(nInX - fInX), detailMinSpan = profile.buildingDetailMinSpanPx || 4;
    if (sideSpanPx >= Math.min(4, detailMinSpan)) {
      fillWallBand(ctx, nInX, nTopY, nH, fInX, fTopY, fH, 0, 0.032, spec.accent, clipLimit);
      fillWallBand(ctx, nInX, nTopY, nH, fInX, fTopY, fH, 0.87, 1.0, '#060212', clipLimit);

      const sideDetailAlpha = MathUtil.clamp((sideSpanPx - detailMinSpan) / 14, 0, 1);
      if (sideDetailAlpha > 0.02) {
        ctx.globalAlpha = prevAlpha * horizonFade * sideDetailAlpha;
        fillWallBand(ctx, nInX, nTopY, nH, fInX, fTopY, fH, 0.81, 0.845, spec.accent, clipLimit);
        if (!isLowTier) fillWallBand(ctx, nInX, nTopY, nH, fInX, fTopY, fH, 0.905, 0.975, 'rgba(0, 240, 255, 0.24)', clipLimit);

        const vStep = 0.65 / spec.rows, vWinH = vStep * 0.50;
        ctx.globalAlpha = prevAlpha * horizonFade * sideDetailAlpha * 0.52;
        for (let pass = 0; pass < 2; pass++) {
          ctx.fillStyle = pass === 0 ? spec.winA : spec.winB;
          ctx.beginPath();
          let hasWin = false;
          for (let r = 0; r < spec.rows; r++) {
            if ((((r + variantIdx) % 3 === 0) ? 1 : 0) !== pass) continue;
            const v0 = 0.11 + r * vStep, v1 = v0 + vWinH;
            if (traceClippedQuad(ctx, nInX, nTopY + nH * v0, fInX, fTopY + fH * v0, fInX, fTopY + fH * v1, nInX, nTopY + nH * v1, clipLimit)) hasWin = true;
          }
          if (hasWin) ctx.fill();
        }

        ctx.globalAlpha = prevAlpha * horizonFade;
        if (!isLowTier || sideSpanPx >= 28) {
          const bayCount = Math.max(3, Math.min(isLowTier ? 3 : 6, depthSegs));
          const visSpan = Math.max(0.01, 1 - nearFrac);
          ctx.fillStyle = spec.side;
          ctx.beginPath();
          let hasPillars = false;
          for (let b = 0; b <= bayCount; b++) {
            const t0 = Math.max(nearFrac, b / bayCount - 0.036), t1 = Math.min(1, b / bayCount + 0.036);
            if (t1 <= t0 + 0.003) continue;
            const u0 = (t0 - nearFrac) / visSpan, u1 = (t1 - nearFrac) / visSpan;
            const p0 = (u0 * nearScale) / Math.max(1e-6, (1 - u0) * farScale + u0 * nearScale);
            const p1 = (u1 * nearScale) / Math.max(1e-6, (1 - u1) * farScale + u1 * nearScale);
            const x0 = MathUtil.lerp(nInX, fInX, p0), x1 = MathUtil.lerp(nInX, fInX, p1);
            const top0 = MathUtil.lerp(nTopY, fTopY, p0), bot0 = MathUtil.lerp(nBotY, fBotY, p0);
            const top1 = MathUtil.lerp(nTopY, fTopY, p1), bot1 = MathUtil.lerp(nBotY, fBotY, p1);
            if (traceClippedQuad(ctx, x0, MathUtil.lerp(top0, bot0, 0.07), x1, MathUtil.lerp(top1, bot1, 0.07), x1, MathUtil.lerp(top1, bot1, 0.80), x0, MathUtil.lerp(top0, bot0, 0.80), clipLimit)) hasPillars = true;
          }
          if (hasPillars) ctx.fill();
        }
      }
    }
  }

  if (!isNearClipped && nTopY < clipLimit - 0.3) {
    const frontX = Math.min(nInX, nOutX), frontW = Math.abs(nOutX - nInX);
    const facadeTex = cityBuildingFacades && cityBuildingFacades[variantIdx];
    if (facadeTex && frontW >= 2) {
      drawCroppedSprite(ctx, facadeTex, frontX, nTopY, frontW, nH, clipY, hasClip);
    } else {
      ctx.fillStyle = spec.body;
      fillClippedRect(ctx, frontX, nTopY, frontW, nH, clipLimit);
      ctx.fillStyle = spec.accent;
      fillClippedRect(ctx, frontX, nTopY, frontW, Math.max(1, nH * 0.03), clipLimit);
    }
    if (frontW >= (isLowTier ? 20 : 8) && Math.min(nBotY, clipLimit) > nTopY + 0.5) {
      ctx.strokeStyle = spec.accent;
      ctx.lineWidth = MathUtil.clamp(frontW * 0.018, 1.0, 3.2);
      ctx.beginPath();
      ctx.moveTo(nInX, nTopY);
      ctx.lineTo(nInX, Math.min(nBotY, clipLimit));
      ctx.stroke();
    }
    if (spec.spire > 0 && frontW >= (isLowTier ? 18 : 8)) {
      const spireH = nearRoadW * SPRITE_SCALE_RATIO * spec.spire;
      if (nTopY - spireH < clipLimit - 0.3) {
        drawSpireWithBeacon(ctx, frontX + frontW * 0.5, nTopY - spireH, Math.max(1.5, frontW * 0.04), spireH, '#24144a', MathUtil.clamp(frontW * 0.036, 1.3, 5.5), clipLimit);
      }
    }
  }
  ctx.globalAlpha = prevAlpha;
}

export function renderSprite(ctx, sprite, scale, destX, destY, clipY, distRatio = 0, drawShadow = true) {
  if (scale <= 0 || sprite.type === 'city_building_3d') return;
  if (sprite.type === 'start_arch' || sprite.type === 'checkpoint_arch') {
    renderOverheadArchPillarsClipped(ctx, scale, destX, destY, clipY, sprite.type === 'start_arch', drawShadow, distRatio);
    return;
  }

  const isCityBg = sprite.type === 'city_building_bg';
  const horizonFade = distRatio > 0.84 ? MathUtil.clamp((1 - distRatio) / 0.16, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const profile = getActiveRenderProfile(), isLowTier = profile.tier === 'low';
  const roadHalfPx = scale * ROAD_WIDTH * PROJ_HALF_WIDTH, unit = roadHalfPx * SPRITE_SCALE_RATIO;
  const bound = isCityBg ? unit * 2.10 : unit * 1.25;
  if (roadHalfPx < (isLowTier ? 2.4 : 1.2) || destX + bound < -48 || destX - bound > state.logicalWidth + 48) return;

  const hasClip = clipY !== null && clipY !== undefined;
  if (isCityBg) {
    ensureBuildingFacadeCaches();
    const bgEntry = cityBgBuildingSprites && cityBgBuildingSprites[(sprite.variant || 0) % CITY_BUILDING_SPECS.length];
    if (!bgEntry) return;
    const drawW = unit * bgEntry.wUnits, drawH = unit * bgEntry.hUnits;
    const drawX = destX - drawW * 0.5, drawY = destY - drawH;
    if (drawY > LOGICAL_HEIGHT + 48 || (hasClip && drawY >= clipY - 0.3)) return;
    const prevAlpha = ctx.globalAlpha;
    if (horizonFade < 0.999) ctx.globalAlpha = prevAlpha * horizonFade;
    drawCroppedSprite(ctx, bgEntry.canvas, drawX, drawY, drawW, drawH, clipY, hasClip);
    ctx.globalAlpha = prevAlpha;
    return;
  }

  const atlas = ensurePropSpriteAtlas();
  if (!atlas) return;

  const sideIdx = sprite.offset < 0 ? 0 : 1, useLowMip = unit < (isLowTier ? 74 : 52);
  let entry = null;
  if (sprite.type === 'palm') entry = (useLowMip ? atlas.palmLo : atlas.palmHi)[sideIdx];
  else if (sprite.type === 'lamp') entry = (useLowMip ? atlas.lampLo : atlas.lampHi)[sideIdx];
  else if (sprite.type === 'billboard') entry = (useLowMip ? atlas.billboardLo : atlas.billboardHi)[sideIdx];
  else if (sprite.type === 'chevron_right') entry = atlas.chevronRight[sideIdx];
  else if (sprite.type === 'chevron_left') entry = atlas.chevronLeft[sideIdx];
  if (!entry) return;

  const drawW = unit * entry.wUnits, drawH = unit * entry.hUnits;
  const drawX = destX - unit * entry.anchorXUnits, drawY = destY - unit * entry.anchorYUnits;
  if (drawY > LOGICAL_HEIGHT + 48 || (hasClip && drawY >= clipY - 0.3)) return;

  if (drawShadow && !isLowTier && unit >= 10 && (!hasClip || destY < clipY - 0.2)) {
    renderSpriteGroundShadow(ctx, sprite, scale, destX, destY, clipY);
  }

  const prevAlpha = ctx.globalAlpha;
  if (horizonFade < 0.999) ctx.globalAlpha = prevAlpha * horizonFade;
  drawCroppedSprite(ctx, entry.canvas, drawX, drawY, drawW, drawH, clipY, hasClip);

  if (sprite.type === 'lamp') {
    const rawLampR = unit * 0.032;
    if (!isLowTier || rawLampR >= 1.8) {
      const lampX = destX + unit * 0.18 * (sideIdx === 0 ? 1 : -1), lampY = destY - unit * 0.78;
      if (!hasClip || lampY < clipY) {
        const haloFade = MathUtil.clamp((rawLampR - (isLowTier ? 1.8 : 0.45)) / 2.6, 0, 1) * horizonFade;
        if (haloFade > 0.01) {
          const haloR = MathUtil.clamp(rawLampR, 1.1, 24);
          drawLightHalo(ctx, lampX, lampY, haloR * 2.6, 'rgba(0, 240, 255, 0.22)', haloR * 4.4, HALO_STOPS.streetLamp, haloFade);
        }
        if (profile.enableAnamorphic && distRatio < 0.22 && rawLampR >= 2.4) {
          const lampR = MathUtil.clamp(rawLampR, 1.4, 24);
          drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.CYAN, lampX, lampY, MathUtil.clamp(lampR * 8.5, 20, 96), MathUtil.clamp(lampR * 1.05, 2.0, 8.5), MathUtil.clamp((1 - distRatio / 0.22) * 0.36, 0, 0.36) * horizonFade);
        }
      }
    }
  }
  ctx.globalAlpha = prevAlpha;
}