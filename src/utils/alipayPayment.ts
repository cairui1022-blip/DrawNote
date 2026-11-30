import crypto from 'crypto';
import type {
  AlipayMode,
  CreditPlan,
  PaymentOrderRecord,
  ServerUserQuota,
} from '../types.ts';

export const ALIPAY_LIVE_GATEWAY = 'https://openapi.alipay.com/gateway.do';
export const ALIPAY_SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';

const ALLOWED_ALIPAY_GATEWAY_HOSTS = new Set([
  'openapi.alipay.com',
  'openapi-sandbox.dl.alipaydev.com',
  'openapi.alipaydev.com',
]);

/**
 * Authoritative server-side credit packages (1 积分 = 1 次站内高清生图额度，永不过期).
 * Client NEVER submits price or credit count — only planId.
 */
export const CREDIT_PLANS: CreditPlan[] = [
  {
    id: 'starter-15',
    name: '轻量体验包',
    subtitle: '适合单篇图文或初次尝鲜',
    credits: 15,
    bonusCredits: 0,
    amountFen: 990,
    priceYuan: '9.90',
    unitPriceLabel: '约 ¥0.66 / 积分',
  },
  {
    id: 'creator-50',
    name: '创作者常用包',
    subtitle: '含赠 5 积分 · 自媒体日更推荐',
    credits: 50,
    bonusCredits: 5,
    amountFen: 2900,
    priceYuan: '29.00',
    unitPriceLabel: '约 ¥0.58 / 积分',
    badge: '最受欢迎',
    recommended: true,
  },
  {
    id: 'studio-120',
    name: '专业画室包',
    subtitle: '含赠 20 积分 · 连贯组图高频创作',
    credits: 120,
    bonusCredits: 20,
    amountFen: 5900,
    priceYuan: '59.00',
    unitPriceLabel: '约 ¥0.49 / 积分',
    badge: '省 26%',
  },
  {
    id: 'flagship-300',
    name: '商业旗舰包',
    subtitle: '含赠 60 积分 · 团队与电商批量出图',
    credits: 300,
    bonusCredits: 60,
    amountFen: 12900,
    priceYuan: '129.00',
    unitPriceLabel: '约 ¥0.43 / 积分',
    badge: '省 35%',
  },
];

export function getCreditPlanById(planId: string): CreditPlan | null {
  const clean = typeof planId === 'string' ? planId.trim() : '';
  return CREDIT_PLANS.find((p) => p.id === clean) ?? null;
}

export function formatFenToYuan(amountFen: number): string {
  const safe = Math.max(0, Math.round(amountFen));
  return (safe / 100).toFixed(2);
}

export function formatAlipayTimestamp(date = new Date()): string {
  // Alipay OpenAPI strictly expects China Standard Time (GMT+8 / Asia/Shanghai)
  const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ${pad(
    cst.getUTCHours()
  )}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`;
}

export function generateOrderNo(date = new Date()): string {
  const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${cst.getUTCFullYear()}${pad(cst.getUTCMonth() + 1)}${pad(cst.getUTCDate())}${pad(
    cst.getUTCHours()
  )}${pad(cst.getUTCMinutes())}${pad(cst.getUTCSeconds())}`;
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `DN${stamp}${rand}`;
}

export function validateAlipayGatewayUrl(raw: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: true, normalized: ALIPAY_LIVE_GATEWAY };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, normalized: '', error: '支付宝网关地址格式无效。' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, normalized: '', error: '支付宝网关必须使用 HTTPS 协议。' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_ALIPAY_GATEWAY_HOSTS.has(host)) {
    return {
      ok: false,
      normalized: '',
      error: '支付宝网关仅允许官方域名（openapi.alipay.com 或 openapi-sandbox.dl.alipaydev.com）。',
    };
  }
  return { ok: true, normalized: `${parsed.origin}${parsed.pathname}` };
}

export function validateOptionalHttpsUrl(raw: string, label: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { ok: true, normalized: '' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, normalized: '', error: `${label}格式无效。` };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, normalized: '', error: `${label}仅支持 HTTP/HTTPS 地址。` };
  }
  return { ok: true, normalized: parsed.toString() };
}

export function formatPemKey(rawKey: string, kind: 'PRIVATE' | 'PUBLIC'): string {
  const normalized = rawKey.trim().replace(/\r\n/g, '\n').replace(/\\n/g, '\n');
  const pemMatch = normalized.match(
    /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/
  );
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const cleanBody = pemMatch[2].replace(/\s+/g, '');
    const lines = cleanBody.match(/.{1,64}/g) ?? [cleanBody];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
  }
  const cleanBody = normalized.replace(/\s+/g, '');
  const lines = cleanBody.match(/.{1,64}/g) ?? [cleanBody];
  const header = kind === 'PRIVATE' ? '-----BEGIN PRIVATE KEY-----' : '-----BEGIN PUBLIC KEY-----';
  const footer = kind === 'PRIVATE' ? '-----END PRIVATE KEY-----' : '-----END PUBLIC KEY-----';
  return `${header}\n${lines.join('\n')}\n${footer}`;
}

/**
 * Safely resolve the public site origin for Alipay `return_url` and auto-inferred `notify_url`.
 * Prefers explicit `APP_URL`, and safely falls back to validated reverse-proxy / Host headers.
 */
export function resolvePublicAppOrigin(params: {
  envAppUrl?: string;
  forwardedProto?: string | string[];
  forwardedHost?: string | string[];
  host?: string | string[];
  reqProtocol?: string;
}): string {
  const rawEnv = typeof params.envAppUrl === 'string' ? params.envAppUrl.trim() : '';
  if (rawEnv) {
    try {
      const parsed = new URL(rawEnv);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed APP_URL and fall back to request headers
    }
  }

  const pickFirstHeader = (value?: string | string[]): string => {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string') return '';
    return raw.split(',')[0]?.trim() ?? '';
  };

  const rawHost = pickFirstHeader(params.forwardedHost) || pickFirstHeader(params.host);
  if (!rawHost || rawHost.length > 255) return '';
  // Strictly allow hostname[:port] or IPv4[:port] without path, credentials, or control chars
  if (!/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost) || rawHost.startsWith('.') || rawHost.includes('..')) {
    return '';
  }

  const rawProto = (pickFirstHeader(params.forwardedProto) || params.reqProtocol || '')
    .toLowerCase()
    .replace(/:$/, '');
  const proto = rawProto === 'https' || rawProto === 'http' ? rawProto : 'https';

  try {
    const parsed = new URL(`${proto}://${rawHost}`);
    return parsed.origin;
  } catch {
    return '';
  }
}

/**
 * Canonical Alipay RSA2 signing string builder.
 * Excludes empty values and `sign`; optionally excludes `sign_type` (required for async notify verification).
 */
export function buildAlipaySignContent(
  params: Record<string, string | undefined | null>,
  options?: { excludeSignType?: boolean }
): string {
  const keys = Object.keys(params)
    .filter((k) => {
      if (k === 'sign') return false;
      if (options?.excludeSignType && k === 'sign_type') return false;
      const val = params[k];
      return val !== undefined && val !== null && String(val) !== '';
    })
    .sort();
  return keys.map((k) => `${k}=${params[k]}`).join('&');
}

export function signAlipayParamsRsa2(
  params: Record<string, string>,
  rawPrivateKey: string
): string {
  const content = buildAlipaySignContent(params, { excludeSignType: false });
  const pem = formatPemKey(rawPrivateKey, 'PRIVATE');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(content, 'utf8');
  signer.end();
  return signer.sign(pem, 'base64');
}

export function verifyAlipaySignatureRsa2(
  params: Record<string, string | undefined | null>,
  rawPublicKey: string
): boolean {
  const sign = typeof params.sign === 'string' ? params.sign.trim() : '';
  if (!sign || !rawPublicKey.trim()) return false;
  try {
    const content = buildAlipaySignContent(params, { excludeSignType: true });
    const pem = formatPemKey(rawPublicKey, 'PUBLIC');
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(content, 'utf8');
    verifier.end();
    return verifier.verify(pem, sign, 'base64');
  } catch {
    return false;
  }
}

export function buildAlipayCheckoutUrl(params: {
  appId: string;
  privateKey: string;
  gatewayUrl: string;
  notifyUrl?: string;
  returnUrl?: string;
  order: PaymentOrderRecord;
  isMobile?: boolean;
  now?: Date;
}): string {
  const method = params.isMobile ? 'alipay.trade.wap.pay' : 'alipay.trade.page.pay';
  const productCode = params.isMobile ? 'QUICK_WAP_WAY' : 'FAST_INSTANT_TRADE_PAY';
  const bizContent = JSON.stringify({
    out_trade_no: params.order.orderNo,
    product_code: productCode,
    total_amount: params.order.priceYuan,
    subject: `画语 DrawNote · ${params.order.planName}（${params.order.credits}积分）`,
    timeout_express: '30m',
  });

  const queryParams: Record<string, string> = {
    app_id: params.appId.trim(),
    method,
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatAlipayTimestamp(params.now),
    version: '1.0',
    biz_content: bizContent,
  };
  if (params.notifyUrl?.trim()) {
    queryParams.notify_url = params.notifyUrl.trim();
  }
  if (params.returnUrl?.trim()) {
    queryParams.return_url = params.returnUrl.trim();
  }

  const sign = signAlipayParamsRsa2(queryParams, params.privateKey);
  const search = new URLSearchParams({ ...queryParams, sign });
  return `${params.gatewayUrl}?${search.toString()}`;
}

export function buildAlipayTradeQueryUrl(params: {
  appId: string;
  privateKey: string;
  gatewayUrl: string;
  orderNo: string;
  now?: Date;
}): string {
  const queryParams: Record<string, string> = {
    app_id: params.appId.trim(),
    method: 'alipay.trade.query',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatAlipayTimestamp(params.now),
    version: '1.0',
    biz_content: JSON.stringify({
      out_trade_no: params.orderNo,
    }),
  };
  const sign = signAlipayParamsRsa2(queryParams, params.privateKey);
  const search = new URLSearchParams({ ...queryParams, sign });
  return `${params.gatewayUrl}?${search.toString()}`;
}

export interface EffectiveAlipayRuntimeConfig {
  mode: AlipayMode;
  appId: string;
  privateKey: string;
  publicKey: string;
  gatewayUrl: string;
  notifyUrl: string;
  configured: boolean;
  keySource: 'env' | 'stored' | 'none';
}

export function createPaymentOrderRecord(params: {
  accountKey: string;
  displayName: string;
  planId: string;
  mode: AlipayMode;
  now?: Date;
}): { ok: true; order: PaymentOrderRecord } | { ok: false; message: string } {
  const plan = getCreditPlanById(params.planId);
  if (!plan) {
    return { ok: false, message: '无效的积分套餐编号，请重新选择套餐。' };
  }
  const now = params.now ?? new Date();
  const order: PaymentOrderRecord = {
    orderNo: generateOrderNo(now),
    accountKey: params.accountKey,
    displayName: params.displayName.trim() || params.accountKey,
    planId: plan.id,
    planName: plan.name,
    credits: plan.credits,
    amountFen: plan.amountFen,
    priceYuan: plan.priceYuan,
    channel: 'alipay',
    mode: params.mode,
    status: 'pending',
    createdAt: formatAlipayTimestamp(now),
  };
  return { ok: true, order };
}

/**
 * Pure, idempotent order fulfillment & credit issuance.
 * Guarantees:
 * - Already-paid orders never double-credit (`alreadyPaid: true`)
 * - Amount mismatch (underpayment/tampering) is rejected
 * - Credits are added to `creditsPaid` and logged immutably in `creditLogs`
 */
export function applyPaidOrderToQuota(params: {
  order: PaymentOrderRecord;
  quota: ServerUserQuota;
  alipayTradeNo?: string;
  paidAmountFen?: number;
  now?: Date;
}):
  | {
      ok: true;
      alreadyPaid: boolean;
      nextOrder: PaymentOrderRecord;
      nextQuota: ServerUserQuota;
      message: string;
    }
  | { ok: false; message: string } {
  const { order, quota, alipayTradeNo, paidAmountFen, now = new Date() } = params;

  if (order.status === 'paid') {
    return {
      ok: true,
      alreadyPaid: true,
      nextOrder: order,
      nextQuota: quota,
      message: `订单 ${order.orderNo} 已完成支付，${order.credits} 积分已到账。`,
    };
  }

  if (order.status === 'closed') {
    return { ok: false, message: '该支付订单已关闭，请重新下单。' };
  }

  if (typeof paidAmountFen === 'number' && Math.round(paidAmountFen) !== order.amountFen) {
    return {
      ok: false,
      message: `实付金额（¥${formatFenToYuan(paidAmountFen)}）与订单金额（¥${order.priceYuan}）不一致，已拦截入账。`,
    };
  }

  const paidAt = formatAlipayTimestamp(now);
  const tradeNo =
    alipayTradeNo?.trim() ||
    (order.mode === 'demo' ? `DEMO_ALI_${order.orderNo}` : `ALI_${order.orderNo}`);

  const nextOrder: PaymentOrderRecord = {
    ...order,
    status: 'paid',
    alipayTradeNo: tradeNo,
    paidAt,
  };

  const nextPaid = Math.max(0, Number(quota.creditsPaid) || 0) + order.credits;
  const nextTotal =
    Math.max(0, Number(quota.creditsGift) || 0) +
    Math.max(0, Number(quota.creditsRedeem) || 0) +
    nextPaid;

  const modeTag =
    order.mode === 'demo' ? '演示收银台' : order.mode === 'sandbox' ? '支付宝沙箱' : '支付宝';

  const nextQuota: ServerUserQuota = {
    ...quota,
    creditsPaid: nextPaid,
    totalCredits: nextTotal,
    lastActiveAt: paidAt,
    creditLogs: [
      {
        id: `pay_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        title: `${modeTag}购买积分 · ${order.planName}`,
        detail: `实付 ¥${order.priceYuan} · 订单号 ${order.orderNo}`,
        delta: `+${order.credits}`,
        createdAt: paidAt,
      },
      ...(Array.isArray(quota.creditLogs) ? quota.creditLogs : []),
    ].slice(0, 60),
  };

  return {
    ok: true,
    alreadyPaid: false,
    nextOrder,
    nextQuota,
    message: `支付成功！已为您发放 +${order.credits} 积分，当前可用 ${nextTotal} 积分。`,
  };
}
