import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  CREDIT_PLANS,
  applyPaidOrderToQuota,
  buildAlipayCheckoutUrl,
  buildAlipaySignContent,
  createPaymentOrderRecord,
  formatAlipayTimestamp,
  formatPemKey,
  getCreditPlanById,
  resolvePublicAppOrigin,
  signAlipayParamsRsa2,
  validateAlipayGatewayUrl,
  verifyAlipaySignatureRsa2,
} from './alipayPayment.ts';
import type { ServerUserQuota } from '../types.ts';

function generateRsa2TestKeys(): { privateKey: string; publicKey: string } {
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { privateKey: pair.privateKey, publicKey: pair.publicKey };
}

test('CREDIT_PLANS defines 4 positive-priced credit tiers with authoritative fen amounts', () => {
  assert.equal(CREDIT_PLANS.length, 4);
  for (const plan of CREDIT_PLANS) {
    assert.ok(plan.credits > 0);
    assert.ok(plan.amountFen > 0);
    assert.equal(plan.priceYuan, (plan.amountFen / 100).toFixed(2));
    assert.equal(getCreditPlanById(plan.id)?.id, plan.id);
  }
  assert.equal(getCreditPlanById('non-existent'), null);
});

test('validateAlipayGatewayUrl enforces strict official Alipay HTTPS allowlist (blocks SSRF)', () => {
  assert.equal(validateAlipayGatewayUrl('https://openapi.alipay.com/gateway.do').ok, true);
  assert.equal(
    validateAlipayGatewayUrl('https://openapi-sandbox.dl.alipaydev.com/gateway.do').ok,
    true
  );
  assert.equal(validateAlipayGatewayUrl('http://openapi.alipay.com/gateway.do').ok, false);
  assert.equal(validateAlipayGatewayUrl('https://127.0.0.1/gateway.do').ok, false);
  assert.equal(validateAlipayGatewayUrl('https://evil.example.com/gateway.do').ok, false);
  assert.equal(validateAlipayGatewayUrl('javascript:alert(1)').ok, false);
});

test('Alipay RSA2 signing and async-notify signature verification round-trip & reject tampered payloads', () => {
  const { privateKey, publicKey } = generateRsa2TestKeys();
  const notifyParams: Record<string, string> = {
    app_id: '2021000123456789',
    out_trade_no: 'DN202611280001TEST',
    trade_no: '2026112822001400001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '29.00',
    sign_type: 'RSA2',
  };

  // Request signing helper produces non-empty RSA2 base64 signature
  const reqSign = signAlipayParamsRsa2(notifyParams, privateKey);
  assert.ok(reqSign.length > 40);

  // Alipay async notify signs canonical content excluding `sign` and `sign_type`
  const notifySignContent = buildAlipaySignContent(notifyParams, { excludeSignType: true });
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(notifySignContent, 'utf8');
  signer.end();
  const notifySign = signer.sign(privateKey, 'base64');

  // Valid notify signature passes
  assert.equal(
    verifyAlipaySignatureRsa2({ ...notifyParams, sign: notifySign }, publicKey),
    true
  );

  // Tampered total_amount fails verification
  assert.equal(
    verifyAlipaySignatureRsa2(
      { ...notifyParams, total_amount: '0.01', sign: notifySign },
      publicKey
    ),
    false
  );

  // Missing or bogus signature fails verification
  assert.equal(verifyAlipaySignatureRsa2({ ...notifyParams, sign: 'invalid' }, publicKey), false);
});

test('buildAlipayCheckoutUrl creates signed official Alipay redirect URL with biz_content', () => {
  const { privateKey, publicKey } = generateRsa2TestKeys();
  const created = createPaymentOrderRecord({
    accountKey: 'phone:13812345678',
    displayName: '画师_5678',
    planId: 'creator-50',
    mode: 'sandbox',
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const urlStr = buildAlipayCheckoutUrl({
    order: created.order,
    appId: '2021000123456789',
    privateKey,
    gatewayUrl: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do',
    notifyUrl: 'https://studio.example.com/api/payments/alipay/notify',
    returnUrl: 'https://studio.example.com/?alipay_order=' + created.order.orderNo,
    isMobile: false,
  });

  const parsed = new URL(urlStr);
  assert.equal(parsed.hostname, 'openapi-sandbox.dl.alipaydev.com');
  assert.equal(parsed.searchParams.get('method'), 'alipay.trade.page.pay');
  assert.equal(parsed.searchParams.get('sign_type'), 'RSA2');
  assert.ok(parsed.searchParams.get('sign'));

  const biz = JSON.parse(parsed.searchParams.get('biz_content') || '{}');
  assert.equal(biz.out_trade_no, created.order.orderNo);
  assert.equal(biz.total_amount, '29.00');
  assert.equal(biz.product_code, 'FAST_INSTANT_TRADE_PAY');
  assert.ok(publicKey.includes('BEGIN PUBLIC KEY'));
});

test('applyPaidOrderToQuota issues credits atomically, enforces amount match, and is strictly idempotent', () => {
  const created = createPaymentOrderRecord({
    accountKey: 'email:creator@example.com',
    displayName: 'creator',
    planId: 'studio-120',
    mode: 'demo',
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const quota: ServerUserQuota = {
    accountKey: 'email:creator@example.com',
    creditsGift: 5,
    creditsRedeem: 0,
    creditsPaid: 0,
    totalCredits: 5,
    usedCount: 0,
    redeemedCodes: [],
    creditLogs: [],
  };

  // Underpayment rejected
  const underpay = applyPaidOrderToQuota({
    order: created.order,
    quota,
    paidAmountFen: 100,
    alipayTradeNo: 'BAD_UNDERPAY',
  });
  assert.equal(underpay.ok, false);
  assert.equal(quota.creditsPaid, 0);
  assert.equal(created.order.status, 'pending');

  // Exact payment succeeds and issues +120 credits
  const firstPay = applyPaidOrderToQuota({
    order: created.order,
    quota,
    paidAmountFen: created.order.amountFen,
    alipayTradeNo: '2026112822001499999',
  });
  assert.equal(firstPay.ok, true);
  if (!firstPay.ok) return;
  assert.equal(firstPay.alreadyPaid, false);
  assert.equal(firstPay.nextOrder.status, 'paid');
  assert.equal(firstPay.nextQuota.creditsPaid, 120);
  assert.equal(firstPay.nextQuota.totalCredits, 125);
  assert.equal(firstPay.nextQuota.creditLogs.length, 1);

  // Duplicate webhook replay is idempotent (no double crediting)
  const replay = applyPaidOrderToQuota({
    order: firstPay.nextOrder,
    quota: firstPay.nextQuota,
    paidAmountFen: created.order.amountFen,
    alipayTradeNo: '2026112822001499999',
  });
  assert.equal(replay.ok, true);
  if (!replay.ok) return;
  assert.equal(replay.alreadyPaid, true);
  assert.equal(replay.nextQuota.creditsPaid, 120);
  assert.equal(replay.nextQuota.totalCredits, 125);
  assert.equal(replay.nextQuota.creditLogs.length, 1);
});

test('formatAlipayTimestamp always formats in China Standard Time (GMT+8)', () => {
  // 2026-11-30T16:05:09Z -> 2026-12-01 00:05:09 in GMT+8
  const rollover = new Date('2026-11-30T16:05:09.000Z');
  assert.equal(formatAlipayTimestamp(rollover), '2026-12-01 00:05:09');

  const midday = new Date('2026-06-15T04:30:45.000Z');
  assert.equal(formatAlipayTimestamp(midday), '2026-06-15 12:30:45');
});

test('formatPemKey handles single-line flattened PKCS#8 and PKCS#1 PEM keys pasted without newlines', () => {
  const pkcs8Pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const pkcs1Pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });

  const flattenedPkcs8Private = pkcs8Pair.privateKey.replace(/\r?\n/g, '');
  const spacedPkcs8Public = pkcs8Pair.publicKey.replace(/\r?\n/g, ' ');
  const flattenedPkcs1Private = pkcs1Pair.privateKey.replace(/\r?\n/g, '');

  assert.ok(formatPemKey(flattenedPkcs8Private, 'PRIVATE').includes('\n'));
  assert.ok(formatPemKey(flattenedPkcs1Private, 'PRIVATE').startsWith('-----BEGIN RSA PRIVATE KEY-----\n'));

  const params: Record<string, string> = {
    app_id: '2021000123456789',
    out_trade_no: 'DN202611300001PEM',
    total_amount: '9.90',
    trade_status: 'TRADE_SUCCESS',
    sign_type: 'RSA2',
  };

  // Sign with flattened PKCS#8 key
  const reqSig = signAlipayParamsRsa2(params, flattenedPkcs8Private);
  assert.ok(reqSig.length > 40);

  // Sign with flattened PKCS#1 RSA key
  const reqSigPkcs1 = signAlipayParamsRsa2(params, flattenedPkcs1Private);
  assert.ok(reqSigPkcs1.length > 40);

  // Verify notify signature using flattened single-line public key with spaces
  const notifyContent = buildAlipaySignContent(params, { excludeSignType: true });
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(notifyContent, 'utf8');
  signer.end();
  const notifySign = signer.sign(formatPemKey(flattenedPkcs8Private, 'PRIVATE'), 'base64');

  assert.equal(
    verifyAlipaySignatureRsa2({ ...params, sign: notifySign }, spacedPkcs8Public),
    true
  );
});

test('resolvePublicAppOrigin prefers APP_URL and safely falls back to proxy/host headers', () => {
  assert.equal(
    resolvePublicAppOrigin({
      envAppUrl: 'https://studio.example.com/subpath/',
      forwardedProto: 'http',
      forwardedHost: 'ignored.local',
    }),
    'https://studio.example.com'
  );

  assert.equal(
    resolvePublicAppOrigin({
      forwardedProto: 'https, http',
      forwardedHost: 'drawnote.run.app, proxy.internal',
      host: '127.0.0.1:3000',
      reqProtocol: 'http',
    }),
    'https://drawnote.run.app'
  );

  assert.equal(
    resolvePublicAppOrigin({
      host: 'localhost:3000',
      reqProtocol: 'http',
    }),
    'http://localhost:3000'
  );

  // Rejects malformed / header-injection host values
  assert.equal(
    resolvePublicAppOrigin({
      forwardedProto: 'https',
      forwardedHost: 'evil.com/path?x=1',
    }),
    ''
  );
  assert.equal(
    resolvePublicAppOrigin({
      forwardedProto: 'javascript',
      forwardedHost: 'user@evil.com',
    }),
    ''
  );
});

