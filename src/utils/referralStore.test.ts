import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  REFERRAL_INVITEE_BONUS_CREDITS,
  REFERRAL_MAX_REWARDED_INVITEES,
  REFERRAL_REWARD_CREDITS,
  ReferralStore,
  maskDisplayNameForInvite,
  normalizeInviteCode,
} from './referralStore';

function createTempStore(): { store: ReferralStore; filePath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnote-ref-test-'));
  const filePath = path.join(dir, 'referrals.json');
  return {
    store: new ReferralStore(filePath),
    filePath,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('ReferralStore generates stable unique invite codes and resolves them across reloads', () => {
  const { store, filePath, cleanup } = createTempStore();
  try {
    const code1 = store.getOrCreateCode('email:alice@example.com');
    const code2 = store.getOrCreateCode('email:alice@example.com');
    const bobCode = store.getOrCreateCode('email:bob@example.com');

    assert.equal(code1, code2);
    assert.notEqual(code1, bobCode);
    assert.match(code1, /^DN[A-Z0-9]{6}$/);

    const reloaded = new ReferralStore(filePath);
    const resolved = reloaded.resolveCode(code1.toLowerCase());
    assert.deepEqual(resolved, {
      inviteCode: code1,
      inviterAccountKey: 'email:alice@example.com',
    });
    assert.equal(normalizeInviteCode('  dn-abc123 '), 'DNABC123');
    assert.equal(maskDisplayNameForInvite('林小画'), '林**画');
  } finally {
    cleanup();
  }
});

test('ReferralStore awards 5 credits per invitee up to 5 invitees max and prevents self/duplicate referrals', () => {
  const { store, cleanup } = createTempStore();
  try {
    const inviterKey = 'email:inviter@example.com';
    const code = store.getOrCreateCode(inviterKey);
    const resolveInviter = (key: string) =>
      key === inviterKey ? { displayName: '邀请人小画', disabled: false } : null;

    // Self-referral blocked
    const selfRes = store.recordReferralRegistration({
      inviteCode: code,
      inviteeAccountKey: inviterKey,
      inviteeDisplayName: '邀请人小画',
      resolveInviter,
    });
    assert.equal(selfRes.applied, false);

    // 5 invited friends each grant +5 to inviter and +5 to invitee
    for (let i = 1; i <= REFERRAL_MAX_REWARDED_INVITEES; i += 1) {
      const res = store.recordReferralRegistration({
        inviteCode: code,
        inviteeAccountKey: `email:friend${i}@example.com`,
        inviteeDisplayName: `好友${i}号`,
        resolveInviter,
      });
      assert.equal(res.applied, true);
      if (res.applied) {
        assert.equal(res.inviterRewardCredits, REFERRAL_REWARD_CREDITS);
        assert.equal(res.inviteeBonusCredits, REFERRAL_INVITEE_BONUS_CREDITS);
      }
    }

    // Duplicate registration for same invitee blocked
    const dupRes = store.recordReferralRegistration({
      inviteCode: code,
      inviteeAccountKey: 'email:friend1@example.com',
      inviteeDisplayName: '好友1号',
      resolveInviter,
    });
    assert.equal(dupRes.applied, false);

    // 6th invited friend hits inviter's 5-person reward cap (0 to inviter, +5 welcome bonus to invitee)
    const sixthRes = store.recordReferralRegistration({
      inviteCode: code,
      inviteeAccountKey: 'email:friend6@example.com',
      inviteeDisplayName: '好友6号',
      resolveInviter,
    });
    assert.equal(sixthRes.applied, true);
    if (sixthRes.applied) {
      assert.equal(sixthRes.inviterRewardCredits, 0);
      assert.equal(sixthRes.inviteeBonusCredits, REFERRAL_INVITEE_BONUS_CREDITS);
    }

    const summary = store.getSummaryForUser(inviterKey);
    assert.equal(summary.totalInvited, 6);
    assert.equal(summary.rewardedCount, 5);
    assert.equal(summary.remainingRewardSlots, 0);
    assert.equal(summary.totalCreditsEarned, 25);

    const inviteeSummary = store.getSummaryForUser('email:friend1@example.com');
    assert.ok(inviteeSummary.invitedBy);
    assert.equal(inviteeSummary.invitedBy?.bonusCredits, 5);
  } finally {
    cleanup();
  }
});
