import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Gift,
  KeyRound,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { copyTextToClipboard } from '../utils/clipboard';
import type {
  AdminUserSummary,
  AdminUsersOverview,
  RedeemCodeRecord,
} from '../types';

interface UsersAndCodesAdminPanelProps {
  adminToken: string;
  onAdminUnauthorized?: () => void;
}

type PanelSubTab = 'users' | 'codes';

function isCodeExpiredLocal(record: RedeemCodeRecord): boolean {
  if (!record.expiresAt) return false;
  const ms = Date.parse(`${record.expiresAt}T23:59:59`);
  if (!Number.isFinite(ms)) return false;
  return Date.now() > ms;
}

function getCodeStatus(record: RedeemCodeRecord): {
  key: 'active' | 'disabled' | 'exhausted' | 'expired';
  label: string;
  toneClass: string;
} {
  if (!record.enabled) {
    return { key: 'disabled', label: '已停用', toneClass: 'text-[var(--muted)]' };
  }
  if (isCodeExpiredLocal(record)) {
    return { key: 'expired', label: '已过期', toneClass: 'text-[#9e3124]' };
  }
  if (record.usedCount >= record.maxUses) {
    return { key: 'exhausted', label: '已领完', toneClass: 'text-[#8a5a18]' };
  }
  return { key: 'active', label: '生效中', toneClass: 'text-[var(--green)]' };
}

export function UsersAndCodesAdminPanel({
  adminToken,
  onAdminUnauthorized,
}: UsersAndCodesAdminPanelProps) {
  const [subTab, setSubTab] = useState<PanelSubTab>('users');
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<AdminUsersOverview | null>(null);
  const [codes, setCodes] = useState<RedeemCodeRecord[]>([]);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // User filter & selection state
  const [userSearch, setUserSearch] = useState('');
  const [authFilter, setAuthFilter] = useState<'all' | 'email' | 'phone' | 'disabled'>('all');
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>('');
  const [creditDeltaInput, setCreditDeltaInput] = useState('10');
  const [creditReasonInput, setCreditReasonInput] = useState('');
  const [creditBusy, setCreditBusy] = useState(false);
  const [accountStatusBusy, setAccountStatusBusy] = useState(false);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetPasswordBusy, setResetPasswordBusy] = useState(false);

  // Redeem code generator & filter state
  const [genCount, setGenCount] = useState('5');
  const [genCredits, setGenCredits] = useState('10');
  const [genMaxUses, setGenMaxUses] = useState('1');
  const [genPrefix, setGenPrefix] = useState('HR');
  const [genExpiresAt, setGenExpiresAt] = useState('');
  const [genNote, setGenNote] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [lastCreatedBatch, setLastCreatedBatch] = useState<RedeemCodeRecord[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [codeSearch, setCodeSearch] = useState('');
  const [codeStatusFilter, setCodeStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [expandedCode, setExpandedCode] = useState<string | null>(null);
  const [codeActionBusy, setCodeActionBusy] = useState<string | null>(null);
  const [confirmDeleteCode, setConfirmDeleteCode] = useState<string | null>(null);

  const authHeaders = useCallback(
    (json = false): Record<string, string> => ({
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${adminToken}`,
    }),
    [adminToken]
  );

  const showFeedback = (ok: boolean, text: string) => {
    setFeedback({ ok, text });
    window.setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 3600);
  };

  const onAdminUnauthorizedRef = useRef(onAdminUnauthorized);
  onAdminUnauthorizedRef.current = onAdminUnauthorized;

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [usersRes, codesRes] = await Promise.all([
        fetch('/api/admin/users', { headers: authHeaders(false) }),
        fetch('/api/admin/redeem-codes', { headers: authHeaders(false) }),
      ]);
      if (usersRes.status === 401 || codesRes.status === 401) {
        onAdminUnauthorizedRef.current?.();
        return;
      }
      const [usersData, codesData] = await Promise.all([usersRes.json(), codesRes.json()]);
      if (usersRes.ok && usersData?.overview) {
        const nextOverview = usersData.overview as AdminUsersOverview;
        setOverview(nextOverview);
        setSelectedAccountKey((prev) => {
          if (prev && nextOverview.users.some((u) => u.accountKey === prev)) return prev;
          return nextOverview.users[0]?.accountKey ?? '';
        });
      }
      if (codesRes.ok && Array.isArray(codesData?.codes)) {
        setCodes(codesData.codes as RedeemCodeRecord[]);
      }
    } catch {
      showFeedback(false, '加载用户与兑换码数据失败，请刷新重试。');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    setResetPasswordInput('');
    setCreditReasonInput('');
  }, [selectedAccountKey]);

  const filteredUsers = useMemo<AdminUserSummary[]>(() => {
    const list = overview?.users ?? [];
    const q = userSearch.trim().toLowerCase();
    return list.filter((user) => {
      if (authFilter === 'disabled' && !user.disabled) return false;
      if ((authFilter === 'email' || authFilter === 'phone') && user.authType !== authFilter) {
        return false;
      }
      if (!q) return true;
      return `${user.displayName} ${user.email ?? ''} ${user.phone ?? ''} ${user.accountKey} ${user.redeemedCodes.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [overview, userSearch, authFilter]);

  const selectedUser = useMemo<AdminUserSummary | null>(() => {
    if (filteredUsers.length === 0) return null;
    return (
      filteredUsers.find((u) => u.accountKey === selectedAccountKey) ??
      filteredUsers[0] ??
      null
    );
  }, [selectedAccountKey, filteredUsers]);

  const activeCodesCount = useMemo(
    () => codes.filter((c) => getCodeStatus(c).key === 'active').length,
    [codes]
  );

  const totalCodeUses = useMemo(
    () => codes.reduce((sum, c) => sum + c.usedCount, 0),
    [codes]
  );

  const filteredCodes = useMemo(() => {
    const q = codeSearch.trim().toLowerCase();
    return codes.filter((c) => {
      const status = getCodeStatus(c).key;
      if (codeStatusFilter === 'active' && status !== 'active') return false;
      if (codeStatusFilter === 'inactive' && status === 'active') return false;
      if (!q) return true;
      return `${c.code} ${c.note} ${c.createdBy}`.toLowerCase().includes(q);
    });
  }, [codes, codeSearch, codeStatusFilter]);

  const copyText = async (key: string, text: string, successMsg: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      showFeedback(true, successMsg);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } else {
      showFeedback(false, '浏览器剪贴板受限，请手动选中复制。');
    }
  };

  const handleAdjustCredits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser || creditBusy) return;
    const delta = Number(creditDeltaInput);
    if (!Number.isFinite(delta) || Math.trunc(delta) === 0) {
      showFeedback(false, '请输入非零整数（正数为赠送，负数为扣减）。');
      return;
    }
    setCreditBusy(true);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(selectedUser.accountKey)}/credits`,
        {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({
            deltaCredits: Math.trunc(delta),
            reason: creditReasonInput.trim(),
          }),
        }
      );
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '额度调整失败。');
        return;
      }
      if (data.overview) {
        setOverview(data.overview as AdminUsersOverview);
      }
      setCreditReasonInput('');
      showFeedback(true, data.message || '已更新用户额度。');
    } catch {
      showFeedback(false, '网络请求失败，未能保存额度调整。');
    } finally {
      setCreditBusy(false);
    }
  };

  const handleToggleAccountDisabled = async (user: AdminUserSummary) => {
    if (accountStatusBusy) return;
    setAccountStatusBusy(true);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(user.accountKey)}/status`,
        {
          method: 'PATCH',
          headers: authHeaders(true),
          body: JSON.stringify({ disabled: !user.disabled }),
        }
      );
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '更新账号状态失败。');
        return;
      }
      if (data.overview) {
        setOverview(data.overview as AdminUsersOverview);
      }
      showFeedback(true, data.message || (user.disabled ? '已重新启用该账号。' : '已停用该账号。'));
    } catch {
      showFeedback(false, '网络请求失败，未能更新账号状态。');
    } finally {
      setAccountStatusBusy(false);
    }
  };

  const handleResetUserPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser || resetPasswordBusy) return;
    if (resetPasswordInput.length < 8 || resetPasswordInput.length > 72) {
      showFeedback(false, '新密码长度需在 8–72 位之间。');
      return;
    }
    setResetPasswordBusy(true);
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(selectedUser.accountKey)}/reset-password`,
        {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify({ newPassword: resetPasswordInput }),
        }
      );
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '重置用户密码失败。');
        return;
      }
      if (data.overview) {
        setOverview(data.overview as AdminUsersOverview);
      }
      setResetPasswordInput('');
      showFeedback(true, data.message || '已重置该邮箱用户的登录密码。');
    } catch {
      showFeedback(false, '网络请求失败，未能重置密码。');
    } finally {
      setResetPasswordBusy(false);
    }
  };

  const handleExportCodesCsv = () => {
    if (filteredCodes.length === 0) {
      showFeedback(false, '当前列表暂无可导出的兑换码。');
      return;
    }
    const header = ['兑换码', '单码额度', '已使用', '人数上限', '状态', '有效期', '备注', '创建时间'];
    const escapeCell = (val: string | number) => {
      const str = String(val);
      const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const rows = filteredCodes.map((record) => [
      record.code,
      record.credits,
      record.usedCount,
      record.maxUses,
      getCodeStatus(record).label,
      record.expiresAt || '长期有效',
      record.note || '',
      record.createdAt,
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((row) => row.map(escapeCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `drawnote-redeem-codes-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showFeedback(true, `已导出 ${filteredCodes.length} 条兑换码记录（CSV）。`);
  };

  const handleGenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (genBusy) return;
    setGenBusy(true);
    try {
      const res = await fetch('/api/admin/redeem-codes', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({
          count: Number(genCount),
          credits: Number(genCredits),
          maxUses: Number(genMaxUses),
          prefix: genPrefix.trim(),
          note: genNote.trim(),
          expiresAt: genExpiresAt.trim() || undefined,
        }),
      });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '生成兑换码失败。');
        return;
      }
      if (Array.isArray(data.codes)) {
        setCodes(data.codes as RedeemCodeRecord[]);
      }
      if (Array.isArray(data.created)) {
        setLastCreatedBatch(data.created as RedeemCodeRecord[]);
      }
      showFeedback(true, data.message || '已生成新兑换码。');
    } catch {
      showFeedback(false, '网络请求失败，请稍后重试。');
    } finally {
      setGenBusy(false);
    }
  };

  const handleToggleCodeEnabled = async (record: RedeemCodeRecord) => {
    setCodeActionBusy(record.code);
    try {
      const res = await fetch(`/api/admin/redeem-codes/${encodeURIComponent(record.code)}`, {
        method: 'PATCH',
        headers: authHeaders(true),
        body: JSON.stringify({ enabled: !record.enabled }),
      });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '更新兑换码状态失败。');
        return;
      }
      if (Array.isArray(data.codes)) {
        setCodes(data.codes as RedeemCodeRecord[]);
      }
      showFeedback(true, `兑换码 ${record.code} 已${record.enabled ? '停用' : '重新启用'}。`);
    } catch {
      showFeedback(false, '网络请求异常，请重试。');
    } finally {
      setCodeActionBusy(null);
    }
  };

  const handleDeleteCode = async (record: RedeemCodeRecord) => {
    setCodeActionBusy(record.code);
    setConfirmDeleteCode(null);
    try {
      const res = await fetch(`/api/admin/redeem-codes/${encodeURIComponent(record.code)}`, {
        method: 'DELETE',
        headers: authHeaders(false),
      });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '删除兑换码失败。');
        return;
      }
      if (Array.isArray(data.codes)) {
        setCodes(data.codes as RedeemCodeRecord[]);
      }
      setLastCreatedBatch((prev) => prev.filter((item) => item.code !== record.code));
      if (expandedCode === record.code) setExpandedCode(null);
      showFeedback(true, `已删除兑换码 ${record.code}。`);
    } catch {
      showFeedback(false, '网络请求异常，未能删除。');
    } finally {
      setCodeActionBusy(null);
    }
  };

  return (
    <div className="mt-5 space-y-5">
      {/* Inline Status Banner */}
      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-[#c5dccb] bg-[#f0f7f2] text-[var(--green)]'
              : 'border-[#e7c3be] bg-[#fdf4f3] text-[#9e3124]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="关闭提示"
            className="cursor-pointer opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* KPI Metrics Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[var(--border)] bg-white px-4 py-3.5">
          <p className="text-[11px] font-medium text-[var(--muted)]">登录用户总数</p>
          <p className="font-tabular mt-1 text-2xl font-bold text-[var(--ink)]">
            {overview?.totalUsers ?? 0}
          </p>
          <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
            今日活跃 {overview?.activeTodayUsers ?? 0} · 邮箱 {overview?.emailRegisteredUsers ?? 0} · 手机{' '}
            {overview?.phoneRegisteredUsers ?? 0}
            {(overview?.disabledUsers ?? 0) > 0 ? ` · 停用 ${overview?.disabledUsers}` : ''}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-white px-4 py-3.5">
          <p className="text-[11px] font-medium text-[var(--muted)]">累计生图消耗</p>
          <p className="font-tabular mt-1 text-2xl font-bold text-[var(--ink)]">
            {overview?.totalImagesGenerated ?? 0}
          </p>
          <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
            用户剩余总额度 {overview?.totalRemainingCredits ?? 0} 次
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-white px-4 py-3.5">
          <p className="text-[11px] font-medium text-[var(--muted)]">累计提示词生成</p>
          <p className="font-tabular mt-1 text-2xl font-bold text-[var(--ink)]">
            {overview?.totalPromptsGenerated ?? 0}
          </p>
          <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
            跨账号累计兑换 {overview?.totalCodeRedemptions ?? 0} 次
          </p>
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-white px-4 py-3.5">
          <p className="text-[11px] font-medium text-[var(--muted)]">生效中兑换码</p>
          <p className="font-tabular mt-1 text-2xl font-bold text-[var(--green)]">
            {activeCodesCount}
            <span className="ml-1 text-sm font-normal text-[var(--muted)]">/ {codes.length}</span>
          </p>
          <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
            已发放兑换 {totalCodeUses} 人次
          </p>
        </div>
      </div>

      {/* Sub-Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="用户与兑换码子视图"
          className="inline-flex rounded-xl border border-[var(--border)] bg-white p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'users'}
            onClick={() => setSubTab('users')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              subTab === 'users'
                ? 'bg-[var(--ink)] text-white'
                : 'text-[var(--ink-soft)] hover:bg-[var(--light)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>登录用户与使用情况 ({overview?.totalUsers ?? 0})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'codes'}
            onClick={() => setSubTab('codes')}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              subTab === 'codes'
                ? 'bg-[var(--ink)] text-white'
                : 'text-[var(--ink-soft)] hover:bg-[var(--light)]'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            <span>兑换码生成与管理 ({codes.length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => void fetchAll()}
          disabled={loading}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--ink-soft)] hover:border-[var(--green)] hover:text-[var(--ink)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>刷新数据</span>
        </button>
      </div>

      {/* Sub-tab 1: Logged-in Users & Usage */}
      {subTab === 'users' && (
        <div className="grid items-start gap-5 lg:grid-cols-12">
          {/* Users Table */}
          <section className="overflow-hidden rounded-2xl border border-[var(--border)] bg-white lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] px-4 py-3">
              <div className="relative min-w-[200px] flex-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="搜索昵称、邮箱、手机号或已兑码…"
                  aria-label="搜索登录用户"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] py-1.5 pl-8 pr-3 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </div>

              <div className="flex items-center gap-1 text-xs">
                {(
                  [
                    { id: 'all', label: '全部' },
                    { id: 'email', label: '邮箱' },
                    { id: 'phone', label: '手机号' },
                    { id: 'disabled', label: '已停用' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAuthFilter(item.id)}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      authFilter === item.id
                        ? 'bg-[var(--ink)] text-white'
                        : 'text-[var(--muted)] hover:bg-[var(--light)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {loading && !overview ? (
              <div className="px-4 py-12 text-center text-xs text-[var(--muted)]">
                正在读取登录用户与使用统计…
              </div>
            ) : filteredUsers.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-[var(--muted)]">
                暂无匹配的登录用户记录
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-[11px] font-medium text-[var(--muted)]">
                      <th className="px-4 py-2.5">用户账号</th>
                      <th className="px-3 py-2.5 text-right">剩余额度</th>
                      <th className="px-3 py-2.5 text-right">已生图</th>
                      <th className="px-3 py-2.5 text-right">提示词</th>
                      <th className="px-4 py-2.5 text-right">最近活跃</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredUsers.map((user) => {
                      const isSelected = selectedUser?.accountKey === user.accountKey;
                      return (
                        <tr
                          key={user.accountKey}
                          onClick={() => setSelectedAccountKey(user.accountKey)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#f0f7f2]'
                              : 'hover:bg-[var(--bg)]'
                          }`}
                        >
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              onClick={() => setSelectedAccountKey(user.accountKey)}
                              className="cursor-pointer text-left"
                            >
                              <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                                <span>{user.displayName}</span>
                                {user.disabled && (
                                  <span className="text-[10px] font-semibold text-[#9e3124]">
                                    [已停用]
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                                {user.authType === 'email'
                                  ? '邮箱账号'
                                  : user.authType === 'phone'
                                  ? '手机号账号'
                                  : '历史账号'}
                                {user.emailVerified ? ' · 已验证' : ''} ·{' '}
                                <span className="font-mono">
                                  {user.email || user.phone || user.accountKey}
                                </span>
                              </div>
                            </button>
                          </td>
                          <td className="font-tabular px-3 py-3 text-right font-semibold text-[var(--ink)]">
                            {user.totalCredits}
                          </td>
                          <td className="font-tabular px-3 py-3 text-right text-[var(--ink-soft)]">
                            {user.usedCount}
                          </td>
                          <td className="font-tabular px-3 py-3 text-right text-[var(--ink-soft)]">
                            {user.promptCount}
                          </td>
                          <td className="font-tabular whitespace-nowrap px-4 py-3 text-right text-[11px] text-[var(--muted)]">
                            {user.lastActiveAt}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* User Inspector & Credit Adjustment */}
          <aside className="rounded-2xl border border-[var(--border)] bg-white p-5 lg:col-span-5">
            {!selectedUser ? (
              <div className="py-10 text-center text-xs text-[var(--muted)]">
                点击左侧任意用户，查看额度构成、已用兑换码与使用明细
              </div>
            ) : (
              <div className="space-y-5">
                <div className="border-b border-[var(--border)] pb-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-bold text-[var(--ink)]">
                        {selectedUser.displayName}
                      </h3>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted)]">
                        {selectedUser.accountKey}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs font-semibold text-[var(--green)]">
                      剩余 {selectedUser.totalCredits} 次
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-[var(--bg)] p-3 text-xs">
                    <div>
                      <dt className="text-[11px] text-[var(--muted)]">赠送 / 兑换 / 付费</dt>
                      <dd className="font-tabular mt-0.5 font-semibold text-[var(--ink)]">
                        {selectedUser.creditsGift} / {selectedUser.creditsRedeem} /{' '}
                        {selectedUser.creditsPaid}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--muted)]">生图 / 提示词</dt>
                      <dd className="font-tabular mt-0.5 font-semibold text-[var(--ink)]">
                        {selectedUser.usedCount} / {selectedUser.promptCount}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--muted)]">首次记录</dt>
                      <dd className="font-tabular mt-0.5 truncate text-[11px] font-medium text-[var(--ink-soft)]">
                        {selectedUser.createdAt.slice(0, 10)}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Manual Admin Credit Adjustment */}
                <form onSubmit={handleAdjustCredits} className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
                    <Gift className="h-3.5 w-3.5 text-[var(--green)]" aria-hidden="true" />
                    <span>手动赠送 / 调整额度</span>
                  </div>
                  <div className="grid grid-cols-12 gap-2">
                    <input
                      type="number"
                      min={-500}
                      max={500}
                      value={creditDeltaInput}
                      onChange={(e) => setCreditDeltaInput(e.target.value)}
                      aria-label="额度调整数量"
                      placeholder="+10 或 -5"
                      className="font-tabular col-span-4 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                    />
                    <input
                      type="text"
                      value={creditReasonInput}
                      onChange={(e) => setCreditReasonInput(e.target.value)}
                      aria-label="额度调整备注"
                      placeholder="备注原因（选填，如活动赠送）"
                      className="col-span-8 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {[5, 10, 20].map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setCreditDeltaInput(String(preset))}
                          className="font-tabular cursor-pointer rounded-md border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--ink-soft)] hover:border-[var(--green)] hover:text-[var(--green)]"
                        >
                          +{preset}
                        </button>
                      ))}
                    </div>
                    <button
                      type="submit"
                      disabled={creditBusy}
                      className="cursor-pointer rounded-lg bg-[var(--green)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--green-hover)] disabled:opacity-50"
                    >
                      {creditBusy ? '提交中…' : '确认调整'}
                    </button>
                  </div>
                </form>

                {/* Account Governance: Disable/Enable & Email Password Reset */}
                <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs">
                      <span className="font-semibold text-[var(--ink)]">账号状态管控</span>
                      <span
                        className={`ml-2 text-[11px] font-semibold ${
                          selectedUser.disabled ? 'text-[#9e3124]' : 'text-[var(--green)]'
                        }`}
                      >
                        {selectedUser.disabled ? '已停用' : '正常使用中'}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={accountStatusBusy}
                      onClick={() => void handleToggleAccountDisabled(selectedUser)}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                        selectedUser.disabled
                          ? 'border-[#c5dccb] bg-white text-[var(--green)] hover:bg-[#f0f7f2]'
                          : 'border-[#e7c3be] bg-white text-[#9e3124] hover:bg-[#fdf4f3]'
                      }`}
                    >
                      {selectedUser.disabled ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>重新启用</span>
                        </>
                      ) : (
                        <>
                          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>停用账号</span>
                        </>
                      )}
                    </button>
                  </div>

                  {(selectedUser.authType === 'email' || selectedUser.authType === 'phone') && (
                    <form
                      onSubmit={handleResetUserPassword}
                      className="border-t border-[var(--border)] pt-3"
                    >
                      <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink)]">
                        <LockKeyhole className="h-3.5 w-3.5 text-[var(--green)]" aria-hidden="true" />
                        <span>
                          管理员重置{selectedUser.authType === 'phone' ? '手机号' : '邮箱'}登录密码
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          minLength={8}
                          maxLength={72}
                          value={resetPasswordInput}
                          onChange={(e) => setResetPasswordInput(e.target.value)}
                          placeholder="输入新密码（8–72 位）"
                          aria-label="重置用户新密码"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                        />
                        <button
                          type="submit"
                          disabled={resetPasswordBusy || resetPasswordInput.length < 8}
                          className="cursor-pointer whitespace-nowrap rounded-lg bg-[var(--ink)] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#2e2e2b] disabled:opacity-50"
                        >
                          {resetPasswordBusy ? '重置中…' : '重置密码'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Redeemed Codes */}
                <div>
                  <h4 className="text-xs font-semibold text-[var(--ink)]">
                    已使用兑换码（{selectedUser.redeemedCodes.length}）
                  </h4>
                  {selectedUser.redeemedCodes.length === 0 ? (
                    <p className="mt-1.5 text-[11px] text-[var(--muted)]">暂未使用过兑换码</p>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {selectedUser.redeemedCodes.map((code) => (
                        <span
                          key={code}
                          className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink)]"
                        >
                          {code}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Usage & Credit Activity Logs */}
                <div>
                  <h4 className="text-xs font-semibold text-[var(--ink)]">
                    近期使用与额度明细（最近 {selectedUser.creditLogs.length} 条）
                  </h4>
                  <div className="subtle-scroll mt-2 max-h-60 space-y-2 overflow-y-auto pr-1">
                    {selectedUser.creditLogs.length === 0 ? (
                      <p className="text-[11px] text-[var(--muted)]">暂无操作流水</p>
                    ) : (
                      selectedUser.creditLogs.map((log) => {
                        const isPositive = /(^|\s)\+\d/.test(log.delta.trim());
                        return (
                          <div
                            key={log.id}
                            className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-[var(--ink)]">{log.title}</p>
                              <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                                {log.detail}
                              </p>
                              <p className="font-tabular mt-0.5 text-[10px] text-[var(--muted)]">
                                {log.createdAt}
                              </p>
                            </div>
                            <span
                              className={`font-tabular shrink-0 font-semibold ${
                                isPositive ? 'text-[var(--green)]' : 'text-[var(--ink)]'
                              }`}
                            >
                              {log.delta}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Sub-tab 2: Redeem Code Generator & Management */}
      {subTab === 'codes' && (
        <div className="space-y-5">
          {/* Batch Generator Card */}
          <form
            onSubmit={handleGenerateCodes}
            className="rounded-2xl border border-[var(--border)] bg-white p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
              <div>
                <h3 className="text-sm font-bold text-[var(--ink)]">批量生成兑换码</h3>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  生成的兑换码立即可在用户端「我的 → 额度与兑换码」中兑换，支持自定义额度、人数上限与有效期。
                </p>
              </div>
              <button
                type="submit"
                disabled={genBusy}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--green)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--green-hover)] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{genBusy ? '正在生成…' : '立即生成兑换码'}</span>
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">生成数量 (1–50)</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={genCount}
                  onChange={(e) => setGenCount(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">单码额度 (次)</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={genCredits}
                  onChange={(e) => setGenCredits(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">可用人数上限</span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={genMaxUses}
                  onChange={(e) => setGenMaxUses(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">前缀 (2–6位)</span>
                <input
                  type="text"
                  maxLength={6}
                  value={genPrefix}
                  onChange={(e) => setGenPrefix(e.target.value.toUpperCase())}
                  placeholder="HR"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 font-mono text-xs uppercase text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">有效期至（选填）</span>
                <input
                  type="date"
                  value={genExpiresAt}
                  onChange={(e) => setGenExpiresAt(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">备注 / 活动标签</span>
                <input
                  type="text"
                  maxLength={80}
                  value={genNote}
                  onChange={(e) => setGenNote(e.target.value)}
                  placeholder="如：小红书福利"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>
            </div>

            {lastCreatedBatch.length > 0 && (
              <div className="mt-4 rounded-xl border border-[#c5dccb] bg-[#f4faf6] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[var(--green)]">
                    刚刚生成 {lastCreatedBatch.length} 个兑换码（每码 +{lastCreatedBatch[0].credits}{' '}
                    次，限 {lastCreatedBatch[0].maxUses} 人使用）
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'batch',
                        lastCreatedBatch.map((item) => item.code).join('\n'),
                        `已复制全部 ${lastCreatedBatch.length} 个新兑换码`
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--green)] px-3 py-1 text-xs font-semibold text-white hover:bg-[var(--green-hover)]"
                  >
                    {copiedKey === 'batch' ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedKey === 'batch' ? '已复制本批' : '一键复制全部新码'}</span>
                  </button>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {lastCreatedBatch.map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() =>
                        void copyText(item.code, item.code, `已复制兑换码 ${item.code}`)
                      }
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#c5dccb] bg-white px-2.5 py-1 font-mono text-xs font-semibold text-[var(--ink)] hover:border-[var(--green)]"
                    >
                      <span>{item.code}</span>
                      {copiedKey === item.code ? (
                        <Check className="h-3 w-3 text-[var(--green)]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3 text-[var(--muted)]" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </form>

          {/* Redeem Codes Table */}
          <section className="overflow-hidden rounded-2xl border border-[var(--border)] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] px-4 py-3">
              <div className="relative min-w-[200px] flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={codeSearch}
                  onChange={(e) => setCodeSearch(e.target.value)}
                  placeholder="搜索兑换码或活动备注…"
                  aria-label="搜索兑换码"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] py-1.5 pl-8 pr-3 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'active', label: '生效中' },
                      { id: 'inactive', label: '已停用 / 用完' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setCodeStatusFilter(item.id)}
                      className={`cursor-pointer rounded-lg px-2.5 py-1 font-medium transition-colors ${
                        codeStatusFilter === item.id
                          ? 'bg-[var(--ink)] text-white'
                          : 'text-[var(--muted)] hover:bg-[var(--light)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleExportCodesCsv}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border)] bg-white px-2.5 py-1 font-medium text-[var(--ink)] hover:border-[var(--green)] hover:bg-[var(--light)]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>导出 CSV</span>
                </button>
              </div>
            </div>

            {filteredCodes.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-[var(--muted)]">
                暂无兑换码记录，可在上方表单一键批量生成。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--bg)] text-[11px] font-medium text-[var(--muted)]">
                      <th className="px-4 py-2.5">兑换码</th>
                      <th className="px-3 py-2.5 text-right">单码额度</th>
                      <th className="px-3 py-2.5 text-right">使用进度</th>
                      <th className="px-3 py-2.5">状态</th>
                      <th className="px-3 py-2.5">备注 / 有效期</th>
                      <th className="px-4 py-2.5 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredCodes.map((record) => {
                      const status = getCodeStatus(record);
                      const isExpanded = expandedCode === record.code;
                      const busy = codeActionBusy === record.code;
                      return (
                        <tr key={record.code} className="align-top hover:bg-[var(--bg)]/70">
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-[var(--ink)]">
                                {record.code}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  void copyText(
                                    record.code,
                                    record.code,
                                    `已复制兑换码 ${record.code}`
                                  )
                                }
                                aria-label={`复制兑换码 ${record.code}`}
                                className="cursor-pointer rounded p-1 text-[var(--muted)] hover:bg-[var(--light)] hover:text-[var(--ink)]"
                              >
                                {copiedKey === record.code ? (
                                  <Check className="h-3.5 w-3.5 text-[var(--green)]" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                            <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
                              创建于 {record.createdAt} · {record.createdBy}
                            </p>
                            {isExpanded && (
                              <div className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[11px]">
                                <p className="font-semibold text-[var(--ink-soft)]">
                                  领取记录（{record.redemptions.length}）
                                </p>
                                {record.redemptions.length === 0 ? (
                                  <p className="mt-1 text-[var(--muted)]">暂无用户领取</p>
                                ) : (
                                  <ul className="mt-1 space-y-1">
                                    {record.redemptions.map((entry) => (
                                      <li
                                        key={`${entry.accountKey}_${entry.redeemedAt}`}
                                        className="flex items-center justify-between gap-3 text-[var(--ink-soft)]"
                                      >
                                        <span>
                                          {entry.displayName}{' '}
                                          <span className="font-mono text-[10px] text-[var(--muted)]">
                                            ({entry.accountKey})
                                          </span>
                                        </span>
                                        <span className="font-tabular text-[10px] text-[var(--muted)]">
                                          {entry.redeemedAt}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="font-tabular px-3 py-3 text-right font-semibold text-[var(--ink)]">
                            +{record.credits}
                          </td>
                          <td className="font-tabular px-3 py-3 text-right text-[var(--ink-soft)]">
                            {record.usedCount} / {record.maxUses}
                          </td>
                          <td className={`px-3 py-3 font-semibold ${status.toneClass}`}>
                            {status.label}
                          </td>
                          <td className="px-3 py-3 text-[var(--ink-soft)]">
                            <div>{record.note || '—'}</div>
                            <div className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
                              {record.expiresAt ? `截止 ${record.expiresAt}` : '长期有效'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedCode(isExpanded ? null : record.code)
                                }
                                className="cursor-pointer text-[11px] font-medium text-[var(--ink-soft)] hover:text-[var(--green)]"
                              >
                                {isExpanded ? '收起记录' : `领取记录 (${record.redemptions.length})`}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleToggleCodeEnabled(record)}
                                className="cursor-pointer rounded-md border border-[var(--border)] bg-white px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--green)] disabled:opacity-50"
                              >
                                {record.enabled ? '停用' : '启用'}
                              </button>
                              {confirmDeleteCode === record.code ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleDeleteCode(record)}
                                    className="cursor-pointer rounded-md bg-[#9e3124] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#7d241a] disabled:opacity-50"
                                  >
                                    确认删除
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteCode(null)}
                                    className="cursor-pointer rounded-md border border-[var(--border)] bg-white px-2 py-1 text-[11px] text-[var(--ink-soft)] hover:bg-[var(--light)]"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmDeleteCode(record.code)}
                                  aria-label={`删除兑换码 ${record.code}`}
                                  className="cursor-pointer rounded-md p-1 text-[var(--muted)] hover:bg-[#fdf4f3] hover:text-[#9e3124] disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
