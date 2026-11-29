import crypto from 'crypto';
import type {
  AdminUserSummary,
  AdminUsersOverview,
  CreateRedeemCodesInput,
  LegacyAuthMethod,
  RedeemCodeRecord,
  ServerUserQuota,
} from '../types';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_BATCH_COUNT = 50;
const MAX_CREDITS_PER_CODE = 500;
const MAX_USES_PER_CODE = 1000;
const MAX_ADMIN_CREDIT_DELTA = 500;

export function formatServerTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function parseAccountKeyMeta(accountKey: string): {
  authType: LegacyAuthMethod;
  displayName: string;
} {
  const colonIdx = accountKey.indexOf(':');
  if (colonIdx <= 0) {
    return { authType: 'username', displayName: accountKey || '未知用户' };
  }
  const prefix = accountKey.slice(0, colonIdx);
  const rawIdentity = accountKey.slice(colonIdx + 1).trim();
  const authType: LegacyAuthMethod =
    prefix === 'email' ? 'email' : prefix === 'phone' ? 'phone' : 'username';
  return {
    authType,
    displayName: rawIdentity || accountKey,
  };
}

function parseSortableTimeMs(value?: string): number {
  if (!value) return 0;
  const normalized = value.trim().replace(/\//g, '-');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeUserQuotaRecord(quota: ServerUserQuota): AdminUserSummary {
  const parsed = parseAccountKeyMeta(quota.accountKey);
  const logs = Array.isArray(quota.creditLogs) ? quota.creditLogs : [];
  const oldestLogTime = logs.length > 0 ? logs[logs.length - 1]?.createdAt : '';
  const newestLogTime = logs.length > 0 ? logs[0]?.createdAt : '';

  const createdAt = quota.createdAt || oldestLogTime || '早期记录';
  const lastActiveAt = quota.lastActiveAt || newestLogTime || createdAt;
  const creditsGift = Math.max(0, Number(quota.creditsGift) || 0);
  const creditsRedeem = Math.max(0, Number(quota.creditsRedeem) || 0);
  const creditsPaid = Math.max(0, Number(quota.creditsPaid) || 0);
  const totalCredits = creditsGift + creditsRedeem + creditsPaid;
  const usedCount = Math.max(0, Number(quota.usedCount) || 0);

  return {
    accountKey: quota.accountKey,
    displayName:
      typeof quota.displayName === 'string' && quota.displayName.trim()
        ? quota.displayName.trim().slice(0, 64)
        : parsed.displayName,
    authType:
      quota.authType === 'email' || quota.authType === 'phone' || quota.authType === 'username'
        ? quota.authType
        : parsed.authType,
    creditsGift,
    creditsRedeem,
    creditsPaid,
    totalCredits,
    usedCount,
    imageSuccessCount:
      typeof quota.imageSuccessCount === 'number' && quota.imageSuccessCount >= 0
        ? quota.imageSuccessCount
        : usedCount,
    promptCount: Math.max(0, Number(quota.promptCount) || 0),
    loginCount: Math.max(1, Number(quota.loginCount) || 1),
    redeemedCodes: Array.isArray(quota.redeemedCodes) ? quota.redeemedCodes : [],
    createdAt,
    lastActiveAt,
    creditLogs: logs.slice(0, 40),
  };
}

export interface AccountAuthOverlay {
  email?: string;
  phone?: string;
  displayName?: string;
  passwordHash?: string;
  emailVerified?: boolean;
  disabled?: boolean;
}

export function buildAdminUsersOverview(
  quotasMap: Record<string, ServerUserQuota>,
  now = new Date(),
  accountsMap: Record<string, AccountAuthOverlay> = {}
): AdminUsersOverview {
  const todayPrefix = formatServerTimestamp(now).slice(0, 10);
  const todaySlashPrefix = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()}`;

  const mergedKeys = new Set<string>([
    ...Object.keys(quotasMap),
    ...Object.keys(accountsMap),
  ]);

  const users: AdminUserSummary[] = [];
  for (const key of mergedKeys) {
    if (!key || !key.trim()) continue;
    const quota = quotasMap[key];
    const auth = accountsMap[key];
    const baseSummary: AdminUserSummary = quota
      ? normalizeUserQuotaRecord(quota)
      : normalizeUserQuotaRecord({
          accountKey: key,
          displayName: auth?.displayName,
          creditsGift: 0,
          creditsRedeem: 0,
          creditsPaid: 0,
          totalCredits: 0,
          usedCount: 0,
          redeemedCodes: [],
          creditLogs: [],
        });

    users.push({
      ...baseSummary,
      displayName: auth?.displayName?.trim() || baseSummary.displayName,
      email:
        auth?.email ||
        (baseSummary.authType === 'email' ? key.replace(/^email:/, '') : undefined),
      phone:
        auth?.phone ||
        (baseSummary.authType === 'phone' ? key.replace(/^phone:/, '') : undefined),
      hasPassword: Boolean(auth?.passwordHash),
      emailVerified: Boolean(auth?.emailVerified),
      disabled: Boolean(auth?.disabled),
    });
  }

  users.sort((a, b) => {
    const diff = parseSortableTimeMs(b.lastActiveAt) - parseSortableTimeMs(a.lastActiveAt);
    if (diff !== 0) return diff;
    return b.usedCount - a.usedCount;
  });

  let activeTodayUsers = 0;
  let emailRegisteredUsers = 0;
  let phoneRegisteredUsers = 0;
  let disabledUsers = 0;
  let totalImagesGenerated = 0;
  let totalPromptsGenerated = 0;
  let totalRemainingCredits = 0;
  let totalCodeRedemptions = 0;

  for (const user of users) {
    if (
      user.lastActiveAt.startsWith(todayPrefix) ||
      user.lastActiveAt.startsWith(todaySlashPrefix)
    ) {
      activeTodayUsers += 1;
    }
    if (user.authType === 'email') {
      emailRegisteredUsers += 1;
    } else if (user.authType === 'phone') {
      phoneRegisteredUsers += 1;
    }
    if (user.disabled) {
      disabledUsers += 1;
    }
    totalImagesGenerated += user.usedCount;
    totalPromptsGenerated += user.promptCount;
    totalRemainingCredits += user.totalCredits;
    totalCodeRedemptions += user.redeemedCodes.length;
  }

  return {
    totalUsers: users.length,
    activeTodayUsers,
    emailRegisteredUsers,
    phoneRegisteredUsers,
    disabledUsers,
    totalImagesGenerated,
    totalPromptsGenerated,
    totalRemainingCredits,
    totalCodeRedemptions,
    users,
  };
}

function randomCodeChunk(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function sanitizeCodePrefix(raw?: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
  return cleaned.length >= 2 ? cleaned : 'HR';
}

export function normalizeExpiryDate(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T23:59:59`);
    if (Number.isFinite(ms)) return trimmed;
  }
  return undefined;
}

export function generateRedeemCodeBatch(
  input: CreateRedeemCodesInput,
  existingCodes: Set<string>,
  now = new Date()
): { ok: true; codes: RedeemCodeRecord[] } | { ok: false; message: string } {
  const rawCount = Number(input.count ?? 1);
  const rawCredits = Number(input.credits ?? 10);
  const rawMaxUses = Number(input.maxUses ?? 1);

  if (!Number.isFinite(rawCount) || rawCount < 1 || rawCount > MAX_BATCH_COUNT) {
    return { ok: false, message: `单次生成数量需在 1–${MAX_BATCH_COUNT} 之间。` };
  }
  if (!Number.isFinite(rawCredits) || rawCredits < 1 || rawCredits > MAX_CREDITS_PER_CODE) {
    return { ok: false, message: `单码额度需在 1–${MAX_CREDITS_PER_CODE} 次之间。` };
  }
  if (!Number.isFinite(rawMaxUses) || rawMaxUses < 1 || rawMaxUses > MAX_USES_PER_CODE) {
    return { ok: false, message: `单码最大使用人数需在 1–${MAX_USES_PER_CODE} 之间。` };
  }

  const count = Math.floor(rawCount);
  const credits = Math.floor(rawCredits);
  const maxUses = Math.floor(rawMaxUses);
  const prefix = sanitizeCodePrefix(input.prefix);
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 80) : '';
  const createdBy =
    typeof input.createdBy === 'string' && input.createdBy.trim()
      ? input.createdBy.trim().slice(0, 40)
      : 'admin';

  let expiresAt: string | undefined;
  if (typeof input.expiresAt === 'string' && input.expiresAt.trim()) {
    expiresAt = normalizeExpiryDate(input.expiresAt);
    if (!expiresAt) {
      return { ok: false, message: '有效期格式无效，请使用 YYYY-MM-DD 格式。' };
    }
  }

  const createdAt = formatServerTimestamp(now);
  const seen = new Set(existingCodes);
  const generated: RedeemCodeRecord[] = [];

  for (let i = 0; i < count; i += 1) {
    let candidate = '';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const trial = `${prefix}-${randomCodeChunk(4)}-${randomCodeChunk(4)}`;
      if (!seen.has(trial)) {
        candidate = trial;
        break;
      }
    }
    if (!candidate) {
      return { ok: false, message: '兑换码生成碰撞重试超限，请稍后重试。' };
    }
    seen.add(candidate);
    generated.push({
      code: candidate,
      credits,
      maxUses,
      usedCount: 0,
      enabled: true,
      note,
      createdAt,
      expiresAt,
      createdBy,
      redemptions: [],
    });
  }

  return { ok: true, codes: generated };
}

export function isRedeemCodeExpired(record: RedeemCodeRecord, now = new Date()): boolean {
  if (!record.expiresAt) return false;
  const expiryMs = Date.parse(`${record.expiresAt}T23:59:59`);
  if (!Number.isFinite(expiryMs)) return false;
  return now.getTime() > expiryMs;
}

export function redeemStoredCodeOnQuota(params: {
  quota: ServerUserQuota;
  codeRecord: RedeemCodeRecord;
  now?: Date;
}):
  | {
      ok: true;
      nextQuota: ServerUserQuota;
      nextCodeRecord: RedeemCodeRecord;
      message: string;
    }
  | {
      ok: false;
      message: string;
    } {
  const { quota, codeRecord, now = new Date() } = params;
  const normalizedCode = codeRecord.code.trim().toUpperCase();

  if (!codeRecord.enabled) {
    return { ok: false, message: '该兑换码已停用，无法继续兑换。' };
  }
  if (isRedeemCodeExpired(codeRecord, now)) {
    return { ok: false, message: `该兑换码已于 ${codeRecord.expiresAt} 过期。` };
  }
  if (codeRecord.usedCount >= codeRecord.maxUses) {
    return { ok: false, message: '该兑换码已达到使用次数上限。' };
  }
  if (
    quota.redeemedCodes.includes(normalizedCode) ||
    codeRecord.redemptions.some((r) => r.accountKey === quota.accountKey)
  ) {
    return { ok: false, message: '当前账号已使用过该兑换码，不能重复兑换。' };
  }

  const timestamp = formatServerTimestamp(now);
  const creditsToAdd = Math.max(1, Math.floor(codeRecord.credits));
  const nextRedeem = quota.creditsRedeem + creditsToAdd;
  const nextTotal = quota.creditsGift + nextRedeem + quota.creditsPaid;
  const userMeta = parseAccountKeyMeta(quota.accountKey);
  const displayName = quota.displayName?.trim() || userMeta.displayName;

  const nextQuota: ServerUserQuota = {
    ...quota,
    displayName,
    authType: quota.authType ?? userMeta.authType,
    creditsRedeem: nextRedeem,
    totalCredits: nextTotal,
    lastActiveAt: timestamp,
    redeemedCodes: [normalizedCode, ...quota.redeemedCodes],
    creditLogs: [
      {
        id: `redeem_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        title: `兑换码生效 · ${normalizedCode}`,
        detail: codeRecord.note
          ? `${codeRecord.note} · 成功兑换 ${creditsToAdd} 次生图额度`
          : `成功兑换 ${creditsToAdd} 次生图额度`,
        delta: `+${creditsToAdd}`,
        createdAt: timestamp,
      },
      ...quota.creditLogs,
    ].slice(0, 60),
  };

  const nextCodeRecord: RedeemCodeRecord = {
    ...codeRecord,
    usedCount: codeRecord.usedCount + 1,
    redemptions: [
      {
        accountKey: quota.accountKey,
        displayName,
        redeemedAt: timestamp,
      },
      ...codeRecord.redemptions,
    ].slice(0, 200),
  };

  return {
    ok: true,
    nextQuota,
    nextCodeRecord,
    message: `兑换成功，已到账 +${creditsToAdd} 次生图额度。`,
  };
}

export function adjustUserCreditsByAdmin(params: {
  quota: ServerUserQuota;
  deltaCredits: number;
  reason?: string;
  adminUsername?: string;
  now?: Date;
}):
  | { ok: true; nextQuota: ServerUserQuota; appliedDelta: number; message: string }
  | { ok: false; message: string } {
  const { quota, deltaCredits, reason = '', adminUsername = 'admin', now = new Date() } = params;
  if (!Number.isFinite(deltaCredits) || Math.trunc(deltaCredits) === 0) {
    return { ok: false, message: '请输入非零的整数额度变动值。' };
  }
  const intDelta = Math.trunc(deltaCredits);
  if (Math.abs(intDelta) > MAX_ADMIN_CREDIT_DELTA) {
    return { ok: false, message: `单次手动调整额度需在 -${MAX_ADMIN_CREDIT_DELTA} 至 +${MAX_ADMIN_CREDIT_DELTA} 之间。` };
  }

  let nextGift = quota.creditsGift;
  let nextRedeem = quota.creditsRedeem;
  let nextPaid = quota.creditsPaid;
  let appliedDelta = intDelta;

  if (intDelta > 0) {
    nextGift += intDelta;
  } else {
    let remainingDeduct = Math.abs(intDelta);
    const totalAvailable = nextGift + nextRedeem + nextPaid;
    if (totalAvailable <= 0) {
      return { ok: false, message: '该用户当前剩余额度已为 0，无法继续扣减。' };
    }
    const actualDeduct = Math.min(remainingDeduct, totalAvailable);
    appliedDelta = -actualDeduct;
    remainingDeduct = actualDeduct;

    const fromGift = Math.min(nextGift, remainingDeduct);
    nextGift -= fromGift;
    remainingDeduct -= fromGift;

    const fromRedeem = Math.min(nextRedeem, remainingDeduct);
    nextRedeem -= fromRedeem;
    remainingDeduct -= fromRedeem;

    const fromPaid = Math.min(nextPaid, remainingDeduct);
    nextPaid -= fromPaid;
  }

  const timestamp = formatServerTimestamp(now);
  const cleanReason = reason.trim().slice(0, 80);
  const nextTotal = nextGift + nextRedeem + nextPaid;

  const nextQuota: ServerUserQuota = {
    ...quota,
    creditsGift: nextGift,
    creditsRedeem: nextRedeem,
    creditsPaid: nextPaid,
    totalCredits: nextTotal,
    creditLogs: [
      {
        id: `adm_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        title: appliedDelta > 0 ? '管理员赠送额度' : '管理员扣减额度',
        detail: cleanReason
          ? `${cleanReason}（操作人：${adminUsername}）`
          : `后台手动调整额度（操作人：${adminUsername}）`,
        delta: appliedDelta > 0 ? `+${appliedDelta}` : `${appliedDelta}`,
        createdAt: timestamp,
      },
      ...quota.creditLogs,
    ].slice(0, 60),
  };

  return {
    ok: true,
    nextQuota,
    appliedDelta,
    message:
      appliedDelta > 0
        ? `已为该用户赠送 +${appliedDelta} 次额度，当前剩余 ${nextTotal} 次。`
        : `已扣减 ${Math.abs(appliedDelta)} 次额度，当前剩余 ${nextTotal} 次。`,
  };
}
