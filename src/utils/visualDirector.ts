import {
  buildNativeLetteringCraft,
  distillStyleCraftForImageModel,
  getPureSpatialGeometryForLayout,
  sanitizeVisualSceneForImageModel,
} from './imagePromptCompiler.ts';
import type {
  CreationDraft,
  InImageTextBinding,
  LayoutItem,
  PurposeOption,
  StyleItem,
} from '../types';

export interface DirectedFrameBeat {
  label: string;
  sceneDescription: string;
  cameraAndComposition: string;
  inImageTexts: InImageTextBinding[];
}

export interface VisualDirectorPlan {
  characterSheet: string;
  visualMood: string;
  frames: DirectedFrameBeat[];
}

/**
 * Safely maps a DashScope image API base URL to its OpenAI-compatible text chat completions endpoint
 * so the already-configured DashScope API key can power the Visual Director (qwen-plus) with zero extra setup.
 */
export function deriveDashScopeChatEndpoint(imageBaseUrl?: string): string | null {
  const clean = (imageBaseUrl ?? '').trim().replace(/\/+$/, '');
  if (!clean) return 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    if (host === 'dashscope.aliyuncs.com') {
      return 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
    }
    if (host === 'dashscope-intl.aliyuncs.com') {
      return 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions';
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Generates a positive 32-bit seed shared across frames in a batch to strengthen
 * visual aesthetic and character consistency.
 */
export function generateBatchSeed(): number {
  return Math.floor(100_000 + Math.random() * 2_000_000_000);
}

function getSceneTextRuleForDirector(kind: PurposeOption['id']): string {
  switch (kind) {
    case 'infographic':
      return '信息图防乱码大字铁律：每张严格只输出 1 个大号中文主标题（2~8字，绝不带标点、数字或英文）+ 最多 3 个超短粗体中文关键词（每个严格 2~4 字），绝不写长句或小号正文。';
    case 'comic':
      return '漫画防乱码大字铁律：每张严格只输出 1 个大号中文主标题（2~8字，置于画面顶部干净留白带），绝不在分镜格内画长句旁白、编号清单（1.2.3.4.）或小号对白文字，所有四格剧情完全通过夸张的人物表情、肢体动作与具体道具呈现。';
    default:
      return '防乱码大字铁律：每张严格只输出 1 个大号清晰醒目的中文主标题（2~8字，不带标点、数字编号或英文字母），落在版式大片干净留白处；绝不添加副标题、小号说明或装饰标签。';
  }
}

/**
 * Builds the system + user instruction for the AI Visual Director that converts abstract user copy
 * into concrete, drawable visual descriptions + a locked Character Design Bible + strict large-short-glyph bindings.
 */
export function buildVisualDirectorMessages(params: {
  draft: CreationDraft;
  purpose: PurposeOption;
  layout?: LayoutItem;
  style?: StyleItem;
  count: number;
  includeInImageText?: boolean;
  reserveWhitespaceHint?: string;
}): { system: string; user: string } {
  const {
    draft,
    purpose,
    layout,
    style,
    count,
    includeInImageText = false,
    reserveWhitespaceHint,
  } = params;
  const safeCount = Math.max(1, Math.min(4, Math.round(count)));
  const userAnchor = draft.characterAnchor?.trim() ?? '';
  const customImageText = draft.customImageText?.trim() ?? '';
  const pureSpatialGeometry = getPureSpatialGeometryForLayout(layout);

  const nativeLetteringCraft = buildNativeLetteringCraft(style);

  const textDiscipline = includeInImageText
    ? [
        '4. 图内大字防乱码与字画一体绑定（inImageTexts）：生图模型对大号简短汉字准确率极高，但若只写“粗体字”会导致文字像后期 P 上去的生硬电脑字！',
        `   - ${getSceneTextRuleForDirector(purpose.id)}`,
        '   - 若用户明确提供了「指定图内文字」，必须原字照用（最多3组，每组≤10字）；若留空则严格遵循上方字数铁律，只提炼最核心的 2~8 字大号中文主标题。',
        `   - 每条文字的 placement 必须落在画面大片干净留白处；styleHint 必须严格贴合当前画风媒介材质（参考：${nativeLetteringCraft}），严禁写生硬的“粗体黑字”或电脑系统字体。`,
        '   - 严禁在 sceneDescription 中写入 1./2./3./4. 编号列表、小号图注、英文字符、括号字段或“写着某某小字”的指令——所有剧情与信息必须翻译为纯视觉画面元素！',
      ].join('\n')
    : '4. 纯图无文字纪律：本次为纯图无文字模式，严禁在画面中设计任何文字、标语、招牌、字幕或对话框文字，inImageTexts 必须输出空数组 []，且 sceneDescription 中严禁出现编号列表（1.2.3.）或引号文字。';

  const system = [
    '你是资深绘本与商业插画「视觉导演（Visual Director）」。',
    '你的首要任务是 100% 忠实还原用户在「想画什么」中描述的每一个主体、动作、物品、地点、数量与空间关系，将其精准翻译为文生图模型可直接准确绘制的具象画面脚本，同时彻底避免人物走样与文字乱码。',
    '核心工作纪律：',
    '0. 最高忠实度铁律（严禁跑题）：用户提到的每一个核心主体、人物身份、关键物品、具体动作、地点场景必须全部准确出现在 sceneDescription 中，不得擅自替换、省略或改成毫不相干的场景！选定的画风只决定“笔触与材质”，绝对禁止把画风名称或简介里的默认意象（如森林、动物、花草、怪兽）强行塞进与用户主题无关的画面里！',
    '1. 纯视觉具象转译：严禁照抄编号清单（如 1. 2. 3. 4.）或抽象口号！将用户的每一层意思忠实落地为肉眼可见的具体动作、微表情、手部互动、道具摆放与环境光线。',
    '2. 强制人物/主体一致性（characterSheet）：如果画面涉及人物、动物或 IP 角色，给出一份精确锁定的「统一角色视觉设定卡」（性别/年龄/物种、发型发色、神态、服饰款式与颜色、随身道具）；若用户已填写「主角形象锁定」，必须100%忠实保留，严禁擅自改动；如果是静物/产品/风景，则锁定该静物/产品的材质、外形与关键特征。',
    '3. 分镜连贯性：当输出多张（2~4张）时，每一张（frames）围绕用户文案递进展开，且严格保持同一主角外观、环境光线与美术风格一致。',
    textDiscipline,
    '5. 严禁出现任何系统编号（如 FA-001/SC-001）、十六进制色码（#FFFFFF）、版式内部字段名（如核心目的/IP名称/一句话定位/调性标签/目标受众）或画家真实人名。',
    '6. 严格只输出合法 JSON，不要输出任何解释或多余文字，JSON 结构如下：',
    '{"characterSheet":"40-80字锁定主角或核心主体的精确视觉外观描述","visualMood":"15-35字整体光线与氛围","frames":[{"label":"4-8字分镜标题","sceneDescription":"70-140字严格忠实于用户主题的极度具象纯视觉画面描写（主体动作+关键物品+场景环境+情绪，不写1.2.3.编号或小号字幕）","cameraAndComposition":"20-45字景别、机位角度与空间构图","inImageTexts":[{"text":"2-8字极简大号中文主标题","placement":"画面大片干净留白处","styleHint":"与当前画风同媒介同色系的手绘或材质标题字描述"}]}]}',
  ].join('\n');

  const distilledStyleMedium = distillStyleCraftForImageModel(style);

  const userParts = [
    `【用户想画的内容（最高优先级！必须 100% 忠实还原其中的每一个主体、动作、物品与地点，严禁跑题或擅自改换场景）】\n${draft.topic.trim()}`,
    userAnchor
      ? `【用户指定的主角/主体锁定设定（必须严格遵守，不得改动）】\n${userAnchor}`
      : '【主角/主体锁定】：用户未单独填写，请严格依据上方「用户想画的内容」锁定主角或核心主体的外观细节，不可凭空编造无关生物。',
    includeInImageText
      ? customImageText
        ? `【用户指定的图内固定文字（必须原字精确落位在图内大号清晰呈现，不要擅自改写）】\n${customImageText}`
        : '【图内固定文字】：用户未手动指定，请严格遵循防乱码大字铁律，仅提炼 1 个 2~8 字大号中文主标题（信息图可附 2~3 个 2~4 字超短关键词），严禁生成长句小字。'
      : '【图内文字模式】：纯图无文字（inImageTexts 保持为空数组 []）。',
    `【应用场景】：${purpose.label}（画幅 ${draft.ratio}）`,
    pureSpatialGeometry
      ? `【选定版式纯空间构图几何（仅参考空间排布，切勿改变用户想画的主体内容，切勿绘制字段标签）】：${pureSpatialGeometry}`
      : '【版式空间结构】：自由舒展构图，主次分明。',
    `【目标绘画媒介与笔触（仅用于画面笔触与质感风格，绝不可替换或干扰用户想画的内容）】：${distilledStyleMedium}`,
    reserveWhitespaceHint ? `【空间构图提示】：${reserveWhitespaceHint}` : '',
    `【需要输出的分镜张数】：严格输出 ${safeCount} 个 frame（frames 数组长度必须恰好等于 ${safeCount}）。`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { system, user: userParts };
}

function cleanTextField(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val
    .replace(/\b(?:FA|FB|FC|FD|FE|FF|FG|FH|FI|GS|SC|IF|CM|IP|EC|L)-[A-Za-z0-9_-]+\b/gi, '')
    .replace(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseInImageTexts(rawList: unknown): InImageTextBinding[] {
  if (!Array.isArray(rawList)) return [];
  const results: InImageTextBinding[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const text = cleanTextField(obj.text, 12)
      .replace(/[“”"「」『』《》]/g, '')
      .replace(/^(?:[0-9]{1,2}[.、)）]|[①②③④⑤⑥])\s*/g, '')
      .trim();
    if (!text) continue;
    const placement = cleanTextField(obj.placement, 40) || '画面顶部干净留白处';
    const styleHint = cleanTextField(obj.styleHint, 40) || undefined;
    results.push({ text, placement, styleHint });
    if (results.length >= 4) break;
  }
  return results;
}

/**
 * Safely parses JSON returned by the Visual Director LLM (tolerant of markdown fences).
 */
export function parseVisualDirectorResponse(
  rawText: string,
  expectedCount: number
): VisualDirectorPlan | null {
  if (!rawText || typeof rawText !== 'string') return null;

  let jsonCandidate = rawText.trim();
  const fenceMatch = jsonCandidate.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    jsonCandidate = fenceMatch[1].trim();
  }
  const firstBrace = jsonCandidate.indexOf('{');
  const lastBrace = jsonCandidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    jsonCandidate = jsonCandidate.slice(firstBrace, lastBrace + 1);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonCandidate) as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawFrames = Array.isArray(parsed.frames) ? parsed.frames : [];
  const frames: DirectedFrameBeat[] = [];
  for (let i = 0; i < rawFrames.length; i += 1) {
    const item = rawFrames[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const sceneDescription = sanitizeVisualSceneForImageModel(
      cleanTextField(item.sceneDescription, 280)
    );
    if (!sceneDescription) continue;
    frames.push({
      label: cleanTextField(item.label, 18) || `分镜 ${i + 1}`,
      sceneDescription,
      cameraAndComposition: sanitizeVisualSceneForImageModel(
        cleanTextField(item.cameraAndComposition, 120)
      ),
      inImageTexts: parseInImageTexts(item.inImageTexts),
    });
  }

  if (frames.length === 0) return null;

  const safeCount = Math.max(1, Math.min(4, Math.round(expectedCount)));
  while (frames.length < safeCount) {
    const last = frames[frames.length - 1];
    frames.push({
      label: `延展镜头 ${frames.length + 1}`,
      sceneDescription: last.sceneDescription,
      cameraAndComposition: last.cameraAndComposition,
      inImageTexts: last.inImageTexts.map((t) => ({ ...t })),
    });
  }

  return {
    characterSheet: sanitizeVisualSceneForImageModel(cleanTextField(parsed.characterSheet, 180)),
    visualMood: sanitizeVisualSceneForImageModel(cleanTextField(parsed.visualMood, 100)),
    frames: frames.slice(0, safeCount),
  };
}
