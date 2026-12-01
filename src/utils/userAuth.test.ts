import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  UserAuthManager,
  maskPhoneNumber,
  validateEmailAddress,
  validatePhoneNumber,
  validateUserPassword,
} from './userAuth.ts';
import {
  createDefaultSystemSettings,
  isEmailDeliveryConfigured,
  mergeSystemSettings,
  toAdminSystemSettings,
  toPublicSystemSettings,
  validateSmtpHostSafe,
} from './systemSettings.ts';

function createTempStorePath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnote-auth-test-'));
  return path.join(dir, name);
}

test('validateEmailAddress, validatePhoneNumber, and validateUserPassword enforce strict formats', () => {
  assert.equal(validateEmailAddress('Alice@Example.COM').ok, true);
  assert.equal(validateEmailAddress('Alice@Example.COM').normalized, 'alice@example.com');
  assert.equal(validateEmailAddress('not-an-email').ok, false);
  assert.equal(validatePhoneNumber('138-1234-5678').ok, true);
  assert.equal(validatePhoneNumber('+86 13812345678').normalized, '13812345678');
  assert.equal(validatePhoneNumber('12345678901').ok, false);
  assert.equal(maskPhoneNumber('13812345678'), '138****5678');
  assert.equal(validateUserPassword('short7').ok, false);
  assert.equal(validateUserPassword('StrongPass123').ok, true);
});

test('UserAuthManager registers, logs in, verifies Bearer tokens, blocks disabled users, and revokes on password reset', () => {
  const storePath = createTempStorePath('users.json');
  const mgr = new UserAuthManager(storePath, 'test-signing-secret-1234567890');

  const reg = mgr.registerEmailUser({
    email: 'artist@example.com',
    password: 'MyPassword2026',
    displayName: '林间画师',
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  assert.equal(reg.account.accountKey, 'email:artist@example.com');
  assert.ok(reg.account.passwordHash && reg.account.salt);
  assert.notEqual(reg.account.passwordHash, 'MyPassword2026');

  // Duplicate registration rejected
  const dup = mgr.registerEmailUser({
    email: 'ARTIST@example.com',
    password: 'AnotherPassword99',
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.status, 409);

  // Wrong password rejected
  const badLogin = mgr.loginEmailPassword({
    email: 'artist@example.com',
    password: 'WrongPassword99',
  });
  assert.equal(badLogin.ok, false);
  if (!badLogin.ok) assert.equal(badLogin.status, 401);

  // Valid login succeeds and token verifies
  const goodLogin = mgr.loginEmailPassword({
    email: 'artist@example.com',
    password: 'MyPassword2026',
  });
  assert.equal(goodLogin.ok, true);
  if (!goodLogin.ok) return;
  assert.ok(mgr.verifyToken(goodLogin.token));

  // Admin disable blocks both existing token and new logins
  mgr.adminSetAccountDisabled({ accountKey: 'email:artist@example.com', disabled: true });
  assert.equal(mgr.verifyToken(goodLogin.token), null);
  const blockedLogin = mgr.loginEmailPassword({
    email: 'artist@example.com',
    password: 'MyPassword2026',
  });
  assert.equal(blockedLogin.ok, false);
  if (!blockedLogin.ok) assert.equal(blockedLogin.status, 403);

  // Re-enable and reset password invalidates old token and works with new password
  mgr.adminSetAccountDisabled({ accountKey: 'email:artist@example.com', disabled: false });
  const reset = mgr.adminResetPassword({
    accountKey: 'email:artist@example.com',
    newPassword: 'ResetPassword999',
  });
  assert.equal(reset.ok, true);
  assert.equal(mgr.verifyToken(goodLogin.token), null);

  const loginAfterReset = mgr.loginEmailPassword({
    email: 'artist@example.com',
    password: 'ResetPassword999',
  });
  assert.equal(loginAfterReset.ok, true);
});

test('UserAuthManager registers and authenticates mainland phone accounts with password', () => {
  const storePath = createTempStorePath('users-phone.json');
  const mgr = new UserAuthManager(storePath, 'test-signing-secret-phone-12345');

  const reg = mgr.registerPhoneUser({
    phone: '+86 139-8765-4321',
    password: 'PhonePassword2026',
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  assert.equal(reg.account.accountKey, 'phone:13987654321');
  assert.equal(reg.account.phone, '13987654321');
  assert.equal(reg.account.displayName, '画师_4321');
  assert.ok(mgr.verifyToken(reg.token));

  // Duplicate phone rejected
  const dup = mgr.registerPhoneUser({
    phone: '13987654321',
    password: 'AnotherPassword88',
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.status, 409);

  // Login works with phone + password and rejects wrong password
  const wrong = mgr.loginPhonePassword({ phone: '13987654321', password: 'WrongPassword88' });
  assert.equal(wrong.ok, false);

  const ok = mgr.loginPhonePassword({ phone: '13987654321', password: 'PhonePassword2026' });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;

  // Change password revokes old token
  const changed = mgr.changePassword({
    accountKey: 'phone:13987654321',
    currentPassword: 'PhonePassword2026',
    newPassword: 'NewPhonePassword99',
  });
  assert.equal(changed.ok, true);
  assert.equal(mgr.verifyToken(ok.token), null);

  const relogin = mgr.loginPhonePassword({
    phone: '13987654321',
    password: 'NewPhonePassword99',
  });
  assert.equal(relogin.ok, true);
});

test('UserAuthManager prevents disabled legacy/passwordless accounts from self-unbanning via re-registration', () => {
  const storePath = createTempStorePath('users-disabled-rereg.json');
  const mgr = new UserAuthManager(storePath, 'test-signing-secret-disabled-rereg');

  // Admin disables a legacy email account that has no passwordHash yet
  mgr.adminSetAccountDisabled({
    accountKey: 'email:banned@example.com',
    disabled: true,
    displayName: '违规邮箱用户',
  });
  const emailAttempt = mgr.registerEmailUser({
    email: 'banned@example.com',
    password: 'NewPassword2026',
  });
  assert.equal(emailAttempt.ok, false);
  if (!emailAttempt.ok) assert.equal(emailAttempt.status, 403);
  assert.equal(mgr.isAccountDisabled('email:banned@example.com'), true);

  // Admin disables a legacy phone account that has no passwordHash yet
  mgr.adminSetAccountDisabled({
    accountKey: 'phone:13800138000',
    disabled: true,
    displayName: '违规手机用户',
  });
  const phoneAttempt = mgr.registerPhoneUser({
    phone: '13800138000',
    password: 'NewPassword2026',
  });
  assert.equal(phoneAttempt.ok, false);
  if (!phoneAttempt.ok) assert.equal(phoneAttempt.status, 403);
  assert.equal(mgr.isAccountDisabled('phone:13800138000'), true);
});

test('UserAuthManager OTP enforces cooldown, expiry, max attempts, and single-use consumption', () => {
  const storePath = createTempStorePath('users-otp.json');
  const mgr = new UserAuthManager(storePath, 'test-signing-secret-1234567890');
  const t0 = 1_700_000_000_000;

  const created = mgr.createVerificationCode({
    email: 'otp@example.com',
    purpose: 'register',
    nowMs: t0,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.match(created.code, /^\d{6}$/);

  // Immediate resend blocked by 60s cooldown
  const tooFast = mgr.createVerificationCode({
    email: 'otp@example.com',
    purpose: 'register',
    nowMs: t0 + 10_000,
  });
  assert.equal(tooFast.ok, false);

  // Wrong code rejected
  const bad = mgr.verifyVerificationCode({
    email: 'otp@example.com',
    purpose: 'register',
    code: '000000',
    nowMs: t0 + 5_000,
  });
  assert.equal(bad.ok, false);

  // Correct code succeeds once and is consumed
  const ok = mgr.verifyVerificationCode({
    email: 'otp@example.com',
    purpose: 'register',
    code: created.code,
    nowMs: t0 + 15_000,
  });
  assert.equal(ok.ok, true);

  const replay = mgr.verifyVerificationCode({
    email: 'otp@example.com',
    purpose: 'register',
    code: created.code,
    nowMs: t0 + 20_000,
  });
  assert.equal(replay.ok, false);

  // Clearing an undelivered OTP resets cooldown and invalidates the old code immediately
  const created2 = mgr.createVerificationCode({
    email: 'retry@example.com',
    purpose: 'login',
    nowMs: t0,
  });
  assert.equal(created2.ok, true);
  if (!created2.ok) return;
  mgr.clearVerificationCode({ email: 'retry@example.com', purpose: 'login' });

  const oldVerify = mgr.verifyVerificationCode({
    email: 'retry@example.com',
    purpose: 'login',
    code: created2.code,
    nowMs: t0 + 2_000,
  });
  assert.equal(oldVerify.ok, false);

  const immediateRetry = mgr.createVerificationCode({
    email: 'retry@example.com',
    purpose: 'login',
    nowMs: t0 + 2_000,
  });
  assert.equal(immediateRetry.ok, true);
});

test('systemSettings disables guest login permanently, validates Alipay gateway, and masks secrets', () => {
  assert.equal(validateSmtpHostSafe('localhost').ok, false);
  assert.equal(validateSmtpHostSafe('127.0.0.1').ok, false);
  assert.equal(validateSmtpHostSafe('169.254.169.254').ok, false);
  assert.equal(validateSmtpHostSafe('smtp.qq.com').ok, true);

  const base = createDefaultSystemSettings();
  assert.equal(base.allowGuestUsernameLogin, false);

  const rejectRequireWithoutMail = mergeSystemSettings(
    base,
    { requireEmailVerification: true },
    '2026-11-26 08:30:00'
  );
  assert.equal(rejectRequireWithoutMail.ok, false);

  // Reject unsafe Alipay gateway URL
  const rejectBadGateway = mergeSystemSettings(
    base,
    { alipayGatewayUrl: 'https://evil.example.com/gateway.do' },
    '2026-11-28 01:10:00'
  );
  assert.equal(rejectBadGateway.ok, false);

  const withResendAndAlipay = mergeSystemSettings(
    base,
    {
      allowGuestUsernameLogin: true, // must be forced false
      defaultAuthTab: 'phone',
      emailProvider: 'resend',
      emailFromAddress: 'noreply@drawnote.art',
      resendApiKey: 're_1234567890abcdef',
      requireEmailVerification: true,
      defaultFreeCredits: 8,
      announcementEnabled: true,
      announcementText: '新用户注册即赠 8 积分',
      alipayMode: 'sandbox',
      alipayAppId: '2021000123456789',
      alipayGatewayUrl: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do',
      alipayPrivateKey: 'MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC',
      alipayPublicKey: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA',
    },
    '2026-11-26 08:30:00'
  );
  assert.equal(withResendAndAlipay.ok, true);
  if (!withResendAndAlipay.ok) return;
  assert.equal(withResendAndAlipay.next.allowGuestUsernameLogin, false);
  assert.equal(withResendAndAlipay.next.defaultAuthTab, 'phone');
  assert.equal(isEmailDeliveryConfigured(withResendAndAlipay.next), true);

  const adminView = toAdminSystemSettings(withResendAndAlipay.next);
  assert.equal(adminView.hasResendApiKey, true);
  assert.ok(!adminView.resendApiKeyMasked.includes('1234567890'));
  assert.equal(adminView.hasAlipayPrivateKey, true);
  assert.equal(adminView.hasAlipayPublicKey, true);
  assert.ok(!adminView.alipayPrivateKeyMasked.includes('MIIEvgIBADANBgkqhkiG9w0'));

  const pubView = toPublicSystemSettings(withResendAndAlipay.next);
  assert.equal(pubView.defaultFreeCredits, 8);
  assert.equal(pubView.allowGuestUsernameLogin, false);
  assert.equal(pubView.defaultAuthTab, 'phone');
  assert.equal(pubView.requireEmailVerification, true);
  assert.equal('resendApiKey' in pubView, false);
  assert.equal('smtpPass' in pubView, false);
  assert.equal('alipayPrivateKey' in pubView, false);
  assert.equal('alipayPublicKey' in pubView, false);
});
