import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CreditCard,
  Download,
  Mail,
  Megaphone,
  RefreshCw,
  Save,
  Send,
  Shield,
  X,
} from 'lucide-react';
import type {
  AdminSystemSettings,
  AlipayMode,
  AuthMethod,
  EmailProviderType,
  PaymentOrderRecord,
  PublicSystemSettings,
  SystemSettingsUpdateInput,
} from '../types';

interface SystemSettingsAdminPanelProps {
  adminToken: string;
  onPublicSettingsChanged?: (next: PublicSystemSettings) => void;
  onAdminUnauthorized?: () => void;
}

export function SystemSettingsAdminPanel({
  adminToken,
  onPublicSettingsChanged,
  onAdminUnauthorized,
}: SystemSettingsAdminPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [settings, setSettings] = useState<AdminSystemSettings | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Editable form fields
  const [siteName, setSiteName] = useState('画语 DrawNote');
  const [defaultAuthTab, setDefaultAuthTab] = useState<AuthMethod>('email');
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [requireEmailVerification, setRequireEmailVerification] = useState(false);
  const [defaultFreeCredits, setDefaultFreeCredits] = useState('5');
  const [maxBatchCount, setMaxBatchCount] = useState('4');
  const [announcementEnabled, setAnnouncementEnabled] = useState(false);
  const [announcementText, setAnnouncementText] = useState('');

  // Email delivery fields
  const [emailProvider, setEmailProvider] = useState<EmailProviderType>('none');
  const [emailFromName, setEmailFromName] = useState('画语 DrawNote');
  const [emailFromAddress, setEmailFromAddress] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('465');
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassInput, setSmtpPassInput] = useState('');
  const [clearSmtpPass, setClearSmtpPass] = useState(false);
  const [resendKeyInput, setResendKeyInput] = useState('');
  const [clearResendApiKey, setClearResendApiKey] = useState(false);

  // Alipay payment settings fields
  const [alipayMode, setAlipayMode] = useState<AlipayMode>('demo');
  const [alipayAppId, setAlipayAppId] = useState('');
  const [alipayGatewayUrl, setAlipayGatewayUrl] = useState('https://openapi.alipay.com/gateway.do');
  const [alipayNotifyUrl, setAlipayNotifyUrl] = useState('');
  const [alipayPrivateKeyInput, setAlipayPrivateKeyInput] = useState('');
  const [clearAlipayPrivateKey, setClearAlipayPrivateKey] = useState(false);
  const [alipayPublicKeyInput, setAlipayPublicKeyInput] = useState('');
  const [clearAlipayPublicKey, setClearAlipayPublicKey] = useState(false);

  // Recent Alipay orders overview
  const [alipayOrders, setAlipayOrders] = useState<PaymentOrderRecord[]>([]);
  const [alipaySummary, setAlipaySummary] = useState<{
    totalOrders: number;
    paidOrders: number;
    totalRevenueYuan: string;
    totalCreditsIssued: number;
  } | null>(null);

  // Test email target
  const [testEmailTo, setTestEmailTo] = useState('');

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
    }, 4500);
  };

  const hydrateForm = (data: AdminSystemSettings) => {
    setSettings(data);
    setSiteName(data.siteName);
    setDefaultAuthTab(data.defaultAuthTab === 'phone' ? 'phone' : 'email');
    setAllowRegistration(data.allowRegistration);
    setRequireEmailVerification(data.requireEmailVerification);
    setDefaultFreeCredits(String(data.defaultFreeCredits));
    setMaxBatchCount(String(data.maxBatchCount));
    setAnnouncementEnabled(data.announcementEnabled);
    setAnnouncementText(data.announcementText);
    setEmailProvider(data.emailProvider);
    setEmailFromName(data.emailFromName);
    setEmailFromAddress(data.emailFromAddress);
    setSmtpHost(data.smtpHost);
    setSmtpPort(String(data.smtpPort));
    setSmtpSecure(data.smtpSecure);
    setSmtpUser(data.smtpUser);
    setSmtpPassInput('');
    setClearSmtpPass(false);
    setResendKeyInput('');
    setClearResendApiKey(false);
    setAlipayMode(data.alipayMode);
    setAlipayAppId(data.alipayAppId || '');
    setAlipayGatewayUrl(data.alipayGatewayUrl || 'https://openapi.alipay.com/gateway.do');
    setAlipayNotifyUrl(data.alipayNotifyUrl || '');
    setAlipayPrivateKeyInput('');
    setClearAlipayPrivateKey(false);
    setAlipayPublicKeyInput('');
    setClearAlipayPublicKey(false);
  };

  const onPublicSettingsChangedRef = useRef(onPublicSettingsChanged);
  const onAdminUnauthorizedRef = useRef(onAdminUnauthorized);
  onPublicSettingsChangedRef.current = onPublicSettingsChanged;
  onAdminUnauthorizedRef.current = onAdminUnauthorized;

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, ordersRes] = await Promise.all([
        fetch('/api/admin/settings', { headers: authHeaders(false) }),
        fetch('/api/admin/payments/orders', { headers: authHeaders(false) }),
      ]);
      if (settingsRes.status === 401 || ordersRes.status === 401) {
        onAdminUnauthorizedRef.current?.();
        return;
      }
      const data = await settingsRes.json();
      if (settingsRes.ok && data?.settings) {
        hydrateForm(data.settings as AdminSystemSettings);
        if (data.publicSettings) {
          onPublicSettingsChangedRef.current?.(data.publicSettings as PublicSystemSettings);
        }
      }
      if (ordersRes.ok) {
        const ordersData = await ordersRes.json().catch(() => ({}));
        if (Array.isArray(ordersData.orders)) {
          setAlipayOrders(ordersData.orders as PaymentOrderRecord[]);
        }
        if (ordersData.summary) {
          const s = ordersData.summary as {
            totalOrders?: number;
            paidOrders?: number;
            totalRevenueFen?: number;
            totalRevenueYuan?: string;
            totalCreditsSold?: number;
            totalCreditsIssued?: number;
          };
          setAlipaySummary({
            totalOrders: Number(s.totalOrders) || 0,
            paidOrders: Number(s.paidOrders) || 0,
            totalRevenueYuan:
              typeof s.totalRevenueYuan === 'string'
                ? s.totalRevenueYuan
                : ((Number(s.totalRevenueFen) || 0) / 100).toFixed(2),
            totalCreditsIssued: Number(s.totalCreditsIssued ?? s.totalCreditsSold) || 0,
          });
        }
      }
    } catch {
      showFeedback(false, '读取系统配置失败，请刷新重试。');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload: SystemSettingsUpdateInput = {
        siteName: siteName.trim() || '画语 DrawNote',
        defaultAuthTab,
        allowRegistration,
        allowGuestUsernameLogin: false,
        requireEmailVerification,
        defaultFreeCredits: Math.max(0, Math.min(100, Number(defaultFreeCredits) || 0)),
        maxBatchCount: Math.max(1, Math.min(4, Number(maxBatchCount) || 4)),
        announcementEnabled,
        announcementText: announcementText.trim(),
        emailProvider,
        emailFromName: emailFromName.trim(),
        emailFromAddress: emailFromAddress.trim(),
        smtpHost: smtpHost.trim(),
        smtpPort: Math.max(1, Math.min(65535, Number(smtpPort) || 465)),
        smtpSecure,
        smtpUser: smtpUser.trim(),
        ...(smtpPassInput.trim() ? { smtpPass: smtpPassInput.trim() } : {}),
        ...(clearSmtpPass ? { clearSmtpPass: true } : {}),
        ...(resendKeyInput.trim() ? { resendApiKey: resendKeyInput.trim() } : {}),
        ...(clearResendApiKey ? { clearResendApiKey: true } : {}),
        alipayMode,
        alipayAppId: alipayAppId.trim(),
        alipayGatewayUrl: alipayGatewayUrl.trim(),
        alipayNotifyUrl: alipayNotifyUrl.trim(),
        ...(alipayPrivateKeyInput.trim() ? { alipayPrivateKey: alipayPrivateKeyInput.trim() } : {}),
        ...(clearAlipayPrivateKey ? { clearAlipayPrivateKey: true } : {}),
        ...(alipayPublicKeyInput.trim() ? { alipayPublicKey: alipayPublicKeyInput.trim() } : {}),
        ...(clearAlipayPublicKey ? { clearAlipayPublicKey: true } : {}),
      };

      const res = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: authHeaders(true),
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '保存系统配置失败。');
        return;
      }
      if (data.settings) {
        hydrateForm(data.settings as AdminSystemSettings);
      }
      if (data.publicSettings) {
        onPublicSettingsChanged?.(data.publicSettings as PublicSystemSettings);
      }
      showFeedback(true, data.message || '系统配置已保存并生效。');
    } catch {
      showFeedback(false, '网络请求失败，未能保存配置。');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTestEmail = async () => {
    if (testingEmail) return;
    const to = testEmailTo.trim();
    if (!to) {
      showFeedback(false, '请先输入用于接收测试邮件的邮箱地址。');
      return;
    }
    setTestingEmail(true);
    try {
      const res = await fetch('/api/admin/settings/test-email', {
        method: 'POST',
        headers: authHeaders(true),
        body: JSON.stringify({ to }),
      });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showFeedback(false, data.message || '发送测试邮件失败，请检查发信参数。');
        return;
      }
      showFeedback(true, data.message || `测试邮件已发送至 ${to}。`);
    } catch {
      showFeedback(false, '网络请求异常，测试邮件发送失败。');
    } finally {
      setTestingEmail(false);
    }
  };

  const handleExportBackup = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await fetch('/api/admin/backup', { headers: authHeaders(false) });
      if (res.status === 401) {
        onAdminUnauthorized?.();
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        showFeedback(false, data.message || '导出配置备份失败。');
        return;
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `drawnote-admin-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showFeedback(true, '已导出脱敏系统配置备份（JSON，不含明文密钥）。');
    } catch {
      showFeedback(false, '导出备份请求失败。');
    } finally {
      setExporting(false);
    }
  };

  if (loading && !settings) {
    return (
      <div className="mt-6 rounded-2xl border border-[var(--border)] bg-white p-10 text-center text-xs text-[var(--muted)]">
        正在读取系统与认证配置…
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="mt-5 space-y-5">
      {/* Status Banner */}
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

      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-white px-5 py-3.5">
        <div className="text-xs text-[var(--muted)]">
          {settings?.updatedAt ? (
            <span>最近保存时间：{settings.updatedAt}</span>
          ) : (
            <span>所有系统与认证策略保存后立即对前台生效，无需重启服务。</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchSettings()}
            disabled={loading}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--ink-soft)] hover:border-[var(--green)] hover:text-[var(--ink)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            disabled={exporting}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--green)] hover:bg-[var(--light)] disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{exporting ? '导出中…' : '导出配置备份 (JSON)'}</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--green)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--green-hover)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{saving ? '保存中…' : '保存全部配置'}</span>
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Section 1: Registration, Login & Quota Policy */}
        <section className="rounded-2xl border border-[var(--border)] bg-white p-5 lg:col-span-6">
          <div className="flex items-center gap-2 border-b border-[var(--border)] pb-3">
            <Shield className="h-4 w-4 text-[var(--green)]" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-[var(--ink)]">注册、登录与额度策略</h2>
              <p className="text-[11px] text-[var(--muted)]">
                控制用户如何注册登录、初始获赠生图额度以及单次最大批量张数
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-[var(--ink)]">默认登录入口</span>
                <select
                  value={defaultAuthTab}
                  onChange={(e) => setDefaultAuthTab(e.target.value === 'phone' ? 'phone' : 'email')}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                >
                  <option value="email">邮箱账号（密码登录）</option>
                  <option value="phone">手机号账号（密码登录）</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-[var(--ink)]">站点品牌名称</span>
                <input
                  type="text"
                  maxLength={40}
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  placeholder="画语 DrawNote"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-[var(--ink)]">新用户初始赠送积分 (0–100)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={defaultFreeCredits}
                  onChange={(e) => setDefaultFreeCredits(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-[var(--ink)]">单次最大批量生图数 (1–4)</span>
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={maxBatchCount}
                  onChange={(e) => setMaxBatchCount(e.target.value)}
                  className="font-tabular w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                />
              </label>
            </div>

            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg)]">
              <label className="flex cursor-pointer items-start justify-between gap-3 px-3.5 py-3">
                <div>
                  <span className="block text-xs font-semibold text-[var(--ink)]">
                    开放新用户注册（邮箱 / 手机号）
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                    全站已永久关闭免密登录，仅支持邮箱+密码或手机号+密码；关闭注册后仅老用户可登录。
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={allowRegistration}
                  onChange={(e) => setAllowRegistration(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--green)]"
                />
              </label>

              <label className="flex cursor-pointer items-start justify-between gap-3 px-3.5 py-3">
                <div>
                  <span className="block text-xs font-semibold text-[var(--ink)]">
                    邮箱注册时强制校验 6 位验证码
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                    需先在右侧配置可用的 SMTP 或 Resend 发信服务后方可开启。
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={requireEmailVerification}
                  onChange={(e) => setRequireEmailVerification(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--green)]"
                />
              </label>
            </div>
          </div>
        </section>

        {/* Section 2: Transactional Email Service */}
        <section className="rounded-2xl border border-[var(--border)] bg-white p-5 lg:col-span-6">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-[var(--green)]" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">邮件发信服务（验证码通道）</h2>
                <p className="text-[11px] text-[var(--muted)]">
                  配置 SMTP 或 Resend 后即可真实发送 6 位邮箱注册验证码
                </p>
              </div>
            </div>
            <span
              className={`text-[11px] font-semibold ${
                settings?.emailDeliveryReady ? 'text-[var(--green)]' : 'text-[var(--muted)]'
              }`}
            >
              {settings?.emailDeliveryReady ? '发信通道就绪' : '未启用发信'}
            </span>
          </div>

          <div className="mt-4 space-y-3.5">
            <div>
              <span className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">发信服务商</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'none', label: '暂不启用（仅密码）' },
                    { id: 'smtp', label: 'SMTP 邮箱服务器' },
                    { id: 'resend', label: 'Resend API' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setEmailProvider(item.id)}
                    className={`cursor-pointer rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                      emailProvider === item.id
                        ? 'border-[var(--green)] bg-[#f0f7f2] font-semibold text-[var(--green)]'
                        : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {emailProvider !== 'none' && (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-[var(--ink-soft)]">发件人显示名</span>
                    <input
                      type="text"
                      value={emailFromName}
                      onChange={(e) => setEmailFromName(e.target.value)}
                      placeholder="画语 DrawNote"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-[var(--ink-soft)]">发件人邮箱地址</span>
                    <input
                      type="email"
                      value={emailFromAddress}
                      onChange={(e) => setEmailFromAddress(e.target.value)}
                      placeholder="noreply@yourdomain.com"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                    />
                  </label>
                </div>

                {emailProvider === 'smtp' && (
                  <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                    <div className="grid grid-cols-12 gap-2.5">
                      <label className="col-span-7 block space-y-1 text-xs">
                        <span className="font-medium text-[var(--ink-soft)]">SMTP 服务器主机</span>
                        <input
                          type="text"
                          value={smtpHost}
                          onChange={(e) => setSmtpHost(e.target.value)}
                          placeholder="例如 smtp.qq.com / smtp.exmail.qq.com"
                          className="w-full rounded-lg border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                        />
                      </label>
                      <label className="col-span-3 block space-y-1 text-xs">
                        <span className="font-medium text-[var(--ink-soft)]">端口</span>
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={smtpPort}
                          onChange={(e) => setSmtpPort(e.target.value)}
                          className="font-tabular w-full rounded-lg border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                        />
                      </label>
                      <label className="col-span-2 flex flex-col justify-end pb-1.5 text-xs">
                        <span className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--ink-soft)]">
                          <input
                            type="checkbox"
                            checked={smtpSecure}
                            onChange={(e) => setSmtpSecure(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[var(--green)]"
                          />
                          <span>SSL</span>
                        </span>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="block space-y-1 text-xs">
                        <span className="font-medium text-[var(--ink-soft)]">SMTP 账号</span>
                        <input
                          type="text"
                          value={smtpUser}
                          onChange={(e) => setSmtpUser(e.target.value)}
                          placeholder="发信邮箱账号"
                          className="w-full rounded-lg border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                        />
                      </label>
                      <label className="block space-y-1 text-xs">
                        <span className="flex items-center justify-between font-medium text-[var(--ink-soft)]">
                          <span>SMTP 密码 / 授权码</span>
                          {settings?.hasSmtpPass && (
                            <button
                              type="button"
                              onClick={() => setClearSmtpPass((prev) => !prev)}
                              className={`cursor-pointer text-[11px] hover:underline ${
                                clearSmtpPass ? 'text-[var(--green)]' : 'text-[#9e3124]'
                              }`}
                            >
                              {clearSmtpPass ? '撤销清除' : '清除已存密钥'}
                            </button>
                          )}
                        </span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={smtpPassInput}
                          onChange={(e) => {
                            setSmtpPassInput(e.target.value);
                            if (e.target.value) setClearSmtpPass(false);
                          }}
                          placeholder={
                            clearSmtpPass
                              ? '将在保存后清空'
                              : settings?.hasSmtpPass
                              ? `已配置 (${settings.smtpPassMasked})，留空保持不变`
                              : '输入邮箱授权码'
                          }
                          className="w-full rounded-lg border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {emailProvider === 'resend' && (
                  <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                    <label className="block space-y-1 text-xs">
                      <span className="flex items-center justify-between font-medium text-[var(--ink-soft)]">
                        <span>Resend API Key</span>
                        {settings?.hasResendApiKey && (
                          <button
                            type="button"
                            onClick={() => setClearResendApiKey((prev) => !prev)}
                            className={`cursor-pointer text-[11px] hover:underline ${
                              clearResendApiKey ? 'text-[var(--green)]' : 'text-[#9e3124]'
                            }`}
                          >
                            {clearResendApiKey ? '撤销清除' : '清除已存 Key'}
                          </button>
                        )}
                      </span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={resendKeyInput}
                        onChange={(e) => {
                          setResendKeyInput(e.target.value);
                          if (e.target.value) setClearResendApiKey(false);
                        }}
                        placeholder={
                          clearResendApiKey
                            ? '将在保存后清空'
                            : settings?.hasResendApiKey
                            ? `已配置 (${settings.resendApiKeyMasked})，留空保持不变`
                            : 're_xxxxxxxxxxxxx'
                        }
                        className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-1.5 font-mono text-xs text-[var(--ink)] outline-none focus:border-[var(--green)]"
                      />
                    </label>
                  </div>
                )}

                {/* Send Test Email Row */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="email"
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    placeholder="输入测试收件邮箱（需先点击右上角保存配置）"
                    aria-label="测试收件邮箱"
                    className="min-w-[200px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSendTestEmail()}
                    disabled={testingEmail}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--green)] bg-[#f0f7f2] px-3 py-1.5 text-xs font-semibold text-[var(--green)] hover:bg-[#e4f2e8] disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{testingEmail ? '发送中…' : '发送测试邮件'}</span>
                  </button>
                </div>
              </>
            )}

            {emailProvider === 'none' && (
              <p className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-xs leading-relaxed text-[var(--muted)]">
                当前未启用外部邮件发信服务。前台用户依然可以通过「邮箱 + 密码」完成正式注册与登录；若需要发送 6 位邮箱验证码，请切换至 SMTP 或 Resend 并填写发信凭据。
              </p>
            )}
          </div>
        </section>

        {/* Section 3: Alipay Payment Configuration & Orders Summary */}
        <section className="rounded-2xl border border-[var(--border)] bg-white p-5 lg:col-span-12">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-[#1677FF]" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">支付宝支付与积分充值配置（Alipay RSA2）</h2>
                <p className="text-[11px] text-[var(--muted)]">
                  支持演示收银台、支付宝沙箱与正式商户 RSA2 签名；若已在服务端 `.env` 配置 ALIPAY_* 变量将自动优先使用
                </p>
              </div>
            </div>
            <span
              className={`text-[11px] font-semibold ${
                settings?.alipayConfigured ? 'text-[var(--green)]' : 'text-[#1677FF]'
              }`}
            >
              {settings?.alipayConfigured
                ? settings.alipayKeySource === 'env'
                  ? '已就绪（环境变量接管）'
                  : '已就绪（后台密钥）'
                : '演示收银台模式'}
            </span>
          </div>

          <div className="mt-4 grid gap-5 lg:grid-cols-12">
            <div className="space-y-3.5 lg:col-span-7">
              <div>
                <span className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">运行模式</span>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'demo', label: '演示收银台' },
                      { id: 'sandbox', label: '支付宝沙箱' },
                      { id: 'live', label: '正式商户' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setAlipayMode(item.id);
                        if (item.id === 'sandbox') {
                          setAlipayGatewayUrl('https://openapi-sandbox.dl.alipaydev.com/gateway.do');
                        } else if (item.id === 'live') {
                          setAlipayGatewayUrl('https://openapi.alipay.com/gateway.do');
                        }
                      }}
                      className={`cursor-pointer rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                        alipayMode === item.id
                          ? 'border-[#1677FF] bg-[#f4f8ff] font-semibold text-[#1677FF]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--ink-soft)]">支付宝 AppID</span>
                  <input
                    type="text"
                    value={alipayAppId}
                    onChange={(e) => setAlipayAppId(e.target.value)}
                    placeholder="202100xxxxxxxxxx"
                    className="font-mono w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[#1677FF] focus:bg-white"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--ink-soft)]">支付宝官方网关</span>
                  <input
                    type="url"
                    value={alipayGatewayUrl}
                    onChange={(e) => setAlipayGatewayUrl(e.target.value)}
                    placeholder="https://openapi.alipay.com/gateway.do"
                    className="font-mono w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[#1677FF] focus:bg-white"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-soft)]">
                  公网异步回调地址 notify_url（选填，留空自动推断）
                </span>
                <input
                  type="url"
                  value={alipayNotifyUrl}
                  onChange={(e) => setAlipayNotifyUrl(e.target.value)}
                  placeholder="https://yourdomain.com/api/payments/alipay/notify"
                  className="font-mono w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--ink)] outline-none focus:border-[#1677FF] focus:bg-white"
                />
              </label>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs">
                  <span className="flex items-center justify-between font-medium text-[var(--ink-soft)]">
                    <span>应用私钥 (PKCS8 RSA2)</span>
                    {settings?.hasAlipayPrivateKey && (
                      <button
                        type="button"
                        onClick={() => setClearAlipayPrivateKey((prev) => !prev)}
                        className={`cursor-pointer text-[11px] hover:underline ${
                          clearAlipayPrivateKey ? 'text-[var(--green)]' : 'text-[#9e3124]'
                        }`}
                      >
                        {clearAlipayPrivateKey ? '撤销清除' : '清除已存私钥'}
                      </button>
                    )}
                  </span>
                  <textarea
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    value={alipayPrivateKeyInput}
                    onChange={(e) => {
                      setAlipayPrivateKeyInput(e.target.value);
                      if (e.target.value) setClearAlipayPrivateKey(false);
                    }}
                    placeholder={
                      clearAlipayPrivateKey
                        ? '将在保存后清空'
                        : settings?.hasAlipayPrivateKey
                        ? `已配置 (${settings.alipayPrivateKeyMasked})，留空不变`
                        : '粘贴应用私钥（支持多行 PEM 或纯 Base64，留空保持演示模式）'
                    }
                    className="w-full resize-y rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--ink)] outline-none focus:border-[#1677FF] focus:bg-white"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="flex items-center justify-between font-medium text-[var(--ink-soft)]">
                    <span>支付宝公钥 (验签用)</span>
                    {settings?.hasAlipayPublicKey && (
                      <button
                        type="button"
                        onClick={() => setClearAlipayPublicKey((prev) => !prev)}
                        className={`cursor-pointer text-[11px] hover:underline ${
                          clearAlipayPublicKey ? 'text-[var(--green)]' : 'text-[#9e3124]'
                        }`}
                      >
                        {clearAlipayPublicKey ? '撤销清除' : '清除已存公钥'}
                      </button>
                    )}
                  </span>
                  <textarea
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    value={alipayPublicKeyInput}
                    onChange={(e) => {
                      setAlipayPublicKeyInput(e.target.value);
                      if (e.target.value) setClearAlipayPublicKey(false);
                    }}
                    placeholder={
                      clearAlipayPublicKey
                        ? '将在保存后清空'
                        : settings?.hasAlipayPublicKey
                        ? `已配置 (${settings.alipayPublicKeyMasked})，留空不变`
                        : '粘贴支付宝公钥（支持多行 PEM 或纯 Base64）'
                    }
                    className="w-full resize-y rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs leading-relaxed text-[var(--ink)] outline-none focus:border-[#1677FF] focus:bg-white"
                  />
                </label>
              </div>
            </div>

            {/* Right: Recent Alipay Recharge Orders Summary */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[var(--ink)]">积分充值订单概览</h3>
                <span className="font-tabular text-xs font-semibold text-[#1677FF]">
                  实收 ¥{alipaySummary?.totalRevenueYuan ?? '0.00'}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg border border-[var(--border)] bg-white py-2">
                  <p className="text-[10px] text-[var(--muted)]">总订单</p>
                  <p className="font-tabular mt-0.5 text-sm font-bold text-[var(--ink)]">
                    {alipaySummary?.totalOrders ?? 0}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-white py-2">
                  <p className="text-[10px] text-[var(--muted)]">已支付</p>
                  <p className="font-tabular mt-0.5 text-sm font-bold text-[var(--green)]">
                    {alipaySummary?.paidOrders ?? 0}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--border)] bg-white py-2">
                  <p className="text-[10px] text-[var(--muted)]">发放积分</p>
                  <p className="font-tabular mt-0.5 text-sm font-bold text-[var(--ink)]">
                    {alipaySummary?.totalCreditsIssued ?? 0}
                  </p>
                </div>
              </div>

              <div className="subtle-scroll mt-3 max-h-40 space-y-1.5 overflow-y-auto">
                {alipayOrders.length === 0 ? (
                  <p className="py-4 text-center text-[11px] text-[var(--muted)]">
                    暂无支付宝积分充值记录
                  </p>
                ) : (
                  alipayOrders.slice(0, 8).map((ord) => (
                    <div
                      key={ord.orderNo}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-white px-2.5 py-2 text-[11px]"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-[var(--ink)]">
                          {ord.planName} · +{ord.credits} 积分
                        </p>
                        <p className="truncate font-mono text-[10px] text-[var(--muted)]">
                          {ord.accountKey} · {ord.status === 'paid' ? '已到账' : '待付款'}
                        </p>
                      </div>
                      <span className="font-tabular shrink-0 font-semibold text-[#1677FF]">
                        ¥{ord.priceYuan}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Section 4: Site-wide Announcement Banner */}
        <section className="rounded-2xl border border-[var(--border)] bg-white p-5 lg:col-span-12">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-[var(--green)]" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-bold text-[var(--ink)]">前台顶部站点公告条</h2>
                <p className="text-[11px] text-[var(--muted)]">
                  用于发布维护通知、新画风上新或活动兑换码提示，开启后将展示在前台导航栏上方
                </p>
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[var(--ink)]">
              <input
                type="checkbox"
                checked={announcementEnabled}
                onChange={(e) => setAnnouncementEnabled(e.target.checked)}
                className="h-4 w-4 accent-[var(--green)]"
              />
              <span>{announcementEnabled ? '公告已开启' : '公告已关闭'}</span>
            </label>
          </div>

          <div className="mt-4 space-y-2">
            <input
              type="text"
              maxLength={200}
              value={announcementText}
              onChange={(e) => setAnnouncementText(e.target.value)}
              placeholder="例如：欢迎使用画语 DrawNote，新注册用户赠 5 积分，支持支付宝随时充值。"
              aria-label="前台公告文案"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-xs text-[var(--ink)] outline-none focus:border-[var(--green)] focus:bg-white"
            />
            {announcementEnabled && announcementText.trim() && (
              <div className="flex items-center gap-2 rounded-lg border border-[#d6e2d5] bg-[#f4faf6] px-3 py-2 text-xs text-[var(--green)]">
                <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">前台预览：{announcementText.trim()}</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </form>
  );
}
