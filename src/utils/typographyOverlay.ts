import type { StyleTypographyProfile, TypographyOverlayConfig } from '../types';

const FALLBACK_PROFILE: StyleTypographyProfile = {
  label: '刊物衬线',
  fontFamily: '"Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
  headlineWeight: 700,
  subtitleWeight: 400,
  letterSpacingRatio: 0.06,
  ornament: 'hairline',
  inkDark: '#1A1917',
  inkLight: '#FAF7F0',
  accentHex: '#B8402C',
  outlineWidthRatio: 0,
  softShadowBlur: 4,
};

/**
 * Samples average pixel luminance (0..255) & standard deviation (visual busyness) in a region
 * of the base illustration so pure floating typography automatically adapts ink brightness
 * without ever drawing ugly solid boxes or gradient scrim masks.
 */
function sampleRegionStats(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): { luminance: number; variance: number } {
  const sx = Math.max(0, Math.floor(x));
  const sy = Math.max(0, Math.floor(y));
  const sw = Math.max(1, Math.min(ctx.canvas.width - sx, Math.floor(w)));
  const sh = Math.max(1, Math.min(ctx.canvas.height - sy, Math.floor(h)));

  try {
    const data = ctx.getImageData(sx, sy, sw, sh).data;
    const step = Math.max(4, Math.floor((sw * sh) / 900)) * 4;
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += step) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sum += lum;
      sumSq += lum * lum;
      count += 1;
    }
    if (count === 0) return { luminance: 235, variance: 0 };
    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    return { luminance: mean, variance };
  } catch {
    return { luminance: 235, variance: 0 };
  }
}

function measureTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  letterSpacingPx: number
): number {
  if (!text) return 0;
  const chars = Array.from(text);
  let total = 0;
  for (let i = 0; i < chars.length; i += 1) {
    total += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) total += letterSpacingPx;
  }
  return total;
}

function wrapTrackedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
  letterSpacingPx: number
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const chars = Array.from(clean);
  const lines: string[] = [];
  let current = '';

  for (const ch of chars) {
    if (ch === '\n') {
      if (current) lines.push(current);
      current = '';
      if (lines.length >= maxLines) break;
      continue;
    }
    const candidate = current + ch;
    if (measureTrackedText(ctx, candidate, letterSpacingPx) > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) break;
    } else {
      current = candidate;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines) {
    const joinedLen = lines.join('').length;
    if (joinedLen < clean.replace(/\n/g, '').length) {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
    }
  }
  return lines;
}

function drawPureTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: 'left' | 'center' | 'right',
  letterSpacingPx: number,
  styleOpts: {
    fillColor: string;
    isDarkBg: boolean;
    busyBackground: boolean;
    outlineWidth: number;
    softShadowBlur: number;
  }
): void {
  const chars = Array.from(text);
  if (chars.length === 0) return;

  const totalWidth = measureTrackedText(ctx, text, letterSpacingPx);
  let startX = x;
  if (align === 'center') startX = x - totalWidth / 2;
  else if (align === 'right') startX = x - totalWidth;

  ctx.save();
  ctx.textAlign = 'left';

  // Apply gentle optical separation directly on the glyph edges—NEVER a solid box or gradient mask
  const effectiveOutline =
    styleOpts.outlineWidth > 0
      ? styleOpts.outlineWidth
      : styleOpts.busyBackground
      ? 2.2
      : 0;

  if (effectiveOutline > 0) {
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = effectiveOutline;
    ctx.strokeStyle = styleOpts.isDarkBg
      ? 'rgba(18, 17, 15, 0.72)'
      : 'rgba(252, 250, 245, 0.82)';
    let cx = startX;
    for (let i = 0; i < chars.length; i += 1) {
      ctx.strokeText(chars[i], cx, y);
      cx += ctx.measureText(chars[i]).width + letterSpacingPx;
    }
  }

  // Subtle shadow only for optical crispness (especially on dark/photographic areas)
  const shadowBlur = styleOpts.isDarkBg
    ? Math.max(8, styleOpts.softShadowBlur)
    : styleOpts.busyBackground
    ? Math.max(5, styleOpts.softShadowBlur)
    : Math.min(3, styleOpts.softShadowBlur);

  if (shadowBlur > 0) {
    ctx.shadowColor = styleOpts.isDarkBg
      ? 'rgba(0, 0, 0, 0.58)'
      : 'rgba(255, 253, 248, 0.75)';
    ctx.shadowBlur = shadowBlur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = styleOpts.isDarkBg ? 2 : 0;
  }

  ctx.fillStyle = styleOpts.fillColor;
  let cx = startX;
  for (let i = 0; i < chars.length; i += 1) {
    ctx.fillText(chars[i], cx, y);
    cx += ctx.measureText(chars[i]).width + letterSpacingPx;
  }
  ctx.restore();
}

function drawStyleOrnament(
  ctx: CanvasRenderingContext2D,
  profile: StyleTypographyProfile,
  x: number,
  y: number,
  align: 'left' | 'center',
  baseUnit: number,
  accentColor: string
): number {
  const ruleW = Math.round(baseUnit * 0.085);
  const lineH = Math.max(1.5, Math.round(baseUnit * 0.0028));
  const startX = align === 'center' ? x - ruleW / 2 : x;

  ctx.save();
  ctx.fillStyle = accentColor;
  ctx.strokeStyle = accentColor;

  if (profile.ornament === 'seal-dot') {
    const r = Math.max(3, Math.round(baseUnit * 0.0055));
    const dotX = align === 'center' ? x : x + r;
    ctx.beginPath();
    ctx.arc(dotX, y + r, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(dotX + r * 2.2, y + r - lineH / 2, Math.round(ruleW * 0.7), lineH);
    ctx.restore();
    return Math.round(r * 2 + baseUnit * 0.014);
  }

  if (profile.ornament === 'double-rule') {
    ctx.fillRect(startX, y, ruleW, lineH);
    ctx.fillRect(startX, y + lineH * 3, Math.round(ruleW * 0.65), Math.max(1, lineH * 0.7));
    ctx.restore();
    return Math.round(lineH * 4 + baseUnit * 0.015);
  }

  if (profile.ornament === 'hairline' || profile.ornament === 'index-line') {
    ctx.fillRect(startX, y, ruleW, lineH);
    ctx.restore();
    return Math.round(lineH + baseUnit * 0.016);
  }

  ctx.restore();
  return Math.round(baseUnit * 0.012);
}

/**
 * Renders ONLY a pure style-adapted typography layer directly onto the base illustration
 * (zero color-block masks, zero opaque boxes). Text placement is locked to the user's chosen Layout.
 */
export function drawTypographyOverlayOnCanvas(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  config: TypographyOverlayConfig
): void {
  const width = img.naturalWidth || img.width || 1080;
  const height = img.naturalHeight || img.height || 1440;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  if (!config.enabled) {
    return;
  }

  const profile = config.styleProfile ?? FALLBACK_PROFILE;
  const baseUnit = Math.min(width, height);
  const padX = Math.round(width * 0.07);
  const padY = Math.round(height * 0.06);
  const contentWidth = width - padX * 2;
  const headlineSize = Math.round(Math.max(30, baseUnit * 0.064));
  const subtitleSize = Math.round(Math.max(18, baseUnit * 0.03));
  const kickerSize = Math.round(Math.max(14, baseUnit * 0.02));
  const itemSize = Math.round(Math.max(17, baseUnit * 0.027));
  const headlineTracking = Math.round(headlineSize * profile.letterSpacingRatio);
  const subtitleTracking = Math.round(subtitleSize * Math.min(0.08, profile.letterSpacingRatio * 0.65));
  const outlineWidth =
    profile.outlineWidthRatio > 0 ? Math.max(2, Math.round(headlineSize * profile.outlineWidthRatio)) : 0;

  ctx.textBaseline = 'top';

  const headlineText = config.headline.trim();
  const subtitleText = config.subtitle.trim();
  const items = config.items.map((s) => s.trim()).filter(Boolean).slice(0, 4);

  const resolveColorsForRegion = (rx: number, ry: number, rw: number, rh: number) => {
    const stats = sampleRegionStats(ctx, rx, ry, rw, rh);
    const isDarkBg = stats.luminance < 145;
    const busyBackground = stats.variance > 950;
    return {
      isDarkBg,
      busyBackground,
      headlineColor: isDarkBg ? profile.inkLight : profile.inkDark,
      bodyColor: isDarkBg ? 'rgba(250, 247, 240, 0.9)' : profile.inkDark,
      accentColor: isDarkBg ? '#F4C5A8' : profile.accentHex,
    };
  };

  // 1. TOP TEXT LAYOUT (top-text / annotated-center / default)
  if (config.preset === 'editorial-top') {
    const colors = resolveColorsForRegion(padX, padY, contentWidth, height * 0.28);
    let cursorY = padY;

    if (config.kicker) {
      ctx.font = `600 ${kickerSize}px ${profile.fontFamily}`;
      drawPureTrackedText(ctx, config.kicker, padX, cursorY, 'left', Math.round(kickerSize * 0.14), {
        fillColor: colors.accentColor,
        isDarkBg: colors.isDarkBg,
        busyBackground: colors.busyBackground,
        outlineWidth: outlineWidth * 0.5,
        softShadowBlur: profile.softShadowBlur,
      });
      cursorY += kickerSize * 1.75;
    }

    if (headlineText) {
      ctx.font = `${profile.headlineWeight} ${headlineSize}px ${profile.fontFamily}`;
      const hLines = wrapTrackedLines(ctx, headlineText, contentWidth, 2, headlineTracking);
      for (const line of hLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', headlineTracking, {
          fillColor: colors.headlineColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += headlineSize * 1.24;
      }
      cursorY += Math.round(baseUnit * 0.01);
      cursorY += drawStyleOrnament(ctx, profile, padX, cursorY, 'left', baseUnit, colors.accentColor);
    }

    if (subtitleText) {
      ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
      const sLines = wrapTrackedLines(ctx, subtitleText, contentWidth * 0.92, 2, subtitleTracking);
      for (const line of sLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', subtitleTracking, {
          fillColor: colors.bodyColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth: outlineWidth * 0.65,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += subtitleSize * 1.42;
      }
    }
    return;
  }

  // 2. BOTTOM TEXT LAYOUT (bottom-text / hero-product / detail-zoom)
  if (config.preset === 'magazine-bottom') {
    ctx.font = `${profile.headlineWeight} ${headlineSize}px ${profile.fontFamily}`;
    const hLines = wrapTrackedLines(ctx, headlineText, contentWidth, 2, headlineTracking);
    ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
    const sLines = wrapTrackedLines(ctx, subtitleText, contentWidth * 0.92, 2, subtitleTracking);

    const blockH =
      (config.kicker ? kickerSize * 1.7 : 0) +
      hLines.length * headlineSize * 1.24 +
      (sLines.length > 0 ? baseUnit * 0.024 + sLines.length * subtitleSize * 1.4 : 0);
    let cursorY = height - padY - blockH;
    const colors = resolveColorsForRegion(padX, cursorY - 12, contentWidth, blockH + 24);

    if (config.kicker) {
      ctx.font = `600 ${kickerSize}px ${profile.fontFamily}`;
      drawPureTrackedText(ctx, config.kicker, padX, cursorY, 'left', Math.round(kickerSize * 0.14), {
        fillColor: colors.accentColor,
        isDarkBg: colors.isDarkBg,
        busyBackground: colors.busyBackground,
        outlineWidth: outlineWidth * 0.5,
        softShadowBlur: profile.softShadowBlur,
      });
      cursorY += kickerSize * 1.7;
    }

    if (hLines.length > 0) {
      ctx.font = `${profile.headlineWeight} ${headlineSize}px ${profile.fontFamily}`;
      for (const line of hLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', headlineTracking, {
          fillColor: colors.headlineColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += headlineSize * 1.24;
      }
      cursorY += drawStyleOrnament(ctx, profile, padX, cursorY + 4, 'left', baseUnit, colors.accentColor);
    }

    if (sLines.length > 0) {
      ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
      for (const line of sLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', subtitleTracking, {
          fillColor: colors.bodyColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth: outlineWidth * 0.65,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += subtitleSize * 1.4;
      }
    }
    return;
  }

  // 3. LEFT SPLIT COLUMN LAYOUT (split-vertical / split-list / alternating-rows)
  if (config.preset === 'split-left') {
    const colW = Math.round(width * 0.42);
    const colors = resolveColorsForRegion(padX, padY, colW, height - padY * 2);
    let cursorY = Math.round(height * 0.14);

    if (config.kicker) {
      ctx.font = `600 ${kickerSize}px ${profile.fontFamily}`;
      drawPureTrackedText(ctx, config.kicker, padX, cursorY, 'left', Math.round(kickerSize * 0.14), {
        fillColor: colors.accentColor,
        isDarkBg: colors.isDarkBg,
        busyBackground: colors.busyBackground,
        outlineWidth: outlineWidth * 0.5,
        softShadowBlur: profile.softShadowBlur,
      });
      cursorY += kickerSize * 1.8;
    }

    if (headlineText) {
      const splitHeadSize = Math.round(headlineSize * 0.92);
      ctx.font = `${profile.headlineWeight} ${splitHeadSize}px ${profile.fontFamily}`;
      const hLines = wrapTrackedLines(ctx, headlineText, colW, 3, Math.round(headlineTracking * 0.8));
      for (const line of hLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', Math.round(headlineTracking * 0.8), {
          fillColor: colors.headlineColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += splitHeadSize * 1.26;
      }
      cursorY += drawStyleOrnament(ctx, profile, padX, cursorY + 6, 'left', baseUnit, colors.accentColor);
    }

    if (subtitleText) {
      ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
      const sLines = wrapTrackedLines(ctx, subtitleText, colW, 3, subtitleTracking);
      for (const line of sLines) {
        drawPureTrackedText(ctx, line, padX, cursorY, 'left', subtitleTracking, {
          fillColor: colors.bodyColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth: outlineWidth * 0.65,
          softShadowBlur: profile.softShadowBlur,
        });
        cursorY += subtitleSize * 1.45;
      }
      cursorY += Math.round(baseUnit * 0.025);
    }

    if (items.length > 0) {
      for (let i = 0; i < items.length; i += 1) {
        const idxLabel = `0${i + 1}`;
        ctx.font = `700 ${Math.round(itemSize * 0.86)}px "JetBrains Mono", monospace`;
        drawPureTrackedText(ctx, idxLabel, padX, cursorY + 2, 'left', 1, {
          fillColor: colors.accentColor,
          isDarkBg: colors.isDarkBg,
          busyBackground: colors.busyBackground,
          outlineWidth: outlineWidth * 0.5,
          softShadowBlur: profile.softShadowBlur,
        });

        ctx.font = `${profile.subtitleWeight} ${itemSize}px ${profile.fontFamily}`;
        const itemX = padX + Math.round(itemSize * 1.8);
        const itemLines = wrapTrackedLines(ctx, items[i], colW - Math.round(itemSize * 1.8), 2, 0);
        for (const line of itemLines) {
          drawPureTrackedText(ctx, line, itemX, cursorY, 'left', 0, {
            fillColor: colors.headlineColor,
            isDarkBg: colors.isDarkBg,
            busyBackground: colors.busyBackground,
            outlineWidth: outlineWidth * 0.6,
            softShadowBlur: profile.softShadowBlur,
          });
          cursorY += itemSize * 1.38;
        }
        cursorY += Math.round(baseUnit * 0.012);
      }
    }
    return;
  }

  // 4. INFOGRAPHIC PURE TYPOGRAPHIC POINTS (NO WHITE CARD BOXES!)
  if (config.preset === 'infographic-cards') {
    const topColors = resolveColorsForRegion(padX, padY, contentWidth, height * 0.22);
    let headerY = padY;
    const infoHeadSize = Math.round(headlineSize * 0.94);

    if (headlineText) {
      ctx.font = `${profile.headlineWeight} ${infoHeadSize}px ${profile.fontFamily}`;
      const hLines = wrapTrackedLines(ctx, headlineText, contentWidth, 2, headlineTracking);
      for (const line of hLines) {
        drawPureTrackedText(ctx, line, width / 2, headerY, 'center', headlineTracking, {
          fillColor: topColors.headlineColor,
          isDarkBg: topColors.isDarkBg,
          busyBackground: topColors.busyBackground,
          outlineWidth,
          softShadowBlur: profile.softShadowBlur,
        });
        headerY += infoHeadSize * 1.2;
      }
      headerY += drawStyleOrnament(ctx, profile, width / 2, headerY + 4, 'center', baseUnit, topColors.accentColor);
    }

    if (subtitleText) {
      ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
      const sLines = wrapTrackedLines(ctx, subtitleText, contentWidth * 0.9, 1, subtitleTracking);
      if (sLines[0]) {
        drawPureTrackedText(ctx, sLines[0], width / 2, headerY, 'center', subtitleTracking, {
          fillColor: topColors.bodyColor,
          isDarkBg: topColors.isDarkBg,
          busyBackground: topColors.busyBackground,
          outlineWidth: outlineWidth * 0.6,
          softShadowBlur: profile.softShadowBlur,
        });
      }
    }

    // Bottom pure typographic numbered columns separated only by thin hairlines—ZERO boxes
    const displayItems = items.length > 0 ? items : subtitleText ? [subtitleText] : [];
    if (displayItems.length > 0) {
      const cols = displayItems.length >= 2 ? 2 : 1;
      const rows = Math.ceil(displayItems.length / cols);
      const colGap = Math.round(baseUnit * 0.045);
      const rowGap = Math.round(baseUnit * 0.026);
      const colW = (contentWidth - colGap * (cols - 1)) / cols;
      const rowH = Math.round(itemSize * 3.15);
      const totalGridH = rows * rowH + (rows - 1) * rowGap;
      const startY = height - padY - totalGridH;
      const bottomColors = resolveColorsForRegion(padX, startY - 10, contentWidth, totalGridH + 20);

      displayItems.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cx = padX + col * (colW + colGap);
        const cy = startY + row * (rowH + rowGap);

        // Thin hairline rule above each point (pure editorial typography)
        ctx.save();
        ctx.fillStyle = bottomColors.isDarkBg
          ? 'rgba(250, 247, 240, 0.35)'
          : 'rgba(23, 23, 22, 0.22)';
        ctx.fillRect(cx, cy, colW, Math.max(1, Math.round(baseUnit * 0.0018)));
        ctx.restore();

        const numY = cy + Math.round(baseUnit * 0.012);
        ctx.font = `700 ${Math.round(itemSize * 0.85)}px "JetBrains Mono", monospace`;
        drawPureTrackedText(ctx, `0${idx + 1}`, cx, numY, 'left', 1, {
          fillColor: bottomColors.accentColor,
          isDarkBg: bottomColors.isDarkBg,
          busyBackground: bottomColors.busyBackground,
          outlineWidth: outlineWidth * 0.5,
          softShadowBlur: profile.softShadowBlur,
        });

        ctx.font = `${profile.subtitleWeight} ${itemSize}px ${profile.fontFamily}`;
        const itemLines = wrapTrackedLines(ctx, item, colW, 2, 0);
        let iy = numY + Math.round(itemSize * 1.25);
        for (const line of itemLines) {
          drawPureTrackedText(ctx, line, cx, iy, 'left', 0, {
            fillColor: bottomColors.headlineColor,
            isDarkBg: bottomColors.isDarkBg,
            busyBackground: bottomColors.busyBackground,
            outlineWidth: outlineWidth * 0.65,
            softShadowBlur: profile.softShadowBlur,
          });
          iy += itemSize * 1.35;
        }
      });
    }
    return;
  }

  // 5. COMIC PURE HAND-LETTERED CAPTION LAYER (NO OPAQUE BOXES!)
  if (config.preset === 'comic-caption') {
    const comicOutline = Math.max(3, Math.round(headlineSize * 0.095));

    if (headlineText) {
      const topColors = resolveColorsForRegion(padX, padY, contentWidth, headlineSize * 1.6);
      const comicHeadSize = Math.round(headlineSize * 0.88);
      ctx.font = `${profile.headlineWeight} ${comicHeadSize}px ${profile.fontFamily}`;
      const hLines = wrapTrackedLines(ctx, headlineText, contentWidth, 1, headlineTracking);
      drawPureTrackedText(ctx, hLines[0] ?? headlineText, width / 2, padY, 'center', headlineTracking, {
        fillColor: topColors.headlineColor,
        isDarkBg: topColors.isDarkBg,
        busyBackground: true,
        outlineWidth: comicOutline,
        softShadowBlur: profile.softShadowBlur,
      });
    }

    const captions = items.length > 0 ? items.slice(0, 2) : subtitleText ? [subtitleText] : [];
    if (captions.length > 0) {
      const capSize = Math.round(Math.max(20, baseUnit * 0.032));
      const gap = Math.round(baseUnit * 0.04);
      const colW = captions.length === 2 ? (contentWidth - gap) / 2 : contentWidth * 0.88;
      ctx.font = `600 ${capSize}px ${profile.fontFamily}`;
      const wrapped = captions.map((text) => wrapTrackedLines(ctx, text, colW, 2, 0));
      const maxLines = Math.max(...wrapped.map((w) => Math.max(1, w.length)));
      const blockH = Math.round(maxLines * capSize * 1.38);
      const startY = height - padY - blockH;
      const bottomColors = resolveColorsForRegion(padX, startY - 8, contentWidth, blockH + 16);

      wrapped.forEach((lines, idx) => {
        const centerX =
          captions.length === 2
            ? padX + idx * (colW + gap) + colW / 2
            : width / 2;
        let ty = startY;
        for (const line of lines) {
          drawPureTrackedText(ctx, line, centerX, ty, 'center', 0, {
            fillColor: bottomColors.headlineColor,
            isDarkBg: bottomColors.isDarkBg,
            busyBackground: true,
            outlineWidth: Math.max(2.5, Math.round(capSize * 0.12)),
            softShadowBlur: profile.softShadowBlur,
          });
          ty += capSize * 1.38;
        }
      });
    }
    return;
  }

  // 6. CENTERED POETIC QUOTE LAYER (quote-card, ZERO opaque plaque!)
  ctx.font = `${profile.headlineWeight} ${headlineSize}px ${profile.fontFamily}`;
  const hLines = wrapTrackedLines(ctx, headlineText, contentWidth * 0.86, 2, headlineTracking);
  ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
  const sLines = wrapTrackedLines(ctx, subtitleText, contentWidth * 0.82, 2, subtitleTracking);

  const totalH =
    hLines.length * headlineSize * 1.28 +
    (sLines.length > 0 ? baseUnit * 0.04 + sLines.length * subtitleSize * 1.45 : 0);
  let cy = Math.round((height - totalH) / 2);
  const centerColors = resolveColorsForRegion(
    width * 0.1,
    cy - 16,
    width * 0.8,
    totalH + 32
  );

  if (profile.ornament === 'quote-mark') {
    ctx.font = `700 ${Math.round(headlineSize * 0.85)}px ${profile.fontFamily}`;
    drawPureTrackedText(ctx, '“', width / 2, cy - Math.round(headlineSize * 0.72), 'center', 0, {
      fillColor: centerColors.accentColor,
      isDarkBg: centerColors.isDarkBg,
      busyBackground: centerColors.busyBackground,
      outlineWidth: outlineWidth * 0.5,
      softShadowBlur: profile.softShadowBlur,
    });
  }

  ctx.font = `${profile.headlineWeight} ${headlineSize}px ${profile.fontFamily}`;
  for (const line of hLines) {
    drawPureTrackedText(ctx, line, width / 2, cy, 'center', headlineTracking, {
      fillColor: centerColors.headlineColor,
      isDarkBg: centerColors.isDarkBg,
      busyBackground: centerColors.busyBackground,
      outlineWidth,
      softShadowBlur: profile.softShadowBlur,
    });
    cy += headlineSize * 1.28;
  }

  if (sLines.length > 0) {
    cy += drawStyleOrnament(ctx, profile, width / 2, cy + 4, 'center', baseUnit, centerColors.accentColor);
    ctx.font = `${profile.subtitleWeight} ${subtitleSize}px ${profile.fontFamily}`;
    for (const line of sLines) {
      drawPureTrackedText(ctx, line, width / 2, cy, 'center', subtitleTracking, {
        fillColor: centerColors.bodyColor,
        isDarkBg: centerColors.isDarkBg,
        busyBackground: centerColors.busyBackground,
        outlineWidth: outlineWidth * 0.65,
        softShadowBlur: profile.softShadowBlur,
      });
      cy += subtitleSize * 1.45;
    }
  }
}

/**
 * Loads an image and exports a high-resolution PNG Blob with the pure style-adapted typography layer composited.
 */
export async function exportOverlayImageAsPng(
  imageUrl: string,
  config: TypographyOverlayConfig,
  filename = `drawnote-typed-${Date.now()}.png`
): Promise<void> {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('底图加载失败，无法合成带字成片。'));
    el.src = imageUrl;
  });

  const canvas = document.createElement('canvas');
  drawTypographyOverlayOnCanvas(canvas, img, config);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png', 1)
  );
  if (!blob) {
    throw new Error('合成 PNG 图片失败，请重试。');
  }

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}
