import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Gift, Mail, Send, Smartphone } from 'lucide-react';
import type {
  AuthMethod,
  PublicSystemSettings,
  ReferralPublicInfo,
  ServerUserQuota,
} from '../types';

export interface LoginSuccessPayload {
  authType: AuthMethod;
  identifier: string;
  displayName?: string;
  token?: string;
  quota?: ServerUserQuota;
  emailVerified?: boolean;
  referralBonus?: { credits: number; inviterName: string } | null;
}

interface LoginViewProps {
  publicSettings: PublicSystemSettings;
  presetNotice?: string;
  pendingInviteCode?: string | null;
  onSuccess: (payload: LoginSuccessPayload) => void;
  onOpenPolicy: () => void;
  onOpenAdmin: () => void;
}

type AuthSubMode = 'login' | 'register';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^1[3-9]\d{9}$/;

export function LoginView({
  publicSettings,
  presetNotice,
  pendingInviteCode,
  onSuccess,
  onOpenPolicy,
  onOpenAdmin,
}: LoginViewProps) {
  const [authTab, setAuthTab] = useState<AuthMethod>(() =>
    publicSettings.defaultAuthTab === 'phone' ? 'phone' : 'email'
  );
  const userPickedTabRef = useRef(false);
  const [subMode, setSubMode] = useState<AuthSubMode>(() =>
    pendingInviteCode && publicSettings.allowRegistration ? 'register' : 'login'
  );

  // Shared credentials state
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Optional invite code state
  const [inviteCodeInput, setInviteCodeInput] = useState(() => pendingInviteCode || '');
  const [resolvedInvite, setResolvedInvite] = useState<ReferralPublicInfo | null>(null);
  const [inviteChecking, setInviteChecking] = useState(false);

  // Optional registration verification code (email only, if enabled by admin)
  const [codeInput, setCodeInput] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [codeSentNotice, setCodeSentNotice] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!userPickedTabRef.current) {
      setAuthTab(publicSettings.defaultAuthTab === 'phone' ? 'phone' : 'email');
    }
  }, [publicSettings.defaultAuthTab]);

  useEffect(() => {
    if (pendingInviteCode) {
      setInviteCodeInput(pendingInviteCode);
      if (publicSettings.allowRegistration) {
        setSubMode('register');
      }
    }
  }, [pendingInviteCode, publicSettings.allowRegistration]);

  useEffect(() => {
    const clean = inviteCodeInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length < 6) {
      setResolvedInvite(null);
      setInviteChecking(false);
      return;
    }
    let cancelled = false;
    setInviteChecking(true);
    const timer = window.setTimeout(() => {
      fetch(`/api/referrals/resolve?code=${encodeURIComponent(clean)}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled) return;
          if (data?.valid) {
            setResolvedInvite(data as ReferralPublicInfo);
          } else {
            setResolvedInvite({
              valid: false,
              inviteCode: clean,
              inviterName: '',
              rewardPerInvite: 5,
              inviteeBonus: 5,
              maxRewardedInvitees: 5,
              inviterHasSlots: false,
            });
          }
        })
        .catch(() => {
          if (!cancelled) setResolvedInvite(null);
        })
        .finally(() => {
          if (!cancelled) setInviteChecking(false);
        });
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [inviteCodeInput]);

  useEffect(() => {
    if (!publicSettings.allowRegistration && subMode === 'register') {
      setSubMode('login');
    }
  }, [publicSettings.allowRegistration, subMode]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const handleSendRegisterCode = async () => {
    if (cooldown > 0 || sendingCode) return;
    const cleaned = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleaned)) {
      setErrorMsg('请先输入有效的邮箱地址，例如 you@example.com');
      return;
    }
    setErrorMsg('');
    setCodeSentNotice('');
    setSendingCode(true);
    try {
      const res = await fetch('/api/auth/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleaned, purpose: 'register' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (typeof data.retryAfterSeconds === 'number' && data.retryAfterSeconds > 0) {
          setCooldown(data.retryAfterSeconds);
        }
        setErrorMsg(data.message || '发送验证码失败，请稍后重试。');
        return;
      }
      setCooldown(60);
      setCodeSentNotice(data.message || '验证码已发送至你的邮箱，请在 5 分钟内查收。');
    } catch {
      setErrorMsg('网络请求异常，发送验证码失败。');
    } finally {
      setSendingCode(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const cleanedEmail = email.trim().toLowerCase();
    const cleanedPhone = phone.replace(/[\s-]/g, '').replace(/^\+?86/, '');

    if (authTab === 'email' && !EMAIL_RE.test(cleanedEmail)) {
      setErrorMsg('请输入有效的邮箱地址，例如 you@example.com');
      return;
    }
    if (authTab === 'phone' && !PHONE_RE.test(cleanedPhone)) {
      setErrorMsg('请输入有效的 11 位中国大陆手机号。');
      return;
    }
    if (!password) {
      setErrorMsg('请输入登录密码。');
      return;
    }

    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          authTab === 'phone'
            ? { authType: 'phone', phone: cleanedPhone, password }
            : { authType: 'email', email: cleanedEmail, password }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErrorMsg(
          data.message ||
            (authTab === 'phone' ? '手机号或密码不正确，请核对后重试。' : '邮箱或密码不正确，请核对后重试。')
        );
        return;
      }
      const identifier =
        authTab === 'phone'
          ? data.user?.phone || cleanedPhone
          : data.user?.email || cleanedEmail;
      onSuccess({
        authType: authTab,
        identifier,
        displayName: data.user?.displayName || identifier,
        token: data.token,
        quota: data.quota as ServerUserQuota | undefined,
        emailVerified: Boolean(data.user?.emailVerified),
      });
    } catch {
      setErrorMsg('网络请求异常，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!publicSettings.allowRegistration) {
      setErrorMsg('当前站点暂未开放新用户注册。');
      return;
    }

    const cleanedEmail = email.trim().toLowerCase();
    const cleanedPhone = phone.replace(/[\s-]/g, '').replace(/^\+?86/, '');

    if (authTab === 'email' && !EMAIL_RE.test(cleanedEmail)) {
      setErrorMsg('请输入有效的邮箱地址，例如 you@example.com');
      return;
    }
    if (authTab === 'phone' && !PHONE_RE.test(cleanedPhone)) {
      setErrorMsg('请输入有效的 11 位中国大陆手机号。');
      return;
    }
    if (password.length < 8 || password.length > 72) {
      setErrorMsg('登录密码长度需在 8–72 位之间。');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('两次输入的密码不一致，请重新确认。');
      return;
    }
    if (
      authTab === 'email' &&
      publicSettings.requireEmailVerification &&
      codeInput.trim().length !== 6
    ) {
      setErrorMsg('请输入发送到邮箱的 6 位数字验证码。');
      return;
    }

    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          authTab === 'phone'
            ? {
                authType: 'phone',
                phone: cleanedPhone,
                password,
                displayName: displayName.trim(),
                inviteCode: inviteCodeInput.trim() || undefined,
              }
            : {
                authType: 'email',
                email: cleanedEmail,
                password,
                displayName: displayName.trim(),
                verificationCode: codeInput.trim(),
                inviteCode: inviteCodeInput.trim() || undefined,
              }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setErrorMsg(data.message || '注册失败，请检查输入信息。');
        return;
      }
      const identifier =
        authTab === 'phone'
          ? data.user?.phone || cleanedPhone
          : data.user?.email || cleanedEmail;
      onSuccess({
        authType: authTab,
        identifier,
        displayName: data.user?.displayName || displayName.trim() || identifier,
        token: data.token,
        quota: data.quota as ServerUserQuota | undefined,
        emailVerified: Boolean(data.user?.emailVerified),
        referralBonus: data.referralBonus ?? null,
      });
    } catch {
      setErrorMsg('网络请求异常，注册未能完成。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="washi-grid flex min-h-[calc(100vh-140px)] flex-col items-center justify-center px-5 py-12">
      <div className="specimen-shadow w-full max-w-md rounded-[6px] border border-[var(--border)] bg-[var(--paper)] p-7 sm:p-9">
        {presetNotice && (
          <p className="mb-4 rounded-[4px] border border-[var(--seal)]/25 bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs text-[var(--seal)]">
            {presetNotice}
          </p>
        )}

        {resolvedInvite?.valid && publicSettings.allowRegistration && (
          <div className="mb-4 flex items-start gap-2.5 rounded-[4px] border border-[#c5dccb] bg-[#f2f9f4] px-3.5 py-2.5 text-xs text-[var(--green)]">
            <Gift className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 leading-relaxed">
              <p className="font-semibold">
                受好友「{resolvedInvite.inviterName}」邀请加入画语
              </p>
              <p className="mt-0.5 text-[11px] opacity-90">
                {resolvedInvite.inviterHasSlots
                  ? `完成新账号注册即可额外获赠 +${resolvedInvite.inviteeBonus} 创作积分，好友也将获得 +${resolvedInvite.rewardPerInvite} 积分奖励。`
                  : `完成新账号注册即可额外获赠 +${resolvedInvite.inviteeBonus} 创作积分欢迎礼（好友本轮邀约奖励名额已满）。`}
              </p>
            </div>
          </div>
        )}

        <p className="font-tabular text-[11px] font-semibold tracking-[0.1em] text-[var(--seal)]">
          DRAWNOTE STUDIO · 创作画室通行证
        </p>
        <h1 className="mt-1.5 font-editorial text-2xl font-bold text-[var(--ink)]">
          进入你的创作空间
        </h1>
        <p className="mt-1 text-xs text-[var(--muted)]">
          仅支持邮箱或手机号密码登录，确保积分与作品数据跨设备安全同步。
        </p>

        {/* Primary Auth Method Tabs: Email vs Phone (Password Required, Zero Passwordless) */}
        <div
          role="tablist"
          aria-label="账号类型"
          className="mt-5 flex items-center gap-6 border-b border-[var(--border)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={authTab === 'email'}
            onClick={() => {
              userPickedTabRef.current = true;
              setAuthTab('email');
              setErrorMsg('');
              setCodeSentNotice('');
            }}
            className={`-mb-px inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 text-[13px] font-semibold transition-colors sm:min-h-0 sm:text-xs ${
              authTab === 'email'
                ? 'border-[var(--seal)] text-[var(--seal)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            <Mail className="h-3.5 w-3.5" aria-hidden="true" />
            <span>邮箱账号</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={authTab === 'phone'}
            onClick={() => {
              userPickedTabRef.current = true;
              setAuthTab('phone');
              setErrorMsg('');
              setCodeSentNotice('');
            }}
            className={`-mb-px inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 text-[13px] font-semibold transition-colors sm:min-h-0 sm:text-xs ${
              authTab === 'phone'
                ? 'border-[var(--seal)] text-[var(--seal)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>手机号账号</span>
          </button>
        </div>

        {/* Sub-mode Switch: Password Login vs Register */}
        <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-1 text-xs">
          <button
            type="button"
            aria-pressed={subMode === 'login'}
            onClick={() => {
              setSubMode('login');
              setErrorMsg('');
              setCodeSentNotice('');
            }}
            className={`cursor-pointer rounded-[3px] py-1.5 font-semibold ${
              subMode === 'login'
                ? 'bg-[var(--ink)] text-[#fbf9f4]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {authTab === 'phone' ? '手机号登录' : '邮箱登录'}
          </button>
          <button
            type="button"
            aria-pressed={subMode === 'register'}
            disabled={!publicSettings.allowRegistration}
            onClick={() => {
              setSubMode('register');
              setErrorMsg('');
              setCodeSentNotice('');
            }}
            className={`cursor-pointer rounded-[3px] py-1.5 font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
              subMode === 'register'
                ? 'bg-[var(--ink)] text-[#fbf9f4]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {publicSettings.allowRegistration ? '注册新账号' : '注册已暂停'}
          </button>
        </div>

        {/* Form A: Password Login */}
        {subMode === 'login' && (
          <form onSubmit={handlePasswordLogin} noValidate className="mt-4 space-y-4">
            {authTab === 'email' ? (
              <div>
                <label htmlFor="login-email" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                  邮箱地址
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="you@example.com"
                  className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="login-phone" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                  手机号码（中国大陆 11 位）
                </label>
                <input
                  id="login-phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  autoFocus
                  maxLength={14}
                  required
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value.replace(/[^\d+\-\s]/g, ''));
                    setErrorMsg('');
                  }}
                  placeholder="例如 13812345678"
                  className="font-tabular w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:font-sans placeholder:text-[#9b9991] sm:text-sm"
                />
              </div>
            )}

            <div>
              <label htmlFor="login-password" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                登录密码
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="输入你的登录密码"
                  className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] py-2.5 pl-3.5 pr-10 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer p-1 text-[var(--muted)] hover:text-[var(--ink)]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <p role="alert" className="text-xs font-medium text-[var(--seal)]">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-3 text-sm font-semibold text-[#fbf9f4] transition-colors hover:bg-[#2e2e2b] disabled:opacity-60"
            >
              {submitting ? '正在验证登录…' : '登录进入创作画案'}
            </button>
          </form>
        )}

        {/* Form B: Account Registration */}
        {subMode === 'register' && (
          <form onSubmit={handleRegister} noValidate className="mt-4 space-y-3.5">
            {authTab === 'email' ? (
              <div>
                <label htmlFor="reg-email" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                  注册邮箱
                </label>
                <input
                  id="reg-email"
                  type="email"
                  autoComplete="email"
                  autoFocus
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="you@example.com"
                  className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="reg-phone" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                  注册手机号（中国大陆 11 位）
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  autoFocus
                  maxLength={14}
                  required
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value.replace(/[^\d+\-\s]/g, ''));
                    setErrorMsg('');
                  }}
                  placeholder="例如 13812345678"
                  className="font-tabular w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:font-sans placeholder:text-[#9b9991] sm:text-sm"
                />
              </div>
            )}

            <div>
              <label htmlFor="reg-name" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                创作者昵称（选填）
              </label>
              <input
                id="reg-name"
                type="text"
                maxLength={24}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={
                  authTab === 'phone' ? '留空默认显示脱敏手机号' : '留空则默认使用邮箱前缀'
                }
                className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
              />
            </div>

            {authTab === 'email' && publicSettings.requireEmailVerification && (
              <div>
                <label htmlFor="reg-code" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                  邮箱注册验证码
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="reg-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={codeInput}
                    onChange={(e) => {
                      setCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                      setErrorMsg('');
                    }}
                    placeholder="6 位数字验证码"
                    className="font-tabular min-w-0 flex-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-sm text-[var(--ink)]"
                  />
                  <button
                    type="button"
                    disabled={cooldown > 0 || sendingCode}
                    onClick={() => void handleSendRegisterCode()}
                    className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-2.5 text-xs font-semibold text-[var(--ink)] hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {sendingCode ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重发` : '发送验证码'}
                    </span>
                  </button>
                </div>
                {codeSentNotice && (
                  <p className="mt-1.5 text-xs text-[var(--green)]">{codeSentNotice}</p>
                )}
              </div>
            )}

            <div>
              <label htmlFor="reg-password" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                设置密码（至少 8 位）
              </label>
              <div className="relative">
                <input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={72}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="请输入 8–72 位登录密码"
                  className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] py-2.5 pl-3.5 pr-10 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer p-1 text-[var(--muted)] hover:text-[var(--ink)]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="reg-confirm" className="mb-1.5 block text-xs font-semibold text-[var(--ink)]">
                确认密码
              </label>
              <input
                id="reg-confirm"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={72}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  setErrorMsg('');
                }}
                placeholder="再次输入登录密码"
                className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor="reg-invite-code"
                  className="text-xs font-semibold text-[var(--ink)]"
                >
                  好友邀请码（选填）
                </label>
                {inviteChecking ? (
                  <span className="text-[11px] text-[var(--muted)]">正在核验邀请码…</span>
                ) : resolvedInvite?.valid ? (
                  <span className="text-[11px] font-semibold text-[var(--green)]">
                    有效 · 额外 +{resolvedInvite.inviteeBonus} 积分
                  </span>
                ) : resolvedInvite && !resolvedInvite.valid ? (
                  <span className="text-[11px] text-[var(--seal)]">未找到该邀请码（可留空注册）</span>
                ) : null}
              </div>
              <input
                id="reg-invite-code"
                type="text"
                maxLength={16}
                value={inviteCodeInput}
                onChange={(e) => {
                  setInviteCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
                  setErrorMsg('');
                }}
                placeholder="如有好友分享的邀请码，例如 DN8K4M2P"
                className="font-tabular w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
              />
            </div>

            {errorMsg && (
              <p role="alert" className="text-xs font-medium text-[var(--seal)]">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full cursor-pointer rounded-[4px] bg-[var(--ink)] px-5 py-3 text-sm font-semibold text-[#fbf9f4] transition-colors hover:bg-[#2e2e2b] disabled:opacity-60"
            >
              {submitting
                ? '正在注册账号…'
                : (() => {
                    const totalWelcome =
                      publicSettings.defaultFreeCredits +
                      (resolvedInvite?.valid ? resolvedInvite.inviteeBonus : 0);
                    return totalWelcome > 0
                      ? `注册账号并领取 ${totalWelcome} 积分`
                      : '完成注册并进入画案';
                  })()}
            </button>
          </form>
        )}

        <p className="mt-4 text-xs leading-relaxed text-[var(--muted)]">
          继续即同意
          <button
            type="button"
            onClick={onOpenPolicy}
            className="mx-1 cursor-pointer font-medium text-[var(--ink)] underline underline-offset-4 hover:text-[var(--seal)]"
          >
            使用与隐私说明
          </button>
          · 新账号赠 {publicSettings.defaultFreeCredits} 积分，支持支付宝随时充值。
        </p>
      </div>

      <div className="mt-4 text-center">
        <button
          type="button"
          onClick={onOpenAdmin}
          className="cursor-pointer text-xs text-[var(--muted)] transition-colors hover:text-[var(--seal)] hover:underline underline-offset-4"
        >
          管理员请前往独立管理后台登录 ↗
        </button>
      </div>
    </div>
  );
}
