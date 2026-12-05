import { MathUtil } from './utils.js';
import { state, isWetRoadActive, getActiveRenderProfile } from './state.js';
import {
  HALO_STOPS,
  ANAMORPHIC_TYPE,
  fillQuad,
  drawLightHalo,
  drawAnamorphicFlareImmediate
} from './renderCore.js';
import {
  BODY_MID,
  BODY_SHOULDER,
  ROOF_TOP,
  BODY_W_BOT,
  BODY_W_BUMPER_TOP,
  BODY_W_MID,
  BODY_W_TOP,
  createSectionSlot,
  evalCarSection,
  getMappedGradientFill
} from './renderCarBody.js';

const _secWingFront = createSectionSlot();
const rivalLabelCache = new Map();
let playerPlateSprites = null;
let trafficPlateMipSets = null;

const TRAFFIC_PLATE_GLYPHS = Object.freeze([
  [5, 10, 5, 9], [12, 10, 5, 9], [20, 13, 4, 3], [27, 10, 4, 9], [33, 10, 4, 9], [39, 10, 4, 9]
]);

function createOffscreen(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d') };
}

function buildHalfMipCanvas(src, w, h) {
  const { c, g } = createOffscreen(w, h);
  if (g) {
    g.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in g) g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
  }
  return c;
}

function fillRectAlpha(ctx, x, y, w, h, color, alpha) {
  if (alpha <= 0.01) return;
  const prev = ctx.globalAlpha;
  if (alpha < 0.999) ctx.globalAlpha = prev * alpha;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = prev;
}

function ensurePlayerPlateSprites() {
  if (playerPlateSprites) return playerPlateSprites;
  try {
    const styles = [['#ffffff', '#140326'], ['#d8d2e2', '#140326'], ['#1f1b2b', '#5c5373']];
    playerPlateSprites = styles.map(([bg, fg]) => {
      const { c, g } = createOffscreen(48, 24);
      if (g) {
        g.fillStyle = bg;
        g.fillRect(0, 0, 48, 24);
        g.fillStyle = fg;
        g.font = '900 18px sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('01', 24, 13);
      }
      return c;
    });
  } catch (e) {
    playerPlateSprites = null;
  }
  return playerPlateSprites;
}

function selectTrafficPlateMip(damaged, plateH) {
  if (!trafficPlateMipSets) {
    try {
      trafficPlateMipSets = [0, 1].map((dmg) => {
        const { c: c0, g } = createOffscreen(48, 24);
        if (g) {
          g.fillStyle = dmg ? '#8e889c' : '#f4f1ea';
          g.fillRect(0, 0, 48, 24);
          g.fillStyle = dmg ? '#495066' : '#2563eb';
          g.fillRect(0, 0, 48, 6);
          g.fillStyle = dmg ? '#2a2438' : '#140326';
          for (let i = 0; i < TRAFFIC_PLATE_GLYPHS.length; i++) {
            const r = TRAFFIC_PLATE_GLYPHS[i];
            g.fillRect(r[0], r[1], r[2], r[3]);
          }
        }
        const c1 = buildHalfMipCanvas(c0, 24, 12);
        return [c0, c1, buildHalfMipCanvas(c1, 12, 6)];
      });
    } catch (e) {
      return (trafficPlateMipSets = null);
    }
  }
  const levels = trafficPlateMipSets[damaged ? 1 : 0];
  return plateH < 5.0 ? levels[2] : (plateH < 11.0 ? levels[1] : levels[0]);
}

function getRivalLabelSprite(num, name) {
  const text = `#${num} ${name}`;
  const cached = rivalLabelCache.get(text);
  if (cached) return cached;
  try {
    const { c, g } = createOffscreen(16, 18);
    if (!g) return null;
    g.font = '800 10px sans-serif';
    c.width = Math.max(28, Math.ceil(g.measureText(text).width) + 10);
    g.font = '800 10px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 2.6;
    g.strokeStyle = 'rgba(9, 2, 22, 0.85)';
    g.strokeText(text, c.width * 0.5, 9);
    g.fillStyle = '#ffffff';
    g.fillText(text, c.width * 0.5, 9);
    if (rivalLabelCache.size >= 32) rivalLabelCache.delete(rivalLabelCache.keys().next().value);
    rivalLabelCache.set(text, c);
    return c;
  } catch (e) {
    return null;
  }
}

function resolveDamageSide(opts) {
  return opts.spoilerDamageSide !== 0
    ? opts.spoilerDamageSide
    : (opts.leftDamageLevel >= opts.rightDamageLevel ? -1 : 1);
}

function drawWingEndplate(ctx, w0, wingH, primary, rX, rY, fX, fY, minW) {
  const fade = w0 < minW ? 0 : MathUtil.clamp((w0 - minW) / 7, 0, 1);
  if (fade <= 0.02) return;
  const prev = ctx.globalAlpha;
  if (fade < 0.999) ctx.globalAlpha = prev * fade;
  const up = wingH * 0.22, dn = wingH * 0.34;
  fillQuad(ctx, rX, rY - up, fX, fY - up * 0.85, fX, fY + dn * 0.85, rX, rY + dn, '#140326');
  ctx.strokeStyle = primary;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(rX, rY - up + 1);
  ctx.lineTo(fX, fY - up * 0.85 + 1);
  ctx.stroke();
  ctx.globalAlpha = prev;
}

function drawBrokenStrutStub(ctx, baseX, baseY, tipX, tipY, strutW, showCap) {
  ctx.strokeStyle = '#140326';
  ctx.lineWidth = Math.min(strutW, 10);
  ctx.beginPath();
  ctx.moveTo(baseX, baseY);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  if (showCap) {
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(tipX - strutW * 0.5, tipY - 1, strutW, 1.8);
  }
}

function renderCarSpoiler(ctx, C, opts, trunkRearY, drawEndplates, endplateMinW) {
  const s0 = C.s0, w0 = s0.w, sWF = evalCarSection(C, 0.11, _secWingFront);
  const wingH = Math.max(2.2, s0.h * 0.16), strutW = Math.max(1.4, w0 * 0.042);
  const trunkFrontY = sWF.cy - sWF.h * BODY_SHOULDER, lipH = Math.max(1.5, s0.h * 0.045);
  const stage = opts.isPlayer ? (opts.spoilerStage || 0) : 0, breakLeft = resolveDamageSide(opts) < 0;

  if (stage >= 3) {
    if (w0 < 12) return;
    const lX = s0.cx - w0 * 0.30, rX = s0.cx + w0 * 0.30, showCap = w0 >= 18;
    drawBrokenStrutStub(ctx, lX, trunkRearY, lX - strutW * 0.55, trunkRearY - wingH * (breakLeft ? 0.22 : 0.30), strutW, showCap);
    drawBrokenStrutStub(ctx, rX, trunkRearY, rX + strutW * 0.45, trunkRearY - wingH * (breakLeft ? 0.30 : 0.22), strutW, showCap);
    return;
  }

  if (stage === 2) {
    const bSign = breakLeft ? -1 : 1, iSign = -bSign, stubX = s0.cx + bSign * w0 * 0.30;
    drawBrokenStrutStub(ctx, stubX, trunkRearY, stubX + bSign * strutW * 0.65, trunkRearY - wingH * 0.32, strutW, w0 >= 18);
    const outRearY = trunkRearY - wingH, inRearY = outRearY + wingH * 0.06;
    const outFrontY = trunkFrontY - wingH * 0.85, inFrontY = outFrontY + wingH * 0.06;
    ctx.fillStyle = '#140326';
    ctx.fillRect(s0.cx + iSign * w0 * 0.30 - strutW * 0.5, outRearY, strutW, wingH);

    const inFrac = -bSign * 0.02, outFrac = iSign * 0.43;
    const xInR = s0.cx + w0 * inFrac, xOutR = s0.cx + w0 * outFrac;
    const xInF = sWF.cx + sWF.w * (inFrac * 0.95), xOutF = sWF.cx + sWF.w * (outFrac * 0.95);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(xInR, inRearY);
    ctx.lineTo(xOutR, outRearY);
    ctx.lineTo(xOutF, outFrontY);
    ctx.lineTo(xInF, inFrontY);
    ctx.lineTo((xInR + xInF) * 0.5 - bSign * w0 * 0.032, (inRearY + inFrontY) * 0.5);
    ctx.closePath();
    ctx.fill();
    fillQuad(ctx, xInR, inRearY, xOutR, outRearY, xOutR, outRearY + lipH, xInR, inRearY + lipH, '#140326');
    if (drawEndplates) drawWingEndplate(ctx, w0, wingH, opts.primary, xOutR, outRearY, xOutF, outFrontY, endplateMinW);
    return;
  }

  const lDrop = stage === 1 && breakLeft ? wingH * 0.40 : 0;
  const rDrop = stage === 1 && !breakLeft ? wingH * 0.40 : 0;
  const lRearY = trunkRearY - wingH + lDrop, rRearY = trunkRearY - wingH + rDrop;
  const lFrontY = trunkFrontY - wingH * 0.85 + lDrop * 0.85, rFrontY = trunkFrontY - wingH * 0.85 + rDrop * 0.85;
  if (stage === 1) {
    ctx.strokeStyle = '#140326';
    ctx.lineWidth = Math.min(strutW, 10);
    ctx.beginPath();
    ctx.moveTo(s0.cx - w0 * 0.30, trunkRearY);
    ctx.lineTo(s0.cx - w0 * (breakLeft ? 0.33 : 0.31), lRearY + 1);
    ctx.moveTo(s0.cx + w0 * 0.30, trunkRearY);
    ctx.lineTo(s0.cx + w0 * (breakLeft ? 0.31 : 0.33), rRearY + 1);
    ctx.stroke();
  } else {
    ctx.fillStyle = '#140326';
    ctx.fillRect(s0.cx - w0 * 0.32, lRearY, strutW, wingH);
    ctx.fillRect(s0.cx + w0 * 0.32 - strutW, rRearY, strutW, wingH);
  }
  fillQuad(ctx, s0.cx - w0 * 0.43, lRearY, s0.cx + w0 * 0.43, rRearY, sWF.cx + sWF.w * 0.41, rFrontY, sWF.cx - sWF.w * 0.41, lFrontY, '#ffffff');
  fillQuad(ctx, s0.cx - w0 * 0.43, lRearY, s0.cx + w0 * 0.43, rRearY, s0.cx + w0 * 0.43, rRearY + lipH, s0.cx - w0 * 0.43, lRearY + lipH, '#140326');
  if (drawEndplates) {
    drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx - w0 * 0.43, lRearY, sWF.cx - sWF.w * 0.41, lFrontY, endplateMinW);
    drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx + w0 * 0.43, rRearY, sWF.cx + sWF.w * 0.41, rFrontY, endplateMinW);
  }
}

function computeBrokenBulbFlicker(clockMs, phaseOffset) {
  const t = clockMs * 0.001 + phaseOffset;
  const wave = Math.sin(t * 17.3) * 0.34 + Math.sin(t * 37.9 + 1.1) * 0.32 + Math.sin(t * 58.7 + 2.4) * 0.22 + Math.sin(t * 7.1 + 0.5) * 0.12;
  return wave < -0.08 ? 0 : MathUtil.clamp(0.24 + (wave + 0.08) * 0.38, 0.24, 0.60);
}

function drawShatteredLamp(ctx, x, y, w, h, wNear, anchorRight, bgCol, shardCol, glintCol, glow, outerCol, bulbCol, bulbXFrac, bulbWFrac) {
  ctx.fillStyle = bgCol;
  ctx.fillRect(x, y, w, h);
  if (wNear >= 20) {
    const ax = anchorRight ? x + w : x, dir = anchorRight ? -1 : 1;
    fillQuad(ctx, ax, y, ax + dir * w * 0.50, y, ax + dir * w * 0.25, y + h, ax, y + h, shardCol);
    ctx.fillStyle = glintCol;
    ctx.fillRect(x + (anchorRight ? w * 0.17 : w * 0.60), y + h * 0.23, w * 0.22, h * 0.47);
  }
  if (glow > 0.01) {
    fillRectAlpha(ctx, x + w * 0.17, y + h * 0.18, w * 0.66, h * 0.64, outerCol, glow);
    fillRectAlpha(ctx, x + w * bulbXFrac, y + h * 0.29, w * bulbWFrac, h * 0.42, bulbCol, glow);
  }
}

function drawTaillightUnit(ctx, x, y, w, h, wNear, isLeft, isBroken, intactLit, braking, brokenGlow) {
  if (isBroken) {
    drawShatteredLamp(ctx, x, y, w, h, wNear, isLeft, '#18040b', brokenGlow > 0.01 ? '#730e29' : '#5c0a20', 'rgba(200, 215, 232, 0.28)', brokenGlow, '#b81d42', '#ff8fa3', isLeft ? 0.42 : 0.34, 0.24);
  } else {
    ctx.fillStyle = intactLit && braking ? '#ff4d6d' : (intactLit ? '#9e0b28' : '#3d0815');
    ctx.fillRect(x, y, w, h);
  }
}

function drawPlayerReverseLight(ctx, rx, ry, revW, revH, wNear, isLeft, isReversing, isBroken, isCracked, isTotalWreck, brokenGlow, crackedLit) {
  if (isBroken) {
    drawShatteredLamp(ctx, rx, ry, revW, revH, wNear, !isLeft, '#130e1d', brokenGlow > 0.01 ? '#574a6b' : '#3d334d', 'rgba(205, 222, 240, 0.26)', isReversing ? brokenGlow : 0, '#9fb3c8', '#eef7ff', 0.34, 0.32);
    return;
  }
  ctx.fillStyle = isCracked
    ? (isReversing ? (crackedLit ? '#e2f1f8' : '#4a3d59') : (isTotalWreck ? '#241e2e' : '#332740'))
    : (isReversing ? '#ffffff' : (isTotalWreck ? '#262030' : '#3a2d47'));
  ctx.fillRect(rx, ry, revW, revH);
  if (isCracked && wNear >= 20) {
    ctx.strokeStyle = isReversing && crackedLit ? 'rgba(30, 18, 46, 0.68)' : 'rgba(18, 8, 30, 0.85)';
    ctx.lineWidth = MathUtil.clamp(revH * 0.14, 0.9, 1.8);
    ctx.beginPath();
    ctx.moveTo(rx + revW * (isLeft ? 0.18 : 0.82), ry);
    ctx.lineTo(rx + revW * (isLeft ? 0.56 : 0.44), ry + revH * 0.55);
    ctx.lineTo(rx + revW * (isLeft ? 0.82 : 0.18), ry + revH);
    ctx.stroke();
  }
}

function drawTurnLens(ctx, w0, x, y, w, h, isLit, drawGloss) {
  ctx.fillStyle = isLit ? '#ffbe0b' : '#7c4308';
  ctx.fillRect(x, y, w, h);
  if (!isLit && drawGloss && w0 > 14) {
    fillRectAlpha(ctx, x, y, w, h * 0.28, 'rgba(255, 200, 96, 0.28)', MathUtil.clamp((w0 - 14) / 14, 0, 1));
  }
}

function drawBrakeSideHalo(ctx, intactLit, brokenGlow, lampX, lightW, lampCy, hardR, hardCol, softR, fade, brokenBias) {
  if (intactLit) {
    drawLightHalo(ctx, lampX + lightW * 0.5, lampCy, hardR, hardCol, softR, HALO_STOPS.brakeLight, fade);
  } else if (brokenGlow > 0.01) {
    drawLightHalo(ctx, lampX + lightW * brokenBias, lampCy, hardR * 0.68, 'rgba(255, 42, 95, 0.24)', softR * 0.70, HALO_STOPS.brakeLight, fade * brokenGlow * 0.58);
  }
}

function drawRevSideHalo(ctx, isBroken, isCracked, crackedLit, brokenGlow, revCx, revCy, revW) {
  if (!isBroken && crackedLit) {
    drawLightHalo(ctx, revCx, revCy, revW * 1.5, 'rgba(220, 250, 255, 0.50)', revW * 2.6, HALO_STOPS.reverseLight, isCracked ? 0.80 : 1.0);
  } else if (isBroken && brokenGlow > 0.01) {
    drawLightHalo(ctx, revCx, revCy, revW * 1.05, 'rgba(210, 240, 255, 0.30)', revW * 1.78, HALO_STOPS.reverseLight, brokenGlow * 0.55);
  }
}

function drawTurnSideHalo(ctx, turnX, turnW, lightY, lightH, lampCy, hardR, softR, fade) {
  drawLightHalo(ctx, turnX + turnW * 0.5, lampCy, hardR, 'rgba(255, 190, 11, 0.52)', softR, HALO_STOPS.turnSignal, fade);
  ctx.fillStyle = '#fff9db';
  ctx.fillRect(turnX + turnW * 0.18, lightY + lightH * 0.18, turnW * 0.64, lightH * 0.64);
}

export function renderCarNearPanel(ctx, C, opts, isSilhouetteLod) {
  const s0 = C.s0, w0 = s0.w;
  const rearTopY = s0.cy - s0.h, trunkLipY = s0.cy - s0.h * BODY_SHOULDER;
  const profile = getActiveRenderProfile(), isLowTier = profile.tier === 'low', isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const isDetailedCar = opts.isPlayer || isUltra || midLodW <= 0 || w0 >= midLodW;

  if (isSilhouetteLod && !isUltra) {
    fillQuad(ctx, s0.cx - w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance, s0.cx + w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance, s0.cx + w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop, s0.cx - w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop, '#151124');
    fillQuad(ctx, s0.cx - w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop, s0.cx + w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop, s0.cx + w0 * BODY_W_TOP, trunkLipY, s0.cx - w0 * BODY_W_TOP, trunkLipY, opts.primary);
    const lW = w0 * 0.16, lH = Math.max(1.2, s0.h * 0.13), lY = s0.cy - s0.h * 0.535;
    ctx.fillStyle = opts.dir === -1
      ? (opts.damagedByPlayer ? '#241f33' : (opts.highBeamFlashing ? '#e0ffff' : '#ffffff'))
      : (opts.braking ? '#ff4d6d' : '#b81034');
    ctx.fillRect(s0.cx - w0 * 0.395, lY, lW, lH);
    ctx.fillRect(s0.cx + w0 * 0.395 - lW, lY, lW, lH);
    return;
  }

  const beltH = opts.isPlayer ? C.bodyClearance : C.bumperTop, beltW = opts.isPlayer ? BODY_W_BOT : BODY_W_BUMPER_TOP;
  fillQuad(ctx, s0.cx - w0 * beltW, s0.cy - s0.h * beltH, s0.cx + w0 * beltW, s0.cy - s0.h * beltH, s0.cx + w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID, s0.cx - w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID, opts.secondary);
  fillQuad(ctx, s0.cx - w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID, s0.cx + w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID, s0.cx + w0 * BODY_W_TOP, trunkLipY, s0.cx - w0 * BODY_W_TOP, trunkLipY, opts.primary);

  const minLipW = isUltra ? 6 : 12;
  if (isDetailedCar && (!isLowTier || opts.isPlayer) && w0 >= minLipW) {
    const lipAlpha = opts.isPlayer ? 1 : MathUtil.clamp((w0 - minLipW) / 8, 0, 1);
    if (lipAlpha > 0.02) {
      const prev = ctx.globalAlpha;
      if (lipAlpha < 0.999) ctx.globalAlpha = prev * lipAlpha;
      ctx.strokeStyle = MathUtil.shadeHex(opts.primary, 1.18);
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.016, 1.0, 3.5);
      ctx.beginPath();
      ctx.moveTo(s0.cx - w0 * BODY_W_TOP, trunkLipY);
      ctx.lineTo(s0.cx + w0 * BODY_W_TOP, trunkLipY);
      ctx.stroke();
      ctx.globalAlpha = prev;
    }
  }

  if (opts.isPlayer) {
    const panelHalfW = w0 * 0.422, panelX = s0.cx - panelHalfW, panelW = panelHalfW * 2;
    const padY = s0.h * 0.021, panelY = s0.cy - s0.h * 0.535 - padY, panelH = s0.h * 0.12 + padY * 2;
    ctx.fillStyle = opts.isTotalWreck ? '#16040e' : '#240514';
    ctx.fillRect(panelX, panelY, panelW, panelH);
    if (w0 >= 14) {
      ctx.strokeStyle = '#11020b';
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.018, 0.9, 2.4);
      ctx.strokeRect(panelX, panelY, panelW, panelH);
      if (w0 >= 20) {
        ctx.strokeStyle = 'rgba(255, 115, 168, 0.25)';
        ctx.lineWidth = MathUtil.clamp(s0.h * 0.013, 0.8, 1.8);
        ctx.beginPath();
        ctx.moveTo(panelX, panelY + panelH + 0.6);
        ctx.lineTo(panelX + panelW, panelY + panelH + 0.6);
        ctx.stroke();
        const sepW = Math.max(0.9, w0 * 0.006);
        ctx.fillStyle = '#12020a';
        ctx.beginPath();
        for (let k = -1; k <= 1; k += 2) {
          ctx.rect(s0.cx + k * w0 * 0.2325 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
          ctx.rect(s0.cx + k * w0 * 0.132 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
        }
        ctx.fill();
      }
    }
  }

  const dmgSide = resolveDamageSide(opts);
  const hasPlayerRearWear = opts.isPlayer && (opts.visualDamageLevel >= 1 || opts.rearDamageLevel >= 1);
  let leftBumperDrop = 0, rightBumperDrop = 0;
  if (opts.isPlayer && (opts.visualDamageLevel >= 2 || opts.rearDamageLevel >= 1)) {
    const dropAmt = Math.min(s0.h * 0.085, s0.h * (0.025 + Math.max(opts.rearDamageLevel, opts.visualDamageLevel - 1) * 0.016));
    if (opts.isTotalWreck || (opts.leftDamageLevel >= 2 && opts.rightDamageLevel >= 2)) {
      leftBumperDrop = dropAmt * 0.85;
      rightBumperDrop = dropAmt * 0.65;
    } else if (dmgSide < 0) leftBumperDrop = dropAmt;
    else rightBumperDrop = dropAmt;
  }

  if (hasPlayerRearWear && C.wNear >= 20) {
    const gapBig = Math.max(1.6, s0.h * (0.022 + Math.min(3, opts.visualDamageLevel) * 0.008)), gapSmall = Math.max(0.8, s0.h * 0.012);
    fillQuad(ctx, s0.cx - w0 * 0.34, trunkLipY, s0.cx + w0 * 0.34, trunkLipY, s0.cx + w0 * 0.33, trunkLipY + (dmgSide > 0 ? gapBig : gapSmall), s0.cx - w0 * 0.33, trunkLipY + (dmgSide < 0 ? gapBig : gapSmall), 'rgba(10, 2, 16, 0.72)');
    if (opts.visualDamageLevel >= 2 || opts.rearDamageLevel >= 1) {
      const dTopY = s0.cy - s0.h * 0.54, dBotY = s0.cy - s0.h * 0.40, dLeftX = s0.cx - w0 * 0.115, dRightX = s0.cx + w0 * 0.115;
      const dPeakX = s0.cx + dmgSide * w0 * 0.04, dPeakY = MathUtil.lerp(dTopY, dBotY, 0.48);
      fillQuad(ctx, dLeftX, dTopY, dPeakX, dPeakY, dPeakX - dmgSide * w0 * 0.02, dBotY, dLeftX + w0 * 0.02, dBotY, 'rgba(30, 3, 18, 0.38)');
      fillQuad(ctx, dPeakX, dPeakY, dRightX, dTopY, dRightX - w0 * 0.02, dBotY, dPeakX - dmgSide * w0 * 0.02, dBotY, 'rgba(18, 2, 12, 0.24)');
      ctx.strokeStyle = 'rgba(255, 195, 222, 0.36)';
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.016, 1.0, 3.0);
      ctx.beginPath();
      ctx.moveTo(dPeakX, dPeakY);
      ctx.lineTo(dmgSide < 0 ? dLeftX : dRightX, dTopY);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(218, 226, 240, 0.46)';
    ctx.lineWidth = MathUtil.clamp(s0.h * 0.018, 1.0, 3.0);
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      if ((side < 0 ? opts.leftDamageLevel : opts.rightDamageLevel) < 1) continue;
      const xOut = s0.cx + side * w0 * 0.456, xIn = s0.cx + side * w0 * 0.410;
      ctx.moveTo(xOut, s0.cy - s0.h * 0.53);
      ctx.lineTo(xIn, s0.cy - s0.h * 0.47);
      ctx.moveTo(xOut - side * w0 * 0.008, s0.cy - s0.h * 0.45);
      ctx.lineTo(xIn + side * w0 * 0.006, s0.cy - s0.h * 0.40);
    }
    ctx.stroke();
  }

  fillQuad(ctx, s0.cx - w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance + leftBumperDrop, s0.cx + w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance + rightBumperDrop, s0.cx + w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop + rightBumperDrop, s0.cx - w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop + leftBumperDrop, '#151124');

  if (hasPlayerRearWear && C.wNear >= 20) {
    ctx.strokeStyle = 'rgba(176, 184, 206, 0.36)';
    ctx.lineWidth = MathUtil.clamp(s0.h * 0.018, 1.0, 3.0);
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      if ((side < 0 ? opts.leftDamageLevel : opts.rightDamageLevel) < 1 && opts.rearDamageLevel < 2) continue;
      const dropA = MathUtil.lerp(leftBumperDrop, rightBumperDrop, side < 0 ? 0.04 : 0.96);
      const dropB = MathUtil.lerp(leftBumperDrop, rightBumperDrop, side < 0 ? 0.15 : 0.85);
      const xOut = s0.cx + side * w0 * 0.445, xIn = s0.cx + side * w0 * 0.335;
      ctx.moveTo(xOut, s0.cy - s0.h * (C.bodyClearance + 0.095) + dropA);
      ctx.lineTo(xIn, s0.cy - s0.h * (C.bodyClearance + 0.075) + dropB);
      ctx.moveTo(xOut - side * w0 * 0.015, s0.cy - s0.h * (C.bodyClearance + 0.060) + dropA);
      ctx.lineTo(xIn + side * w0 * 0.02, s0.cy - s0.h * (C.bodyClearance + 0.045) + dropB);
    }
    ctx.stroke();
  }

  if (opts.isPlayer) {
    const flameY = s0.cy - s0.h * (C.bodyClearance + 0.03), lPipeX = s0.cx - w0 * 0.26, rPipeX = s0.cx + w0 * 0.26;
    if (C.wNear >= 20) {
      const rx = Math.max(2.0, w0 * 0.028), ry = Math.max(1.6, s0.h * 0.026), pad = MathUtil.clamp(w0 * 0.008, 0.8, 2.2);
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.rect(lPipeX - rx - pad, flameY - ry - pad, (rx + pad) * 2, (ry + pad) * 2);
      ctx.rect(rPipeX - rx - pad, flameY - ry - pad, (rx + pad) * 2, (ry + pad) * 2);
      ctx.fill();
      ctx.fillStyle = '#090612';
      ctx.beginPath();
      ctx.rect(lPipeX - rx, flameY - ry, rx * 2, ry * 2);
      ctx.rect(rPipeX - rx, flameY - ry, rx * 2, ry * 2);
      ctx.fill();
    }
    if (opts.showExhaustFlame || opts.showBackfireFlame) {
      const pulse = 0.5 + 0.5 * Math.sin(state.animClockMs * 0.08);
      if (opts.showBackfireFlame) {
        const bfR = 6.8 + pulse * 5.1;
        drawLightHalo(ctx, lPipeX, flameY, bfR, '#ff7b00', bfR * 2.15, HALO_STOPS.backfire);
        drawLightHalo(ctx, rPipeX, flameY, bfR * 0.8, '#ff7b00', bfR * 1.75, HALO_STOPS.backfire);
        if (state.settings.lightStyle !== 'soft') {
          ctx.fillStyle = '#fff3b0';
          ctx.beginPath();
          ctx.arc(lPipeX, flameY, bfR * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const fR = (opts.isSlipstreamingFlame ? 6.5 : 4.55) + pulse * 4.2;
        const fCol = opts.isSlipstreamingFlame ? '#39ff14' : '#00f0ff';
        const stops = opts.isSlipstreamingFlame ? HALO_STOPS.flameSlipstream : HALO_STOPS.flameNormal;
        drawLightHalo(ctx, lPipeX, flameY, fR, fCol, fR * 2.1, stops);
        drawLightHalo(ctx, rPipeX, flameY, fR, fCol, fR * 2.1, stops);
      }
    }
  }

  const isStreetTraffic = !opts.isPlayer && !opts.isRival;
  const opticFrame = !isStreetTraffic ? 0 : (opts.type === 'van' ? 2 : (opts.type === 'sedan' ? 1 : 0));
  const turnW = w0 * 0.062, lightW = w0 * (isStreetTraffic ? 0.152 : 0.155), lightH = s0.h * 0.12, lightY = s0.cy - s0.h * 0.535;
  const leftTurnX = s0.cx - w0 * 0.450, rightTurnX = s0.cx + w0 * 0.450 - turnW;
  const leftLightX = isStreetTraffic ? (leftTurnX + turnW) : (s0.cx - w0 * 0.395);
  const rightLightX = isStreetTraffic ? (rightTurnX - lightW) : (s0.cx + w0 * 0.395 - lightW);

  const leftTailLit = !opts.leftLightBroken && !opts.leftLightFlicker;
  const rightTailLit = !opts.rightLightBroken && !opts.rightLightFlicker;
  const leftBrokenBrakeGlow = opts.isPlayer && opts.braking && opts.leftLightBroken && opts.brokenStopSide < 0 ? computeBrokenBulbFlicker(state.animClockMs, 0.0) : 0;
  const rightBrokenBrakeGlow = opts.isPlayer && opts.braking && opts.rightLightBroken && opts.brokenStopSide > 0 ? computeBrokenBulbFlicker(state.animClockMs, 1.35) : 0;
  let leftTurnLit = false, rightTurnLit = false;

  if (opticFrame > 0 && isDetailedCar && !isLowTier && w0 > 8) {
    const pad = opticFrame === 2 ? Math.min(2.2, w0 * 0.010) : Math.min(0.95, w0 * 0.005);
    const frameAlpha = pad > 0.04 ? MathUtil.clamp((w0 - 8) / 14, 0, 1) : 0;
    const clusterW = turnW + lightW;
    fillRectAlpha(ctx, leftTurnX - pad, lightY - pad, clusterW + pad * 2, lightH + pad * 2, '#120a20', frameAlpha);
    fillRectAlpha(ctx, rightLightX - pad, lightY - pad, clusterW + pad * 2, lightH + pad * 2, '#120a20', frameAlpha);
  }

  if (opts.dir === -1) {
    const grilleW = w0 * (isStreetTraffic ? 0.37 : 0.42);
    ctx.fillStyle = '#0d091a';
    ctx.fillRect(s0.cx - grilleW * 0.5, lightY + lightH * 0.1, grilleW, lightH * 0.85);
    ctx.fillStyle = opts.damagedByPlayer ? '#241f33' : (opts.highBeamFlashing ? '#e0ffff' : '#ffffff');
    ctx.fillRect(leftLightX, lightY, lightW, lightH);
    ctx.fillRect(rightLightX, lightY, lightW, lightH);
  } else {
    drawTaillightUnit(ctx, leftLightX, lightY, lightW, lightH, C.wNear, true, opts.leftLightBroken, leftTailLit, opts.braking, leftBrokenBrakeGlow);
    drawTaillightUnit(ctx, rightLightX, lightY, lightW, lightH, C.wNear, false, opts.rightLightBroken, rightTailLit, opts.braking, rightBrokenBrakeGlow);
  }

  const revW = w0 * 0.085, revH = lightH * 0.82, leftRevX = s0.cx - w0 * 0.225, rightRevX = s0.cx + w0 * 0.225 - revW;
  const revY = lightY + (lightH - revH) * 0.5, revTick = Math.floor(state.animClockMs / 90);
  const leftRevCrackedLit = !opts.leftRevCracked || (revTick % 6 !== 0);
  const rightRevCrackedLit = !opts.rightRevCracked || ((revTick + 3) % 7 !== 0);
  const leftRevBrokenGlow = opts.isPlayer && opts.reversing && opts.leftRevBroken ? computeBrokenBulbFlicker(state.animClockMs, 0.65) : 0;
  const rightRevBrokenGlow = opts.isPlayer && opts.reversing && opts.rightRevBroken ? computeBrokenBulbFlicker(state.animClockMs, 2.55) : 0;

  if (opts.isPlayer) {
    drawPlayerReverseLight(ctx, leftRevX, revY, revW, revH, C.wNear, true, opts.reversing, opts.leftRevBroken, opts.leftRevCracked, opts.isTotalWreck, leftRevBrokenGlow, leftRevCrackedLit);
    drawPlayerReverseLight(ctx, rightRevX, revY, revW, revH, C.wNear, false, opts.reversing, opts.rightRevBroken, opts.rightRevCracked, opts.isTotalWreck, rightRevBrokenGlow, rightRevCrackedLit);
    const plateW = w0 * 0.19, plateH = s0.h * 0.12;
    const plateY = s0.cy - s0.h * (C.bumperTop - 0.006) + (leftBumperDrop + rightBumperDrop) * 0.45;
    const plateTilt = (opts.rearDamageLevel >= 1 || opts.visualDamageLevel >= 2)
      ? MathUtil.clamp((opts.rightDamageLevel - opts.leftDamageLevel) * 0.08 + opts.rearDamageLevel * 0.05, -0.24, 0.24)
      : 0;
    const plateSprites = ensurePlayerPlateSprites(), plateIdx = opts.isTotalWreck ? 2 : (opts.visualDamageLevel >= 3 ? 1 : 0);
    if (plateSprites && plateTilt !== 0) {
      ctx.save();
      ctx.translate(s0.cx, plateY + plateH * 0.5);
      ctx.rotate(plateTilt);
      ctx.drawImage(plateSprites[plateIdx], -plateW * 0.5, -plateH * 0.5, plateW, plateH);
      ctx.restore();
    } else if (plateSprites) {
      ctx.drawImage(plateSprites[plateIdx], s0.cx - plateW * 0.5, plateY, plateW, plateH);
    } else {
      fillRectAlpha(ctx, s0.cx - plateW * 0.5, plateY, plateW, plateH, opts.isTotalWreck ? '#1f1b2b' : '#ffffff', 1);
    }
  } else if (isStreetTraffic) {
    const hazard = opts.damagedByPlayer;
    const hazardOn = hazard && (Math.floor(state.animClockMs / 260) % 2 === 0);
    const sigOn = !hazard && opts.turnSignal !== 0 && (Math.floor(opts.signalElapsed / 0.18) % 2 === 0);
    leftTurnLit = hazard ? hazardOn : (opts.turnSignal === -1 && sigOn);
    rightTurnLit = hazard ? hazardOn : (opts.turnSignal === 1 && sigOn);
    const drawGloss = isDetailedCar && !isLowTier;
    drawTurnLens(ctx, w0, leftTurnX, lightY, turnW, lightH, leftTurnLit, drawGloss);
    drawTurnLens(ctx, w0, rightTurnX, lightY, turnW, lightH, rightTurnLit, drawGloss);

    if (opticFrame > 0 && isDetailedCar && !isLowTier && w0 > 10) {
      const sepW = opticFrame === 2 ? Math.min(1.5, w0 * 0.0075) : Math.min(0.85, w0 * 0.0042);
      const sepAlpha = sepW > 0.04 ? MathUtil.clamp((w0 - 10) / 14, 0, 1) : 0;
      fillRectAlpha(ctx, leftLightX - sepW * 0.5, lightY, sepW, lightH, '#120a20', sepAlpha);
      fillRectAlpha(ctx, rightTurnX - sepW * 0.5, lightY, sepW, lightH, '#120a20', sepAlpha);
    }

    const minPlateW = isUltra ? 4.5 : (isLowTier ? 14.0 : 7.5);
    if (opts.dir === 1 && w0 >= minPlateW) {
      const pAlpha = MathUtil.clamp((w0 - minPlateW) / 5.5, 0, 1);
      if (pAlpha > 0.02) {
        const pW = w0 * 0.24, pH = s0.h * 0.118, pX = s0.cx - pW * 0.5, pY = s0.cy - s0.h * 0.525;
        const mipTex = selectTrafficPlateMip(opts.damagedByPlayer, pH);
        if (mipTex) {
          const prev = ctx.globalAlpha;
          if (pAlpha < 0.999) ctx.globalAlpha = prev * pAlpha;
          ctx.drawImage(mipTex, pX, pY, pW, pH);
          ctx.globalAlpha = prev;
        } else {
          fillRectAlpha(ctx, pX, pY, pW, pH, opts.damagedByPlayer ? '#8e889c' : '#f4f1ea', pAlpha);
        }
      }
    }
  }

  const minSportLipW = isUltra ? 5.5 : (isLowTier ? 16 : 10);
  if (isStreetTraffic && opts.type === 'sport' && opts.dir === 1 && w0 >= minSportLipW) {
    fillRectAlpha(ctx, s0.cx - w0 * 0.43, trunkLipY - s0.h * 0.055, w0 * 0.86, s0.h * 0.055, MathUtil.shadeHex(opts.secondary, 0.85), MathUtil.clamp((w0 - minSportLipW) / 6, 0, 1));
  }
  if ((opts.isPlayer || opts.isRival) && w0 >= (isLowTier ? 11 : (isUltra ? 3.5 : 5.5))) {
    renderCarSpoiler(ctx, C, opts, trunkLipY, isDetailedCar && (!isLowTier || opts.isPlayer), opts.isPlayer ? 8 : (isUltra ? 6.5 : 12));
  }

  const lampCy = lightY + lightH * 0.5, leftLampCx = leftLightX + lightW * 0.5, rightLampCx = rightLightX + lightW * 0.5;
  if (opts.dir === -1) {
    const haloFade = MathUtil.clamp((w0 - (isLowTier ? 8.0 : 3.5)) / 12, 0, 1);
    if (haloFade > 0.01 && !opts.damagedByPlayer) {
      const flash = opts.highBeamFlashing;
      const hardR = lightW * (flash ? 2.55 : 1.25), softR = lightW * (flash ? 3.45 : 2.1);
      const hardCol = flash ? 'rgba(210, 252, 255, 0.55)' : 'rgba(220, 250, 255, 0.22)';
      const stops = flash ? HALO_STOPS.oncomingHighBeam : HALO_STOPS.oncomingLowBeam;
      drawLightHalo(ctx, leftLampCx, lampCy, hardR, hardCol, softR, stops, haloFade);
      drawLightHalo(ctx, rightLampCx, lampCy, hardR, hardCol, softR, stops, haloFade);

      if (profile.enableAnamorphic && flash && w0 >= 10) {
        const fW = MathUtil.clamp(w0 * 1.25, 36, 176), fH = MathUtil.clamp(lightH * 1.55, 3.0, 13), fA = MathUtil.clamp((w0 - 10) / 24, 0.22, 0.78);
        drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.CYAN, leftLampCx, lampCy, fW, fH, fA);
        drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.CYAN, rightLampCx, lampCy, fW, fH, fA);
      }

      const coneFade = flash ? MathUtil.clamp((w0 - (isLowTier ? 14 : 10)) / 18, 0, 1) : 0;
      if (coneFade > 0.01) {
        const cTop = lightY + lightH, cBot = s0.cy + s0.h * 0.35, prev = ctx.globalAlpha, prevComp = ctx.globalCompositeOperation;
        const softCone = state.settings.lightStyle === 'soft' && !isLowTier;
        ctx.globalAlpha = prev * coneFade;
        if (softCone && prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
        const coneFill = softCone ? getMappedGradientFill(ctx, 'oncomingCone', cTop, cBot, 'rgba(185, 244, 255, 0.16)') : 'rgba(210, 252, 255, 0.24)';
        const inPad = softCone ? 0 : lightW * 0.1, outSp = w0 * (softCone ? 0.20 : 0.14), inSp = w0 * (softCone ? 0.14 : 0.10);
        fillQuad(ctx, leftLightX + inPad, cTop, leftLightX + lightW - inPad, cTop, leftLightX + lightW + inSp, cBot, leftLightX - outSp, cBot, coneFill);
        fillQuad(ctx, rightLightX + inPad, cTop, rightLightX + lightW - inPad, cTop, rightLightX + lightW + outSp, cBot, rightLightX - inSp, cBot, coneFill);
        if (softCone && prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
        ctx.globalAlpha = prev;
      }
    }
  } else {
    const brakeFade = opts.braking ? MathUtil.clamp((w0 - (isLowTier ? 9.0 : 4.0)) / 12, 0, 1) : 0;
    if (brakeFade > 0.01 && (leftTailLit || rightTailLit || leftBrokenBrakeGlow > 0.01 || rightBrokenBrakeGlow > 0.01)) {
      const hardR = lightW * (opts.isPlayer ? 1.15 : 1.05), softR = lightW * (opts.isPlayer ? 2.15 : 1.9);
      const hardCol = opts.isPlayer ? 'rgba(255, 42, 95, 0.38)' : 'rgba(255, 42, 95, 0.36)';
      drawBrakeSideHalo(ctx, leftTailLit, leftBrokenBrakeGlow, leftLightX, lightW, lampCy, hardR, hardCol, softR, brakeFade, 0.52);
      drawBrakeSideHalo(ctx, rightTailLit, rightBrokenBrakeGlow, rightLightX, lightW, lampCy, hardR, hardCol, softR, brakeFade, 0.48);
      if (profile.enableAnamorphic && isWetRoadActive() && w0 >= 32 && (leftTailLit || rightTailLit)) {
        const fW = MathUtil.clamp(w0 * 0.54, 24, 86), fH = MathUtil.clamp(lightH * 0.95, 2.0, 8.0), fA = MathUtil.clamp((w0 - 32) / 52, 0.14, 0.34);
        if (leftTailLit) drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.PINK, leftLampCx, lampCy, fW, fH, fA);
        if (rightTailLit) drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.PINK, rightLampCx, lampCy, fW, fH, fA);
      }
    }
  }

  if (opts.isPlayer && opts.reversing) {
    const revCy = revY + revH * 0.5;
    drawRevSideHalo(ctx, opts.leftRevBroken, opts.leftRevCracked, leftRevCrackedLit, leftRevBrokenGlow, leftRevX + revW * 0.5, revCy, revW);
    drawRevSideHalo(ctx, opts.rightRevBroken, opts.rightRevCracked, rightRevCrackedLit, rightRevBrokenGlow, rightRevX + revW * 0.5, revCy, revW);
  } else if (isStreetTraffic && (leftTurnLit || rightTurnLit)) {
    const sigFade = MathUtil.clamp((w0 - (isLowTier ? 9.0 : 3.5)) / 10, 0, 1);
    if (sigFade > 0.01) {
      const hardR = Math.max(turnW * 1.45, w0 * 0.095), softR = Math.max(turnW * 3.2, w0 * 0.22);
      if (leftTurnLit) drawTurnSideHalo(ctx, leftTurnX, turnW, lightY, lightH, lampCy, hardR, softR, sigFade);
      if (rightTurnLit) drawTurnSideHalo(ctx, rightTurnX, turnW, lightY, lightH, lampCy, hardR, softR, sigFade);
    }
  }

  if (!opts.isPlayer && opts.isRival && w0 > 26) {
    const labelSprite = getRivalLabelSprite(opts.num, opts.name);
    if (labelSprite) {
      const roofTopY = Math.min(rearTopY, C.sRoofRear.cy - C.sRoofRear.h * ROOF_TOP);
      const prev = ctx.globalAlpha;
      ctx.globalAlpha = prev * MathUtil.clamp((w0 - 26) / 18, 0, 1);
      ctx.drawImage(labelSprite, s0.cx - labelSprite.width * 0.5, (roofTopY - 10) - labelSprite.height * 0.5);
      ctx.globalAlpha = prev;
    }
  }
}