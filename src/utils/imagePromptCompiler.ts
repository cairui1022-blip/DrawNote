import { COLOR_PALETTES, LAYOUTS, PURPOSES, STYLES } from '../data/catalog.ts';
import { buildStructuredPrompt, extractUniqueSkillDelta } from './promptEngine.ts';
import type {
  CreationDraft,
  ExtractedCopySpec,
  GenerationCountOption,
  ImageProviderType,
  ImageTextMode,
  InImageTextBinding,
  LayoutItem,
  OverlayPreset,
  PromptFormat,
  PurposeKind,
  StyleItem,
  StyleTypographyProfile,
  TypographyOverlayConfig,
} from '../types';

export interface ImageTextModeOption {
  id: ImageTextMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const IMAGE_TEXT_MODE_OPTIONS: ImageTextModeOption[] = [
  {
    id: 'ai-title',
    label: '图内大字',
    shortLabel: '图内大字',
    description: '留白处仅绘 2~8 字大标题',
  },
  {
    id: 'no-text',
    label: '纯图无字',
    shortLabel: '纯图无字',
    description: '纯视觉画面，不带文字',
  },
];

export const GENERATION_COUNT_OPTIONS: Array<{
  value: GenerationCountOption;
  label: string;
  hint: string;
}> = [
  { value: 'auto', label: '默认', hint: '默认 1 张' },
  { value: 1, label: '1张', hint: '单张精绘' },
  { value: 2, label: '2张', hint: '2 张连贯组图' },
  { value: 3, label: '3张', hint: '3 张系列组图' },
  { value: 4, label: '4张', hint: '4 张完整组图' },
];

export function resolveGenerationCount(count?: GenerationCountOption): number {
  if (!count || count === 'auto') return 1;
  const n = Number(count);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(4, Math.round(n)));
}

const NO_TEXT_NEGATIVE_TOKENS = [
  '任何文字',
  '汉字',
  '英文字母',
  '数字',
  '乱码文字',
  '伪文字',
  '水印',
  '签名',
  '印章文字',
  '招牌字',
  'distorted text',
  'gibberish text',
  'watermark',
  'letters',
];

const AI_TITLE_ANTI_GARBLE_TOKENS = [
  '乱码文字',
  '错别字',
  '扭曲粘连笔画',
  '小号文字',
  '密密麻麻小字',
  '编号列表',
  '多余英文与括号注释',
  '模糊重影字形',
  '伪文字',
  '水印',
  '生硬电脑系统字体',
  '突兀后期贴字',
  '廉价白底文本框',
  'distorted gibberish text',
  'generic pasted computer font',
];

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

function computeChroma(rgb: [number, number, number]): number {
  return Math.max(...rgb) - Math.min(...rgb);
}

function computeLuminance(rgb: [number, number, number]): number {
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

/**
 * Derives a deeply harmonious dark ink and chromatic accent directly from the style's real palette.
 */
function deriveInksFromPalette(
  palette: string[] | undefined,
  primaryColorHex?: string
): { inkDark: string; inkLight: string; accentHex: string } {
  const parsed = (palette ?? [])
    .map((hex) => ({ hex, rgb: parseHexRgb(hex) }))
    .filter((entry): entry is { hex: string; rgb: [number, number, number] } => Boolean(entry.rgb));

  // Accent: prefer locked primary color, otherwise pick most chromatic mid-range pigment from style
  let accentHex = primaryColorHex && parseHexRgb(primaryColorHex) ? primaryColorHex : '';
  if (!accentHex && parsed.length > 0) {
    const sortedChroma = [...parsed].sort((a, b) => computeChroma(b.rgb) - computeChroma(a.rgb));
    const best = sortedChroma[0];
    if (best && computeChroma(best.rgb) >= 24) {
      // Darken slightly if too pale so accent typography stays readable on light paper
      const lum = computeLuminance(best.rgb);
      accentHex =
        lum > 180
          ? rgbToHex(best.rgb[0] * 0.62, best.rgb[1] * 0.62, best.rgb[2] * 0.62)
          : best.hex;
    }
  }
  if (!accentHex) {
    accentHex = '#B8402C';
  }

  // Dark ink: blend deepest palette hue into rich readable ink (lum <= 48)
  let inkDark = '#1A1917';
  if (parsed.length > 0) {
    const darkest = [...parsed].sort(
      (a, b) => computeLuminance(a.rgb) - computeLuminance(b.rgb)
    )[0];
    if (darkest) {
      const lum = computeLuminance(darkest.rgb);
      if (lum <= 58) {
        inkDark = darkest.hex;
      } else {
        // Tint dark ink subtly toward the style's shadow hue
        const scale = 38 / Math.max(lum, 1);
        inkDark = rgbToHex(
          darkest.rgb[0] * scale,
          darkest.rgb[1] * scale,
          darkest.rgb[2] * scale
        );
      }
    }
  }

  return {
    inkDark,
    inkLight: '#FAF7F0',
    accentHex,
  };
}

/**
 * Resolves the authentic typography profile (font voice, weight, tracking, ink & ornament)
 * strictly from the selected art style so lettering feels native to the illustration—never generic or fixed.
 */
export function resolveStyleTypographyProfile(
  style?: StyleItem,
  primaryColorHex?: string
): StyleTypographyProfile {
  const { inkDark, inkLight, accentHex } = deriveInksFromPalette(
    style?.palettePreview,
    primaryColorHex
  );

  if (!style) {
    return {
      label: '自由画风 · 刊物衬线',
      fontFamily: '"Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
      headlineWeight: 700,
      subtitleWeight: 400,
      letterSpacingRatio: 0.06,
      ornament: 'hairline',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 4,
    };
  }

  const cat = style.category;

  // 国风与传统东方艺术：清雅宋体 + 宽字距 + 朱砂/岩彩印点
  if (cat === 'fe-guofeng' || cat === 'gs-traditional' || cat === 'gs-cultural') {
    return {
      label: `${style.title} · 东方诗意宋体`,
      fontFamily: '"Noto Serif SC", "Songti SC", "STSong", "KaiTi", serif',
      headlineWeight: 700,
      subtitleWeight: 400,
      letterSpacingRatio: 0.14,
      ornament: 'seal-dot',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 3,
    };
  }

  // 经典绘本 / 国际插画 / 手绘媒介：温润书卷衬线 + 柔和笔意
  if (cat === 'fb-storybook' || cat === 'gs-illustration' || cat === 'gs-technique') {
    return {
      label: `${style.title} · 绘本书卷字韵`,
      fontFamily: '"Noto Serif SC", "Songti SC", "STKaiti", Georgia, serif',
      headlineWeight: 600,
      subtitleWeight: 400,
      letterSpacingRatio: 0.07,
      ornament: 'quote-mark',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 4,
    };
  }

  // 社论幽默 / 日本当代 / 动漫赛璐璐：利落手绘漫画体 + 细白/暗边字廓（无白框）
  if (cat === 'fa-editorial' || cat === 'fd-japanese' || cat === 'fg-anime') {
    return {
      label: `${style.title} · 利落漫绘字形`,
      fontFamily: '"Plus Jakarta Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
      headlineWeight: 700,
      subtitleWeight: 500,
      letterSpacingRatio: 0.03,
      ornament: 'hairline',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0.065,
      softShadowBlur: 2,
    };
  }

  // 现代平面 / 瑞士网格 / 信息设计：极简几何粗黑 + 精密索引细线
  if (cat === 'fc-graphic' || cat === 'gs-design') {
    return {
      label: `${style.title} · 几何平面黑体`,
      fontFamily: '"Plus Jakarta Sans", "PingFang SC", "Hiragino Sans GB", sans-serif',
      headlineWeight: 800,
      subtitleWeight: 500,
      letterSpacingRatio: 0.02,
      ornament: 'index-line',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 3,
    };
  }

  // 复古与装饰纹样：典雅复古双细线衬线
  if (cat === 'gs-retro' || cat === 'gs-decorative') {
    return {
      label: `${style.title} · 复古刊物衬线`,
      fontFamily: '"Noto Serif SC", "Playfair Display", "Songti SC", serif',
      headlineWeight: 700,
      subtitleWeight: 400,
      letterSpacingRatio: 0.1,
      ornament: 'double-rule',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 4,
    };
  }

  // 写实摄影 / 胶片摄影：杂志封面优雅衬线 + 极轻光学微影
  if (cat === 'fi-photography' || cat === 'gs-photography') {
    return {
      label: `${style.title} · 杂志摄影刊头`,
      fontFamily: '"Noto Serif SC", "Songti SC", Georgia, serif',
      headlineWeight: 600,
      subtitleWeight: 400,
      letterSpacingRatio: 0.11,
      ornament: 'hairline',
      inkDark,
      inkLight,
      accentHex,
      outlineWidthRatio: 0,
      softShadowBlur: 10,
    };
  }

  // 3D黏土 / 创意工艺 / 数字未来 / 实验先锋：圆润立体现代无衬线
  return {
    label: `${style.title} · 现代立体无衬线`,
    fontFamily: '"Plus Jakarta Sans", "PingFang SC", "Hiragino Sans GB", sans-serif',
    headlineWeight: 700,
    subtitleWeight: 500,
    letterSpacingRatio: 0.04,
    ornament: cat === 'gs-digital' || cat === 'fh-experimental' ? 'index-line' : 'none',
    inkDark,
    inkLight,
    accentHex,
    outlineWidthRatio: 0.04,
    softShadowBlur: 8,
  };
}

/**
 * Generates a concrete, medium-matched lettering craft directive so text rendered inside the image
 * shares the exact brush, material texture, paper grain, lighting, and ink palette of the artwork
 * instead of looking like a pasted computer font.
 */
export function buildNativeLetteringCraft(
  style?: StyleItem,
  primaryColorName?: string
): string {
  const haystack = `${style?.title ?? ''} ${style?.visualTraitsCn ?? ''} ${style?.category ?? ''}`.toLowerCase();
  const cat = style?.category;
  const colorHarmonize = primaryColorName
    ? `，字色与${primaryColorName}主色系自然呼应`
    : '，字色取自画面同色系深墨或环境主色，绝不用生硬纯黑或突兀色块';

  let mediumCraft =
    '与插画同款手绘笔触的书卷手写标题字，笔画清晰独立、共享纸面肌理与自然边缘';

  if (/(水墨|宣纸|工笔|国画|毛笔|浮世绘|水墨画|岩彩)/.test(haystack) || cat === 'fe-guofeng') {
    mediumCraft =
      '手写毛笔行楷或典雅雕版宋体，带宣纸微渗墨与自然枯笔质感，笔画清晰端正、融入纸面';
  } else if (/(木刻|版画|丝网|孔版|risograph|凸版|套色)/.test(haystack)) {
    mediumCraft =
      '复古木刻雕版或丝网印刷汉字，带轻微油墨网点颗粒与纸面压印肌理，与画面同色套印';
  } else if (/(黏土|粘土|毛毡|羊毛毡|纸雕|折纸|微缩|盲盒|3d)/.test(haystack) || cat === 'ff-tactile3d' || cat === 'gs-creative') {
    mediumCraft =
      '与主体同材质的圆润哑光立体捏塑或纸雕浮雕汉字，承接同方向柔光与轻柔自然投影，融入场景材质';
  } else if (/(赛博|霓虹|像素|液态金属|蒸汽波|故障|合成波|未来)/.test(haystack) || cat === 'gs-digital') {
    mediumCraft =
      '贴合画面科幻质感的微发光霓虹或先锋几何造型字，带轻微环境光反射，与背景光影融为一体';
  } else if (/(水彩|彩铅|蜡笔|油画棒|粉彩|粉蜡|水粉)/.test(haystack) || cat === 'fb-storybook') {
    mediumCraft =
      '温润水彩笔或彩铅手写绘本标题字，边缘带轻微颜料晕染与纸张纤维纹理，笔画清晰无粘连';
  } else if (/(铅笔|炭笔|钢笔|墨线|速写|线稿|单线|涂鸦)/.test(haystack) || cat === 'fa-editorial') {
    mediumCraft =
      '与插画同款沾水笔或松散炭笔手绘汉字，笔画带自然手绘节奏并透出纸纹，绝非规整电脑字体';
  } else if (/(摄影|胶片|电影|柯达|写实|航拍)/.test(haystack) || cat === 'fi-photography' || cat === 'gs-photography') {
    mediumCraft =
      '高级纸质杂志封面刊头衬线字，字重克制优雅，自然融入画面天空或干净散景光线，无硬描边无文本框';
  } else if (/(瑞士|包豪斯|网格|扁平|极简|海报|信息设计)/.test(haystack) || cat === 'fc-graphic' || cat === 'gs-design') {
    mediumCraft =
      '克制现代的平面海报无衬线标题字，严格遵循画面网格对齐与呼吸留白，带有轻微印刷纸面质感';
  } else if (/(动漫|赛璐璐|漫画|昭和|波普)/.test(haystack) || cat === 'fg-anime' || cat === 'fd-japanese' || cat === 'gs-cultural') {
    mediumCraft =
      '手绘感圆润漫绘标题字或昭和复古刊头字，带轻巧手绘笔意并与画面色调统一，绝无生硬文本框';
  } else if (/(复古|新艺术|装饰|纸浆|中世纪)/.test(haystack) || cat === 'gs-retro' || cat === 'gs-decorative') {
    mediumCraft =
      '复古纸质印刷衬线标题字，带轻微岁月做旧褪色与油墨颗粒，与整幅复古印品质感完全一致';
  } else if (/(油画|厚涂|丙烯|印象派|古典)/.test(haystack) || cat === 'gs-traditional') {
    mediumCraft =
      '带有画布颜料笔触与手工绘制感的高级艺术标题字，与油画底纹和环境光影自然融合';
  }

  return `${mediumCraft}${colorHarmonize}`;
}

/**
 * Defaults to native in-image typography ('ai-title') for text-bearing scenes
 * (social-card, infographic, comic) and pure textless imagery ('no-text') for
 * pure-image, ecommerce, and ip-character scenes.
 */
export function getDefaultTextModeForKind(kind: PurposeKind): ImageTextMode {
  if (kind === 'social-card' || kind === 'infographic' || kind === 'comic') {
    return 'ai-title';
  }
  return 'no-text';
}

/**
 * Maps legacy 'overlay' values cleanly to 'ai-title' (native in-image text) so older saved drafts
 * always resolve to one of the two supported modes ('ai-title' | 'no-text').
 */
export function normalizeImageTextMode(
  raw: ImageTextMode | undefined,
  kind: PurposeKind
): 'ai-title' | 'no-text' {
  if (raw === 'no-text') return 'no-text';
  if (raw === 'ai-title' || raw === 'overlay') return 'ai-title';
  return getDefaultTextModeForKind(kind) === 'no-text' ? 'no-text' : 'ai-title';
}

/**
 * Strictly locks the typography overlay position to the selected Layout schematic & scene.
 * Users control placement via the Layout selector—never via ad-hoc position overrides.
 */
export function getDefaultOverlayPresetForDraft(
  kind: PurposeKind,
  layout?: LayoutItem
): OverlayPreset {
  if (layout) {
    switch (layout.schematic) {
      case 'bottom-text':
      case 'hero-product':
      case 'detail-zoom':
        return 'magazine-bottom';
      case 'split-vertical':
      case 'split-list':
      case 'alternating-rows':
        return 'split-left';
      case 'quote-card':
        return 'minimal-center';
      case 'list-card':
      case 'three-tier':
      case 'center-grid':
      case 'center-icons':
      case 'pyramid':
      case 'two-col-compare':
      case 'feature-compare':
        return 'infographic-cards';
      case 'four-panel':
      case 'three-panel':
      case 'two-panel-vs':
      case 'six-panel':
      case 'bubble-ip':
        return 'comic-caption';
      case 'top-text':
      case 'annotated-center':
      default:
        return 'editorial-top';
    }
  }
  if (kind === 'infographic') return 'infographic-cards';
  if (kind === 'comic') return 'comic-caption';
  if (kind === 'ecommerce') return 'magazine-bottom';
  return 'editorial-top';
}

function clampShortHeadline(raw: string, maxChars = 14): string {
  const cleaned = raw
    .replace(/^[\s「“"'《【(\[（·•\-—:：0-9.、]+/, '')
    .replace(/[\s」”"'》】)\]）·•\-—:：，,。.!！?？;；]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;

  const naturalBreak = cleaned.slice(0, maxChars + 2).match(/^(.{4,14}?)(?:[，,、：:\s·\-—]|$)/);
  if (naturalBreak && naturalBreak[1].length >= 4 && naturalBreak[1].length <= maxChars) {
    return naturalBreak[1].trim();
  }
  return cleaned.slice(0, maxChars).trim();
}

function cleanVisualDirectiveNoise(raw: string): string {
  return raw
    .replace(/(?:帮我|请)?(?:生成|画|绘制|制作)(?:一张|一幅|一组)?(?:关于)?/g, '')
    .replace(/(?:文字写着|标题写着|上面写着|配文(?:为|是)?|文案(?:为|是)?)[:：]?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Automatically extracts a crisp short headline, optional subtitle, structured bullets / comic bubbles,
 * and a clean visual scene description from a single user input string.
 */
export function extractCopyFromTopic(rawTopic: string, kind: PurposeKind): ExtractedCopySpec {
  const normalized = (rawTopic || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return {
      headline: '',
      subtitle: '',
      bullets: [],
      bubbles: [],
      visualScene: '温暖自然的生活灵感插画场景',
    };
  }

  const lines = normalized
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const quotedMatch = normalized.match(/[「“"《]([^」”"》\n]{2,20})[」”"》]/);
  let explicitHeadline = quotedMatch ? clampShortHeadline(quotedMatch[1], 14) : '';

  const bullets: string[] = [];
  const bulletLineRegex = /^(?:[0-9]{1,2}[.、)）]|[①②③④⑤⑥]|[-•·*])\s*(.+)$/;
  for (const line of lines) {
    const m = line.match(bulletLineRegex);
    if (m && m[1].trim()) {
      bullets.push(m[1].trim().replace(/[。.!！;；]+$/, ''));
    }
  }

  if (bullets.length === 0) {
    const inlineNumbered = normalized
      .split(/(?:^|\s|；|;)(?:[0-9]{1,2}[.、)）]|[①②③④⑤⑥])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (inlineNumbered.length >= 3) {
      const startsWithNumber = /^(?:[0-9]{1,2}[.、)）]|[①②③④⑤⑥])/.test(normalized);
      const startIdx = startsWithNumber ? 0 : 1;
      if (!startsWithNumber && !explicitHeadline) {
        explicitHeadline = clampShortHeadline(inlineNumbered[0], 14);
      }
      for (const seg of inlineNumbered.slice(startIdx, startIdx + 4)) {
        const cleanSeg = seg.replace(/[，,。.!！;；]+$/, '').trim();
        if (cleanSeg) bullets.push(cleanSeg);
      }
    }
  }

  const bubbles: string[] = [];
  if (kind === 'comic') {
    for (const line of lines) {
      const panelOrDialogue = line.match(
        /^(?:第?[一二三四1234]格|图[1-4]|[\u4e00-\u9fa5A-Za-z0-9]{1,6})\s*[:：]\s*(.+)$/
      );
      if (panelOrDialogue && panelOrDialogue[1].trim()) {
        bubbles.push(panelOrDialogue[1].trim().replace(/[。]+$/, ''));
      }
    }
    if (bubbles.length === 0 && lines.length >= 2) {
      for (const line of lines.slice(0, 4)) {
        const cleanedLine = clampShortHeadline(line, 24);
        if (cleanedLine) bubbles.push(cleanedLine);
      }
    }
  }

  const clauses = normalized
    .replace(/\n+/g, '。')
    .split(/[。！？!?；;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const firstClause = clauses[0] ?? normalized;
  const subParts = firstClause
    .split(/[，,：:——\-|｜]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let headline = explicitHeadline;
  if (!headline) {
    const candidateBase =
      lines.length >= 2 && lines[0].length <= 20
        ? lines[0]
        : subParts[0] && subParts[0].length >= 3
        ? subParts[0]
        : firstClause;
    headline = clampShortHeadline(cleanVisualDirectiveNoise(candidateBase) || candidateBase, 14);
  }

  let subtitle = '';
  const remainingClauses = [...subParts.slice(1), ...clauses.slice(1)]
    .map((s) => cleanVisualDirectiveNoise(s))
    .filter((s) => s.length >= 2 && s !== headline && !headline.includes(s));

  if (remainingClauses.length > 0) {
    subtitle = remainingClauses[0].slice(0, 28).replace(/[，,。.!！]+$/, '').trim();
  }

  if (kind === 'infographic' && bullets.length === 0) {
    const splitItems = normalized
      .split(/[、，,\n；;]+/)
      .map((s) => cleanVisualDirectiveNoise(s))
      .filter((s) => s.length >= 2 && s !== headline);
    for (const item of splitItems.slice(0, 4)) {
      bullets.push(item.slice(0, 22));
    }
  }

  if (kind === 'comic' && bubbles.length === 0) {
    const splitComic = clauses
      .map((s) => cleanVisualDirectiveNoise(s))
      .filter((s) => s.length >= 2);
    for (const seg of splitComic.slice(0, 3)) {
      bubbles.push(seg.slice(0, 24));
    }
  }

  const visualScene =
    cleanVisualDirectiveNoise(normalized)
      .replace(/[「“"]([^」”"\n]{1,20})[」”"]/g, '$1')
      .replace(/\s+/g, ' ')
      .trim() || normalized;

  return {
    headline,
    subtitle,
    bullets: bullets.slice(0, 4),
    bubbles: bubbles.slice(0, 4),
    visualScene,
  };
}

/**
 * Builds the layout-locked, style-adapted TypographyOverlayConfig (pure text layer, no color-block masks).
 */
export function buildDefaultOverlayConfig(
  draft: CreationDraft,
  extracted: ExtractedCopySpec,
  layout?: LayoutItem,
  style?: StyleItem,
  primaryColorHex?: string
): TypographyOverlayConfig {
  const preset = getDefaultOverlayPresetForDraft(draft.kind, layout);
  const purpose = PURPOSES.find((p) => p.id === draft.kind);
  const styleProfile = resolveStyleTypographyProfile(style, primaryColorHex);
  const items =
    preset === 'infographic-cards' || preset === 'split-left'
      ? extracted.bullets
      : preset === 'comic-caption'
      ? extracted.bubbles
      : [];

  return {
    enabled: false,
    preset,
    layoutTitle: layout?.title ?? (draft.kind === 'pure-image' ? '纯图自由构图' : '场景默认构图'),
    layoutSchematic: layout?.schematic,
    styleProfile,
    headline: extracted.headline || '画语灵感',
    subtitle: extracted.subtitle,
    items,
    kicker: purpose ? purpose.label : undefined,
  };
}

/**
 * Strips style IDs, layout IDs, hex codes, bracketed metadata, and internal directives
 * that often leak as garbled glyphs inside Qwen / Seedream image generation.
 */
export function stripPromptMetaPollution(raw: string): string {
  return raw
    .replace(/\b(?:FA|FB|FC|FD|FE|FF|FG|FH|FI|GS|SC|IF|CM|IP|EC|L)-[A-Za-z0-9_-]+\b/gi, '')
    .replace(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g, '')
    .replace(/【[^】]{1,28}】/g, '')
    .replace(/[（(]\s*(?:参考气质|纯材质与笔触|建议画幅|含|编号|ID)[^）)]*[）)]/g, '')
    .replace(/[（(]\s*[,，、·\s]*\s*[）)]/g, '')
    .replace(/[，,]{2,}/g, '，')
    .replace(/。{2,}/g, '。')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getReservedWhitespaceInstruction(
  kind: PurposeKind,
  preset: OverlayPreset
): string {
  switch (preset) {
    case 'editorial-top':
      return '构图留白要求：画面顶部约三分之一区域保持大面积干净均一的纯色纸面或浅色留白（不要杂乱线条或背景元素），核心插画主体稳居画面中下方，以便上方直接排布无遮罩文字。';
    case 'magazine-bottom':
      return '构图留白要求：核心视觉主体集中在画面中上方，画面底部约三分之一区域保持干净均一、无杂物干扰的柔和纸面或简洁色彩留白，以便底部直接排布无遮罩文字。';
    case 'split-left':
      return '构图留白要求：采用左右分栏构图，画面左侧约五分之二区域保持干净清爽的纯纸面留白，核心插画主体全部绘制在画面右侧，左右呼应且左侧无杂乱笔触。';
    case 'infographic-cards':
      return '构图留白要求：核心插画视觉集中在画面中部，顶部与底部保留大面积干净均一的素雅留白背景（不画文字、表格线、色块框或假标签），便于直接排版无底框信息文字。';
    case 'comic-caption':
      return '构图留白要求：采用清晰的叙事插画构图，人物表情与场景动作生动，顶部与底部边缘保留干净清爽的纯纸面留白空间，画面内绝对不要绘制任何对白气泡文字、拟声词或乱码。';
    case 'minimal-center':
    default:
      return kind === 'pure-image'
        ? '构图要求：完整舒展的独立插画画面，视觉层次分明，无边框与多余装饰。'
        : '构图留白要求：插画元素自然环绕在画幅四周边缘，画面正中央保留一块舒展干净的素色呼吸留白区，便于居中排布纯净文字。';
  }
}

const SERIES_ANGLES_BY_KIND: Record<PurposeKind, Array<{ label: string; cueCn: string; cueEn: string }>> = {
  'social-card': [
    { label: '封面主视觉', cueCn: '作为系列第 1 张封面图，主体完整醒目、氛围定调最强', cueEn: 'cover hero composition, bold focal presence' },
    { label: '细节特写', cueCn: '作为系列第 2 张细节图，拉近镜头突出手部动作、物件肌理与生活细节', cueEn: 'intimate close-up framing highlighting tactile objects and warm details' },
    { label: '情绪留白', cueCn: '作为系列第 3 张情绪图，采用更舒展的远景与更大呼吸留白', cueEn: 'airy wide framing with calm negative space and poetic light' },
    { label: '收尾金句', cueCn: '作为系列第 4 张收尾图，构图克制安静，适合金句收束', cueEn: 'quiet minimal closing vignette, serene balanced negative space' },
  ],
  infographic: [
    { label: '总览主图', cueCn: '作为系列第 1 张总览信息图，全局视角呈现核心概念结构', cueEn: 'overview infographic composition showing the whole system' },
    { label: '核心拆解', cueCn: '作为系列第 2 张拆解图，聚焦关键步骤与局部元素对比', cueEn: 'focused breakdown visual highlighting key steps and parts' },
    { label: '场景应用', cueCn: '作为系列第 3 张应用图，结合具体生活或工作场景演示', cueEn: 'applied real-world scenario illustration with clear hierarchy' },
    { label: '要点总结', cueCn: '作为系列第 4 张总结图，提炼精简图标化视觉与清爽留白', cueEn: 'clean takeaway summary visual with uncluttered margins' },
  ],
  comic: [
    { label: '第一幕 · 起', cueCn: '故事第 1 张（起）：交代人物出场与初始情境，表情自然生动', cueEn: 'panel 1 setup introducing character and everyday situation' },
    { label: '第二幕 · 承', cueCn: '故事第 2 张（承）：推进动作与小插曲，细节呼应上一张角色形象', cueEn: 'panel 2 development continuing the same character and action' },
    { label: '第三幕 · 转', cueCn: '故事第 3 张（转）：出现幽默反差或情绪转折，肢体语言夸张有趣', cueEn: 'panel 3 comedic twist with expressive reaction and contrast' },
    { label: '第四幕 · 合', cueCn: '故事第 4 张（合）：温暖或会心一笑的收尾定格画面', cueEn: 'panel 4 punchline resolution with warm visual payoff' },
  ],
  'ip-character': [
    { label: '正面立绘', cueCn: '角色系列第 1 张：标准正面全身造型，展现核心服饰与轮廓特征', cueEn: 'front full-body character pose showcasing signature silhouette' },
    { label: '侧面动态', cueCn: '角色系列第 2 张：轻快行走或互动侧身动态，保持同一角色外观一致', cueEn: 'dynamic three-quarter action pose with consistent character design' },
    { label: '情绪表情', cueCn: '角色系列第 3 张：近景半身特写，展现标志性可爱神态与微表情', cueEn: 'expressive upper-body portrait highlighting personality and face' },
    { label: '生活道具', cueCn: '角色系列第 4 张：角色搭配专属小道具的日常互动画面', cueEn: 'character interacting with signature props in a playful pose' },
  ],
  ecommerce: [
    { label: '主图场景', cueCn: '电商系列第 1 张主图：产品居中醒目，光影高级立体，背景干净', cueEn: 'hero commercial product shot centered with crisp studio light' },
    { label: '材质微距', cueCn: '电商系列第 2 张质感图：近景微距展现工艺肌理、光泽与细腻做工', cueEn: 'macro detail shot emphasizing material craftsmanship and texture' },
    { label: '使用氛围', cueCn: '电商系列第 3 张场景图：融入自然生活桌面或使用环境，传递松弛质感', cueEn: 'lifestyle tabletop scene placing the product in natural context' },
    { label: '极简陈列', cueCn: '电商系列第 4 张陈列图：俯拍或斜角几何构图，留白充裕', cueEn: 'minimal editorial flat-lay composition with clean negative space' },
  ],
  'pure-image': [
    { label: '全景构图', cueCn: '组图第 1 张：完整舒展的中远景画面，展现完整空间氛围', cueEn: 'expansive mid-wide composition capturing full atmosphere' },
    { label: '局部特写', cueCn: '组图第 2 张：聚焦核心主体的温暖近景与细腻笔触肌理', cueEn: 'intimate close-up focusing on hero details and brushwork' },
    { label: '光影变奏', cueCn: '组图第 3 张：变换机位与黄金时刻侧逆光，强化层次纵深', cueEn: 'alternate angle with golden-hour side lighting and depth' },
    { label: '静谧留白', cueCn: '组图第 4 张：更克制的极简构图与开阔空气感留白', cueEn: 'pared-back quiet composition with generous breathing space' },
  ],
};

/**
 * Generates a coordinated series of N structured prompts when batchCount > 1 (or 1 prompt for default/1).
 */
export function buildMultiPromptSeries(
  draft: CreationDraft,
  format: PromptFormat,
  count: number,
  stylesOverride: StyleItem[] = STYLES
): Array<{ label: string; text: string }> {
  const safeCount = Math.max(1, Math.min(4, Math.round(count)));
  if (safeCount === 1) {
    return [
      {
        label: '第 1 张',
        text: buildStructuredPrompt(draft, format, stylesOverride),
      },
    ];
  }

  const angles = SERIES_ANGLES_BY_KIND[draft.kind] ?? SERIES_ANGLES_BY_KIND['social-card'];
  const basePrompt = buildStructuredPrompt(draft, format, stylesOverride);

  return Array.from({ length: safeCount }, (_, idx) => {
    const angle = angles[idx % angles.length];
    if (format === 'en_mj') {
      const paramIndex = basePrompt.search(/\s--[a-z]+/i);
      const text =
        paramIndex >= 0
          ? `${basePrompt.slice(0, paramIndex).replace(/[,\s.]+$/, '')}, Series frame ${idx + 1}/${safeCount}: ${angle.cueEn} ${basePrompt.slice(paramIndex).trim()}`
          : `${basePrompt}, Series frame ${idx + 1}/${safeCount}: ${angle.cueEn}`;
      return {
        label: `第 ${idx + 1} 张 · ${angle.label}`,
        text,
      };
    }
    return {
      label: `第 ${idx + 1} 张 · ${angle.label}`,
      text: `${basePrompt}\n\n组图视角（第 ${idx + 1}/${safeCount} 张 · ${angle.label}）：${angle.cueCn}，保持同一套画风材质、光影与色彩体系高度统一。`,
    };
  });
}

function mergeNegativePrompts(base: string | undefined, extraTokens: string[]): string {
  const combined: string[] = [];
  const seen = new Set<string>();

  const pushToken = (token: string) => {
    const clean = token.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    combined.push(clean);
  };

  for (const token of extraTokens) {
    pushToken(token);
  }
  if (base) {
    for (const part of base.split(/[、,，;；]+/)) {
      pushToken(stripPromptMetaPollution(part));
    }
  }
  return combined.slice(0, 24).join(', ');
}

const SCHEMATIC_PURE_SPATIAL_MAP: Record<LayoutItem['schematic'], string> = {
  'top-text': '上下留白构图：画面上方预留约三分之一干净均一纸面留白，核心插画主体稳居画面中下方，主次分明',
  'bottom-text': '上画下留白构图：核心视觉主体集中在画面中上方，画面底部预留约三分之一干净素雅呼吸留白区',
  'split-vertical': '左右分栏构图：画面左右形成舒展视觉平衡，一侧绘制聚焦主体插画，另一侧保留大面积干净素纸留白',
  'bubble-ip': '主角居中互动构图：核心角色居中偏下生动呈现，头顶与身侧保留开阔干净纸面空间，周围点缀少量精致小物',
  'quote-card': '中心聚焦留白构图：细腻装饰或生活意象环绕画幅边缘，画面正中央保留大面积开阔干净的素色呼吸空间',
  'three-tier': '上中下三段式纵深构图：画面按上、中、下三层清晰排布视觉元素，层次分明且四周留白舒展',
  'split-list': '左右分栏图解构图：一侧展示核心大主体插画，另一侧纵向整齐排列三组简洁手绘小物图标，间距宽松清爽',
  'center-icons': '中心辐射图解构图：核心视觉主体居中突出，四周均匀环绕三至四个精致小型手绘物件图标，画面疏朗有致',
  'center-grid': '整齐网格陈列构图：画面划分为疏朗清爽的网格模块，每格绘制一个独立清晰的主题物件插画，留白充裕',
  'list-card': '纵向阶梯陈列构图：自上而下整齐排列三组简洁具象手绘场景或小物插画，留白宽松呼吸感强',
  pyramid: '金字塔层级视觉构图：画面中央绘制由宽到窄逐层向上的阶梯或金字塔结构插画，象征由基础到核心的递进关系',
  'annotated-center': '中心主体聚焦展示构图：核心主体放大居中呈现，周围点缀少量呼应主题的局部细节小图，背景干净不堆砌小字',
  'alternating-rows': '左右错落阶梯构图：画面分上中下错落排布两至三组具象生活场景插画，形成轻快视觉节奏与充裕留白',
  'two-col-compare': '左右双栏对比构图：画面以干净中轴线分为左右两半，左侧与右侧分别呈现鲜明反差的两种状态或场景',
  'four-panel': '2×2 四格漫画分镜构图：干净细线分隔出四个等大独立分镜格，按左上、右上、左下、右下顺序演绎连贯四幕动作剧情，格内纯靠人物表情与道具叙事',
  'two-panel-vs': '双格反差漫画构图：清晰分隔为两格对比场景，同一主角在前后两格呈现强烈情绪与动作反差',
  'three-panel': '三格连贯叙事分镜构图：干净细线分隔为三格起承转合画面，同一主角在三格中连贯推进动作与情绪变化',
  'six-panel': '2×3 六格连续漫画分镜构图：清晰细线划分六个整齐分镜格，同一主角按顺序演绎轻快日常片段，画面干净舒展',
  'character-sheet': '角色视觉设定展示构图：画面居中偏右展示完整全身正面角色立绘，周围搭配两至三个小尺寸半身表情特写与随身小物，背景为大面积干净素纸，绝不出现任何文字表格或字段框',
  turnaround: '角色多角度展示构图：干净素色背景上水平并排展示同一角色的正面、侧面与背面完整全身造型，身高比例与服饰细节严格一致',
  'sticker-grid': '角色多表情陈列构图：干净素底上整齐排布六个同一角色的不同生动表情与可爱动作半身插画，间距宽敞',
  'hero-product': '商业主图居中展示构图：核心产品主体居中偏上醒目呈现，光线立体通透，周围背景极简干净且底部留白充裕',
  'feature-compare': '双面对比展示构图：画面左右对称呈现使用前后或两种材质细节的清晰视觉对比，光影干净高级',
  'detail-zoom': '主体与局部微距放大构图：一侧展示完整主体造型，另一侧以干净圆形局部特写呈现精细材质肌理',
};

/**
 * Returns 100% hermetic pure-visual spatial geometry for a layout schematic,
 * guaranteeing that internal template field names (e.g. "核心目的", "IP名称（中/英）", "一句话定位", "目标受众画像")
 * NEVER leak into Qwen or Visual Director prompts as garbled text.
 */
export function getPureSpatialGeometryForLayout(layout?: LayoutItem): string {
  if (!layout) return '';
  return (
    SCHEMATIC_PURE_SPATIAL_MAP[layout.schematic] ??
    '主次分明、留白舒展的独立插画空间构图，视觉焦点清晰突出'
  );
}

const BEAT_NUMERAL_NAMES = ['第一幕', '第二幕', '第三幕', '第四幕', '第五幕', '第六幕'];

/**
 * Sanitizes free-form user or director scene descriptions before sending to image models:
 * - Converts numbered lists ("1. ... 2. ... 3. ... 4. ...") into pure visual scene beats so Qwen never paints numbered captions
 * - Strips quotation marks, template boilerplate fields, and text-triggering keywords
 */
export function sanitizeVisualSceneForImageModel(raw: string): string {
  if (!raw || !raw.trim()) return '';
  let text = stripPromptMetaPollution(raw)
    .replace(/\{[^}]{1,40}\}/g, '')
    .replace(
      /(?:核心目的|卡片内容|IP\s*名称|一句话定位|核心调性标签|调性标签|目标受众画像|目标受众|商业\/情绪定位|身份\s*\+\s*核心价值(?:\s*\+\s*情绪作用)?|中\/英|中英文对照|中英双语)[：:]?/gi,
      ''
    )
    .replace(/(?:配文|文案|图注|文字说明|小字标注|字幕|标语|标签文字|对白文字)[：:]?/g, '');

  // Replace circled numerals ①-⑥ with pure visual scene transitions
  const circledMap: Record<string, string> = {
    '①': '，第一幕画面描绘',
    '②': '，第二幕画面描绘',
    '③': '，第三幕画面描绘',
    '④': '，第四幕画面描绘',
    '⑤': '，第五幕画面描绘',
    '⑥': '，第六幕画面描绘',
  };
  text = text.replace(/[①②③④⑤⑥]\s*/g, (m) => circledMap[m.trim()] ?? '，');

  // Replace numbered list items (1. / 2、 / (3) / （4）) with visual scene beat descriptions
  text = text.replace(
    /(?:^|[\n\s；;，,。：:])(?:[（(]\s*([1-6])\s*[）)]|([1-6])\s*[.、)）])\s*/g,
    (match, g1: string | undefined, g2: string | undefined) => {
      const idx = Number(g1 || g2) - 1;
      const beatLabel = BEAT_NUMERAL_NAMES[idx] ?? '下一幕';
      const startsAtBeginning = match.length > 0 && !/^[\n\s；;，,。：:]/.test(match);
      return startsAtBeginning ? `${beatLabel}画面描绘` : `；${beatLabel}画面描绘`;
    }
  );

  // Strip quotes inside the visual scene description so Qwen never interprets quoted words as text to paint
  text = text
    .replace(/[“”"「」『』《》]/g, '')
    .replace(/[；;]{2,}/g, '；')
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[；;，,：:\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  return text;
}

function scrubStyleTextTriggers(raw: string): string {
  return raw
    .replace(
      /(?:手写文字|手写字|手账小字|手帐小字|英文注释|双语排版|文字排版|字体排版|对话气泡文字|气泡文字|文字标签|标题排版|印章题字|题跋落款|落款文字)/g,
      '简洁构图留白'
    )
    .replace(/(?:中英|英文|字母|文字|文案|标题|标语|字迹)/g, '笔触')
    .replace(/笔触{2,}/g, '笔触')
    .trim();
}

/**
 * Distills pure rendering medium, brushwork, and texture cues for diffusion/Qwen image models:
 * - Strips hardcoded GS example scenes ("参考场景构图逻辑：...") that hijack user topics
 * - Strips abstract LLM meta-essays ("人物轮廓优先于细节堆砌...", "表情与肢体动作要服从...")
 * - Deduplicates visualTraitsCn vs skillSystemPrompt while keeping any custom admin Skill delta
 * - Keeps the style cue concise so the user's subject keeps >= 60% of the prompt's attention weight
 */
export function distillStyleCraftForImageModel(style?: StyleItem): string {
  if (!style) {
    return '细腻手绘插画质感，笔触线条自然清晰，纸张肌理温润克制';
  }
  const stripAbstractEssays = (input: string) =>
    input
      .replace(/参考场景构图逻辑[：:][\s\S]*$/i, '')
      .replace(/人物轮廓优先于细节堆砌[^。]*。?/g, '')
      .replace(/脸型、头身比例与手脚形状[^。]*。?/g, '')
      .replace(/表情(?:与肢体动作要服从|偏冷脸)[^。]*。?/g, '')
      .replace(/避免(?:回落为|统一的)[^。；;]*[。；;]?/g, '')
      .replace(/保持画面呼吸感与统一媒介材质[^。]*。?/g, '')
      .replace(/切忌退化为[^。]*。?/g, '')
      .replace(/(?:人与自然|植物动物|日常吐槽与尴尬幽默)/g, '')
      .replace(/[、，,；;]{2,}/g, '、')
      .replace(/^[、，,；;：\s]+/, '')
      .replace(/[、，,；;：\s]+$/, '')
      .trim();

  const primary = scrubStyleTextTriggers(
    stripAbstractEssays(stripPromptMetaPollution(style.visualTraitsCn))
  ).slice(0, 96);

  const uniqueDelta = scrubStyleTextTriggers(
    stripAbstractEssays(stripPromptMetaPollution(extractUniqueSkillDelta(style)))
  ).slice(0, 80);

  if (primary && uniqueDelta && !primary.includes(uniqueDelta.slice(0, 16))) {
    return `${primary}，${uniqueDelta}`;
  }
  return primary || uniqueDelta || '细腻手绘插画质感，笔触自然清晰，色彩温润和谐';
}

function distillLayoutSpatialCue(layout: LayoutItem | undefined): string {
  return getPureSpatialGeometryForLayout(layout);
}

/**
 * Cleans an individual glyph string for Qwen's native text renderer:
 * removes quotes, numbered prefixes, stray punctuation, and (unless user explicitly typed custom text) ASCII gibberish triggers.
 */
export function sanitizeLargeGlyphText(
  raw: string,
  maxChars: number,
  allowAscii = false
): string {
  let clean = stripPromptMetaPollution(raw)
    .replace(/[“”"「」『』《》【】()（）\[\]]/g, '')
    .replace(/^(?:[0-9]{1,2}[.、)）]|[①②③④⑤⑥]|[-•·*])\s*/g, '')
    .replace(/[，,。.!！?？:：;；/／·•—\-]+/g, ' ')
    .replace(/\s+/g, allowAscii ? ' ' : '')
    .trim();

  if (!allowAscii) {
    // Auto-extracted titles/keywords should stay crisp Chinese only to prevent mixed-script gibberish
    clean = clean.replace(/[A-Za-z0-9]+/g, '').trim();
  }
  if (!clean) return '';
  return clean.slice(0, maxChars).trim();
}

function parseCustomImageTextSegments(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/[|\n｜/／]+/)
    .map((seg) => sanitizeLargeGlyphText(seg, 10, true))
    .filter((seg) => seg.length > 0)
    .slice(0, 3);
}

function getLayoutPlacementHintForPreset(preset: OverlayPreset): {
  titleSpot: string;
  subSpot: string;
  itemSpot: string;
} {
  switch (preset) {
    case 'magazine-bottom':
      return {
        titleSpot: '画面底部大片干净留白居中处',
        subSpot: '主标题正下方',
        itemSpot: '画面下方留白区',
      };
    case 'split-left':
      return {
        titleSpot: '画面左侧干净素纸留白区上方',
        subSpot: '左侧主标题下方',
        itemSpot: '画面左侧留白区',
      };
    case 'infographic-cards':
      return {
        titleSpot: '画面顶部居中大面积干净留白处',
        subSpot: '顶部主标题下方',
        itemSpot: '对应视觉图标正下方',
      };
    case 'comic-caption':
      return {
        titleSpot: '画面顶部居中干净标题留白带',
        subSpot: '画面底部留白区',
        itemSpot: '画面顶部留白区',
      };
    case 'minimal-center':
      return {
        titleSpot: '画面中央开阔素色留白焦点处',
        subSpot: '主标题正下方',
        itemSpot: '画面中下方留白区',
      };
    default:
      return {
        titleSpot: '画面顶部居中大片干净留白处',
        subSpot: '顶部主标题正下方',
        itemSpot: '画面留白要点区',
      };
  }
}

/**
 * Enforces the Strict Large-Short-Glyph Budget (极简大字铁律) on any text bindings
 * (whether from Visual Director or deterministic fallback) so Qwen only draws crisp, large,
 * short Chinese glyphs that render accurately without stroke corruption.
 */
export function enforceLargeShortGlyphBudget(params: {
  bindings: InImageTextBinding[];
  kind: PurposeKind;
  hasCustomUserText: boolean;
  defaultPlacement: string;
  defaultStyleHint: string;
}): InImageTextBinding[] {
  const { bindings, kind, hasCustomUserText, defaultPlacement, defaultStyleHint } = params;
  const maxBlocks = hasCustomUserText ? 3 : kind === 'infographic' ? 4 : 1;
  const result: InImageTextBinding[] = [];
  const seen = new Set<string>();

  for (const rawBinding of bindings) {
    const isPrimary = result.length === 0;
    const maxChars = hasCustomUserText ? 10 : isPrimary ? 8 : 4;
    const cleanText = sanitizeLargeGlyphText(rawBinding.text, maxChars, hasCustomUserText);
    if (!cleanText || cleanText.length < 2) continue;
    const dedupeKey = cleanText.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const cleanPlacement =
      stripPromptMetaPollution(rawBinding.placement || '').replace(/[0-9]+[.、]/g, '').trim() ||
      defaultPlacement;
    const rawDirectorHint = rawBinding.styleHint
      ? stripPromptMetaPollution(rawBinding.styleHint).trim()
      : '';
    // Prefer our medium-matched defaultStyleHint whenever director returns generic bold-font boilerplate
    const isGenericDirectorHint =
      !rawDirectorHint ||
      /^(?:大号)?(?:粗壮|粗体|加粗)?(?:清晰)?(?:独立)?(?:汉字|中文|黑体|标题)/.test(rawDirectorHint);
    const cleanStyleHint = isGenericDirectorHint ? defaultStyleHint : rawDirectorHint;

    result.push({
      text: cleanText,
      placement: cleanPlacement,
      styleHint: cleanStyleHint || undefined,
    });
    if (result.length >= maxBlocks) break;
  }

  return result;
}

export function buildFallbackInImageTextBindings(params: {
  draft: CreationDraft;
  extracted: ExtractedCopySpec;
  preset: OverlayPreset;
  styleProfile: StyleTypographyProfile;
  style?: StyleItem;
  primaryColorName?: string;
}): InImageTextBinding[] {
  const { draft, extracted, preset, style, primaryColorName } = params;
  const spots = getLayoutPlacementHintForPreset(preset);
  const styleHint = buildNativeLetteringCraft(style, primaryColorName);
  const customSegments = parseCustomImageTextSegments(draft.customImageText);

  if (customSegments.length > 0) {
    return customSegments.map((seg, idx) => ({
      text: seg,
      placement:
        idx === 0
          ? spots.titleSpot
          : idx === 1 && draft.kind === 'social-card'
          ? spots.subSpot
          : spots.itemSpot,
      styleHint,
    }));
  }

  const rawBindings: InImageTextBinding[] = [];
  const lockedTitle = sanitizeLargeGlyphText(extracted.headline, 8, false);
  if (lockedTitle) {
    rawBindings.push({
      text: lockedTitle,
      placement: spots.titleSpot,
      styleHint,
    });
  }

  // Only infographic auto-adds ultra-short 2-4 char bold keywords; all other scenes stick strictly to 1 crisp large headline
  if (draft.kind === 'infographic' && extracted.bullets.length > 0) {
    for (const bullet of extracted.bullets.slice(0, 3)) {
      const shortTag = sanitizeLargeGlyphText(bullet, 4, false);
      if (shortTag && shortTag.length >= 2) {
        rawBindings.push({
          text: shortTag,
          placement: spots.itemSpot,
          styleHint,
        });
      }
    }
  }

  return enforceLargeShortGlyphBudget({
    bindings: rawBindings,
    kind: draft.kind,
    hasCustomUserText: false,
    defaultPlacement: spots.titleSpot,
    defaultStyleHint: styleHint,
  });
}

export interface CompiledImageGenerationSpec {
  textMode: ImageTextMode;
  extracted: ExtractedCopySpec;
  compiledPrompt: string;
  negativePrompt: string;
  overlayConfig: TypographyOverlayConfig;
  inImageTexts?: InImageTextBinding[];
  characterSheet?: string;
  sceneBeat?: string;
  variationLabel?: string;
  promptExtend: boolean;
}

/**
 * Compiles a vivid, concrete, metadata-free visual prompt + anti-garble negative prompt tailored for
 * Qwen-Image 2.0, Seedream, and Imagen, integrating Visual Director scenes, Character Consistency Sheets,
 * strict large-short-glyph in-image text bindings, distilled style craft, and hermetic pure spatial geometry.
 */
export function buildImageGenerationSpec(params: {
  draft: CreationDraft;
  textMode?: ImageTextMode;
  stylesOverride?: StyleItem[];
  layoutsOverride?: LayoutItem[];
  provider?: ImageProviderType;
  variationIndex?: number;
  totalCount?: number;
  characterSheet?: string;
  directedSceneDescription?: string;
  directedCameraComposition?: string;
  directedVisualMood?: string;
  directedFrameLabel?: string;
  directedTextBindings?: InImageTextBinding[];
  allowPromptExtend?: boolean;
}): CompiledImageGenerationSpec {
  const {
    draft,
    stylesOverride = STYLES,
    layoutsOverride = LAYOUTS,
    variationIndex = 0,
    totalCount = 1,
    characterSheet: directedCharacterSheet,
    directedSceneDescription,
    directedCameraComposition,
    directedVisualMood,
    directedFrameLabel,
    directedTextBindings,
  } = params;
  const activeStyles = stylesOverride.length > 0 ? stylesOverride : STYLES;
  const layout =
    draft.kind === 'pure-image' || !draft.layoutId
      ? undefined
      : layoutsOverride.find((l) => l.id === draft.layoutId);
  const style = draft.styleId ? activeStyles.find((s) => s.id === draft.styleId) : undefined;
  const primaryColor = draft.primaryColorId
    ? COLOR_PALETTES.find((c) => c.id === draft.primaryColorId)
    : undefined;
  const accentColors = (Array.isArray(draft.accentColorIds) ? draft.accentColorIds : [])
    .map((id) => COLOR_PALETTES.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const textMode = normalizeImageTextMode(params.textMode ?? draft.textMode, draft.kind);
  const extracted = extractCopyFromTopic(draft.topic, draft.kind);
  const overlayConfig = buildDefaultOverlayConfig(
    draft,
    extracted,
    layout,
    style,
    primaryColor?.hex
  );
  // Post-hoc Canvas overlay is permanently disabled; text is rendered natively inside the image when textMode === 'ai-title'
  overlayConfig.enabled = false;

  const userCharacterAnchor = sanitizeVisualSceneForImageModel(draft.characterAnchor ?? '');
  const resolvedCharacterSheet = sanitizeVisualSceneForImageModel(
    directedCharacterSheet || userCharacterAnchor
  );
  const cleanVisualSubject = sanitizeVisualSceneForImageModel(
    directedSceneDescription || extracted.visualScene
  );
  const cleanStyleCraft = distillStyleCraftForImageModel(style);
  const cleanLayoutSpatial = distillLayoutSpatialCue(layout);
  const spots = getLayoutPlacementHintForPreset(overlayConfig.preset);
  const defaultStyleHint = buildNativeLetteringCraft(style, primaryColor?.name);
  const hasCustomUserText = Boolean(draft.customImageText?.trim());

  let resolvedTextBindings: InImageTextBinding[] = [];
  if (textMode === 'ai-title') {
    const rawCandidateBindings =
      directedTextBindings && directedTextBindings.length > 0
        ? enforceLargeShortGlyphBudget({
            bindings: directedTextBindings,
            kind: draft.kind,
            hasCustomUserText,
            defaultPlacement: spots.titleSpot,
            defaultStyleHint,
          })
        : [];
    resolvedTextBindings =
      rawCandidateBindings.length > 0
        ? rawCandidateBindings
        : buildFallbackInImageTextBindings({
            draft,
            extracted,
            preset: overlayConfig.preset,
            styleProfile: overlayConfig.styleProfile,
            style,
            primaryColorName: primaryColor?.name,
          });
  }

  const cleanColorCue = primaryColor
    ? `色彩与光线：以${primaryColor.name}为主色调${
        accentColors.length > 0
          ? `，局部点缀${accentColors.map((c) => c.name).join('与')}`
          : ''
      }${directedVisualMood ? `；${sanitizeVisualSceneForImageModel(directedVisualMood)}` : '，色调和谐自然、光影柔和通透'}。`
    : accentColors.length > 0
    ? `色彩与光线：色调随画风自然展开，局部点缀${accentColors.map((c) => c.name).join('与')}${
        directedVisualMood ? `；${sanitizeVisualSceneForImageModel(directedVisualMood)}` : ''
      }。`
    : directedVisualMood
    ? `色彩与光线：${sanitizeVisualSceneForImageModel(directedVisualMood)}。`
    : '色彩与光线：忠实遵循当前画风原生配色与自然柔和光影，层次清晰有呼吸感。';

  let variationLabel: string | undefined;
  let variationClause = '';
  if (totalCount > 1) {
    const angles = SERIES_ANGLES_BY_KIND[draft.kind] ?? SERIES_ANGLES_BY_KIND['social-card'];
    const angle = angles[variationIndex % angles.length];
    const frameTag = directedFrameLabel || angle.label;
    variationLabel = `第 ${variationIndex + 1} 张 · ${frameTag}`;
    variationClause = directedSceneDescription
      ? `镜头与构图（第 ${variationIndex + 1}/${totalCount} 张 · ${frameTag}）：${
          directedCameraComposition
            ? sanitizeVisualSceneForImageModel(directedCameraComposition)
            : angle.cueCn
        }，与同系列其余画面严格保持同一主角外貌、画风笔触与光影一致。`
      : `系列镜头安排（第 ${variationIndex + 1}/${totalCount} 张 · ${frameTag}）：${angle.cueCn}，严格保持同一主角外貌、服饰与美术风格一致。`;
  } else if (directedCameraComposition) {
    variationClause = `镜头与构图：${sanitizeVisualSceneForImageModel(directedCameraComposition)}。`;
  }

  const parts: string[] = [];

  // 1. User's Concrete Subject & Character First — crisp, direct, zero meta-lecture bloat (maximum diffusion attention!)
  if (resolvedCharacterSheet) {
    parts.push(`主角形象：${resolvedCharacterSheet}。`);
  }
  parts.push(`核心画面：${cleanVisualSubject}。`);

  // 2. Camera / Series Continuity + Concise Spatial Composition
  if (variationClause) {
    parts.push(variationClause);
  }
  if (cleanLayoutSpatial) {
    parts.push(`构图布局：${cleanLayoutSpatial}。`);
  }

  // 3. Laser-Focused Style-Matched Text Directive (lettering shares exact brushwork, paper grain & palette ink)
  if (textMode === 'ai-title' && resolvedTextBindings.length > 0) {
    const bindingClauses = resolvedTextBindings.map((b, idx) => {
      const roleLabel = idx === 0 ? '大号主标题' : '大号关键词';
      const hintClause = b.styleHint ? `（${stripPromptMetaPollution(b.styleHint)}）` : '';
      return `${roleLabel}位于${stripPromptMetaPollution(b.placement)}，清晰端正写着 "${b.text}"${hintClause}`;
    });
    parts.push(
      `图内大字与字画融合：仅在指定留白处绘制${bindingClauses.join('；')}。文字必须由画面本身的同一绘画媒介与笔触手绘/制作而成，共享纸面肌理、光照方向与同色系墨色，自然融入画面背景，绝非后期生硬粘贴的电脑系统字体，其余区域不加多余小字。`
    );
  } else {
    parts.push('纯净无文字插画画面。');
  }

  // 4. Distilled Pure Rendering Medium & Lighting (never overrides subject!)
  parts.push(`绘画媒介与笔触质感：${cleanStyleCraft}。`);
  parts.push(cleanColorCue);

  const compiledPrompt = stripPromptMetaPollution(parts.join('\n')).replace(/\n{3,}/g, '\n\n');
  const negativePrompt = mergeNegativePrompts(
    style?.negativePrompt,
    textMode === 'ai-title'
      ? [...AI_TITLE_ANTI_GARBLE_TOKENS, '人物前后不一致', '人物脸部变形', '多余手指']
      : [...NO_TEXT_NEGATIVE_TOKENS, '人物前后不一致', '人物脸部变形', '多余手指', '低质量涂鸦']
  );

  return {
    textMode,
    extracted,
    compiledPrompt,
    negativePrompt,
    overlayConfig,
    inImageTexts: resolvedTextBindings.length > 0 ? resolvedTextBindings : undefined,
    characterSheet: resolvedCharacterSheet || undefined,
    sceneBeat: directedSceneDescription || undefined,
    variationLabel,
    // Always disable upstream prompt_extend so Qwen never re-injects small English labels or captions
    promptExtend: false,
  };
}
