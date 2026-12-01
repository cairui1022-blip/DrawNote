import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Bell,
  BookmarkPlus,
  BookOpenText,
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  Palette,
  RefreshCw,
  ShoppingBag,
  Smile,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  ASPECT_RATIOS,
  COLOR_PALETTES,
  INSPIRATION_PRESETS,
  LAYOUTS,
  PURPOSES,
  STYLES,
} from '../data/catalog';
import {
  applyQuickRefinementToPrompt,
  buildStructuredPrompt,
  getLayoutsForKind,
  pickRecommendedStyleForKind,
  PROMPT_REFINEMENT_OPTIONS,
  summarizeDraftConditions,
  type PromptRefinementId,
} from '../utils/promptEngine';
import {
  buildMultiPromptSeries,
  GENERATION_COUNT_OPTIONS,
  getDefaultTextModeForKind,
  normalizeImageTextMode,
  resolveGenerationCount,
} from '../utils/imagePromptCompiler';
import { copyTextToClipboard } from '../utils/clipboard';
import { LayoutSchematic, StyleArtwork } from './CatalogArtwork';
import { ImageOverlayStudio } from './ImageOverlayStudio';
import { VisualPickerModal, type PickerSlot } from './VisualPickerModal';
import type {
  CreationDraft,
  GeneratedImageArtifact,
  GeneratedImageItem,
  GenerationCountOption,
  ImageModelPublicConfig,
  ImageTextMode,
  InspirationPreset,
  PromptFormat,
  PromptHistoryRecord,
  PurposeKind,
  ServerUserQuota,
  StyleItem,
  TypographyOverlayConfig,
  UserSession,
  UserTemplate,
} from '../types';

interface WorkbenchViewProps {
  session: UserSession | null;
  userAuthToken?: string | null;
  onRequireLogin?: (reason?: string) => void;
  styles: StyleItem[];
  availableImageModels: ImageModelPublicConfig[];
  maxBatchCount?: number;
  onQuotaUpdated: (quota: ServerUserQuota) => void;
  draft: CreationDraft;
  onChangeDraft: (next: CreationDraft) => void;
  lastPrompt: {
    text: string;
    promptItems?: Array<{ label: string; text: string }>;
    format: PromptFormat;
    usedAi: boolean;
  } | null;
  lastGeneratedImage?: GeneratedImageArtifact | null;
  onGeneratedImageChanged?: (next: GeneratedImageArtifact | null) => void;
  onPromptGenerated: (record: PromptHistoryRecord) => void;
  onSaveTemplate: (template: UserTemplate) => void;
  favoriteStyleIds: string[];
  recentStyleIds: string[];
  onToggleFavoriteStyle: (styleId: string) => void;
  onRecordRecentStyle: (styleId: string) => void;
  onToggleWaitlist: () => void;
  onOpenTasks: () => void;
  onOpenRecharge?: () => void;
  onNotify: (text: string, tone?: 'success' | 'info') => void;
  isAdmin: boolean;
  onOpenSkillAdmin?: () => void;
}

interface SessionVersion {
  id: string;
  label: string;
  text: string;
  promptItems?: Array<{ label: string; text: string }>;
  format: PromptFormat;
  usedAi: boolean;
}

const FORMAT_OPTIONS: Array<{ id: PromptFormat; label: string; hint: string }> = [
  { id: 'cn_natural', label: '中文通用', hint: '适配即梦 / 豆包 / GPT-4o' },
  { id: 'en_mj', label: 'Midjourney 英文', hint: '自动附带 --ar 画幅参数' },
  { id: 'safe_style', label: '去作者名安全版', hint: '纯视觉笔触描述，防审核拦截' },
];

const SCENE_ICONS: Record<PurposeKind, typeof LayoutTemplate> = {
  'social-card': LayoutTemplate,
  infographic: BarChart3,
  comic: BookOpenText,
  'ip-character': Smile,
  ecommerce: ShoppingBag,
  'pure-image': ImageIcon,
};

function getTinyRatioDims(ratio: string): { w: number; h: number } {
  const [rw, rh] = ratio.split(':').map(Number);
  if (!rw || !rh) return { w: 12, h: 16 };
  const max = 16;
  if (rw >= rh) {
    return { w: max, h: Math.max(8, Math.round((max * rh) / rw)) };
  }
  return { w: Math.max(8, Math.round((max * rw) / rh)), h: max };
}

export function WorkbenchView({
  session,
  userAuthToken,
  onRequireLogin,
  styles,
  availableImageModels,
  onQuotaUpdated,
  draft,
  onChangeDraft,
  lastPrompt,
  lastGeneratedImage = null,
  onGeneratedImageChanged,
  onPromptGenerated,
  onSaveTemplate,
  favoriteStyleIds,
  recentStyleIds,
  onToggleFavoriteStyle,
  onRecordRecentStyle,
  onToggleWaitlist,
  onOpenTasks,
  onOpenRecharge,
  onNotify,
  isAdmin,
  onOpenSkillAdmin,
  maxBatchCount = 4,
}: WorkbenchViewProps) {
  const [activeResultView, setActiveResultView] = useState<'image' | 'prompt'>(() =>
    lastGeneratedImage ? 'image' : 'prompt'
  );
  const [selectedModelId, setSelectedModelId] = useState<string>(
    () =>
      availableImageModels.find((m) => m.isDefault)?.id ??
      availableImageModels[0]?.id ??
      ''
  );
  const [generatedImage, setGeneratedImage] = useState<GeneratedImageArtifact | null>(
    lastGeneratedImage
  );
  const [format, setFormat] = useState<PromptFormat>(lastPrompt?.format ?? 'cn_natural');
  const [pickerSlot, setPickerSlot] = useState<PickerSlot | null>(null);
  const [generatingKind, setGeneratingKind] = useState<'image' | 'prompt' | null>(null);
  const isGenerating = generatingKind !== null;
  const [errorBanner, setErrorBanner] = useState<{ message: string } | null>(null);
  const [imageStageText, setImageStageText] = useState<string>('');
  const [imageJobProgress, setImageJobProgress] = useState<{
    jobId: string;
    stage: string;
    completedCount: number;
    totalCount: number;
  } | null>(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [regeneratingFrameIndex, setRegeneratingFrameIndex] = useState<number | null>(null);
  const isBusy = isGenerating || regeneratingFrameIndex !== null;
  const activeJobCancelledRef = useRef(false);
  const [copied, setCopied] = useState(false);
  const [activePromptItemIndex, setActivePromptItemIndex] = useState(0);
  const isInlinePromptEditRef = useRef(false);
  const nextVersionNumberRef = useRef(lastPrompt ? 2 : 1);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const [sessionVersions, setSessionVersions] = useState<SessionVersion[]>(() =>
    lastPrompt
      ? [
          {
            id: 'v_init',
            label: 'v1',
            text: lastPrompt.text,
            promptItems: lastPrompt.promptItems,
            format: lastPrompt.format,
            usedAi: lastPrompt.usedAi,
          },
        ]
      : []
  );
  const [activeVersionId, setActiveVersionId] = useState<string | null>(() =>
    lastPrompt ? 'v_init' : null
  );

  const [templateModal, setTemplateModal] = useState<{
    name: string;
    includeTopic: boolean;
    draftSnapshot: CreationDraft;
    formatSnapshot: PromptFormat;
  } | null>(null);

  useEffect(() => {
    if (!templateModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTemplateModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [templateModal]);

  const controlsPanelRef = useRef<HTMLFormElement>(null);
  const resultPanelRef = useRef<HTMLDivElement>(null);

  const activeStyles = styles.length > 0 ? styles : STYLES;
  const selectedPurpose = PURPOSES.find((p) => p.id === draft.kind) ?? PURPOSES[0];
  const compatibleLayouts = useMemo(() => getLayoutsForKind(draft.kind, LAYOUTS), [draft.kind]);

  const selectedLayout = draft.layoutId
    ? compatibleLayouts.find((l) => l.id === draft.layoutId) ?? null
    : null;
  const selectedStyle = draft.styleId
    ? activeStyles.find((s) => s.id === draft.styleId) ?? null
    : null;
  const selectedPrimaryColor = draft.primaryColorId
    ? COLOR_PALETTES.find((c) => c.id === draft.primaryColorId) ?? null
    : null;
  const selectedAccentColors = draft.accentColorIds
    .map((id) => COLOR_PALETTES.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const conditionSummary = useMemo(
    () => summarizeDraftConditions(draft, activeStyles, LAYOUTS),
    [draft, activeStyles]
  );

  const safeMaxBatchCount = Math.max(1, Math.min(4, Math.floor(maxBatchCount) || 4));
  const allowedCountOptions = useMemo(
    () =>
      GENERATION_COUNT_OPTIONS.filter(
        (opt) => opt.value === 'auto' || opt.value <= safeMaxBatchCount
      ),
    [safeMaxBatchCount]
  );

  const activeTextMode: ImageTextMode = normalizeImageTextMode(draft.textMode, draft.kind);
  const rawBatchCount: GenerationCountOption = draft.batchCount ?? 'auto';
  const activeBatchCount: GenerationCountOption =
    rawBatchCount !== 'auto' && rawBatchCount > safeMaxBatchCount
      ? (safeMaxBatchCount as GenerationCountOption)
      : rawBatchCount;
  const resolvedCount = Math.min(resolveGenerationCount(activeBatchCount), safeMaxBatchCount);

  useEffect(() => {
    setGeneratedImage(lastGeneratedImage);
    if (lastGeneratedImage) {
      setActiveResultView('image');
    }
  }, [lastGeneratedImage]);

  useEffect(() => {
    if (lastPrompt) {
      setFormat(lastPrompt.format);
      if (isInlinePromptEditRef.current) {
        isInlinePromptEditRef.current = false;
      } else {
        setActivePromptItemIndex(0);
      }
    }
  }, [lastPrompt]);

  useEffect(() => {
    if (availableImageModels.length === 0) {
      setSelectedModelId('');
      return;
    }
    setSelectedModelId((prev) => {
      if (prev && availableImageModels.some((m) => m.id === prev)) return prev;
      return (
        availableImageModels.find((m) => m.isDefault)?.id ??
        availableImageModels[0]?.id ??
        ''
      );
    });
  }, [availableImageModels]);

  const totalCredits = session
    ? session.creditsGift + session.creditsRedeem + session.creditsPaid
    : 0;
  const selectedImageModel =
    availableImageModels.find((m) => m.id === selectedModelId) ?? availableImageModels[0] ?? null;

  const appendSessionVersion = (entry: Omit<SessionVersion, 'id' | 'label'>) => {
    const nextNum = nextVersionNumberRef.current;
    nextVersionNumberRef.current += 1;
    const newVer: SessionVersion = {
      ...entry,
      id: `v_${Date.now()}_${nextNum}`,
      label: `v${nextNum}`,
    };
    setActiveVersionId(newVer.id);
    setSessionVersions((prev) => [...prev, newVer].slice(-6));
  };

  const handlePurposeChange = (kind: PurposeKind) => {
    const purpose = PURPOSES.find((p) => p.id === kind) ?? PURPOSES[0];
    const nextLayouts = getLayoutsForKind(kind, LAYOUTS);

    const nextLayoutId =
      purpose.usesLayout && draft.layoutId ? nextLayouts[0]?.id ?? '' : '';

    let nextStyleId = draft.styleId;
    let switchedStyleTitle: string | null = null;
    if (draft.styleId) {
      const matchedStyle = pickRecommendedStyleForKind(kind, activeStyles, draft.styleId);
      if (matchedStyle.id !== draft.styleId) {
        nextStyleId = matchedStyle.id;
        switchedStyleTitle = matchedStyle.title;
      }
    }

    onChangeDraft({
      ...draft,
      kind,
      layoutId: nextLayoutId,
      styleId: nextStyleId,
      ratio: purpose.recommendedRatio,
      textMode: getDefaultTextModeForKind(kind),
    });
    if (switchedStyleTitle) {
      onNotify(
        `已切换至「${purpose.label}」并自动匹配画风「${switchedStyleTitle}」`,
        'info'
      );
    }
    setErrorBanner(null);
  };

  const handleSmartPair = () => {
    const nextLayouts = getLayoutsForKind(draft.kind, LAYOUTS);
    const recommendedStyle = pickRecommendedStyleForKind(draft.kind, activeStyles);
    onChangeDraft({
      ...draft,
      layoutId: selectedPurpose.usesLayout ? nextLayouts[0]?.id ?? '' : '',
      styleId: recommendedStyle.id,
      ratio: selectedPurpose.recommendedRatio,
    });
    onRecordRecentStyle(recommendedStyle.id);
    onNotify(
      `已按「${selectedPurpose.label}」智能搭配${
        selectedPurpose.usesLayout && nextLayouts[0] ? `「${nextLayouts[0].title}」+ ` : ''
      }「${recommendedStyle.title}」`
    );
  };

  const handleApplyPreset = (preset: InspirationPreset) => {
    onChangeDraft({ ...preset.draft, batchCount: activeBatchCount });
    onRecordRecentStyle(preset.draft.styleId);
    setErrorBanner(null);
    onNotify(`已填入灵感案例「${preset.title}」`);
  };

  const handleOpenSaveCurrentTemplate = () => {
    if (!session) {
      onRequireLogin?.('登录后即可将当前参数组合保存为个人常用模板，并自动云端同步。');
      return;
    }
    const defaultName = `${selectedPurpose.label}${selectedStyle ? ` · ${selectedStyle.title}` : ' · 自由画风'}`;
    setTemplateModal({
      name: defaultName.slice(0, 24),
      includeTopic: false,
      draftSnapshot: { ...draft, accentColorIds: [...draft.accentColorIds] },
      formatSnapshot: format,
    });
  };

  const handleSubmitTemplateModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!templateModal) return;
    const cleanName = templateModal.name.trim();
    if (!cleanName) return;

    const now = new Date().toISOString();
    const snap = templateModal.draftSnapshot;
    const newTemplate: UserTemplate = {
      id: `tpl_${Date.now()}`,
      name: cleanName,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      format: templateModal.formatSnapshot,
      draft: {
        kind: snap.kind,
        layoutId: snap.kind === 'pure-image' ? '' : snap.layoutId,
        styleId: snap.styleId,
        primaryColorId: snap.primaryColorId,
        accentColorIds: [...snap.accentColorIds],
        ratio: snap.ratio,
        batchCount: snap.batchCount,
        characterAnchor: snap.characterAnchor?.trim() || undefined,
        topicPrefix:
          templateModal.includeTopic && snap.topic.trim()
            ? snap.topic.trim()
            : undefined,
      },
    };
    onSaveTemplate(newTemplate);
    onNotify(`已保存模板「${cleanName}」，可在「我的 → 常用模板」查看与复用`);
    setTemplateModal(null);
  };

  const runPromptGeneration = async (targetFormat: PromptFormat) => {
    if (isBusy) return;
    if (!draft.topic.trim()) {
      setErrorBanner({ message: '请先在左侧写下你想画的主题内容，或点击右侧灵感示例一键填充。' });
      return;
    }
    setGeneratingKind('prompt');
    setActiveResultView('prompt');
    setErrorBanner(null);
    setCopied(false);

    try {
      const response = await fetch('/api/prompts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(userAuthToken ? { Authorization: `Bearer ${userAuthToken}` } : {}),
        },
        body: JSON.stringify({
          draft,
          format: targetFormat,
          mode: 'structured',
          count: activeBatchCount,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorBanner({
          message: data.message || '提示词生成未完成，请重试。',
        });
        return;
      }

      const promptItems: Array<{ label: string; text: string }> | undefined = Array.isArray(
        data.promptItems
      )
        ? data.promptItems
        : undefined;

      const record: PromptHistoryRecord = {
        id: `pr_${Date.now()}`,
        type: 'prompt',
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        format: targetFormat,
        usedAi: false,
        promptText: data.prompt,
        promptItems,
        draft: { ...draft, batchCount: activeBatchCount, accentColorIds: [...draft.accentColorIds] },
      };
      onPromptGenerated(record);
      appendSessionVersion({
        text: data.prompt,
        promptItems,
        format: targetFormat,
        usedAi: false,
      });
      setActivePromptItemIndex(0);
      if (draft.styleId) {
        onRecordRecentStyle(draft.styleId);
      }
      if (resolvedCount > 1) {
        onNotify(`已生成 ${resolvedCount} 张连贯组图提示词`);
      }
      if (window.innerWidth < 1024) {
        resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch {
      const fallbackItems = buildMultiPromptSeries(draft, targetFormat, resolvedCount, activeStyles);
      const fallbackPrompt =
        fallbackItems.length > 1
          ? fallbackItems.map((item) => `【${item.label}】\n${item.text}`).join('\n\n---\n\n')
          : fallbackItems[0]?.text ?? buildStructuredPrompt(draft, targetFormat, activeStyles);
      const record: PromptHistoryRecord = {
        id: `pr_${Date.now()}`,
        type: 'prompt',
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        format: targetFormat,
        usedAi: false,
        promptText: fallbackPrompt,
        promptItems: fallbackItems,
        draft: { ...draft, batchCount: activeBatchCount, accentColorIds: [...draft.accentColorIds] },
      };
      onPromptGenerated(record);
      appendSessionVersion({
        text: fallbackPrompt,
        promptItems: fallbackItems,
        format: targetFormat,
        usedAi: false,
      });
      setActivePromptItemIndex(0);
    } finally {
      setGeneratingKind(null);
    }
  };

  const buildAuthHeaders = (includeJson = false): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (userAuthToken) {
      headers.Authorization = `Bearer ${userAuthToken}`;
    }
    return headers;
  };

  const handleCancelActiveJob = async () => {
    if (!imageJobProgress?.jobId || !session || cancellingJob) return;
    setCancellingJob(true);
    activeJobCancelledRef.current = true;
    setImageStageText('正在中止任务并退回未完成额度…');
    try {
      await fetch(`/api/images/jobs/${encodeURIComponent(imageJobProgress.jobId)}/cancel`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({}),
      });
    } catch {
      // Ignore network hiccup; poll loop will stop immediately via ref
    }
  };

  const refreshLatestQuota = async () => {
    try {
      const resp = await fetch('/api/quota', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: buildAuthHeaders(false),
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as { quota?: ServerUserQuota };
      if (data?.quota && isMountedRef.current) {
        onQuotaUpdated(data.quota);
      }
    } catch {
      // Best-effort quota sync
    }
  };

  const pollImageJobUntilDone = async (
    jobId: string,
    maxWaitMs: number,
    onTick?: (pollData: Record<string, unknown>) => void
  ): Promise<
    | { ok: true; data: Record<string, unknown> }
    | { ok: false; message: string; cancelled?: boolean; unauthorized?: boolean }
  > => {
    const pollDeadline = Date.now() + maxWaitMs;
    let consecutiveNetworkErrors = 0;
    let cancelGraceDeadline: number | null = null;

    while (Date.now() < pollDeadline) {
      const waitMs = activeJobCancelledRef.current || cancelGraceDeadline !== null ? 500 : 1500;
      await new Promise((resolve) => window.setTimeout(resolve, waitMs));
      if (!isMountedRef.current) {
        return { ok: false, message: '页面已切换', cancelled: true };
      }
      if (activeJobCancelledRef.current && cancelGraceDeadline === null) {
        cancelGraceDeadline = Date.now() + 12_000;
      }

      const pollController = new AbortController();
      const pollTimeoutId = window.setTimeout(() => pollController.abort(), 12_000);
      try {
        const pollResp = await fetch(`/api/images/jobs/${encodeURIComponent(jobId)}`, {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: buildAuthHeaders(false),
          signal: pollController.signal,
        });
        window.clearTimeout(pollTimeoutId);
        const pollRaw = await pollResp.text();
        let pollData: Record<string, unknown> = {};
        try {
          pollData = pollRaw ? (JSON.parse(pollRaw) as Record<string, unknown>) : {};
        } catch {
          pollData = {};
        }

        if (pollResp.status === 401) {
          return {
            ok: false,
            unauthorized: true,
            message: '登录状态已失效，请重新登录后查看或发起生图任务。',
          };
        }

        if (!pollResp.ok) {
          if (pollResp.status >= 500 && consecutiveNetworkErrors < 5) {
            consecutiveNetworkErrors += 1;
            continue;
          }
          if (activeJobCancelledRef.current) {
            await refreshLatestQuota();
            return {
              ok: false,
              cancelled: true,
              message: '生图任务已中止，未消耗额度已自动退回。',
            };
          }
          return {
            ok: false,
            message:
              (typeof pollData.message === 'string' && pollData.message) ||
              `生图状态查询异常（HTTP ${pollResp.status}），请稍后重试。`,
          };
        }

        consecutiveNetworkErrors = 0;
        if (pollData.quota) {
          onQuotaUpdated(pollData.quota as ServerUserQuota);
        }
        onTick?.(pollData);

        if (pollData.status === 'completed' && pollData.result && typeof pollData.result === 'object') {
          return { ok: true, data: pollData.result as Record<string, unknown> };
        }
        if (pollData.status === 'cancelled') {
          if (pollData.refunded === true) {
            return {
              ok: false,
              cancelled: true,
              message:
                (typeof pollData.error === 'string' && pollData.error) ||
                '生图任务已中止，未消耗额度已自动退回。',
            };
          }
          if (cancelGraceDeadline === null) {
            cancelGraceDeadline = Date.now() + 12_000;
          }
          if (Date.now() < cancelGraceDeadline) {
            continue;
          }
          await refreshLatestQuota();
          return {
            ok: false,
            cancelled: true,
            message:
              (typeof pollData.error === 'string' && pollData.error) ||
              '生图任务已中止，未消耗额度已自动退回。',
          };
        }
        if (pollData.status === 'failed') {
          return {
            ok: false,
            message:
              (typeof pollData.error === 'string' && pollData.error) ||
              '生图服务执行失败，已自动退回本次额度。',
          };
        }
        if (activeJobCancelledRef.current && cancelGraceDeadline !== null && Date.now() >= cancelGraceDeadline) {
          await refreshLatestQuota();
          return {
            ok: false,
            cancelled: true,
            message: '已请求中止当前生图任务，额度将在后台释放后自动退回。',
          };
        }
      } catch {
        window.clearTimeout(pollTimeoutId);
        consecutiveNetworkErrors += 1;
        if (consecutiveNetworkErrors >= 6) {
          if (activeJobCancelledRef.current) {
            await refreshLatestQuota();
            return {
              ok: false,
              cancelled: true,
              message: '已中止当前生图任务，额度已同步更新。',
            };
          }
          return {
            ok: false,
            message: '生图进度查询连续多次网络中断，请刷新页面后重试或先使用「生成提示词」。',
          };
        }
      }
    }

    if (activeJobCancelledRef.current) {
      await refreshLatestQuota();
      return {
        ok: false,
        cancelled: true,
        message: '生图任务已中止，未消耗额度已自动退回。',
      };
    }

    return {
      ok: false,
      message: '生图耗时较长暂未完成，请稍后减少生成张数重试或先使用「生成提示词」。',
    };
  };

  const runImageGeneration = async () => {
    if (isBusy) return;
    if (!session) {
      onRequireLogin?.('登录后即可使用站内 AI 直接生图（新账号自带初始生图积分），当前画案参数已为你保留。');
      return;
    }
    if (!draft.topic.trim()) {
      setErrorBanner({ message: '请先在左侧写下你想画的主题内容，或点击右侧灵感示例一键填充。' });
      return;
    }
    if (availableImageModels.length === 0) {
      setErrorBanner({
        message: '管理员尚未配置并启用服务端生图模型 Key，可先点击左侧「生成提示词」免费出稿。',
      });
      return;
    }
    if (totalCredits < resolvedCount) {
      setErrorBanner({
        message: `当前剩余 ${totalCredits} 次额度，不足以生成 ${resolvedCount} 张图片；请减少生成张数、前往账户页兑换补充，或免费使用「生成提示词」。`,
      });
      return;
    }

    activeJobCancelledRef.current = false;
    setCancellingJob(false);
    setGeneratingKind('image');
    setImageStageText('正在提交生图任务…');
    setImageJobProgress({
      jobId: '',
      stage: 'preparing',
      completedCount: 0,
      totalCount: resolvedCount,
    });
    setActiveResultView('image');
    setErrorBanner(null);
    setCopied(false);

    const submitController = new AbortController();
    const submitTimeoutId = window.setTimeout(() => submitController.abort(), 20_000);

    try {
      const submitResp = await fetch('/api/images/jobs', {
        method: 'POST',
        credentials: 'same-origin',
        headers: buildAuthHeaders(true),
        body: JSON.stringify({
          draft: { ...draft, textMode: activeTextMode, batchCount: activeBatchCount },
          modelId: selectedImageModel?.id,
          format,
          textMode: activeTextMode,
          count: activeBatchCount,
        }),
        signal: submitController.signal,
      });
      window.clearTimeout(submitTimeoutId);

      if (submitResp.status === 401) {
        onRequireLogin?.('登录状态已失效，请重新登录后继续生图，当前画案参数已为你保留。');
        return;
      }

      const submitRaw = await submitResp.text();
      let submitData: Record<string, unknown> = {};
      try {
        submitData = submitRaw ? (JSON.parse(submitRaw) as Record<string, unknown>) : {};
      } catch {
        submitData = {};
      }
      if (submitData.quota) {
        onQuotaUpdated(submitData.quota as ServerUserQuota);
      }
      if (!submitResp.ok || typeof submitData.jobId !== 'string') {
        setErrorBanner({
          message:
            (typeof submitData.message === 'string' && submitData.message) ||
            `生图任务提交失败（HTTP ${submitResp.status}），请检查后台生图模型配置或稍后重试。`,
        });
        return;
      }

      const jobId = submitData.jobId;
      if (typeof submitData.stageText === 'string' && submitData.stageText) {
        setImageStageText(submitData.stageText);
      }
      setImageJobProgress({
        jobId,
        stage: typeof submitData.stage === 'string' ? submitData.stage : 'preparing',
        completedCount: typeof submitData.completedCount === 'number' ? submitData.completedCount : 0,
        totalCount: typeof submitData.totalCount === 'number' ? submitData.totalCount : resolvedCount,
      });

      const pollOutcome = await pollImageJobUntilDone(
        jobId,
        resolvedCount > 1 ? 180_000 : 120_000,
        (pollData) => {
          if (typeof pollData.stageText === 'string' && pollData.stageText) {
            setImageStageText(pollData.stageText);
          }
          setImageJobProgress({
            jobId,
            stage: typeof pollData.stage === 'string' ? pollData.stage : 'generating',
            completedCount: typeof pollData.completedCount === 'number' ? pollData.completedCount : 0,
            totalCount: typeof pollData.totalCount === 'number' ? pollData.totalCount : resolvedCount,
          });
        }
      );

      if (!pollOutcome.ok) {
        if (pollOutcome.unauthorized) {
          onRequireLogin?.('登录状态已失效，请重新登录后继续生图，当前画案参数已为你保留。');
        } else if (pollOutcome.cancelled) {
          onNotify(pollOutcome.message, 'info');
        } else {
          setErrorBanner({ message: pollOutcome.message });
        }
        return;
      }

      const data = pollOutcome.data;
      if (data.quota) {
        onQuotaUpdated(data.quota as ServerUserQuota);
      }

      const createdAt = new Date().toLocaleString('zh-CN', { hour12: false });
      const resolvedTextMode: ImageTextMode =
        data.textMode === 'overlay' ||
        data.textMode === 'ai-title' ||
        data.textMode === 'no-text'
          ? data.textMode
          : activeTextMode;
      const overlayConfig = data.overlayConfig as TypographyOverlayConfig | undefined;
      const images = Array.isArray(data.images)
        ? (data.images as GeneratedImageItem[])
        : undefined;
      const promptItems = Array.isArray(data.promptItems)
        ? (data.promptItems as Array<{ label: string; text: string }>)
        : undefined;

      const imgPayload: GeneratedImageArtifact = {
        imageUrl: data.imageUrl as string,
        images,
        promptText: data.promptText as string,
        compiledPrompt:
          typeof data.compiledPrompt === 'string' ? data.compiledPrompt : undefined,
        characterSheet:
          typeof data.characterSheet === 'string' ? data.characterSheet : undefined,
        usedVisualDirector: Boolean(data.usedVisualDirector),
        seed: typeof data.seed === 'number' ? data.seed : undefined,
        modelLabel: (data.modelLabel as string) || selectedImageModel?.label || '站内生图',
        ratio: (data.ratio as string) || draft.ratio,
        createdAt,
        textMode: resolvedTextMode,
        overlayConfig,
      };
      setGeneratedImage(imgPayload);
      setActiveResultView('image');
      onGeneratedImageChanged?.(imgPayload);
      const record: PromptHistoryRecord = {
        id: `img_${Date.now()}`,
        type: 'image',
        createdAt,
        format,
        usedAi: true,
        promptText: imgPayload.promptText,
        promptItems,
        compiledPrompt: imgPayload.compiledPrompt,
        characterSheet: imgPayload.characterSheet,
        usedVisualDirector: imgPayload.usedVisualDirector,
        seed: imgPayload.seed,
        imageUrl: imgPayload.imageUrl,
        images: imgPayload.images,
        modelLabel: imgPayload.modelLabel,
        textMode: imgPayload.textMode,
        overlayConfig: imgPayload.overlayConfig,
        draft: {
          ...draft,
          textMode: resolvedTextMode,
          batchCount: activeBatchCount,
          accentColorIds: [...draft.accentColorIds],
        },
      };
      onPromptGenerated(record);
      appendSessionVersion({
        text: imgPayload.promptText,
        promptItems,
        format,
        usedAi: true,
      });
      if (draft.styleId) {
        onRecordRecentStyle(draft.styleId);
      }
      const producedCount = images?.length ?? 1;
      const nextTotalCredits = (data.quota as ServerUserQuota | undefined)?.totalCredits;
      onNotify(
        `已生成 ${producedCount} 张成片（${
          resolvedTextMode === 'no-text' ? '纯图无文字' : '文字已直接绘入图内'
        }${imgPayload.usedVisualDirector ? ' · AI 视觉导演已对齐' : ''}），剩余额度 ${
          nextTotalCredits ?? Math.max(0, totalCredits - producedCount)
        } 次`
      );
      if (window.innerWidth < 1024) {
        resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setErrorBanner({
          message: '生图任务提交超时，请检查网络连接或稍后重试。',
        });
      } else {
        const detail = err instanceof Error && err.message ? `（${err.message}）` : '';
        setErrorBanner({
          message: `生图请求连接失败${detail}，请刷新页面重试或先使用「生成提示词」。`,
        });
      }
    } finally {
      window.clearTimeout(submitTimeoutId);
      if (isMountedRef.current) {
        setGeneratingKind(null);
        setImageStageText('');
        setImageJobProgress(null);
        setCancellingJob(false);
      }
    }
  };

  const runSingleFrameRegeneration = async (frameIndex: number) => {
    if (!session) {
      onRequireLogin?.('登录后即可单张重绘成片。');
      return;
    }
    if (!generatedImage || regeneratingFrameIndex !== null || isGenerating) return;
    const currentItems =
      generatedImage.images && generatedImage.images.length > 0
        ? generatedImage.images
        : [
            {
              imageUrl: generatedImage.imageUrl,
              compiledPrompt: generatedImage.compiledPrompt,
              overlayConfig: generatedImage.overlayConfig,
              variationLabel: '第 1 张',
            },
          ];
    const targetItem = currentItems[frameIndex];
    if (!targetItem) return;

    if (totalCredits < 1) {
      setErrorBanner({ message: '当前可用积分不足（单张重绘需消耗 1 积分），请先充值或兑换。' });
      return;
    }

    setRegeneratingFrameIndex(frameIndex);
    setErrorBanner(null);
    activeJobCancelledRef.current = false;

    const submitController = new AbortController();
    const submitTimeoutId = window.setTimeout(() => submitController.abort(), 20_000);
    try {
      const submitResp = await fetch('/api/images/jobs', {
        method: 'POST',
        credentials: 'same-origin',
        headers: buildAuthHeaders(true),
        signal: submitController.signal,
        body: JSON.stringify({
          draft: {
            ...draft,
            ratio: generatedImage.ratio || draft.ratio,
            textMode: generatedImage.textMode ?? activeTextMode,
            batchCount: 1,
          },
          modelId: selectedImageModel?.id,
          format,
          textMode: generatedImage.textMode ?? activeTextMode,
          count: 1,
          singleFrameOverride: {
            compiledPrompt: targetItem.compiledPrompt,
            sceneBeat: targetItem.sceneBeat,
            variationLabel: targetItem.variationLabel || `第 ${frameIndex + 1} 张`,
            characterSheet: generatedImage.characterSheet,
            seed: generatedImage.seed,
            inImageTexts: targetItem.inImageTexts,
          },
        }),
      });
      window.clearTimeout(submitTimeoutId);
      if (submitResp.status === 401) {
        onRequireLogin?.('登录状态已失效，请重新登录后再单张重绘。');
        return;
      }
      const submitData = (await submitResp.json().catch(() => ({}))) as Record<string, unknown>;
      if (submitData.quota) {
        onQuotaUpdated(submitData.quota as ServerUserQuota);
      }
      if (!submitResp.ok || typeof submitData.jobId !== 'string') {
        setErrorBanner({
          message:
            (typeof submitData.message === 'string' && submitData.message) ||
            '单张重绘任务提交失败，请稍后重试。',
        });
        return;
      }

      const pollOutcome = await pollImageJobUntilDone(submitData.jobId, 120_000);
      if (!pollOutcome.ok) {
        if (pollOutcome.unauthorized) {
          onRequireLogin?.('登录状态已失效，请重新登录后再单张重绘。');
        } else {
          setErrorBanner({ message: pollOutcome.message });
        }
        return;
      }

      const data = pollOutcome.data;
      if (data.quota) {
        onQuotaUpdated(data.quota as ServerUserQuota);
      }
      const freshImages = Array.isArray(data.images)
        ? (data.images as GeneratedImageItem[])
        : [];
      const replacement = freshImages[0] ?? {
        imageUrl: data.imageUrl as string,
        compiledPrompt: targetItem.compiledPrompt,
        overlayConfig: (data.overlayConfig as TypographyOverlayConfig | undefined) ?? targetItem.overlayConfig,
        variationLabel: targetItem.variationLabel,
        sceneBeat: targetItem.sceneBeat,
        inImageTexts: targetItem.inImageTexts,
      };

      const nextImages = currentItems.map((item, idx) =>
        idx === frameIndex
          ? {
              ...replacement,
              variationLabel: targetItem.variationLabel || replacement.variationLabel,
              sceneBeat: targetItem.sceneBeat || replacement.sceneBeat,
            }
          : item
      );
      const updatedArtifact: GeneratedImageArtifact = {
        ...generatedImage,
        imageUrl: nextImages[0]?.imageUrl ?? generatedImage.imageUrl,
        images: nextImages,
      };
      setGeneratedImage(updatedArtifact);
      onGeneratedImageChanged?.(updatedArtifact);
      onNotify(
        `已重绘「${targetItem.variationLabel || `第 ${frameIndex + 1} 张`}」，其余分镜保持不变`
      );
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      setErrorBanner({
        message: isAbort
          ? '单张重绘任务提交超时，请检查网络后重试。'
          : '单张重绘网络异常，请稍后重试。',
      });
    } finally {
      window.clearTimeout(submitTimeoutId);
      if (isMountedRef.current) {
        setRegeneratingFrameIndex(null);
      }
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    if (session && availableImageModels.length > 0 && totalCredits >= resolvedCount) {
      runImageGeneration();
      return;
    }
    runPromptGeneration(format);
  };

  const activePromptItems = useMemo(() => {
    if (lastPrompt?.promptItems && lastPrompt.promptItems.length > 0) {
      return lastPrompt.promptItems;
    }
    if (lastPrompt?.text) {
      return [{ label: '第 1 张', text: lastPrompt.text }];
    }
    return [];
  }, [lastPrompt]);

  const safePromptItemIndex = Math.min(
    activePromptItemIndex,
    Math.max(0, activePromptItems.length - 1)
  );
  const currentDisplayedPromptText =
    activePromptItems.length > 1
      ? activePromptItems[safePromptItemIndex]?.text ?? lastPrompt?.text ?? ''
      : lastPrompt?.text ?? '';

  const handleQuickRefine = (refinementId: PromptRefinementId) => {
    if (!lastPrompt?.text) return;
    const option = PROMPT_REFINEMENT_OPTIONS.find((item) => item.id === refinementId);
    const hasSeries = activePromptItems.length > 1;
    let nextItems: Array<{ label: string; text: string }> | undefined;
    let nextFullText: string;

    if (hasSeries) {
      nextItems = activePromptItems.map((item) => ({
        ...item,
        text: applyQuickRefinementToPrompt(item.text, refinementId, format),
      }));
      nextFullText = nextItems.map((item) => `【${item.label}】\n${item.text}`).join('\n\n---\n\n');
    } else {
      nextFullText = applyQuickRefinementToPrompt(lastPrompt.text, refinementId, format);
    }

    if (nextFullText === lastPrompt.text) {
      onNotify(`当前提示词已包含「${option?.label ?? '该微调'}」要求`, 'info');
      return;
    }
    const record: PromptHistoryRecord = {
      id: `pr_refine_${Date.now()}`,
      type: 'prompt',
      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      format,
      usedAi: lastPrompt.usedAi,
      promptText: nextFullText,
      promptItems: nextItems,
      draft: { ...draft, accentColorIds: [...draft.accentColorIds] },
    };
    onPromptGenerated(record);
    appendSessionVersion({
      text: nextFullText,
      promptItems: nextItems,
      format,
      usedAi: lastPrompt.usedAi,
    });
    setCopied(false);
    onNotify(`已按「${option?.label ?? '微调'}」生成新版本`);
  };

  const handleSelectSessionVersion = (ver: SessionVersion) => {
    setActiveVersionId(ver.id);
    setFormat(ver.format);
    setActivePromptItemIndex(0);
    onPromptGenerated({
      id: `edit_ver_${Date.now()}`,
      type: 'prompt',
      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      format: ver.format,
      usedAi: ver.usedAi,
      promptText: ver.text,
      promptItems: ver.promptItems,
      draft: { ...draft, accentColorIds: [...draft.accentColorIds] },
    });
    setCopied(false);
  };

  const handleSwitchResultFormat = (nextFormat: PromptFormat) => {
    setFormat(nextFormat);
    if (!draft.topic.trim() || !lastPrompt) return;
    const nextCount = activePromptItems.length > 1 ? activePromptItems.length : resolvedCount;
    const nextItems = buildMultiPromptSeries(draft, nextFormat, nextCount, activeStyles);
    const nextText =
      nextItems.length > 1
        ? nextItems.map((item) => `【${item.label}】\n${item.text}`).join('\n\n---\n\n')
        : nextItems[0]?.text ?? buildStructuredPrompt(draft, nextFormat, activeStyles);
    const record: PromptHistoryRecord = {
      id: `edit_format_${Date.now()}`,
      type: 'prompt',
      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      format: nextFormat,
      usedAi: false,
      promptText: nextText,
      promptItems: nextItems,
      draft: { ...draft, accentColorIds: [...draft.accentColorIds] },
    };
    onPromptGenerated(record);
    setCopied(false);
  };

  const handleCopyPrompt = async (copyAll = false) => {
    const textToCopy = copyAll ? lastPrompt?.text : currentDisplayedPromptText;
    if (!textToCopy) return;
    const ok = await copyTextToClipboard(textToCopy);
    if (ok) {
      setCopied(true);
      onNotify(
        copyAll && activePromptItems.length > 1
          ? `已复制全部 ${activePromptItems.length} 张提示词`
          : '提示词已复制到剪贴板'
      );
      window.setTimeout(() => setCopied(false), 2200);
    } else {
      setErrorBanner({ message: '自动复制受限，请直接全选右侧文本框内容复制。' });
    }
  };

  const handleExportTxt = () => {
    if (!lastPrompt?.text) return;
    const blob = new Blob([lastPrompt.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `drawnote-prompt-${format}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('已导出 TXT 提示词文件');
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1400px] overflow-x-clip lg:border-x lg:border-[var(--border)]">
      {/* Edge-to-Edge Split Print Studio Layout */}
      <div className="grid min-w-0 items-stretch lg:grid-cols-12">
        {/* Left Editor Rail: Crisp White Print Control Desk */}
        <form
          ref={controlsPanelRef}
          onSubmit={handleFormSubmit}
          className="flex min-w-0 flex-col border-b border-[var(--border)] bg-[var(--paper)] lg:sticky lg:top-16 lg:col-span-5 lg:h-[calc(100dvh-64px)] lg:border-b-0 lg:border-r"
        >
          {/* Fixed Editor Header */}
          <div className="shrink-0 border-b border-[var(--border)] px-4 py-3 sm:px-5 md:px-6">
            <div className="flex items-center justify-between gap-2">
              <h1 className="font-editorial text-lg font-bold text-[var(--ink)]">
                创作画案
              </h1>
              <div className="flex shrink-0 items-center gap-3">
                <span className="font-tabular hidden text-[11px] text-[var(--muted)] sm:inline">
                  ATELIER
                </span>
                <button
                  type="button"
                  onClick={() =>
                    resultPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  }
                  className="shrink-0 cursor-pointer whitespace-nowrap text-xs font-medium text-[var(--seal)] hover:underline underline-offset-4 lg:hidden"
                >
                  {lastPrompt || generatedImage ? '查看结果 ↓' : '灵感案例 ↓'}
                </button>
              </div>
            </div>
          </div>

          {/* Scrollable Form Fields */}
          <div className="subtle-scroll min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5 md:px-6">
            {/* 1. Topic Textarea */}
            <div className="min-w-0">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label
                  htmlFor="topic-input"
                  className="text-[13px] font-semibold text-[var(--ink)] sm:text-xs"
                >
                  想画什么？
                </label>
                <span className="font-tabular shrink-0 text-xs text-[var(--muted)] sm:text-[11px]">
                  {draft.topic.length} 字
                  <span className="hidden sm:inline"> · ⌘/Ctrl + Enter</span>
                </span>
              </div>
              <textarea
                id="topic-input"
                rows={3}
                value={draft.topic}
                onChange={(e) => {
                  onChangeDraft({ ...draft, topic: e.target.value });
                  if (errorBanner) setErrorBanner(null);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isBusy) {
                    e.preventDefault();
                    if (availableImageModels.length > 0 && totalCredits >= resolvedCount) {
                      runImageGeneration();
                    } else {
                      runPromptGeneration(format);
                    }
                  }
                }}
                placeholder="描述主体、动作、场景与氛围，例：窗边读书的少女与橘猫…"
                className="w-full resize-y rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base leading-relaxed text-[var(--ink)] placeholder:text-[#9b9991] sm:text-sm"
              />
            </div>

            {/* 3. 6-Scene Selector Grid */}
            <div className="min-w-0">
              <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="shrink-0 text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                  用途场景
                </span>
                <span className="min-w-0 truncate text-xs text-[var(--muted)] sm:text-[11px]">
                  {selectedPurpose.shortDesc}
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="选择用途场景"
                className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-1.5"
              >
                {PURPOSES.map((p) => {
                  const Icon = SCENE_ICONS[p.id];
                  const active = draft.kind === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handlePurposeChange(p.id)}
                      className={`flex min-h-[48px] min-w-0 cursor-pointer items-center gap-2 rounded-[4px] border px-3 py-2 text-left transition-colors sm:min-h-0 sm:px-2.5 ${
                        active
                          ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--seal)]'
                          : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold leading-snug sm:text-xs">
                          {p.label}
                        </span>
                        <span className="font-tabular block text-xs opacity-80 sm:text-[11px]">
                          {p.recommendedRatio}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Optional Visual Feel Pickers */}
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-baseline gap-1.5">
                  <span className="text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                    画面感觉
                  </span>
                  <span className="text-xs text-[var(--muted)] sm:text-[11px]">可选</span>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleSmartPair}
                    className="inline-flex min-h-[32px] cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--seal)] hover:underline underline-offset-2 sm:min-h-0 sm:text-[11px]"
                  >
                    <Wand2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" aria-hidden="true" />
                    <span>智能搭配</span>
                  </button>
                  {isAdmin && onOpenSkillAdmin && (
                    <button
                      type="button"
                      onClick={onOpenSkillAdmin}
                      className="cursor-pointer text-xs font-medium text-[var(--muted)] hover:text-[var(--seal)] hover:underline underline-offset-2 sm:text-[11px]"
                    >
                      管理 Skill ↗
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {/* Layout Slot */}
                {selectedPurpose.usesLayout &&
                  (selectedLayout ? (
                    <div className="flex min-w-0 items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-2 transition-colors hover:border-[var(--ink)] sm:gap-2">
                      <button
                        type="button"
                        onClick={() => setPickerSlot('layout')}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left sm:gap-3"
                      >
                        <LayoutSchematic
                          layout={selectedLayout}
                          className="h-10 w-10 shrink-0 rounded-[2px] p-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                            版式 · {selectedLayout.id}
                          </span>
                          <span className="block truncate text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                            {selectedLayout.title}
                          </span>
                        </div>
                        <span className="shrink-0 text-xs font-medium text-[var(--seal)]">更换</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeDraft({ ...draft, layoutId: '' })}
                        title="清空版式，改为自由构图"
                        aria-label="清空版式，改为自由构图"
                        className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[3px] text-[var(--muted)] transition-colors hover:bg-[var(--light)] hover:text-[var(--ink)] sm:h-7 sm:w-7"
                      >
                        <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPickerSlot('layout')}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[4px] border border-dashed border-[#cfc9bc] bg-[var(--bg)] p-2 text-left transition-colors hover:border-[var(--ink)] hover:bg-[var(--paper)] sm:gap-3"
                    >
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-dashed border-[#d6d0c3] bg-[var(--paper)] text-[var(--muted)]">
                        <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                          版式
                        </span>
                        <span className="block truncate text-[13px] font-medium text-[var(--ink-soft)] sm:text-xs">
                          自由构图
                        </span>
                      </div>
                      <span className="shrink-0 text-xs font-medium text-[var(--seal)]">指定</span>
                    </button>
                  ))}

                {/* Style Slot */}
                {selectedStyle ? (
                  <div className="flex min-w-0 items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-2 transition-colors hover:border-[var(--ink)] sm:gap-2">
                    <button
                      type="button"
                      onClick={() => setPickerSlot('style')}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left sm:gap-3"
                    >
                      <StyleArtwork
                        style={selectedStyle}
                        className="h-10 w-10 shrink-0 rounded-[2px]"
                      />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                          画风 · {selectedStyle.id}
                        </span>
                        <span className="block truncate text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                          {selectedStyle.title}
                        </span>
                      </div>
                      <span className="shrink-0 text-xs font-medium text-[var(--seal)]">更换</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeDraft({ ...draft, styleId: '' })}
                      title="清空画风，改为自由发挥"
                      aria-label="清空画风，改为自由发挥"
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[3px] text-[var(--muted)] transition-colors hover:bg-[var(--light)] hover:text-[var(--ink)] sm:h-7 sm:w-7"
                    >
                      <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPickerSlot('style')}
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[4px] border border-dashed border-[#cfc9bc] bg-[var(--bg)] p-2 text-left transition-colors hover:border-[var(--ink)] hover:bg-[var(--paper)] sm:gap-3"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-dashed border-[#d6d0c3] bg-[var(--paper)] text-[var(--muted)]">
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                        画风
                      </span>
                      <span className="block truncate text-[13px] font-medium text-[var(--ink-soft)] sm:text-xs">
                        自由发挥
                      </span>
                    </div>
                    <span className="shrink-0 text-xs font-medium text-[var(--seal)]">指定</span>
                  </button>
                )}

                {/* Unified Color Slot */}
                {selectedPrimaryColor || selectedAccentColors.length > 0 ? (
                  <div className="flex min-w-0 items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-2 transition-colors hover:border-[var(--ink)] sm:gap-2">
                    <button
                      type="button"
                      onClick={() => setPickerSlot('color')}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left sm:gap-3"
                    >
                      <div
                        className="flex h-10 w-10 shrink-0 flex-col overflow-hidden rounded-[2px] border border-black/10"
                        aria-hidden="true"
                      >
                        <span
                          className="w-full flex-1"
                          style={{ backgroundColor: selectedPrimaryColor?.hex ?? '#F4F1EA' }}
                        />
                        <div className="flex h-2.5 w-full">
                          {selectedAccentColors.length > 0 ? (
                            selectedAccentColors.map((ac) => (
                              <span
                                key={ac.id}
                                className="flex-1"
                                style={{ backgroundColor: ac.hex }}
                              />
                            ))
                          ) : (
                            <span
                              className="flex-1"
                              style={{
                                backgroundColor: selectedPrimaryColor?.secondaryHex ?? '#E5E0D5',
                              }}
                            />
                          )}
                        </div>
                      </div>

                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                          配色
                        </span>
                        <span className="block truncate text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                          {selectedPrimaryColor ? selectedPrimaryColor.name : '跟随画风原色'}
                          {selectedAccentColors.length > 0
                            ? ` + ${selectedAccentColors.map((c) => c.name).join(' / ')}`
                            : ''}
                        </span>
                      </div>
                      <span className="shrink-0 text-xs font-medium text-[var(--seal)]">搭配</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeDraft({ ...draft, primaryColorId: '', accentColorIds: [] })
                      }
                      title="清空主色与点缀色，跟随画风原色"
                      aria-label="清空主色与点缀色，跟随画风原色"
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[3px] text-[var(--muted)] transition-colors hover:bg-[var(--light)] hover:text-[var(--ink)] sm:h-7 sm:w-7"
                    >
                      <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPickerSlot('color')}
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[4px] border border-dashed border-[#cfc9bc] bg-[var(--bg)] p-2 text-left transition-colors hover:border-[var(--ink)] hover:bg-[var(--paper)] sm:gap-3"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-dashed border-[#d6d0c3] bg-[var(--paper)] text-[var(--muted)]">
                      <Palette className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-xs text-[var(--muted)] sm:text-[11px]">
                        配色
                      </span>
                      <span className="block truncate text-[13px] font-medium text-[var(--ink-soft)] sm:text-xs">
                        跟随画风原色
                      </span>
                    </div>
                    <span className="shrink-0 text-xs font-medium text-[var(--seal)]">搭配</span>
                  </button>
                )}
              </div>
            </div>

            {/* 5. Aspect Ratio Picker + Batch Generation Count + Compact Model Selector */}
            <div className="min-w-0 space-y-3.5">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                    画幅比例
                  </span>
                  <span className="min-w-0 truncate text-xs text-[var(--muted)] sm:text-[11px]">
                    {ASPECT_RATIOS.find((r) => r.value === draft.ratio)?.label ?? draft.ratio}
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-label="选择画幅比例"
                  className="grid grid-cols-4 gap-1.5 sm:grid-cols-7"
                >
                  {ASPECT_RATIOS.map((r) => {
                    const active = draft.ratio === r.value;
                    const box = getTinyRatioDims(r.value);
                    return (
                      <button
                        key={r.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={`画幅 ${r.label}`}
                        onClick={() => onChangeDraft({ ...draft, ratio: r.value })}
                        className={`flex min-h-[48px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-[4px] border py-1.5 transition-colors sm:min-h-0 ${
                          active
                            ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--seal)]'
                            : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                        }`}
                      >
                        <span
                          className="flex h-5 items-center justify-center"
                          aria-hidden="true"
                        >
                          <span
                            className={`border ${
                              active
                                ? 'border-[var(--seal)] bg-[var(--seal)]/15'
                                : 'border-[#9b9991] bg-[var(--bg)]'
                            }`}
                            style={{ width: `${box.w}px`, height: `${box.h}px` }}
                          />
                        </span>
                        <span className="font-tabular text-xs font-semibold leading-none sm:text-[11px]">
                          {r.value}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Generation Count Selector (默认 / 1张 / 2张 / 3张 / 4张) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[13px] font-semibold text-[var(--ink)] sm:text-xs">
                    生成张数
                  </span>
                  <span className="min-w-0 truncate text-xs text-[var(--muted)] sm:text-[11px]">
                    {GENERATION_COUNT_OPTIONS.find((opt) => opt.value === activeBatchCount)?.hint ??
                      '自动按当前场景输出 1 张'}
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-label="选择生成张数"
                  className={`grid gap-1.5 ${
                    allowedCountOptions.length <= 2
                      ? 'grid-cols-2'
                      : allowedCountOptions.length === 3
                      ? 'grid-cols-3'
                      : allowedCountOptions.length === 4
                      ? 'grid-cols-4'
                      : 'grid-cols-5'
                  }`}
                >
                  {allowedCountOptions.map((opt) => {
                    const active = activeBatchCount === opt.value;
                    return (
                      <button
                        key={String(opt.value)}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => onChangeDraft({ ...draft, batchCount: opt.value })}
                        className={`font-tabular min-h-[38px] cursor-pointer whitespace-nowrap rounded-[4px] border px-2 py-1.5 text-xs font-semibold transition-colors sm:min-h-0 ${
                          active
                            ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--seal)]'
                            : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Compact Server Image Model Selector */}
              {availableImageModels.length > 0 ? (
                <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="workbench-image-model"
                      className="text-xs font-semibold text-[var(--ink)]"
                    >
                      生图模型
                    </label>
                    {session ? (
                      <div className="flex items-center gap-2">
                        <span className="font-tabular text-[11px] font-semibold text-[var(--seal)]">
                          剩余 {totalCredits} 积分
                        </span>
                        {onOpenRecharge && (
                          <button
                            type="button"
                            onClick={onOpenRecharge}
                            className="cursor-pointer whitespace-nowrap text-[11px] font-semibold text-[#1677FF] hover:underline underline-offset-2"
                          >
                            支付宝充值 ↗
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onRequireLogin?.('登录后即可获赠新用户初始积分并使用站内生图。')}
                        className="cursor-pointer whitespace-nowrap text-[11px] font-semibold text-[var(--seal)] hover:underline underline-offset-2"
                      >
                        登录领初始积分 ↗
                      </button>
                    )}
                  </div>
                  <select
                    id="workbench-image-model"
                    value={selectedImageModel?.id ?? ''}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    className="mt-1.5 w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)]"
                  >
                    {availableImageModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}（{m.modelName}）
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-dashed border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-xs">
                  <span className="text-[var(--ink-soft)]">
                    {session ? (
                      <>
                        生图模型待配置（剩 <strong className="font-tabular">{totalCredits}</strong> 积分）
                      </>
                    ) : (
                      '免登录可自由生成结构化提示词'
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    {session && onOpenRecharge && (
                      <button
                        type="button"
                        onClick={onOpenRecharge}
                        className="cursor-pointer whitespace-nowrap font-semibold text-[#1677FF] hover:underline underline-offset-2"
                      >
                        支付宝充值
                      </button>
                    )}
                    {isAdmin && onOpenSkillAdmin ? (
                      <button
                        type="button"
                        onClick={onOpenSkillAdmin}
                        className="cursor-pointer whitespace-nowrap font-semibold text-[var(--seal)] hover:underline underline-offset-2"
                      >
                        去配置 Key ↗
                      </button>
                    ) : session ? (
                      <button
                        type="button"
                        onClick={onToggleWaitlist}
                        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap font-medium text-[var(--ink)] hover:text-[var(--seal)]"
                      >
                        {session.waitlistSubscribed ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--seal)]" aria-hidden="true" />
                            <span>已订阅上线提醒</span>
                          </>
                        ) : (
                          <>
                            <Bell className="h-3 w-3" aria-hidden="true" />
                            <span>订阅生图提醒</span>
                          </>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onRequireLogin?.('登录后自动同步收藏画风、常用模板与创作记录。')}
                        className="cursor-pointer whitespace-nowrap font-semibold text-[var(--seal)] hover:underline underline-offset-2"
                      >
                        登录 / 注册 ↗
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Sticky Footer Action Bar: Side-by-Side 生成提示词 & 生成图片 */}
          <div className="min-w-0 shrink-0 border-t border-[var(--border)] bg-[var(--bg)] px-4 py-3.5 sm:px-5 md:px-6">
            {errorBanner && (
              <div
                role="alert"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--seal)]/30 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--seal)]"
              >
                <p className="min-w-0 flex-1">{errorBanner.message}</p>
                {session && onOpenRecharge && (errorBanner.message.includes('额度') || errorBanner.message.includes('积分')) && (
                  <button
                    type="button"
                    onClick={onOpenRecharge}
                    className="shrink-0 cursor-pointer rounded-[3px] bg-[#1677FF] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#0e62db]"
                  >
                    立即充值积分
                  </button>
                )}
              </div>
            )}

            <p
              title={conditionSummary}
              className="mb-2 truncate text-xs font-medium text-[var(--ink-soft)] sm:text-[11px]"
            >
              当前条件：{conditionSummary} · {activeBatchCount === 'auto' ? '默认 1 张' : `${resolvedCount} 张`}
            </p>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => runPromptGeneration(format)}
                disabled={isBusy}
                className="flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--ink)] bg-[var(--paper)] px-3 py-2.5 text-xs font-semibold text-[var(--ink)] transition-colors hover:bg-[var(--ink)] hover:text-[#fbf9f4] disabled:cursor-not-allowed disabled:opacity-55 sm:text-[13px]"
              >
                {generatingKind === 'prompt' ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>正在出稿…</span>
                  </>
                ) : (
                  <>
                    <span>生成提示词{resolvedCount > 1 ? ` (${resolvedCount}张)` : ''}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={runImageGeneration}
                disabled={
                  isBusy ||
                  availableImageModels.length === 0 ||
                  (Boolean(session) && totalCredits < resolvedCount)
                }
                className="flex cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--seal)] px-3 py-2.5 text-xs font-semibold text-white transition-colors hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-55 sm:text-[13px]"
              >
                {generatingKind === 'image' ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>绘制中…</span>
                  </>
                ) : availableImageModels.length === 0 ? (
                  <span>生成图片（待配置）</span>
                ) : !session ? (
                  <>
                    <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>登录后生图</span>
                  </>
                ) : totalCredits < resolvedCount ? (
                  <span>额度不足（剩 {totalCredits} 次）</span>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      生成图片{resolvedCount > 1 ? ` ${resolvedCount}张` : ''} · 耗{resolvedCount}次
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>

        {/* Right Output Canvas: Washi Grid Editorial Drafting Table */}
        <section
          ref={resultPanelRef}
          aria-label="创作结果"
          className="atelier-grid min-w-0 scroll-mt-16 flex flex-col p-4 sm:p-7 lg:col-span-7 lg:min-h-[calc(100dvh-64px)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] pb-3.5 sm:pb-4">
            <div className="min-w-0">
              <h2 className="font-editorial text-base font-bold text-[var(--ink)]">
                {activeResultView === 'image' && generatedImage
                  ? '生图成片'
                  : lastPrompt
                  ? '提示词稿'
                  : '作品预览'}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
                {activeResultView === 'image' && generatedImage
                  ? `${generatedImage.modelLabel} · ${generatedImage.ratio} · ${generatedImage.createdAt}`
                  : lastPrompt
                  ? conditionSummary
                  : '在左侧输入主题后点击底部按钮创作'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              {generatedImage && lastPrompt && (
                <div
                  role="tablist"
                  aria-label="切换查看成片或提示词"
                  className="inline-flex rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-0.5"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeResultView === 'image'}
                    onClick={() => setActiveResultView('image')}
                    className={`cursor-pointer whitespace-nowrap rounded-[3px] px-2.5 py-1 text-xs font-semibold transition-colors ${
                      activeResultView === 'image'
                        ? 'bg-[var(--ink)] text-[#fbf9f4]'
                        : 'text-[var(--ink-soft)] hover:text-[var(--ink)]'
                    }`}
                  >
                    生图成片
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeResultView === 'prompt'}
                    onClick={() => setActiveResultView('prompt')}
                    className={`cursor-pointer whitespace-nowrap rounded-[3px] px-2.5 py-1 text-xs font-semibold transition-colors ${
                      activeResultView === 'prompt'
                        ? 'bg-[var(--ink)] text-[#fbf9f4]'
                        : 'text-[var(--ink-soft)] hover:text-[var(--ink)]'
                    }`}
                  >
                    提示词稿
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() =>
                  controlsPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
                className="cursor-pointer whitespace-nowrap text-xs font-medium text-[var(--seal)] hover:underline underline-offset-4 lg:hidden"
              >
                ↑ 调整参数
              </button>
              <button
                type="button"
                onClick={onOpenTasks}
                className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-xs font-medium text-[var(--ink)] hover:text-[var(--seal)] hover:underline underline-offset-4"
              >
                <span>全部任务记录</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {isGenerating ? (
            <div
              aria-label={generatingKind === 'image' ? '正在生成图片' : '正在生成提示词'}
              className="mt-4 flex flex-1 flex-col justify-between rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-5"
            >
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-[var(--seal)]">
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                    <span>
                      {generatingKind === 'image'
                        ? imageStageText ||
                          `正在调用「${selectedImageModel?.label ?? '生图模型'}」绘制${
                            resolvedCount > 1 ? ` ${resolvedCount} 张组图` : '作品'
                          }…`
                        : `正在为你融合场景构图、画风笔触与光影细节${
                            resolvedCount > 1 ? `（共 ${resolvedCount} 张）` : ''
                          }…`}
                    </span>
                  </div>
                  {generatingKind === 'image' && imageJobProgress?.jobId && (
                    <button
                      type="button"
                      onClick={handleCancelActiveJob}
                      disabled={cancellingJob}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-soft)] transition-colors hover:border-[var(--seal)] hover:text-[var(--seal)] disabled:opacity-50"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                      <span>{cancellingJob ? '正在中止…' : '中止任务'}</span>
                    </button>
                  )}
                </div>

                {generatingKind === 'image' ? (
                  (() => {
                    const total = Math.max(1, imageJobProgress?.totalCount ?? resolvedCount);
                    const completed = imageJobProgress?.completedCount ?? 0;
                    const stage = imageJobProgress?.stage ?? 'preparing';
                    const percent =
                      stage === 'preparing'
                        ? 12
                        : stage === 'director'
                        ? 28
                        : stage === 'downloading'
                        ? Math.min(96, 40 + Math.round((completed / total) * 56))
                        : Math.min(90, 42 + Math.round((completed / total) * 45));
                    const steps = [
                      { id: 'director', label: '1. 导演拆镜' },
                      { id: 'generating', label: `2. 绘制成片 (${completed}/${total})` },
                      { id: 'downloading', label: '3. 存图输出' },
                    ];
                    const activeStepIdx =
                      stage === 'preparing' || stage === 'director'
                        ? 0
                        : stage === 'generating'
                        ? 1
                        : 2;
                    return (
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
                              {steps.map((st, idx) => (
                                <span
                                  key={st.id}
                                  className={
                                    idx === activeStepIdx
                                      ? 'font-semibold text-[var(--seal)]'
                                      : idx < activeStepIdx
                                      ? 'text-[var(--ink)]'
                                      : 'text-[var(--muted)]'
                                  }
                                >
                                  {st.label}
                                </span>
                              ))}
                            </div>
                            <span className="font-tabular font-semibold text-[var(--ink)]">
                              {percent}%
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#e6e0d4]">
                            <div
                              className="h-full rounded-full bg-[var(--seal)] transition-all duration-500 ease-out"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                        </div>

                        <div className="animate-paper-breathe flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 rounded-[4px] border border-[var(--border)] bg-[#ebe6dc] px-4 text-center text-xs text-[var(--muted)]">
                          <span>{imageStageText || '正在融合当前画风 Skill 与版式留白绘制中…'}</span>
                          {total > 1 && (
                            <span className="font-tabular text-[11px] text-[var(--ink-soft)]">
                              已完成 {completed} / {total} 张
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <>
                    <div className="space-y-2.5 pt-2">
                      <div className="animate-paper-breathe h-3.5 w-4/5 rounded-[2px] bg-[#ebe6dc]" />
                      <div className="animate-paper-breathe h-3.5 w-full rounded-[2px] bg-[#ebe6dc]" />
                      <div className="animate-paper-breathe h-3.5 w-11/12 rounded-[2px] bg-[#ebe6dc]" />
                    </div>
                    <div className="space-y-2.5 pt-2">
                      <div className="animate-paper-breathe h-3.5 w-3/4 rounded-[2px] bg-[#ebe6dc]" />
                      <div className="animate-paper-breathe h-3.5 w-full rounded-[2px] bg-[#ebe6dc]" />
                      <div className="animate-paper-breathe h-3.5 w-2/3 rounded-[2px] bg-[#ebe6dc]" />
                    </div>
                  </>
                )}
              </div>
              <p className="pt-4 text-xs text-[var(--muted)] sm:text-[11px]">
                {generatingKind === 'image'
                  ? '完成后将自动保存成片至「任务记录」，中止或异常将自动退回额度'
                  : '完成后将自动写入本轮版本对比记录'}
              </p>
            </div>
          ) : activeResultView === 'image' && generatedImage ? (
            <div className="mt-4">
              <ImageOverlayStudio
                artifact={generatedImage}
                topic={draft.topic}
                onRegenerate={runImageGeneration}
                onRegenerateSingleFrame={runSingleFrameRegeneration}
                regeneratingFrameIndex={regeneratingFrameIndex}
                regenerating={generatingKind === 'image'}
              />
            </div>
          ) : !lastPrompt ? (
            <div className="flex flex-1 flex-col justify-center py-6 sm:py-8">
              <div className="mx-auto max-w-lg text-center">
                <h3 className="font-editorial text-xl font-bold text-[var(--ink)]">
                  精选灵感案例
                </h3>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  点击一键填入画案，可直接生成提示词或出图
                </p>
              </div>

              <div className="mt-6 grid gap-3.5 sm:grid-cols-3">
                {INSPIRATION_PRESETS.map((preset) => (
                  <div
                    key={preset.id}
                    className="group flex flex-col justify-between rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-4 text-left transition-colors hover:border-[var(--ink)]"
                  >
                    <button
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className="flex-1 cursor-pointer text-left"
                    >
                      <span className="font-tabular text-xs font-semibold text-[var(--seal)] sm:text-[11px]">
                        {preset.purposeLabel}
                      </span>
                      <h4 className="mt-1.5 font-editorial text-sm font-bold text-[var(--ink)]">
                        {preset.title}
                      </h4>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                        {preset.subtitle}
                      </p>
                    </button>

                    <div className="mt-4 flex items-center justify-end border-t border-[var(--border)] pt-3">
                      <button
                        type="button"
                        onClick={() => handleApplyPreset(preset)}
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 text-xs font-semibold text-[var(--ink)] hover:text-[var(--seal)] hover:underline underline-offset-2 sm:min-h-0"
                      >
                        <span>一键填入</span>
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-1 flex-col">
              {/* Format Switcher + Session Version Tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="目标工具提示词格式"
                  className="inline-flex flex-wrap gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-0.5"
                >
                  {FORMAT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={format === opt.id}
                      onClick={() => handleSwitchResultFormat(opt.id)}
                      className={`cursor-pointer whitespace-nowrap rounded-[3px] px-3 py-1.5 text-xs font-semibold transition-colors ${
                        format === opt.id
                          ? 'bg-[var(--ink)] text-[#fbf9f4]'
                          : 'text-[var(--ink-soft)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {sessionVersions.length > 0 && (
                  <div
                    role="tablist"
                    aria-label="本轮提示词版本对比"
                    className="inline-flex items-center gap-1"
                  >
                    <span className="mr-1 text-xs text-[var(--muted)] sm:text-[11px]">本轮版本</span>
                    {sessionVersions.map((ver) => {
                      const active = ver.id === activeVersionId;
                      return (
                        <button
                          key={ver.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => handleSelectSessionVersion(ver)}
                          className={`font-tabular cursor-pointer rounded-[3px] px-2.5 py-1.5 text-xs font-semibold transition-colors sm:px-2 sm:py-1 sm:text-[11px] ${
                            active
                              ? 'bg-[var(--seal)] text-white'
                              : 'border border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                          }`}
                        >
                          {ver.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Multi-Prompt Series Frame Selector */}
              {activePromptItems.length > 1 && (
                <div
                  role="tablist"
                  aria-label="组图提示词分张切换"
                  className="mt-3 flex flex-wrap items-center gap-1.5"
                >
                  {activePromptItems.map((item, idx) => {
                    const active = idx === safePromptItemIndex;
                    return (
                      <button
                        key={`${item.label}-${idx}`}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActivePromptItemIndex(idx)}
                        className={`cursor-pointer whitespace-nowrap rounded-[3px] border px-2.5 py-1 text-xs font-semibold transition-colors ${
                          active
                            ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--seal)]'
                            : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Quick Visual Refinement Strip */}
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--muted)] sm:text-[11px]">
                  快捷微调：
                </span>
                {PROMPT_REFINEMENT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleQuickRefine(opt.id)}
                    className="min-h-[34px] cursor-pointer whitespace-nowrap rounded-[3px] border border-[var(--border)] bg-[var(--paper)] px-2.5 py-1 text-xs font-medium text-[var(--ink-soft)] transition-colors hover:border-[var(--seal)] hover:bg-[var(--accent-soft)] hover:text-[var(--seal)] sm:min-h-0 sm:text-[11px]"
                  >
                    + {opt.label}
                  </button>
                ))}
              </div>

              <label htmlFor="prompt-output" className="sr-only">
                生成的提示词
              </label>
              <textarea
                id="prompt-output"
                value={currentDisplayedPromptText}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  isInlinePromptEditRef.current = true;
                  if (activePromptItems.length > 1) {
                    const nextItems = activePromptItems.map((item, idx) =>
                      idx === safePromptItemIndex ? { ...item, text: nextVal } : item
                    );
                    const combined = nextItems
                      .map((item) => `【${item.label}】\n${item.text}`)
                      .join('\n\n---\n\n');
                    onPromptGenerated({
                      id: `edit_${Date.now()}`,
                      type: 'prompt',
                      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
                      format,
                      usedAi: lastPrompt.usedAi,
                      promptText: combined,
                      promptItems: nextItems,
                      draft,
                    });
                  } else {
                    onPromptGenerated({
                      id: `edit_${Date.now()}`,
                      type: 'prompt',
                      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
                      format,
                      usedAi: lastPrompt.usedAi,
                      promptText: nextVal,
                      draft,
                    });
                  }
                }}
                rows={11}
                className="subtle-scroll mt-3 w-full flex-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-4 text-base leading-7 text-[var(--ink)] sm:text-sm"
              />

              {/* Grouped Bottom Action Bar */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
                  <span>{FORMAT_OPTIONS.find((o) => o.id === format)?.hint}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {activePromptItems.length > 1
                      ? `共 ${activePromptItems.length} 张 · 消耗 0 次`
                      : '消耗 0 次'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleOpenSaveCurrentTemplate}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--seal)]/40 bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--seal)] hover:border-[var(--seal)]"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>保存模板</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => runPromptGeneration(format)}
                    disabled={isBusy}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${generatingKind === 'prompt' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>重新生成</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportTxt}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>导出 TXT</span>
                  </button>
                  {activePromptItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleCopyPrompt(true)}
                      className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>复制全部 {activePromptItems.length} 张</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleCopyPrompt(false)}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] transition-colors hover:bg-[var(--seal)]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>已复制提示词</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {activePromptItems.length > 1
                            ? `复制第 ${safePromptItemIndex + 1} 张`
                            : '复制提示词'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Unified Visual Picker Modal */}
      <VisualPickerModal
        slot={pickerSlot}
        kind={draft.kind}
        styles={activeStyles}
        selectedId={
          pickerSlot === 'layout'
            ? draft.layoutId
            : pickerSlot === 'style'
            ? draft.styleId
            : draft.primaryColorId
        }
        selectedAccentIds={draft.accentColorIds}
        favoriteStyleIds={favoriteStyleIds}
        recentStyleIds={recentStyleIds}
        onToggleFavoriteStyle={onToggleFavoriteStyle}
        onSelect={(slot, id) => {
          if (slot === 'layout') {
            onChangeDraft({ ...draft, layoutId: id });
          } else if (slot === 'style') {
            onChangeDraft({ ...draft, styleId: id });
            if (id) onRecordRecentStyle(id);
          } else if (slot === 'color') {
            onChangeDraft({ ...draft, primaryColorId: id });
          }
        }}
        onApplyColorHarmony={(primaryId, accentIds) => {
          onChangeDraft({
            ...draft,
            primaryColorId: primaryId,
            accentColorIds: accentIds,
          });
          onNotify(
            primaryId || accentIds.length > 0
              ? '已更新色彩配方搭配'
              : '已设为跟随画风原色'
          );
        }}
        onClose={() => setPickerSlot(null)}
      />

      {/* Save / Rename Personal Template Modal */}
      {templateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="template-modal-heading"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#171716]/55 p-4 backdrop-blur-xs"
          onClick={() => setTemplateModal(null)}
        >
          <form
            onSubmit={handleSubmitTemplateModal}
            onClick={(e) => e.stopPropagation()}
            className="animate-modal-in w-full max-w-md rounded-[6px] border border-[var(--border)] bg-[var(--paper)] p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                id="template-modal-heading"
                className="font-editorial text-base font-bold text-[var(--ink)]"
              >
                保存为我的常用模板
              </h2>
              <button
                type="button"
                onClick={() => setTemplateModal(null)}
                aria-label="关闭模板弹窗"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-[4px] border border-[var(--border)] text-[var(--ink)] hover:border-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4">
              <label
                htmlFor="template-name-input"
                className="mb-1.5 block text-xs font-semibold text-[var(--ink)]"
              >
                模板名称
              </label>
              <input
                id="template-name-input"
                type="text"
                autoFocus
                required
                maxLength={36}
                value={templateModal.name}
                onChange={(e) =>
                  setTemplateModal({ ...templateModal, name: e.target.value })
                }
                placeholder="例如：小红书治愈日签、技术信息图常用"
                className="w-full rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3.5 py-2.5 text-base text-[var(--ink)] sm:text-sm"
              />
            </div>

            <div className="mt-4 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] p-3">
              <p className="text-xs font-semibold text-[var(--muted)] sm:text-[11px]">将保存以下创作条件</p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ink)]">
                {summarizeDraftConditions(templateModal.draftSnapshot, activeStyles, LAYOUTS)}
              </p>
              <p className="mt-1 text-xs text-[var(--muted)] sm:text-[11px]">
                输出格式：{FORMAT_OPTIONS.find((f) => f.id === templateModal.formatSnapshot)?.label}
              </p>
            </div>

            {templateModal.draftSnapshot.topic.trim().length > 0 && (
              <label className="mt-3.5 flex cursor-pointer items-start gap-2 text-xs text-[var(--ink-soft)]">
                <input
                  type="checkbox"
                  checked={templateModal.includeTopic}
                  onChange={(e) =>
                    setTemplateModal({ ...templateModal, includeTopic: e.target.checked })
                  }
                  className="mt-0.5 rounded-[2px] border-[var(--border)] accent-[var(--seal)]"
                />
                <span>同时保存当前文案作为默认开头（仅在输入框为空时自动填充）</span>
              </label>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setTemplateModal(null)}
                className="cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!templateModal.name.trim()}
                className="cursor-pointer rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] hover:bg-[var(--seal)] disabled:opacity-50"
              >
                保存模板
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
