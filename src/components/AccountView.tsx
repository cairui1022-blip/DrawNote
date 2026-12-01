import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  Bookmark,
  Check,
  Copy,
  Download,
  Gift,
  KeyRound,
  Loader2,
  LogOut,
  Pencil,
  Pin,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
} from 'lucide-react';
import { LAYOUTS, PURPOSES, STYLES } from '../data/catalog';
import { summarizeDraftConditions } from '../utils/promptEngine';
import { downloadImagesAsZip } from '../utils/zipExport';
import { copyTextToClipboard, downloadSingleImage } from '../utils/clipboard';
import type {
  CreationDraft,
  CreditPlan,
  PaymentOrderRecord,
  PromptHistoryRecord,
  ReferralSummary,
  ServerUserQuota,
  StyleItem,
  UserSession,
  UserTemplate,
} from '../types';

export type AccountTab = 'credits' | 'tasks' | 'templates' | 'invites' | 'orders';

interface AccountViewProps {
  session: UserSession;
  userAuthToken?: string | null;
  onUserTokenRefreshed?: (token: string) => void;
  styles: StyleItem[];
  activeTab: AccountTab;
  history: PromptHistoryRecord[];
  templates: UserTemplate[];
  onChangeTab: (tab: AccountTab) => void;
  onReplayDraft: (draft: CreationDraft, promptRecord: PromptHistoryRecord) => void;
  onApplyTemplate: (template: UserTemplate) => void;
  onRenameTemplate: (id: string, name: string) => void;
  onDeleteTemplate: (id: string) => void;
  onTogglePinTemplate: (id: string) => void;
  onRedeemCode: (code: string) => Promise<{ ok: boolean; message: string }>;
  onQuotaUpdated?: (quota: ServerUserQuota) => void;
  onOpenRecharge: (planId?: string) => void;
  onResumePendingOrder?: (orderNo: string) => void;
  ordersRefreshKey?: number;
  onReturnWorkbench: () => void;
  onSessionExpired?: (reason?: string) => void;
  onLogout: () => void;
}

const FORMAT_LABELS: Record<string, string> = {
  cn_natural: '中文通用',
  en_mj: 'Midjourney 英文',
  safe_style: '去作者名安全版',
};

export function AccountView({
  session,
  userAuthToken,
  onUserTokenRefreshed,
  styles,
  activeTab,
  history,
  templates,
  onChangeTab,
  onReplayDraft,
  onApplyTemplate,
  onRenameTemplate,
  onDeleteTemplate,
  onTogglePinTemplate,
  onRedeemCode,
  onQuotaUpdated,
  onOpenRecharge,
  onResumePendingOrder,
  ordersRefreshKey = 0,
  onReturnWorkbench,
  onSessionExpired,
  onLogout,
}: AccountViewProps) {
  const [taskFilter, setTaskFilter] = useState<'all' | 'prompt' | 'image'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeFrameByRecordId, setActiveFrameByRecordId] = useState<Record<string, number>>({});
  const [zipBusyRecordId, setZipBusyRecordId] = useState<string | null>(null);
  const [zipFeedbackByRecordId, setZipFeedbackByRecordId] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [downloadingImageKey, setDownloadingImageKey] = useState<string | null>(null);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingTemplateName, setEditingTemplateName] = useState('');
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<string | null>(null);
  const [redeemInput, setRedeemInput] = useState('');
  const [redeemFeedback, setRedeemFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteCodeCopied, setInviteCodeCopied] = useState(false);
  const [inviteCopyError, setInviteCopyError] = useState<string | null>(null);
  const [referralSummary, setReferralSummary] = useState<ReferralSummary | null>(null);
  const [referralLoading, setReferralLoading] = useState(false);

  // Alipay plans & user orders state
  const [creditPlans, setCreditPlans] = useState<CreditPlan[]>([]);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrderRecord[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [syncingOrderNo, setSyncingOrderNo] = useState<string | null>(null);
  const [orderSyncFeedback, setOrderSyncFeedback] = useState<{
    orderNo: string;
    ok: boolean;
    message: string;
  } | null>(null);

  // Account password update state (supports both email & phone)
  const [pwPanelOpen, setPwPanelOpen] = useState(false);
  const [curPassword, setCurPassword] = useState('');
  const [nextPassword, setNextPassword] = useState('');
  const [confirmNextPassword, setConfirmNextPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/payments/plans')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.plans)) {
          setCreditPlans(data.plans as CreditPlan[]);
        }
      })
      .catch(() => {
        // Ignore plans fetch error
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!session && !userAuthToken) {
      setPaymentOrders([]);
      return;
    }
    let cancelled = false;
    setOrdersLoading(true);
    fetch('/api/payments/orders', {
      credentials: 'same-origin',
      headers: userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : undefined,
    })
      .then((res) => {
        if (res.status === 401) {
          if (!cancelled) {
            onSessionExpired?.('登录状态已失效，请重新登录后查看订单记录。');
          }
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.orders)) {
          setPaymentOrders(data.orders as PaymentOrderRecord[]);
        }
      })
      .catch(() => {
        // Ignore order history fetch error
      })
      .finally(() => {
        if (!cancelled) setOrdersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.accountKey, userAuthToken, ordersRefreshKey, activeTab]);

  useEffect(() => {
    if (!session && !userAuthToken) {
      setReferralSummary(null);
      return;
    }
    let cancelled = false;
    setReferralLoading(true);
    fetch('/api/referrals/me', {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : undefined,
    })
      .then((res) => {
        if (res.status === 401) {
          if (!cancelled) {
            onSessionExpired?.('登录状态已失效，请重新登录后查看邀请记录。');
          }
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (!cancelled && data?.ok && data.summary) {
          setReferralSummary(data.summary as ReferralSummary);
        }
      })
      .catch(() => {
        // Ignore referral fetch error
      })
      .finally(() => {
        if (!cancelled) setReferralLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.accountKey, userAuthToken, activeTab]);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!session && !userAuthToken) || pwBusy) return;
    setPwFeedback(null);
    if (nextPassword.length < 8 || nextPassword.length > 72) {
      setPwFeedback({ ok: false, message: '新密码长度需在 8–72 位之间。' });
      return;
    }
    if (nextPassword !== confirmNextPassword) {
      setPwFeedback({ ok: false, message: '两次输入的新密码不一致。' });
      return;
    }
    setPwBusy(true);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : {}),
        },
        body: JSON.stringify({
          currentPassword: curPassword,
          newPassword: nextPassword,
        }),
      });
      if (res.status === 401) {
        onSessionExpired?.('登录状态已失效，请重新登录后修改密码。');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setPwFeedback({ ok: false, message: data.message || '修改密码失败。' });
        return;
      }
      if (typeof data.token === 'string') {
        onUserTokenRefreshed?.(data.token);
      }
      setCurPassword('');
      setNextPassword('');
      setConfirmNextPassword('');
      setPwFeedback({ ok: true, message: data.message || '登录密码已修改成功。' });
    } catch {
      setPwFeedback({ ok: false, message: '网络请求异常，请稍后重试。' });
    } finally {
      setPwBusy(false);
    }
  };

  const sortedTemplates = [...templates].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const totalCredits = session.creditsGift + session.creditsRedeem + session.creditsPaid;

  const filteredTasks = history.filter((item) => {
    if (taskFilter === 'all') return true;
    return item.type === taskFilter;
  });

  const handleCopyTask = async (record: PromptHistoryRecord) => {
    const ok = await copyTextToClipboard(record.promptText);
    if (ok) {
      setCopiedId(record.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    }
  };

  const handleDownloadTaskImage = async (record: PromptHistoryRecord, url: string, frameIndex: number) => {
    const key = `${record.id}_${frameIndex}`;
    if (downloadingImageKey) return;
    setDownloadingImageKey(key);
    try {
      const res = await downloadSingleImage(url, `drawnote-${record.id}-${frameIndex + 1}`);
      if (!res.ok && res.error) {
        setZipFeedbackByRecordId((prev) => ({
          ...prev,
          [record.id]: { ok: false, text: res.error! },
        }));
      }
    } finally {
      setDownloadingImageKey(null);
    }
  };

  const handleDownloadRecordZip = async (record: PromptHistoryRecord) => {
    if (!record.images || record.images.length < 2 || zipBusyRecordId) return;
    setZipBusyRecordId(record.id);
    setZipFeedbackByRecordId((prev) => {
      const next = { ...prev };
      delete next[record.id];
      return next;
    });
    try {
      const cleanTopic = (record.draft.topic || 'series').trim().slice(0, 20) || 'series';
      const res = await downloadImagesAsZip({
        items: record.images.map((img, idx) => ({
          imageUrl: img.imageUrl,
          label: img.variationLabel || `第${idx + 1}张`,
        })),
        zipName: `drawnote-${cleanTopic}-${record.images.length}张.zip`,
      });
      setZipFeedbackByRecordId((prev) => ({
        ...prev,
        [record.id]: res.ok
          ? { ok: true, text: `已打包下载 ${res.count} 张图片` }
          : { ok: false, text: res.error || '未能打包下载图片，请尝试单张下载。' },
      }));
      window.setTimeout(() => {
        setZipFeedbackByRecordId((prev) => {
          const next = { ...prev };
          delete next[record.id];
          return next;
        });
      }, 3600);
    } finally {
      setZipBusyRecordId(null);
    }
  };

  const handleSyncPendingOrder = async (orderNo: string) => {
    if (syncingOrderNo) return;
    setSyncingOrderNo(orderNo);
    setOrderSyncFeedback(null);
    try {
      const res = await fetch(`/api/payments/orders/${encodeURIComponent(orderNo)}/sync`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : undefined,
      });
      if (res.status === 401) {
        onSessionExpired?.('登录状态已失效，请重新登录后查询订单状态。');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setOrderSyncFeedback({
          orderNo,
          ok: false,
          message: data.message || '查询订单状态失败，请稍后重试。',
        });
        return;
      }
      if (data.order) {
        const nextOrder = data.order as PaymentOrderRecord;
        setPaymentOrders((prev) =>
          prev.map((item) => (item.orderNo === nextOrder.orderNo ? nextOrder : item))
        );
        if (nextOrder.status === 'paid') {
          if (data.quota) {
            onQuotaUpdated?.(data.quota as ServerUserQuota);
          }
          setOrderSyncFeedback({
            orderNo,
            ok: true,
            message: data.message || `支付已确认，+${nextOrder.credits} 积分已到账。`,
          });
        } else {
          setOrderSyncFeedback({
            orderNo,
            ok: false,
            message: data.message || '支付宝尚未返回付款确认，请稍后再刷新。',
          });
        }
      }
    } catch {
      setOrderSyncFeedback({
        orderNo,
        ok: false,
        message: '网络请求异常，未能查询订单到账状态。',
      });
    } finally {
      setSyncingOrderNo(null);
    }
  };

  const [redeemBusy, setRedeemBusy] = useState(false);

  const handleRedeemSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (redeemBusy) return;
    setRedeemBusy(true);
    try {
      const res = await onRedeemCode(redeemInput);
      setRedeemFeedback(res);
      if (res.ok) setRedeemInput('');
    } finally {
      setRedeemBusy(false);
    }
  };

  const inviteCode = referralSummary?.inviteCode || '';
  const inviteLink = inviteCode
    ? `${window.location.origin}/?invite=${encodeURIComponent(inviteCode)}`
    : '';

  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    setInviteCopyError(null);
    const ok = await copyTextToClipboard(inviteLink);
    if (ok) {
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 2000);
    } else {
      setInviteCopied(false);
      setInviteCopyError('当前浏览器环境限制自动复制，请手动选中上方邀请链接复制。');
    }
  };

  const handleCopyInviteCode = async () => {
    if (!inviteCode) return;
    setInviteCopyError(null);
    const ok = await copyTextToClipboard(inviteCode);
    if (ok) {
      setInviteCodeCopied(true);
      window.setTimeout(() => setInviteCodeCopied(false), 2000);
    } else {
      setInviteCodeCopied(false);
      setInviteCopyError(`当前浏览器环境限制自动复制，请手动复制邀请码：${inviteCode}`);
    }
  };

  const identityLabel =
    session.authType === 'phone'
      ? `手机号账号 · ${session.phone ? `${session.phone.slice(0, 3)}****${session.phone.slice(-4)}` : session.displayName}`
      : `邮箱账号 · ${session.email || session.displayName}`;

  return (
    <div className="mx-auto max-w-4xl px-5 py-10 md:px-8">
      {/* Account Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-strong)] pb-6">
        <div>
          <p className="font-tabular text-[11px] font-semibold tracking-[0.1em] text-[var(--seal)]">
            CREATOR ARCHIVE · 个人创作档案
          </p>
          <h1 className="mt-1 font-editorial text-2xl font-bold text-[var(--ink)] sm:text-3xl">
            我的创作账户
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            {session.displayName}（{identityLabel}）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {(session.authType === 'email' || session.authType === 'phone') && (
            <button
              type="button"
              onClick={() => {
                setPwPanelOpen((prev) => !prev);
                setPwFeedback(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2 text-xs font-medium text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>修改密码</span>
            </button>
          )}
          <button
            type="button"
            onClick={onReturnWorkbench}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] transition-colors hover:bg-[#2e2e2b]"
          >
            <span>返回创作画案</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2 text-xs font-medium text-[var(--ink)] transition-colors hover:border-[var(--ink)]"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>退出登录</span>
          </button>
        </div>
      </div>

      {/* Collapsible Account Change Password Form */}
      {pwPanelOpen && (session.authType === 'email' || session.authType === 'phone') && (
        <form
          onSubmit={handleChangePassword}
          className="mt-5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">修改账号登录密码</h2>
              <p className="mt-0.5 text-xs text-[var(--muted)]">{identityLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => setPwPanelOpen(false)}
              className="cursor-pointer text-xs text-[var(--muted)] hover:text-[var(--ink)]"
            >
              收起
            </button>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="password"
              required
              value={curPassword}
              onChange={(e) => setCurPassword(e.target.value)}
              placeholder="当前密码"
              aria-label="当前密码"
              className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)]"
            />
            <input
              type="password"
              required
              minLength={8}
              maxLength={72}
              value={nextPassword}
              onChange={(e) => setNextPassword(e.target.value)}
              placeholder="新密码（8–72 位）"
              aria-label="新密码"
              className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)]"
            />
            <input
              type="password"
              required
              minLength={8}
              maxLength={72}
              value={confirmNextPassword}
              onChange={(e) => setConfirmNextPassword(e.target.value)}
              placeholder="确认新密码"
              aria-label="确认新密码"
              className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)]"
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {pwFeedback ? (
              <p
                role="status"
                className={`text-xs font-medium ${
                  pwFeedback.ok ? 'text-[var(--green)]' : 'text-[var(--seal)]'
                }`}
              >
                {pwFeedback.message}
              </p>
            ) : (
              <span className="text-[11px] text-[var(--muted)]">修改成功后旧登录令牌将自动失效</span>
            )}
            <button
              type="submit"
              disabled={pwBusy}
              className="cursor-pointer rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b] disabled:opacity-50"
            >
              {pwBusy ? '保存中…' : '保存新密码'}
            </button>
          </div>
        </form>
      )}

      {/* Credit Summary */}
      <section className="mt-6 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-[var(--muted)]">可用创作积分（1 积分 = 1 次高清生图）</p>
            <p className="font-tabular mt-1 text-4xl font-bold text-[var(--ink)]">
              {totalCredits}
              <span className="ml-1.5 text-sm font-normal text-[var(--muted)]">积分</span>
            </p>
            <p className="mt-2 text-xs text-[var(--muted)]">
              来源构成：赠送 {session.creditsGift} · 兑换码 {session.creditsRedeem} · 支付宝充值{' '}
              {session.creditsPaid}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--ink-soft)]">
            {session.creditsReserved > 0 && (
              <span>生图占用：{session.creditsReserved} 积分</span>
            )}
            {session.creditsRefundFrozen > 0 && (
              <span>退款冻结：{session.creditsRefundFrozen} 积分</span>
            )}
            <button
              type="button"
              onClick={() => onOpenRecharge()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[#1677FF] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0e62db]"
            >
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-[2px] bg-white/20 text-[10px] font-bold">
                支
              </span>
              <span>支付宝购买积分</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTab('orders')}
              className="cursor-pointer font-medium text-[var(--seal)] hover:underline underline-offset-4"
            >
              兑换码与订单 ↗
            </button>
          </div>
        </div>
      </section>

      {/* Account Tabs (4 crisp tabs fitting both desktop and 390px mobile cleanly) */}
      <nav
        aria-label="账户子导航"
        className="mt-7 grid grid-cols-4 border-b border-[var(--border)] text-xs sm:flex sm:items-center sm:gap-8 sm:text-sm"
      >
        {[
          { id: 'tasks' as const, label: `任务记录 (${history.length})`, shortLabel: `记录(${history.length})` },
          { id: 'templates' as const, label: `常用模板 (${templates.length})`, shortLabel: `模板(${templates.length})` },
          { id: 'credits' as const, label: '积分明细', shortLabel: '积分明细' },
          { id: 'orders' as const, label: '充值与兑换', shortLabel: '充值兑换' },
        ].map((tab) => {
          const isCurrent =
            activeTab === tab.id || (tab.id === 'orders' && activeTab === 'invites');
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`-mb-px min-h-[44px] cursor-pointer whitespace-nowrap border-b-2 px-1 pb-2.5 text-center font-medium transition-colors sm:px-0 sm:text-left ${
                isCurrent
                  ? 'border-[var(--seal)] font-semibold text-[var(--seal)]'
                  : 'border-transparent text-[var(--ink-soft)] hover:text-[var(--ink)]'
              }`}
            >
              <span className="sm:hidden">{tab.shortLabel}</span>
              <span className="hidden sm:inline">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Tab Content */}
      <div className="mt-6">
        {activeTab === 'credits' && (
          <div className="divide-y divide-[var(--border)] rounded-[4px] border border-[var(--border)] bg-[var(--paper)]">
            {session.creditLogs.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm font-medium text-[var(--ink)]">暂无积分变动记录</p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  生图扣费、任务失败自动退回、兑换码与支付宝充值记录均会实时记录于此。
                </p>
              </div>
            ) : (
              session.creditLogs.map((log) => {
                const isPositive = /(^|\s)\+\d/.test(log.delta.trim());
                return (
                  <div
                    key={log.id}
                    className="flex items-center justify-between gap-4 px-5 py-4"
                  >
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[var(--ink)]">{log.title}</h3>
                      <p className="mt-0.5 text-xs text-[var(--muted)]">
                        {log.createdAt} · {log.detail}
                      </p>
                    </div>
                    <span
                      className={`font-tabular shrink-0 text-sm font-semibold ${
                        isPositive ? 'text-[var(--green)]' : 'text-[var(--seal)]'
                      }`}
                    >
                      {log.delta}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'tasks' && (
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-0.5">
                {[
                  { id: 'all' as const, label: '全部' },
                  { id: 'prompt' as const, label: '提示词' },
                  { id: 'image' as const, label: '图片' },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setTaskFilter(f.id)}
                    className={`cursor-pointer whitespace-nowrap rounded-[3px] px-3 py-1.5 text-xs font-semibold transition-colors ${
                      taskFilter === f.id
                        ? 'bg-[var(--ink)] text-[#fbf9f4]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-[var(--muted)]">
                支持一键复用参数回到画案继续微调
              </span>
            </div>

            {filteredTasks.length === 0 ? (
              <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-10 text-center">
                <p className="text-sm font-medium text-[var(--ink)]">暂无创作记录</p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  你在画案生成的提示词与图片都会自动保存在这里，方便随时复盘与复用。
                </p>
                <button
                  type="button"
                  onClick={onReturnWorkbench}
                  className="mt-4 cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b]"
                >
                  去画案创作一幅
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredTasks.map((item) => {
                  const purpose = PURPOSES.find((p) => p.id === item.draft.kind);
                  const style =
                    styles.find((s) => s.id === item.draft.styleId) ??
                    STYLES.find((s) => s.id === item.draft.styleId);
                  const multiImages =
                    item.type === 'image' && item.images && item.images.length > 1
                      ? item.images
                      : null;
                  const activeIdx = multiImages
                    ? Math.min(activeFrameByRecordId[item.id] ?? 0, multiImages.length - 1)
                    : 0;
                  const displayedImageUrl = multiImages
                    ? multiImages[activeIdx]?.imageUrl || item.imageUrl
                    : item.imageUrl;
                  return (
                    <article
                      key={item.id}
                      className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[var(--ink)]">
                            {purpose?.label ?? '社媒卡片'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{style?.title ?? '精选画风'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {item.type === 'image'
                              ? item.modelLabel || '站内生图'
                              : FORMAT_LABELS[item.format] ?? '中文通用'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-tabular">{item.draft.ratio}</span>
                          {multiImages && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-tabular font-semibold text-[var(--seal)]">
                                共 {multiImages.length} 张组图
                              </span>
                            </>
                          )}
                        </div>
                        <span className="font-tabular">{item.createdAt}</span>
                      </div>

                      {item.type === 'image' && displayedImageUrl && (
                        <div className="mt-3 space-y-2">
                          <div className="overflow-hidden rounded-[4px] border border-[var(--border)] bg-[var(--bg)]">
                            <img
                              src={displayedImageUrl}
                              alt={
                                multiImages?.[activeIdx]?.variationLabel ||
                                item.draft.topic ||
                                style?.title ||
                                '生成插画作品'
                              }
                              className="max-h-72 w-full object-contain"
                            />
                          </div>
                          {multiImages && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {multiImages.map((frame, idx) => {
                                const isCurrent = idx === activeIdx;
                                return (
                                  <button
                                    key={`${frame.imageUrl}-${idx}`}
                                    type="button"
                                    onClick={() =>
                                      setActiveFrameByRecordId((prev) => ({
                                        ...prev,
                                        [item.id]: idx,
                                      }))
                                    }
                                    className={`flex cursor-pointer items-center gap-1.5 rounded-[3px] border p-1 pr-2 text-left text-[11px] transition-colors ${
                                      isCurrent
                                        ? 'border-[var(--seal)] bg-[var(--accent-soft)] font-semibold text-[var(--seal)]'
                                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                                    }`}
                                  >
                                    <img
                                      src={frame.imageUrl}
                                      alt={frame.variationLabel || `第 ${idx + 1} 张`}
                                      className="h-7 w-7 shrink-0 rounded-[2px] object-cover"
                                    />
                                    <span>{frame.variationLabel || `第 ${idx + 1} 张`}</span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      <p className="mt-3 whitespace-pre-wrap rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-3.5 text-xs leading-6 text-[var(--ink-soft)]">
                        {item.promptText}
                      </p>

                      {zipFeedbackByRecordId[item.id] && (
                        <p
                          role="status"
                          className={`mt-2 text-right text-xs font-medium ${
                            zipFeedbackByRecordId[item.id].ok
                              ? 'text-[var(--green)]'
                              : 'text-[var(--seal)]'
                          }`}
                        >
                          {zipFeedbackByRecordId[item.id].text}
                        </p>
                      )}

                      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                        {item.type === 'image' && displayedImageUrl && (
                          <button
                            type="button"
                            disabled={downloadingImageKey === `${item.id}_${activeIdx}`}
                            onClick={() =>
                              void handleDownloadTaskImage(item, displayedImageUrl, activeIdx)
                            }
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
                          >
                            {downloadingImageKey === `${item.id}_${activeIdx}` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {downloadingImageKey === `${item.id}_${activeIdx}`
                                ? '下载中…'
                                : multiImages
                                ? '下载当前张'
                                : '下载图片'}
                            </span>
                          </button>
                        )}
                        {multiImages && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadRecordZip(item)}
                            disabled={zipBusyRecordId === item.id}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
                          >
                            {zipBusyRecordId === item.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Archive className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {zipBusyRecordId === item.id
                                ? '打包中…'
                                : `打包下载 (${multiImages.length}张)`}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopyTask(item)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                        >
                          {copiedId === item.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[var(--seal)]" />
                              <span>已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>复制提示词</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => onReplayDraft(item.draft, item)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--ink)] px-3.5 py-1.5 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b]"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>复用参数继续创作</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'templates' && (
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bookmark className="h-4 w-4 text-[var(--seal)]" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[var(--ink)]">我的常用模板</h2>
              </div>
              <span className="text-xs text-[var(--muted)]">
                在创作画案生成提示词后可保存至此，支持一键套用回到画案
              </span>
            </div>

            {sortedTemplates.length === 0 ? (
              <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-10 text-center">
                <p className="text-sm font-medium text-[var(--ink)]">暂无已保存的常用模板</p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  在创作画案完成提示词生成后，点击底部的「保存模板」即可收录到这里，方便下次一键套用。
                </p>
                <button
                  type="button"
                  onClick={onReturnWorkbench}
                  className="mt-4 cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b]"
                >
                  去画案生成并保存模板
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {sortedTemplates.map((tpl) => {
                  const summary = summarizeDraftConditions(
                    { ...tpl.draft, topic: '' },
                    styles.length > 0 ? styles : STYLES,
                    LAYOUTS
                  );
                  const isEditing = editingTemplateId === tpl.id;
                  return (
                    <article
                      key={tpl.id}
                      className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {isEditing ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const clean = editingTemplateName.trim();
                                if (clean) {
                                  onRenameTemplate(tpl.id, clean);
                                }
                                setEditingTemplateId(null);
                              }}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <input
                                type="text"
                                autoFocus
                                maxLength={36}
                                value={editingTemplateName}
                                onChange={(e) => setEditingTemplateName(e.target.value)}
                                aria-label="模板新名称"
                                className="min-w-[180px] flex-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-1.5 text-sm text-[var(--ink)]"
                              />
                              <button
                                type="submit"
                                className="cursor-pointer rounded-[4px] bg-[var(--ink)] px-3 py-1.5 text-xs font-semibold text-[#fbf9f4]"
                              >
                                保存
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingTemplateId(null)}
                                className="cursor-pointer rounded-[4px] border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--ink-soft)]"
                              >
                                取消
                              </button>
                            </form>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              {tpl.pinned && (
                                <Pin
                                  className="h-3.5 w-3.5 shrink-0 fill-[var(--seal)] text-[var(--seal)]"
                                  aria-label="已置顶"
                                />
                              )}
                              <h3 className="text-sm font-semibold text-[var(--ink)]">
                                {tpl.name}
                              </h3>
                              <span className="rounded-[3px] bg-[var(--light)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-soft)]">
                                {FORMAT_LABELS[tpl.format] ?? '中文通用'}
                              </span>
                            </div>
                          )}

                          <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
                            {summary}
                          </p>
                          {tpl.draft.topicPrefix && (
                            <p className="mt-1.5 rounded-[3px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--ink-soft)]">
                              默认主题：{tpl.draft.topicPrefix}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onTogglePinTemplate(tpl.id)}
                            title={tpl.pinned ? '取消置顶' : '置顶模板'}
                            aria-label={tpl.pinned ? `取消置顶 ${tpl.name}` : `置顶 ${tpl.name}`}
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-[4px] border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                              tpl.pinned
                                ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--seal)]'
                                : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                            }`}
                          >
                            <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{tpl.pinned ? '已置顶' : '置顶'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTemplateId(tpl.id);
                              setEditingTemplateName(tpl.name);
                            }}
                            aria-label={`重命名 ${tpl.name}`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-soft)] hover:border-[var(--ink)]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>重命名</span>
                          </button>
                          {confirmDeleteTemplateId === tpl.id ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteTemplateId(null);
                                  onDeleteTemplate(tpl.id);
                                }}
                                className="cursor-pointer rounded-[4px] bg-[#9e3124] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#7d241a]"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTemplateId(null)}
                                className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-2 py-1.5 text-xs text-[var(--ink-soft)] hover:border-[var(--ink)]"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTemplateId(tpl.id)}
                              aria-label={`删除 ${tpl.name}`}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border border-[#e7c3be] bg-[var(--paper)] px-2.5 py-1.5 text-xs font-medium text-[#9e3124] hover:bg-[#fdf4f3]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>删除</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onApplyTemplate(tpl)}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--ink)] px-3.5 py-1.5 text-xs font-semibold text-[#fbf9f4] hover:bg-[var(--seal)]"
                          >
                            <span>套用创作</span>
                            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {(activeTab === 'orders' || activeTab === 'invites') && (
          <div className="space-y-4">
            {/* Alipay Online Recharge Packages */}
            <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-[3px] bg-[#1677FF] text-[11px] font-bold text-white">
                      支
                    </span>
                    <h2 className="font-editorial text-base font-bold text-[var(--ink)]">
                      支付宝购买积分
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    1 积分 = 1 次高清生图，积分永久有效；支付完成后自动入账并写入积分流水。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenRecharge()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[#1677FF] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0e62db]"
                >
                  <span>打开支付宝收银台</span>
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {creditPlans.length > 0 && (
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {creditPlans.map((plan) => (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => onOpenRecharge(plan.id)}
                      className={`flex cursor-pointer flex-col justify-between rounded-[4px] border p-3.5 text-left transition-colors ${
                        plan.recommended
                          ? 'border-[#1677FF] bg-[#f4f8ff] hover:bg-[#eaf2ff]'
                          : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--ink)]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold text-[var(--ink)]">{plan.name}</span>
                          {plan.badge && (
                            <span className="rounded-[2px] bg-[#1677FF]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#1677FF]">
                              {plan.badge}
                            </span>
                          )}
                        </div>
                        <p className="font-tabular mt-2 text-xl font-bold text-[var(--ink)]">
                          {plan.credits}
                          <span className="ml-1 text-xs font-normal text-[var(--muted)]">积分</span>
                        </p>
                        {plan.bonusCredits > 0 && (
                          <p className="mt-0.5 text-[11px] font-medium text-[var(--seal)]">
                            含赠 {plan.bonusCredits} 积分
                          </p>
                        )}
                      </div>
                      <div className="mt-3 flex items-baseline justify-between border-t border-[var(--border)]/70 pt-2">
                        <span className="font-tabular text-sm font-bold text-[#1677FF]">
                          ¥{plan.priceYuan}
                        </span>
                        <span className="font-tabular text-[10px] text-[var(--muted)]">
                          {plan.unitPriceLabel}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {/* Recent Alipay Orders */}
              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <h3 className="text-xs font-semibold text-[var(--ink)]">支付宝充值记录</h3>
                {ordersLoading ? (
                  <p className="mt-2 text-xs text-[var(--muted)]">正在加载充值记录…</p>
                ) : paymentOrders.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--muted)]">
                    暂无支付宝充值订单，选择上方任意套餐即可即时充值。
                  </p>
                ) : (
                  <div className="mt-2.5 divide-y divide-[var(--border)] rounded-[4px] border border-[var(--border)] bg-[var(--bg)]">
                    {paymentOrders.slice(0, 12).map((order) => {
                      const isSyncingThis = syncingOrderNo === order.orderNo;
                      const syncFeedback =
                        orderSyncFeedback?.orderNo === order.orderNo ? orderSyncFeedback : null;
                      return (
                        <div key={order.orderNo} className="px-3.5 py-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[var(--ink)]">
                                  {order.planName}（+{order.credits} 积分）
                                </span>
                                <span
                                  className={`text-[11px] font-semibold ${
                                    order.status === 'paid'
                                      ? 'text-[var(--green)]'
                                      : order.status === 'pending'
                                      ? 'text-[#9a6310]'
                                      : 'text-[var(--muted)]'
                                  }`}
                                >
                                  {order.status === 'paid'
                                    ? '已支付 · 已到账'
                                    : order.status === 'pending'
                                    ? '待付款'
                                    : '已关闭'}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                                {order.orderNo} · {order.paidAt || order.createdAt}
                              </p>
                            </div>
                            <div className="flex items-center gap-2.5">
                              {order.status === 'pending' && order.mode === 'demo' && onResumePendingOrder && (
                                <button
                                  type="button"
                                  onClick={() => onResumePendingOrder(order.orderNo)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] bg-[#1677FF] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0e62db]"
                                >
                                  <span>继续支付</span>
                                </button>
                              )}
                              {order.status === 'pending' && (
                                <button
                                  type="button"
                                  disabled={Boolean(syncingOrderNo)}
                                  onClick={() => void handleSyncPendingOrder(order.orderNo)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border-strong)] bg-[var(--paper)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={`h-3 w-3 ${isSyncingThis ? 'animate-spin' : ''}`}
                                    aria-hidden="true"
                                  />
                                  <span>{isSyncingThis ? '核验中…' : '刷新到账状态'}</span>
                                </button>
                              )}
                              <span className="font-tabular font-semibold text-[#1677FF]">
                                ¥{order.priceYuan}
                              </span>
                            </div>
                          </div>
                          {syncFeedback && (
                            <p
                              role="status"
                              className={`mt-1.5 text-[11px] font-medium ${
                                syncFeedback.ok ? 'text-[var(--green)]' : 'text-[var(--seal)]'
                              }`}
                            >
                              {syncFeedback.message}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5 sm:p-6">
              <h2 className="font-editorial text-base font-bold text-[var(--ink)]">兑换码</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
                输入活动兑换码即可获赠生图积分（可试用演示码{' '}
                <span className="font-tabular font-semibold text-[var(--ink)]">HR-2026-DRAW</span>）。
              </p>

              <form onSubmit={handleRedeemSubmit} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                <label htmlFor="redeem-code-input" className="sr-only">
                  输入兑换码
                </label>
                <input
                  id="redeem-code-input"
                  type="text"
                  value={redeemInput}
                  onChange={(e) => {
                    setRedeemInput(e.target.value.toUpperCase());
                    setRedeemFeedback(null);
                  }}
                  placeholder="HR-XXXX-XXXX"
                  className="font-tabular flex-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2.5 text-base text-[var(--ink)] sm:text-sm"
                />
                <button
                  type="submit"
                  disabled={redeemBusy}
                  className="min-h-[44px] cursor-pointer whitespace-nowrap rounded-[4px] bg-[var(--ink)] px-5 py-2.5 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b] disabled:opacity-50 sm:min-h-0"
                >
                  {redeemBusy ? '兑换中…' : '兑换积分'}
                </button>
              </form>

              {redeemFeedback && (
                <p
                  role="status"
                  className={`mt-2.5 text-xs font-medium ${
                    redeemFeedback.ok ? 'text-[var(--ink)]' : 'text-[var(--seal)]'
                  }`}
                >
                  {redeemFeedback.message}
                </p>
              )}
            </div>

            <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Gift className="h-4 w-4 text-[var(--seal)]" aria-hidden="true" />
                    <h2 className="font-editorial text-base font-bold text-[var(--ink)]">
                      邀请好友 · 赚取免费创作积分
                    </h2>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
                    每成功邀请 <strong className="font-semibold text-[var(--ink)]">1 位好友</strong>{' '}
                    通过专属链接注册，你立即获赠{' '}
                    <strong className="font-semibold text-[var(--green)]">
                      +{referralSummary?.rewardPerInvite ?? 5} 积分
                    </strong>
                    （单账号最多可获{' '}
                    <strong className="font-semibold text-[var(--ink)]">
                      {referralSummary?.maxRewardedInvitees ?? 5} 人
                    </strong>{' '}
                    邀约奖励，最高累计 +
                    {(referralSummary?.rewardPerInvite ?? 5) *
                      (referralSummary?.maxRewardedInvitees ?? 5)}{' '}
                    积分）；好友也将额外获赠 +{referralSummary?.inviteeBonus ?? 5} 积分新人欢迎礼。
                  </p>
                </div>
                {referralSummary && (
                  <span
                    className={`font-tabular shrink-0 rounded-[3px] border px-2.5 py-1 text-[11px] font-semibold ${
                      referralSummary.remainingRewardSlots > 0
                        ? 'border-[#c5dccb] bg-[#f2f9f4] text-[var(--green)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                    }`}
                  >
                    {referralSummary.remainingRewardSlots > 0
                      ? `还可邀 ${referralSummary.remainingRewardSlots} 人拿奖励`
                      : '已领满 5/5 人上限'}
                  </span>
                )}
              </div>

              {/* Referral Progress & Stats */}
              <div className="mt-4 grid grid-cols-3 gap-2.5">
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                  <p className="text-[11px] text-[var(--muted)]">已享奖励人数</p>
                  <p className="font-tabular mt-1 text-lg font-bold text-[var(--ink)]">
                    {referralSummary?.rewardedCount ?? 0}
                    <span className="text-xs font-normal text-[var(--muted)]">
                      {' '}
                      / {referralSummary?.maxRewardedInvitees ?? 5} 人
                    </span>
                  </p>
                </div>
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                  <p className="text-[11px] text-[var(--muted)]">累计获赠积分</p>
                  <p className="font-tabular mt-1 text-lg font-bold text-[var(--green)]">
                    +{referralSummary?.totalCreditsEarned ?? 0}
                  </p>
                </div>
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                  <p className="text-[11px] text-[var(--muted)]">剩余奖励名额</p>
                  <p className="font-tabular mt-1 text-lg font-bold text-[var(--seal)]">
                    {referralSummary?.remainingRewardSlots ?? 5} 人
                  </p>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="mt-3">
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg)]">
                  <div
                    className="h-full rounded-full bg-[var(--green)] transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        ((referralSummary?.rewardedCount ?? 0) /
                          Math.max(1, referralSummary?.maxRewardedInvitees ?? 5)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>

              {/* Unique Invite Link & Code Copy Box */}
              <div className="mt-4 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[var(--ink-soft)]">你的专属邀请链接</span>
                  {inviteCode && (
                    <button
                      type="button"
                      onClick={() => void handleCopyInviteCode()}
                      className="font-tabular inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--seal)] hover:underline"
                    >
                      <span>邀请码：{inviteCode}</span>
                      {inviteCodeCopied ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>

                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    readOnly
                    aria-label="专属邀请链接"
                    value={
                      referralLoading
                        ? '正在生成你的专属邀请链接…'
                        : inviteLink || '登录后自动生成专属链接'
                    }
                    className="font-mono min-w-0 flex-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs text-[var(--ink-soft)]"
                  />
                  <button
                    type="button"
                    disabled={!inviteLink}
                    onClick={() => void handleCopyInvite()}
                    className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] transition-colors hover:bg-[#2e2e2b] disabled:opacity-50 sm:min-h-0"
                  >
                    {inviteCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>已复制邀请链接</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>复制专属邀请链接</span>
                      </>
                    )}
                  </button>
                </div>
                {inviteCopyError && (
                  <p className="mt-2 text-[11px] font-medium text-[#9e3124]" role="alert">
                    {inviteCopyError}
                  </p>
                )}
              </div>

              {referralSummary?.invitedBy && (
                <p className="mt-3 rounded-[4px] border border-[#c5dccb] bg-[#f4faf6] px-3 py-2 text-xs text-[var(--green)]">
                  你是通过好友「{referralSummary.invitedBy.inviterDisplayName}」的邀请码{' '}
                  <span className="font-mono font-semibold">
                    {referralSummary.invitedBy.inviteCode}
                  </span>{' '}
                  加入画语的，注册时已额外获赠 +{referralSummary.invitedBy.bonusCredits} 积分。
                </p>
              )}

              {/* Invited Friends History */}
              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
                    <Users className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                    <span>邀请记录</span>
                  </h3>
                  <span className="font-tabular text-[11px] text-[var(--muted)]">
                    共邀请 {referralSummary?.totalInvited ?? 0} 位好友
                  </span>
                </div>

                {referralLoading && !referralSummary ? (
                  <p className="mt-2 text-xs text-[var(--muted)]">正在加载邀请记录…</p>
                ) : !referralSummary || referralSummary.records.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--muted)]">
                    暂无好友通过你的链接注册。把上方链接发给朋友，注册成功后积分即时到账。
                  </p>
                ) : (
                  <div className="mt-2.5 divide-y divide-[var(--border)] rounded-[4px] border border-[var(--border)] bg-[var(--bg)]">
                    {referralSummary.records.map((rec) => (
                      <div
                        key={rec.id}
                        className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-[var(--ink)]">
                            {rec.inviteeDisplayName}
                          </p>
                          <p className="font-tabular mt-0.5 text-[11px] text-[var(--muted)]">
                            注册时间：{rec.createdAt}
                          </p>
                        </div>
                        <span
                          className={`font-tabular shrink-0 text-xs font-semibold ${
                            rec.inviterRewardCredits > 0
                              ? 'text-[var(--green)]'
                              : 'text-[var(--muted)]'
                          }`}
                        >
                          {rec.inviterRewardCredits > 0
                            ? `+${rec.inviterRewardCredits} 积分`
                            : '已达 5 人上限'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
