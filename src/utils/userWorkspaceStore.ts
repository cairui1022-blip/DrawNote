import fs from 'fs';
import path from 'path';
import type {
  CreationDraft,
  GeneratedImageItem,
  PromptHistoryRecord,
  PurposeKind,
  UserTemplate,
} from '../types';

export interface UserWorkspaceData {
  favoriteStyleIds: string[];
  recentStyleIds: string[];
  templates: UserTemplate[];
  history: PromptHistoryRecord[];
  updatedAt: string;
}

const VALID_KINDS = new Set<PurposeKind>([
  'social-card',
  'infographic',
  'comic',
  'ip-character',
  'ecommerce',
  'pure-image',
]);

const MAX_FAVORITES = 200;
const MAX_RECENT = 24;
const MAX_TEMPLATES = 40;
const MAX_HISTORY = 50;

function sanitizeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeDraft(raw: unknown): CreationDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kind = VALID_KINDS.has(obj.kind as PurposeKind)
    ? (obj.kind as PurposeKind)
    : 'social-card';
  return {
    kind,
    topic: sanitizeString(obj.topic, 500),
    characterAnchor: sanitizeString(obj.characterAnchor, 180) || undefined,
    customImageText: sanitizeString(obj.customImageText, 160) || undefined,
    layoutId: sanitizeString(obj.layoutId, 80),
    styleId: sanitizeString(obj.styleId, 80),
    primaryColorId: sanitizeString(obj.primaryColorId, 80),
    accentColorIds: Array.isArray(obj.accentColorIds)
      ? obj.accentColorIds
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 4)
      : [],
    ratio: sanitizeString(obj.ratio, 24) || '3:4',
    textMode:
      obj.textMode === 'no-text' || obj.textMode === 'ai-title' || obj.textMode === 'overlay'
        ? obj.textMode
        : undefined,
    batchCount:
      obj.batchCount === 'auto' ||
      obj.batchCount === 1 ||
      obj.batchCount === 2 ||
      obj.batchCount === 3 ||
      obj.batchCount === 4
        ? obj.batchCount
        : undefined,
  };
}

function sanitizeImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return undefined;
  // Only allow safe local asset/generated URLs or http(s) URLs (block javascript:/data: bloat)
  if (
    trimmed.startsWith('/api/generated-images/') ||
    trimmed.startsWith('/generated/') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  ) {
    return trimmed;
  }
  return undefined;
}

function sanitizeGeneratedImages(raw: unknown): GeneratedImageItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: GeneratedImageItem[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const imageUrl = sanitizeImageUrl(obj.imageUrl);
    if (!imageUrl) continue;
    const rawBindings = Array.isArray(obj.inImageTexts) ? obj.inImageTexts : [];
    const inImageTexts = rawBindings
      .slice(0, 6)
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => ({
        text: sanitizeString(x.text, 120),
        placement: sanitizeString(x.placement, 80) || '画面视觉焦点区',
        styleHint: sanitizeString(x.styleHint, 80) || undefined,
      }))
      .filter((x) => x.text.length > 0);
    result.push({
      imageUrl,
      compiledPrompt: sanitizeString(obj.compiledPrompt, 3500) || undefined,
      variationLabel: sanitizeString(obj.variationLabel, 60) || undefined,
      sceneBeat: sanitizeString(obj.sceneBeat, 800) || undefined,
      inImageTexts: inImageTexts.length > 0 ? inImageTexts : undefined,
    });
  }
  return result.length > 0 ? result : undefined;
}

export function sanitizeWorkspacePayload(raw: unknown): UserWorkspaceData {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const favoriteStyleIds = Array.isArray(obj.favoriteStyleIds)
    ? Array.from(
        new Set(
          obj.favoriteStyleIds
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim().slice(0, 80))
            .filter(Boolean)
        )
      ).slice(0, MAX_FAVORITES)
    : [];

  const recentStyleIds = Array.isArray(obj.recentStyleIds)
    ? Array.from(
        new Set(
          obj.recentStyleIds
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim().slice(0, 80))
            .filter(Boolean)
        )
      ).slice(0, MAX_RECENT)
    : [];

  const templates: UserTemplate[] = [];
  if (Array.isArray(obj.templates)) {
    for (const item of obj.templates.slice(0, MAX_TEMPLATES)) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const id = sanitizeString(t.id, 80);
      const name = sanitizeString(t.name, 60);
      const rawDraft =
        t.draft && typeof t.draft === 'object' ? (t.draft as Record<string, unknown>) : null;
      if (!id || !name || !rawDraft) continue;
      const kind = VALID_KINDS.has(rawDraft.kind as PurposeKind)
        ? (rawDraft.kind as PurposeKind)
        : 'social-card';
      templates.push({
        id,
        name,
        draft: {
          kind,
          layoutId: sanitizeString(rawDraft.layoutId, 80),
          styleId: sanitizeString(rawDraft.styleId, 80),
          primaryColorId: sanitizeString(rawDraft.primaryColorId, 80),
          accentColorIds: Array.isArray(rawDraft.accentColorIds)
            ? rawDraft.accentColorIds
                .filter((x): x is string => typeof x === 'string')
                .map((x) => x.trim().slice(0, 80))
                .filter(Boolean)
                .slice(0, 4)
            : [],
          ratio: sanitizeString(rawDraft.ratio, 24) || '3:4',
          batchCount:
            rawDraft.batchCount === 'auto' ||
            rawDraft.batchCount === 1 ||
            rawDraft.batchCount === 2 ||
            rawDraft.batchCount === 3 ||
            rawDraft.batchCount === 4
              ? rawDraft.batchCount
              : undefined,
          characterAnchor: sanitizeString(rawDraft.characterAnchor, 180) || undefined,
          topicPrefix: sanitizeString(rawDraft.topicPrefix, 240) || undefined,
        },
        format:
          t.format === 'en_mj' || t.format === 'safe_style' || t.format === 'cn_natural'
            ? t.format
            : 'cn_natural',
        pinned: Boolean(t.pinned),
        createdAt: sanitizeString(t.createdAt, 40) || new Date().toISOString(),
        updatedAt: sanitizeString(t.updatedAt, 40) || new Date().toISOString(),
      });
    }
  }

  const history: PromptHistoryRecord[] = [];
  if (Array.isArray(obj.history)) {
    for (const item of obj.history.slice(0, MAX_HISTORY)) {
      if (!item || typeof item !== 'object') continue;
      const h = item as Record<string, unknown>;
      const id = sanitizeString(h.id, 80);
      const draft = sanitizeDraft(h.draft);
      if (!id || !draft) continue;
      const type = h.type === 'image' ? 'image' : 'prompt';
      const promptText = sanitizeString(h.promptText, 4000);
      const promptItems = Array.isArray(h.promptItems)
        ? h.promptItems
            .slice(0, 6)
            .filter((p): p is { label: string; text: string } => Boolean(p && typeof p === 'object'))
            .map((p) => ({
              label: sanitizeString((p as Record<string, unknown>).label, 60) || '分镜',
              text: sanitizeString((p as Record<string, unknown>).text, 2000),
            }))
            .filter((p) => p.text.length > 0)
        : undefined;
      history.push({
        id,
        type,
        createdAt: sanitizeString(h.createdAt, 40) || new Date().toISOString(),
        draft,
        format:
          h.format === 'en_mj' || h.format === 'safe_style' || h.format === 'cn_natural'
            ? h.format
            : 'cn_natural',
        usedAi: Boolean(h.usedAi),
        promptText,
        promptItems: promptItems && promptItems.length > 0 ? promptItems : undefined,
        compiledPrompt: sanitizeString(h.compiledPrompt, 3500) || undefined,
        characterSheet: sanitizeString(h.characterSheet, 500) || undefined,
        usedVisualDirector: Boolean(h.usedVisualDirector) || undefined,
        seed: typeof h.seed === 'number' && Number.isFinite(h.seed) ? h.seed : undefined,
        imageUrl: sanitizeImageUrl(h.imageUrl),
        images: sanitizeGeneratedImages(h.images),
        modelLabel: sanitizeString(h.modelLabel, 80) || undefined,
        textMode:
          h.textMode === 'no-text' || h.textMode === 'ai-title' || h.textMode === 'overlay'
            ? h.textMode
            : undefined,
      });
    }
  }

  return {
    favoriteStyleIds,
    recentStyleIds,
    templates,
    history,
    updatedAt: new Date().toISOString(),
  };
}

export class UserWorkspaceStore {
  private readonly filePath: string;
  private cache: Record<string, UserWorkspaceData>;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.cache = this.loadFromDisk();
  }

  private loadFromDisk(): Record<string, UserWorkspaceData> {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
      if (!raw || typeof raw !== 'object') return {};
      return raw as Record<string, UserWorkspaceData>;
    } catch {
      return {};
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), 'utf-8');
  }

  getWorkspace(accountKey: string): UserWorkspaceData | null {
    const record = this.cache[accountKey];
    if (!record) return null;
    return {
      favoriteStyleIds: [...record.favoriteStyleIds],
      recentStyleIds: [...record.recentStyleIds],
      templates: record.templates.map((t) => ({ ...t })),
      history: record.history.map((h) => ({ ...h })),
      updatedAt: record.updatedAt,
    };
  }

  saveWorkspace(accountKey: string, payload: unknown): UserWorkspaceData {
    const clean = sanitizeWorkspacePayload(payload);
    this.cache[accountKey] = clean;
    this.saveToDisk();
    return this.getWorkspace(accountKey)!;
  }
}
