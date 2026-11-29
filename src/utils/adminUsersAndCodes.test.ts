import test from 'node:test';
import assert from 'node:assert/strict';
import { COLOR_PALETTES, LAYOUTS, STYLES } from '../data/catalog';
import { filterStyles, getLayoutsForKind } from './promptEngine';
import { locateSelectedPickerPosition } from './pickerLocator';
import {
  adjustUserCreditsByAdmin,
  buildAdminUsersOverview,
  generateRedeemCodeBatch,
  normalizeUserQuotaRecord,
  redeemStoredCodeOnQuota,
} from './adminUsersAndCodes';
import type { ServerUserQuota } from '../types';

function makeQuota(overrides: Partial<ServerUserQuota> = {}): ServerUserQuota {
  return {
    accountKey: 'username:alice',
    creditsGift: 5,
    creditsRedeem: 0,
    creditsPaid: 0,
    totalCredits: 5,
    usedCount: 0,
    redeemedCodes: [],
    creditLogs: [
      {
        id: 'init_1',
        title: '新用户免费生图额度',
        detail: '首次登录赠送 5 次生图额度',
        delta: '+5',
        createdAt: '2026-11-20 10:00:00',
      },
    ],
    ...overrides,
  };
}

test('normalizeUserQuotaRecord backfills displayName, authType, and timestamps for legacy records', () => {
  const legacy = makeQuota({ accountKey: 'email:designer@example.com', usedCount: 3 });
  const normalized = normalizeUserQuotaRecord(legacy);

  assert.equal(normalized.authType, 'email');
  assert.equal(normalized.displayName, 'designer@example.com');
  assert.equal(normalized.createdAt, '2026-11-20 10:00:00');
  assert.equal(normalized.lastActiveAt, '2026-11-20 10:00:00');
  assert.equal(normalized.imageSuccessCount, 3);
  assert.equal(normalized.promptCount, 0);
});

test('buildAdminUsersOverview aggregates totals and sorts by most recent activity', () => {
  const now = new Date('2026-11-26T12:00:00');
  const overview = buildAdminUsersOverview(
    {
      'username:older': makeQuota({
        accountKey: 'username:older',
        usedCount: 2,
        promptCount: 4,
        creditsGift: 3,
        totalCredits: 3,
        lastActiveAt: '2026-11-20 09:00:00',
      }),
      'email:today@test.com': makeQuota({
        accountKey: 'email:today@test.com',
        displayName: '今日画师',
        usedCount: 5,
        promptCount: 9,
        creditsGift: 0,
        creditsRedeem: 10,
        totalCredits: 10,
        redeemedCodes: ['VIP-ABCD-EFGH'],
        lastActiveAt: '2026-11-26 11:30:00',
      }),
    },
    now
  );

  assert.equal(overview.totalUsers, 2);
  assert.equal(overview.activeTodayUsers, 1);
  assert.equal(overview.totalImagesGenerated, 7);
  assert.equal(overview.totalPromptsGenerated, 13);
  assert.equal(overview.totalRemainingCredits, 13);
  assert.equal(overview.totalCodeRedemptions, 1);
  assert.equal(overview.users[0].accountKey, 'email:today@test.com');
  assert.equal(overview.users[0].displayName, '今日画师');
});

test('generateRedeemCodeBatch generates unique cryptographic codes without ambiguous chars', () => {
  const existing = new Set(['VIP-AAAA-BBBB']);
  const result = generateRedeemCodeBatch(
    {
      count: 10,
      credits: 15,
      maxUses: 3,
      prefix: 'vip!',
      note: '十一月活动码',
      expiresAt: '2026-12-31',
      createdBy: 'boss',
    },
    existing
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.codes.length, 10);
  const unique = new Set(result.codes.map((c) => c.code));
  assert.equal(unique.size, 10);
  for (const record of result.codes) {
    assert.match(record.code, /^VIP-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(record.credits, 15);
    assert.equal(record.maxUses, 3);
    assert.equal(record.expiresAt, '2026-12-31');
    assert.equal(record.note, '十一月活动码');
    assert.equal(record.createdBy, 'boss');
  }
});

test('generateRedeemCodeBatch rejects out-of-range parameters and invalid expiry format', () => {
  assert.equal(
    generateRedeemCodeBatch({ count: 51, credits: 10, maxUses: 1 }, new Set()).ok,
    false
  );
  assert.equal(
    generateRedeemCodeBatch({ count: 1, credits: 0, maxUses: 1 }, new Set()).ok,
    false
  );
  assert.equal(
    generateRedeemCodeBatch({ count: 1, credits: 10, maxUses: 1, expiresAt: 'next-week' }, new Set())
      .ok,
    false
  );
});

test('redeemStoredCodeOnQuota enforces custom credits, maxUses, expiry, enabled, and single-use-per-account', () => {
  const batch = generateRedeemCodeBatch(
    { count: 1, credits: 12, maxUses: 2, prefix: 'PRO', note: 'VIP福利', expiresAt: '2026-12-31' },
    new Set()
  );
  assert.equal(batch.ok, true);
  if (!batch.ok) return;
  const codeRecord = batch.codes[0];

  const now = new Date('2026-11-26T10:00:00');
  const first = redeemStoredCodeOnQuota({
    quota: makeQuota({ accountKey: 'username:user1', displayName: '用户1' }),
    codeRecord,
    now,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.nextQuota.creditsRedeem, 12);
  assert.equal(first.nextQuota.totalCredits, 17);
  assert.equal(first.nextCodeRecord.usedCount, 1);
  assert.equal(first.nextCodeRecord.redemptions[0].accountKey, 'username:user1');

  // Same user cannot redeem again
  const duplicate = redeemStoredCodeOnQuota({
    quota: first.nextQuota,
    codeRecord: first.nextCodeRecord,
    now,
  });
  assert.equal(duplicate.ok, false);

  // Second user succeeds and exhausts maxUses=2
  const second = redeemStoredCodeOnQuota({
    quota: makeQuota({ accountKey: 'username:user2', displayName: '用户2' }),
    codeRecord: first.nextCodeRecord,
    now,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.nextCodeRecord.usedCount, 2);

  // Third user blocked by maxUses
  const third = redeemStoredCodeOnQuota({
    quota: makeQuota({ accountKey: 'username:user3' }),
    codeRecord: second.nextCodeRecord,
    now,
  });
  assert.equal(third.ok, false);

  // Disabled and expired guards
  const disabledCheck = redeemStoredCodeOnQuota({
    quota: makeQuota({ accountKey: 'username:user4' }),
    codeRecord: { ...codeRecord, enabled: false },
    now,
  });
  assert.equal(disabledCheck.ok, false);

  const expiredCheck = redeemStoredCodeOnQuota({
    quota: makeQuota({ accountKey: 'username:user4' }),
    codeRecord,
    now: new Date('2027-01-05T00:00:00'),
  });
  assert.equal(expiredCheck.ok, false);
});

test('adjustUserCreditsByAdmin grants and deducts safely without going negative', () => {
  const base = makeQuota({ creditsGift: 2, creditsRedeem: 3, creditsPaid: 0, totalCredits: 5 });
  const granted = adjustUserCreditsByAdmin({
    quota: base,
    deltaCredits: 8,
    reason: '活动补偿',
    adminUsername: 'ops',
  });
  assert.equal(granted.ok, true);
  if (!granted.ok) return;
  assert.equal(granted.nextQuota.creditsGift, 10);
  assert.equal(granted.nextQuota.totalCredits, 13);

  const deducted = adjustUserCreditsByAdmin({
    quota: granted.nextQuota,
    deltaCredits: -20,
    reason: '回收测试额度',
    adminUsername: 'ops',
  });
  assert.equal(deducted.ok, true);
  if (!deducted.ok) return;
  assert.equal(deducted.appliedDelta, -13);
  assert.equal(deducted.nextQuota.totalCredits, 0);
  assert.equal(deducted.nextQuota.creditsGift, 0);
  assert.equal(deducted.nextQuota.creditsRedeem, 0);
});

test('locateSelectedPickerPosition locates style on recommended page 3+ and falls back to all tab when not scene-recommended', () => {
  const kind = 'social-card' as const;
  const pageSize = 12;
  const recList = filterStyles(STYLES, { category: 'all', sceneKind: kind, query: '' });
  assert.ok(recList.length > 30, 'Expected >30 recommended styles for social-card');

  const page3Style = recList[26]; // 0-indexed 26 -> page 2 (3rd page, 1-based)
  const locatedRec = locateSelectedPickerPosition({
    slot: 'style',
    selectedId: page3Style.id,
    kind,
    styles: STYLES,
    layouts: LAYOUTS,
    colors: COLOR_PALETTES,
    pageSize,
  });
  assert.equal(locatedRec.found, true);
  assert.equal(locatedRec.styleTab, 'recommended');
  assert.equal(locatedRec.page, 2);
  assert.equal(locatedRec.index, 26);

  // Pick a style NOT recommended for ecommerce -> should switch to 'all' tab and locate exact page
  const ecomRecIds = new Set(
    filterStyles(STYLES, { category: 'all', sceneKind: 'ecommerce', query: '' }).map((s) => s.id)
  );
  const allStyles = filterStyles(STYLES, { category: 'all', sceneKind: 'all', query: '' });
  const nonRecIdx = allStyles.findIndex((s) => !ecomRecIds.has(s.id));
  assert.ok(nonRecIdx >= 0, 'Expected at least one style outside ecommerce recommended');

  const locatedAll = locateSelectedPickerPosition({
    slot: 'style',
    selectedId: allStyles[nonRecIdx].id,
    kind: 'ecommerce',
    styles: STYLES,
    layouts: LAYOUTS,
    colors: COLOR_PALETTES,
    pageSize,
  });
  assert.equal(locatedAll.found, true);
  assert.equal(locatedAll.styleTab, 'all');
  assert.equal(locatedAll.page, Math.floor(nonRecIdx / pageSize));
  assert.equal(locatedAll.index, nonRecIdx);

  // Layout and color pagination
  const layoutsForInfo = getLayoutsForKind('infographic', LAYOUTS);
  if (layoutsForInfo.length > 0) {
    const lastLayout = layoutsForInfo[layoutsForInfo.length - 1];
    const locatedLayout = locateSelectedPickerPosition({
      slot: 'layout',
      selectedId: lastLayout.id,
      kind: 'infographic',
      styles: STYLES,
      layouts: LAYOUTS,
      colors: COLOR_PALETTES,
      pageSize,
    });
    assert.equal(locatedLayout.found, true);
    assert.equal(locatedLayout.page, Math.floor((layoutsForInfo.length - 1) / pageSize));
  }

  const colorPage2 = COLOR_PALETTES[15];
  const locatedColor = locateSelectedPickerPosition({
    slot: 'color',
    selectedId: colorPage2.id,
    kind,
    styles: STYLES,
    layouts: LAYOUTS,
    colors: COLOR_PALETTES,
    pageSize,
  });
  assert.equal(locatedColor.found, true);
  assert.equal(locatedColor.page, 1);
});
