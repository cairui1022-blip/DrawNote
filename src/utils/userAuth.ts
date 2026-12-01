import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface StoredUserAccount {
  accountKey: string;
  email?: string;
  phone?: string;
  displayName: string;
  authType: 'email' | 'phone' | 'username';
  salt?: string;
  passwordHash?: string;
  emailVerified: boolean;
  disabled: boolean;
  tokenVersion: number;
  createdAt: string;
  lastLoginAt: string;
}

export interface UserTokenPayload {
  sub: string;
  email?: string;
  phone?: string;
  name: string;
  ver: number;
  jti: string;
  exp: number;
}

export type VerificationPurpose = 'register' | 'login' | 'reset';

interface StoredOtpEntry {
  email: string;
  purpose: VerificationPurpose;
  codeHash: string;
  expiresAt: number;
  createdAt: number;
  attempts: number;
}

const SCRYPT_KEYLEN = 64;
const USER_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
const OTP_MAX_ATTEMPTS = 5;

function nowTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function validateEmailAddress(raw: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!normalized || normalized.length > 100) {
    return { ok: false, normalized, error: '请输入有效的邮箱地址。' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized)) {
    return { ok: false, normalized, error: '邮箱格式不正确，例如 name@example.com。' };
  }
  return { ok: true, normalized };
}

export function validatePhoneNumber(raw: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  if (typeof raw !== 'string') {
    return { ok: false, normalized: '', error: '请输入有效的 11 位手机号码。' };
  }
  const stripped = raw.trim().replace(/^(\+?86[\s-]?)/, '').replace(/[\s-]/g, '');
  if (!/^1[3-9]\d{9}$/.test(stripped)) {
    return { ok: false, normalized: stripped, error: '手机号格式不正确，请输入 11 位中国大陆手机号。' };
  }
  return { ok: true, normalized: stripped };
}

export function maskPhoneNumber(phone: string): string {
  const clean = phone.replace(/\D/g, '');
  if (clean.length !== 11) return phone;
  return `${clean.slice(0, 3)}****${clean.slice(7)}`;
}

export function validateUserPassword(raw: string): {
  ok: boolean;
  error?: string;
} {
  if (typeof raw !== 'string' || raw.length < 8) {
    return { ok: false, error: '登录密码长度不能少于 8 位。' };
  }
  if (raw.length > 72) {
    return { ok: false, error: '登录密码长度不能超过 72 位。' };
  }
  return { ok: true };
}

export function hashUserPassword(
  password: string,
  existingSalt?: string
): { salt: string; passwordHash: string } {
  const salt = existingSalt ?? crypto.randomBytes(16).toString('hex');
  const passwordHash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return { salt, passwordHash };
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyUserPassword(password: string, salt: string, expectedHash: string): boolean {
  const { passwordHash } = hashUserPassword(password, salt);
  return timingSafeEqualStr(passwordHash, expectedHash);
}

function hashOtpCode(email: string, purpose: VerificationPurpose, code: string): string {
  return crypto
    .createHash('sha256')
    .update(`${email.toLowerCase()}:${purpose}:${code}`)
    .digest('hex');
}

export class UserAuthManager {
  private readonly storePath: string;
  private readonly signingSecret: Buffer;
  private readonly revokedJtis = new Set<string>();
  private readonly otpStore = new Map<string, StoredOtpEntry>();
  private accounts: Record<string, StoredUserAccount>;

  constructor(storePath: string, envSigningSecret?: string) {
    this.storePath = storePath;
    if (envSigningSecret && envSigningSecret.trim().length >= 16) {
      this.signingSecret = Buffer.from(envSigningSecret.trim(), 'utf8');
    } else {
      this.signingSecret = this.loadOrCreateSigningSecret();
    }
    this.accounts = this.loadFromDisk();
  }

  private loadOrCreateSigningSecret(): Buffer {
    const secretPath = path.join(path.dirname(this.storePath), 'user-auth-secret.key');
    try {
      if (fs.existsSync(secretPath)) {
        const existing = fs.readFileSync(secretPath, 'utf-8').trim();
        if (existing.length >= 32) {
          return Buffer.from(existing, 'utf8');
        }
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.mkdirSync(path.dirname(secretPath), { recursive: true });
      fs.writeFileSync(secretPath, generated, { encoding: 'utf-8', mode: 0o600 });
      return Buffer.from(generated, 'utf8');
    } catch {
      return crypto.randomBytes(32);
    }
  }

  private loadFromDisk(): Record<string, StoredUserAccount> {
    try {
      if (!fs.existsSync(this.storePath)) return {};
      const raw = JSON.parse(fs.readFileSync(this.storePath, 'utf-8'));
      if (!raw || typeof raw !== 'object') return {};
      return raw as Record<string, StoredUserAccount>;
    } catch {
      return {};
    }
  }

  private saveToDisk(): void {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.storePath, JSON.stringify(this.accounts, null, 2), 'utf-8');
  }

  getAllAccounts(): Record<string, StoredUserAccount> {
    return { ...this.accounts };
  }

  getAccount(accountKey: string): StoredUserAccount | null {
    return this.accounts[accountKey] ?? null;
  }

  getAccountByEmail(rawEmail: string): StoredUserAccount | null {
    const check = validateEmailAddress(rawEmail);
    if (!check.ok) return null;
    return this.accounts[`email:${check.normalized}`] ?? null;
  }

  getAccountByPhone(rawPhone: string): StoredUserAccount | null {
    const check = validatePhoneNumber(rawPhone);
    if (!check.ok) return null;
    return this.accounts[`phone:${check.normalized}`] ?? null;
  }

  isAccountDisabled(accountKey: string): boolean {
    return Boolean(this.accounts[accountKey]?.disabled);
  }

  private signPayload(payload: UserTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  issueToken(account: StoredUserAccount): string {
    const payload: UserTokenPayload = {
      sub: account.accountKey,
      email: account.email,
      phone: account.phone,
      name: account.displayName,
      ver: account.tokenVersion,
      jti: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + USER_TOKEN_TTL_MS,
    };
    return this.signPayload(payload);
  }

  verifyToken(token: string | undefined | null): {
    payload: UserTokenPayload;
    account: StoredUserAccount;
  } | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.trim().split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    if (!timingSafeEqualStr(sig, expectedSig)) return null;

    try {
      const payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8')
      ) as Partial<UserTokenPayload>;
      if (
        !payload.sub ||
        typeof payload.exp !== 'number' ||
        typeof payload.jti !== 'string' ||
        typeof payload.ver !== 'number'
      ) {
        return null;
      }
      if (payload.exp <= Date.now()) return null;
      if (this.revokedJtis.has(payload.jti)) return null;

      const account = this.accounts[payload.sub];
      if (!account || account.disabled) return null;
      if (account.tokenVersion !== payload.ver) return null;

      return { payload: payload as UserTokenPayload, account };
    } catch {
      return null;
    }
  }

  revokeToken(token: string): void {
    const verified = this.verifyToken(token);
    if (verified) {
      this.revokedJtis.add(verified.payload.jti);
    }
  }

  registerEmailUser(params: {
    email: string;
    password: string;
    displayName?: string;
    emailVerified?: boolean;
    allowRegistration?: boolean;
  }):
    | { ok: true; account: StoredUserAccount; token: string }
    | { ok: false; status: number; error: string } {
    if (params.allowRegistration === false) {
      return { ok: false, status: 403, error: '当前站点暂未开放新用户注册，请联系管理员。' };
    }
    const emailCheck = validateEmailAddress(params.email);
    if (!emailCheck.ok) {
      return { ok: false, status: 400, error: emailCheck.error || '邮箱格式不正确。' };
    }
    const pwCheck = validateUserPassword(params.password);
    if (!pwCheck.ok) {
      return { ok: false, status: 400, error: pwCheck.error || '密码不符合要求。' };
    }

    const accountKey = `email:${emailCheck.normalized}`;
    const existing = this.accounts[accountKey];
    if (existing?.disabled) {
      return {
        ok: false,
        status: 403,
        error: '该账号已被管理员停用，无法重新注册。',
      };
    }
    if (existing && existing.passwordHash) {
      return {
        ok: false,
        status: 409,
        error: '该邮箱已完成注册，请直接切换到「邮箱登录」输入密码。',
      };
    }

    const cleanName =
      typeof params.displayName === 'string' && params.displayName.trim().length >= 2
        ? params.displayName.trim().slice(0, 24)
        : emailCheck.normalized.split('@')[0].slice(0, 24) || '画室创作者';

    const { salt, passwordHash } = hashUserPassword(params.password);
    const now = nowTimestamp();
    const account: StoredUserAccount = {
      accountKey,
      email: emailCheck.normalized,
      displayName: cleanName,
      authType: 'email',
      salt,
      passwordHash,
      emailVerified: Boolean(params.emailVerified),
      disabled: false,
      tokenVersion: (existing?.tokenVersion ?? 0) + 1,
      createdAt: existing?.createdAt || now,
      lastLoginAt: now,
    };

    this.accounts[accountKey] = account;
    this.saveToDisk();
    return { ok: true, account, token: this.issueToken(account) };
  }

  loginEmailPassword(params: {
    email: string;
    password: string;
  }):
    | { ok: true; account: StoredUserAccount; token: string }
    | { ok: false; status: number; error: string } {
    const emailCheck = validateEmailAddress(params.email);
    if (!emailCheck.ok) {
      return { ok: false, status: 400, error: emailCheck.error || '请输入有效的邮箱地址。' };
    }
    if (!params.password) {
      return { ok: false, status: 400, error: '请输入登录密码。' };
    }

    const accountKey = `email:${emailCheck.normalized}`;
    const existing = this.accounts[accountKey];
    if (!existing || !existing.salt || !existing.passwordHash) {
      return {
        ok: false,
        status: 401,
        error: '邮箱尚未注册或密码错误，若为首次使用请点击「注册新账号」。',
      };
    }
    if (existing.disabled) {
      return { ok: false, status: 403, error: '该账号已被管理员停用，无法登录。' };
    }
    if (!verifyUserPassword(params.password, existing.salt, existing.passwordHash)) {
      return { ok: false, status: 401, error: '邮箱或登录密码不正确，请核对后重试。' };
    }

    const updated: StoredUserAccount = {
      ...existing,
      lastLoginAt: nowTimestamp(),
    };
    this.accounts[accountKey] = updated;
    this.saveToDisk();
    return { ok: true, account: updated, token: this.issueToken(updated) };
  }

  registerPhoneUser(params: {
    phone: string;
    password: string;
    displayName?: string;
    allowRegistration?: boolean;
  }):
    | { ok: true; account: StoredUserAccount; token: string }
    | { ok: false; status: number; error: string } {
    if (params.allowRegistration === false) {
      return { ok: false, status: 403, error: '当前站点暂未开放新用户注册，请联系管理员。' };
    }
    const phoneCheck = validatePhoneNumber(params.phone);
    if (!phoneCheck.ok) {
      return { ok: false, status: 400, error: phoneCheck.error || '手机号格式不正确。' };
    }
    const pwCheck = validateUserPassword(params.password);
    if (!pwCheck.ok) {
      return { ok: false, status: 400, error: pwCheck.error || '密码不符合要求。' };
    }

    const accountKey = `phone:${phoneCheck.normalized}`;
    const existing = this.accounts[accountKey];
    if (existing?.disabled) {
      return {
        ok: false,
        status: 403,
        error: '该账号已被管理员停用，无法重新注册。',
      };
    }
    if (existing && existing.passwordHash) {
      return {
        ok: false,
        status: 409,
        error: '该手机号已完成注册，请直接切换到「手机号登录」输入密码。',
      };
    }

    const cleanName =
      typeof params.displayName === 'string' && params.displayName.trim().length >= 2
        ? params.displayName.trim().slice(0, 24)
        : `画师_${phoneCheck.normalized.slice(-4)}`;

    const { salt, passwordHash } = hashUserPassword(params.password);
    const now = nowTimestamp();
    const account: StoredUserAccount = {
      accountKey,
      phone: phoneCheck.normalized,
      displayName: cleanName,
      authType: 'phone',
      salt,
      passwordHash,
      emailVerified: false,
      disabled: false,
      tokenVersion: (existing?.tokenVersion ?? 0) + 1,
      createdAt: existing?.createdAt || now,
      lastLoginAt: now,
    };

    this.accounts[accountKey] = account;
    this.saveToDisk();
    return { ok: true, account, token: this.issueToken(account) };
  }

  loginPhonePassword(params: {
    phone: string;
    password: string;
  }):
    | { ok: true; account: StoredUserAccount; token: string }
    | { ok: false; status: number; error: string } {
    const phoneCheck = validatePhoneNumber(params.phone);
    if (!phoneCheck.ok) {
      return { ok: false, status: 400, error: phoneCheck.error || '请输入有效的 11 位手机号码。' };
    }
    if (!params.password) {
      return { ok: false, status: 400, error: '请输入登录密码。' };
    }

    const accountKey = `phone:${phoneCheck.normalized}`;
    const existing = this.accounts[accountKey];
    if (!existing || !existing.salt || !existing.passwordHash) {
      return {
        ok: false,
        status: 401,
        error: '手机号尚未注册或密码错误，若为首次使用请点击「注册新账号」。',
      };
    }
    if (existing.disabled) {
      return { ok: false, status: 403, error: '该账号已被管理员停用，无法登录。' };
    }
    if (!verifyUserPassword(params.password, existing.salt, existing.passwordHash)) {
      return { ok: false, status: 401, error: '手机号或登录密码不正确，请核对后重试。' };
    }

    const updated: StoredUserAccount = {
      ...existing,
      lastLoginAt: nowTimestamp(),
    };
    this.accounts[accountKey] = updated;
    this.saveToDisk();
    return { ok: true, account: updated, token: this.issueToken(updated) };
  }

  loginWithVerifiedEmailCode(params: {
    email: string;
    displayName?: string;
    allowRegistration?: boolean;
  }):
    | { ok: true; account: StoredUserAccount; token: string; isNew: boolean }
    | { ok: false; status: number; error: string } {
    const emailCheck = validateEmailAddress(params.email);
    if (!emailCheck.ok) {
      return { ok: false, status: 400, error: emailCheck.error || '请输入有效的邮箱地址。' };
    }
    const accountKey = `email:${emailCheck.normalized}`;
    const existing = this.accounts[accountKey];
    if (existing?.disabled) {
      return { ok: false, status: 403, error: '该账号已被管理员停用，无法登录。' };
    }
    if (!existing && params.allowRegistration === false) {
      return { ok: false, status: 403, error: '当前站点暂未开放新用户注册。' };
    }

    const now = nowTimestamp();
    const isNew = !existing;
    const account: StoredUserAccount = existing
      ? {
          ...existing,
          emailVerified: true,
          lastLoginAt: now,
        }
      : {
          accountKey,
          email: emailCheck.normalized,
          displayName:
            typeof params.displayName === 'string' && params.displayName.trim().length >= 2
              ? params.displayName.trim().slice(0, 24)
              : emailCheck.normalized.split('@')[0].slice(0, 24) || '画室创作者',
          authType: 'email',
          emailVerified: true,
          disabled: false,
          tokenVersion: 1,
          createdAt: now,
          lastLoginAt: now,
        };

    this.accounts[accountKey] = account;
    this.saveToDisk();
    return { ok: true, account, token: this.issueToken(account), isNew };
  }

  changePassword(params: {
    accountKey: string;
    currentPassword: string;
    newPassword: string;
  }):
    | { ok: true; account: StoredUserAccount; token: string }
    | { ok: false; status: number; error: string } {
    const existing = this.accounts[params.accountKey];
    if (!existing || (!existing.email && !existing.phone)) {
      return { ok: false, status: 404, error: '仅邮箱或手机号注册账号支持修改登录密码。' };
    }
    if (existing.salt && existing.passwordHash) {
      if (!verifyUserPassword(params.currentPassword, existing.salt, existing.passwordHash)) {
        return { ok: false, status: 401, error: '当前密码不正确。' };
      }
    }
    const pwCheck = validateUserPassword(params.newPassword);
    if (!pwCheck.ok) {
      return { ok: false, status: 400, error: pwCheck.error || '新密码不符合要求。' };
    }
    const { salt, passwordHash } = hashUserPassword(params.newPassword);
    const updated: StoredUserAccount = {
      ...existing,
      salt,
      passwordHash,
      tokenVersion: existing.tokenVersion + 1,
    };
    this.accounts[params.accountKey] = updated;
    this.saveToDisk();
    return { ok: true, account: updated, token: this.issueToken(updated) };
  }

  adminResetPassword(params: {
    accountKey: string;
    newPassword: string;
  }):
    | { ok: true; account: StoredUserAccount }
    | { ok: false; status: number; error: string } {
    const existing = this.accounts[params.accountKey];
    if (!existing || (existing.authType !== 'email' && existing.authType !== 'phone')) {
      return { ok: false, status: 400, error: '仅邮箱或手机号账号支持重置登录密码。' };
    }
    const pwCheck = validateUserPassword(params.newPassword);
    if (!pwCheck.ok) {
      return { ok: false, status: 400, error: pwCheck.error || '新密码需在 8–72 位之间。' };
    }
    const { salt, passwordHash } = hashUserPassword(params.newPassword);
    const updated: StoredUserAccount = {
      ...existing,
      salt,
      passwordHash,
      tokenVersion: existing.tokenVersion + 1,
    };
    this.accounts[params.accountKey] = updated;
    this.saveToDisk();
    return { ok: true, account: updated };
  }

  adminSetAccountDisabled(params: {
    accountKey: string;
    disabled: boolean;
    displayName?: string;
  }): StoredUserAccount {
    const existing = this.accounts[params.accountKey];
    const now = nowTimestamp();
    const isEmail = params.accountKey.startsWith('email:');
    const isPhone = params.accountKey.startsWith('phone:');
    const fallbackIdentity = params.accountKey.slice(params.accountKey.indexOf(':') + 1);
    const updated: StoredUserAccount = existing
      ? {
          ...existing,
          disabled: params.disabled,
          tokenVersion: params.disabled ? existing.tokenVersion + 1 : existing.tokenVersion,
        }
      : {
          accountKey: params.accountKey,
          email: isEmail ? fallbackIdentity : undefined,
          phone: isPhone ? fallbackIdentity : undefined,
          displayName: params.displayName?.trim() || fallbackIdentity || '未知用户',
          authType: isEmail ? 'email' : isPhone ? 'phone' : 'username',
          emailVerified: false,
          disabled: params.disabled,
          tokenVersion: 1,
          createdAt: now,
          lastLoginAt: now,
        };
    this.accounts[params.accountKey] = updated;
    this.saveToDisk();
    return updated;
  }

  createVerificationCode(params: {
    email: string;
    purpose: VerificationPurpose;
    nowMs?: number;
  }):
    | { ok: true; code: string; email: string; expiresInSeconds: number }
    | { ok: false; status: number; error: string; retryAfterSeconds?: number } {
    const check = validateEmailAddress(params.email);
    if (!check.ok) {
      return { ok: false, status: 400, error: check.error || '邮箱格式不正确。' };
    }
    const now = params.nowMs ?? Date.now();
    const key = `${check.normalized}:${params.purpose}`;
    const existing = this.otpStore.get(key);
    if (existing && now - existing.createdAt < OTP_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_COOLDOWN_MS - (now - existing.createdAt)) / 1000);
      return {
        ok: false,
        status: 429,
        error: `发送过于频繁，请在 ${waitSec} 秒后重试。`,
        retryAfterSeconds: waitSec,
      };
    }

    const code = String(crypto.randomInt(100000, 1000000));
    this.otpStore.set(key, {
      email: check.normalized,
      purpose: params.purpose,
      codeHash: hashOtpCode(check.normalized, params.purpose, code),
      createdAt: now,
      expiresAt: now + OTP_TTL_MS,
      attempts: 0,
    });
    return {
      ok: true,
      code,
      email: check.normalized,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    };
  }

  clearVerificationCode(params: { email: string; purpose: VerificationPurpose }): void {
    const check = validateEmailAddress(params.email);
    if (!check.ok) return;
    const key = `${check.normalized}:${params.purpose}`;
    this.otpStore.delete(key);
  }

  verifyVerificationCode(params: {
    email: string;
    purpose: VerificationPurpose;
    code: string;
    nowMs?: number;
  }): { ok: true } | { ok: false; status: number; error: string } {
    const check = validateEmailAddress(params.email);
    if (!check.ok) {
      return { ok: false, status: 400, error: '邮箱格式不正确。' };
    }
    const cleanCode = typeof params.code === 'string' ? params.code.trim() : '';
    if (!/^\d{6}$/.test(cleanCode)) {
      return { ok: false, status: 400, error: '请输入完整的 6 位数字验证码。' };
    }

    const key = `${check.normalized}:${params.purpose}`;
    const entry = this.otpStore.get(key);
    const now = params.nowMs ?? Date.now();
    if (!entry) {
      return { ok: false, status: 400, error: '验证码不存在或已失效，请重新获取。' };
    }
    if (now > entry.expiresAt) {
      this.otpStore.delete(key);
      return { ok: false, status: 400, error: '验证码已过期，请重新发送。' };
    }
    if (entry.attempts >= OTP_MAX_ATTEMPTS) {
      this.otpStore.delete(key);
      return { ok: false, status: 429, error: '验证码错误次数过多，请重新获取新验证码。' };
    }

    const incomingHash = hashOtpCode(check.normalized, params.purpose, cleanCode);
    if (!timingSafeEqualStr(incomingHash, entry.codeHash)) {
      entry.attempts += 1;
      return { ok: false, status: 400, error: '邮箱验证码不正确，请核对后重新输入。' };
    }

    this.otpStore.delete(key);
    return { ok: true };
  }
}
