import test from 'node:test';
import assert from 'node:assert/strict';
import { STYLES, LAYOUTS } from '../data/catalog';
import {
  buildImageGenerationSpec,
  buildMultiPromptSeries,
  buildNativeLetteringCraft,
  distillStyleCraftForImageModel,
  extractCopyFromTopic,
  getDefaultOverlayPresetForDraft,
  getDefaultTextModeForKind,
  normalizeImageTextMode,
  resolveGenerationCount,
  resolveStyleTypographyProfile,
  stripPromptMetaPollution,
} from './imagePromptCompiler';
import { buildProviderRequestSpec } from './imageProviders';
import type { CreationDraft } from '../types';

test('getDefaultTextModeForKind defaults to native in-image text for text scenes and no-text for pure visual scenes, normalizing legacy overlay', () => {
  assert.equal(getDefaultTextModeForKind('social-card'), 'ai-title');
  assert.equal(getDefaultTextModeForKind('infographic'), 'ai-title');
  assert.equal(getDefaultTextModeForKind('comic'), 'ai-title');
  assert.equal(getDefaultTextModeForKind('pure-image'), 'no-text');
  assert.equal(getDefaultTextModeForKind('ecommerce'), 'no-text');
  assert.equal(getDefaultTextModeForKind('ip-character'), 'no-text');

  // Legacy 'overlay' seamlessly maps to native in-image 'ai-title'
  assert.equal(normalizeImageTextMode('overlay', 'social-card'), 'ai-title');
  assert.equal(normalizeImageTextMode('no-text', 'social-card'), 'no-text');
  assert.equal(normalizeImageTextMode(undefined, 'ecommerce'), 'no-text');
});

test('extractCopyFromTopic extracts quoted headline, infographic bullets, and comic dialogue cleanly', () => {
  const social = extractCopyFromTopic(
    '请画一张关于「周末独处指南」的温柔水彩卡片，午后窗边喝一杯手冲咖啡配一本旧书',
    'social-card'
  );
  assert.equal(social.headline, '周末独处指南');
  assert.ok(social.subtitle.length > 0);
  assert.ok(!social.visualScene.includes('请画一张'));

  const info = extractCopyFromTopic(
    '高效晨间习惯\n1. 早起喝一杯温水\n2. 拉伸十分钟\n3. 列出三件核心任务\n4. 远离手机半小时',
    'infographic'
  );
  assert.equal(info.headline, '高效晨间习惯');
  assert.equal(info.bullets.length, 4);
  assert.equal(info.bullets[0], '早起喝一杯温水');

  const comic = extractCopyFromTopic(
    '周一早高峰地铁\n小猫：今天真的不想上班\n小狗：坚持到周五就有罐头啦',
    'comic'
  );
  assert.equal(comic.headline, '周一早高峰地铁');
  assert.equal(comic.bubbles.length, 2);
  assert.equal(comic.bubbles[0], '今天真的不想上班');
  assert.equal(comic.bubbles[1], '坚持到周五就有罐头啦');
});

test('stripPromptMetaPollution removes style/layout IDs, hex codes, and bracket metadata', () => {
  const dirty =
    '【版式构图】FA-001 风格（参考气质：某作者），版式 SC-001，主色调 #F4EDE2 与 #171716，温暖手绘水彩。';
  const clean = stripPromptMetaPollution(dirty);
  assert.equal(/FA-001|SC-001|#F4EDE2|#171716|【|参考气质/.test(clean), false, `Leaked meta in: ${clean}`);
  assert.ok(clean.includes('温暖手绘水彩'));
});

test('resolveStyleTypographyProfile adapts font voice, ornaments, and inks to the selected style', () => {
  const guofengStyle = STYLES.find((s) => s.category === 'fe-guofeng');
  const storybookStyle = STYLES.find((s) => s.category === 'fb-storybook');
  const graphicStyle = STYLES.find((s) => s.category === 'fc-graphic');
  const retroStyle = STYLES.find((s) => s.category === 'gs-retro');

  assert.ok(guofengStyle && storybookStyle && graphicStyle && retroStyle);

  const guofengProfile = resolveStyleTypographyProfile(guofengStyle);
  const storybookProfile = resolveStyleTypographyProfile(storybookStyle);
  const graphicProfile = resolveStyleTypographyProfile(graphicStyle);
  const retroProfile = resolveStyleTypographyProfile(retroStyle);

  assert.equal(guofengProfile.ornament, 'seal-dot');
  assert.equal(storybookProfile.ornament, 'quote-mark');
  assert.equal(graphicProfile.ornament, 'index-line');
  assert.equal(retroProfile.ornament, 'double-rule');
  assert.notEqual(guofengProfile.fontFamily, graphicProfile.fontFamily);
  assert.notEqual(storybookProfile.label, graphicProfile.label);

  // Explicit primaryColorHex overrides accentHex
  const tinted = resolveStyleTypographyProfile(storybookStyle, '#2A6F68');
  assert.equal(tinted.accentHex, '#2A6F68');
});

test('getDefaultOverlayPresetForDraft locks placement faithfully to selected layout schematic', () => {
  const splitLayout = LAYOUTS.find((l) => l.schematic === 'split-vertical' || l.schematic === 'split-list');
  const bottomLayout = LAYOUTS.find((l) => l.schematic === 'bottom-text');
  const quoteLayout = LAYOUTS.find((l) => l.schematic === 'quote-card');
  const comicLayout = LAYOUTS.find((l) => l.schematic === 'four-panel');

  if (splitLayout) {
    assert.equal(getDefaultOverlayPresetForDraft('social-card', splitLayout), 'split-left');
  }
  if (bottomLayout) {
    assert.equal(getDefaultOverlayPresetForDraft('social-card', bottomLayout), 'magazine-bottom');
  }
  if (quoteLayout) {
    assert.equal(getDefaultOverlayPresetForDraft('social-card', quoteLayout), 'minimal-center');
  }
  if (comicLayout) {
    assert.equal(getDefaultOverlayPresetForDraft('comic', comicLayout), 'comic-caption');
  }
});

test('resolveGenerationCount and buildMultiPromptSeries support auto and 1-4 coordinated series prompts', () => {
  assert.equal(resolveGenerationCount(undefined), 1);
  assert.equal(resolveGenerationCount('auto'), 1);
  assert.equal(resolveGenerationCount(3), 3);
  assert.equal(resolveGenerationCount(4), 4);

  const draft: CreationDraft = {
    kind: 'social-card',
    topic: '周末独处指南，窗边一杯手冲咖啡与阳光下的橘猫',
    layoutId: 'SC-001',
    styleId: 'FA-001',
    primaryColorId: '',
    accentColorIds: [],
    ratio: '3:4',
    batchCount: 3,
  };

  const single = buildMultiPromptSeries(draft, 'cn_natural', 1);
  assert.equal(single.length, 1);

  const series = buildMultiPromptSeries(draft, 'cn_natural', 3);
  assert.equal(series.length, 3);
  assert.ok(series[0].label.includes('第 1 张'));
  assert.ok(series[2].label.includes('第 3 张'));
  assert.notEqual(series[0].text, series[1].text);

  const mjSeries = buildMultiPromptSeries(draft, 'en_mj', 2);
  assert.equal(mjSeries.length, 2);
  assert.ok(mjSeries[0].text.includes('--ar 3:4'));
  assert.ok(mjSeries[1].text.includes('Series frame 2/2'));
});

test('buildImageGenerationSpec produces clean metadata-free prompts across overlay, ai-title, and no-text modes', () => {
  const baseDraft: CreationDraft = {
    kind: 'social-card',
    topic: '周末独处指南，窗边一杯手冲咖啡与阳光下的橘猫',
    layoutId: 'SC-001',
    styleId: 'FA-001',
    primaryColorId: 'C-10',
    accentColorIds: ['C-04'],
    ratio: '3:4',
  };

  // 1. Native in-image text mode with user customImageText (and legacy 'overlay' normalized to 'ai-title')
  const nativeCustomSpec = buildImageGenerationSpec({
    draft: {
      ...baseDraft,
      customImageText: '周末独处指南 | 慢下来喝杯热拿铁',
    },
    textMode: 'overlay',
    provider: 'qwen',
    variationIndex: 1,
    totalCount: 3,
  });
  assert.equal(nativeCustomSpec.textMode, 'ai-title');
  assert.equal(nativeCustomSpec.promptExtend, false);
  assert.equal(nativeCustomSpec.overlayConfig.enabled, false);
  assert.ok(nativeCustomSpec.inImageTexts && nativeCustomSpec.inImageTexts.length === 2);
  assert.equal(nativeCustomSpec.inImageTexts[0].text, '周末独处指南');
  assert.equal(nativeCustomSpec.inImageTexts[1].text, '慢下来喝杯热拿铁');
  assert.ok(nativeCustomSpec.variationLabel?.includes('第 2 张'));
  assert.ok(nativeCustomSpec.compiledPrompt.includes('"周末独处指南"'));
  assert.ok(nativeCustomSpec.compiledPrompt.includes('"慢下来喝杯热拿铁"'));
  assert.ok(nativeCustomSpec.compiledPrompt.includes('图内大字与字画融合：'));
  assert.equal(/FA-001|SC-001|#[0-9A-Fa-f]{6}/.test(nativeCustomSpec.compiledPrompt), false);
  assert.ok(nativeCustomSpec.negativePrompt.includes('错别字'));
  assert.ok(nativeCustomSpec.negativePrompt.includes('小号文字'));
  assert.ok(nativeCustomSpec.negativePrompt.includes('生硬电脑系统字体'));
  assert.ok(nativeCustomSpec.negativePrompt.includes('人物前后不一致'));

  // 2. Native in-image text mode with Visual Director scene enforces strict 1-headline budget when customImageText is empty
  const directedTextSpec = buildImageGenerationSpec({
    draft: {
      ...baseDraft,
      kind: 'comic',
      layoutId: 'CM-001',
    },
    textMode: 'ai-title',
    provider: 'qwen',
    characterSheet: '齐肩黑短发年轻女孩，圆框金属眼镜，米色风衣配暗红围巾',
    directedSceneDescription: '女孩站在雨后拉面店门口推开木门，回头微笑，上方留出干净标题留白区',
    directedTextBindings: [
      {
        text: '周五雨夜拉面',
        placement: '画面顶部居左留白区',
        styleHint: '大号粗壮炭黑手绘汉字',
      },
      {
        text: '1. 这是一句不应该被画进图里的长旁白',
        placement: '女孩右侧手绘对白气泡内',
        styleHint: '小号漫画对话字',
      },
    ],
  });
  assert.equal(directedTextSpec.textMode, 'ai-title');
  assert.equal(directedTextSpec.promptExtend, false);
  assert.equal(directedTextSpec.overlayConfig.enabled, false);
  assert.equal(directedTextSpec.inImageTexts?.length, 1);
  assert.equal(directedTextSpec.inImageTexts?.[0]?.text, '周五雨夜拉面');
  assert.ok(
    directedTextSpec.compiledPrompt.includes(
      '大号主标题位于画面顶部居左留白区，清晰端正写着 "周五雨夜拉面"'
    )
  );
  assert.equal(directedTextSpec.compiledPrompt.includes('不应该被画进图里'), false);
  assert.equal(/FA-001|CM-001|#[0-9A-Fa-f]{6}/.test(directedTextSpec.compiledPrompt), false);

  // 3. No-text mode with Visual Director scene beat + locked character sheet
  const directedSpec = buildImageGenerationSpec({
    draft: {
      ...baseDraft,
      kind: 'comic',
      layoutId: 'CM-001',
      characterAnchor: '齐肩黑短发女孩，圆框眼镜，米色风衣配红围巾',
    },
    textMode: 'no-text',
    provider: 'qwen',
    characterSheet: '齐肩黑短发年轻女孩，圆框金属眼镜，米色长款风衣配暗红毛线围巾，背棕色帆布包',
    directedSceneDescription: '女孩站在雨后咖啡馆玻璃窗前，双手捧着热拿铁低头微笑，一只橘猫趴在窗台木架上伸懒腰',
    directedCameraComposition: '中近景平视构图，左侧主体人物与窗台橘猫形成视线呼应',
    directedVisualMood: '雨后柔和暖阳透过水珠玻璃洒下温润侧光',
    directedFrameLabel: '窗边初遇',
  });
  assert.equal(directedSpec.textMode, 'no-text');
  assert.equal(directedSpec.promptExtend, false);
  assert.equal(directedSpec.overlayConfig.enabled, false);
  assert.equal(directedSpec.inImageTexts, undefined);
  assert.ok(directedSpec.compiledPrompt.startsWith('主角形象：'));
  assert.ok(directedSpec.compiledPrompt.includes('圆框金属眼镜'));
  assert.ok(directedSpec.compiledPrompt.includes('双手捧着热拿铁低头微笑'));
  assert.ok(directedSpec.compiledPrompt.includes('雨后柔和暖阳'));
  assert.ok(directedSpec.compiledPrompt.includes('纯净无文字插画画面。'));
  assert.equal(directedSpec.compiledPrompt.includes('严禁出现任何汉字'), false);
  assert.ok(directedSpec.negativePrompt.includes('汉字'));
  assert.ok(directedSpec.negativePrompt.includes('人物前后不一致'));
  assert.ok(directedSpec.negativePrompt.includes('人物脸部变形'));
  assert.equal(/FA-001|CM-001|#[0-9A-Fa-f]{6}/.test(directedSpec.compiledPrompt), false);

  // 4. Verify Qwen DashScope request spec forwards prompt_extend, seed, and negative_prompt
  const qwenReq = buildProviderRequestSpec({
    provider: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    apiKey: 'sk-test-123',
    modelName: 'qwen-image-2.0',
    prompt: directedTextSpec.compiledPrompt,
    ratio: '3:4',
    negativePrompt: directedTextSpec.negativePrompt,
    seed: 12345678,
    promptExtend: directedTextSpec.promptExtend,
  });
  const params = qwenReq.body.parameters as Record<string, unknown>;
  assert.equal(params.prompt_extend, false);
  assert.equal(params.watermark, false);
  assert.equal(params.seed, 12345678);
  assert.equal(params.negative_prompt, directedTextSpec.negativePrompt);
});

test('forensic regression: IP layout template fields and 1.2.3.4. numbered lists NEVER leak into Qwen prompts', () => {
  const ipLayout = LAYOUTS.find((l) => l.id === 'IP-001' || l.schematic === 'character-sheet');
  assert.ok(ipLayout, 'Expected IP character-sheet layout in catalog');

  const realWorldFailingDraft: CreationDraft = {
    kind: 'ip-character',
    topic:
      '打工人周末计划：1.周五夜里列满健身看书清单；2.周六早起被猫按在被窝里；3.下午三点终于喝上第一口冰美式；4.傍晚决定把清单顺延到下周并快乐吃火锅',
    layoutId: ipLayout.id,
    styleId: 'FA-014',
    primaryColorId: '',
    accentColorIds: [],
    ratio: '3:4',
    textMode: 'ai-title',
  };

  const spec = buildImageGenerationSpec({
    draft: realWorldFailingDraft,
    textMode: 'ai-title',
    provider: 'qwen',
  });

  // Zero leaked template field names from IP-001 promptStructureCn
  const forbiddenLeaks = [
    '核心目的',
    '卡片内容',
    'IP名称',
    '一句话定位',
    '调性标签',
    '目标受众',
    '中/英',
    '{这里是主题描述}',
    '1.',
    '2.',
    '3.',
    '4.',
  ];
  for (const leak of forbiddenLeaks) {
    assert.equal(
      spec.compiledPrompt.includes(leak),
      false,
      `Detected garble-causing leak "${leak}" in compiledPrompt:\n${spec.compiledPrompt}`
    );
  }

  // Numbered steps are converted into pure visual scene beats
  assert.ok(spec.compiledPrompt.includes('第一幕画面描绘'));
  assert.ok(spec.compiledPrompt.includes('第四幕画面描绘'));

  // Strictly 1 crisp large Chinese headline <= 8 chars
  assert.equal(spec.inImageTexts?.length, 1);
  assert.equal(spec.inImageTexts?.[0]?.text, '打工人周末计划');
  assert.ok((spec.inImageTexts?.[0]?.text.length ?? 0) <= 8);
  assert.equal(spec.promptExtend, false);
});

test('subject-fidelity regression: FE-001 and GS-studio-ghibli never leak hardcoded example scenes, abstract essays, or duplicate Skill blocks into compiledPrompt', () => {
  const feStyle = STYLES.find((s) => s.id === 'FE-001');
  const gsStyle = STYLES.find((s) => s.id === 'GS-studio-ghibli');
  assert.ok(feStyle && gsStyle);

  const feDistilled = distillStyleCraftForImageModel(feStyle);
  const gsDistilled = distillStyleCraftForImageModel(gsStyle);

  for (const text of [feDistilled, gsDistilled]) {
    assert.equal(text.includes('参考场景构图逻辑'), false, `Leaked example scene in: ${text}`);
    assert.equal(text.includes('A lush green hillside'), false, `Leaked EN example scene in: ${text}`);
    assert.equal(text.includes('人物轮廓优先于细节堆砌'), false, `Leaked meta-essay in: ${text}`);
    assert.equal(text.includes('切忌退化为'), false, `Leaked generic boilerplate in: ${text}`);
    assert.equal(text.includes('人与自然'), false, `Leaked motif hijack in: ${text}`);
    assert.equal(text.includes('植物动物'), false, `Leaked motif hijack in: ${text}`);
  }

  const cyberDraft: CreationDraft = {
    kind: 'pure-image',
    topic: '深夜程序员在玻璃工位里调试一台发出蓝光的机械臂，桌上摆着半杯冷掉的美式咖啡',
    layoutId: '',
    styleId: 'GS-studio-ghibli',
    primaryColorId: '',
    accentColorIds: [],
    ratio: '16:9',
  };

  const spec = buildImageGenerationSpec({
    draft: cyberDraft,
    textMode: 'no-text',
    provider: 'qwen',
  });

  // User's concrete subject must lead at position 0
  assert.ok(spec.compiledPrompt.startsWith('核心画面：深夜程序员在玻璃工位里调试一台发出蓝光的机械臂'));
  // Zero example-scene or Pink-Elephant bloat in positive prompt
  assert.equal(spec.compiledPrompt.includes('参考场景构图逻辑'), false);
  assert.equal(spec.compiledPrompt.includes('hillside'), false);
  assert.equal(spec.compiledPrompt.includes('画风 Skill 规范'), false);
  assert.ok(spec.compiledPrompt.includes('纯净无文字插画画面。'));
  assert.ok(spec.negativePrompt.includes('汉字'));
});

test('typography harmony: buildNativeLetteringCraft matches art medium and overrides generic bold-font director hints', () => {
  const guofengStyle = STYLES.find((s) => s.category === 'fe-guofeng');
  const clayStyle = STYLES.find((s) => s.category === 'ff-tactile3d');
  const watercolorStyle = STYLES.find((s) => s.id === 'FB-001');
  assert.ok(guofengStyle && clayStyle && watercolorStyle);

  assert.ok(buildNativeLetteringCraft(guofengStyle).includes('毛笔') || buildNativeLetteringCraft(guofengStyle).includes('雕版'));
  assert.ok(buildNativeLetteringCraft(clayStyle).includes('立体捏塑'));
  assert.ok(buildNativeLetteringCraft(watercolorStyle).includes('水彩'));

  // Generic director styleHint should be replaced by our style-matched medium craft
  const spec = buildImageGenerationSpec({
    draft: {
      kind: 'social-card',
      topic: '秋日午后在院子里煮桂花茶',
      layoutId: 'SC-001',
      styleId: 'FB-001',
      primaryColorId: '',
      accentColorIds: [],
      ratio: '3:4',
    },
    textMode: 'ai-title',
    directedTextBindings: [
      {
        text: '秋日桂花茶',
        placement: '画面上方留白处',
        styleHint: '大号粗壮清晰独立汉字、无色块遮罩',
      },
    ],
  });

  assert.ok(spec.inImageTexts?.[0]?.styleHint?.includes('水彩'));
  assert.ok(spec.compiledPrompt.includes('同一绘画媒介'));
  assert.ok(spec.negativePrompt.includes('生硬电脑系统字体'));
});




