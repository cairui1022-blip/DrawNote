import 'dotenv/config';
import crypto from 'crypto';
import dns from 'dns/promises';
import express from 'express';
import fs from 'fs';
import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import {
  COLOR_PALETTES,
  LAYOUTS,
  PURPOSES,
  STYLES,
  VALID_CONCRETE_CATEGORIES,
} from './src/data/catalog.ts';
import {
  buildStructuredPrompt,
  cleanPromptText,
  extractUniqueSkillDelta,
  isValidRasterImageUrl,
  parseImportedSkillPayload,
} from './src/utils/promptEngine.ts';
import { AdminAuthManager } from './src/utils/adminAuth.ts';
import {
  UserAuthManager,
  validateEmailAddress,
  validatePhoneNumber,
  validateUserPassword,
  type StoredUserAccount,
  type VerificationPurpose,
} from './src/utils/userAuth.ts';
import {
  createDefaultSystemSettings,
  isEmailDeliveryConfigured,
  mergeSystemSettings,
  normalizeStoredSystemSettings,
  resolveEffectiveAlipayConfig,
  toAdminSystemSettings,
  toPublicSystemSettings,
  validateSmtpHostSafe,
  type StoredSystemSettings,
} from './src/utils/systemSettings.ts';
import {
  applyPaidOrderToQuota,
  buildAlipayCheckoutUrl,
  buildAlipayTradeQueryUrl,
  CREDIT_PLANS,
  createPaymentOrderRecord,
  resolvePublicAppOrigin,
  verifyAlipaySignatureRsa2,
} from './src/utils/alipayPayment.ts';
import {
  buildGeminiImageConfig,
  buildProviderRequestSpec,
  createDefaultQuotaRecord,
  createDefaultStoredImageModels,
  extractImageCandidateFromPayload,
  IMAGE_PROVIDER_PRESETS,
  isPrivateOrLoopbackIp,
  redeemCodeOnQuota,
  refundCredits,
  refundOneCredit,
  reserveCredits,
  reserveOneCredit,
  resolveModelKeyStatus,
  sanitizeModelId,
  SUPPORTED_IMAGE_RATIOS,
  toAdminImageModel,
  toPublicImageModel,
  validateProviderEndpointUrl,
  type CreditBucketSource,
  type StoredImageModelRecord,
} from './src/utils/imageProviders.ts';
import {
  buildImageGenerationSpec,
  buildMultiPromptSeries,
  normalizeImageTextMode,
  resolveGenerationCount,
} from './src/utils/imagePromptCompiler.ts';
import {
  buildVisualDirectorMessages,
  deriveDashScopeChatEndpoint,
  generateBatchSeed,
  parseVisualDirectorResponse,
  type VisualDirectorPlan,
} from './src/utils/visualDirector.ts';
import { ImageJobStore, type ImageJobStage } from './src/utils/imageJobStore.ts';
import { UserWorkspaceStore } from './src/utils/userWorkspaceStore.ts';
import {
  REFERRAL_INVITEE_BONUS_CREDITS,
  REFERRAL_MAX_REWARDED_INVITEES,
  REFERRAL_REWARD_CREDITS,
  ReferralStore,
  maskDisplayNameForInvite,
} from './src/utils/referralStore.ts';
import {
  adjustUserCreditsByAdmin,
  buildAdminUsersOverview,
  formatServerTimestamp,
  generateRedeemCodeBatch,
  normalizeExpiryDate,
  normalizeUserQuotaRecord,
  parseAccountKeyMeta,
  redeemStoredCodeOnQuota,
} from './src/utils/adminUsersAndCodes.ts';
import type {
  ConcreteStyleCategory,
  CreateRedeemCodesInput,
  CreationDraft,
  GeneratedImageItem,
  GenerationCountOption,
  ImageModelUpsertInput,
  ImageProviderType,
  ImageTextMode,
  InImageTextBinding,
  PaymentOrderRecord,
  PromptFormat,
  PurposeKind,
  RedeemCodeRecord,
  ServerUserQuota,
  StyleItem,
  StyleSourceRepo,
  SystemSettingsUpdateInput,
} from './src/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliFlag(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === `--${name}` && args[i + 1] && !args[i + 1].startsWith('--')) {
      return args[i + 1];
    }
    if (arg.startsWith(`--${name}=`)) {
      return arg.slice(name.length + 3);
    }
  }
  return undefined;
}

const cliPort = Number(readCliFlag('port') || process.env.npm_config_port);
const envPort = Number(process.env.PORT);
const nginxPort = Number(process.env.NGINX_PORT);
const defaultPort = Number(process.env.DEFAULT_APP_PORT || 3000);
const PORT =
  Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort
      ? envPort
      : defaultPort;
const HOST = readCliFlag('host') || '0.0.0.0';
const isProduction = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(__dirname, 'data');
const OVERRIDES_PATH = path.join(DATA_DIR, 'skills-overrides.json');
const ADMIN_AUTH_PATH = path.join(DATA_DIR, 'admin-auth.json');
const IMAGE_MODELS_PATH = path.join(DATA_DIR, 'image-models.json');
const USER_QUOTAS_PATH = path.join(DATA_DIR, 'user-quotas.json');
const USER_ACCOUNTS_PATH = path.join(DATA_DIR, 'user-accounts.json');
const USER_WORKSPACE_PATH = path.join(DATA_DIR, 'user-workspace.json');
const SYSTEM_SETTINGS_PATH = path.join(DATA_DIR, 'system-settings.json');
const REDEEM_CODES_PATH = path.join(DATA_DIR, 'redeem-codes.json');
const PAYMENT_ORDERS_PATH = path.join(DATA_DIR, 'payment-orders.json');
const REFERRALS_PATH = path.join(DATA_DIR, 'referrals.json');
const GENERATED_IMAGES_DIR = path.join(DATA_DIR, 'generated-images');
const BUILTIN_IDS = new Set(STYLES.map((s) => s.id));
const VALID_STYLE_CATEGORIES = new Set<ConcreteStyleCategory>(VALID_CONCRETE_CATEGORIES);
const VALID_PURPOSE_KINDS = new Set<PurposeKind>([
  'social-card',
  'infographic',
  'comic',
  'ip-character',
  'ecommerce',
  'pure-image',
]);

interface SkillOverridesStore {
  patches: Record<string, Partial<StyleItem>>;
  custom: StyleItem[];
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadOverrides(): SkillOverridesStore {
  ensureDataDir();
  if (!fs.existsSync(OVERRIDES_PATH)) {
    const empty: SkillOverridesStore = { patches: {}, custom: [] };
    fs.writeFileSync(OVERRIDES_PATH, JSON.stringify(empty, null, 2), 'utf-8');
    return empty;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf-8')) as Partial<SkillOverridesStore>;
    return {
      patches: raw.patches && typeof raw.patches === 'object' ? raw.patches : {},
      custom: Array.isArray(raw.custom) ? raw.custom : [],
    };
  } catch {
    return { patches: {}, custom: [] };
  }
}

interface CachedJsonResponse {
  etag: string;
  jsonBuffer: Buffer;
  gzipBuffer: Buffer;
}

let overridesStore: SkillOverridesStore = loadOverrides();
let cachedSkillsResponse: CachedJsonResponse | null = null;
let cachedOverridesResponse: CachedJsonResponse | null = null;

function invalidateSkillsHttpCache(): void {
  cachedSkillsResponse = null;
  cachedOverridesResponse = null;
}

function buildCachedJsonResponse(payload: unknown): CachedJsonResponse {
  const jsonBuffer = Buffer.from(JSON.stringify(payload), 'utf-8');
  const etag = `W/"${crypto.createHash('sha1').update(jsonBuffer).digest('hex').slice(0, 16)}"`;
  const gzipBuffer = zlib.gzipSync(jsonBuffer, { level: 6 });
  return { etag, jsonBuffer, gzipBuffer };
}

function getCachedSkillsResponse(): CachedJsonResponse {
  if (!cachedSkillsResponse) {
    cachedSkillsResponse = buildCachedJsonResponse(summarizeSkills(getLiveSkills()));
  }
  return cachedSkillsResponse;
}

function getCachedOverridesResponse(): CachedJsonResponse {
  if (!cachedOverridesResponse) {
    cachedOverridesResponse = buildCachedJsonResponse({
      patches: overridesStore.patches,
      custom: overridesStore.custom,
    });
  }
  return cachedOverridesResponse;
}

function sendCachedJsonResponse(
  req: express.Request,
  res: express.Response,
  cached: CachedJsonResponse
): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  res.setHeader('ETag', cached.etag);
  res.setHeader('Vary', 'Accept-Encoding');

  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === cached.etag) {
    res.status(304).end();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (acceptEncoding.includes('gzip') && cached.jsonBuffer.length >= 1024) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(cached.gzipBuffer.length));
    res.status(200).end(cached.gzipBuffer);
    return;
  }

  res.setHeader('Content-Length', String(cached.jsonBuffer.length));
  res.status(200).end(cached.jsonBuffer);
}

function saveOverrides(next: SkillOverridesStore): void {
  overridesStore = next;
  invalidateSkillsHttpCache();
  ensureDataDir();
  fs.writeFileSync(OVERRIDES_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

function sanitizeImageProvider(raw: unknown): ImageProviderType {
  if (raw === 'qwen' || raw === 'jimeng' || raw === 'gemini' || raw === 'openai-compatible') {
    return raw;
  }
  return 'qwen';
}

function loadImageModels(): StoredImageModelRecord[] {
  ensureDataDir();
  if (!fs.existsSync(IMAGE_MODELS_PATH)) {
    const initial = createDefaultStoredImageModels();
    fs.writeFileSync(IMAGE_MODELS_PATH, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(IMAGE_MODELS_PATH, 'utf-8'));
    if (!Array.isArray(raw)) return createDefaultStoredImageModels();
    return raw.map((item: Partial<StoredImageModelRecord>, idx: number) => {
      const provider = sanitizeImageProvider(item.provider);
      const preset = IMAGE_PROVIDER_PRESETS[provider];
      return {
        id: sanitizeModelId(item.id || `${provider}-${idx + 1}`),
        label:
          typeof item.label === 'string' && item.label.trim()
            ? item.label.trim().slice(0, 48)
            : preset.defaultLabel,
        provider,
        modelName:
          typeof item.modelName === 'string' && item.modelName.trim()
            ? item.modelName.trim().slice(0, 80)
            : preset.defaultModelName,
        baseUrl:
          typeof item.baseUrl === 'string' && item.baseUrl.trim()
            ? item.baseUrl.trim().replace(/\/+$/, '')
            : preset.defaultBaseUrl,
        apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : '',
        enabled: Boolean(item.enabled),
        isDefault: Boolean(item.isDefault),
        supportedRatios:
          Array.isArray(item.supportedRatios) && item.supportedRatios.length > 0
            ? item.supportedRatios.filter((r): r is string => typeof r === 'string')
            : [...SUPPORTED_IMAGE_RATIOS],
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
      };
    });
  } catch {
    return createDefaultStoredImageModels();
  }
}

let imageModelsStore: StoredImageModelRecord[] = loadImageModels();

function saveImageModels(next: StoredImageModelRecord[]): void {
  imageModelsStore = next;
  ensureDataDir();
  fs.writeFileSync(IMAGE_MODELS_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

function getEnabledPublicImageModels() {
  const envGeminiKey = process.env.GEMINI_API_KEY;
  return imageModelsStore
    .filter((m) => {
      if (!m.enabled) return false;
      const { effectiveKey } = resolveModelKeyStatus(m, envGeminiKey);
      return Boolean(effectiveKey);
    })
    .map(toPublicImageModel);
}

function loadUserQuotas(): Record<string, ServerUserQuota> {
  ensureDataDir();
  if (!fs.existsSync(USER_QUOTAS_PATH)) {
    fs.writeFileSync(USER_QUOTAS_PATH, JSON.stringify({}, null, 2), 'utf-8');
    return {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(USER_QUOTAS_PATH, 'utf-8'));
    return raw && typeof raw === 'object' ? (raw as Record<string, ServerUserQuota>) : {};
  } catch {
    return {};
  }
}

let userQuotasStore: Record<string, ServerUserQuota> = loadUserQuotas();

function saveUserQuotas(next: Record<string, ServerUserQuota>): void {
  userQuotasStore = next;
  ensureDataDir();
  fs.writeFileSync(USER_QUOTAS_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

function loadRedeemCodes(): RedeemCodeRecord[] {
  ensureDataDir();
  if (!fs.existsSync(REDEEM_CODES_PATH)) {
    fs.writeFileSync(REDEEM_CODES_PATH, JSON.stringify([], null, 2), 'utf-8');
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(REDEEM_CODES_PATH, 'utf-8'));
    return Array.isArray(raw) ? (raw as RedeemCodeRecord[]) : [];
  } catch {
    return [];
  }
}

let redeemCodesStore: RedeemCodeRecord[] = loadRedeemCodes();

function saveRedeemCodes(next: RedeemCodeRecord[]): void {
  redeemCodesStore = next;
  ensureDataDir();
  fs.writeFileSync(REDEEM_CODES_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

function loadSystemSettings(): StoredSystemSettings {
  ensureDataDir();
  if (!fs.existsSync(SYSTEM_SETTINGS_PATH)) {
    const defaults = createDefaultSystemSettings();
    fs.writeFileSync(SYSTEM_SETTINGS_PATH, JSON.stringify(defaults, null, 2), 'utf-8');
    return defaults;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(SYSTEM_SETTINGS_PATH, 'utf-8')) as Partial<StoredSystemSettings>;
    return normalizeStoredSystemSettings(raw);
  } catch {
    return createDefaultSystemSettings();
  }
}

let systemSettingsStore: StoredSystemSettings = loadSystemSettings();

function saveSystemSettings(next: StoredSystemSettings): void {
  systemSettingsStore = next;
  ensureDataDir();
  fs.writeFileSync(SYSTEM_SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

function loadPaymentOrders(): PaymentOrderRecord[] {
  ensureDataDir();
  if (!fs.existsSync(PAYMENT_ORDERS_PATH)) {
    fs.writeFileSync(PAYMENT_ORDERS_PATH, JSON.stringify([], null, 2), 'utf-8');
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(PAYMENT_ORDERS_PATH, 'utf-8'));
    return Array.isArray(raw) ? (raw as PaymentOrderRecord[]) : [];
  } catch {
    return [];
  }
}

let paymentOrdersStore: PaymentOrderRecord[] = loadPaymentOrders();

function savePaymentOrders(next: PaymentOrderRecord[]): void {
  paymentOrdersStore = next;
  ensureDataDir();
  fs.writeFileSync(PAYMENT_ORDERS_PATH, JSON.stringify(next, null, 2), 'utf-8');
}

async function sendTransactionalEmail(
  settings: StoredSystemSettings,
  params: { to: string; subject: string; text: string; html: string }
): Promise<{ ok: true; provider: string } | { ok: false; message: string }> {
  if (!isEmailDeliveryConfigured(settings)) {
    return {
      ok: false,
      message: '尚未配置有效的邮件发信服务，请先在后台「系统与认证配置」中填写 SMTP 或 Resend 参数。',
    };
  }

  const fromName = (settings.emailFromName || settings.siteName || '画语 DrawNote').replace(/[\r\n"]/g, '').trim();
  const fromAddr = (settings.emailFromAddress || settings.smtpUser || '').trim();
  const formattedFrom = fromName ? `"${fromName}" <${fromAddr}>` : fromAddr;

  if (settings.emailProvider === 'resend') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.resendApiKey}`,
        },
        body: JSON.stringify({
          from: formattedFrom,
          to: [params.to],
          subject: params.subject,
          text: params.text,
          html: params.html,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        const errBody = await resp.text().catch(() => '');
        return {
          ok: false,
          message: `Resend 发信失败（HTTP ${resp.status}）${errBody ? `：${errBody.slice(0, 160)}` : ''}`,
        };
      }
      return { ok: true, provider: 'resend' };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? `Resend 请求异常：${err.message}` : 'Resend 请求超时或失败。',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // SMTP delivery with strict SSRF host + DNS guard
  const hostCheck = validateSmtpHostSafe(settings.smtpHost);
  if (!hostCheck.ok) {
    return { ok: false, message: hostCheck.error || 'SMTP 主机未通过安全校验。' };
  }
  try {
    const records = await dns.lookup(hostCheck.normalized, { all: true });
    if (!records.length || records.some((r) => isPrivateOrLoopbackIp(r.address))) {
      return { ok: false, message: 'SMTP 域名解析到受限内网或回环地址，已拦截发信请求。' };
    }
  } catch {
    return { ok: false, message: `无法解析 SMTP 服务器域名（${hostCheck.normalized}）。` };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: hostCheck.normalized,
      port: settings.smtpPort,
      secure: settings.smtpSecure,
      auth: {
        user: settings.smtpUser,
        pass: settings.smtpPass,
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 12_000,
    });
    await transporter.sendMail({
      from: formattedFrom,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return { ok: true, provider: 'smtp' };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? `SMTP 发信失败：${err.message}` : 'SMTP 发信连接失败。',
    };
  }
}

function sanitizeAccountKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 4 || trimmed.length > 120) return null;
  if (!/^(email|phone):[^\s/\\]+$/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeAdminAccountKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 4 || trimmed.length > 120) return null;
  if (!/^(email|phone|username):[^\s/\\]+$/.test(trimmed)) return null;
  return trimmed;
}

function getOrCreateUserQuota(
  accountKey: string,
  meta?: { displayName?: string; touchLogin?: boolean }
): ServerUserQuota {
  const nowStr = formatServerTimestamp();
  const parsed = parseAccountKeyMeta(accountKey);
  const cleanDisplayName =
    typeof meta?.displayName === 'string' && meta.displayName.trim()
      ? meta.displayName.trim().slice(0, 64)
      : undefined;

  const existing = userQuotasStore[accountKey];
  if (existing) {
    let changed = false;
    const next: ServerUserQuota = { ...existing };
    if (!next.authType) {
      next.authType = parsed.authType;
      changed = true;
    }
    if (cleanDisplayName && next.displayName !== cleanDisplayName) {
      next.displayName = cleanDisplayName;
      changed = true;
    } else if (!next.displayName) {
      next.displayName = parsed.displayName;
      changed = true;
    }
    if (!next.createdAt) {
      const oldestLog = next.creditLogs?.[next.creditLogs.length - 1]?.createdAt;
      next.createdAt = oldestLog || nowStr;
      changed = true;
    }
    if (meta?.touchLogin) {
      next.lastActiveAt = nowStr;
      next.loginCount = Math.max(1, Number(next.loginCount) || 1) + 1;
      changed = true;
    } else if (!next.lastActiveAt) {
      next.lastActiveAt = nowStr;
      changed = true;
    }
    if (changed) {
      saveUserQuotas({
        ...userQuotasStore,
        [accountKey]: next,
      });
    }
    return next;
  }

  const base = createDefaultQuotaRecord(accountKey);
  const initialGift = systemSettingsStore.defaultFreeCredits;
  const created: ServerUserQuota = {
    ...base,
    creditsGift: initialGift,
    totalCredits: initialGift,
    creditLogs:
      initialGift > 0
        ? [
            {
              id: `log_welcome_${Date.now()}`,
              title: '新用户赠送',
              detail: `首次建档赠送 ${initialGift} 次免费生图额度`,
              delta: `+${initialGift}`,
              createdAt: nowStr,
            },
          ]
        : [],
    displayName: cleanDisplayName || parsed.displayName,
    authType: parsed.authType,
    promptCount: 0,
    imageSuccessCount: 0,
    loginCount: 1,
    createdAt: nowStr,
    lastActiveAt: nowStr,
  };
  saveUserQuotas({
    ...userQuotasStore,
    [accountKey]: created,
  });
  return created;
}

function recordUserPromptUsage(accountKey: string): void {
  const current = getOrCreateUserQuota(accountKey);
  const updated: ServerUserQuota = {
    ...current,
    promptCount: Math.max(0, Number(current.promptCount) || 0) + 1,
    lastActiveAt: formatServerTimestamp(),
  };
  saveUserQuotas({
    ...userQuotasStore,
    [accountKey]: updated,
  });
}

async function assertPublicEndpointSafe(rawUrl: string): Promise<string> {
  const check = validateProviderEndpointUrl(rawUrl);
  if (!check.ok) {
    throw new Error(check.error || '目标接口地址未通过安全校验。');
  }
  const hostname = new URL(check.normalizedUrl).hostname;
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateOrLoopbackIp(r.address))) {
      throw new Error('目标域名解析到了受限内网地址，已拦截请求。');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('内网')) {
      throw err;
    }
    throw new Error(`无法解析目标服务域名 (${hostname})，请检查 Base URL 是否正确。`);
  }
  return check.normalizedUrl;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function fetchPublicUrlSafe(
  rawUrl: string,
  init: RequestInit = {},
  maxRedirects = 3
): Promise<Response> {
  let currentUrl = await assertPublicEndpointSafe(rawUrl);
  let currentInit: RequestInit = { ...init, redirect: 'manual' };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const resp = await fetch(currentUrl, currentInit);
    const status = resp.status;
    const isRedirect = status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
    if (!isRedirect) {
      return resp;
    }

    const location = resp.headers.get('location');
    if (!location) {
      return resp;
    }
    if (hop >= maxRedirects) {
      throw new Error('目标接口重定向次数过多，已拦截请求。');
    }

    const prevOrigin = new URL(currentUrl).origin;
    const nextResolved = new URL(location, currentUrl).toString();
    const safeNextUrl = await assertPublicEndpointSafe(nextResolved);
    const nextOrigin = new URL(safeNextUrl).origin;

    // Strip Authorization header on cross-origin redirects to avoid credential leakage
    const nextHeaders = new Headers(currentInit.headers);
    if (nextOrigin !== prevOrigin) {
      nextHeaders.delete('authorization');
    }

    const method = (currentInit.method || 'GET').toUpperCase();
    const shouldDowngradeToGet = status === 303 || ((status === 301 || status === 302) && method === 'POST');
    currentInit = {
      ...currentInit,
      method: shouldDowngradeToGet ? 'GET' : currentInit.method,
      body: shouldDowngradeToGet ? undefined : currentInit.body,
      headers: nextHeaders,
      redirect: 'manual',
    };
    currentUrl = safeNextUrl;
  }

  throw new Error('目标接口重定向次数过多，已拦截请求。');
}

const MAX_GENERATED_IMAGES_COUNT = 300;
const MAX_GENERATED_IMAGES_BYTES = 400 * 1024 * 1024;
let lastImagePruneAt = 0;
let imagePruneInFlight = false;

function scheduleGeneratedImagesPrune(): void {
  const now = Date.now();
  if (imagePruneInFlight || now - lastImagePruneAt < 60_000) return;
  imagePruneInFlight = true;
  lastImagePruneAt = now;
  const resolvedBaseDir = path.resolve(GENERATED_IMAGES_DIR);

  void (async () => {
    try {
      const entries = await fs.promises.readdir(resolvedBaseDir);
      const candidates = entries.filter((name) => /^img_[a-zA-Z0-9_]+\.(png|jpg|webp)$/.test(name));
      if (candidates.length === 0) return;

      const stats = await Promise.all(
        candidates.map(async (name) => {
          const fullPath = path.resolve(resolvedBaseDir, name);
          if (!fullPath.startsWith(resolvedBaseDir + path.sep)) return null;
          try {
            const st = await fs.promises.stat(fullPath);
            return { fullPath, mtimeMs: st.mtimeMs, size: st.size };
          } catch {
            return null;
          }
        })
      );

      const valid = stats
        .filter((s): s is { fullPath: string; mtimeMs: number; size: number } => Boolean(s))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      let totalBytes = valid.reduce((sum, item) => sum + item.size, 0);
      let remainingCount = valid.length;

      for (let i = valid.length - 1; i >= 0; i -= 1) {
        if (remainingCount <= MAX_GENERATED_IMAGES_COUNT && totalBytes <= MAX_GENERATED_IMAGES_BYTES) {
          break;
        }
        const victim = valid[i];
        try {
          await fs.promises.unlink(victim.fullPath);
          totalBytes -= victim.size;
          remainingCount -= 1;
        } catch {
          // Ignore already-removed file
        }
      }
    } catch {
      // Non-fatal background maintenance
    } finally {
      imagePruneInFlight = false;
    }
  })();
}

async function persistGeneratedImageBuffer(buffer: Buffer, mimeType: string): Promise<string> {
  await fs.promises.mkdir(GENERATED_IMAGES_DIR, { recursive: true });
  const lowerMime = mimeType.toLowerCase();
  const ext = lowerMime.includes('jpeg') || lowerMime.includes('jpg')
    ? 'jpg'
    : lowerMime.includes('webp')
    ? 'webp'
    : 'png';
  const filename = `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
  await fs.promises.writeFile(path.join(GENERATED_IMAGES_DIR, filename), buffer);
  scheduleGeneratedImagesPrune();
  return `/api/generated-images/${filename}`;
}

function createLinkedAbortController(
  parentSignal?: AbortSignal,
  timeoutMs?: number
): { signal: AbortSignal; cleanup: () => void; wasCancelledByParent: () => boolean } {
  const controller = new AbortController();
  let cancelledByParent = false;

  const onParentAbort = () => {
    cancelledByParent = true;
    controller.abort();
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      cancelledByParent = true;
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

  return {
    signal: controller.signal,
    wasCancelledByParent: () => cancelledByParent || Boolean(parentSignal?.aborted),
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error('JOB_CANCELLED'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('JOB_CANCELLED'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function downloadSafeRemoteImage(
  remoteUrl: string,
  parentSignal?: AbortSignal
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (parentSignal?.aborted) {
    throw new Error('JOB_CANCELLED');
  }
  const linked = createLinkedAbortController(parentSignal, 35_000);
  try {
    const resp = await fetchPublicUrlSafe(remoteUrl, { signal: linked.signal });
    if (!resp.ok) {
      throw new Error(`下载生成图片失败（HTTP ${resp.status}）`);
    }
    const contentType = resp.headers.get('content-type') || 'image/png';
    if (!contentType.toLowerCase().startsWith('image/')) {
      throw new Error('上游返回的图片地址响应类型不是有效图像。');
    }
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 15 * 1024 * 1024) {
      throw new Error('生成的图片文件大小超出限制（最大 15MB）。');
    }
    return { buffer: Buffer.from(arrayBuf), mimeType: contentType };
  } catch (err) {
    if (linked.wasCancelledByParent()) {
      throw new Error('JOB_CANCELLED');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('下载生成图片超时，请稍后重试。');
    }
    throw err;
  } finally {
    linked.cleanup();
  }
}

async function callUpstreamImageProvider(params: {
  model: StoredImageModelRecord;
  apiKey: string;
  prompt: string;
  ratio: string;
  negativePrompt?: string;
  seed?: number;
  promptExtend?: boolean;
  abortSignal?: AbortSignal;
}): Promise<{ buffer: Buffer; mimeType: string }> {
  const { model, apiKey, prompt, ratio, negativePrompt, seed, promptExtend, abortSignal } = params;

  if (abortSignal?.aborted) {
    throw new Error('JOB_CANCELLED');
  }

  if (model.provider === 'gemini') {
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    const finalPrompt = negativePrompt?.trim()
      ? `${prompt}\nAvoid: ${negativePrompt.trim()}`
      : prompt;
    const geminiConfig = buildGeminiImageConfig(model.modelName, ratio);
    try {
      const response = await ai.models.generateContent({
        model: model.modelName,
        contents: {
          parts: [{ text: finalPrompt }],
        },
        config: {
          ...geminiConfig,
          abortSignal,
        },
      });
      if (abortSignal?.aborted) {
        throw new Error('JOB_CANCELLED');
      }
      const parts = response.candidates?.[0]?.content?.parts ?? [];
      for (const part of parts) {
        if (part.inlineData?.data) {
          return {
            buffer: Buffer.from(part.inlineData.data, 'base64'),
            mimeType: part.inlineData.mimeType || 'image/png',
          };
        }
      }
      throw new Error('Gemini 生图模型未返回图像数据，请确认所选模型为支持生图的 Gemini 模型。');
    } catch (err) {
      if (abortSignal?.aborted) {
        throw new Error('JOB_CANCELLED');
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (/PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(rawMsg)) {
        throw new Error('Gemini API Key 无效或权限不足，请在 Settings > Secrets 或后台模型配置中检查已开启计费的 Gemini Key。');
      }
      if (/RESOURCE_EXHAUSTED|429/i.test(rawMsg)) {
        throw new Error('Gemini 生图额度或频率受限（429），请确认已绑定支持计费的 Gemini API Key 或稍后重试。');
      }
      if (/NOT_FOUND|404/i.test(rawMsg)) {
        throw new Error(`Gemini 模型「${model.modelName}」不可用（404），请切换为 gemini-3.1-flash-lite-image 或 gemini-nano-banana-2.1。`);
      }
      throw err;
    }
  }

  const safeBaseUrl = await assertPublicEndpointSafe(
    model.baseUrl || IMAGE_PROVIDER_PRESETS[model.provider].defaultBaseUrl
  );
  const spec = buildProviderRequestSpec({
    provider: model.provider,
    baseUrl: safeBaseUrl,
    apiKey,
    modelName: model.modelName,
    prompt,
    ratio,
    negativePrompt,
    seed,
    promptExtend,
  });

  const linked = createLinkedAbortController(abortSignal, 75_000);
  let payload: unknown;
  try {
    const resp = await fetchPublicUrlSafe(spec.endpoint, {
      method: 'POST',
      headers: spec.headers,
      body: JSON.stringify(spec.body),
      signal: linked.signal,
    });
    const text = await resp.text();
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { message: text.slice(0, 240) };
    }
    if (!resp.ok) {
      const extracted = extractImageCandidateFromPayload(payload);
      throw new Error(
        extracted.errorMessage || `生图服务返回错误 (${resp.status})`
      );
    }
  } catch (err) {
    if (linked.wasCancelledByParent()) {
      throw new Error('JOB_CANCELLED');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('生图上游接口响应超时（75s），请稍后重试或减少并发张数。');
    }
    throw err;
  } finally {
    linked.cleanup();
  }

  let candidate = extractImageCandidateFromPayload(payload);

  // Poll DashScope async task if needed (e.g. wanx2.1-t2i-turbo / wan2.2-t2i-flash)
  if (!candidate.url && !candidate.base64 && candidate.taskId && spec.taskStatusUrlTemplate) {
    const pollUrl = await assertPublicEndpointSafe(
      spec.taskStatusUrlTemplate.replace('{taskId}', encodeURIComponent(candidate.taskId))
    );
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      await waitWithAbort(1500, abortSignal);
      const pollLinked = createLinkedAbortController(abortSignal, 15_000);
      let pollData: unknown;
      try {
        const pollResp = await fetchPublicUrlSafe(pollUrl, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: pollLinked.signal,
        });
        pollData = await pollResp.json();
      } catch (err) {
        if (pollLinked.wasCancelledByParent()) {
          throw new Error('JOB_CANCELLED');
        }
        throw err;
      } finally {
        pollLinked.cleanup();
      }
      const polled = extractImageCandidateFromPayload(pollData);
      if (polled.url || polled.base64) {
        candidate = polled;
        break;
      }
      if (polled.taskStatus === 'FAILED' || polled.taskStatus === 'CANCELED') {
        throw new Error(polled.errorMessage || '异步生图任务执行失败。');
      }
    }
  }

  if (abortSignal?.aborted) {
    throw new Error('JOB_CANCELLED');
  }

  if (candidate.base64) {
    return {
      buffer: Buffer.from(candidate.base64, 'base64'),
      mimeType: candidate.mimeType || 'image/png',
    };
  }
  if (candidate.url) {
    return downloadSafeRemoteImage(candidate.url, abortSignal);
  }
  throw new Error(candidate.errorMessage || '生图服务未返回可用的图片结果。');
}

async function runVisualDirector(params: {
  model: StoredImageModelRecord;
  apiKey: string;
  draft: CreationDraft;
  purpose: (typeof PURPOSES)[number];
  layout?: (typeof LAYOUTS)[number];
  style?: StyleItem;
  count: number;
  textMode: ImageTextMode;
  abortSignal?: AbortSignal;
}): Promise<VisualDirectorPlan | null> {
  const { model, apiKey, draft, purpose, layout, style, count, textMode, abortSignal } = params;
  if (abortSignal?.aborted) return null;

  const includeInImageText = textMode !== 'no-text';
  const reserveWhitespaceHint = includeInImageText
    ? '图内大字标题模式：严格仅在画面大片干净留白处绘入 1 组 2~8 字大号清晰中文主标题（信息图可附 2~3 个 2~4 字关键词），其余所有剧情与细节全部转为纯视觉画面，严禁小号文字、编号清单或英文字母。'
    : '纯图无文字模式：完整饱满的纯净插画构图，绝对不要在画面中出现任何文字、招牌、编号或对话气泡。';

  const messages = buildVisualDirectorMessages({
    draft,
    purpose,
    layout,
    style,
    count,
    includeInImageText,
    reserveWhitespaceHint,
  });

  // Path 1: Zero-config DashScope qwen-plus using the already-configured Qwen API key
  let attemptedQwenDirector = false;
  if (model.provider === 'qwen' && apiKey) {
    const chatUrl = deriveDashScopeChatEndpoint(model.baseUrl);
    if (chatUrl) {
      attemptedQwenDirector = true;
      const linked = createLinkedAbortController(abortSignal, 8_000);
      try {
        const resp = await fetchPublicUrlSafe(chatUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: 'qwen-plus',
            temperature: 0.25,
            max_tokens: 1100,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: messages.system },
              { role: 'user', content: messages.user },
            ],
          }),
          signal: linked.signal,
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          const rawContent = data?.choices?.[0]?.message?.content;
          if (typeof rawContent === 'string' && rawContent.trim()) {
            const parsed = parseVisualDirectorResponse(rawContent, count);
            if (parsed) return parsed;
          }
        }
      } catch {
        // Silent fallback to deterministic compiler so image generation never stalls
      } finally {
        linked.cleanup();
      }
    }
  }

  if (abortSignal?.aborted) return null;

  // Path 2: Gemini Flash fallback if qwen-plus wasn't attempted and GEMINI_API_KEY is configured
  if (!attemptedQwenDirector && isAiConfigured()) {
    try {
      const clientBundle = await getAiClient();
      if (clientBundle) {
        const result = await Promise.race([
          clientBundle.ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: messages.user,
            config: {
              systemInstruction: messages.system,
              responseMimeType: 'application/json',
              thinkingConfig: { thinkingLevel: clientBundle.ThinkingLevel.LOW },
              abortSignal,
            },
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 8_000)),
        ]);
        const rawText = result?.text;
        if (typeof rawText === 'string' && rawText.trim()) {
          const parsed = parseVisualDirectorResponse(rawText, count);
          if (parsed) return parsed;
        }
      }
    } catch {
      // Silent fallback to deterministic compiler
    }
  }

  return null;
}

async function testImageModelConnectivity(params: {
  model: StoredImageModelRecord;
  apiKey: string;
}): Promise<{ latencyMs: number; note: string }> {
  const startedAt = Date.now();
  const { model, apiKey } = params;
  const testPrompt = 'a simple red circle on cream paper, minimal flat illustration';

  if (model.provider === 'gemini') {
    await callUpstreamImageProvider({
      model,
      apiKey,
      prompt: testPrompt,
      ratio: '1:1',
    });
    return {
      latencyMs: Date.now() - startedAt,
      note: '模型鉴权与生图响应正常',
    };
  }

  const safeBaseUrl = await assertPublicEndpointSafe(
    model.baseUrl || IMAGE_PROVIDER_PRESETS[model.provider].defaultBaseUrl
  );
  const spec = buildProviderRequestSpec({
    provider: model.provider,
    baseUrl: safeBaseUrl,
    apiKey,
    modelName: model.modelName,
    prompt: testPrompt,
    ratio: '1:1',
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  let payload: unknown;
  try {
    const resp = await fetchPublicUrlSafe(spec.endpoint, {
      method: 'POST',
      headers: spec.headers,
      body: JSON.stringify(spec.body),
      signal: controller.signal,
    });
    const text = await resp.text();
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { message: text.slice(0, 240) };
    }
    if (!resp.ok) {
      const extracted = extractImageCandidateFromPayload(payload);
      throw new Error(
        extracted.errorMessage || `上游返回 HTTP ${resp.status}`
      );
    }
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('连接超时（25s），请检查 Base URL 网络连通性。');
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }

  const candidate = extractImageCandidateFromPayload(payload);
  if (candidate.url || candidate.base64) {
    return {
      latencyMs: Date.now() - startedAt,
      note: '鉴权与同步生图链路正常',
    };
  }
  if (candidate.taskId && spec.taskStatusUrlTemplate) {
    const pollUrl = await assertPublicEndpointSafe(
      spec.taskStatusUrlTemplate.replace('{taskId}', encodeURIComponent(candidate.taskId))
    );
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      const pollController = new AbortController();
      const pollTimeout = setTimeout(() => pollController.abort(), 10_000);
      let pollData: unknown;
      try {
        const pollResp = await fetchPublicUrlSafe(pollUrl, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: pollController.signal,
        });
        pollData = await pollResp.json();
      } finally {
        clearTimeout(pollTimeout);
      }
      const polled = extractImageCandidateFromPayload(pollData);
      if (polled.url || polled.base64) {
        return {
          latencyMs: Date.now() - startedAt,
          note: '鉴权与异步生图链路正常',
        };
      }
      if (polled.taskStatus === 'FAILED' || polled.taskStatus === 'CANCELED') {
        throw new Error(polled.errorMessage || '异步生图任务执行失败。');
      }
    }
    return {
      latencyMs: Date.now() - startedAt,
      note: '鉴权成功，异步生图任务已进入队列',
    };
  }
  throw new Error(candidate.errorMessage || '接口未返回有效的生图结果或任务 ID。');
}

function getLiveSkills(): StyleItem[] {
  const patchedBuiltins = STYLES.map((base) => {
    const patch = overridesStore.patches[base.id];
    if (!patch) return base;
    return {
      ...base,
      ...patch,
      recommendedKinds: patch.recommendedKinds ?? base.recommendedKinds,
      palettePreview: patch.palettePreview ?? base.palettePreview,
      sceneOverrides: patch.sceneOverrides ?? base.sceneOverrides,
    };
  });
  return [...overridesStore.custom, ...patchedBuiltins];
}

function summarizeSkills(skills: StyleItem[]) {
  const byScene: Record<PurposeKind, number> = {
    'social-card': 0,
    infographic: 0,
    comic: 0,
    'ip-character': 0,
    ecommerce: 0,
    'pure-image': 0,
  };
  for (const s of skills) {
    if (!s.enabled) continue;
    for (const k of s.recommendedKinds) {
      if (k in byScene) byScene[k] += 1;
    }
  }
  return {
    skills,
    counts: {
      total: skills.length,
      enabled: skills.filter((s) => s.enabled).length,
      handrawStyle: skills.filter((s) => s.sourceRepo === 'handraw-style').length,
      gemskills: skills.filter((s) => s.sourceRepo === 'gemskills').length,
      custom: skills.filter((s) => s.sourceRepo === 'custom').length,
      byScene,
    },
  };
}

function sanitizeCategory(raw: unknown): ConcreteStyleCategory {
  if (typeof raw === 'string' && VALID_STYLE_CATEGORIES.has(raw as ConcreteStyleCategory)) {
    return raw as ConcreteStyleCategory;
  }
  return 'fa-editorial';
}

function sanitizeSourceRepo(raw: unknown, fallback: StyleSourceRepo = 'custom'): StyleSourceRepo {
  if (raw === 'handraw-style' || raw === 'gemskills' || raw === 'custom') {
    return raw;
  }
  return fallback;
}

function sanitizeRecommendedKinds(raw: unknown): PurposeKind[] {
  if (!Array.isArray(raw)) return ['social-card', 'pure-image'];
  const clean = raw.filter(
    (k): k is PurposeKind => typeof k === 'string' && VALID_PURPOSE_KINDS.has(k as PurposeKind)
  );
  return clean.length > 0 ? clean : ['social-card', 'pure-image'];
}

function sanitizeSceneOverrides(raw: unknown): Partial<Record<PurposeKind, string>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Partial<Record<PurposeKind, string>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (VALID_PURPOSE_KINDS.has(k as PurposeKind) && typeof v === 'string' && v.trim()) {
      out[k as PurposeKind] = v.trim().slice(0, 600);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizePalette(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const hexRegex = /^#[0-9a-fA-F]{6}$/;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && hexRegex.test(item.trim())) {
      const upper = item.trim().toUpperCase();
      if (!out.includes(upper)) out.push(upper);
    }
    if (out.length >= 3) break;
  }
  return out;
}

function sanitizeStyleId(raw: unknown): string {
  const cleaned =
    typeof raw === 'string' ? raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') : '';
  if (cleaned.length >= 2 && cleaned.length <= 36) {
    return cleaned;
  }
  return `CS-${Date.now().toString().slice(-5)}`;
}

function isAiConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY;
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

async function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  const { GoogleGenAI, ThinkingLevel } = await import('@google/genai');
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  return { ai, ThinkingLevel };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));

  const adminAuth = new AdminAuthManager(ADMIN_AUTH_PATH, process.env.SESSION_SECRET);
  const userAuth = new UserAuthManager(USER_ACCOUNTS_PATH, process.env.SESSION_SECRET);
  const userWorkspaceStore = new UserWorkspaceStore(USER_WORKSPACE_PATH);
  const referralStore = new ReferralStore(REFERRALS_PATH);

  const grantReferralCredits = (params: {
    accountKey: string;
    displayName?: string;
    credits: number;
    title: string;
    detail: string;
  }): ServerUserQuota => {
    const current = getOrCreateUserQuota(params.accountKey, { displayName: params.displayName });
    if (params.credits <= 0) return current;
    const nowStr = formatServerTimestamp();
    const nextGift = Math.max(0, current.creditsGift) + params.credits;
    const nextTotal = nextGift + Math.max(0, current.creditsRedeem) + Math.max(0, current.creditsPaid);
    const updated: ServerUserQuota = {
      ...current,
      creditsGift: nextGift,
      totalCredits: nextTotal,
      lastActiveAt: nowStr,
      creditLogs: [
        {
          id: `log_ref_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          title: params.title,
          detail: params.detail,
          delta: `+${params.credits}`,
          createdAt: nowStr,
        },
        ...(current.creditLogs || []),
      ].slice(0, 60),
    };
    saveUserQuotas({
      ...userQuotasStore,
      [params.accountKey]: updated,
    });
    return updated;
  };

  const applyReferralOnRegistration = (
    rawInviteCode: unknown,
    newAccount: StoredUserAccount
  ): {
    quota: ServerUserQuota;
    referralBonus: { credits: number; inviterName: string } | null;
  } => {
    let inviteeQuota = getOrCreateUserQuota(newAccount.accountKey, {
      displayName: newAccount.displayName,
      touchLogin: true,
    });
    // Ensure new user also has their own invite code ready
    referralStore.getOrCreateCode(newAccount.accountKey);

    if (typeof rawInviteCode !== 'string' || !rawInviteCode.trim()) {
      return { quota: inviteeQuota, referralBonus: null };
    }

    const result = referralStore.recordReferralRegistration({
      inviteCode: rawInviteCode,
      inviteeAccountKey: newAccount.accountKey,
      inviteeDisplayName: newAccount.displayName,
      resolveInviter: (inviterKey) => {
        const acc = userAuth.getAccount(inviterKey);
        if (!acc) return null;
        return { displayName: acc.displayName, disabled: acc.disabled };
      },
      now: formatServerTimestamp(),
    });

    if (!result.applied) {
      return { quota: inviteeQuota, referralBonus: null };
    }

    const maskedInviter = maskDisplayNameForInvite(result.inviterDisplayName);
    const maskedInvitee = maskDisplayNameForInvite(newAccount.displayName);

    if (result.inviteeBonusCredits > 0) {
      inviteeQuota = grantReferralCredits({
        accountKey: newAccount.accountKey,
        displayName: newAccount.displayName,
        credits: result.inviteeBonusCredits,
        title: '受邀注册奖励',
        detail: `通过好友「${maskedInviter}」邀请链接注册，额外获赠 ${result.inviteeBonusCredits} 积分`,
      });
    }

    if (result.inviterRewardCredits > 0) {
      grantReferralCredits({
        accountKey: result.inviterAccountKey,
        displayName: result.inviterDisplayName,
        credits: result.inviterRewardCredits,
        title: '邀请好友注册奖励',
        detail: `好友「${maskedInvitee}」通过你的专属邀请链接完成注册，奖励 ${result.inviterRewardCredits} 积分`,
      });
    }

    return {
      quota: inviteeQuota,
      referralBonus:
        result.inviteeBonusCredits > 0
          ? { credits: result.inviteeBonusCredits, inviterName: maskedInviter }
          : null,
    };
  };

  const USER_SESSION_COOKIE = 'dn_user_session';
  const USER_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

  const extractBearerToken = (req: express.Request): string => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return '';
    return header.slice(7).trim();
  };

  const extractCookieValue = (req: express.Request, cookieName: string): string => {
    const rawCookie = req.headers.cookie;
    if (!rawCookie || typeof rawCookie !== 'string') return '';
    const prefix = `${cookieName}=`;
    for (const part of rawCookie.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        try {
          return decodeURIComponent(trimmed.slice(prefix.length));
        } catch {
          return trimmed.slice(prefix.length);
        }
      }
    }
    return '';
  };

  const isTrustedSameOriginRequest = (req: express.Request): boolean => {
    const origin = req.headers.origin;
    if (!origin || typeof origin !== 'string') {
      return true;
    }
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const forwardedHost = String(req.headers['x-forwarded-host'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const directHost = String(req.headers.host || '').trim().toLowerCase();
      return (
        (Boolean(forwardedHost) && originHost === forwardedHost) ||
        (Boolean(directHost) && originHost === directHost)
      );
    } catch {
      return false;
    }
  };

  const isHttpsOrProxiedHttps = (req: express.Request): boolean => {
    if (req.secure) return true;
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    return forwardedProto.includes('https');
  };

  const setUserSessionCookie = (req: express.Request, res: express.Response, token: string): void => {
    const attrs = [
      `${USER_SESSION_COOKIE}=${encodeURIComponent(token)}`,
      'Path=/',
      `Max-Age=${USER_SESSION_MAX_AGE_SECONDS}`,
      'HttpOnly',
    ];
    if (isHttpsOrProxiedHttps(req)) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', attrs.join('; '));
  };

  const clearUserSessionCookie = (req: express.Request, res: express.Response): void => {
    const attrs = [
      `${USER_SESSION_COOKIE}=`,
      'Path=/',
      'Max-Age=0',
      'HttpOnly',
    ];
    if (isHttpsOrProxiedHttps(req)) {
      attrs.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      attrs.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', attrs.join('; '));
  };

  const extractUserToken = (req: express.Request): { token: string; viaCookie: boolean } => {
    const bearer = extractBearerToken(req);
    if (bearer) {
      return { token: bearer, viaCookie: false };
    }
    const cookieToken = extractCookieValue(req, USER_SESSION_COOKIE);
    return { token: cookieToken, viaCookie: Boolean(cookieToken) };
  };

  const requireAdminAuth: express.RequestHandler = (req, res, next) => {
    const token = extractBearerToken(req);
    const verified = adminAuth.verifyToken(token);
    if (!verified) {
      res.status(401).json({
        code: 'ADMIN_UNAUTHORIZED',
        message: '此操作仅限已登录的管理员账号执行，请先登录管理后台。',
      });
      return;
    }
    res.locals.adminUsername = verified.sub;
    next();
  };

  const requireUserAuth: express.RequestHandler = (req, res, next) => {
    const { token, viaCookie } = extractUserToken(req);
    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
    if (viaCookie && isMutating && !isTrustedSameOriginRequest(req)) {
      res.status(403).json({ message: '跨站请求校验失败，请刷新页面后重试。' });
      return;
    }
    const verified = userAuth.verifyToken(token);
    if (!verified) {
      res.status(401).json({ message: '请先使用邮箱或手机号登录后再继续操作。' });
      return;
    }
    res.locals.userAccount = verified.account;
    next();
  };

  // Lightweight in-memory sliding-window rate limiter for auth & redeem endpoints
  const rateLimitBuckets = new Map<string, number[]>();
  const createRateLimiter = (opts: {
    keyPrefix: string;
    windowMs: number;
    max: number;
    message?: string;
  }): express.RequestHandler => {
    return (req, res, next) => {
      const ip =
        (typeof req.ip === 'string' && req.ip) ||
        req.socket?.remoteAddress ||
        'unknown';
      const bucketKey = `${opts.keyPrefix}:${ip}`;
      const now = Date.now();
      const cutoff = now - opts.windowMs;
      const existing = rateLimitBuckets.get(bucketKey);
      const active = existing ? existing.filter((ts) => ts > cutoff) : [];
      if (active.length >= opts.max) {
        const retryAfterSec = Math.max(1, Math.ceil((active[0] + opts.windowMs - now) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        res.status(429).json({
          ok: false,
          message: opts.message || `操作过于频繁，请在 ${retryAfterSec} 秒后重试。`,
        });
        return;
      }
      active.push(now);
      rateLimitBuckets.set(bucketKey, active);
      if (rateLimitBuckets.size > 2000) {
        for (const [k, stamps] of rateLimitBuckets.entries()) {
          if (stamps.length === 0 || stamps[stamps.length - 1] <= cutoff) {
            rateLimitBuckets.delete(k);
          }
        }
      }
      next();
    };
  };

  const adminLoginLimiter = createRateLimiter({
    keyPrefix: 'admin_login',
    windowMs: 10 * 60 * 1000,
    max: 20,
    message: '管理员登录尝试过于频繁，请稍后再试。',
  });
  const userAuthLimiter = createRateLimiter({
    keyPrefix: 'user_auth',
    windowMs: 10 * 60 * 1000,
    max: 30,
    message: '登录或注册请求过于频繁，请稍后再试。',
  });
  const sendCodeLimiter = createRateLimiter({
    keyPrefix: 'send_code',
    windowMs: 10 * 60 * 1000,
    max: 15,
    message: '验证码发送请求过于频繁，请稍后再试。',
  });
  const redeemLimiter = createRateLimiter({
    keyPrefix: 'redeem_code',
    windowMs: 10 * 60 * 1000,
    max: 20,
    message: '兑换码校验过于频繁，请稍后再试。',
  });

  // --- Dedicated Admin Auth Endpoints ---
  app.get('/api/admin/status', (_req, res) => {
    res.json(adminAuth.getStatus());
  });

  app.post('/api/admin/setup', adminLoginLimiter, (req, res) => {
    const { username = '', password = '' } = req.body as {
      username?: string;
      password?: string;
    };
    const result = adminAuth.claimInitialAdmin(
      typeof username === 'string' ? username : '',
      typeof password === 'string' ? password : ''
    );
    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }
    res.status(201).json({
      token: result.token,
      admin: { username: result.username, role: 'admin' as const },
    });
  });

  app.post('/api/admin/login', adminLoginLimiter, (req, res) => {
    const { username = '', password = '' } = req.body as {
      username?: string;
      password?: string;
    };
    const result = adminAuth.login(
      typeof username === 'string' ? username : '',
      typeof password === 'string' ? password : ''
    );
    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }
    res.json({
      token: result.token,
      admin: { username: result.username, role: 'admin' as const },
    });
  });

  app.get('/api/admin/me', (req, res) => {
    const token = extractBearerToken(req);
    const verified = adminAuth.verifyToken(token);
    if (!verified) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({
      authenticated: true,
      admin: { username: verified.sub, role: 'admin' as const },
    });
  });

  app.post('/api/admin/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      adminAuth.revokeToken(token);
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/password', requireAdminAuth, (req, res) => {
    const { currentPassword = '', newPassword = '' } = (req.body ?? {}) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const result = adminAuth.changePassword(
      typeof currentPassword === 'string' ? currentPassword : '',
      typeof newPassword === 'string' ? newPassword : ''
    );
    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }
    const oldToken = extractBearerToken(req);
    if (oldToken) {
      adminAuth.revokeToken(oldToken);
    }
    res.json({
      ok: true,
      token: result.token,
      admin: { username: result.username, role: 'admin' as const },
      message: '管理员密码已修改并刷新当前会话。',
    });
  });

  // --- Public System Settings & Real Email Auth Endpoints ---
  app.get('/api/settings/public', (_req, res) => {
    res.json({ settings: toPublicSystemSettings(systemSettingsStore) });
  });

  app.post('/api/auth/send-code', sendCodeLimiter, async (req, res) => {
    const { email = '', purpose = 'register' } = (req.body ?? {}) as {
      email?: string;
      purpose?: string;
    };
    if (purpose !== 'register') {
      res.status(400).json({ message: '当前仅支持注册场景发送邮箱验证码。' });
      return;
    }
    const safePurpose: VerificationPurpose = 'register';
    const emailCheck = validateEmailAddress(email);
    if (!emailCheck.ok) {
      res.status(400).json({ message: emailCheck.error || '请输入有效的邮箱地址。' });
      return;
    }

    if (!isEmailDeliveryConfigured(systemSettingsStore)) {
      res.status(503).json({
        code: 'EMAIL_SERVICE_UNCONFIGURED',
        message: '管理员尚未配置邮件发信服务，请直接使用「邮箱 + 密码」注册或登录。',
      });
      return;
    }

    if (!systemSettingsStore.allowRegistration) {
      res.status(403).json({ message: '当前站点暂未开放新用户注册。' });
      return;
    }
    const existing = userAuth.getAccountByEmail(emailCheck.normalized);
    if (existing?.disabled) {
      res.status(403).json({ message: '该账号已被管理员停用，无法重新注册。' });
      return;
    }
    if (existing?.passwordHash) {
      res.status(409).json({ message: '该邮箱已注册，请直接登录。' });
      return;
    }

    const otp = userAuth.createVerificationCode({
      email: emailCheck.normalized,
      purpose: safePurpose,
    });
    if (!otp.ok) {
      res.status(otp.status).json({
        message: otp.error,
        retryAfterSeconds: otp.retryAfterSeconds,
      });
      return;
    }

    const siteTitle = systemSettingsStore.siteName || '画语 DrawNote';
    const safeSiteTitleHtml = escapeHtml(siteTitle);
    const purposeLabel = '注册验证';
    let delivery: Awaited<ReturnType<typeof sendTransactionalEmail>>;
    try {
      delivery = await sendTransactionalEmail(systemSettingsStore, {
        to: otp.email,
        subject: `[${otp.code}] ${siteTitle} 邮箱${purposeLabel}码`,
        text: `您好，您的 ${siteTitle} 邮箱${purposeLabel}码为：${otp.code}，5 分钟内有效。如非本人操作请忽略此邮件。`,
        html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e5e2d8;border-radius:8px;"><h2 style="margin:0 0 12px;font-size:18px;color:#1f1f1d;">${safeSiteTitleHtml} · 邮箱${purposeLabel}</h2><p style="font-size:14px;color:#555;line-height:1.6;">请使用下方 6 位数字验证码完成验证（5 分钟内有效）：</p><div style="margin:20px 0;padding:14px 18px;background:#f7f5ef;border-radius:6px;font-size:28px;font-weight:700;letter-spacing:6px;color:#1f1f1d;text-align:center;">${otp.code}</div><p style="font-size:12px;color:#888;">如非本人操作，请直接忽略此邮件。</p></div>`,
      });
    } catch (err) {
      userAuth.clearVerificationCode({ email: otp.email, purpose: safePurpose });
      const reason = err instanceof Error ? err.message : '邮件服务异常';
      res.status(502).json({ message: `验证码发送失败：${reason}` });
      return;
    }

    if (!delivery.ok) {
      userAuth.clearVerificationCode({ email: otp.email, purpose: safePurpose });
      res.status(502).json({ message: delivery.message });
      return;
    }

    res.json({
      ok: true,
      expiresInSeconds: otp.expiresInSeconds,
      message: '验证码已发送至你的邮箱，请在 5 分钟内查收。',
    });
  });

  app.post('/api/auth/register', userAuthLimiter, (req, res) => {
    const {
      authType,
      email = '',
      phone = '',
      password = '',
      displayName = '',
      verificationCode = '',
      inviteCode = '',
    } = (req.body ?? {}) as {
      authType?: string;
      email?: string;
      phone?: string;
      password?: string;
      displayName?: string;
      verificationCode?: string;
      inviteCode?: string;
    };

    const isPhoneFlow =
      authType === 'phone' || (typeof phone === 'string' && phone.trim().length > 0 && !email.trim());

    if (isPhoneFlow) {
      const phoneCheck = validatePhoneNumber(phone);
      if (!phoneCheck.ok) {
        res.status(400).json({ message: phoneCheck.error || '请输入有效的 11 位手机号码。' });
        return;
      }
      const reg = userAuth.registerPhoneUser({
        phone: phoneCheck.normalized,
        password: typeof password === 'string' ? password : '',
        displayName: typeof displayName === 'string' ? displayName : '',
        allowRegistration: systemSettingsStore.allowRegistration,
      });
      if (!reg.ok) {
        res.status(reg.status).json({ message: reg.error });
        return;
      }
      const { quota, referralBonus } = applyReferralOnRegistration(inviteCode, reg.account);
      setUserSessionCookie(req, res, reg.token);
      res.status(201).json({
        ok: true,
        token: reg.token,
        user: {
          accountKey: reg.account.accountKey,
          phone: reg.account.phone,
          displayName: reg.account.displayName,
          authType: 'phone' as const,
          emailVerified: false,
        },
        quota,
        referralBonus,
      });
      return;
    }

    const emailCheck = validateEmailAddress(email);
    if (!emailCheck.ok) {
      res.status(400).json({ message: emailCheck.error || '请输入有效的邮箱地址。' });
      return;
    }

    // Pre-validate registration rules before consuming the single-use OTP
    if (!systemSettingsStore.allowRegistration) {
      res.status(403).json({ message: '当前站点暂未开放新用户注册，请联系管理员。' });
      return;
    }
    const rawPassword = typeof password === 'string' ? password : '';
    const pwCheck = validateUserPassword(rawPassword);
    if (!pwCheck.ok) {
      res.status(400).json({ message: pwCheck.error || '密码不符合要求。' });
      return;
    }
    const existingEmailAccount = userAuth.getAccount(`email:${emailCheck.normalized}`);
    if (existingEmailAccount?.disabled) {
      res.status(403).json({ message: '该账号已被管理员停用，无法重新注册。' });
      return;
    }
    if (existingEmailAccount && existingEmailAccount.passwordHash) {
      res.status(409).json({ message: '该邮箱已完成注册，请直接切换到「邮箱登录」输入密码。' });
      return;
    }

    const requireVerify =
      systemSettingsStore.requireEmailVerification && isEmailDeliveryConfigured(systemSettingsStore);
    let emailVerified = false;
    if (requireVerify) {
      const codeRes = userAuth.verifyVerificationCode({
        email: emailCheck.normalized,
        purpose: 'register',
        code: typeof verificationCode === 'string' ? verificationCode : '',
      });
      if (!codeRes.ok) {
        res.status(codeRes.status).json({ message: codeRes.error });
        return;
      }
      emailVerified = true;
    }

    const reg = userAuth.registerEmailUser({
      email: emailCheck.normalized,
      password: rawPassword,
      displayName: typeof displayName === 'string' ? displayName : '',
      emailVerified,
      allowRegistration: systemSettingsStore.allowRegistration,
    });
    if (!reg.ok) {
      res.status(reg.status).json({ message: reg.error });
      return;
    }

    const { quota, referralBonus } = applyReferralOnRegistration(inviteCode, reg.account);

    setUserSessionCookie(req, res, reg.token);
    res.status(201).json({
      ok: true,
      token: reg.token,
      user: {
        accountKey: reg.account.accountKey,
        email: reg.account.email,
        displayName: reg.account.displayName,
        authType: 'email' as const,
        emailVerified: reg.account.emailVerified,
      },
      quota,
      referralBonus,
    });
  });

  app.post('/api/auth/login', userAuthLimiter, (req, res) => {
    const {
      authType,
      email = '',
      phone = '',
      password = '',
    } = (req.body ?? {}) as {
      authType?: string;
      email?: string;
      phone?: string;
      password?: string;
    };

    const isPhoneFlow =
      authType === 'phone' || (typeof phone === 'string' && phone.trim().length > 0 && !email.trim());

    const result = isPhoneFlow
      ? userAuth.loginPhonePassword({
          phone: typeof phone === 'string' ? phone : '',
          password: typeof password === 'string' ? password : '',
        })
      : userAuth.loginEmailPassword({
          email: typeof email === 'string' ? email : '',
          password: typeof password === 'string' ? password : '',
        });

    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }

    const quota = getOrCreateUserQuota(result.account.accountKey, {
      displayName: result.account.displayName,
      touchLogin: true,
    });

    setUserSessionCookie(req, res, result.token);
    res.json({
      ok: true,
      token: result.token,
      user: {
        accountKey: result.account.accountKey,
        email: result.account.email,
        phone: result.account.phone,
        displayName: result.account.displayName,
        authType: result.account.authType === 'phone' ? 'phone' : 'email',
        emailVerified: result.account.emailVerified,
      },
      quota,
    });
  });

  app.post('/api/auth/login-code', (_req, res) => {
    res.status(403).json({
      message: '当前站点已关闭免密登录，请使用邮箱或手机号配合密码登录。',
    });
  });

  app.get('/api/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { token } = extractUserToken(req);
    const verified = userAuth.verifyToken(token);
    if (!verified) {
      res.status(200).json({ authenticated: false });
      return;
    }
    const quota = getOrCreateUserQuota(verified.account.accountKey, {
      displayName: verified.account.displayName,
    });
    res.json({
      authenticated: true,
      token,
      user: {
        accountKey: verified.account.accountKey,
        email: verified.account.email,
        phone: verified.account.phone,
        displayName: verified.account.displayName,
        authType: verified.account.authType === 'phone' ? 'phone' : 'email',
        emailVerified: verified.account.emailVerified,
      },
      quota,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const { token, viaCookie } = extractUserToken(req);
    if (viaCookie && !isTrustedSameOriginRequest(req)) {
      res.status(403).json({ message: '跨站请求校验失败。' });
      return;
    }
    if (token) {
      userAuth.revokeToken(token);
    }
    clearUserSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.post('/api/auth/change-password', (req, res) => {
    const { token, viaCookie } = extractUserToken(req);
    if (viaCookie && !isTrustedSameOriginRequest(req)) {
      res.status(403).json({ message: '跨站请求校验失败，请刷新页面后重试。' });
      return;
    }
    const verified = userAuth.verifyToken(token);
    if (!verified) {
      res.status(401).json({ message: '请先使用邮箱或手机号登录后再修改密码。' });
      return;
    }
    const { currentPassword = '', newPassword = '' } = (req.body ?? {}) as {
      currentPassword?: string;
      newPassword?: string;
    };
    const result = userAuth.changePassword({
      accountKey: verified.account.accountKey,
      currentPassword: typeof currentPassword === 'string' ? currentPassword : '',
      newPassword: typeof newPassword === 'string' ? newPassword : '',
    });
    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }
    setUserSessionCookie(req, res, result.token);
    res.json({
      ok: true,
      token: result.token,
      message: '登录密码已更新。',
    });
  });

  // --- Cloud Sync for Authenticated User Workspace (Favorites, Recent, Templates, History) ---
  app.get('/api/user/workspace', requireUserAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const workspace = userWorkspaceStore.getWorkspace(userAccount.accountKey);
    res.json({
      ok: true,
      workspace,
    });
  });

  app.put('/api/user/workspace', requireUserAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const saved = userWorkspaceStore.saveWorkspace(userAccount.accountKey, req.body ?? {});
    res.json({
      ok: true,
      workspace: saved,
    });
  });

  // --- Referral / Invite Program (+5 credits per invitee, max 5 rewarded invitees, +5 invitee bonus) ---
  app.get('/api/referrals/me', requireUserAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const summary = referralStore.getSummaryForUser(userAccount.accountKey);
    res.json({
      ok: true,
      summary,
    });
  });

  app.get('/api/referrals/resolve', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawCode = typeof req.query.code === 'string' ? req.query.code : '';
    const resolved = referralStore.resolveCode(rawCode);
    if (!resolved) {
      res.json({ ok: true, valid: false });
      return;
    }
    const inviterAccount = userAuth.getAccount(resolved.inviterAccountKey);
    if (!inviterAccount || inviterAccount.disabled) {
      res.json({ ok: true, valid: false });
      return;
    }
    res.json({
      ok: true,
      valid: true,
      inviteCode: resolved.inviteCode,
      inviterName: maskDisplayNameForInvite(inviterAccount.displayName),
      rewardPerInvite: REFERRAL_REWARD_CREDITS,
      inviteeBonus: REFERRAL_INVITEE_BONUS_CREDITS,
      maxRewardedInvitees: REFERRAL_MAX_REWARDED_INVITEES,
      inviterHasSlots: referralStore.hasRemainingRewardSlots(resolved.inviterAccountKey),
    });
  });

  // --- Alipay Credit Purchase, Order Query & Official RSA2 Webhook ---
  const fulfillPaidOrderAtomic = (params: {
    orderNo: string;
    alipayTradeNo?: string;
    paidAmountFen?: number;
  }) => {
    const idx = paymentOrdersStore.findIndex((o) => o.orderNo === params.orderNo);
    if (idx < 0) {
      return { ok: false as const, status: 404, message: '未找到对应的充值订单。' };
    }
    const order = paymentOrdersStore[idx];
    const currentQuota = getOrCreateUserQuota(order.accountKey, {
      displayName: order.displayName,
    });
    const applied = applyPaidOrderToQuota({
      order,
      quota: currentQuota,
      alipayTradeNo: params.alipayTradeNo,
      paidAmountFen: params.paidAmountFen,
    });
    if (!applied.ok) {
      return { ok: false as const, status: 400, message: applied.message };
    }
    if (!applied.alreadyPaid) {
      const nextOrders = [...paymentOrdersStore];
      nextOrders[idx] = applied.nextOrder;
      savePaymentOrders(nextOrders);
      saveUserQuotas({
        ...userQuotasStore,
        [order.accountKey]: applied.nextQuota,
      });
    }
    return {
      ok: true as const,
      alreadyPaid: applied.alreadyPaid,
      order: applied.nextOrder,
      quota: applied.nextQuota,
      message: applied.message,
    };
  };

  app.get('/api/payments/plans', (_req, res) => {
    const alipay = resolveEffectiveAlipayConfig(systemSettingsStore, process.env);
    res.json({
      plans: CREDIT_PLANS,
      alipayMode: alipay.mode,
      alipayConfigured: alipay.configured,
    });
  });

  app.get('/api/payments/orders', requireUserAuth, (_req, res) => {
    const account = res.locals.userAccount as StoredUserAccount;
    const orders = paymentOrdersStore
      .filter((o) => o.accountKey === account.accountKey)
      .slice(0, 50);
    res.json({ orders });
  });

  app.post('/api/payments/orders', requireUserAuth, (req, res) => {
    const account = res.locals.userAccount as StoredUserAccount;
    const {
      planId = '',
      isMobile = false,
      channel,
    } = (req.body ?? {}) as {
      planId?: string;
      isMobile?: boolean;
      channel?: 'wap' | 'pc';
    };
    const resolvedMobile = channel === 'wap' || (channel !== 'pc' && Boolean(isMobile));
    const alipay = resolveEffectiveAlipayConfig(systemSettingsStore, process.env);
    const created = createPaymentOrderRecord({
      accountKey: account.accountKey,
      displayName: account.displayName,
      planId: typeof planId === 'string' ? planId : '',
      mode: alipay.mode,
    });
    if (!created.ok) {
      res.status(400).json({ ok: false, message: created.message });
      return;
    }

    let payUrl: string | undefined;
    if ((alipay.mode === 'live' || alipay.mode === 'sandbox') && alipay.configured) {
      const appOrigin = resolvePublicAppOrigin({
        envAppUrl: process.env.APP_URL,
        forwardedProto: req.headers['x-forwarded-proto'],
        forwardedHost: req.headers['x-forwarded-host'],
        host: req.headers.host,
        reqProtocol: req.protocol,
      });
      const notifyUrl =
        alipay.notifyUrl || (appOrigin ? `${appOrigin}/api/payments/alipay/notify` : undefined);
      const returnUrl = appOrigin
        ? `${appOrigin}/?alipay_order=${encodeURIComponent(created.order.orderNo)}`
        : undefined;
      try {
        payUrl = buildAlipayCheckoutUrl({
          appId: alipay.appId,
          privateKey: alipay.privateKey,
          gatewayUrl: alipay.gatewayUrl,
          notifyUrl,
          returnUrl,
          order: created.order,
          isMobile: resolvedMobile,
        });
      } catch {
        res.status(500).json({
          ok: false,
          message: '支付宝应用私钥（RSA2）格式无法签名，请在管理后台检查密钥配置。',
        });
        return;
      }
    }

    savePaymentOrders([created.order, ...paymentOrdersStore].slice(0, 1000));
    res.status(201).json({
      ok: true,
      order: created.order,
      payUrl,
      mode: alipay.mode,
    });
  });

  app.post('/api/payments/orders/:orderNo/demo-complete', requireUserAuth, (req, res) => {
    const account = res.locals.userAccount as StoredUserAccount;
    const alipay = resolveEffectiveAlipayConfig(systemSettingsStore, process.env);
    if (alipay.mode !== 'demo') {
      res.status(403).json({
        ok: false,
        message: '当前站点已启用真实支付宝通道，禁止使用演示完成接口。',
      });
      return;
    }
    const orderNo = typeof req.params.orderNo === 'string' ? req.params.orderNo.trim() : '';
    const existing = paymentOrdersStore.find((o) => o.orderNo === orderNo);
    if (!existing || existing.accountKey !== account.accountKey) {
      res.status(404).json({ ok: false, message: '未找到对应的充值订单。' });
      return;
    }
    if (existing.mode !== 'demo') {
      res.status(403).json({ ok: false, message: '非演示模式订单不支持模拟完成。' });
      return;
    }
    const outcome = fulfillPaidOrderAtomic({
      orderNo,
      paidAmountFen: existing.amountFen,
    });
    if (!outcome.ok) {
      res.status(outcome.status).json({ ok: false, message: outcome.message });
      return;
    }
    res.json({
      ok: true,
      alreadyPaid: outcome.alreadyPaid,
      order: outcome.order,
      quota: outcome.quota,
      message: outcome.message,
    });
  });

  app.post('/api/payments/orders/:orderNo/sync', requireUserAuth, async (req, res) => {
    const account = res.locals.userAccount as StoredUserAccount;
    const orderNo = typeof req.params.orderNo === 'string' ? req.params.orderNo.trim() : '';
    const existing = paymentOrdersStore.find((o) => o.orderNo === orderNo);
    if (!existing || existing.accountKey !== account.accountKey) {
      res.status(404).json({ ok: false, message: '未找到对应的充值订单。' });
      return;
    }
    if (existing.status === 'paid') {
      const quota = getOrCreateUserQuota(account.accountKey);
      res.json({
        ok: true,
        paid: true,
        order: existing,
        quota,
        message: `订单已支付成功，+${existing.credits} 积分已到账。`,
      });
      return;
    }

    const alipay = resolveEffectiveAlipayConfig(systemSettingsStore, process.env);
    if ((alipay.mode === 'live' || alipay.mode === 'sandbox') && alipay.configured) {
      try {
        const queryUrl = buildAlipayTradeQueryUrl({
          appId: alipay.appId,
          privateKey: alipay.privateKey,
          gatewayUrl: alipay.gatewayUrl,
          orderNo: existing.orderNo,
        });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12_000);
        try {
          const upstream = await fetch(queryUrl, { signal: controller.signal });
          if (upstream.ok) {
            const data = (await upstream.json()) as {
              alipay_trade_query_response?: {
                code?: string;
                trade_status?: string;
                trade_no?: string;
                total_amount?: string;
              };
            };
            const trade = data.alipay_trade_query_response;
            const rawAmount = typeof trade?.total_amount === 'string' ? trade.total_amount.trim() : '';
            const paidFen = rawAmount ? Math.round(Number(rawAmount) * 100) : NaN;
            if (
              trade &&
              trade.code === '10000' &&
              (trade.trade_status === 'TRADE_SUCCESS' || trade.trade_status === 'TRADE_FINISHED') &&
              Number.isFinite(paidFen) &&
              paidFen > 0
            ) {
              const outcome = fulfillPaidOrderAtomic({
                orderNo: existing.orderNo,
                alipayTradeNo: trade.trade_no,
                paidAmountFen: paidFen,
              });
              if (outcome.ok) {
                res.json({
                  ok: true,
                  paid: true,
                  order: outcome.order,
                  quota: outcome.quota,
                  message: outcome.message,
                });
                return;
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Return pending state gracefully so user can retry polling
      }
    }

    const quota = getOrCreateUserQuota(account.accountKey);
    res.json({
      ok: true,
      paid: false,
      order: existing,
      quota,
      message: '订单暂未收到支付宝付款确认，如刚完成支付请稍候几秒再刷新。',
    });
  });

  app.post('/api/payments/alipay/notify', (req, res) => {
    const alipay = resolveEffectiveAlipayConfig(systemSettingsStore, process.env);
    if (!alipay.configured || !alipay.publicKey) {
      res.status(503).type('text/plain').send('failure');
      return;
    }

    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const params: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawBody)) {
      if (typeof v === 'string') {
        params[k] = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        params[k] = String(v);
      }
    }

    if (!verifyAlipaySignatureRsa2(params, alipay.publicKey)) {
      res.status(400).type('text/plain').send('failure');
      return;
    }
    if (params.app_id !== alipay.appId) {
      res.status(400).type('text/plain').send('failure');
      return;
    }

    const tradeStatus = params.trade_status;
    if (tradeStatus !== 'TRADE_SUCCESS' && tradeStatus !== 'TRADE_FINISHED') {
      res.status(200).type('text/plain').send('success');
      return;
    }

    const outTradeNo = params.out_trade_no?.trim() || '';
    const paidAmountFen = Math.round(Number(params.total_amount) * 100);
    if (!outTradeNo || !Number.isFinite(paidAmountFen)) {
      res.status(400).type('text/plain').send('failure');
      return;
    }

    const outcome = fulfillPaidOrderAtomic({
      orderNo: outTradeNo,
      alipayTradeNo: params.trade_no,
      paidAmountFen,
    });
    if (!outcome.ok) {
      res.status(400).type('text/plain').send('failure');
      return;
    }
    res.status(200).type('text/plain').send('success');
  });

  app.get('/api/admin/payments/orders', requireAdminAuth, (_req, res) => {
    const paidOrders = paymentOrdersStore.filter((o) => o.status === 'paid');
    const totalRevenueFen = paidOrders.reduce((sum, o) => sum + o.amountFen, 0);
    const totalCreditsSold = paidOrders.reduce((sum, o) => sum + o.credits, 0);
    res.json({
      orders: paymentOrdersStore.slice(0, 100),
      summary: {
        totalOrders: paymentOrdersStore.length,
        paidOrders: paidOrders.length,
        totalRevenueFen,
        totalRevenueYuan: (totalRevenueFen / 100).toFixed(2),
        totalCreditsSold,
        totalCreditsIssued: totalCreditsSold,
      },
    });
  });

  // --- Admin System Settings, Email Test & Config Backup ---
  app.get('/api/admin/settings', requireAdminAuth, (_req, res) => {
    res.json({
      settings: toAdminSystemSettings(systemSettingsStore),
      publicSettings: toPublicSystemSettings(systemSettingsStore),
      adminAuthStatus: adminAuth.getStatus(),
    });
  });

  app.put('/api/admin/settings', requireAdminAuth, (req, res) => {
    const patch = (req.body ?? {}) as SystemSettingsUpdateInput;
    const merged = mergeSystemSettings(systemSettingsStore, patch, formatServerTimestamp());
    if (!merged.ok) {
      res.status(400).json({ message: merged.message });
      return;
    }
    saveSystemSettings(merged.next);
    res.json({
      ok: true,
      settings: toAdminSystemSettings(systemSettingsStore),
      publicSettings: toPublicSystemSettings(systemSettingsStore),
      message: '系统与认证配置已保存并即时生效。',
    });
  });

  app.post('/api/admin/settings/test-email', requireAdminAuth, async (req, res) => {
    const { to = '' } = (req.body ?? {}) as { to?: string };
    const emailCheck = validateEmailAddress(to);
    if (!emailCheck.ok) {
      res.status(400).json({ message: emailCheck.error || '请填写有效的测试收件邮箱。' });
      return;
    }
    const siteTitle = systemSettingsStore.siteName || '画语 DrawNote';
    const safeSiteTitleHtml = escapeHtml(siteTitle);
    const delivery = await sendTransactionalEmail(systemSettingsStore, {
      to: emailCheck.normalized,
      subject: `[测试邮件] ${siteTitle} 邮件服务连通性验证`,
      text: `您好！这是一封来自 ${siteTitle} 管理后台的测试邮件。如果您收到此邮件，说明当前邮件发信服务已配置成功。发送时间：${formatServerTimestamp()}`,
      html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:20px;border:1px solid #e5e2d8;border-radius:8px;"><h2 style="margin:0 0 10px;font-size:16px;color:#1f1f1d;">${safeSiteTitleHtml} · 邮件服务测试成功</h2><p style="font-size:13px;color:#444;line-height:1.6;">收到此邮件表示管理后台配置的发信通道可正常工作，现已支持发送邮箱验证码。</p><p style="font-size:12px;color:#888;">发送时间：${formatServerTimestamp()}</p></div>`,
    });
    if (!delivery.ok) {
      res.status(422).json({ ok: false, message: delivery.message });
      return;
    }
    res.json({
      ok: true,
      message: `测试邮件已通过 ${delivery.provider.toUpperCase()} 成功发送至 ${emailCheck.normalized}。`,
    });
  });

  app.get('/api/admin/backup', requireAdminAuth, (_req, res) => {
    const envGeminiKey = process.env.GEMINI_API_KEY;
    res.json({
      exportedAt: formatServerTimestamp(),
      systemSettings: toAdminSystemSettings(systemSettingsStore),
      imageModels: imageModelsStore.map((m) => toAdminImageModel(m, envGeminiKey)),
      usersOverview: buildAdminUsersOverview(userQuotasStore, new Date(), userAuth.getAllAccounts()),
      redeemCodes: redeemCodesStore,
      paymentOrders: paymentOrdersStore.slice(0, 200),
      skillOverridesCount: {
        patched: Object.keys(overridesStore.patches).length,
        custom: overridesStore.custom.length,
      },
    });
  });

  app.get('/api/health', (_req, res) => {
    const live = getLiveSkills();
    res.json({
      ok: true,
      aiAvailable: isAiConfigured(),
      availableImageModels: getEnabledPublicImageModels(),
      publicSettings: toPublicSystemSettings(systemSettingsStore),
      skillsCount: live.length,
      layoutsCount: LAYOUTS.length,
      colorsCount: COLOR_PALETTES.length,
    });
  });

  // --- Admin Server-Side Image Model & API Key Configuration ---
  app.get('/api/admin/image-models', requireAdminAuth, (_req, res) => {
    const envGeminiKey = process.env.GEMINI_API_KEY;
    res.json({
      models: imageModelsStore.map((m) => toAdminImageModel(m, envGeminiKey)),
    });
  });

  app.post('/api/admin/image-models', requireAdminAuth, (req, res) => {
    const body = req.body as Partial<ImageModelUpsertInput>;
    const provider = sanitizeImageProvider(body.provider);
    const preset = IMAGE_PROVIDER_PRESETS[provider];
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 48) : '';
    const modelName = typeof body.modelName === 'string' ? body.modelName.trim().slice(0, 80) : '';
    if (!label || !modelName) {
      res.status(400).json({ message: '请填写模型显示名称与模型 ID（modelName）。' });
      return;
    }

    const baseUrlRaw =
      typeof body.baseUrl === 'string' && body.baseUrl.trim()
        ? body.baseUrl.trim()
        : preset.defaultBaseUrl;
    const urlCheck = validateProviderEndpointUrl(baseUrlRaw);
    if (!urlCheck.ok) {
      res.status(400).json({ message: urlCheck.error });
      return;
    }

    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const candidateId = sanitizeModelId(body.id || `${provider}-${Date.now().toString(36)}`);
    const uniqueId = imageModelsStore.some((m) => m.id === candidateId)
      ? `${candidateId}-${Math.floor(Math.random() * 90 + 10)}`
      : candidateId;

    const candidateRecord: StoredImageModelRecord = {
      id: uniqueId,
      label,
      provider,
      modelName,
      baseUrl: urlCheck.normalizedUrl,
      apiKey,
      enabled: Boolean(body.enabled),
      isDefault: Boolean(body.isDefault) || imageModelsStore.length === 0,
      supportedRatios: [...SUPPORTED_IMAGE_RATIOS],
      updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };

    const keyCheck = resolveModelKeyStatus(candidateRecord, process.env.GEMINI_API_KEY);
    if (candidateRecord.enabled && !keyCheck.effectiveKey) {
      res.status(400).json({ message: '请先填写有效的 API Key 后再启用该生图模型。' });
      return;
    }

    const nextList = candidateRecord.isDefault
      ? [candidateRecord, ...imageModelsStore.map((m) => ({ ...m, isDefault: false }))]
      : [candidateRecord, ...imageModelsStore];

    saveImageModels(nextList);
    res.status(201).json({
      model: toAdminImageModel(candidateRecord, process.env.GEMINI_API_KEY),
      models: nextList.map((m) => toAdminImageModel(m, process.env.GEMINI_API_KEY)),
      availableImageModels: getEnabledPublicImageModels(),
    });
  });

  app.put('/api/admin/image-models/:id', requireAdminAuth, (req, res) => {
    const targetId = req.params.id;
    const existing = imageModelsStore.find((m) => m.id === targetId);
    if (!existing) {
      res.status(404).json({ message: '未找到对应的生图模型配置。' });
      return;
    }

    const body = req.body as Partial<ImageModelUpsertInput> & { clearApiKey?: boolean };
    const provider =
      body.provider !== undefined ? sanitizeImageProvider(body.provider) : existing.provider;
    const preset = IMAGE_PROVIDER_PRESETS[provider];

    let normalizedBaseUrl = existing.baseUrl;
    if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
      const urlCheck = validateProviderEndpointUrl(body.baseUrl);
      if (!urlCheck.ok) {
        res.status(400).json({ message: urlCheck.error });
        return;
      }
      normalizedBaseUrl = urlCheck.normalizedUrl;
    } else if (!normalizedBaseUrl) {
      normalizedBaseUrl = preset.defaultBaseUrl;
    }

    const nextApiKey = body.clearApiKey
      ? ''
      : typeof body.apiKey === 'string' && body.apiKey.trim()
      ? body.apiKey.trim()
      : existing.apiKey;

    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled;
    const nextIsDefault = typeof body.isDefault === 'boolean' ? body.isDefault : existing.isDefault;

    const updated: StoredImageModelRecord = {
      ...existing,
      provider,
      label:
        typeof body.label === 'string' && body.label.trim()
          ? body.label.trim().slice(0, 48)
          : existing.label,
      modelName:
        typeof body.modelName === 'string' && body.modelName.trim()
          ? body.modelName.trim().slice(0, 80)
          : existing.modelName,
      baseUrl: normalizedBaseUrl,
      apiKey: nextApiKey,
      enabled: body.clearApiKey ? false : nextEnabled,
      isDefault: nextIsDefault,
      updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };

    const keyCheck = resolveModelKeyStatus(updated, process.env.GEMINI_API_KEY);
    if (updated.enabled && !keyCheck.effectiveKey) {
      res.status(400).json({ message: '请先配置服务端 API Key，再开启启用开关。' });
      return;
    }

    const nextList = imageModelsStore.map((m) => {
      if (m.id === targetId) return updated;
      return updated.isDefault ? { ...m, isDefault: false } : m;
    });

    saveImageModels(nextList);
    res.json({
      model: toAdminImageModel(updated, process.env.GEMINI_API_KEY),
      models: nextList.map((m) => toAdminImageModel(m, process.env.GEMINI_API_KEY)),
      availableImageModels: getEnabledPublicImageModels(),
    });
  });

  app.delete('/api/admin/image-models/:id', requireAdminAuth, (req, res) => {
    const targetId = req.params.id;
    if (!imageModelsStore.some((m) => m.id === targetId)) {
      res.status(404).json({ message: '未找到要删除的模型配置。' });
      return;
    }
    let nextList = imageModelsStore.filter((m) => m.id !== targetId);
    if (nextList.length > 0 && !nextList.some((m) => m.isDefault)) {
      nextList = nextList.map((m, idx) => (idx === 0 ? { ...m, isDefault: true } : m));
    }
    saveImageModels(nextList);
    res.json({
      models: nextList.map((m) => toAdminImageModel(m, process.env.GEMINI_API_KEY)),
      availableImageModels: getEnabledPublicImageModels(),
    });
  });

  app.post('/api/admin/image-models/test', requireAdminAuth, async (req, res) => {
    const body = req.body as Partial<ImageModelUpsertInput> & {
      editingId?: string;
      clearApiKey?: boolean;
    };
    const existing = body.editingId
      ? imageModelsStore.find((m) => m.id === body.editingId)
      : undefined;
    const provider = sanitizeImageProvider(body.provider ?? existing?.provider);
    const preset = IMAGE_PROVIDER_PRESETS[provider];
    const modelName =
      typeof body.modelName === 'string' && body.modelName.trim()
        ? body.modelName.trim().slice(0, 80)
        : existing?.modelName ?? '';
    if (!modelName) {
      res.status(400).json({ ok: false, message: '请先填写模型 ID（modelName）。' });
      return;
    }

    const baseUrlRaw =
      typeof body.baseUrl === 'string' && body.baseUrl.trim()
        ? body.baseUrl.trim()
        : existing?.baseUrl || preset.defaultBaseUrl;
    const urlCheck = validateProviderEndpointUrl(baseUrlRaw);
    if (!urlCheck.ok) {
      res.status(400).json({ ok: false, message: urlCheck.error });
      return;
    }

    const rawInputKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    if (body.clearApiKey && !rawInputKey) {
      res.status(400).json({
        ok: false,
        message: '当前已勾选清除 API Key，保存后该模型将无密钥并停用，无法进行连通性验证。',
      });
      return;
    }
    const candidateRecord: StoredImageModelRecord = {
      id: existing?.id ?? 'draft-test',
      label: (typeof body.label === 'string' && body.label.trim()) || existing?.label || modelName,
      provider,
      modelName,
      baseUrl: urlCheck.normalizedUrl,
      apiKey: rawInputKey || (body.clearApiKey ? '' : existing?.apiKey || ''),
      enabled: true,
      isDefault: false,
      supportedRatios: [...SUPPORTED_IMAGE_RATIOS],
    };
    const { effectiveKey } = resolveModelKeyStatus(candidateRecord, process.env.GEMINI_API_KEY);
    if (!effectiveKey) {
      res.status(400).json({ ok: false, message: '请先填写 API Key 再进行连通性验证。' });
      return;
    }

    const startedAt = Date.now();
    try {
      const result = await testImageModelConnectivity({
        model: candidateRecord,
        apiKey: effectiveKey,
      });
      res.json({
        ok: true,
        latencyMs: result.latencyMs,
        modelName: candidateRecord.modelName,
        provider: candidateRecord.provider,
        message: `连通性验证通过（耗时 ${(result.latencyMs / 1000).toFixed(1)}s · ${result.note}）`,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : '未知连接异常';
      res.status(422).json({
        ok: false,
        latencyMs: Date.now() - startedAt,
        modelName: candidateRecord.modelName,
        provider: candidateRecord.provider,
        message: `连通性验证失败：${reason}`,
      });
    }
  });

  app.post('/api/admin/image-models/:id/test', requireAdminAuth, async (req, res) => {
    const targetId = req.params.id;
    const target = imageModelsStore.find((m) => m.id === targetId);
    if (!target) {
      res.status(404).json({ ok: false, message: '未找到对应的生图模型配置。' });
      return;
    }
    const { effectiveKey } = resolveModelKeyStatus(target, process.env.GEMINI_API_KEY);
    if (!effectiveKey) {
      res.status(400).json({ ok: false, message: '该模型尚未配置 API Key，请先填写后再验证。' });
      return;
    }

    const startedAt = Date.now();
    try {
      const result = await testImageModelConnectivity({
        model: target,
        apiKey: effectiveKey,
      });
      res.json({
        ok: true,
        latencyMs: result.latencyMs,
        modelName: target.modelName,
        provider: target.provider,
        message: `连通性验证通过（耗时 ${(result.latencyMs / 1000).toFixed(1)}s · ${result.note}）`,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : '未知连接异常';
      res.status(422).json({
        ok: false,
        latencyMs: Date.now() - startedAt,
        modelName: target.modelName,
        provider: target.provider,
        message: `连通性验证失败：${reason}`,
      });
    }
  });

  // --- Admin User Usage & Redeem Code Management ---
  app.get('/api/admin/users', requireAdminAuth, (_req, res) => {
    res.json({
      overview: buildAdminUsersOverview(userQuotasStore, new Date(), userAuth.getAllAccounts()),
    });
  });

  app.post('/api/admin/users/:accountKey/credits', requireAdminAuth, (req, res) => {
    const rawParam = typeof req.params.accountKey === 'string' ? req.params.accountKey : '';
    const accountKey = sanitizeAdminAccountKey(rawParam);
    const registeredAccount = accountKey ? userAuth.getAccount(accountKey) : null;
    if (!accountKey || (!userQuotasStore[accountKey] && !registeredAccount)) {
      res.status(404).json({ message: '未找到对应的登录用户记录。' });
      return;
    }
    const currentQuota = getOrCreateUserQuota(accountKey, {
      displayName: registeredAccount?.displayName,
    });
    const body = req.body as { deltaCredits?: number; reason?: string };
    const result = adjustUserCreditsByAdmin({
      quota: currentQuota,
      deltaCredits: Number(body.deltaCredits),
      reason: typeof body.reason === 'string' ? body.reason : '',
      adminUsername: typeof res.locals.adminUsername === 'string' ? res.locals.adminUsername : 'admin',
    });
    if (!result.ok) {
      res.status(400).json({ message: result.message });
      return;
    }
    saveUserQuotas({
      ...userQuotasStore,
      [accountKey]: result.nextQuota,
    });
    res.json({
      ok: true,
      message: result.message,
      user: normalizeUserQuotaRecord(result.nextQuota),
      overview: buildAdminUsersOverview(userQuotasStore, new Date(), userAuth.getAllAccounts()),
    });
  });

  app.patch('/api/admin/users/:accountKey/status', requireAdminAuth, (req, res) => {
    const rawParam = typeof req.params.accountKey === 'string' ? req.params.accountKey : '';
    const accountKey = sanitizeAdminAccountKey(rawParam);
    if (!accountKey || (!userQuotasStore[accountKey] && !userAuth.getAccount(accountKey))) {
      res.status(404).json({ message: '未找到对应的用户记录。' });
      return;
    }
    const body = (req.body ?? {}) as { disabled?: boolean };
    const disabled = Boolean(body.disabled);
    const displayName = userQuotasStore[accountKey]?.displayName;
    userAuth.adminSetAccountDisabled({ accountKey, disabled, displayName });
    res.json({
      ok: true,
      message: disabled ? '已停用该用户账号并使其登录会话失效。' : '已重新启用该用户账号。',
      overview: buildAdminUsersOverview(userQuotasStore, new Date(), userAuth.getAllAccounts()),
    });
  });

  app.post('/api/admin/users/:accountKey/reset-password', requireAdminAuth, (req, res) => {
    const rawParam = typeof req.params.accountKey === 'string' ? req.params.accountKey : '';
    const accountKey = sanitizeAdminAccountKey(rawParam);
    if (!accountKey) {
      res.status(400).json({ message: '无效的用户标识。' });
      return;
    }
    const body = (req.body ?? {}) as { newPassword?: string };
    const result = userAuth.adminResetPassword({
      accountKey,
      newPassword: typeof body.newPassword === 'string' ? body.newPassword : '',
    });
    if (!result.ok) {
      res.status(result.status).json({ message: result.error });
      return;
    }
    res.json({
      ok: true,
      message: `已为 ${result.account.email || result.account.phone || result.account.displayName} 重置登录密码，旧会话已自动失效。`,
      overview: buildAdminUsersOverview(userQuotasStore, new Date(), userAuth.getAllAccounts()),
    });
  });

  app.get('/api/admin/redeem-codes', requireAdminAuth, (_req, res) => {
    res.json({ codes: redeemCodesStore });
  });

  app.post('/api/admin/redeem-codes', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as CreateRedeemCodesInput;
    const existingSet = new Set(redeemCodesStore.map((item) => item.code.toUpperCase()));
    const result = generateRedeemCodeBatch(
      {
        count: body.count,
        credits: body.credits,
        maxUses: body.maxUses,
        prefix: body.prefix,
        note: body.note,
        expiresAt: body.expiresAt,
        createdBy:
          typeof res.locals.adminUsername === 'string' ? res.locals.adminUsername : 'admin',
      },
      existingSet
    );
    if (!result.ok) {
      res.status(400).json({ message: result.message });
      return;
    }
    const nextList = [...result.codes, ...redeemCodesStore];
    saveRedeemCodes(nextList);
    res.status(201).json({
      created: result.codes,
      codes: nextList,
      message: `已生成 ${result.codes.length} 个兑换码（单码 +${result.codes[0].credits} 次额度）。`,
    });
  });

  app.patch('/api/admin/redeem-codes/:code', requireAdminAuth, (req, res) => {
    const targetCode = (req.params.code || '').trim().toUpperCase();
    const existing = redeemCodesStore.find((c) => c.code.toUpperCase() === targetCode);
    if (!existing) {
      res.status(404).json({ message: '未找到对应的兑换码记录。' });
      return;
    }
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      note?: string;
      expiresAt?: string;
    };
    let nextExpiresAt = existing.expiresAt;
    if (typeof body.expiresAt === 'string') {
      const trimmed = body.expiresAt.trim();
      if (!trimmed) {
        nextExpiresAt = undefined;
      } else {
        const normalized = normalizeExpiryDate(trimmed);
        if (!normalized) {
          res.status(400).json({ message: '有效期格式无效，请使用 YYYY-MM-DD 格式。' });
          return;
        }
        nextExpiresAt = normalized;
      }
    }

    const updated: RedeemCodeRecord = {
      ...existing,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : existing.enabled,
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 80) : existing.note,
      expiresAt: nextExpiresAt,
    };
    const nextList = redeemCodesStore.map((c) =>
      c.code.toUpperCase() === targetCode ? updated : c
    );
    saveRedeemCodes(nextList);
    res.json({ record: updated, codes: nextList });
  });

  app.delete('/api/admin/redeem-codes/:code', requireAdminAuth, (req, res) => {
    const targetCode = (req.params.code || '').trim().toUpperCase();
    if (!redeemCodesStore.some((c) => c.code.toUpperCase() === targetCode)) {
      res.status(404).json({ message: '未找到要删除的兑换码。' });
      return;
    }
    const nextList = redeemCodesStore.filter((c) => c.code.toUpperCase() !== targetCode);
    saveRedeemCodes(nextList);
    res.json({ ok: true, codes: nextList });
  });

  // --- Server-Side User Image Quota (Authenticated; Configurable Free Credits per User) ---
  app.get('/api/quota', requireUserAuth, (_req, res) => {
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const accountKey = userAccount.accountKey;
    if (userAuth.isAccountDisabled(accountKey)) {
      res.status(403).json({ code: 'ACCOUNT_DISABLED', message: '该账号已被管理员停用。' });
      return;
    }
    const quota = getOrCreateUserQuota(accountKey, {
      displayName: userAccount.displayName,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ quota });
  });

  app.post('/api/quota/redeem', redeemLimiter, requireUserAuth, (req, res) => {
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const accountKey = userAccount.accountKey;
    const { code = '' } = (req.body ?? {}) as { code?: string };
    if (userAuth.isAccountDisabled(accountKey)) {
      res.status(403).json({ ok: false, message: '该账号已被管理员停用，无法使用兑换码。' });
      return;
    }
    const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (!normalizedCode) {
      res.status(400).json({ ok: false, message: '请输入有效的兑换码。' });
      return;
    }

    const current = getOrCreateUserQuota(accountKey);
    const storedRecord = redeemCodesStore.find(
      (item) => item.code.toUpperCase() === normalizedCode
    );

    if (storedRecord) {
      const storedResult = redeemStoredCodeOnQuota({
        quota: current,
        codeRecord: storedRecord,
      });
      if (!storedResult.ok) {
        res.status(400).json({ ok: false, message: storedResult.message, quota: current });
        return;
      }
      saveUserQuotas({
        ...userQuotasStore,
        [accountKey]: storedResult.nextQuota,
      });
      saveRedeemCodes(
        redeemCodesStore.map((item) =>
          item.code.toUpperCase() === normalizedCode ? storedResult.nextCodeRecord : item
        )
      );
      res.json({ ok: true, message: storedResult.message, quota: storedResult.nextQuota });
      return;
    }

    const result = redeemCodeOnQuota(current, normalizedCode);
    if (!result.ok) {
      res.status(400).json({ ok: false, message: result.message, quota: current });
      return;
    }
    saveUserQuotas({
      ...userQuotasStore,
      [accountKey]: {
        ...result.nextQuota,
        lastActiveAt: formatServerTimestamp(),
      },
    });
    res.json({ ok: true, message: result.message, quota: userQuotasStore[accountKey] });
  });

  app.get('/api/generated-images/:filename', (req, res) => {
    const { filename } = req.params;
    if (!/^img_[a-zA-Z0-9_]+\.(png|jpg|webp)$/.test(filename)) {
      res.status(400).end();
      return;
    }
    const resolvedBase = path.resolve(GENERATED_IMAGES_DIR);
    const fullPath = path.resolve(resolvedBase, filename);
    if (!fullPath.startsWith(resolvedBase + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(fullPath);
  });

  // --- Skill Management Backend API (Public cached/gzipped read; Admin-only mutations) ---
  app.get('/api/skills/overrides', (req, res) => {
    sendCachedJsonResponse(req, res, getCachedOverridesResponse());
  });

  app.get('/api/skills', (req, res) => {
    sendCachedJsonResponse(req, res, getCachedSkillsResponse());
  });

  app.post('/api/skills', requireAdminAuth, (req, res) => {
    const body = req.body as Partial<StyleItem>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 48) {
      res.status(400).json({ message: '请填写 1–48 字的风格中文名称。' });
      return;
    }

    const currentAll = getLiveSkills();
    const rawId = sanitizeStyleId(body.id);
    const id = currentAll.some((s) => s.id === rawId)
      ? `${rawId}-${Math.floor(Math.random() * 90 + 10)}`
      : rawId;

    const candidateImage =
      typeof body.image === 'string' && isValidRasterImageUrl(body.image)
        ? body.image.trim()
        : STYLES[0].image;

    const newSkill: StyleItem = {
      id,
      title,
      englishName:
        typeof body.englishName === 'string' && body.englishName.trim()
          ? body.englishName.trim().slice(0, 80)
          : title,
      category: sanitizeCategory(body.category),
      sourceRepo: sanitizeSourceRepo(body.sourceRepo, 'custom'),
      enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
      featured: Boolean(body.featured),
      referenceArtist:
        typeof body.referenceArtist === 'string' && body.referenceArtist.trim()
          ? body.referenceArtist.trim().slice(0, 60)
          : undefined,
      description:
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim().slice(0, 300)
          : '自定义配置的插画风格 Skill。',
      visualTraitsCn:
        typeof body.visualTraitsCn === 'string' && body.visualTraitsCn.trim()
          ? body.visualTraitsCn.trim().slice(0, 400)
          : `${title}手绘插画质感、自然纸面肌理与克制构图`,
      visualTraitsEn:
        typeof body.visualTraitsEn === 'string' && body.visualTraitsEn.trim()
          ? body.visualTraitsEn.trim().slice(0, 400)
          : 'crafted editorial hand-drawn illustration with tactile paper grain and balanced composition',
      skillSystemPrompt:
        typeof body.skillSystemPrompt === 'string' && body.skillSystemPrompt.trim()
          ? body.skillSystemPrompt.trim().slice(0, 1200)
          : `严格遵循「${title}」的笔触材质、构图留白与自然光影秩序。`,
      negativePrompt:
        typeof body.negativePrompt === 'string' && body.negativePrompt.trim()
          ? body.negativePrompt.trim().slice(0, 400)
          : '3D渲染、塑料光泽、高饱和霓虹色、杂乱水印',
      sceneOverrides: sanitizeSceneOverrides(body.sceneOverrides),
      defaultRatio:
        typeof body.defaultRatio === 'string' && body.defaultRatio.trim()
          ? body.defaultRatio.trim()
          : '3:4',
      defaultColorId:
        typeof body.defaultColorId === 'string' &&
        COLOR_PALETTES.some((c) => c.id === body.defaultColorId)
          ? body.defaultColorId
          : 'C-10',
      recommendedKinds: sanitizeRecommendedKinds(body.recommendedKinds),
      image: candidateImage,
      palettePreview: sanitizePalette(body.palettePreview),
      updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };

    saveOverrides({
      ...overridesStore,
      custom: [newSkill, ...overridesStore.custom],
    });
    res.status(201).json({ skill: newSkill, ...summarizeSkills(getLiveSkills()) });
  });

  app.put('/api/skills/:id', requireAdminAuth, (req, res) => {
    const targetId = req.params.id;
    const all = getLiveSkills();
    const current = all.find((s) => s.id === targetId);
    if (!current) {
      res.status(404).json({ message: '未找到对应的风格 Skill 配置。' });
      return;
    }

    const patch = req.body as Partial<StyleItem>;
    if (patch.image !== undefined && !isValidRasterImageUrl(patch.image)) {
      res.status(400).json({ message: '封面图片仅支持位图格式（.jpg / .png / .webp），禁止矢量 SVG。' });
      return;
    }

    const updated: StyleItem = {
      ...current,
      title:
        typeof patch.title === 'string' && patch.title.trim()
          ? patch.title.trim().slice(0, 48)
          : current.title,
      englishName:
        typeof patch.englishName === 'string' && patch.englishName.trim()
          ? patch.englishName.trim().slice(0, 80)
          : current.englishName,
      category: patch.category !== undefined ? sanitizeCategory(patch.category) : current.category,
      sourceRepo:
        patch.sourceRepo !== undefined
          ? sanitizeSourceRepo(patch.sourceRepo, current.sourceRepo)
          : current.sourceRepo,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      featured: typeof patch.featured === 'boolean' ? patch.featured : current.featured,
      referenceArtist:
        patch.referenceArtist !== undefined
          ? typeof patch.referenceArtist === 'string' && patch.referenceArtist.trim()
            ? patch.referenceArtist.trim().slice(0, 60)
            : undefined
          : current.referenceArtist,
      description:
        typeof patch.description === 'string'
          ? patch.description.trim().slice(0, 300)
          : current.description,
      visualTraitsCn:
        typeof patch.visualTraitsCn === 'string' && patch.visualTraitsCn.trim()
          ? patch.visualTraitsCn.trim().slice(0, 400)
          : current.visualTraitsCn,
      visualTraitsEn:
        typeof patch.visualTraitsEn === 'string' && patch.visualTraitsEn.trim()
          ? patch.visualTraitsEn.trim().slice(0, 400)
          : current.visualTraitsEn,
      skillSystemPrompt:
        typeof patch.skillSystemPrompt === 'string'
          ? patch.skillSystemPrompt.trim().slice(0, 1200)
          : current.skillSystemPrompt,
      negativePrompt:
        typeof patch.negativePrompt === 'string'
          ? patch.negativePrompt.trim().slice(0, 400)
          : current.negativePrompt,
      sceneOverrides:
        patch.sceneOverrides !== undefined
          ? sanitizeSceneOverrides(patch.sceneOverrides)
          : current.sceneOverrides,
      defaultRatio:
        typeof patch.defaultRatio === 'string' && patch.defaultRatio.trim()
          ? patch.defaultRatio.trim()
          : current.defaultRatio,
      defaultColorId:
        typeof patch.defaultColorId === 'string' &&
        COLOR_PALETTES.some((c) => c.id === patch.defaultColorId)
          ? patch.defaultColorId
          : current.defaultColorId,
      recommendedKinds:
        patch.recommendedKinds !== undefined
          ? sanitizeRecommendedKinds(patch.recommendedKinds)
          : current.recommendedKinds,
      image: typeof patch.image === 'string' ? patch.image.trim() : current.image,
      palettePreview:
        patch.palettePreview !== undefined
          ? sanitizePalette(patch.palettePreview)
          : current.palettePreview,
      updatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };

    if (BUILTIN_IDS.has(targetId)) {
      saveOverrides({
        ...overridesStore,
        patches: {
          ...overridesStore.patches,
          [targetId]: updated,
        },
      });
    } else {
      saveOverrides({
        ...overridesStore,
        custom: overridesStore.custom.map((s) => (s.id === targetId ? updated : s)),
      });
    }

    res.json({ skill: updated, ...summarizeSkills(getLiveSkills()) });
  });

  app.delete('/api/skills/:id', requireAdminAuth, (req, res) => {
    const targetId = req.params.id;
    if (BUILTIN_IDS.has(targetId)) {
      res.status(400).json({ message: '内置精选风格不支持删除，可直接关闭启用开关将其从前端隐藏。' });
      return;
    }
    if (!overridesStore.custom.some((s) => s.id === targetId)) {
      res.status(404).json({ message: '未找到要删除的自定义风格 Skill。' });
      return;
    }
    saveOverrides({
      ...overridesStore,
      custom: overridesStore.custom.filter((s) => s.id !== targetId),
    });
    res.json(summarizeSkills(getLiveSkills()));
  });

  app.post('/api/skills/import', requireAdminAuth, (req, res) => {
    try {
      const { payload } = req.body as { payload?: string };
      if (!payload || typeof payload !== 'string' || !payload.trim()) {
        res.status(400).json({ message: '请粘贴有效的 JSON 或 SKILL.md 内容。' });
        return;
      }

      const parsedItems = parseImportedSkillPayload(payload);
      if (parsedItems.length === 0) {
        res.status(400).json({ message: '未在导入内容中解析到有效的风格 Skill 项。' });
        return;
      }

      const nextPatches = { ...overridesStore.patches };
      const nextCustom = [...overridesStore.custom];
      const importedIds: string[] = [];
      let importedCount = 0;
      const now = new Date().toLocaleString('zh-CN', { hour12: false });

      for (const item of parsedItems.slice(0, 30)) {
        const title = item.title?.trim();
        if (!title) continue;
        const id = sanitizeStyleId(
          item.id || `IMP-${Date.now().toString().slice(-4)}-${importedCount + 1}`
        );
        const safeImage =
          item.image && isValidRasterImageUrl(item.image) ? item.image.trim() : STYLES[0].image;

        if (BUILTIN_IDS.has(id)) {
          const base = STYLES.find((s) => s.id === id)!;
          nextPatches[id] = {
            ...base,
            ...(nextPatches[id] || {}),
            title,
            englishName: item.englishName || base.englishName,
            category: item.category ? sanitizeCategory(item.category) : base.category,
            description: item.description || base.description,
            visualTraitsCn: item.visualTraitsCn || base.visualTraitsCn,
            visualTraitsEn: item.visualTraitsEn || base.visualTraitsEn,
            skillSystemPrompt: item.skillSystemPrompt || base.skillSystemPrompt,
            negativePrompt: item.negativePrompt || base.negativePrompt,
            updatedAt: now,
          };
        } else {
          const customEntry: StyleItem = {
            id,
            title: title.slice(0, 48),
            englishName: (item.englishName || title).slice(0, 80),
            category: sanitizeCategory(item.category),
            sourceRepo: sanitizeSourceRepo(item.sourceRepo, 'custom'),
            enabled: item.enabled ?? true,
            featured: Boolean(item.featured),
            referenceArtist: item.referenceArtist,
            description: (item.description || '通过 Skill 后台导入的插画风格配置。').slice(0, 300),
            visualTraitsCn: (item.visualTraitsCn || `${title}手绘插画笔触与纸面质感`).slice(0, 400),
            visualTraitsEn: (item.visualTraitsEn || `${item.englishName || title} editorial illustration`).slice(0, 400),
            skillSystemPrompt: (
              item.skillSystemPrompt || `按照「${title}」的插画笔触与构图秩序完成画面细节。`
            ).slice(0, 1200),
            negativePrompt: (item.negativePrompt || '3D渲染、塑料光泽、高饱和霓虹色').slice(0, 400),
            defaultRatio: item.defaultRatio || '3:4',
            defaultColorId:
              item.defaultColorId && COLOR_PALETTES.some((c) => c.id === item.defaultColorId)
                ? item.defaultColorId
                : 'C-10',
            recommendedKinds: sanitizeRecommendedKinds(item.recommendedKinds),
            image: safeImage,
            palettePreview: sanitizePalette(item.palettePreview),
            updatedAt: now,
          };
          const idx = nextCustom.findIndex((c) => c.id === id);
          if (idx >= 0) {
            nextCustom[idx] = customEntry;
          } else {
            nextCustom.unshift(customEntry);
          }
        }
        importedIds.push(id);
        importedCount += 1;
      }

      if (importedCount === 0) {
        res.status(400).json({ message: '导入数据缺少 title 字段，未能入库。' });
        return;
      }

      saveOverrides({ patches: nextPatches, custom: nextCustom });
      res.json({ importedCount, importedIds, ...summarizeSkills(getLiveSkills()) });
    } catch (err) {
      const message = err instanceof Error ? err.message : '导入解析失败，请检查格式。';
      res.status(400).json({ message });
    }
  });

  app.post('/api/skills/reset', requireAdminAuth, (_req, res) => {
    saveOverrides({ patches: {}, custom: [] });
    res.json(summarizeSkills(getLiveSkills()));
  });

  // --- Prompt Generation Endpoint (reads LIVE configured Skills + Scene Rules + Scene Overrides) ---
  app.post('/api/prompts', async (req, res) => {
    try {
      const {
        draft,
        format = 'cn_natural',
        mode = 'structured',
        count: rawCount,
      } = req.body as {
        draft?: CreationDraft;
        format?: PromptFormat;
        mode?: 'ai' | 'structured';
        count?: GenerationCountOption;
      };

      if (!draft || !draft.topic || !draft.topic.trim()) {
        res.status(400).json({ message: '请先输入你想画的内容主题或文案。' });
        return;
      }

      const { token: promptToken } = extractUserToken(req);
      const verifiedPromptUser = promptToken ? userAuth.verifyToken(promptToken) : null;
      const trackedAccountKey = verifiedPromptUser?.account.accountKey ?? '';
      const safeFormat: PromptFormat =
        format === 'en_mj' || format === 'safe_style' ? format : 'cn_natural';
      const liveSkills = getLiveSkills();
      const resolvedCount = Math.min(
        resolveGenerationCount(rawCount ?? draft.batchCount),
        systemSettingsStore.maxBatchCount
      );

      if (mode === 'structured') {
        const promptItems = buildMultiPromptSeries(draft, safeFormat, resolvedCount, liveSkills);
        const combinedPrompt =
          promptItems.length > 1
            ? promptItems.map((item) => `【${item.label}】\n${item.text}`).join('\n\n---\n\n')
            : promptItems[0]?.text ?? buildStructuredPrompt(draft, safeFormat, liveSkills);
        if (trackedAccountKey) {
          recordUserPromptUsage(trackedAccountKey);
        }
        res.json({
          prompt: combinedPrompt,
          promptItems,
          count: resolvedCount,
          usedAi: false,
          format: safeFormat,
        });
        return;
      }

      const gemini = await getAiClient();
      if (!gemini) {
        res.status(503).json({
          code: 'AI_UNAVAILABLE',
          message: '当前环境未启用 AI 润色密钥，可一键使用「结构化模板生成」立即产出提示词。',
        });
        return;
      }

      const purpose = PURPOSES.find((p) => p.id === draft.kind) ?? PURPOSES[0];
      const layout =
        draft.kind === 'pure-image' || !draft.layoutId
          ? null
          : LAYOUTS.find((l) => l.id === draft.layoutId) ?? null;
      const style = draft.styleId
        ? liveSkills.find((s) => s.id === draft.styleId) ?? null
        : null;
      const primaryColor = draft.primaryColorId
        ? COLOR_PALETTES.find((c) => c.id === draft.primaryColorId) ?? null
        : null;
      const accentColors = (draft.accentColorIds || [])
        .map((id) => COLOR_PALETTES.find((c) => c.id === id))
        .filter((c): c is NonNullable<typeof c> => Boolean(c));
      const ratio = draft.ratio || style?.defaultRatio || purpose.recommendedRatio || '3:4';
      const sceneOverride = style?.sceneOverrides?.[draft.kind]?.trim();

      const formatInstruction =
        safeFormat === 'en_mj'
          ? `Output ONE cohesive, vivid, publication-ready English prompt tailored for Midjourney / Flux. Describe concrete visual composition, lighting, brushwork/material texture, and color harmony. End the prompt with "--ar ${ratio} --stylize 250". Do NOT include markdown headings or explanations.`
          : safeFormat === 'safe_style'
          ? `输出一段可直接复制的中文生图提示词（分 3–4 个自然段）。严格禁止出现任何真实艺术家/插画师人名，只用纯视觉笔触、构图、纸张材质与光影语言描述画风。不要输出任何解释或前缀。`
          : `输出一段可直接复制到即梦、豆包或 GPT-4o 使用的高质量中文自然语言生图提示词（分 3–4 个自然段）。将用户的简短想法具体化为生动的画面主体、版面文字层级、笔触质感、色彩层次与光线氛围。禁止输出内部元指令或多余解释。`;

      const uniqueSkillDelta = extractUniqueSkillDelta(style ?? undefined);
      const userBrief = [
        `用户主题/文案（最高优先级，必须忠实还原其中的所有主体、动作与环境）：${draft.topic.trim()}`,
        `用途场景：${purpose.label}（画幅 ${ratio}）`,
        `场景画面纪律：${purpose.sceneRuleCn}`,
        layout
          ? `版式要求（${layout.id} ${layout.title}）：${layout.promptStructureCn}`
          : draft.kind === 'pure-image'
          ? '版式要求：纯图无文字插画构图'
          : '版式要求：用户未锁定固定版式，请按文案字数与视觉动线自由规划构图与留白',
        style
          ? `画风（${style.id} ${style.title}）：${style.visualTraitsCn}`
          : '画风要求：用户未锁定具体画风，请顺应主题意境与场景气质自然发挥出细腻耐看的插画质感',
        uniqueSkillDelta ? `画风补充 Skill 规范：${uniqueSkillDelta}` : '',
        sceneOverride ? `该画风针对「${purpose.label}」的专项适配规则：${sceneOverride}` : '',
        style?.negativePrompt ? `规避元素（负向约束）：${style.negativePrompt}` : '',
        safeFormat === 'safe_style' || !style?.referenceArtist
          ? '参考作者：无（禁止出现人名）'
          : `美学参考气质：${style.referenceArtist}`,
        primaryColor
          ? `主色调：${primaryColor.name} (${primaryColor.englishName}, ${primaryColor.hex}) - ${primaryColor.mood}`
          : '主色调：未锁定（跟随画风原色与画面意境自然配色）',
        accentColors.length
          ? `点缀色：${accentColors.map((c) => `${c.name} (${c.hex})`).join('、')}`
          : '点缀色：无',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await gemini.ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userBrief,
        config: {
          systemInstruction: `你是 画语 DrawNote 的资深视觉导演与提示词架构师。你的任务是将用户的创作意图与应用场景画面纪律、已选定的画风 Skill 规范、版式、配色润色成真正可直接出图的专业提示词；对于用户未锁定的维度则保持自然和谐发挥。\n${formatInstruction}`,
          thinkingConfig: { thinkingLevel: gemini.ThinkingLevel.LOW },
        },
      });

      const polished = cleanPromptText(response.text ?? '');
      if (!polished) {
        res.status(502).json({
          code: 'EMPTY_AI_RESPONSE',
          message: 'AI 润色暂未返回内容，请重试或切换为结构化模板生成。',
        });
        return;
      }

      if (trackedAccountKey) {
        recordUserPromptUsage(trackedAccountKey);
      }
      res.json({ prompt: polished, usedAi: true, format: safeFormat });
    } catch (err) {
      const message = err instanceof Error ? err.message : '提示词生成失败，请稍后重试。';
      res.status(502).json({
        code: 'AI_REQUEST_FAILED',
        message: `AI 润色请求异常：${message}`,
      });
    }
  });

  const imageJobStore = new ImageJobStore();

  type SingleFrameOverride = {
    compiledPrompt?: string;
    sceneBeat?: string;
    variationLabel?: string;
    characterSheet?: string;
    seed?: number;
    inImageTexts?: InImageTextBinding[];
  };

  type PreparedImageTask = {
    accountKey: string;
    selectedModel: StoredImageModelRecord;
    effectiveKey: string;
    liveSkills: StyleItem[];
    safeFormat: PromptFormat;
    safeTextMode: ImageTextMode;
    resolvedCount: number;
    normalizedDraft: CreationDraft;
    selectedStyle: StyleItem | null;
    selectedLayout: (typeof LAYOUTS)[number] | undefined;
    purpose: (typeof PURPOSES)[number];
    ratio: string;
    reservedSources: CreditBucketSource[];
    reservedQuota: ServerUserQuota;
    singleFrameOverride?: SingleFrameOverride;
  };

  function prepareAndReserveImageTask(body: {
    accountKey?: string;
    draft?: Partial<CreationDraft>;
    modelId?: string;
    format?: PromptFormat;
    textMode?: ImageTextMode;
    count?: GenerationCountOption;
    singleFrameOverride?: SingleFrameOverride;
  }):
    | { ok: true; task: PreparedImageTask }
    | { ok: false; status: number; payload: Record<string, unknown> } {
    const {
      accountKey: rawKey,
      draft,
      modelId,
      format = 'cn_natural',
      textMode: rawTextMode,
      count: rawCount,
      singleFrameOverride: rawSingleFrameOverride,
    } = body;

    const accountKey = sanitizeAccountKey(rawKey);
    if (!accountKey) {
      return {
        ok: false,
        status: 401,
        payload: { message: '请先登录账号后再使用站内生图功能。' },
      };
    }
    if (userAuth.isAccountDisabled(accountKey)) {
      return {
        ok: false,
        status: 403,
        payload: { code: 'ACCOUNT_DISABLED', message: '该账号已被管理员停用，无法发起生图任务。' },
      };
    }
    if (!draft || typeof draft.topic !== 'string' || !draft.topic.trim()) {
      return {
        ok: false,
        status: 400,
        payload: { message: '请先填写想画的主题或文案内容。' },
      };
    }

    const enabledModels = imageModelsStore.filter((m) => {
      if (!m.enabled) return false;
      const { effectiveKey } = resolveModelKeyStatus(m, process.env.GEMINI_API_KEY);
      return Boolean(effectiveKey);
    });

    const selectedModel =
      (modelId ? enabledModels.find((m) => m.id === modelId) : undefined) ??
      enabledModels.find((m) => m.isDefault) ??
      enabledModels[0];

    if (!selectedModel) {
      return {
        ok: false,
        status: 503,
        payload: {
          code: 'IMAGE_MODEL_UNCONFIGURED',
          message: '管理员尚未配置并启用生图模型 Key，请先在后台「生图模型与 Key」完成配置。',
        },
      };
    }

    const { effectiveKey } = resolveModelKeyStatus(selectedModel, process.env.GEMINI_API_KEY);
    if (!effectiveKey) {
      return {
        ok: false,
        status: 503,
        payload: {
          code: 'IMAGE_MODEL_UNCONFIGURED',
          message: '所选生图模型未配置有效 API Key。',
        },
      };
    }

    const liveSkills = getLiveSkills();
    const safeFormat: PromptFormat =
      format === 'en_mj' || format === 'safe_style' ? format : 'cn_natural';
    const safeKind: PurposeKind =
      draft.kind && VALID_PURPOSE_KINDS.has(draft.kind) ? draft.kind : 'social-card';
    const rawCandidateMode = rawTextMode ?? draft.textMode;
    const safeTextMode: ImageTextMode = normalizeImageTextMode(
      rawCandidateMode === 'overlay' ||
        rawCandidateMode === 'ai-title' ||
        rawCandidateMode === 'no-text'
        ? rawCandidateMode
        : undefined,
      safeKind
    );
    const singleFrameOverride: SingleFrameOverride | undefined =
      rawSingleFrameOverride &&
      typeof rawSingleFrameOverride === 'object' &&
      (typeof rawSingleFrameOverride.compiledPrompt === 'string' ||
        typeof rawSingleFrameOverride.sceneBeat === 'string')
        ? {
            compiledPrompt:
              typeof rawSingleFrameOverride.compiledPrompt === 'string'
                ? rawSingleFrameOverride.compiledPrompt.trim().slice(0, 3500) || undefined
                : undefined,
            sceneBeat:
              typeof rawSingleFrameOverride.sceneBeat === 'string'
                ? rawSingleFrameOverride.sceneBeat.trim().slice(0, 800) || undefined
                : undefined,
            variationLabel:
              typeof rawSingleFrameOverride.variationLabel === 'string'
                ? rawSingleFrameOverride.variationLabel.trim().slice(0, 60) || undefined
                : undefined,
            characterSheet:
              typeof rawSingleFrameOverride.characterSheet === 'string'
                ? rawSingleFrameOverride.characterSheet.trim().slice(0, 500) || undefined
                : undefined,
            seed:
              typeof rawSingleFrameOverride.seed === 'number' &&
              Number.isFinite(rawSingleFrameOverride.seed)
                ? Math.max(1, Math.floor(rawSingleFrameOverride.seed))
                : undefined,
            inImageTexts: Array.isArray(rawSingleFrameOverride.inImageTexts)
              ? rawSingleFrameOverride.inImageTexts
                  .filter(
                    (x): x is InImageTextBinding =>
                      Boolean(x && typeof x === 'object' && typeof x.text === 'string' && x.text.trim())
                  )
                  .map((x) => ({
                    text: x.text.trim().slice(0, 120),
                    placement:
                      typeof x.placement === 'string' && x.placement.trim()
                        ? x.placement.trim().slice(0, 80)
                        : '画面视觉焦点区',
                    styleHint:
                      typeof x.styleHint === 'string' && x.styleHint.trim()
                        ? x.styleHint.trim().slice(0, 80)
                        : undefined,
                  }))
                  .slice(0, 6)
              : undefined,
          }
        : undefined;

    const resolvedCount = singleFrameOverride
      ? 1
      : Math.min(
          resolveGenerationCount(rawCount ?? draft.batchCount),
          systemSettingsStore.maxBatchCount
        );

    const normalizedDraft: CreationDraft = {
      kind: safeKind,
      topic: draft.topic.trim(),
      characterAnchor:
        typeof draft.characterAnchor === 'string' && draft.characterAnchor.trim()
          ? draft.characterAnchor.trim().slice(0, 180)
          : undefined,
      customImageText:
        typeof draft.customImageText === 'string' && draft.customImageText.trim()
          ? draft.customImageText.trim().slice(0, 140)
          : undefined,
      layoutId: typeof draft.layoutId === 'string' ? draft.layoutId : '',
      styleId: typeof draft.styleId === 'string' ? draft.styleId : '',
      primaryColorId: typeof draft.primaryColorId === 'string' ? draft.primaryColorId : '',
      accentColorIds: Array.isArray(draft.accentColorIds)
        ? draft.accentColorIds.filter((x): x is string => typeof x === 'string')
        : [],
      ratio: typeof draft.ratio === 'string' ? draft.ratio : '3:4',
      textMode: safeTextMode,
      batchCount: singleFrameOverride ? 1 : (rawCount ?? draft.batchCount),
    };
    const selectedStyle = normalizedDraft.styleId
      ? liveSkills.find((s) => s.id === normalizedDraft.styleId) ?? null
      : null;
    const selectedLayout =
      normalizedDraft.kind !== 'pure-image' && normalizedDraft.layoutId
        ? LAYOUTS.find((l) => l.id === normalizedDraft.layoutId)
        : undefined;
    const purpose = PURPOSES.find((p) => p.id === normalizedDraft.kind) ?? PURPOSES[0];
    const ratio =
      normalizedDraft.ratio || selectedStyle?.defaultRatio || purpose.recommendedRatio || '3:4';

    // Reserve N credits synchronously BEFORE starting async work
    const currentQuota = getOrCreateUserQuota(accountKey);
    const reservation = reserveCredits(
      currentQuota,
      resolvedCount,
      singleFrameOverride
        ? `${selectedModel.label}（单张重绘）`
        : selectedModel.label
    );
    if (!reservation.ok) {
      return {
        ok: false,
        status: 402,
        payload: {
          code: 'QUOTA_EXHAUSTED',
          message: reservation.error,
          quota: currentQuota,
        },
      };
    }
    saveUserQuotas({
      ...userQuotasStore,
      [accountKey]: reservation.nextQuota,
    });

    return {
      ok: true,
      task: {
        accountKey,
        selectedModel,
        effectiveKey,
        liveSkills,
        safeFormat,
        safeTextMode,
        resolvedCount,
        normalizedDraft,
        selectedStyle,
        selectedLayout,
        purpose,
        ratio,
        reservedSources: reservation.sources,
        reservedQuota: reservation.nextQuota,
        singleFrameOverride,
      },
    };
  }

  const activeJobAbortControllers = new Map<string, AbortController>();

  async function executePreparedImageTask(
    task: PreparedImageTask,
    onProgress?: (
      stage: Exclude<ImageJobStage, 'completed' | 'failed' | 'cancelled'>,
      stageText: string,
      completedCount?: number
    ) => void,
    shouldCancel?: () => boolean,
    abortSignal?: AbortSignal
  ): Promise<
    | { ok: true; payload: Record<string, unknown>; quota: ServerUserQuota }
    | { ok: false; message: string; quota: ServerUserQuota; refunded: boolean; cancelled?: boolean }
  > {
    const {
      accountKey,
      selectedModel,
      effectiveKey,
      liveSkills,
      safeFormat,
      safeTextMode,
      resolvedCount,
      normalizedDraft,
      selectedStyle,
      selectedLayout,
      purpose,
      ratio,
      reservedSources,
      singleFrameOverride,
    } = task;

    const isCancelled = () => Boolean(abortSignal?.aborted || shouldCancel?.());

    const refundOnCancel = (): {
      ok: false;
      message: string;
      quota: ServerUserQuota;
      refunded: boolean;
      cancelled: true;
    } => {
      const latest = getOrCreateUserQuota(accountKey);
      const refunded = refundCredits(latest, reservedSources, '手动中止生图任务，已自动退回额度');
      saveUserQuotas({
        ...userQuotasStore,
        [accountKey]: refunded,
      });
      return {
        ok: false,
        message: `任务已中止，已自动退回 ${reservedSources.length} 次额度。`,
        quota: refunded,
        refunded: true,
        cancelled: true,
      };
    };

    try {
      if (isCancelled()) {
        return refundOnCancel();
      }

      let directorPlan: VisualDirectorPlan | null = null;
      if (!singleFrameOverride) {
        onProgress?.('director', '正在解析主题并规划分镜与版式构图…', 0);
        directorPlan = await runVisualDirector({
          model: selectedModel,
          apiKey: effectiveKey,
          draft: normalizedDraft,
          purpose,
          layout: selectedLayout,
          style: selectedStyle ?? undefined,
          count: resolvedCount,
          textMode: safeTextMode,
          abortSignal,
        });
      }

      if (isCancelled()) {
        return refundOnCancel();
      }

      const resolvedCharacterSheet =
        singleFrameOverride?.characterSheet ||
        directorPlan?.characterSheet ||
        normalizedDraft.characterAnchor ||
        undefined;
      // For single-frame regeneration, nudge seed slightly so the frame produces a fresh variation while keeping characterSheet & prompt anchored
      const batchSeed = singleFrameOverride?.seed
        ? ((singleFrameOverride.seed + Math.floor(Math.random() * 97) + 1) % 2147483640) || generateBatchSeed()
        : generateBatchSeed();

      const promptItems = buildMultiPromptSeries(
        normalizedDraft,
        safeFormat,
        resolvedCount,
        liveSkills
      );
      const promptText =
        promptItems.length > 1
          ? promptItems.map((item) => `【${item.label}】\n${item.text}`).join('\n\n---\n\n')
          : promptItems[0]?.text ?? buildStructuredPrompt(normalizedDraft, safeFormat, liveSkills);

      const compiledSpecs = singleFrameOverride
        ? (() => {
            const baseSpec = buildImageGenerationSpec({
              draft: normalizedDraft,
              textMode: safeTextMode,
              stylesOverride: liveSkills,
              layoutsOverride: LAYOUTS,
              provider: selectedModel.provider,
              variationIndex: 0,
              totalCount: 1,
              characterSheet: resolvedCharacterSheet,
              directedSceneDescription: singleFrameOverride.sceneBeat,
              directedFrameLabel: singleFrameOverride.variationLabel,
              directedTextBindings:
                safeTextMode === 'ai-title' ? singleFrameOverride.inImageTexts : undefined,
              allowPromptExtend: false,
            });
            return [
              {
                ...baseSpec,
                compiledPrompt: singleFrameOverride.compiledPrompt || baseSpec.compiledPrompt,
                variationLabel: singleFrameOverride.variationLabel || baseSpec.variationLabel,
                inImageTexts: singleFrameOverride.inImageTexts ?? baseSpec.inImageTexts,
              },
            ];
          })()
        : Array.from({ length: resolvedCount }, (_, idx) => {
            const directedFrame = directorPlan?.frames[idx];
            return buildImageGenerationSpec({
              draft: normalizedDraft,
              textMode: safeTextMode,
              stylesOverride: liveSkills,
              layoutsOverride: LAYOUTS,
              provider: selectedModel.provider,
              variationIndex: idx,
              totalCount: resolvedCount,
              characterSheet: resolvedCharacterSheet,
              directedSceneDescription: directedFrame?.sceneDescription,
              directedCameraComposition: directedFrame?.cameraAndComposition,
              directedVisualMood: directorPlan?.visualMood,
              directedFrameLabel: directedFrame?.label,
              directedTextBindings:
                safeTextMode === 'ai-title' ? directedFrame?.inImageTexts : undefined,
              allowPromptExtend: false,
            });
          });

      onProgress?.(
        'generating',
        singleFrameOverride
          ? `正在使用「${selectedModel.label}」重绘「${singleFrameOverride.variationLabel || '当前画面'}」…`
          : resolvedCount > 1
          ? `正在调用「${selectedModel.label}」并行绘制 ${resolvedCount} 张成片…`
          : `正在调用「${selectedModel.label}」绘制成片…`,
        0
      );

      let completedCounter = 0;
      const settled = await Promise.allSettled(
        compiledSpecs.map(async (spec, idx) => {
          const { buffer, mimeType } = await callUpstreamImageProvider({
            model: selectedModel,
            apiKey: effectiveKey,
            prompt: spec.compiledPrompt,
            ratio,
            negativePrompt: spec.negativePrompt,
            seed: batchSeed,
            promptExtend: spec.promptExtend,
            abortSignal,
          });
          if (isCancelled()) {
            throw new Error('JOB_CANCELLED');
          }
          const imageUrl = await persistGeneratedImageBuffer(buffer, mimeType);
          completedCounter += 1;
          onProgress?.(
            'downloading',
            resolvedCount > 1
              ? `已完成 ${completedCounter}/${resolvedCount} 张，正在保存成片…`
              : '画作已生成，正在保存高清成片…',
            completedCounter
          );
          const item: GeneratedImageItem = {
            imageUrl,
            compiledPrompt: spec.compiledPrompt,
            overlayConfig: spec.overlayConfig,
            variationLabel: spec.variationLabel,
            sceneBeat: singleFrameOverride?.sceneBeat || directorPlan?.frames[idx]?.sceneDescription,
            inImageTexts: spec.inImageTexts,
          };
          return item;
        })
      );

      if (isCancelled()) {
        return refundOnCancel();
      }

      const succeeded: GeneratedImageItem[] = [];
      const failedReasons: string[] = [];
      for (const result of settled) {
        if (result.status === 'fulfilled') {
          succeeded.push(result.value);
        } else {
          failedReasons.push(
            result.reason instanceof Error ? result.reason.message : '单张生图调用失败'
          );
        }
      }

      if (succeeded.length === 0) {
        throw new Error(failedReasons[0] || '生图服务调用失败');
      }

      // Partial failure: refund failed slot credits automatically
      const failedCount = resolvedCount - succeeded.length;
      if (failedCount > 0) {
        const latestBeforeRefund = getOrCreateUserQuota(accountKey);
        const refundSlice = reservedSources.slice(succeeded.length);
        const refundedQuota = refundCredits(
          latestBeforeRefund,
          refundSlice,
          `批量生图中有 ${failedCount} 张失败，已自动退回`
        );
        saveUserQuotas({
          ...userQuotasStore,
          [accountKey]: refundedQuota,
        });
      }

      // Record successful generated image count & lastActiveAt
      const currentAfterGen = getOrCreateUserQuota(accountKey);
      const stampedQuota: ServerUserQuota = {
        ...currentAfterGen,
        imageSuccessCount:
          Math.max(0, Number(currentAfterGen.imageSuccessCount) || 0) + succeeded.length,
        lastActiveAt: formatServerTimestamp(),
      };
      saveUserQuotas({
        ...userQuotasStore,
        [accountKey]: stampedQuota,
      });

      const firstSpec = compiledSpecs[0];
      const latestQuota = stampedQuota;
      return {
        ok: true,
        quota: latestQuota,
        payload: {
          imageUrl: succeeded[0].imageUrl,
          images: succeeded,
          count: succeeded.length,
          requestedCount: resolvedCount,
          promptText,
          promptItems,
          compiledPrompt: succeeded[0].compiledPrompt,
          characterSheet: resolvedCharacterSheet,
          usedVisualDirector: Boolean(directorPlan),
          seed: batchSeed,
          textMode: firstSpec.textMode,
          extractedCopy: firstSpec.extracted,
          overlayConfig: succeeded[0].overlayConfig,
          modelId: selectedModel.id,
          modelLabel: selectedModel.label,
          provider: selectedModel.provider,
          ratio,
          quota: latestQuota,
        },
      };
    } catch (err) {
      if (isCancelled() || (err instanceof Error && err.message === 'JOB_CANCELLED')) {
        return refundOnCancel();
      }
      const reason = err instanceof Error ? err.message : '生图服务调用失败';
      const latest = getOrCreateUserQuota(accountKey);
      const refunded = refundCredits(latest, reservedSources, reason);
      saveUserQuotas({
        ...userQuotasStore,
        [accountKey]: refunded,
      });
      return {
        ok: false,
        message: `生图失败（已自动退回 ${reservedSources.length} 次额度）：${reason}`,
        quota: refunded,
        refunded: true,
      };
    }
  }

  // --- Async Job-Based Image Generation (Authenticated; Prevents Reverse-Proxy Long-POST Drops) ---
  app.post('/api/images/jobs', requireUserAuth, (req, res) => {
    try {
      const userAccount = res.locals.userAccount as StoredUserAccount;
      const prepared = prepareAndReserveImageTask({
        ...(req.body ?? {}),
        accountKey: userAccount.accountKey,
      });
      if (!prepared.ok) {
        res.status(prepared.status).json(prepared.payload);
        return;
      }

      const { task } = prepared;
      const job = imageJobStore.createJob({
        accountKey: task.accountKey,
        totalCount: task.resolvedCount,
        modelLabel: task.selectedModel.label,
        ratio: task.ratio,
        textMode: task.safeTextMode,
        quota: task.reservedQuota,
      });

      const jobAbortController = new AbortController();
      activeJobAbortControllers.set(job.jobId, jobAbortController);

      // Kick off background generation without holding the HTTP connection open
      void executePreparedImageTask(
        task,
        (stage, stageText, completedCount) => {
          imageJobStore.updateProgress(job.jobId, { stage, stageText, completedCount });
        },
        () => imageJobStore.isCancelled(job.jobId),
        jobAbortController.signal
      )
        .then((outcome) => {
          if (outcome.ok) {
            const completed = imageJobStore.completeJob(job.jobId, outcome.payload, outcome.quota);
            if (!completed && imageJobStore.isCancelled(job.jobId)) {
              const succeededCount =
                typeof outcome.payload.count === 'number' && outcome.payload.count > 0
                  ? Math.min(outcome.payload.count, task.reservedSources.length)
                  : task.reservedSources.length;
              const remainingToRefund = task.reservedSources.slice(0, succeededCount);
              const latest = getOrCreateUserQuota(task.accountKey);
              const refunded = refundCredits(
                {
                  ...latest,
                  imageSuccessCount: Math.max(
                    0,
                    (Number(latest.imageSuccessCount) || 0) - succeededCount
                  ),
                },
                remainingToRefund,
                '已手动中止生图任务（任务收尾阶段取消），已自动退回额度'
              );
              saveUserQuotas({
                ...userQuotasStore,
                [task.accountKey]: refunded,
              });
              imageJobStore.failJob(job.jobId, {
                error: `已中止生图任务（已自动退回 ${remainingToRefund.length} 次额度）`,
                errorCode: 'JOB_CANCELLED',
                refunded: true,
                quota: refunded,
              });
            }
          } else {
            imageJobStore.failJob(job.jobId, {
              error: outcome.message,
              errorCode: outcome.cancelled ? 'JOB_CANCELLED' : 'IMAGE_GENERATION_FAILED',
              refunded: outcome.refunded,
              quota: outcome.quota,
            });
          }
        })
        .catch((unexpectedErr) => {
          const reason =
            unexpectedErr instanceof Error ? unexpectedErr.message : '后台生图任务异常终止';
          const latest = getOrCreateUserQuota(task.accountKey);
          const refunded = refundCredits(latest, task.reservedSources, reason);
          saveUserQuotas({
            ...userQuotasStore,
            [task.accountKey]: refunded,
          });
          imageJobStore.failJob(job.jobId, {
            error: `生图失败（已自动退回 ${task.reservedSources.length} 次额度）：${reason}`,
            errorCode: 'IMAGE_GENERATION_ERROR',
            refunded: true,
            quota: refunded,
          });
        })
        .finally(() => {
          activeJobAbortControllers.delete(job.jobId);
        });

      res.setHeader('Cache-Control', 'no-store');
      res.status(202).json({
        jobId: job.jobId,
        status: job.status,
        stage: job.stage,
        stageText: job.stageText,
        completedCount: job.completedCount,
        totalCount: job.totalCount,
        modelLabel: job.modelLabel,
        quota: task.reservedQuota,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : '生图任务创建失败';
      res.status(500).json({
        code: 'IMAGE_JOB_CREATE_ERROR',
        message: `生图任务提交异常：${reason}`,
      });
    }
  });

  app.post('/api/images/jobs/:jobId/cancel', requireUserAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const accountKey = userAccount.accountKey;
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    if (!jobId) {
      res.status(400).json({ message: '缺少有效的任务中止参数。' });
      return;
    }
    const cancelled = imageJobStore.cancelJob(jobId, accountKey);
    if (!cancelled) {
      res.status(404).json({ code: 'JOB_NOT_FOUND', message: '未找到可中止的生图任务。' });
      return;
    }
    const controller = activeJobAbortControllers.get(jobId);
    if (controller) {
      controller.abort();
      activeJobAbortControllers.delete(jobId);
    }
    res.json({
      ok: true,
      jobId: cancelled.jobId,
      status: cancelled.status,
      stage: cancelled.stage,
      stageText: cancelled.stageText,
    });
  });

  app.get('/api/images/jobs/:jobId', requireUserAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const userAccount = res.locals.userAccount as StoredUserAccount;
    const accountKey = userAccount.accountKey;
    const jobId = typeof req.params.jobId === 'string' ? req.params.jobId.trim() : '';
    if (!jobId) {
      res.status(400).json({ message: '缺少有效的任务查询参数。' });
      return;
    }
    const job = imageJobStore.getJob(jobId, accountKey);
    if (!job) {
      res.status(404).json({
        code: 'JOB_NOT_FOUND',
        message: '生图任务已过期或服务刚刚重启，请重新点击「生成图片」。',
      });
      return;
    }
    res.json({
      jobId: job.jobId,
      status: job.status,
      stage: job.stage,
      stageText: job.stageText,
      completedCount: job.completedCount,
      totalCount: job.totalCount,
      modelLabel: job.modelLabel,
      quota: job.quota,
      result: job.status === 'completed' ? job.result : undefined,
      error: job.status === 'failed' || job.status === 'cancelled' ? job.error : undefined,
      errorCode: job.status === 'failed' || job.status === 'cancelled' ? job.errorCode : undefined,
      refunded: job.status === 'failed' || job.status === 'cancelled' ? job.refunded : undefined,
    });
  });

  // --- Synchronous Compatibility Endpoint (Authenticated; 5-Credit Quota + Admin Key + 1-4 Batch Count) ---
  app.post('/api/images/generate', requireUserAuth, async (req, res) => {
    try {
      const userAccount = res.locals.userAccount as StoredUserAccount;
      const prepared = prepareAndReserveImageTask({
        ...(req.body ?? {}),
        accountKey: userAccount.accountKey,
      });
      if (!prepared.ok) {
        res.status(prepared.status).json(prepared.payload);
        return;
      }
      const outcome = await executePreparedImageTask(prepared.task);
      if (!outcome.ok) {
        res.status(422).json({
          code: 'IMAGE_GENERATION_FAILED',
          message: outcome.message,
          refunded: outcome.refunded,
          quota: outcome.quota,
        });
        return;
      }
      res.json(outcome.payload);
    } catch (err) {
      const reason = err instanceof Error ? err.message : '生图服务调用失败';
      res.status(500).json({
        code: 'IMAGE_GENERATION_ERROR',
        message: `生图请求处理异常：${reason}`,
      });
    }
  });

  // Long-lived browser caching for immutable catalog thumbnails and artworks (speeds up repeat mobile loads)
  app.use((req, res, next) => {
    if (
      req.method === 'GET' &&
      (req.path.startsWith('/assets/thumbs/') ||
        req.path.startsWith('/assets/aistudio/') ||
        req.path.startsWith('/src/assets/images/'))
    ) {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    }
    next();
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, message: '请求的接口路径不存在。' });
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '7d',
        etag: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vitePromise = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: {
            middlewareMode: true,
            hmr: disableHmr ? false : undefined,
            ws: disableHmr ? false : undefined,
            watch: disableHmr
              ? null
              : {
                  ignored: [
                    '**/data/**',
                    '**/dist/**',
                    '**/public/assets/**',
                    '**/src/assets/images/**',
                  ],
                },
          },
          appType: 'spa',
        })
      )
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        process.exit(1);
      });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });

    app.use('*', async (req, res, next) => {
      try {
        const vite = await vitePromise;
        const templatePath = path.resolve(__dirname, 'index.html');
        let html = fs.readFileSync(templatePath, 'utf-8');
        html = await vite.transformIndexHtml(req.originalUrl, html);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (e) {
        next(e);
      }
    });

    const server = app.listen(PORT, HOST, () => {
      console.log(`Handraw server running at http://${HOST}:${PORT}`);
    });

    server.on('error', (err) => {
      console.error(`Failed to bind server on ${HOST}:${PORT}:`, err);
      process.exit(1);
    });

    const shutdown = () => {
      server.close(() => {
        void vitePromise
          .then((vite) => vite.close())
          .catch(() => {})
          .finally(() => process.exit(0));
      });
      setTimeout(() => process.exit(0), 2500).unref();
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    return;
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`Handraw server running at http://${HOST}:${PORT}`);
  });

  server.on('error', (err) => {
    console.error(`Failed to bind server on ${HOST}:${PORT}:`, err);
    process.exit(1);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2500).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer();
