import { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { GeneratedImageArtifact, GeneratedImageItem } from '../types';
import { downloadImagesAsZip } from '../utils/zipExport';
import { downloadSingleImage } from '../utils/clipboard';

interface ImageOverlayStudioProps {
  artifact: GeneratedImageArtifact;
  topic?: string;
  onRegenerate: () => void;
  onRegenerateSingleFrame?: (frameIndex: number) => void;
  regeneratingFrameIndex?: number | null;
  regenerating?: boolean;
}

export function ImageOverlayStudio({
  artifact,
  topic,
  onRegenerate,
  onRegenerateSingleFrame,
  regeneratingFrameIndex = null,
  regenerating = false,
}: ImageOverlayStudioProps) {
  const items: GeneratedImageItem[] =
    artifact.images && artifact.images.length > 0
      ? artifact.images
      : [
          {
            imageUrl: artifact.imageUrl,
            compiledPrompt: artifact.compiledPrompt,
            overlayConfig: artifact.overlayConfig,
            variationLabel: '第 1 张',
          },
        ];

  const [activeIndex, setActiveIndex] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipFeedback, setZipFeedback] = useState<string | null>(null);

  // Reset to frame 1 when a brand-new batch is created (single-frame regen preserves createdAt)
  useEffect(() => {
    setActiveIndex(0);
    setDetailsOpen(false);
  }, [artifact.createdAt]);

  const safeIndex = Math.min(activeIndex, items.length - 1);
  const currentItem = items[safeIndex] ?? items[0];
  const isRegeneratingThisFrame = regeneratingFrameIndex === safeIndex;
  const isAnyBusy = regenerating || regeneratingFrameIndex !== null;

  const handleDownloadCurrent = async () => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    setDownloadFeedback(null);
    try {
      const res = await downloadSingleImage(
        currentItem.imageUrl,
        `drawnote-${safeIndex + 1}-${Date.now()}`
      );
      if (!res.ok && res.error) {
        setDownloadFeedback(res.error);
        window.setTimeout(() => setDownloadFeedback(null), 3200);
      } else if (res.openedInNewTab) {
        setDownloadFeedback('已在新标签打开原图');
        window.setTimeout(() => setDownloadFeedback(null), 2600);
      }
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleDownloadAllZip = async () => {
    if (zipBusy || items.length < 2) return;
    setZipBusy(true);
    setZipFeedback(null);
    try {
      const cleanTopic = (topic || 'series').trim().slice(0, 24) || 'series';
      const res = await downloadImagesAsZip({
        items: items.map((item, idx) => ({
          imageUrl: item.imageUrl,
          label: item.variationLabel || `第${idx + 1}张`,
        })),
        zipName: `drawnote-${cleanTopic}-${items.length}张.zip`,
      });
      if (res.ok) {
        setZipFeedback(`已打包 ${res.count} 张`);
        window.setTimeout(() => setZipFeedback(null), 2600);
      } else {
        setZipFeedback(res.error || '打包失败');
        window.setTimeout(() => setZipFeedback(null), 3200);
      }
    } finally {
      setZipBusy(false);
    }
  };

  const hasDirectorNotes = Boolean(
    currentItem.sceneBeat ||
      (currentItem.inImageTexts && currentItem.inImageTexts.length > 0) ||
      artifact.characterSheet
  );

  return (
    <div className="space-y-3">
      {/* Multi-frame series thumbnail strip */}
      {items.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {items.map((item, idx) => {
              const isActive = idx === safeIndex;
              const isFrameLoading = regeneratingFrameIndex === idx;
              return (
                <button
                  key={`${item.imageUrl}-${idx}`}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`group flex cursor-pointer items-center gap-2 rounded-[4px] border p-1 pr-2.5 text-left transition-all ${
                    isActive
                      ? 'border-[var(--seal)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border)] bg-[var(--paper)] hover:border-[var(--ink)]'
                  }`}
                >
                  <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[2px] border border-[var(--border)] bg-[var(--bg)]">
                    <img
                      src={item.imageUrl}
                      alt={item.variationLabel || `第 ${idx + 1} 张`}
                      className="h-full w-full object-cover"
                    />
                    {isFrameLoading && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div
                      className={`text-[11px] font-semibold ${
                        isActive ? 'text-[var(--seal)]' : 'text-[var(--ink)]'
                      }`}
                    >
                      {item.variationLabel || `第 ${idx + 1} 张`}
                    </div>
                    <div className="font-tabular text-[10px] text-[var(--muted)]">
                      {isFrameLoading ? '重绘中…' : `${idx + 1}/${items.length}`}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          <span className="font-tabular text-[11px] text-[var(--muted)]">
            {artifact.usedVisualDirector ? '已统一角色与光影' : `共 ${items.length} 张成片`}
          </span>
        </div>
      )}

      {/* Clean native-rendered artwork preview */}
      <div className="relative overflow-hidden rounded-[4px] border border-[var(--border)] bg-[#f4f1ea]">
        <img
          src={currentItem.imageUrl}
          alt={currentItem.variationLabel || '站内生成插画成片'}
          className={`mx-auto block max-h-[560px] w-full object-contain transition-opacity ${
            isRegeneratingThisFrame ? 'opacity-45' : 'opacity-100'
          }`}
        />
        {isRegeneratingThisFrame && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#171716]/35 px-4 text-center text-white backdrop-blur-[2px]">
            <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
            <span className="text-xs font-semibold">
              正在保留本套角色与画风，单独重绘「{currentItem.variationLabel || `第 ${safeIndex + 1} 张`}」…
            </span>
          </div>
        )}
      </div>

      {/* Collapsible Visual Director breakdown (kept clean and out of the way by default) */}
      {hasDirectorNotes && (
        <div className="rounded-[4px] border border-[var(--border)] bg-[var(--bg)]">
          <button
            type="button"
            onClick={() => setDetailsOpen((prev) => !prev)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-medium text-[var(--ink-soft)] hover:text-[var(--ink)]"
          >
            <span className="truncate">
              分镜与画面说明
              {currentItem.variationLabel ? ` · ${currentItem.variationLabel}` : ''}
            </span>
            {detailsOpen ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
            )}
          </button>
          {detailsOpen && (
            <div className="space-y-1.5 border-t border-[var(--border)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--ink-soft)]">
              {currentItem.sceneBeat && (
                <p>
                  <span className="font-semibold text-[var(--ink)]">本张画面：</span>
                  {currentItem.sceneBeat}
                </p>
              )}
              {currentItem.inImageTexts && currentItem.inImageTexts.length > 0 && (
                <p>
                  <span className="font-semibold text-[var(--ink)]">画面内文字：</span>
                  {currentItem.inImageTexts.map((b) => b.text).filter(Boolean).join(' / ')}
                </p>
              )}
              {artifact.characterSheet && (
                <p>
                  <span className="font-semibold text-[var(--ink)]">主角与氛围锚点：</span>
                  {artifact.characterSheet}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Clean Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
          <span className="font-semibold text-[var(--ink)]">{artifact.modelLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="font-tabular">{artifact.ratio}</span>
          {items.length > 1 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-tabular">
                第 {safeIndex + 1}/{items.length} 张
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{artifact.textMode === 'no-text' ? '纯画无字' : '原生中文排版'}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={downloadBusy}
            onClick={() => void handleDownloadCurrent()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] bg-[var(--ink)] px-3.5 py-2 text-xs font-semibold text-[#fbf9f4] transition-colors hover:bg-[#2e2e2b] disabled:opacity-60"
          >
            {downloadBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {downloadBusy
                ? '下载中…'
                : downloadFeedback || (items.length > 1 ? '下载本张' : '下载高清图')}
            </span>
          </button>

          {items.length > 1 && (
            <button
              type="button"
              onClick={handleDownloadAllZip}
              disabled={zipBusy}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-semibold text-[var(--ink)] transition-colors hover:border-[var(--ink)] disabled:opacity-50"
            >
              {zipBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : zipFeedback && zipFeedback.startsWith('已打包') ? (
                <Check className="h-3.5 w-3.5 text-[var(--green)]" aria-hidden="true" />
              ) : (
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{zipBusy ? '打包中…' : zipFeedback || `打包下载全部 (${items.length}张)`}</span>
            </button>
          )}

          {items.length > 1 && onRegenerateSingleFrame && (
            <button
              type="button"
              onClick={() => onRegenerateSingleFrame(safeIndex)}
              disabled={isAnyBusy}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--seal)]/45 bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--seal)] transition-colors hover:border-[var(--seal)] disabled:opacity-50"
              title="保留同套角色与画风锚点，仅重绘当前选中的这一张（消耗 1 积分）"
            >
              {isRegeneratingThisFrame ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isRegeneratingThisFrame ? '重绘中…' : '单张重绘 · 耗1次'}</span>
            </button>
          )}

          <a
            href={currentItem.imageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-2.5 py-2 text-xs font-medium text-[var(--ink-soft)] hover:border-[var(--ink)] hover:text-[var(--ink)]"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>原图</span>
          </a>

          <button
            type="button"
            onClick={onRegenerate}
            disabled={isAnyBusy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${regenerating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{items.length > 1 ? '整套重绘' : '再绘一张'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
