import { MathUtil } from './utils.js';
import { state, isWetRoadActive } from './state.js';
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

// Переиспользуемый scratch-слот передней кромки антикрыла (0 аллокаций в кадре)
const _secWingFront = createSectionSlot();

/**
 * Отрисовка торцевой шайбы антикрыла спорткара
 */
function drawWingEndplate(ctx, w0, wingH, primary, rearXPos, rearTopYPos, frontXPos, frontTopYPos, scaleSide) {
  if (w0 < 16) return;
  const plateAbove = wingH * 0.22 * scaleSide;
  const plateBelow = wingH * 0.34 * scaleSide;
  fillQuad(
    ctx,
    rearXPos, rearTopYPos - plateAbove,
    frontXPos, frontTopYPos - plateAbove * 0.85,
    frontXPos, frontTopYPos + plateBelow * 0.85,
    rearXPos, rearTopYPos + plateBelow,
    '#140326'
  );
  ctx.strokeStyle = primary;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(rearXPos, rearTopYPos - plateAbove + 1);
  ctx.lineTo(frontXPos, frontTopYPos - plateAbove * 0.85 + 1);
  ctx.stroke();
}

/**
 * Отрисовка заднего антикрыла игрока и соперников (4 стадии целостности)
 */
function renderCarSpoiler(ctx, C, opts, trunkLipY) {
  const s0 = C.s0;
  const w0 = s0.w;
  const sWingFront = evalCarSection(C, 0.11, _secWingFront);
  const wingH = Math.max(2.2, s0.h * 0.16);
  const strutW = Math.max(1.4, w0 * 0.042);
  const trunkRearY = trunkLipY;
  const trunkFrontY = sWingFront.cy - sWingFront.h * BODY_SHOULDER;
  const lipThickness = Math.max(1.5, s0.h * 0.045);
  const spoilerStage = opts.isPlayer ? (opts.spoilerStage || 0) : 0;

  if (spoilerStage >= 3) {
    if (w0 < 12) return;
    const breakLeft = opts.spoilerDamageSide !== 0
      ? opts.spoilerDamageSide < 0
      : (opts.leftDamageLevel >= opts.rightDamageLevel);

    const leftStubX = s0.cx - w0 * 0.30;
    const rightStubX = s0.cx + w0 * 0.30;
    const leftStubTopY = trunkRearY - wingH * (breakLeft ? 0.22 : 0.30);
    const rightStubTopY = trunkRearY - wingH * (breakLeft ? 0.30 : 0.22);
    const leftTipX = leftStubX - strutW * 0.55;
    const rightTipX = rightStubX + strutW * 0.45;

    ctx.strokeStyle = '#140326';
    ctx.lineWidth = Math.min(strutW, 10);
    ctx.beginPath();
    ctx.moveTo(leftStubX, trunkRearY);
    ctx.lineTo(leftTipX, leftStubTopY);
    ctx.moveTo(rightStubX, trunkRearY);
    ctx.lineTo(rightTipX, rightStubTopY);
    ctx.stroke();

    if (w0 >= 18) {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(leftTipX - strutW * 0.5, leftStubTopY - 1, strutW, 1.8);
      ctx.fillRect(rightTipX - strutW * 0.5, rightStubTopY - 1, strutW, 1.8);
    }
    return;
  }

  if (spoilerStage === 2) {
    const breakLeft = opts.spoilerDamageSide !== 0
      ? opts.spoilerDamageSide < 0
      : (opts.leftDamageLevel >= opts.rightDamageLevel);
    const bSign = breakLeft ? -1 : 1;
    const iSign = -bSign;

    const stubX = s0.cx + bSign * w0 * 0.30;
    const stubTopY = trunkRearY - wingH * 0.32;
    const stubTipX = stubX + bSign * strutW * 0.65;
    ctx.strokeStyle = '#140326';
    ctx.lineWidth = Math.min(strutW, 10);
    ctx.beginPath();
    ctx.moveTo(stubX, trunkRearY);
    ctx.lineTo(stubTipX, stubTopY);
    ctx.stroke();
    if (w0 >= 18) {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(stubTipX - strutW * 0.5, stubTopY - 1, strutW, 1.8);
    }

    const intactStrutX = s0.cx + iSign * w0 * 0.30;
    const outerRearY = trunkRearY - wingH;
    const innerRearY = outerRearY + wingH * 0.06;
    const outerFrontY = trunkFrontY - wingH * 0.85;
    const innerFrontY = outerFrontY + wingH * 0.06;

    ctx.fillStyle = '#140326';
    ctx.fillRect(intactStrutX - strutW * 0.5, outerRearY, strutW, wingH);

    const innerFrac = -bSign * 0.02;
    const outerFrac = iSign * 0.43;
    const xInnerRear = s0.cx + w0 * innerFrac;
    const xOuterRear = s0.cx + w0 * outerFrac;
    const xInnerFront = sWingFront.cx + sWingFront.w * (innerFrac * 0.95);
    const xOuterFront = sWingFront.cx + sWingFront.w * (outerFrac * 0.95);
    const xMidBreak = (xInnerRear + xInnerFront) * 0.5 - bSign * w0 * 0.032;
    const yMidBreak = (innerRearY + innerFrontY) * 0.5;

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(xInnerRear, innerRearY);
    ctx.lineTo(xOuterRear, outerRearY);
    ctx.lineTo(xOuterFront, outerFrontY);
    ctx.lineTo(xInnerFront, innerFrontY);
    ctx.lineTo(xMidBreak, yMidBreak);
    ctx.closePath();
    ctx.fill();

    fillQuad(
      ctx,
      xInnerRear, innerRearY,
      xOuterRear, outerRearY,
      xOuterRear, outerRearY + lipThickness,
      xInnerRear, innerRearY + lipThickness,
      '#140326'
    );
    drawWingEndplate(ctx, w0, wingH, opts.primary, xOuterRear, outerRearY, xOuterFront, outerFrontY, 1);
    return;
  }

  if (spoilerStage === 1) {
    const bendLeft = opts.spoilerDamageSide !== 0
      ? opts.spoilerDamageSide < 0
      : (opts.leftDamageLevel >= opts.rightDamageLevel);
    const leftDrop = bendLeft ? wingH * 0.40 : 0;
    const rightDrop = bendLeft ? 0 : wingH * 0.40;

    const leftRearY = trunkRearY - wingH + leftDrop;
    const rightRearY = trunkRearY - wingH + rightDrop;
    const leftFrontY = trunkFrontY - wingH * 0.85 + leftDrop * 0.85;
    const rightFrontY = trunkFrontY - wingH * 0.85 + rightDrop * 0.85;

    const leftStrutTopX = s0.cx - w0 * (bendLeft ? 0.33 : 0.31);
    const rightStrutTopX = s0.cx + w0 * (bendLeft ? 0.31 : 0.33);

    ctx.strokeStyle = '#140326';
    ctx.lineWidth = Math.min(strutW, 10);
    ctx.beginPath();
    ctx.moveTo(s0.cx - w0 * 0.30, trunkRearY);
    ctx.lineTo(leftStrutTopX, leftRearY + 1);
    ctx.moveTo(s0.cx + w0 * 0.30, trunkRearY);
    ctx.lineTo(rightStrutTopX, rightRearY + 1);
    ctx.stroke();

    fillQuad(ctx, s0.cx - w0 * 0.43, leftRearY, s0.cx + w0 * 0.43, rightRearY, sWingFront.cx + sWingFront.w * 0.41, rightFrontY, sWingFront.cx - sWingFront.w * 0.41, leftFrontY, '#ffffff');
    fillQuad(ctx, s0.cx - w0 * 0.43, leftRearY, s0.cx + w0 * 0.43, rightRearY, s0.cx + w0 * 0.43, rightRearY + lipThickness, s0.cx - w0 * 0.43, leftRearY + lipThickness, '#140326');
    drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx - w0 * 0.43, leftRearY, sWingFront.cx - sWingFront.w * 0.41, leftFrontY, 1);
    drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx + w0 * 0.43, rightRearY, sWingFront.cx + sWingFront.w * 0.41, rightFrontY, 1);
    return;
  }

  const wingTopY = trunkRearY - wingH;
  const wingFrontTopY = trunkFrontY - wingH * 0.85;

  ctx.fillStyle = '#140326';
  ctx.fillRect(s0.cx - w0 * 0.32, wingTopY, strutW, wingH);
  ctx.fillRect(s0.cx + w0 * 0.32 - strutW, wingTopY, strutW, wingH);

  fillQuad(ctx, s0.cx - w0 * 0.43, wingTopY, s0.cx + w0 * 0.43, wingTopY, sWingFront.cx + sWingFront.w * 0.41, wingFrontTopY, sWingFront.cx - sWingFront.w * 0.41, wingFrontTopY, '#ffffff');
  ctx.fillStyle = '#140326';
  ctx.fillRect(s0.cx - w0 * 0.43, wingTopY, w0 * 0.86, lipThickness);

  drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx - w0 * 0.43, wingTopY, sWingFront.cx - sWingFront.w * 0.41, wingFrontTopY, 1);
  drawWingEndplate(ctx, w0, wingH, opts.primary, s0.cx + w0 * 0.43, wingTopY, sWingFront.cx + sWingFront.w * 0.41, wingFrontTopY, 1);
}

/**
 * Детерминированное нестабильное мерцание выжившей нити накала в разбитом фонаре (от animClockMs)
 */
function computeBrokenBulbFlicker(clockMs, phaseOffset) {
  const t = clockMs * 0.001 + phaseOffset;
  const wave =
    Math.sin(t * 17.3) * 0.34 +
    Math.sin(t * 37.9 + 1.1) * 0.32 +
    Math.sin(t * 58.7 + 2.4) * 0.22 +
    Math.sin(t * 7.1 + 0.5) * 0.12;
  if (wave < -0.08) return 0;
  return MathUtil.clamp(0.24 + (wave + 0.08) * 0.38, 0.24, 0.60);
}

/**
 * Отрисовка разбитого плафона стоп-сигнала с осколками рассеивателя и опциональным тусклым накалом внутри
 */
function drawBrokenTaillight(ctx, lx, ly, lightW, lightH, wNear, isLeft, dimGlow = 0) {
  ctx.fillStyle = '#18040b';
  ctx.fillRect(lx, ly, lightW, lightH);
  if (wNear >= 20) {
    ctx.fillStyle = dimGlow > 0.01 ? '#730e29' : '#5c0a20';
    ctx.beginPath();
    if (isLeft) {
      ctx.moveTo(lx + lightW, ly);
      ctx.lineTo(lx + lightW * 0.45, ly);
      ctx.lineTo(lx + lightW * 0.72, ly + lightH);
      ctx.lineTo(lx + lightW, ly + lightH);
    } else {
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + lightW * 0.55, ly);
      ctx.lineTo(lx + lightW * 0.28, ly + lightH);
      ctx.lineTo(lx, ly + lightH);
    }
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(200, 215, 232, 0.28)';
    ctx.fillRect(
      lx + (isLeft ? lightW * 0.16 : lightW * 0.62),
      ly + lightH * 0.24,
      lightW * 0.22,
      lightH * 0.48
    );
  }

  if (dimGlow > 0.01) {
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = prevAlpha * dimGlow;
    ctx.fillStyle = '#b81d42';
    ctx.fillRect(lx + lightW * 0.18, ly + lightH * 0.18, lightW * 0.64, lightH * 0.64);
    ctx.fillStyle = '#ff8fa3';
    const bulbX = lx + (isLeft ? lightW * 0.42 : lightW * 0.34);
    ctx.fillRect(bulbX, ly + lightH * 0.30, lightW * 0.24, lightH * 0.40);
    ctx.globalAlpha = prevAlpha;
  }
}

/**
 * Отрисовка фонаря заднего хода игрока (целого, треснувшего или полностью разбитого с тусклым миганием)
 */
function drawPlayerReverseLight(
  ctx,
  rx,
  ry,
  revW,
  revH,
  wNear,
  isLeft,
  isReversing,
  isBroken,
  isCracked,
  isTotalWreck,
  brokenGlow,
  crackedLit
) {
  if (isBroken) {
    ctx.fillStyle = '#130e1d';
    ctx.fillRect(rx, ry, revW, revH);

    if (wNear >= 20) {
      ctx.fillStyle = brokenGlow > 0.01 ? '#574a6b' : '#3d334d';
      ctx.beginPath();
      if (isLeft) {
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx + revW * 0.46, ry);
        ctx.lineTo(rx + revW * 0.22, ry + revH);
        ctx.lineTo(rx, ry + revH);
      } else {
        ctx.moveTo(rx + revW, ry);
        ctx.lineTo(rx + revW * 0.54, ry);
        ctx.lineTo(rx + revW * 0.78, ry + revH);
        ctx.lineTo(rx + revW, ry + revH);
      }
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(205, 222, 240, 0.26)';
      ctx.fillRect(
        rx + (isLeft ? revW * 0.58 : revW * 0.18),
        ry + revH * 0.22,
        revW * 0.22,
        revH * 0.46
      );
    }

    if (isReversing && brokenGlow > 0.01) {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * brokenGlow;
      ctx.fillStyle = '#9fb3c8';
      ctx.fillRect(rx + revW * 0.16, ry + revH * 0.18, revW * 0.68, revH * 0.64);
      ctx.fillStyle = '#eef7ff';
      ctx.fillRect(rx + revW * 0.34, ry + revH * 0.28, revW * 0.32, revH * 0.44);
      ctx.globalAlpha = prevAlpha;
    }
    return;
  }

  if (isCracked) {
    ctx.fillStyle = isReversing
      ? (crackedLit ? '#e2f1f8' : '#4a3d59')
      : (isTotalWreck ? '#241e2e' : '#332740');
    ctx.fillRect(rx, ry, revW, revH);

    if (wNear >= 20) {
      ctx.strokeStyle = isReversing && crackedLit ? 'rgba(30, 18, 46, 0.68)' : 'rgba(18, 8, 30, 0.85)';
      ctx.lineWidth = MathUtil.clamp(revH * 0.14, 0.9, 1.8);
      ctx.beginPath();
      if (isLeft) {
        ctx.moveTo(rx + revW * 0.18, ry);
        ctx.lineTo(rx + revW * 0.56, ry + revH * 0.55);
        ctx.lineTo(rx + revW * 0.82, ry + revH);
      } else {
        ctx.moveTo(rx + revW * 0.82, ry);
        ctx.lineTo(rx + revW * 0.44, ry + revH * 0.55);
        ctx.lineTo(rx + revW * 0.18, ry + revH);
      }
      ctx.stroke();
    }
    return;
  }

  ctx.fillStyle = isReversing ? '#ffffff' : (isTotalWreck ? '#262030' : '#3a2d47');
  ctx.fillRect(rx, ry, revW, revH);
}

function drawIntegratedTurnLensBase(ctx, w0, lensX, lensY, lensW, lensH, isLit) {
  ctx.fillStyle = isLit ? '#ffbe0b' : '#7c4308';
  ctx.fillRect(lensX, lensY, lensW, lensH);

  if (!isLit) {
    const glossAlpha = MathUtil.clamp((w0 - 14) / 14, 0, 1);
    if (glossAlpha > 0.01) {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * glossAlpha;
      ctx.fillStyle = 'rgba(255, 200, 96, 0.28)';
      ctx.fillRect(lensX, lensY, lensW, lensH * 0.28);
      ctx.globalAlpha = prevAlpha;
    }
  }
}

/**
 * Отрисовка ближней торцевой панели (корма для попутных, передок для встречных):
 * бампер, выхлоп, фары/стоп-сигналы, поворотники, номерные знаки, антикрыло, ореолы и анаморфные лучи.
 */
export function renderCarNearPanel(ctx, C, opts, isSilhouetteLod) {
  const s0 = C.s0;
  const w0 = s0.w;
  const rearTopY = s0.cy - s0.h;
  const trunkLipY = s0.cy - s0.h * BODY_SHOULDER;

  fillQuad(
    ctx,
    s0.cx - w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance,
    s0.cx + w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance,
    s0.cx + w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    s0.cx - w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    opts.secondary
  );
  fillQuad(
    ctx,
    s0.cx - w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    s0.cx + w0 * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    s0.cx + w0 * BODY_W_TOP, trunkLipY,
    s0.cx - w0 * BODY_W_TOP, trunkLipY,
    opts.primary
  );

  if (w0 >= 14) {
    ctx.strokeStyle = MathUtil.shadeHex(opts.primary, 1.18);
    ctx.lineWidth = MathUtil.clamp(s0.h * 0.016, 1.0, 3.5);
    ctx.beginPath();
    ctx.moveTo(s0.cx - w0 * BODY_W_TOP, trunkLipY);
    ctx.lineTo(s0.cx + w0 * BODY_W_TOP, trunkLipY);
    ctx.stroke();
  }

  // Утопленная тёмная рамка-панель на багажнике игрока (в стиле Testarossa '90)
  if (opts.isPlayer) {
    const panelHalfW = w0 * 0.422;
    const panelX = s0.cx - panelHalfW;
    const panelW = panelHalfW * 2;
    const panelPadY = s0.h * 0.021;
    const panelY = (s0.cy - s0.h * 0.535) - panelPadY;
    const panelH = s0.h * 0.12 + panelPadY * 2;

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
        ctx.fillRect(s0.cx - w0 * 0.2325 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
        ctx.fillRect(s0.cx + w0 * 0.2325 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
        ctx.fillRect(s0.cx - w0 * 0.132 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
        ctx.fillRect(s0.cx + w0 * 0.132 - sepW * 0.5, panelY + 1, sepW, panelH - 2);
      }
    }
  }

  // Визуализация вмятин и потёртостей задней панели автомобиля игрока
  if (opts.isPlayer && (opts.visualDamageLevel >= 1 || opts.rearDamageLevel >= 1) && C.wNear >= 20) {
    const seamSide = opts.spoilerDamageSide !== 0
      ? opts.spoilerDamageSide
      : (opts.leftDamageLevel >= opts.rightDamageLevel ? -1 : 1);
    const seamGapL = seamSide < 0 ? Math.max(1.6, s0.h * (0.022 + Math.min(3, opts.visualDamageLevel) * 0.008)) : Math.max(0.8, s0.h * 0.012);
    const seamGapR = seamSide > 0 ? Math.max(1.6, s0.h * (0.022 + Math.min(3, opts.visualDamageLevel) * 0.008)) : Math.max(0.8, s0.h * 0.012);
    fillQuad(
      ctx,
      s0.cx - w0 * 0.34, trunkLipY,
      s0.cx + w0 * 0.34, trunkLipY,
      s0.cx + w0 * 0.33, trunkLipY + seamGapR,
      s0.cx - w0 * 0.33, trunkLipY + seamGapL,
      'rgba(10, 2, 16, 0.72)'
    );

    if (opts.visualDamageLevel >= 2 || opts.rearDamageLevel >= 1) {
      const dTopY = s0.cy - s0.h * 0.54;
      const dBotY = s0.cy - s0.h * 0.40;
      const dLeftX = s0.cx - w0 * 0.115;
      const dRightX = s0.cx + w0 * 0.115;
      const dPeakX = s0.cx + seamSide * w0 * 0.04;
      const dPeakY = MathUtil.lerp(dTopY, dBotY, 0.48);

      fillQuad(ctx, dLeftX, dTopY, dPeakX, dPeakY, dPeakX - seamSide * w0 * 0.02, dBotY, dLeftX + w0 * 0.02, dBotY, 'rgba(30, 3, 18, 0.38)');
      fillQuad(ctx, dPeakX, dPeakY, dRightX, dTopY, dRightX - w0 * 0.02, dBotY, dPeakX - seamSide * w0 * 0.02, dBotY, 'rgba(18, 2, 12, 0.24)');

      ctx.strokeStyle = 'rgba(255, 195, 222, 0.36)';
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.016, 1.0, 3.0);
      ctx.beginPath();
      ctx.moveTo(dPeakX, dPeakY);
      ctx.lineTo(seamSide < 0 ? dLeftX : dRightX, dTopY);
      ctx.stroke();
    }

    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const sideSign = sideIdx === 0 ? -1 : 1;
      const sideDmg = sideSign < 0 ? opts.leftDamageLevel : opts.rightDamageLevel;
      if (sideDmg < 1) continue;
      const xOuter = s0.cx + sideSign * w0 * 0.456;
      const xInner = s0.cx + sideSign * w0 * 0.410;
      ctx.strokeStyle = 'rgba(218, 226, 240, 0.46)';
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.018, 1.0, 3.0);
      ctx.beginPath();
      ctx.moveTo(xOuter, s0.cy - s0.h * 0.53);
      ctx.lineTo(xInner, s0.cy - s0.h * 0.47);
      ctx.moveTo(xOuter - sideSign * w0 * 0.008, s0.cy - s0.h * 0.45);
      ctx.lineTo(xInner + sideSign * w0 * 0.006, s0.cy - s0.h * 0.40);
      ctx.stroke();
    }
  }

  let leftBumperDrop = 0;
  let rightBumperDrop = 0;
  if (opts.isPlayer && (opts.visualDamageLevel >= 2 || opts.rearDamageLevel >= 1)) {
    const bumperSagLeft = opts.spoilerDamageSide !== 0
      ? opts.spoilerDamageSide < 0
      : (opts.leftDamageLevel >= opts.rightDamageLevel);
    const dropAmt = Math.min(
      s0.h * 0.085,
      s0.h * (0.025 + Math.max(opts.rearDamageLevel, opts.visualDamageLevel - 1) * 0.016)
    );
    if (opts.isTotalWreck || (opts.leftDamageLevel >= 2 && opts.rightDamageLevel >= 2)) {
      leftBumperDrop = dropAmt * 0.85;
      rightBumperDrop = dropAmt * 0.65;
    } else if (bumperSagLeft) {
      leftBumperDrop = dropAmt;
    } else {
      rightBumperDrop = dropAmt;
    }
  }

  if (!isSilhouetteLod) {
    fillQuad(
      ctx,
      s0.cx - w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance + leftBumperDrop,
      s0.cx + w0 * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance + rightBumperDrop,
      s0.cx + w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop + rightBumperDrop,
      s0.cx - w0 * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop + leftBumperDrop,
      '#151124'
    );
  }

  if (opts.isPlayer && (opts.visualDamageLevel >= 1 || opts.rearDamageLevel >= 1) && C.wNear >= 20) {
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const sideSign = sideIdx === 0 ? -1 : 1;
      const hasScuff = (sideSign < 0 ? opts.leftDamageLevel : opts.rightDamageLevel) >= 1 || opts.rearDamageLevel >= 2;
      if (!hasScuff) continue;

      const dropFracA = sideSign < 0 ? 0.04 : 0.96;
      const dropFracB = sideSign < 0 ? 0.15 : 0.85;
      const dropA = MathUtil.lerp(leftBumperDrop, rightBumperDrop, dropFracA);
      const dropB = MathUtil.lerp(leftBumperDrop, rightBumperDrop, dropFracB);
      const xOuter = s0.cx + sideSign * w0 * 0.445;
      const xInner = s0.cx + sideSign * w0 * 0.335;

      ctx.strokeStyle = 'rgba(176, 184, 206, 0.36)';
      ctx.lineWidth = MathUtil.clamp(s0.h * 0.018, 1.0, 3.0);
      ctx.beginPath();
      ctx.moveTo(xOuter, s0.cy - s0.h * (C.bodyClearance + 0.095) + dropA);
      ctx.lineTo(xInner, s0.cy - s0.h * (C.bodyClearance + 0.075) + dropB);
      ctx.moveTo(xOuter - sideSign * w0 * 0.015, s0.cy - s0.h * (C.bodyClearance + 0.060) + dropA);
      ctx.lineTo(xInner + sideSign * w0 * 0.02, s0.cy - s0.h * (C.bodyClearance + 0.045) + dropB);
      ctx.stroke();
    }
  }

  // Патрубки выхлопа и пламя форсажа / прострелов у машины игрока
  if (opts.isPlayer) {
    const flameY = s0.cy - s0.h * (C.bodyClearance + 0.03);
    const leftPipeX = s0.cx - w0 * 0.26;
    const rightPipeX = s0.cx + w0 * 0.26;

    if (C.wNear >= 20) {
      const pipeRx = Math.max(2.0, w0 * 0.028);
      const pipeRy = Math.max(1.6, s0.h * 0.026);
      ctx.fillStyle = '#090612';
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = MathUtil.clamp(w0 * 0.008, 1.0, 2.5);
      ctx.beginPath();
      ctx.ellipse(leftPipeX, flameY, pipeRx, pipeRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(rightPipeX, flameY, pipeRx, pipeRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    if (opts.showExhaustFlame || opts.showBackfireFlame) {
      const pulse = 0.5 + 0.5 * Math.sin(state.animClockMs * 0.08);

      if (state.settings.lightStyle === 'soft') {
        if (opts.showBackfireFlame) {
          const bfR = 7.0 + pulse * 5.2;
          drawLightHalo(ctx, leftPipeX, flameY, bfR, '#ff7b00', bfR * 2.15, HALO_STOPS.backfire);
          drawLightHalo(ctx, rightPipeX, flameY, bfR * 0.8, '#ff7b00', bfR * 1.75, HALO_STOPS.backfire);
        } else {
          const flameR = (opts.isSlipstreamingFlame ? 6.5 : 4.6) + pulse * 4.2;
          const flameColor = opts.isSlipstreamingFlame ? '#39ff14' : '#00f0ff';
          const flameStops = opts.isSlipstreamingFlame ? HALO_STOPS.flameSlipstream : HALO_STOPS.flameNormal;
          drawLightHalo(ctx, leftPipeX, flameY, flameR, flameColor, flameR * 2.1, flameStops);
          drawLightHalo(ctx, rightPipeX, flameY, flameR, flameColor, flameR * 2.1, flameStops);
        }
      } else if (opts.showBackfireFlame) {
        const bfR = 6.5 + pulse * 5.0;
        ctx.fillStyle = '#ff7b00';
        ctx.beginPath();
        ctx.arc(leftPipeX, flameY, bfR, 0, Math.PI * 2);
        ctx.arc(rightPipeX, flameY, bfR * 0.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff3b0';
        ctx.beginPath();
        ctx.arc(leftPipeX, flameY, bfR * 0.45, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const flameR = (opts.isSlipstreamingFlame ? 6.5 : 4.5) + pulse * 4.2;
        ctx.fillStyle = opts.isSlipstreamingFlame ? '#39ff14' : '#00f0ff';
        ctx.beginPath();
        ctx.arc(leftPipeX, flameY, flameR, 0, Math.PI * 2);
        ctx.arc(rightPipeX, flameY, flameR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const isStreetTraffic = !opts.isPlayer && !opts.isRival;
  const opticFrameStyle = !isStreetTraffic
    ? 'none'
    : (opts.type === 'van' ? 'full' : (opts.type === 'sedan' ? 'thin' : 'none'));

  const turnW = w0 * 0.062;
  const lightW = isStreetTraffic ? w0 * 0.152 : w0 * 0.155;
  const lightH = s0.h * 0.12;
  const leftLightY = s0.cy - s0.h * 0.535;
  const rightLightY = leftLightY;

  const leftTurnX = s0.cx - w0 * 0.450;
  const rightTurnX = s0.cx + w0 * 0.450 - turnW;
  const leftLightX = isStreetTraffic ? (leftTurnX + turnW) : (s0.cx - w0 * 0.395);
  const rightLightX = isStreetTraffic ? (rightTurnX - lightW) : (s0.cx + w0 * 0.395 - lightW);

  const leftTailLit = !opts.leftLightBroken && !opts.leftLightFlicker;
  const rightTailLit = !opts.rightLightBroken && !opts.rightLightFlicker;
  const leftBrokenBrakeGlow =
    opts.isPlayer && opts.braking && opts.leftLightBroken && opts.brokenStopSide < 0
      ? computeBrokenBulbFlicker(state.animClockMs, 0.0)
      : 0;
  const rightBrokenBrakeGlow =
    opts.isPlayer && opts.braking && opts.rightLightBroken && opts.brokenStopSide > 0
      ? computeBrokenBulbFlicker(state.animClockMs, 1.35)
      : 0;
  let leftTurnLit = false;
  let rightTurnLit = false;

  // --- Проход А: непрозрачная геометрия оптики, номеров и спойлера ---
  if (isStreetTraffic && opticFrameStyle !== 'none' && w0 > 8) {
    const housingPad = opticFrameStyle === 'full'
      ? Math.min(2.2, w0 * 0.010)
      : Math.min(0.95, w0 * 0.005);
    const frameAlpha = MathUtil.clamp((w0 - 8) / 14, 0, 1);
    if (frameAlpha > 0.01 && housingPad > 0.04) {
      const clusterW = turnW + lightW;
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * frameAlpha;
      ctx.fillStyle = '#120a20';
      ctx.fillRect(leftTurnX - housingPad, leftLightY - housingPad, clusterW + housingPad * 2, lightH + housingPad * 2);
      ctx.fillRect(rightLightX - housingPad, rightLightY - housingPad, clusterW + housingPad * 2, lightH + housingPad * 2);
      ctx.globalAlpha = prevAlpha;
    }
  }

  if (opts.dir === -1) {
    if (!isSilhouetteLod) {
      const grilleW = isStreetTraffic ? w0 * 0.37 : w0 * 0.42;
      ctx.fillStyle = '#0d091a';
      ctx.fillRect(s0.cx - grilleW * 0.5, leftLightY + lightH * 0.1, grilleW, lightH * 0.85);
    }

    ctx.fillStyle = opts.damagedByPlayer ? '#241f33' : (opts.highBeamFlashing ? '#e0ffff' : '#ffffff');
    ctx.fillRect(leftLightX, leftLightY, lightW, lightH);
    ctx.fillRect(rightLightX, rightLightY, lightW, lightH);
  } else {
    if (opts.leftLightBroken) {
      drawBrokenTaillight(ctx, leftLightX, leftLightY, lightW, lightH, C.wNear, true, leftBrokenBrakeGlow);
    } else {
      ctx.fillStyle = leftTailLit && opts.braking ? '#ff4d6d' : (leftTailLit ? '#9e0b28' : '#3d0815');
      ctx.fillRect(leftLightX, leftLightY, lightW, lightH);
    }

    if (opts.rightLightBroken) {
      drawBrokenTaillight(ctx, rightLightX, rightLightY, lightW, lightH, C.wNear, false, rightBrokenBrakeGlow);
    } else {
      ctx.fillStyle = rightTailLit && opts.braking ? '#ff4d6d' : (rightTailLit ? '#9e0b28' : '#3d0815');
      ctx.fillRect(rightLightX, rightLightY, lightW, lightH);
    }
  }

  const revW = w0 * 0.085;
  const revH = lightH * 0.82;
  const leftRevX = s0.cx - w0 * 0.225;
  const rightRevX = s0.cx + w0 * 0.225 - revW;
  const leftRevY = leftLightY + (lightH - revH) * 0.5;
  const rightRevY = rightLightY + (lightH - revH) * 0.5;

  const revFlickerTick = Math.floor(state.animClockMs / 90);
  const leftRevCrackedLit = !opts.leftRevCracked || (revFlickerTick % 6 !== 0);
  const rightRevCrackedLit = !opts.rightRevCracked || ((revFlickerTick + 3) % 7 !== 0);
  const leftRevBrokenGlow = (opts.isPlayer && opts.reversing && opts.leftRevBroken)
    ? computeBrokenBulbFlicker(state.animClockMs, 0.65)
    : 0;
  const rightRevBrokenGlow = (opts.isPlayer && opts.reversing && opts.rightRevBroken)
    ? computeBrokenBulbFlicker(state.animClockMs, 2.55)
    : 0;

  if (opts.isPlayer) {
    drawPlayerReverseLight(
      ctx,
      leftRevX,
      leftRevY,
      revW,
      revH,
      C.wNear,
      true,
      opts.reversing,
      opts.leftRevBroken,
      opts.leftRevCracked,
      opts.isTotalWreck,
      leftRevBrokenGlow,
      leftRevCrackedLit
    );
    drawPlayerReverseLight(
      ctx,
      rightRevX,
      rightRevY,
      revW,
      revH,
      C.wNear,
      false,
      opts.reversing,
      opts.rightRevBroken,
      opts.rightRevCracked,
      opts.isTotalWreck,
      rightRevBrokenGlow,
      rightRevCrackedLit
    );

    const plateW = w0 * 0.19;
    const plateH = s0.h * 0.12;
    const plateY = s0.cy - s0.h * (C.bumperTop - 0.006) + (leftBumperDrop + rightBumperDrop) * 0.45;
    const plateTilt = (opts.rearDamageLevel >= 1 || opts.visualDamageLevel >= 2)
      ? MathUtil.clamp((opts.rightDamageLevel - opts.leftDamageLevel) * 0.08 + opts.rearDamageLevel * 0.05, -0.24, 0.24)
      : 0;

    ctx.save();
    ctx.translate(s0.cx, plateY + plateH * 0.5);
    if (plateTilt !== 0) ctx.rotate(plateTilt);
    ctx.fillStyle = opts.isTotalWreck ? '#1f1b2b' : (opts.visualDamageLevel >= 3 ? '#d8d2e2' : '#ffffff');
    ctx.fillRect(-plateW * 0.5, -plateH * 0.5, plateW, plateH);
    ctx.fillStyle = opts.isTotalWreck ? '#5c5373' : '#140326';
    ctx.font = `900 ${Math.max(8, Math.round(plateH * 0.80))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('01', 0, plateH * 0.04);
    ctx.restore();
  } else if (isStreetTraffic) {
    const hazardMode = opts.damagedByPlayer;
    const hazardOn = hazardMode && (Math.floor(state.animClockMs / 260) % 2 === 0);
    const signalBlinkOn = !hazardMode && opts.turnSignal !== 0 && (Math.floor(opts.signalElapsed / 0.18) % 2 === 0);

    leftTurnLit = hazardMode ? hazardOn : (opts.turnSignal === -1 && signalBlinkOn);
    rightTurnLit = hazardMode ? hazardOn : (opts.turnSignal === 1 && signalBlinkOn);

    drawIntegratedTurnLensBase(ctx, w0, leftTurnX, leftLightY, turnW, lightH, leftTurnLit);
    drawIntegratedTurnLensBase(ctx, w0, rightTurnX, rightLightY, turnW, lightH, rightTurnLit);

    if (opticFrameStyle !== 'none' && w0 > 10) {
      const sepW = opticFrameStyle === 'full'
        ? Math.min(1.5, w0 * 0.0075)
        : Math.min(0.85, w0 * 0.0042);
      const sepAlpha = MathUtil.clamp((w0 - 10) / 14, 0, 1);
      if (sepAlpha > 0.01 && sepW > 0.04) {
        const prevAlpha = ctx.globalAlpha;
        ctx.globalAlpha = prevAlpha * sepAlpha;
        ctx.fillStyle = '#120a20';
        ctx.fillRect(leftLightX - sepW * 0.5, leftLightY, sepW, lightH);
        ctx.fillRect(rightTurnX - sepW * 0.5, rightLightY, sepW, lightH);
        ctx.globalAlpha = prevAlpha;
      }
    }

    if (opts.dir === 1 && w0 >= 5.0) {
      const plateW = w0 * 0.24;
      const plateH = s0.h * 0.118;
      const plateX = s0.cx - plateW * 0.5;
      const plateY = s0.cy - s0.h * 0.525;
      const plateVisAlpha = MathUtil.clamp((w0 - 5.0) / 5.5, 0, 1);
      const prevAlpha = ctx.globalAlpha;

      const framePad = Math.min(1.6, w0 * 0.0075);
      const plateFrameAlpha = plateVisAlpha * MathUtil.clamp((w0 - 7.5) / 10.5, 0, 1);
      if (plateFrameAlpha > 0.01 && framePad > 0.04) {
        ctx.globalAlpha = prevAlpha * plateFrameAlpha;
        ctx.fillStyle = '#130921';
        ctx.fillRect(plateX - framePad, plateY - framePad, plateW + framePad * 2, plateH + framePad * 2);
      }

      ctx.globalAlpha = prevAlpha * plateVisAlpha;
      ctx.fillStyle = opts.damagedByPlayer ? '#8e889c' : '#f4f1ea';
      ctx.fillRect(plateX, plateY, plateW, plateH);

      const stripAlpha = plateVisAlpha * MathUtil.clamp((plateH - 1.0) / 1.8, 0, 1);
      if (stripAlpha > 0.01) {
        ctx.globalAlpha = prevAlpha * stripAlpha;
        ctx.fillStyle = opts.damagedByPlayer ? '#495066' : '#2563eb';
        ctx.fillRect(plateX, plateY, plateW, plateH * 0.22);
      }

      const textAlpha = MathUtil.clamp((plateH - 2.8) / 2.2, 0, 1);
      const smudgeAlpha = plateVisAlpha * MathUtil.clamp((plateW - 4.0) / 5.0, 0, 1) * (1 - textAlpha);
      if (smudgeAlpha > 0.01) {
        ctx.globalAlpha = prevAlpha * smudgeAlpha * 0.65;
        ctx.fillStyle = '#140326';
        ctx.fillRect(plateX + plateW * 0.18, plateY + plateH * 0.54, plateW * 0.64, plateH * 0.22);
      }

      if (textAlpha > 0.01) {
        const plateText = opts.plate || '90X';
        ctx.globalAlpha = prevAlpha * textAlpha;
        ctx.fillStyle = opts.damagedByPlayer ? '#2a2438' : '#140326';
        ctx.font = `900 ${Math.max(4, plateH * 0.66)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(plateText, s0.cx, plateY + plateH * 0.62, plateW * 0.86);
      }

      ctx.globalAlpha = prevAlpha;
    }
  }

  if (isStreetTraffic && opts.type === 'sport' && opts.dir === 1 && w0 > 16) {
    const lipH = s0.h * 0.055;
    ctx.fillStyle = MathUtil.shadeHex(opts.secondary, 0.85);
    ctx.fillRect(s0.cx - w0 * 0.43, trunkLipY - lipH, w0 * 0.86, lipH);
  }

  if ((opts.isPlayer || opts.isRival) && w0 >= 5.5) {
    renderCarSpoiler(ctx, C, opts, trunkLipY);
  }

  // --- Проход Б: световые ореолы и анаморфные горизонтальные иглы (рисуются строго на 3D-глубине машины) ---
  if (opts.dir === -1) {
    const headlightHaloFade = MathUtil.clamp((w0 - 3.5) / 14, 0, 1);
    if (headlightHaloFade > 0.01 && !opts.damagedByPlayer) {
      const beamRadius = opts.highBeamFlashing ? lightW * 2.55 : lightW * 1.25;
      const hardBeamColor = opts.highBeamFlashing ? 'rgba(210, 252, 255, 0.55)' : 'rgba(220, 250, 255, 0.22)';
      const softBeamRadius = opts.highBeamFlashing ? lightW * 3.45 : lightW * 2.1;
      const softBeamStops = opts.highBeamFlashing ? HALO_STOPS.oncomingHighBeam : HALO_STOPS.oncomingLowBeam;

      const leftLampCx = leftLightX + lightW * 0.5;
      const rightLampCx = rightLightX + lightW * 0.5;
      const lampCy = leftLightY + lightH * 0.5;

      drawLightHalo(ctx, leftLampCx, lampCy, beamRadius, hardBeamColor, softBeamRadius, softBeamStops, headlightHaloFade);
      drawLightHalo(ctx, rightLampCx, lampCy, beamRadius, hardBeamColor, softBeamRadius, softBeamStops, headlightHaloFade);

      // Анаморфная оптика 80-х при мигающем дальнем свете встречного потока (с честным Z-перекрытием)
      if (opts.highBeamFlashing && w0 >= 10) {
        const flareW = MathUtil.clamp(w0 * 1.25, 36, 176);
        const flareH = MathUtil.clamp(lightH * 1.55, 3.0, 13);
        const flareAlpha = MathUtil.clamp((w0 - 10) / 24, 0.22, 0.78);
        drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.CYAN, leftLampCx, lampCy, flareW, flareH, flareAlpha);
        drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.CYAN, rightLampCx, lampCy, flareW, flareH, flareAlpha);
      }

      const coneFade = MathUtil.clamp((w0 - 10) / 18, 0, 1);
      if (opts.highBeamFlashing && coneFade > 0.01) {
        const coneTopY = leftLightY + lightH;
        const coneBotY = s0.cy + s0.h * 0.35;
        if (state.settings.lightStyle === 'soft') {
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha *= coneFade;
          const coneFill = getMappedGradientFill(ctx, 'oncomingCone', coneTopY, coneBotY, 'rgba(185, 244, 255, 0.16)');
          fillQuad(ctx, leftLightX, coneTopY, leftLightX + lightW, coneTopY, leftLightX + lightW + w0 * 0.14, coneBotY, leftLightX - w0 * 0.20, coneBotY, coneFill);
          fillQuad(ctx, rightLightX, coneTopY, rightLightX + lightW, coneTopY, rightLightX + lightW + w0 * 0.20, coneBotY, rightLightX - w0 * 0.14, coneBotY, coneFill);
          ctx.restore();
        } else {
          const prevAlpha = ctx.globalAlpha;
          ctx.globalAlpha = prevAlpha * coneFade;
          fillQuad(ctx, leftLightX + lightW * 0.1, coneTopY, leftLightX + lightW * 0.9, coneTopY, leftLightX + lightW + w0 * 0.10, coneBotY, leftLightX - w0 * 0.14, coneBotY, 'rgba(210, 252, 255, 0.24)');
          fillQuad(ctx, rightLightX + lightW * 0.1, coneTopY, rightLightX + lightW * 0.9, coneTopY, rightLightX + lightW + w0 * 0.14, coneBotY, rightLightX - w0 * 0.10, coneBotY, 'rgba(210, 252, 255, 0.24)');
          ctx.globalAlpha = prevAlpha;
        }
      }
    }
  } else {
    const brakeHaloFade = MathUtil.clamp((w0 - 4.0) / 14, 0, 1);
    if (
      opts.braking &&
      brakeHaloFade > 0.01 &&
      (leftTailLit || rightTailLit || leftBrokenBrakeGlow > 0.01 || rightBrokenBrakeGlow > 0.01)
    ) {
      const hardBrakeR = lightW * (opts.isPlayer ? 1.15 : 1.05);
      const hardBrakeColor = opts.isPlayer ? 'rgba(255, 42, 95, 0.38)' : 'rgba(255, 42, 95, 0.36)';
      const softBrakeR = lightW * (opts.isPlayer ? 2.15 : 1.9);
      const leftCx = leftLightX + lightW * 0.5;
      const rightCx = rightLightX + lightW * 0.5;
      const lampCy = leftLightY + lightH * 0.5;

      if (leftTailLit) {
        drawLightHalo(ctx, leftCx, lampCy, hardBrakeR, hardBrakeColor, softBrakeR, HALO_STOPS.brakeLight, brakeHaloFade);
      } else if (leftBrokenBrakeGlow > 0.01) {
        drawLightHalo(
          ctx,
          leftLightX + lightW * 0.52,
          lampCy,
          hardBrakeR * 0.68,
          'rgba(255, 42, 95, 0.24)',
          softBrakeR * 0.70,
          HALO_STOPS.brakeLight,
          brakeHaloFade * leftBrokenBrakeGlow * 0.58
        );
      }

      if (rightTailLit) {
        drawLightHalo(ctx, rightCx, lampCy, hardBrakeR, hardBrakeColor, softBrakeR, HALO_STOPS.brakeLight, brakeHaloFade);
      } else if (rightBrokenBrakeGlow > 0.01) {
        drawLightHalo(
          ctx,
          rightLightX + lightW * 0.48,
          lampCy,
          hardBrakeR * 0.68,
          'rgba(255, 42, 95, 0.24)',
          softBrakeR * 0.70,
          HALO_STOPS.brakeLight,
          brakeHaloFade * rightBrokenBrakeGlow * 0.58
        );
      }

      // Деликатный розовый анаморфный блик на ярких стоп-сигналах ближних машин в режиме «Мокрый неон»
      if (isWetRoadActive() && w0 >= 32 && (leftTailLit || rightTailLit)) {
        const bFlareW = MathUtil.clamp(w0 * 0.54, 24, 86);
        const bFlareH = MathUtil.clamp(lightH * 0.95, 2.0, 8.0);
        const bAlpha = MathUtil.clamp((w0 - 32) / 52, 0.14, 0.34);
        if (leftTailLit) drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.PINK, leftCx, lampCy, bFlareW, bFlareH, bAlpha);
        if (rightTailLit) drawAnamorphicFlareImmediate(ctx, ANAMORPHIC_TYPE.PINK, rightCx, lampCy, bFlareW, bFlareH, bAlpha);
      }
    }
  }

  if (opts.isPlayer && opts.reversing) {
    if (!opts.leftRevBroken && leftRevCrackedLit) {
      const leftAlpha = opts.leftRevCracked ? 0.80 : 1.0;
      drawLightHalo(ctx, leftRevX + revW * 0.5, leftRevY + revH * 0.5, revW * 1.5, 'rgba(220, 250, 255, 0.50)', revW * 2.6, HALO_STOPS.reverseLight, leftAlpha);
    } else if (opts.leftRevBroken && leftRevBrokenGlow > 0.01) {
      drawLightHalo(
        ctx,
        leftRevX + revW * 0.5,
        leftRevY + revH * 0.5,
        revW * 1.05,
        'rgba(210, 240, 255, 0.30)',
        revW * 1.78,
        HALO_STOPS.reverseLight,
        leftRevBrokenGlow * 0.55
      );
    }

    if (!opts.rightRevBroken && rightRevCrackedLit) {
      const rightAlpha = opts.rightRevCracked ? 0.80 : 1.0;
      drawLightHalo(ctx, rightRevX + revW * 0.5, rightRevY + revH * 0.5, revW * 1.5, 'rgba(220, 250, 255, 0.50)', revW * 2.6, HALO_STOPS.reverseLight, rightAlpha);
    } else if (opts.rightRevBroken && rightRevBrokenGlow > 0.01) {
      drawLightHalo(
        ctx,
        rightRevX + revW * 0.5,
        rightRevY + revH * 0.5,
        revW * 1.05,
        'rgba(210, 240, 255, 0.30)',
        revW * 1.78,
        HALO_STOPS.reverseLight,
        rightRevBrokenGlow * 0.55
      );
    }
  } else if (isStreetTraffic && (leftTurnLit || rightTurnLit)) {
    const signalHaloFade = MathUtil.clamp((w0 - 3.5) / 10, 0, 1);
    if (signalHaloFade > 0.01) {
      const hardR = Math.max(turnW * 1.45, w0 * 0.095);
      const softR = Math.max(turnW * 3.2, w0 * 0.22);
      if (leftTurnLit) {
        drawLightHalo(ctx, leftTurnX + turnW * 0.5, leftLightY + lightH * 0.5, hardR, 'rgba(255, 190, 11, 0.52)', softR, HALO_STOPS.turnSignal, signalHaloFade);
        ctx.fillStyle = '#fff9db';
        ctx.fillRect(leftTurnX + turnW * 0.18, leftLightY + lightH * 0.18, turnW * 0.64, lightH * 0.64);
      }
      if (rightTurnLit) {
        drawLightHalo(ctx, rightTurnX + turnW * 0.5, rightLightY + lightH * 0.5, hardR, 'rgba(255, 190, 11, 0.52)', softR, HALO_STOPS.turnSignal, signalHaloFade);
        ctx.fillStyle = '#fff9db';
        ctx.fillRect(rightTurnX + turnW * 0.18, rightLightY + lightH * 0.18, turnW * 0.64, lightH * 0.64);
      }
    }
  }

  // Позывной соперника над крышей с плавным проявлением по дистанции
  if (!opts.isPlayer && opts.isRival && w0 > 26) {
    const labelAlpha = MathUtil.clamp((w0 - 26) / 18, 0, 1);
    const roofTopY = Math.min(rearTopY, C.sRoofRear.cy - C.sRoofRear.h * ROOF_TOP);
    const labelY = roofTopY - 10;
    const prevAlpha = ctx.globalAlpha;

    ctx.globalAlpha = prevAlpha * labelAlpha;
    ctx.font = '800 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = 'rgba(9, 2, 22, 0.85)';
    ctx.strokeText(`#${opts.num} ${opts.name}`, s0.cx, labelY);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`#${opts.num} ${opts.name}`, s0.cx, labelY);
    ctx.globalAlpha = prevAlpha;
  }
}