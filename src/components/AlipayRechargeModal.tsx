import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AlipayMode,
  CreditPlan,
  PaymentOrderRecord,
  ServerUserQuota,
  UserSession,
} from '../types';

const FALLBACK_PLANS: CreditPlan[] = [
  {
    id: 'starter-15',
    name: '轻量体验包',
    subtitle: '适合单篇图文或初次尝鲜',
    credits: 15,
    bonusCredits: 0,
    amountFen: 990,
    priceYuan: '9.90',
    unitPriceLabel: '约 ¥0.66 / 积分',
  },
  {
    id: 'creator-50',
    name: '创作者常用包',
    subtitle: '含赠 5 积分 · 自媒体日更推荐',
    credits: 50,
    bonusCredits: 5,
    amountFen: 2900,
    priceYuan: '29.00',
    unitPriceLabel: '约 ¥0.58 / 积分',
    badge: '最受欢迎',
    recommended: true,
  },
  {
    id: 'studio-120',
    name: '专业画室包',
    subtitle: '含赠 20 积分 · 连贯组图高频创作',
    credits: 120,
    bonusCredits: 20,
    amountFen: 5900,
    priceYuan: '59.00',
    unitPriceLabel: '约 ¥0.49 / 积分',
    badge: '省 26%',
  },
  {
    id: 'flagship-300',
    name: '商业旗舰包',
    subtitle: '含赠 60 积分 · 团队与电商批量出图',
    credits: 300,
    bonusCredits: 60,
    amountFen: 12900,
    priceYuan: '129.00',
    unitPriceLabel: '约 ¥0.43 / 积分',
    badge: '省 35%',
  },
];

interface AlipayRechargeModalProps {
  open: boolean;
  session: UserSession | null;
  userAuthToken: string | null;
  initialPlanId?: string;
  initialOrderNo?: string | null;
  onClose: () => void;
  onQuotaUpdated: (quota: ServerUserQuota) => void;
  onOrderCompleted?: (order: PaymentOrderRecord) => void;
  onRequireLogin: (reason?: string) => void;
}

function isSafeAlipayUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function AlipayRechargeModal({
  open,
  session,
  userAuthToken,
  initialPlanId,
  initialOrderNo,
  onClose,
  onQuotaUpdated,
  onOrderCompleted,
  onRequireLogin,
}: AlipayRechargeModalProps) {
  const [plans, setPlans] = useState<CreditPlan[]>(FALLBACK_PLANS);
  const [alipayMode, setAlipayMode] = useState<AlipayMode>('demo');
  const [selectedPlanId, setSelectedPlanId] = useState<string>(initialPlanId || 'creator-50');
  const [creating, setCreating] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Active checkout order state
  const [activeOrder, setActiveOrder] = useState<PaymentOrderRecord | null>(null);
  const [payUrl, setPayUrl] = useState<string | null>(null);
  const [paidSuccessInfo, setPaidSuccessInfo] = useState<{
    order: PaymentOrderRecord;
    totalCredits?: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    if (initialPlanId) {
      setSelectedPlanId(initialPlanId);
    }
    let cancelled = false;
    fetch('/api/payments/plans')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.plans) && data.plans.length > 0) {
          setPlans(data.plans as CreditPlan[]);
        }
        const resolvedMode = data.alipayMode ?? data.mode;
        if (resolvedMode === 'demo' || resolvedMode === 'sandbox' || resolvedMode === 'live') {
          setAlipayMode(resolvedMode);
        }
      })
      .catch(() => {
        // Fallback plans already populated
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialPlanId]);

  const onQuotaUpdatedRef = useRef(onQuotaUpdated);
  const onOrderCompletedRef = useRef(onOrderCompleted);
  onQuotaUpdatedRef.current = onQuotaUpdated;
  onOrderCompletedRef.current = onOrderCompleted;
  const autoSyncedOrderRef = useRef<string | null>(null);

  const buildAuthHeaders = (json = false): Record<string, string> => ({
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : {}),
  });

  // If opened from an Alipay redirect return (?alipay_order=...), auto-sync that order once authenticated
  useEffect(() => {
    if (!open || !initialOrderNo || (!session && !userAuthToken)) return;
    if (autoSyncedOrderRef.current === initialOrderNo) return;
    autoSyncedOrderRef.current = initialOrderNo;
    let cancelled = false;
    setSyncing(true);
    setErrorMsg('');
    fetch(`/api/payments/orders/${encodeURIComponent(initialOrderNo)}/sync`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: buildAuthHeaders(false),
    })
      .then(async (res) => {
        if (res.status === 401) {
          if (!userAuthToken) {
            // Session token from /api/auth/me may still be hydrating; allow retry once userAuthToken arrives
            autoSyncedOrderRef.current = null;
            return null;
          }
          if (!cancelled) {
            onRequireLogin('登录凭证已过期，请重新登录后核验订单状态。');
          }
          return null;
        }
        const data = await res.json().catch(() => ({}));
        return { ok: res.ok, status: res.status, data };
      })
      .then((result) => {
        if (cancelled || !result) return;
        const { data } = result;
        if (data.order) {
          const order = data.order as PaymentOrderRecord;
          setActiveOrder(order);
          if (order.status === 'paid') {
            if (data.quota) {
              onQuotaUpdatedRef.current(data.quota as ServerUserQuota);
            }
            onOrderCompletedRef.current?.(order);
            setPaidSuccessInfo({
              order,
              totalCredits: data.quota?.totalCredits,
            });
          } else if (order.mode !== 'demo' && typeof data.message === 'string' && data.message) {
            setErrorMsg(data.message);
          }
        } else if (!result.ok && typeof data.message === 'string' && data.message) {
          setErrorMsg(data.message);
        }
      })
      .catch(() => {
        if (!cancelled) {
          autoSyncedOrderRef.current = null;
          setErrorMsg('自动核验订单到账状态失败，请点击刷新或前往账户页重试。');
        }
      })
      .finally(() => {
        if (!cancelled) setSyncing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialOrderNo, session, userAuthToken]);

  useEffect(() => {
    if (!open) {
      autoSyncedOrderRef.current = null;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveOrder(null);
        setPayUrl(null);
        setPaidSuccessInfo(null);
        setErrorMsg('');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const selectedPlan = plans.find((p) => p.id === selectedPlanId) ?? plans[1] ?? plans[0];
  const currentCredits = session
    ? session.creditsGift + session.creditsRedeem + session.creditsPaid
    : 0;

  const resetCheckout = () => {
    setActiveOrder(null);
    setPayUrl(null);
    setPaidSuccessInfo(null);
    setErrorMsg('');
  };

  const handleClose = () => {
    resetCheckout();
    onClose();
  };

  const handleCreateOrder = async () => {
    if ((!session && !userAuthToken) || !selectedPlan || creating) return;
    setCreating(true);
    setErrorMsg('');
    try {
      const isMobile = window.innerWidth < 768;
      const res = await fetch('/api/payments/orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          planId: selectedPlan.id,
          channel: isMobile ? 'wap' : 'pc',
          isMobile,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        handleClose();
        onRequireLogin('登录凭证已过期，请重新登录后发起支付。');
        return;
      }
      if (!res.ok || !data.ok || !data.order) {
        setErrorMsg(data.message || '创建支付宝订单失败，请稍后重试。');
        return;
      }
      setActiveOrder(data.order as PaymentOrderRecord);
      setPayUrl(typeof data.payUrl === 'string' && isSafeAlipayUrl(data.payUrl) ? data.payUrl : null);
      if (data.mode === 'demo' || data.mode === 'sandbox' || data.mode === 'live') {
        setAlipayMode(data.mode);
      }
    } catch {
      setErrorMsg('网络连接异常，未能创建订单。');
    } finally {
      setCreating(false);
    }
  };

  const handleDemoComplete = async () => {
    if ((!session && !userAuthToken) || !activeOrder || completing) return;
    setCompleting(true);
    setErrorMsg('');
    try {
      const res = await fetch(
        `/api/payments/orders/${encodeURIComponent(activeOrder.orderNo)}/demo-complete`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: buildAuthHeaders(false),
        }
      );
      if (res.status === 401) {
        handleClose();
        onRequireLogin('登录凭证已过期，请重新登录后确认订单。');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErrorMsg(data.message || '支付确认失败，请稍后重试。');
        return;
      }
      const paidOrder = (data.order as PaymentOrderRecord) || activeOrder;
      setActiveOrder(paidOrder);
      if (data.quota) {
        onQuotaUpdated(data.quota as ServerUserQuota);
      }
      onOrderCompleted?.(paidOrder);
      setPaidSuccessInfo({
        order: paidOrder,
        totalCredits: data.quota?.totalCredits,
      });
    } catch {
      setErrorMsg('网络请求异常，请稍后重试。');
    } finally {
      setCompleting(false);
    }
  };

  const handleSyncOrderStatus = async () => {
    if ((!session && !userAuthToken) || !activeOrder || syncing) return;
    setSyncing(true);
    setErrorMsg('');
    try {
      const res = await fetch(
        `/api/payments/orders/${encodeURIComponent(activeOrder.orderNo)}/sync`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: buildAuthHeaders(false),
        }
      );
      if (res.status === 401) {
        handleClose();
        onRequireLogin('登录凭证已过期，请重新登录后查询到账状态。');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErrorMsg(data.message || '未能查询到账状态，请稍后再试。');
        return;
      }
      const nextOrder = data.order as PaymentOrderRecord;
      setActiveOrder(nextOrder);
      if (nextOrder.status === 'paid') {
        if (data.quota) {
          onQuotaUpdated(data.quota as ServerUserQuota);
        }
        onOrderCompleted?.(nextOrder);
        setPaidSuccessInfo({
          order: nextOrder,
          totalCredits: data.quota?.totalCredits,
        });
      } else {
        setErrorMsg(data.message || '支付宝尚未返回付款成功通知，请完成付款后再次点击刷新。');
      }
    } catch {
      setErrorMsg('查询订单状态失败，请检查网络后重试。');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="alipay-recharge-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="specimen-shadow max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-[6px] border border-[var(--border-strong)] bg-[var(--paper)]">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] bg-[var(--bg)] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-[3px] bg-[#1677FF] text-[11px] font-bold text-white">
                支
              </span>
              <span className="font-tabular text-[11px] font-semibold tracking-[0.08em] text-[#1677FF]">
                ALIPAY · 支付宝积分充值
              </span>
              {alipayMode === 'demo' && (
                <span className="rounded-[3px] border border-[#1677FF]/30 bg-[#eef5ff] px-1.5 py-0.5 text-[10px] font-semibold text-[#1677FF]">
                  演示收银台模式
                </span>
              )}
              {alipayMode === 'sandbox' && (
                <span className="rounded-[3px] border border-[#d49228]/40 bg-[#fff8eb] px-1.5 py-0.5 text-[10px] font-semibold text-[#9a6310]">
                  支付宝沙箱环境
                </span>
              )}
            </div>
            <h2
              id="alipay-recharge-title"
              className="mt-1 font-editorial text-xl font-bold text-[var(--ink)]"
            >
              购买创作积分
            </h2>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭充值窗口"
            className="cursor-pointer rounded-[4px] p-1.5 text-[var(--muted)] transition-colors hover:bg-[var(--light)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6">
          {/* Unauthenticated Guard */}
          {!session && !userAuthToken ? (
            <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-6 text-center">
              <Lock className="mx-auto h-7 w-7 text-[var(--seal)]" aria-hidden="true" />
              <h3 className="mt-3 text-base font-bold text-[var(--ink)]">
                为保障资金安全，请先登录您的账号
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
                登录邮箱或手机号账号后，即可使用支付宝充值创作积分并自动同步到账记录。
              </p>
              <div className="mt-5 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={handleClose}
                  className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                >
                  稍后再说
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    onRequireLogin();
                  }}
                  className="cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b]"
                >
                  前往登录验证
                </button>
              </div>
            </div>
          ) : paidSuccessInfo ? (
            /* Step 3: Payment Completed & Credits Issued */
            <div className="rounded-[4px] border border-[#c5dccb] bg-[#f4faf6] p-6 text-center">
              <CheckCircle2 className="mx-auto h-10 w-10 text-[var(--green)]" aria-hidden="true" />
              <p className="mt-3 font-editorial text-xl font-bold text-[var(--ink)]">
                支付成功，+{paidSuccessInfo.order.credits} 积分已到账
              </p>
              <p className="mt-1.5 text-xs text-[var(--ink-soft)]">
                套餐「{paidSuccessInfo.order.planName}」 · 实付 ¥{paidSuccessInfo.order.priceYuan} ·
                当前可用积分{' '}
                <strong className="font-tabular text-[var(--green)]">
                  {paidSuccessInfo.totalCredits ?? currentCredits}
                </strong>
              </p>

              <dl className="mx-auto mt-5 max-w-md divide-y divide-[#d8e7dc] rounded-[4px] border border-[#d8e7dc] bg-white text-left text-xs">
                <div className="flex items-center justify-between px-4 py-2.5">
                  <dt className="text-[var(--muted)]">商户订单号</dt>
                  <dd className="font-mono text-[11px] text-[var(--ink)]">
                    {paidSuccessInfo.order.orderNo}
                  </dd>
                </div>
                {paidSuccessInfo.order.alipayTradeNo && (
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <dt className="text-[var(--muted)]">支付宝流水号</dt>
                    <dd className="font-mono text-[11px] text-[var(--ink)]">
                      {paidSuccessInfo.order.alipayTradeNo}
                    </dd>
                  </div>
                )}
                <div className="flex items-center justify-between px-4 py-2.5">
                  <dt className="text-[var(--muted)]">到账时间</dt>
                  <dd className="font-tabular text-[var(--ink)]">
                    {paidSuccessInfo.order.paidAt || paidSuccessInfo.order.createdAt}
                  </dd>
                </div>
              </dl>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={resetCheckout}
                  className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-white px-4 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                >
                  继续购买积分
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b]"
                >
                  返回继续创作
                </button>
              </div>
            </div>
          ) : activeOrder ? (
            /* Step 2: Alipay Checkout (Demo Cashier OR Real Signed Redirect) */
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[#cfe0ff] bg-[#f4f8ff] px-4 py-3">
                <div>
                  <p className="text-xs font-semibold text-[#104ba8]">
                    支付宝订单已创建：{activeOrder.planName}（+{activeOrder.credits} 积分）
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-[#4b6ea8]">
                    订单号：{activeOrder.orderNo}
                  </p>
                </div>
                <p className="font-tabular text-2xl font-bold text-[#1677FF]">
                  ¥{activeOrder.priceYuan}
                </p>
              </div>

              {activeOrder.mode === 'demo' ? (
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-5">
                  <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                    <div className="flex h-32 w-32 shrink-0 flex-col items-center justify-center rounded-[4px] border border-[#cfe0ff] bg-white text-[#1677FF]">
                      <QrCode className="h-16 w-16" aria-hidden="true" />
                      <span className="mt-1.5 text-[10px] font-semibold">支付宝演示收银台</span>
                    </div>
                    <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--ink-soft)]">
                      <p className="font-semibold text-[var(--ink)]">
                        当前站点尚未填写商户支付宝公钥/私钥，已自动启用演示收银台
                      </p>
                      <p className="mt-1.5 text-[var(--muted)]">
                        你可以点击下方按钮模拟完成支付宝付款，服务端将校验订单金额并原子发放{' '}
                        <strong className="font-tabular text-[var(--ink)]">
                          {activeOrder.credits} 积分
                        </strong>
                        （同时写入账户积分流水与订单记录）。正式运营时，只需在管理后台或 `.env`
                        填入支付宝 AppID、应用私钥与支付宝公钥即可自动切换为真实支付宝 RSA2 收银台。
                      </p>
                    </div>
                  </div>

                  {errorMsg && (
                    <p role="alert" className="mt-3 text-xs font-medium text-[var(--seal)]">
                      {errorMsg}
                    </p>
                  )}

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
                    <button
                      type="button"
                      onClick={resetCheckout}
                      disabled={completing}
                      className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
                    >
                      重新选择套餐
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDemoComplete()}
                      disabled={completing}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[#1677FF] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0e62db] disabled:opacity-60"
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {completing
                          ? '正在确认付款并发放积分…'
                          : `确认已完成支付宝付款（¥${activeOrder.priceYuan}）`}
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-5">
                  <p className="text-xs font-semibold text-[var(--ink)]">
                    {payUrl
                      ? '请点击下方按钮前往支付宝官方收银台完成付款'
                      : '当前订单尚未收到支付宝支付成功确认'}
                  </p>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted)]">
                    {payUrl
                      ? '付款成功后，支付宝将通过 RSA2 异步通知自动发放积分；若页面未自动更新，请点击「我已完成支付，刷新到账状态」主动向支付宝核验。'
                      : '如你已在支付宝完成付款，请稍候几秒后点击「我已完成支付，刷新到账状态」主动核验到账；如尚未支付，可点击「更换套餐」重新发起支付。'}
                  </p>

                  {errorMsg && (
                    <p role="alert" className="mt-3 text-xs font-medium text-[var(--seal)]">
                      {errorMsg}
                    </p>
                  )}

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
                    <button
                      type="button"
                      onClick={resetCheckout}
                      className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                    >
                      更换套餐
                    </button>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {payUrl && (
                        <a
                          href={payUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#1677FF] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0e62db]"
                        >
                          <span>打开支付宝收银台</span>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleSyncOrderStatus()}
                        disabled={syncing}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[#2e2e2b] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{syncing ? '正在核验…' : '我已完成支付，刷新到账状态'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Step 1: Select Credit Package */
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
                <span>
                  当前账户可用积分：
                  <strong className="font-tabular ml-1 text-sm font-bold text-[var(--ink)]">
                    {currentCredits}
                  </strong>{' '}
                  积分（1 积分 = 1 次高清生图，永久有效）
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--green)]">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>提示词生成永久免费</span>
                </span>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {plans.map((plan) => {
                  const selected = plan.id === selectedPlan?.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => {
                        setSelectedPlanId(plan.id);
                        setErrorMsg('');
                      }}
                      className={`relative flex cursor-pointer flex-col justify-between rounded-[4px] border p-4 text-left transition-all ${
                        selected
                          ? 'border-[#1677FF] bg-[#f4f8ff] ring-1 ring-[#1677FF]'
                          : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--ink)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-bold text-[var(--ink)]">{plan.name}</span>
                            {plan.badge && (
                              <span
                                className={`rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
                                  plan.recommended
                                    ? 'bg-[#1677FF] text-white'
                                    : 'bg-[var(--accent-soft)] text-[var(--seal)]'
                                }`}
                              >
                                {plan.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">
                            {plan.subtitle}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 flex items-end justify-between border-t border-[var(--border)]/70 pt-3">
                        <div>
                          <span className="font-tabular text-2xl font-bold text-[var(--ink)]">
                            {plan.credits}
                          </span>
                          <span className="ml-1 text-xs font-medium text-[var(--ink-soft)]">
                            积分
                          </span>
                          {plan.bonusCredits > 0 && (
                            <span className="ml-1.5 text-[11px] font-semibold text-[var(--seal)]">
                              含赠 {plan.bonusCredits}
                            </span>
                          )}
                        </div>
                        <div className="text-right">
                          <p className="font-tabular text-lg font-bold text-[#1677FF]">
                            ¥{plan.priceYuan}
                          </p>
                          <p className="font-tabular text-[10px] text-[var(--muted)]">
                            {plan.unitPriceLabel}
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {errorMsg && (
                <p role="alert" className="mt-3 text-xs font-medium text-[var(--seal)]">
                  {errorMsg}
                </p>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
                <div className="text-xs text-[var(--muted)]">
                  <span>应付金额：</span>
                  <strong className="font-tabular ml-1 text-lg font-bold text-[#1677FF]">
                    ¥{selectedPlan?.priceYuan ?? '29.00'}
                  </strong>
                  <span className="ml-2 text-[11px]">
                    支付完成后自动到账 {selectedPlan?.credits ?? 50} 积分
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCreateOrder()}
                  disabled={creating || !selectedPlan}
                  className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-[4px] bg-[#1677FF] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0e62db] disabled:opacity-60"
                >
                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-[2px] bg-white/20 text-[10px] font-bold">
                    支
                  </span>
                  <span>
                    {creating
                      ? '正在创建订单…'
                      : `支付宝立即支付 ¥${selectedPlan?.priceYuan ?? '29.00'}`}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
