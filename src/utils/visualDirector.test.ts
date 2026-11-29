import test from 'node:test';
import assert from 'node:assert/strict';
import { LAYOUTS, PURPOSES, STYLES } from '../data/catalog';
import {
  buildVisualDirectorMessages,
  deriveDashScopeChatEndpoint,
  generateBatchSeed,
  parseVisualDirectorResponse,
} from './visualDirector';
import type { CreationDraft } from '../types';

test('deriveDashScopeChatEndpoint resolves CN and Intl DashScope endpoints and rejects unrelated hosts', () => {
  assert.equal(
    deriveDashScopeChatEndpoint('https://dashscope.aliyuncs.com/api/v1'),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  );
  assert.equal(
    deriveDashScopeChatEndpoint('https://dashscope-intl.aliyuncs.com/api/v1/'),
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions'
  );
  assert.equal(
    deriveDashScopeChatEndpoint(''),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  );
  assert.equal(deriveDashScopeChatEndpoint('https://ark.cn-beijing.volces.com/api/v3'), null);
  assert.equal(deriveDashScopeChatEndpoint('not-a-url'), null);
});

test('generateBatchSeed produces positive 32-bit integers', () => {
  for (let i = 0; i < 20; i += 1) {
    const seed = generateBatchSeed();
    assert.equal(Number.isInteger(seed), true);
    assert.ok(seed >= 100_000 && seed <= 2_147_483_647);
  }
});

test('buildVisualDirectorMessages incorporates user topic, characterAnchor, customImageText, layout, style, and exact frame count', () => {
  const draft: CreationDraft = {
    kind: 'comic',
    topic: '周五下班后去巷口吃一碗热腾腾的拉面，治愈一周的疲惫',
    characterAnchor: '齐肩黑短发年轻女孩，圆框眼镜，芥末黄针织开衫',
    customImageText: '周五雨夜拉面 | 终于等到这一口',
    layoutId: 'CM-001',
    styleId: 'FA-001',
    primaryColorId: '',
    accentColorIds: [],
    ratio: '3:4',
  };
  const purpose = PURPOSES.find((p) => p.id === 'comic')!;
  const layout = LAYOUTS.find((l) => l.id === 'CM-001');
  const style = STYLES.find((s) => s.id === 'FA-001');

  const msg = buildVisualDirectorMessages({
    draft,
    purpose,
    layout,
    style,
    count: 3,
    includeInImageText: true,
    reserveWhitespaceHint: '文字直接绘入漫画气泡与标题区',
  });

  assert.ok(msg.system.includes('视觉导演'));
  assert.ok(msg.system.includes('characterSheet'));
  assert.ok(msg.system.includes('inImageTexts'));
  assert.ok(msg.user.includes('周五下班后去巷口吃一碗热腾腾的拉面'));
  assert.ok(msg.user.includes('芥末黄针织开衫'));
  assert.ok(msg.user.includes('周五雨夜拉面 | 终于等到这一口'));
  assert.ok(msg.user.includes('严格输出 3 个 frame'));

  const noTextMsg = buildVisualDirectorMessages({
    draft,
    purpose,
    layout,
    style,
    count: 1,
    includeInImageText: false,
  });
  assert.ok(noTextMsg.system.includes('纯图无文字纪律'));
});

test('parseVisualDirectorResponse parses fenced JSON with inImageTexts, strips ID/hex leakage, and normalizes frame count', () => {
  const fenced = [
    '```json',
    JSON.stringify({
      characterSheet: 'FA-001 齐肩黑短发女孩，圆框眼镜，#F4EDE2 米色风衣配红围巾',
      visualMood: '傍晚暖黄色路灯下的细雨氛围',
      frames: [
        {
          label: '拉面店门口',
          sceneDescription: 'SC-001 女孩撑透明伞推开木门，暖光与蒸汽扑面而来',
          cameraAndComposition: '中景微俯拍，门口暖光居中聚焦',
          inImageTexts: [
            {
              text: '“周五雨夜拉面”',
              placement: '画面顶部留白居中',
              styleHint: 'FA-001 炭黑手绘笔触字迹',
            },
          ],
        },
        {
          label: '热汤入口',
          sceneDescription: '女孩坐在吧台前用筷子挑起冒热气的拉面，眼镜微微起雾，满足地闭眼微笑',
          cameraAndComposition: '近景平视，前景拉面碗与人物神态清晰呈现',
          inImageTexts: [
            {
              text: '终于等到这一口',
              placement: '女孩右侧手绘对白气泡中',
              styleHint: '圆润手写漫画墨线字',
            },
          ],
        },
      ],
    }),
    '```',
  ].join('\n');

  const plan2 = parseVisualDirectorResponse(fenced, 2);
  assert.ok(plan2);
  assert.equal(plan2.frames.length, 2);
  assert.equal(
    /FA-001|SC-001|#F4EDE2/.test(
      plan2.characterSheet +
        plan2.frames[0].sceneDescription +
        (plan2.frames[0].inImageTexts[0]?.styleHint ?? '')
    ),
    false
  );
  assert.ok(plan2.characterSheet.includes('圆框眼镜'));
  assert.equal(plan2.frames[0].inImageTexts[0]?.text, '周五雨夜拉面');
  assert.equal(plan2.frames[1].inImageTexts[0]?.placement, '女孩右侧手绘对白气泡中');

  // Requesting 3 frames pads cleanly without crashing
  const plan3 = parseVisualDirectorResponse(fenced, 3);
  assert.ok(plan3);
  assert.equal(plan3.frames.length, 3);

  // Invalid payloads return null safely
  assert.equal(parseVisualDirectorResponse('not json at all', 1), null);
  assert.equal(parseVisualDirectorResponse('{"characterSheet":"x","frames":[]}', 1), null);
});

test('buildVisualDirectorMessages never leaks IP layout template fields and parseVisualDirectorResponse sanitizes numbered scene descriptions', () => {
  const ipPurpose = PURPOSES.find((p) => p.id === 'ip-character')!;
  const ipLayout = LAYOUTS.find((l) => l.id === 'IP-001' || l.schematic === 'character-sheet')!;
  const msg = buildVisualDirectorMessages({
    draft: {
      kind: 'ip-character',
      topic: '打工人周末计划：1.周五列清单；2.周六撸猫；3.喝冰美式；4.吃火锅',
      layoutId: ipLayout.id,
      styleId: 'FA-001',
      primaryColorId: '',
      accentColorIds: [],
      ratio: '3:4',
    },
    purpose: ipPurpose,
    layout: ipLayout,
    count: 1,
    includeInImageText: true,
  });

  // Raw template fields from IP-001 must NOT appear in the Visual Director user prompt
  assert.equal(msg.user.includes('核心目的'), false);
  assert.equal(msg.user.includes('IP名称（中/英）'), false);
  assert.equal(msg.user.includes('一句话定位'), false);
  assert.equal(msg.user.includes('目标受众画像'), false);
  assert.ok(msg.user.includes('选定版式纯空间构图几何'));
  assert.ok(msg.user.includes('角色多角度展示构图'));

  const dirtyDirectorOutput = JSON.stringify({
    characterSheet: '短发女孩穿米色卫衣',
    visualMood: '柔和午后窗光',
    frames: [
      {
        label: '周末日常',
        sceneDescription: '1. 女孩坐在桌前写计划 2. 橘猫按在被窝里',
        cameraAndComposition: '四格构图',
        inImageTexts: [
          { text: '1. 打工人周末计划', placement: '画面顶部留白居中', styleHint: '大号清晰汉字' },
        ],
      },
    ],
  });

  const plan = parseVisualDirectorResponse(dirtyDirectorOutput, 1);
  assert.ok(plan);
  assert.equal(plan.frames[0].sceneDescription.includes('1.'), false);
  assert.equal(plan.frames[0].sceneDescription.includes('2.'), false);
  assert.ok(plan.frames[0].sceneDescription.includes('第一幕画面描绘'));
  assert.equal(plan.frames[0].inImageTexts[0]?.text, '打工人周末计划');
});

test('buildVisualDirectorMessages enforces Rule 0 strict subject fidelity and strips GS hardcoded example scenes from style context', () => {
  const gsStyle = STYLES.find((s) => s.id === 'GS-studio-ghibli')!;
  const purePurpose = PURPOSES.find((p) => p.id === 'pure-image')!;
  const msg = buildVisualDirectorMessages({
    draft: {
      kind: 'pure-image',
      topic: '深夜地铁车厢里，穿灰色连帽衫的男生戴着降噪耳机看手机，车窗倒映城市霓虹',
      layoutId: '',
      styleId: 'GS-studio-ghibli',
      primaryColorId: '',
      accentColorIds: [],
      ratio: '3:4',
    },
    purpose: purePurpose,
    style: gsStyle,
    count: 1,
    includeInImageText: false,
  });

  assert.ok(msg.system.includes('最高忠实度铁律'));
  assert.ok(msg.user.includes('深夜地铁车厢里'));
  assert.equal(msg.user.includes('参考场景构图逻辑'), false);
  assert.equal(msg.user.includes('A lush green hillside'), false);
  assert.equal(msg.user.includes('人物轮廓优先于细节堆砌'), false);
});


