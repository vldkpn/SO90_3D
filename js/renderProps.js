import {
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  ROAD_WIDTH,
  SEGMENT_LENGTH
} from './config.js';
import { MathUtil } from './utils.js';
import { state, getSunX } from './state.js';
import {
  MIN_BUILDING_CAM_Z,
  HALO_STOPS,
  ANAMORPHIC_TYPE,
  sampleRoadAtZ,
  beginHorizonClip,
  renderPolygon,
  fillQuad,
  drawLightHalo,
  drawAnamorphicFlareImmediate
} from './renderCore.js';

// Базовое смещение опор арок от центра дороги (синхронизировано с хитбоксами в js/physics.js)
const ARCH_TOWER_OFFSET_NORM = 1.28;
// Коэффициент сохранения визуального размера придорожных спрайтов без искажения от динамического FOV
const SPRITE_SCALE_RATIO = 0.84;

// Размеры предзапечённых фасадов 3D-зданий и мип-кэша дорожных надписей
const CITY_FACADE_W = 96;
const CITY_FACADE_H = 192;
const SIGN_TEXT_BASE_H = 96;
const SIGN_TEXT_BASE_FONT_PX = 68;
const SIGN_TEXT_FONT_RATIO = SIGN_TEXT_BASE_FONT_PX / SIGN_TEXT_BASE_H;

// Профили 6 процедурных вариантов высоток для кольцевого Гран-при (1-й слой — 3D-блоки, 2-й слой — высокие спрайты)
const CITY_BUILDING_SPECS = Object.freeze([
  Object.freeze({ wMult: 1.08, hMult: 2.05, rows: 5, body: '#120829', side: '#090318', accent: '#00f0ff', winA: '#00f0ff', winB: '#90e0ef', spire: 0.28 }),
  Object.freeze({ wMult: 1.24, hMult: 1.70, rows: 4, body: '#170933', side: '#0b041f', accent: '#ff2a85', winA: '#ff66b2', winB: '#ffbe0b', spire: 0.00 }),
  Object.freeze({ wMult: 0.96, hMult: 2.45, rows: 6, body: '#100724', side: '#070214', accent: '#ffbe0b', winA: '#ffbe0b', winB: '#00f0ff', spire: 0.38 }),
  Object.freeze({ wMult: 1.32, hMult: 1.50, rows: 4, body: '#190b38', side: '#0c0420', accent: '#39ff14', winA: '#80f4ff', winB: '#ff5ca8', spire: 0.00 }),
  Object.freeze({ wMult: 1.04, hMult: 2.20, rows: 5, body: '#14082e', side: '#09031a', accent: '#ff2a85', winA: '#00e5ff', winB: '#ffbe0b', spire: 0.22 }),
  Object.freeze({ wMult: 1.18, hMult: 1.88, rows: 5, body: '#110829', side: '#080318', accent: '#00f0ff', winA: '#ffbe0b', winB: '#ff5ca8', spire: 0.16 })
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

// Offscreen-кэш фасадов высоток и мип-кэш надписей на щитах и арках
let cityBuildingFacades = null;
const signLabelCache = new Map();

// Переиспользуемые scratch-буферы (0 аллокаций в горячем цикле отрисовки)
const _bldgNearSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };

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
 * Однократная генерация предзапечённых фасадов 6 вариантов 3D-высоток
 * (этажность, карниз, витрины и неоновый пояс 1:1 синхронизированы с боковой 3D-стеной).
 */
function ensureBuildingFacadeCaches() {
  if (cityBuildingFacades) return;

  try {
    const facades = [];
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
      facades.push(bc);
    }
    cityBuildingFacades = facades;
  } catch (e) {
    cityBuildingFacades = null;
  }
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

  ensureBuildingFacadeCaches();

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
    ensureBuildingFacadeCaches();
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