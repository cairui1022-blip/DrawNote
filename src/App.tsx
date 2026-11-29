import { useEffect, useMemo, useState } from 'react';
import { AccountView, type AccountTab } from './components/AccountView';
import { AdminConsoleView } from './components/AdminConsoleView';
import { AlipayRechargeModal } from './components/AlipayRechargeModal';
import { LandingView } from './components/LandingView';
import { LoginView, type LoginSuccessPayload } from './components/LoginView';
import { PolicyView } from './components/PolicyView';
import { ToastBanner, type ToastMessage } from './components/ToastBanner';
import { MobileBottomNav, SiteFooter, TopBar, type AppRoute } from './components/TopBar';
import { WorkbenchView } from './components/WorkbenchView';
import { LAYOUTS, PURPOSES, STYLES } from './data/catalog';
import {
  applyUserTemplateToDraft,
  getLayoutsForKind,
  pickRecommendedStyleForKind,
} from './utils/promptEngine';
import type {
  AdminUser,
  AuthMethod,
  CreationDraft,
  GeneratedImageArtifact,
  ImageModelPublicConfig,
  PromptFormat,
  PromptHistoryRecord,
  PublicSystemSettings,
  PurposeKind,
  ServerUserQuota,
  StyleItem,
  UserSession,
  UserTemplate,
} from './types';

const DEFAULT_PUBLIC_SETTINGS: PublicSystemSettings = {
  siteName: '画语 DrawNote',
  defaultAuthTab: 'email',
  allowRegistration: true,
  allowGuestUsernameLogin: false,
  requireEmailVerification: false,
  emailDeliveryReady: false,
  defaultFreeCredits: 5,
  maxBatchCount: 4,
  announcementEnabled: false,
  announcementText: '',
  alipayMode: 'demo',
  alipayConfigured: false,
};

const STORAGE_PREFIX = 'handraw_v7_';

const DEFAULT_DRAFT: CreationDraft = {
  kind: 'social-card',
  topic: '',
  layoutId: 'SC-001',
  styleId: 'FA-001',
  primaryColorId: '',
  accentColorIds: [],
  ratio: '3:4',
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function buildAccountKey(authType: AuthMethod, identifier: string): string {
  return `${authType}:${identifier.trim().toLowerCase()}`;
}

function normalizeLegacySession(raw: Partial<UserSession> | null): UserSession | null {
  if (!raw) return null;
  // Drop legacy passwordless username sessions now that only email & phone password accounts are allowed
  if ((raw.authType as string) === 'username' || raw.accountKey?.startsWith('username:')) {
    return null;
  }
  if (
    raw.accountKey &&
    raw.displayName &&
    (raw.authType === 'email' || raw.authType === 'phone')
  ) {
    return raw as UserSession;
  }
  if (!raw.email) return null;
  return {
    accountKey: buildAccountKey('email', raw.email),
    authType: 'email',
    displayName: raw.displayName || raw.email,
    email: raw.email,
    creditsGift: raw.creditsGift ?? 5,
    creditsRedeem: raw.creditsRedeem ?? 0,
    creditsPaid: raw.creditsPaid ?? 0,
    creditsReserved: raw.creditsReserved ?? 0,
    creditsRefundFrozen: raw.creditsRefundFrozen ?? 0,
    joinedAt: raw.joinedAt ?? new Date().toLocaleString('zh-CN', { hour12: false }),
    waitlistSubscribed: Boolean(raw.waitlistSubscribed),
    redeemedCodes: raw.redeemedCodes ?? [],
    creditLogs: raw.creditLogs ?? [],
  };
}

function createNewSession(authType: AuthMethod, identifier: string): UserSession {
  const now = new Date().toLocaleString('zh-CN', { hour12: false });
  const cleanId = identifier.trim();
  const accountKey = buildAccountKey(authType, cleanId);
  return {
    accountKey,
    authType,
    displayName: cleanId,
    email: authType === 'email' ? cleanId : undefined,
    phone: authType === 'phone' ? cleanId : undefined,
    creditsGift: 5,
    creditsRedeem: 0,
    creditsPaid: 0,
    creditsReserved: 0,
    creditsRefundFrozen: 0,
    joinedAt: now,
    waitlistSubscribed: false,
    redeemedCodes: [],
    creditLogs: [
      {
        id: `log_welcome_${Date.now()}`,
        title: '新用户赠送',
        detail: authType === 'phone' ? '手机号首次注册建档' : '邮箱首次注册建档',
        delta: '可用 +5',
        createdAt: now,
      },
    ],
  };
}

export default function App() {
  const [allSkills, setAllSkills] = useState<StyleItem[]>(STYLES);
  const [availableImageModels, setAvailableImageModels] = useState<ImageModelPublicConfig[]>([]);
  const [publicSettings, setPublicSettings] = useState<PublicSystemSettings>(
    DEFAULT_PUBLIC_SETTINGS
  );

  // User Bearer token is kept strictly in React memory (never localStorage)
  const [userAuthToken, setUserAuthToken] = useState<string | null>(null);

  // Alipay recharge modal state
  const [rechargeModalOpen, setRechargeModalOpen] = useState(false);
  const [rechargePlanId, setRechargePlanId] = useState<string | undefined>(undefined);
  const [rechargeOrderNo, setRechargeOrderNo] = useState<string | null>(null);
  const [ordersRefreshKey, setOrdersRefreshKey] = useState(0);

  const [accountsMap, setAccountsMap] = useState<Record<string, UserSession>>(() =>
    loadJson<Record<string, UserSession>>('accounts', {})
  );

  const [session, setSession] = useState<UserSession | null>(() =>
    normalizeLegacySession(loadJson<Partial<UserSession> | null>('session', null))
  );

  // Admin session is held strictly in JS/React memory (never localStorage/sessionStorage)
  const [adminSession, setAdminSession] = useState<{
    token: string;
    user: AdminUser;
  } | null>(null);

  const [route, setRoute] = useState<AppRoute>(() => {
    const pathname = window.location.pathname.replace(/\/+$/, '');
    const params = new URLSearchParams(window.location.search);
    if (pathname === '/admin' || params.get('tab') === 'skills') {
      return 'admin';
    }
    if (params.get('autostart') === '1') {
      const existing = normalizeLegacySession(loadJson<Partial<UserSession> | null>('session', null));
      return existing ? 'workbench' : 'login';
    }
    return 'landing';
  });

  const [previousRoute, setPreviousRoute] = useState<AppRoute>('landing');
  const [accountTab, setAccountTab] = useState<AccountTab>('tasks');
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [pendingPreset, setPendingPreset] = useState<{
    styleId?: string;
    kind?: PurposeKind;
    layoutId?: string;
  } | null>(null);

  const [draft, setDraft] = useState<CreationDraft>(() =>
    loadJson<CreationDraft>('draft', DEFAULT_DRAFT)
  );
  const [history, setHistory] = useState<PromptHistoryRecord[]>(() => {
    const active = normalizeLegacySession(loadJson<Partial<UserSession> | null>('session', null));
    if (active) {
      const perAccount = loadJson<PromptHistoryRecord[] | null>(`history_${active.accountKey}`, null);
      if (perAccount) return perAccount;
    }
    return loadJson<PromptHistoryRecord[]>('history', []);
  });
  const [lastPrompt, setLastPrompt] = useState<{
    text: string;
    promptItems?: Array<{ label: string; text: string }>;
    format: PromptFormat;
    usedAi: boolean;
  } | null>(() => loadJson('lastPrompt', null));
  const [lastGeneratedImage, setLastGeneratedImage] = useState<GeneratedImageArtifact | null>(
    () => loadJson<GeneratedImageArtifact | null>('lastGeneratedImage', null)
  );

  const [favoriteStyleIds, setFavoriteStyleIds] = useState<string[]>(() =>
    loadJson<string[]>('favoriteStyles', [
      'FA-001',
      'FB-001',
      'GS-studio-ghibli',
      'GS-botanical-illustration',
    ])
  );
  const [templates, setTemplates] = useState<UserTemplate[]>(() => {
    const active = normalizeLegacySession(loadJson<Partial<UserSession> | null>('session', null));
    if (active) {
      const perAccount = loadJson<UserTemplate[] | null>(`templates_${active.accountKey}`, null);
      if (perAccount) return perAccount;
    }
    return loadJson<UserTemplate[]>('templates', []);
  });
  const [recentStyleIds, setRecentStyleIds] = useState<string[]>(() =>
    loadJson<string[]>('recentStyles', ['FA-001'])
  );

  // Sync live style Skills and active image models from backend store on mount
  useEffect(() => {
    let cancelled = false;
    fetch('/api/skills')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.skills) && data.skills.length > 0) {
          setAllSkills(data.skills);
        }
      })
      .catch(() => {
        // Fallback silently to bundled STYLES if offline
      });
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.availableImageModels)) {
          setAvailableImageModels(data.availableImageModels);
        }
        if (data.publicSettings) {
          setPublicSettings(data.publicSettings as PublicSystemSettings);
        }
      })
      .catch(() => {
        // Ignore health fetch failure
      });
    // Handle Alipay return URL query (?alipay_order=...)
    const params = new URLSearchParams(window.location.search);
    const returnedOrderNo = params.get('alipay_order');
    if (returnedOrderNo && /^DN[A-Z0-9_-]{8,40}$/i.test(returnedOrderNo)) {
      setRechargeOrderNo(returnedOrderNo);
      setRechargeModalOpen(true);
    }

    return () => {
      cancelled = true;
    };
  }, []);

  const applyServerQuotaToSession = (quota: ServerUserQuota) => {
    setSession((prev) => {
      if (!prev || prev.accountKey !== quota.accountKey) return prev;
      return {
        ...prev,
        creditsGift: quota.creditsGift,
        creditsRedeem: quota.creditsRedeem,
        creditsPaid: quota.creditsPaid,
        redeemedCodes: quota.redeemedCodes,
        creditLogs: quota.creditLogs,
      };
    });
  };

  // Sync authoritative 5-credit quota from server whenever active user changes
  useEffect(() => {
    const accountKey = session?.accountKey;
    if (!accountKey) return;
    let cancelled = false;
    const params = new URLSearchParams({
      accountKey,
      touch: 'login',
    });
    if (session?.displayName) {
      params.set('displayName', session.displayName);
    }
    fetch(`/api/quota?${params.toString()}`)
      .then(async (res) => {
        if (res.status === 403) {
          if (!cancelled) {
            setSession(null);
            setUserAuthToken(null);
            setRoute('login');
            showToast('该账号已被管理员停用，请切换其他账号登录。', 'info');
          }
          return null;
        }
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (!cancelled && data?.quota) {
          applyServerQuotaToSession(data.quota as ServerUserQuota);
        }
      })
      .catch(() => {
        // Ignore offline quota sync error
      });
    return () => {
      cancelled = true;
    };
  }, [session?.accountKey]);

  // Sync browser /admin URL path cleanly via History API (SPA navigation preserves in-memory admin session)
  useEffect(() => {
    const targetPath = route === 'admin' ? '/admin' : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ route }, '', targetPath);
    }
  }, [route]);

  useEffect(() => {
    const onPopState = () => {
      const pathname = window.location.pathname.replace(/\/+$/, '');
      if (pathname === '/admin') {
        setRoute('admin');
      } else {
        setRoute((prev) => (prev === 'admin' ? 'landing' : prev));
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enabledSkills = useMemo(() => {
    const active = allSkills.filter((s) => s.enabled);
    return active.length > 0 ? active : allSkills;
  }, [allSkills]);

  // Keep draft.styleId pointing to an enabled style if the locked one was disabled or deleted (allow '' for optional/auto)
  useEffect(() => {
    if (draft.styleId && !enabledSkills.some((s) => s.id === draft.styleId) && enabledSkills[0]) {
      setDraft((prev) => ({ ...prev, styleId: enabledSkills[0].id }));
    }
  }, [enabledSkills, draft.styleId]);

  useEffect(() => {
    saveJson('accounts', accountsMap);
  }, [accountsMap]);

  useEffect(() => {
    saveJson('session', session);
    if (session) {
      setAccountsMap((prev) => {
        if (prev[session.accountKey] === session) return prev;
        return { ...prev, [session.accountKey]: session };
      });
    }
  }, [session]);

  useEffect(() => {
    saveJson('draft', draft);
  }, [draft]);

  useEffect(() => {
    if (session) {
      saveJson(`history_${session.accountKey}`, history);
    }
    saveJson('history', history);
  }, [history, session]);

  useEffect(() => {
    saveJson('lastPrompt', lastPrompt);
  }, [lastPrompt]);

  useEffect(() => {
    saveJson('lastGeneratedImage', lastGeneratedImage);
  }, [lastGeneratedImage]);

  useEffect(() => {
    saveJson('favoriteStyles', favoriteStyleIds);
  }, [favoriteStyleIds]);

  useEffect(() => {
    if (session) {
      saveJson(`templates_${session.accountKey}`, templates);
    }
    saveJson('templates', templates);
  }, [templates, session]);

  useEffect(() => {
    saveJson('recentStyles', recentStyleIds);
  }, [recentStyleIds]);

  const showToast = (text: string, tone: 'success' | 'info' = 'success') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToast({ id, text, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 2800);
  };

  const handleToggleFavoriteStyle = (id: string) => {
    setFavoriteStyleIds((prev) => {
      const exists = prev.includes(id);
      const targetTitle = allSkills.find((s) => s.id === id)?.title;
      showToast(
        exists
          ? `已取消收藏${targetTitle ? `「${targetTitle}」` : ''}`
          : `已收藏画风${targetTitle ? `「${targetTitle}」` : ''}`,
        exists ? 'info' : 'success'
      );
      return exists ? prev.filter((item) => item !== id) : [id, ...prev];
    });
  };

  const applyPresetToDraft = (preset: {
    styleId?: string;
    kind?: PurposeKind;
    layoutId?: string;
  }) => {
    setDraft((prev) => {
      const targetStyle = preset.styleId
        ? enabledSkills.find((s) => s.id === preset.styleId)
        : undefined;
      const nextKind: PurposeKind =
        preset.kind ??
        (targetStyle && !targetStyle.recommendedKinds.includes(prev.kind)
          ? targetStyle.recommendedKinds[0] ?? prev.kind
          : prev.kind);
      const purpose = PURPOSES.find((p) => p.id === nextKind) ?? PURPOSES[0];
      const layouts = getLayoutsForKind(nextKind, LAYOUTS);
      const kindChanged = nextKind !== prev.kind;
      const nextStyleId =
        preset.styleId ?? pickRecommendedStyleForKind(nextKind, enabledSkills, prev.styleId).id;
      const explicitLayoutValid =
        preset.layoutId && layouts.some((l) => l.id === preset.layoutId)
          ? preset.layoutId
          : undefined;
      const validCurrentLayout = layouts.some((l) => l.id === prev.layoutId);
      return {
        ...prev,
        kind: nextKind,
        layoutId: !purpose.usesLayout
          ? ''
          : explicitLayoutValid ??
            (kindChanged || !validCurrentLayout ? layouts[0]?.id ?? '' : prev.layoutId),
        styleId: nextStyleId,
        ratio: kindChanged ? purpose.recommendedRatio : prev.ratio,
      };
    });
    if (preset.styleId) {
      setRecentStyleIds((prev) => [preset.styleId!, ...prev.filter((id) => id !== preset.styleId)].slice(0, 6));
    }
  };

  const handleNavigate = (
    next: AppRoute,
    options?: { anchor?: string; accountTab?: AccountTab }
  ) => {
    if (next === 'admin') {
      setPreviousRoute(route);
      setRoute('admin');
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      return;
    }
    if ((next === 'workbench' || next === 'account') && !session) {
      setPreviousRoute(route);
      setRoute('login');
      return;
    }
    setPreviousRoute(route);
    setRoute(next);
    if (options?.accountTab) {
      setAccountTab(options.accountTab === 'invites' ? 'orders' : options.accountTab);
    }
    if (options?.anchor) {
      window.setTimeout(() => {
        document.getElementById(options.anchor!)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  };

  const handleAdminLogout = () => {
    if (adminSession?.token) {
      fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminSession.token}` },
      }).catch(() => {
        // Ignore network errors on logout
      });
    }
    setAdminSession(null);
  };

  const handleStartCreation = (preset?: {
    styleId?: string;
    kind?: PurposeKind;
    layoutId?: string;
  }) => {
    if (preset) {
      applyPresetToDraft(preset);
    }
    if (session) {
      setRoute('workbench');
      if (preset?.layoutId) {
        const layTitle = LAYOUTS.find((l) => l.id === preset.layoutId)?.title;
        if (layTitle) {
          showToast(`已锁定版式「${layTitle}」进入创作工作台`);
        }
      }
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    } else {
      setPendingPreset(preset ?? null);
      setPreviousRoute('landing');
      setRoute('login');
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  };

  const handleLoginSuccess = ({
    authType,
    identifier,
    displayName,
    token,
    quota,
  }: LoginSuccessPayload) => {
    const accountKey = buildAccountKey(authType, identifier);
    const existingAccount = accountsMap[accountKey];
    const baseSession = existingAccount ?? createNewSession(authType, identifier);
    const nextSession: UserSession = {
      ...baseSession,
      authType,
      email: authType === 'email' ? identifier : baseSession.email,
      phone: authType === 'phone' ? identifier : baseSession.phone,
      displayName: displayName?.trim() || baseSession.displayName,
      ...(quota
        ? {
            creditsGift: quota.creditsGift,
            creditsRedeem: quota.creditsRedeem,
            creditsPaid: quota.creditsPaid,
            redeemedCodes: quota.redeemedCodes,
            creditLogs: quota.creditLogs,
          }
        : {}),
    };
    setUserAuthToken(token ?? null);
    setSession(nextSession);
    setAccountsMap((prev) => ({ ...prev, [accountKey]: nextSession }));
    const savedAccountHistory = loadJson<PromptHistoryRecord[]>(`history_${accountKey}`, []);
    setHistory(savedAccountHistory);
    const savedAccountTemplates = loadJson<UserTemplate[]>(`templates_${accountKey}`, []);
    setTemplates(savedAccountTemplates);
    setLastPrompt(null);
    setLastGeneratedImage(null);
    if (pendingPreset) {
      applyPresetToDraft(pendingPreset);
      setPendingPreset(null);
    }
    setRoute('workbench');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const handleOpenRecharge = (planId?: string) => {
    if (!session) {
      setRoute('login');
      showToast('请先使用邮箱或手机号登录账号后再充值积分', 'info');
      return;
    }
    setRechargePlanId(planId);
    setRechargeOrderNo(null);
    setRechargeModalOpen(true);
  };

  const handleSaveTemplate = (template: UserTemplate) => {
    setTemplates((prev) => {
      const idx = prev.findIndex((t) => t.id === template.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...template, pinned: prev[idx].pinned ?? template.pinned };
        return next;
      }
      return [template, ...prev].slice(0, 30);
    });
  };

  const handleRenameTemplate = (id: string, name: string) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    setTemplates((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, name: cleanName, updatedAt: new Date().toISOString() } : t
      )
    );
    showToast(`模板已重命名为「${cleanName}」`);
  };

  const handleDeleteTemplate = (id: string) => {
    setTemplates((prev) => prev.filter((t) => t.id !== id));
    showToast('已删除常用模板', 'info');
  };

  const handleTogglePinTemplate = (id: string) => {
    setTemplates((prev) =>
      prev.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t))
    );
  };

  const handleLogout = () => {
    if (userAuthToken) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userAuthToken}` },
      }).catch(() => {
        // Ignore network errors on logout
      });
    }
    setUserAuthToken(null);
    setSession(null);
    setLastPrompt(null);
    setLastGeneratedImage(null);
    setRoute('landing');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const handleGeneratedImageChanged = (next: GeneratedImageArtifact | null) => {
    setLastGeneratedImage(next);
    if (!next) return;
    setHistory((prev) =>
      prev.map((rec) =>
        rec.type === 'image' && rec.imageUrl === next.imageUrl
          ? {
              ...rec,
              images: next.images ?? rec.images,
              overlayConfig: next.overlayConfig,
              textMode: next.textMode,
              compiledPrompt: next.compiledPrompt ?? rec.compiledPrompt,
            }
          : rec
      )
    );
  };

  const handlePromptGenerated = (record: PromptHistoryRecord) => {
    setLastPrompt({
      text: record.promptText,
      promptItems: record.promptItems,
      format: record.format,
      usedAi: record.usedAi,
    });
    if (!record.id.startsWith('edit_')) {
      setHistory((prev) => [record, ...prev].slice(0, 50));
    }
  };

  const handleRedeemCode = async (rawCode: string): Promise<{ ok: boolean; message: string }> => {
    const code = rawCode.trim().toUpperCase();
    if (!code) {
      return { ok: false, message: '请输入有效的兑换码。' };
    }
    if (!session) return { ok: false, message: '请先登录账号。' };
    try {
      const res = await fetch('/api/quota/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountKey: session.accountKey,
          code,
        }),
      });
      const data = await res.json();
      if (data.quota) {
        applyServerQuotaToSession(data.quota as ServerUserQuota);
      }
      if (!res.ok || !data.ok) {
        return { ok: false, message: data.message || '兑换失败，请检查兑换码。' };
      }
      return { ok: true, message: data.message || '兑换成功，已增加 5 次可用生图额度。' };
    } catch {
      return { ok: false, message: '网络请求异常，请稍后重试。' };
    }
  };

  const presetNotice = pendingPreset?.styleId
    ? `登录后将自动为你预选画风「${
        allSkills.find((s) => s.id === pendingPreset.styleId)?.title ?? '精选画风'
      }」`
    : pendingPreset?.layoutId
    ? `登录后将自动锁定版式「${
        LAYOUTS.find((l) => l.id === pendingPreset.layoutId)?.title ?? pendingPreset.layoutId
      }」`
    : pendingPreset?.kind
    ? `登录后将直接进入「${
        PURPOSES.find((p) => p.id === pendingPreset.kind)?.label ?? '创作'
      }」场景`
    : undefined;

  // Separate Admin Portal shell: completely isolated from creator TopBar/Footer
  if (route === 'admin') {
    return (
      <AdminConsoleView
        adminToken={adminSession?.token ?? null}
        adminUser={adminSession?.user ?? null}
        skills={allSkills}
        onAdminAuthenticated={(token, user) => {
          setAdminSession({ token, user });
        }}
        onAdminLogout={handleAdminLogout}
        onSkillsUpdated={(next) => setAllSkills(next)}
        onAvailableImageModelsChanged={setAvailableImageModels}
        onPublicSettingsChanged={setPublicSettings}
        onBackToSite={() => {
          setRoute(session ? 'workbench' : 'landing');
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }}
        onTryInWorkbench={(styleId) => {
          applyPresetToDraft({ styleId });
          if (session) {
            setRoute('workbench');
          } else {
            setPendingPreset({ styleId });
            setRoute('login');
          }
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }}
      />
    );
  }

  const isAdmin = Boolean(adminSession);

  return (
    <div className="flex min-h-screen w-full min-w-0 flex-col overflow-x-clip bg-[var(--bg)] text-[var(--ink)]">
      {publicSettings.announcementEnabled && publicSettings.announcementText && (
        <div
          role="region"
          aria-label="站点公告"
          className="border-b border-[#d6e2d5] bg-[#162921] px-4 py-2 text-center text-xs font-medium text-[#e4f2ea]"
        >
          {publicSettings.announcementText}
        </div>
      )}
      <TopBar
        route={route}
        session={session}
        isAdmin={isAdmin}
        onNavigate={handleNavigate}
        onOpenRecharge={() => handleOpenRecharge()}
      />

      <main className="min-w-0 flex-1">
        {route === 'landing' && (
          <LandingView
            isLoggedIn={Boolean(session)}
            styles={enabledSkills}
            favoriteStyleIds={favoriteStyleIds}
            onToggleFavoriteStyle={handleToggleFavoriteStyle}
            onStartCreation={handleStartCreation}
          />
        )}

        {route === 'login' && (
          <LoginView
            publicSettings={publicSettings}
            presetNotice={presetNotice}
            onSuccess={handleLoginSuccess}
            onOpenPolicy={() => handleNavigate('policy')}
            onOpenAdmin={() => handleNavigate('admin')}
          />
        )}

        {route === 'workbench' && session && (
          <WorkbenchView
            session={session}
            styles={enabledSkills}
            availableImageModels={availableImageModels}
            onQuotaUpdated={applyServerQuotaToSession}
            draft={draft}
            onChangeDraft={setDraft}
            lastPrompt={lastPrompt}
            lastGeneratedImage={lastGeneratedImage}
            onGeneratedImageChanged={handleGeneratedImageChanged}
            onPromptGenerated={handlePromptGenerated}
            onSaveTemplate={handleSaveTemplate}
            favoriteStyleIds={favoriteStyleIds}
            recentStyleIds={recentStyleIds}
            onToggleFavoriteStyle={handleToggleFavoriteStyle}
            onRecordRecentStyle={(id) => {
              if (!id) return;
              setRecentStyleIds((prev) => [id, ...prev.filter((item) => item !== id)].slice(0, 6));
            }}
            onToggleWaitlist={() =>
              setSession((prev) =>
                prev ? { ...prev, waitlistSubscribed: !prev.waitlistSubscribed } : prev
              )
            }
            onOpenTasks={() => handleNavigate('account', { accountTab: 'tasks' })}
            onOpenRecharge={() => handleOpenRecharge()}
            onNotify={showToast}
            isAdmin={isAdmin}
            onOpenSkillAdmin={isAdmin ? () => handleNavigate('admin') : undefined}
          />
        )}

        {route === 'account' && session && (
          <AccountView
            session={session}
            userAuthToken={userAuthToken}
            onUserTokenRefreshed={setUserAuthToken}
            styles={allSkills}
            activeTab={accountTab}
            history={history}
            templates={templates}
            onChangeTab={setAccountTab}
            onReplayDraft={(replayedDraft, record) => {
              setDraft({ ...replayedDraft, accentColorIds: [...replayedDraft.accentColorIds] });
              setLastPrompt({
                text: record.promptText,
                promptItems: record.promptItems,
                format: record.format,
                usedAi: record.usedAi,
              });
              if (record.type === 'image' && record.imageUrl) {
                setLastGeneratedImage({
                  imageUrl: record.imageUrl,
                  images: record.images,
                  promptText: record.promptText,
                  compiledPrompt: record.compiledPrompt,
                  characterSheet: record.characterSheet,
                  usedVisualDirector: record.usedVisualDirector,
                  seed: record.seed,
                  modelLabel: record.modelLabel || '站内生图',
                  ratio: replayedDraft.ratio,
                  createdAt: record.createdAt,
                  textMode: record.textMode ?? 'no-text',
                  overlayConfig: record.overlayConfig,
                });
              }
              setRoute('workbench');
              window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
            }}
            onApplyTemplate={(tpl) => {
              const nextDraft = applyUserTemplateToDraft(draft, tpl);
              setDraft(nextDraft);
              setLastPrompt((prev) => (prev ? { ...prev, format: tpl.format } : null));
              if (nextDraft.styleId) {
                setRecentStyleIds((prev) =>
                  [nextDraft.styleId, ...prev.filter((item) => item !== nextDraft.styleId)].slice(0, 6)
                );
              }
              setRoute('workbench');
              showToast(`已套用常用模板「${tpl.name}」`);
              window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
            }}
            onRenameTemplate={handleRenameTemplate}
            onDeleteTemplate={handleDeleteTemplate}
            onTogglePinTemplate={handleTogglePinTemplate}
            onRedeemCode={handleRedeemCode}
            onOpenRecharge={(planId) => handleOpenRecharge(planId)}
            ordersRefreshKey={ordersRefreshKey}
            onReturnWorkbench={() => handleNavigate('workbench')}
            onLogout={handleLogout}
          />
        )}

        {route === 'policy' && (
          <PolicyView onBack={() => setRoute(previousRoute === 'policy' ? 'landing' : previousRoute)} />
        )}
      </main>

      <SiteFooter onNavigate={(next) => handleNavigate(next)} />
      <MobileBottomNav
        route={route}
        session={session}
        isAdmin={isAdmin}
        onNavigate={handleNavigate}
      />
      <AlipayRechargeModal
        open={rechargeModalOpen}
        session={session}
        userAuthToken={userAuthToken}
        initialPlanId={rechargePlanId}
        initialOrderNo={rechargeOrderNo}
        onClose={() => {
          setRechargeModalOpen(false);
          setRechargeOrderNo(null);
        }}
        onQuotaUpdated={(quota) => {
          applyServerQuotaToSession(quota);
        }}
        onOrderCompleted={(order) => {
          setOrdersRefreshKey((prev) => prev + 1);
          showToast(`支付宝支付成功，+${order.credits} 积分已到账`);
        }}
        onRequireLogin={() => {
          setRoute('login');
          window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        }}
      />
      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
