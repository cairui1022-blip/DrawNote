import { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Lock, LogOut, ShieldCheck, X } from 'lucide-react';
import { SkillAdminView } from './SkillAdminView';
import type {
  AdminStatus,
  AdminUser,
  ImageModelPublicConfig,
  PublicSystemSettings,
  StyleItem,
} from '../types';

interface AdminConsoleViewProps {
  adminToken: string | null;
  adminUser: AdminUser | null;
  skills: StyleItem[];
  defaultFreeCredits?: number;
  onAdminAuthenticated: (token: string, user: AdminUser) => void;
  onAdminLogout: () => void;
  onSkillsUpdated: (nextSkills: StyleItem[]) => void;
  onAvailableImageModelsChanged?: (models: ImageModelPublicConfig[]) => void;
  onPublicSettingsChanged?: (next: PublicSystemSettings) => void;
  onBackToSite: () => void;
  onTryInWorkbench: (styleId: string) => void;
}

export function AdminConsoleView({
  adminToken,
  adminUser,
  skills,
  defaultFreeCredits = 5,
  onAdminAuthenticated,
  onAdminLogout,
  onSkillsUpdated,
  onAvailableImageModelsChanged,
  onPublicSettingsChanged,
  onBackToSite,
  onTryInWorkbench,
}: AdminConsoleViewProps) {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Change admin password modal state
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmNewPw, setConfirmNewPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!adminToken) setLoadingStatus(true);
    fetch('/api/admin/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AdminStatus | null) => {
        if (cancelled) return;
        if (data) {
          setStatus(data);
          if (data.adminUsername && !adminToken) {
            setUsername(data.adminUsername);
          }
        }
      })
      .catch(() => {
        if (!cancelled && !adminToken) {
          setErrorMsg('无法连接后台认证服务，请刷新重试。');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingStatus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [adminToken]);

  const closePwModal = () => {
    setPwModalOpen(false);
    setCurrentPw('');
    setNewPw('');
    setConfirmNewPw('');
    setPwFeedback(null);
  };

  useEffect(() => {
    if (!pwModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePwModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pwModalOpen]);

  const handleChangeAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || pwBusy) return;
    setPwFeedback(null);
    if (newPw.length < 8 || newPw.length > 72) {
      setPwFeedback({ ok: false, text: '新管理员密码长度需在 8–72 位之间。' });
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwFeedback({ ok: false, text: '两次输入的新密码不一致。' });
      return;
    }
    setPwBusy(true);
    try {
      const res = await fetch('/api/admin/password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && data?.code === 'ADMIN_UNAUTHORIZED') {
        closePwModal();
        onAdminLogout();
        return;
      }
      if (!res.ok) {
        setPwFeedback({ ok: false, text: data.message || '修改管理员密码失败。' });
        return;
      }
      if (data.token && data.admin) {
        onAdminAuthenticated(data.token, data.admin);
      }
      setCurrentPw('');
      setNewPw('');
      setConfirmNewPw('');
      setPwFeedback({ ok: true, text: data.message || '管理员密码已修改成功。' });
    } catch {
      setPwFeedback({ ok: false, text: '网络请求异常，请稍后重试。' });
    } finally {
      setPwBusy(false);
    }
  };

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (username.trim().length < 3) {
      setErrorMsg('管理员账号需至少 3 位字符。');
      return;
    }
    if (password.length < 8) {
      setErrorMsg('管理员密码长度至少为 8 位。');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg('两次输入的密码不一致，请重新确认。');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.message || '初始化管理员账号失败。');
        return;
      }
      setPassword('');
      setConfirmPassword('');
      onAdminAuthenticated(data.token, data.admin);
    } catch {
      setErrorMsg('网络请求异常，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!username.trim() || !password) {
      setErrorMsg('请输入管理员账号与密码。');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.message || '管理员账号或密码不正确。');
        return;
      }
      setPassword('');
      onAdminAuthenticated(data.token, data.admin);
    } catch {
      setErrorMsg('登录请求异常，请检查网络后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  // Dedicated Admin Portal Top Bar (visually separated from public creator frontend)
  const adminHeader = (
    <header className="sticky top-0 z-30 border-b border-[#253b31] bg-[#162921] text-white">
      <div className="mx-auto flex h-15 max-w-[1360px] items-center justify-between gap-4 px-5 md:px-8">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#254d3b] text-[#d6efe0]">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="leading-tight">
            <span className="block text-sm font-semibold tracking-tight text-white">
              画语 DrawNote · 管理控制台
            </span>
            <span className="block text-[11px] text-[#9eb7aa]">
              系统策略 · 用户运营 · 生图模型 · Skill 库
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {adminUser && (
            <span className="hidden items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-[#e4f2ea] sm:inline-flex">
              <KeyRound className="h-3 w-3 text-[#a6d9bc]" aria-hidden="true" />
              <span>管理员：{adminUser.username}</span>
            </span>
          )}
          {adminToken && (
            <button
              type="button"
              onClick={() => {
                setPwFeedback(null);
                setPwModalOpen(true);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/20"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>修改密码</span>
            </button>
          )}
          <button
            type="button"
            onClick={onBackToSite}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/20"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>返回前台</span>
          </button>
          {adminToken && (
            <button
              type="button"
              onClick={onAdminLogout}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#d68c82]/40 bg-[#4c2420]/70 px-3 py-1.5 text-xs font-medium text-[#ffd8d3] transition-colors hover:bg-[#662f29]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>退出管理员</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );

  // Authenticated Admin Console
  if (adminToken && adminUser) {
    return (
      <div className="flex min-h-screen flex-col bg-[#f4f5f0]">
        {adminHeader}
        <main className="flex-1">
          <SkillAdminView
            adminToken={adminToken}
            skills={skills}
            defaultFreeCredits={defaultFreeCredits}
            onSkillsUpdated={onSkillsUpdated}
            onAvailableImageModelsChanged={onAvailableImageModelsChanged}
            onPublicSettingsChanged={onPublicSettingsChanged}
            onTryInWorkbench={onTryInWorkbench}
            onAdminUnauthorized={onAdminLogout}
          />
        </main>

        {/* Change Admin Password Modal */}
        {pwModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-pw-modal-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) closePwModal();
            }}
          >
            <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-white p-6 shadow-xl">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
                <h2 id="admin-pw-modal-title" className="text-base font-bold text-[var(--ink)]">
                  修改管理员登录密码
                </h2>
                <button
                  type="button"
                  onClick={closePwModal}
                  aria-label="关闭弹窗"
                  className="cursor-pointer rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--light)] hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {status?.envConfigured ? (
                <div className="mt-4 space-y-3 text-xs leading-relaxed text-[var(--ink-soft)]">
                  <p className="rounded-xl border border-[#d6e2d5] bg-[#f5f9f4] p-3.5">
                    当前管理员密码由运行环境变量 <code className="font-mono font-semibold">ADMIN_PASSCODE</code> 托管。如需更换密码，请前往部署环境的密钥（Secrets）设置中更新该变量并重启服务。
                  </p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={closePwModal}
                      className="cursor-pointer rounded-xl bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-white"
                    >
                      我知道了
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleChangeAdminPassword} className="mt-4 space-y-3.5">
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-[var(--ink)]">当前管理员密码</span>
                    <input
                      type="password"
                      required
                      value={currentPw}
                      onChange={(e) => setCurrentPw(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-xs text-[var(--ink)]"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-[var(--ink)]">新密码（8–72 位）</span>
                    <input
                      type="password"
                      required
                      minLength={8}
                      maxLength={72}
                      value={newPw}
                      onChange={(e) => setNewPw(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-xs text-[var(--ink)]"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="font-semibold text-[var(--ink)]">确认新密码</span>
                    <input
                      type="password"
                      required
                      minLength={8}
                      maxLength={72}
                      value={confirmNewPw}
                      onChange={(e) => setConfirmNewPw(e.target.value)}
                      className="w-full rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-xs text-[var(--ink)]"
                    />
                  </label>

                  {pwFeedback && (
                    <p
                      role="status"
                      className={`text-xs font-medium ${
                        pwFeedback.ok ? 'text-[var(--green)]' : 'text-[#9e3124]'
                      }`}
                    >
                      {pwFeedback.text}
                    </p>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={closePwModal}
                      className="cursor-pointer rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--ink-soft)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={pwBusy}
                      className="cursor-pointer rounded-xl bg-[var(--green)] px-4 py-2 text-xs font-semibold text-white hover:bg-[var(--green-hover)] disabled:opacity-50"
                    >
                      {pwBusy ? '保存中…' : '确认修改'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Unauthenticated Gate: First-run Setup OR Admin Login
  return (
    <div className="flex min-h-screen flex-col bg-[#f2f4ef]">
      {adminHeader}

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-12">
        <div className="rounded-2xl border border-[var(--border)] bg-white p-7 shadow-sm sm:p-8">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#edf4ee] text-[var(--green)]">
              <Lock className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-[var(--green)]">
                ADMIN ACCESS ONLY
              </p>
              <h1 className="text-lg font-semibold text-[var(--ink)]">
                {loadingStatus
                  ? '正在检查管理员状态…'
                  : status?.initialized
                  ? '管理员后台登录'
                  : '创建管理员账号（首次初始化）'}
              </h1>
            </div>
          </div>

          {loadingStatus ? (
            <p className="mt-5 text-xs text-[var(--muted)]">请稍候，正在校验服务端管理员配置…</p>
          ) : !status?.initialized ? (
            <form onSubmit={handleSetupSubmit} noValidate className="mt-5 space-y-4">
              <p className="rounded-xl border border-[#d6e2d5] bg-[#f5f9f4] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ink-soft)]">
                当前系统尚未创建管理员账号。请设置专属管理员账号与密码（至少 8 位），创建完成后将自动锁定初始化入口，仅管理员凭此账号登录可进入 Skill 后台。
              </p>

              <div>
                <label
                  htmlFor="admin-setup-username"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
                >
                  管理员账号名
                </label>
                <input
                  id="admin-setup-username"
                  type="text"
                  autoComplete="username"
                  autoFocus
                  required
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="例如：admin"
                  className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--ink)]"
                />
              </div>

              <div>
                <label
                  htmlFor="admin-setup-password"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
                >
                  设置管理员密码（至少 8 位）
                </label>
                <input
                  id="admin-setup-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="请输入 8 位以上强密码"
                  className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--ink)]"
                />
              </div>

              <div>
                <label
                  htmlFor="admin-setup-confirm"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
                >
                  确认管理员密码
                </label>
                <input
                  id="admin-setup-confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="再次输入管理员密码"
                  className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--ink)]"
                />
              </div>

              {errorMsg && (
                <p role="alert" className="text-xs font-medium text-[#b43c2e]">
                  {errorMsg}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full cursor-pointer rounded-xl bg-[var(--green)] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[var(--green-hover)] disabled:opacity-60"
              >
                {submitting ? '正在创建管理员账号…' : '创建管理员并进入 Skill 后台'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} noValidate className="mt-5 space-y-4">
              <p className="text-xs leading-relaxed text-[var(--muted)]">
                Skill 后台与前台创作空间已完全隔离。普通用户账号无法进入，请使用管理员凭据验证身份。
              </p>

              <div>
                <label
                  htmlFor="admin-login-username"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
                >
                  管理员账号
                </label>
                <input
                  id="admin-login-username"
                  type="text"
                  autoComplete="username"
                  autoFocus
                  required
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="输入管理员账号"
                  className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--ink)]"
                />
              </div>

              <div>
                <label
                  htmlFor="admin-login-password"
                  className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
                >
                  管理员密码
                </label>
                <input
                  id="admin-login-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="输入管理员密码"
                  className="w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--ink)]"
                />
              </div>

              {errorMsg && (
                <p role="alert" className="text-xs font-medium text-[#b43c2e]">
                  {errorMsg}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full cursor-pointer rounded-xl bg-[var(--green)] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[var(--green-hover)] disabled:opacity-60"
              >
                {submitting ? '正在验证身份…' : '登录管理后台'}
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
