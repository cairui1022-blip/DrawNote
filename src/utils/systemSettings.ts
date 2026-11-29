import {
  ALIPAY_LIVE_GATEWAY,
  ALIPAY_SANDBOX_GATEWAY,
  validateAlipayGatewayUrl,
  validateOptionalHttpsUrl,
  type EffectiveAlipayRuntimeConfig,
} from './alipayPayment.ts';
import { isPrivateOrLoopbackIp, maskApiKey } from './imageProviders.ts';
import type {
  AdminSystemSettings,
  AlipayMode,
  AuthMethod,
  EmailProviderType,
  PublicSystemSettings,
  SystemSettingsUpdateInput,
} from '../types.ts';

export interface StoredSystemSettings {
  siteName: string;
  defaultAuthTab: AuthMethod;
  allowRegistration: boolean;
  allowGuestUsernameLogin: boolean;
  requireEmailVerification: boolean;
  defaultFreeCredits: number;
  maxBatchCount: number;
  announcementEnabled: boolean;
  announcementText: string;
  emailProvider: EmailProviderType;
  emailFromName: string;
  emailFromAddress: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  resendApiKey: string;
  alipayMode: AlipayMode;
  alipayAppId: string;
  alipayGatewayUrl: string;
  alipayNotifyUrl: string;
  alipayPrivateKey: string;
  alipayPublicKey: string;
  updatedAt?: string;
}

export function createDefaultSystemSettings(): StoredSystemSettings {
  return {
    siteName: '画语 DrawNote',
    defaultAuthTab: 'email',
    allowRegistration: true,
    allowGuestUsernameLogin: false,
    requireEmailVerification: false,
    defaultFreeCredits: 5,
    maxBatchCount: 4,
    announcementEnabled: false,
    announcementText: '',
    emailProvider: 'none',
    emailFromName: '画语 DrawNote',
    emailFromAddress: '',
    smtpHost: '',
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: '',
    smtpPass: '',
    resendApiKey: '',
    alipayMode: 'demo',
    alipayAppId: '',
    alipayGatewayUrl: ALIPAY_LIVE_GATEWAY,
    alipayNotifyUrl: '',
    alipayPrivateKey: '',
    alipayPublicKey: '',
  };
}

export function sanitizeEmailProvider(raw: unknown): EmailProviderType {
  if (raw === 'smtp' || raw === 'resend') return raw;
  return 'none';
}

export function sanitizeAlipayMode(raw: unknown): AlipayMode {
  if (raw === 'live' || raw === 'sandbox' || raw === 'demo') return raw;
  return 'demo';
}

export function validateSmtpHostSafe(host: string): { ok: boolean; normalized: string; error?: string } {
  const normalized = host.trim().toLowerCase();
  if (!normalized) {
    return { ok: false, normalized: '', error: '请填写 SMTP 服务器主机地址（如 smtp.qq.com）。' };
  }
  if (normalized.length > 120 || !/^[a-z0-9.-]+$/.test(normalized)) {
    return { ok: false, normalized, error: 'SMTP 服务器主机地址格式无效。' };
  }
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal') ||
    isPrivateOrLoopbackIp(normalized)
  ) {
    return { ok: false, normalized, error: '禁止配置本地回环或内网地址作为 SMTP 服务器。' };
  }
  return { ok: true, normalized };
}

export function isEmailDeliveryConfigured(settings: StoredSystemSettings): boolean {
  if (settings.emailProvider === 'smtp') {
    const hostCheck = validateSmtpHostSafe(settings.smtpHost);
    return Boolean(
      hostCheck.ok &&
        settings.smtpUser.trim() &&
        settings.smtpPass.trim() &&
        settings.smtpPort >= 1 &&
        settings.smtpPort <= 65535
    );
  }
  if (settings.emailProvider === 'resend') {
    return Boolean(settings.resendApiKey.trim() && settings.emailFromAddress.trim());
  }
  return false;
}

export function resolveEffectiveAlipayConfig(
  settings: StoredSystemSettings,
  env: Record<string, string | undefined> = process.env
): EffectiveAlipayRuntimeConfig {
  const envAppId = (env.ALIPAY_APP_ID ?? '').trim();
  const envPriv = (env.ALIPAY_PRIVATE_KEY ?? '').trim();
  const envPub = (env.ALIPAY_PUBLIC_KEY ?? '').trim();
  const envGateway = (env.ALIPAY_GATEWAY_URL ?? '').trim();
  const envNotify = (env.ALIPAY_NOTIFY_URL ?? '').trim();

  const hasEnvBundle = Boolean(envAppId && envPriv && envPub);
  const appId = envAppId || settings.alipayAppId.trim();
  const privateKey = envPriv || settings.alipayPrivateKey.trim();
  const publicKey = envPub || settings.alipayPublicKey.trim();
  const configured = Boolean(appId && privateKey && publicKey);
  const keySource: 'env' | 'stored' | 'none' = hasEnvBundle
    ? 'env'
    : configured
    ? 'stored'
    : 'none';

  const rawGateway = envGateway || settings.alipayGatewayUrl.trim();
  const fallbackGateway =
    settings.alipayMode === 'sandbox' ? ALIPAY_SANDBOX_GATEWAY : ALIPAY_LIVE_GATEWAY;
  const gatewayCheck = validateAlipayGatewayUrl(rawGateway || fallbackGateway);
  const gatewayUrl = gatewayCheck.ok ? gatewayCheck.normalized : fallbackGateway;

  // If env keys are configured while mode was left as 'demo', upgrade cleanly to sandbox/live based on gateway
  let mode: AlipayMode = settings.alipayMode;
  if (hasEnvBundle && mode === 'demo') {
    mode = gatewayUrl.includes('sandbox') || gatewayUrl.includes('alipaydev') ? 'sandbox' : 'live';
  }
  if ((mode === 'live' || mode === 'sandbox') && !configured) {
    mode = 'demo';
  }

  return {
    mode,
    appId,
    privateKey,
    publicKey,
    gatewayUrl,
    notifyUrl: envNotify || settings.alipayNotifyUrl.trim(),
    configured,
    keySource,
  };
}

export function normalizeStoredSystemSettings(
  raw: Partial<StoredSystemSettings> | null | undefined
): StoredSystemSettings {
  const defaults = createDefaultSystemSettings();
  if (!raw || typeof raw !== 'object') return defaults;

  const defaultFreeCredits = Number.isFinite(Number(raw.defaultFreeCredits))
    ? Math.max(0, Math.min(100, Math.floor(Number(raw.defaultFreeCredits))))
    : defaults.defaultFreeCredits;

  const maxBatchCount = Number.isFinite(Number(raw.maxBatchCount))
    ? Math.max(1, Math.min(4, Math.floor(Number(raw.maxBatchCount))))
    : defaults.maxBatchCount;

  const smtpPort = Number.isFinite(Number(raw.smtpPort))
    ? Math.max(1, Math.min(65535, Math.floor(Number(raw.smtpPort))))
    : defaults.smtpPort;

  const alipayMode = sanitizeAlipayMode(raw.alipayMode);
  const gatewayCheck = validateAlipayGatewayUrl(
    typeof raw.alipayGatewayUrl === 'string' && raw.alipayGatewayUrl.trim()
      ? raw.alipayGatewayUrl
      : alipayMode === 'sandbox'
      ? ALIPAY_SANDBOX_GATEWAY
      : ALIPAY_LIVE_GATEWAY
  );

  return {
    siteName:
      typeof raw.siteName === 'string' && raw.siteName.trim()
        ? raw.siteName.trim().slice(0, 40)
        : defaults.siteName,
    defaultAuthTab: raw.defaultAuthTab === 'phone' ? 'phone' : 'email',
    allowRegistration:
      typeof raw.allowRegistration === 'boolean'
        ? raw.allowRegistration
        : defaults.allowRegistration,
    // Passwordless guest username login is permanently disabled
    allowGuestUsernameLogin: false,
    requireEmailVerification:
      typeof raw.requireEmailVerification === 'boolean'
        ? raw.requireEmailVerification
        : defaults.requireEmailVerification,
    defaultFreeCredits,
    maxBatchCount,
    announcementEnabled: Boolean(raw.announcementEnabled),
    announcementText:
      typeof raw.announcementText === 'string' ? raw.announcementText.trim().slice(0, 200) : '',
    emailProvider: sanitizeEmailProvider(raw.emailProvider),
    emailFromName:
      typeof raw.emailFromName === 'string' && raw.emailFromName.trim()
        ? raw.emailFromName.trim().slice(0, 48)
        : defaults.emailFromName,
    emailFromAddress:
      typeof raw.emailFromAddress === 'string' ? raw.emailFromAddress.trim().slice(0, 100) : '',
    smtpHost: typeof raw.smtpHost === 'string' ? raw.smtpHost.trim().slice(0, 120) : '',
    smtpPort,
    smtpSecure: typeof raw.smtpSecure === 'boolean' ? raw.smtpSecure : defaults.smtpSecure,
    smtpUser: typeof raw.smtpUser === 'string' ? raw.smtpUser.trim().slice(0, 100) : '',
    smtpPass: typeof raw.smtpPass === 'string' ? raw.smtpPass.trim() : '',
    resendApiKey: typeof raw.resendApiKey === 'string' ? raw.resendApiKey.trim() : '',
    alipayMode,
    alipayAppId: typeof raw.alipayAppId === 'string' ? raw.alipayAppId.trim().slice(0, 64) : '',
    alipayGatewayUrl: gatewayCheck.ok ? gatewayCheck.normalized : ALIPAY_LIVE_GATEWAY,
    alipayNotifyUrl:
      typeof raw.alipayNotifyUrl === 'string' ? raw.alipayNotifyUrl.trim().slice(0, 240) : '',
    alipayPrivateKey: typeof raw.alipayPrivateKey === 'string' ? raw.alipayPrivateKey.trim() : '',
    alipayPublicKey: typeof raw.alipayPublicKey === 'string' ? raw.alipayPublicKey.trim() : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

export function mergeSystemSettings(
  current: StoredSystemSettings,
  patch: SystemSettingsUpdateInput,
  nowLabel: string,
  env: Record<string, string | undefined> = process.env
): { ok: true; next: StoredSystemSettings } | { ok: false; message: string } {
  const nextProvider =
    patch.emailProvider !== undefined
      ? sanitizeEmailProvider(patch.emailProvider)
      : current.emailProvider;

  const nextSmtpHost =
    typeof patch.smtpHost === 'string' ? patch.smtpHost.trim() : current.smtpHost;

  if (nextProvider === 'smtp' && nextSmtpHost) {
    const hostCheck = validateSmtpHostSafe(nextSmtpHost);
    if (!hostCheck.ok) {
      return { ok: false, message: hostCheck.error || 'SMTP 主机校验失败。' };
    }
  }

  const nextAlipayMode =
    patch.alipayMode !== undefined ? sanitizeAlipayMode(patch.alipayMode) : current.alipayMode;

  const rawGateway =
    typeof patch.alipayGatewayUrl === 'string'
      ? patch.alipayGatewayUrl.trim()
      : current.alipayGatewayUrl;
  const gatewayFallback =
    nextAlipayMode === 'sandbox' ? ALIPAY_SANDBOX_GATEWAY : ALIPAY_LIVE_GATEWAY;
  const gatewayCheck = validateAlipayGatewayUrl(rawGateway || gatewayFallback);
  if (!gatewayCheck.ok) {
    return { ok: false, message: gatewayCheck.error || '支付宝网关地址无效。' };
  }

  const rawNotify =
    typeof patch.alipayNotifyUrl === 'string'
      ? patch.alipayNotifyUrl.trim()
      : current.alipayNotifyUrl;
  const notifyCheck = validateOptionalHttpsUrl(rawNotify, '支付宝异步回调地址');
  if (!notifyCheck.ok) {
    return { ok: false, message: notifyCheck.error || '支付宝异步回调地址无效。' };
  }

  const nextSmtpPass = patch.clearSmtpPass
    ? ''
    : typeof patch.smtpPass === 'string' && patch.smtpPass.trim()
    ? patch.smtpPass.trim()
    : current.smtpPass;

  const nextResendKey = patch.clearResendApiKey
    ? ''
    : typeof patch.resendApiKey === 'string' && patch.resendApiKey.trim()
    ? patch.resendApiKey.trim()
    : current.resendApiKey;

  const nextAlipayPrivateKey = patch.clearAlipayPrivateKey
    ? ''
    : typeof patch.alipayPrivateKey === 'string' && patch.alipayPrivateKey.trim()
    ? patch.alipayPrivateKey.trim()
    : current.alipayPrivateKey;

  const nextAlipayPublicKey = patch.clearAlipayPublicKey
    ? ''
    : typeof patch.alipayPublicKey === 'string' && patch.alipayPublicKey.trim()
    ? patch.alipayPublicKey.trim()
    : current.alipayPublicKey;

  const candidate = normalizeStoredSystemSettings({
    ...current,
    ...patch,
    allowGuestUsernameLogin: false,
    emailProvider: nextProvider,
    smtpHost: nextSmtpHost,
    smtpPass: nextSmtpPass,
    resendApiKey: nextResendKey,
    alipayMode: nextAlipayMode,
    alipayGatewayUrl: gatewayCheck.normalized,
    alipayNotifyUrl: notifyCheck.normalized,
    alipayPrivateKey: nextAlipayPrivateKey,
    alipayPublicKey: nextAlipayPublicKey,
    updatedAt: nowLabel,
  });

  if (candidate.requireEmailVerification && !isEmailDeliveryConfigured(candidate)) {
    return {
      ok: false,
      message: '开启「注册强制邮箱验证码」前，请先配置有效的 SMTP 或 Resend 发信服务。',
    };
  }

  if (nextAlipayMode === 'live' || nextAlipayMode === 'sandbox') {
    const effective = resolveEffectiveAlipayConfig(candidate, env);
    if (!effective.configured) {
      return {
        ok: false,
        message: '启用支付宝沙箱/正式收款前，请先填写 AppID、应用私钥（RSA2）与支付宝公钥。',
      };
    }
  }

  return { ok: true, next: candidate };
}

export function toPublicSystemSettings(
  settings: StoredSystemSettings,
  env: Record<string, string | undefined> = process.env
): PublicSystemSettings {
  const emailDeliveryReady = isEmailDeliveryConfigured(settings);
  const alipay = resolveEffectiveAlipayConfig(settings, env);
  return {
    siteName: settings.siteName,
    defaultAuthTab: settings.defaultAuthTab === 'phone' ? 'phone' : 'email',
    allowRegistration: settings.allowRegistration,
    allowGuestUsernameLogin: false,
    requireEmailVerification: settings.requireEmailVerification && emailDeliveryReady,
    emailDeliveryReady,
    defaultFreeCredits: settings.defaultFreeCredits,
    maxBatchCount: settings.maxBatchCount,
    announcementEnabled: settings.announcementEnabled && settings.announcementText.trim().length > 0,
    announcementText: settings.announcementText,
    alipayMode: alipay.mode,
    alipayConfigured: alipay.configured,
  };
}

export function toAdminSystemSettings(
  settings: StoredSystemSettings,
  env: Record<string, string | undefined> = process.env
): AdminSystemSettings {
  const pub = toPublicSystemSettings(settings, env);
  const alipay = resolveEffectiveAlipayConfig(settings, env);
  return {
    ...pub,
    requireEmailVerification: settings.requireEmailVerification,
    emailProvider: settings.emailProvider,
    emailFromName: settings.emailFromName,
    emailFromAddress: settings.emailFromAddress,
    smtpHost: settings.smtpHost,
    smtpPort: settings.smtpPort,
    smtpSecure: settings.smtpSecure,
    smtpUser: settings.smtpUser,
    hasSmtpPass: Boolean(settings.smtpPass),
    smtpPassMasked: maskApiKey(settings.smtpPass),
    hasResendApiKey: Boolean(settings.resendApiKey),
    resendApiKeyMasked: maskApiKey(settings.resendApiKey),
    alipayAppId: alipay.appId,
    alipayGatewayUrl: alipay.gatewayUrl,
    alipayNotifyUrl: alipay.notifyUrl,
    hasAlipayPrivateKey: Boolean(alipay.privateKey),
    alipayPrivateKeyMasked: maskApiKey(alipay.privateKey),
    hasAlipayPublicKey: Boolean(alipay.publicKey),
    alipayPublicKeyMasked: maskApiKey(alipay.publicKey),
    alipayKeySource: alipay.keySource,
    updatedAt: settings.updatedAt,
  };
}
