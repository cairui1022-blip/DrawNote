import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const REFERRAL_REWARD_CREDITS = 5;
export const REFERRAL_INVITEE_BONUS_CREDITS = 5;
export const REFERRAL_MAX_REWARDED_INVITEES = 5;

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export interface ReferralRecord {
  id: string;
  inviterAccountKey: string;
  inviterDisplayName: string;
  inviteeAccountKey: string;
  inviteeDisplayName: string;
  inviteCode: string;
  inviterRewardCredits: number;
  inviteeBonusCredits: number;
  createdAt: string;
}

export interface ReferralUserSummary {
  inviteCode: string;
  rewardPerInvite: number;
  inviteeBonus: number;
  maxRewardedInvitees: number;
  totalInvited: number;
  rewardedCount: number;
  remainingRewardSlots: number;
  totalCreditsEarned: number;
  invitedBy: {
    inviterDisplayName: string;
    inviteCode: string;
    bonusCredits: number;
    createdAt: string;
  } | null;
  records: Array<{
    id: string;
    inviteeDisplayName: string;
    inviterRewardCredits: number;
    createdAt: string;
  }>;
}

interface PersistedReferralState {
  codeByAccount: Record<string, string>;
  accountByCode: Record<string, string>;
  records: ReferralRecord[];
}

function nowTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function normalizeInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length < 6 || cleaned.length > 16) return '';
  return cleaned;
}

export function maskDisplayNameForInvite(raw: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '画语创作者';
  if (clean.length <= 2) return `${clean[0]}*`;
  if (clean.length <= 4) return `${clean.slice(0, 1)}**${clean.slice(-1)}`;
  return `${clean.slice(0, 2)}***${clean.slice(-2)}`;
}

function generateRandomCode(): string {
  const bytes = crypto.randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i += 1) {
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `DN${suffix}`;
}

export class ReferralStore {
  private readonly filePath: string;
  private state: PersistedReferralState;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedReferralState {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { codeByAccount: {}, accountByCode: {}, records: [] };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedReferralState>;
      const codeByAccount =
        raw?.codeByAccount && typeof raw.codeByAccount === 'object' ? { ...raw.codeByAccount } : {};
      const accountByCode: Record<string, string> = {};
      for (const [acc, code] of Object.entries(codeByAccount)) {
        const normalized = normalizeInviteCode(code);
        if (normalized) {
          codeByAccount[acc] = normalized;
          accountByCode[normalized] = acc;
        }
      }
      const records = Array.isArray(raw?.records) ? raw.records : [];
      return { codeByAccount, accountByCode, records };
    } catch {
      return { codeByAccount: {}, accountByCode: {}, records: [] };
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf-8');
  }

  getOrCreateCode(accountKey: string): string {
    const existing = this.state.codeByAccount[accountKey];
    if (existing) return existing;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = generateRandomCode();
      if (!this.state.accountByCode[candidate]) {
        this.state.codeByAccount[accountKey] = candidate;
        this.state.accountByCode[candidate] = accountKey;
        this.saveToDisk();
        return candidate;
      }
    }
    const fallback = `DN${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    this.state.codeByAccount[accountKey] = fallback;
    this.state.accountByCode[fallback] = accountKey;
    this.saveToDisk();
    return fallback;
  }

  resolveCode(rawCode: unknown): { inviteCode: string; inviterAccountKey: string } | null {
    const inviteCode = normalizeInviteCode(rawCode);
    if (!inviteCode) return null;
    const inviterAccountKey = this.state.accountByCode[inviteCode];
    if (!inviterAccountKey) return null;
    return { inviteCode, inviterAccountKey };
  }

  getRewardedCount(inviterAccountKey: string): number {
    return this.state.records.filter(
      (r) => r.inviterAccountKey === inviterAccountKey && r.inviterRewardCredits > 0
    ).length;
  }

  hasRemainingRewardSlots(inviterAccountKey: string): boolean {
    return this.getRewardedCount(inviterAccountKey) < REFERRAL_MAX_REWARDED_INVITEES;
  }

  recordReferralRegistration(params: {
    inviteCode: unknown;
    inviteeAccountKey: string;
    inviteeDisplayName: string;
    resolveInviter: (inviterAccountKey: string) => { displayName: string; disabled?: boolean } | null;
    now?: string;
  }):
    | {
        applied: true;
        record: ReferralRecord;
        inviterAccountKey: string;
        inviterDisplayName: string;
        inviterRewardCredits: number;
        inviteeBonusCredits: number;
      }
    | { applied: false; reason: string } {
    const resolved = this.resolveCode(params.inviteCode);
    if (!resolved) {
      return { applied: false, reason: 'invalid_code' };
    }
    if (resolved.inviterAccountKey === params.inviteeAccountKey) {
      return { applied: false, reason: 'self_referral' };
    }
    const alreadyBound = this.state.records.some(
      (r) => r.inviteeAccountKey === params.inviteeAccountKey
    );
    if (alreadyBound) {
      return { applied: false, reason: 'already_referred' };
    }
    const inviterInfo = params.resolveInviter(resolved.inviterAccountKey);
    if (!inviterInfo || inviterInfo.disabled) {
      return { applied: false, reason: 'inviter_unavailable' };
    }

    const rewardedSoFar = this.getRewardedCount(resolved.inviterAccountKey);
    const inviterRewardCredits =
      rewardedSoFar < REFERRAL_MAX_REWARDED_INVITEES ? REFERRAL_REWARD_CREDITS : 0;
    const inviteeBonusCredits = REFERRAL_INVITEE_BONUS_CREDITS;

    const record: ReferralRecord = {
      id: `ref_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      inviterAccountKey: resolved.inviterAccountKey,
      inviterDisplayName: inviterInfo.displayName || '画语创作者',
      inviteeAccountKey: params.inviteeAccountKey,
      inviteeDisplayName: params.inviteeDisplayName || '新注册创作者',
      inviteCode: resolved.inviteCode,
      inviterRewardCredits,
      inviteeBonusCredits,
      createdAt: params.now ?? nowTimestamp(),
    };

    this.state.records.unshift(record);
    this.saveToDisk();

    return {
      applied: true,
      record,
      inviterAccountKey: resolved.inviterAccountKey,
      inviterDisplayName: record.inviterDisplayName,
      inviterRewardCredits,
      inviteeBonusCredits,
    };
  }

  getSummaryForUser(accountKey: string): ReferralUserSummary {
    const inviteCode = this.getOrCreateCode(accountKey);
    const myRecords = this.state.records.filter((r) => r.inviterAccountKey === accountKey);
    const rewardedCount = myRecords.filter((r) => r.inviterRewardCredits > 0).length;
    const totalCreditsEarned = myRecords.reduce((sum, r) => sum + r.inviterRewardCredits, 0);
    const invitedRecord = this.state.records.find((r) => r.inviteeAccountKey === accountKey);

    return {
      inviteCode,
      rewardPerInvite: REFERRAL_REWARD_CREDITS,
      inviteeBonus: REFERRAL_INVITEE_BONUS_CREDITS,
      maxRewardedInvitees: REFERRAL_MAX_REWARDED_INVITEES,
      totalInvited: myRecords.length,
      rewardedCount,
      remainingRewardSlots: Math.max(0, REFERRAL_MAX_REWARDED_INVITEES - rewardedCount),
      totalCreditsEarned,
      invitedBy: invitedRecord
        ? {
            inviterDisplayName: maskDisplayNameForInvite(invitedRecord.inviterDisplayName),
            inviteCode: invitedRecord.inviteCode,
            bonusCredits: invitedRecord.inviteeBonusCredits,
            createdAt: invitedRecord.createdAt,
          }
        : null,
      records: myRecords.slice(0, 20).map((r) => ({
        id: r.id,
        inviteeDisplayName: maskDisplayNameForInvite(r.inviteeDisplayName),
        inviterRewardCredits: r.inviterRewardCredits,
        createdAt: r.createdAt,
      })),
    };
  }
}
