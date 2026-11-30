import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_PROVIDER_PRESETS,
  buildGeminiImageConfig,
  buildProviderRequestSpec,
  createDefaultQuotaRecord,
  createDefaultStoredImageModels,
  extractImageCandidateFromPayload,
  isPrivateOrLoopbackIp,
  mapRatioToDimensions,
  maskApiKey,
  redeemCodeOnQuota,
  refundCredits,
  refundOneCredit,
  reserveCredits,
  reserveOneCredit,
  toAdminImageModel,
  validateProviderEndpointUrl,
  type StoredImageModelRecord,
} from './imageProviders';

test('maskApiKey never exposes raw API keys and masks middle characters', () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey('short'), '****');
  assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-1****cdef');

  const stored: StoredImageModelRecord = {
    id: 'qwen-default',
    label: '通义千问 Qwen',
    provider: 'qwen',
    modelName: 'qwen-image-2.0',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    apiKey: 'sk-secret-key-9988',
    enabled: true,
    isDefault: true,
    supportedRatios: ['3:4', '1:1'],
  };
  const adminView = toAdminImageModel(stored);
  assert.equal(adminView.hasApiKey, true);
  assert.equal(adminView.apiKeyMasked, 'sk-s****9988');
  assert.equal(JSON.stringify(adminView).includes('sk-secret-key-9988'), false);
});

test('validateProviderEndpointUrl enforces HTTPS and blocks loopback/private/SSRF addresses', () => {
  assert.equal(validateProviderEndpointUrl('https://dashscope.aliyuncs.com/api/v1/').ok, true);
  assert.equal(validateProviderEndpointUrl('https://ark.cn-beijing.volces.com/api/v3').ok, true);

  assert.equal(validateProviderEndpointUrl('http://dashscope.aliyuncs.com/api/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://localhost:8080/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://127.0.0.1/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://169.254.169.254/latest').ok, false);
  assert.equal(validateProviderEndpointUrl('https://10.0.0.5/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://192.168.1.10/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://[::1]/v1').ok, false);
  assert.equal(validateProviderEndpointUrl('https://user:pass@api.example.com/v1').ok, false);

  assert.equal(isPrivateOrLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('172.16.5.4'), true);
  assert.equal(isPrivateOrLoopbackIp('8.8.8.8'), false);
});

test('buildProviderRequestSpec builds correct Qwen and Jimeng payloads and extracts images', () => {
  assert.equal(IMAGE_PROVIDER_PRESETS.qwen.defaultModelName, 'qwen-image-2.0');

  const qwenSpec = buildProviderRequestSpec({
    provider: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    apiKey: 'sk-qwen-test',
    modelName: 'qwen-image-2.0',
    prompt: '温暖手绘咖啡馆插画',
    ratio: '3:4',
    negativePrompt: '水印',
    seed: 987654321,
    promptExtend: true,
  });
  assert.equal(
    qwenSpec.endpoint,
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
  );
  assert.equal(qwenSpec.isAsyncTask, false);
  assert.equal((qwenSpec.body.parameters as Record<string, unknown>).seed, 987654321);
  assert.equal((qwenSpec.body.parameters as Record<string, unknown>).prompt_extend, true);
  assert.equal(mapRatioToDimensions('3:4', 'qwen', 'qwen-image-2.0').asterisk, '1140*1472');

  const wanxSpec = buildProviderRequestSpec({
    provider: 'qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    apiKey: 'sk-qwen-test',
    modelName: 'wanx2.1-t2i-turbo',
    prompt: '温暖手绘咖啡馆插画',
    ratio: '4:3',
    seed: 424242,
  });
  assert.equal(wanxSpec.isAsyncTask, true);
  assert.equal(wanxSpec.headers['X-DashScope-Async'], 'enable');
  assert.equal((wanxSpec.body.parameters as Record<string, unknown>).seed, 424242);
  assert.equal(mapRatioToDimensions('4:3', 'qwen', 'wanx2.1-t2i-turbo').asterisk, '1024*768');

  const jimengSpec = buildProviderRequestSpec({
    provider: 'jimeng',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    apiKey: 'ark-test',
    modelName: 'doubao-seedream-3-0-t2i-250415',
    prompt: '温暖手绘咖啡馆插画',
    ratio: '16:9',
    seed: 777777,
  });
  assert.equal(jimengSpec.endpoint, 'https://ark.cn-beijing.volces.com/api/v3/images/generations');
  assert.equal(jimengSpec.body.size, '1280x720');
  assert.equal(jimengSpec.body.seed, 777777);

  assert.equal(
    extractImageCandidateFromPayload({
      output: { choices: [{ message: { content: [{ image: 'https://cdn.example.com/a.png' }] } }] },
    }).url,
    'https://cdn.example.com/a.png'
  );
  assert.equal(
    extractImageCandidateFromPayload({ data: [{ url: 'https://ark.example.com/img.png' }] }).url,
    'https://ark.example.com/img.png'
  );
  assert.equal(
    extractImageCandidateFromPayload({ output: { task_id: 'task_99', task_status: 'PENDING' } })
      .taskId,
    'task_99'
  );
});

test('5-credit per-user quota enforces limit, supports refund on failure, and prevents duplicate code redeem', () => {
  let quota = createDefaultQuotaRecord('username:alice', '2026/11/24 10:00:00');
  assert.equal(quota.totalCredits, 5);
  assert.equal(quota.creditsGift, 5);

  // Spend 5 credits
  for (let i = 0; i < 5; i += 1) {
    const res = reserveOneCredit(quota, 'Qwen');
    assert.equal(res.ok, true);
    if (res.ok) quota = res.nextQuota;
  }
  assert.equal(quota.totalCredits, 0);
  assert.equal(quota.usedCount, 5);

  // 6th attempt fails
  const exhausted = reserveOneCredit(quota, 'Qwen');
  assert.equal(exhausted.ok, false);

  // Refund restores exact 1 credit
  quota = refundOneCredit(quota, 'gift', 'Upstream timeout');
  assert.equal(quota.totalCredits, 1);
  assert.equal(quota.usedCount, 4);

  // Redeem code adds +5 once
  const redeemOk = redeemCodeOnQuota(quota, 'HR-2026-DRAW');
  assert.equal(redeemOk.ok, true);
  if (redeemOk.ok) {
    quota = redeemOk.nextQuota;
    assert.equal(quota.totalCredits, 6);
  }
  const redeemDup = redeemCodeOnQuota(quota, 'hr-2026-draw');
  assert.equal(redeemDup.ok, false);

  // Arbitrary forged HR-XXXX-XXXX codes must be rejected
  const redeemForged = redeemCodeOnQuota(quota, 'HR-0001-0001');
  assert.equal(redeemForged.ok, false);
  const redeemForged2 = redeemCodeOnQuota(quota, 'HR-ABCD-9999');
  assert.equal(redeemForged2.ok, false);
});

test('reserveCredits and refundCredits handle batch counts (2-4) and partial refunds accurately', () => {
  let quota = createDefaultQuotaRecord('username:bob', '2026/11/25 10:00:00');
  assert.equal(quota.totalCredits, 5);

  const res3 = reserveCredits(quota, 3, '通义千问 Qwen');
  assert.equal(res3.ok, true);
  if (res3.ok) {
    assert.equal(res3.sources.length, 3);
    assert.equal(res3.nextQuota.totalCredits, 2);
    assert.equal(res3.nextQuota.usedCount, 3);
    quota = res3.nextQuota;

    // Requesting 3 more when only 2 remain fails cleanly
    const tooMany = reserveCredits(quota, 3, '通义千问 Qwen');
    assert.equal(tooMany.ok, false);

    // Partial refund of 2 failed frames restores totalCredits to 4
    quota = refundCredits(quota, res3.sources.slice(1), '部分失败自动退回');
    assert.equal(quota.totalCredits, 4);
    assert.equal(quota.usedCount, 1);
  }
});

test('Gemini image provider uses official @google/genai models and maps aspect ratios safely', () => {
  assert.equal(IMAGE_PROVIDER_PRESETS.gemini.defaultModelName, 'gemini-3.1-flash-lite-image');
  assert.ok(IMAGE_PROVIDER_PRESETS.gemini.suggestedModels.includes('gemini-nano-banana-2.1'));

  const defaults = createDefaultStoredImageModels();
  const geminiDefault = defaults.find((m) => m.provider === 'gemini');
  assert.ok(geminiDefault);
  assert.equal(geminiDefault?.enabled, false);
  assert.equal(geminiDefault?.isDefault, false);

  const flashCfg = buildGeminiImageConfig('gemini-3.1-flash-lite-image', '3:4');
  assert.deepEqual(flashCfg, { imageConfig: { aspectRatio: '3:4' } });

  const fallbackCfg = buildGeminiImageConfig('gemini-3.1-flash-lite-image', '2:3');
  assert.deepEqual(fallbackCfg, { imageConfig: { aspectRatio: '3:4' } });

  const landscapeFallbackCfg = buildGeminiImageConfig('gemini-3.1-flash-lite-image', '3:2');
  assert.deepEqual(landscapeFallbackCfg, { imageConfig: { aspectRatio: '4:3' } });

  const highResCfg = buildGeminiImageConfig('gemini-nano-banana-2.1', '1:4');
  assert.deepEqual(highResCfg, { imageConfig: { aspectRatio: '1:4', imageSize: '1K' } });
});

