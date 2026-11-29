import { useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
} from 'lucide-react';
import type { GeneratedImageArtifact, GeneratedImageItem } from '../types';

interface ImageOverlayStudioProps {
  artifact: GeneratedImageArtifact;
  resolvedCount: number;
  totalCredits: number;
  isGenerating: boolean;
  onSaveTemplate: () => void;
  onViewPrompt: () => void;
  onRegenerate: () => void;
}

export function ImageOverlayStudio({
  artifact,
  resolvedCount,
  totalCredits,
  isGenerating,
  onSaveTemplate,
  onViewPrompt,
  onRegenerate,
}: ImageOverlayStudioProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [showCompiledPrompt, setShowCompiledPrompt] = useState(false);

  const items: GeneratedImageItem[] = useMemo(() => {
    if (artifact.images && artifact.images.length > 0) {
      return artifact.images;
    }
    return [
      {
        imageUrl: artifact.imageUrl,
        compiledPrompt: artifact.compiledPrompt,
      },
    ];
  }, [artifact]);

  // Reset active index when a brand-new artifact arrives
  useEffect(() => {
    setActiveIndex(0);
  }, [artifact.createdAt, artifact.imageUrl]);

  const safeIndex = Math.min(activeIndex, Math.max(0, items.length - 1));
  const activeItem = items[safeIndex] ?? items[0];

  const isNoTextMode = artifact.textMode === 'no-text';
  const modeHeadline = isNoTextMode ? '纯图无字' : '图内大字';

  const generatedCount = items.length;
  const regenerateCost = Math.max(1, resolvedCount);
  const suffix = items.length > 1 ? `-${safeIndex + 1}` : '';

  return (
    <div className="mt-4 flex flex-1 flex-col gap-4">
      {/* Multi-Image Series Strip (shown when batchCount > 1 produced multiple frames) */}
      {items.length > 1 && (
        <div
          role="tablist"
          aria-label="本次生成的组图切换"
          className="flex items-center gap-2 overflow-x-auto pb-1"
        >
          {items.map((item, idx) => {
            const active = idx === safeIndex;
            return (
              <button
                key={`${item.imageUrl}-${idx}`}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveIndex(idx)}
                className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-[4px] border p-1.5 pr-3 text-left transition-colors ${
                  active
                    ? 'border-[var(--seal)] bg-[var(--accent-soft)] text-[var(--ink)]'
                    : 'border-[var(--border)] bg-[var(--paper)] text-[var(--ink-soft)] hover:border-[var(--ink)]'
                }`}
              >
                <img
                  src={item.imageUrl}
                  alt={item.variationLabel || `第 ${idx + 1} 张`}
                  referrerPolicy="no-referrer"
                  className="h-10 w-10 shrink-0 rounded-[2px] border border-black/10 object-cover"
                />
                <div className="min-w-0">
                  <span className="font-tabular block whitespace-nowrap text-xs font-semibold">
                    {item.variationLabel || `第 ${idx + 1} 张`}
                  </span>
                  <span className="block whitespace-nowrap text-[11px] text-[var(--muted)]">
                    {idx + 1} / {items.length}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Authentic Generated Artwork Frame (Zero Post-Hoc Overlay Layers) */}
      <div className="overflow-hidden rounded-[4px] border border-[var(--border)] bg-[var(--paper)] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
          <span className="font-semibold text-[var(--ink)]">{modeHeadline}</span>
          {artifact.usedVisualDirector && (
            <span className="text-[11px] font-medium text-[var(--seal)]">AI 视觉导演</span>
          )}
        </div>

        <div className="relative flex items-center justify-center rounded-[2px] bg-[#f4f1ea]">
          <img
            src={activeItem.imageUrl}
            alt={activeItem.variationLabel || '生成插画成片'}
            referrerPolicy="no-referrer"
            data-testid="generated-artwork-image"
            className="mx-auto max-h-[560px] w-auto max-w-full rounded-[2px] object-contain"
          />
        </div>
      </div>

      {/* Collapsible Visual Director Breakdown & Compiled Prompt Transparency Block */}
      <div className="rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-4 py-3">
        <button
          type="button"
          onClick={() => setShowCompiledPrompt((prev) => !prev)}
          aria-expanded={showCompiledPrompt}
          className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-semibold text-[var(--ink)]"
        >
          <span className="flex flex-wrap items-center gap-2">
            <span>
              生图指令与分镜拆解
              {items.length > 1 ? `（第 ${safeIndex + 1} 张）` : ''}
            </span>
          </span>
          {showCompiledPrompt ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          )}
        </button>
        {showCompiledPrompt && (
          <div className="mt-2.5 space-y-2.5 border-t border-[var(--border)] pt-2.5 text-xs leading-relaxed text-[var(--ink-soft)]">
            {artifact.characterSheet && (
              <div>
                <span className="font-semibold text-[var(--ink)]">统一角色 / 主体设定卡：</span>
                <span>{artifact.characterSheet}</span>
              </div>
            )}
            {activeItem.sceneBeat && (
              <div>
                <span className="font-semibold text-[var(--ink)]">当前画面具象脚本：</span>
                <span>{activeItem.sceneBeat}</span>
              </div>
            )}
            {activeItem.inImageTexts && activeItem.inImageTexts.length > 0 && (
              <div>
                <span className="block font-semibold text-[var(--ink)]">
                  图内原生文字绑定（直接绘入画面）：
                </span>
                <ul className="mt-1 space-y-1 text-[var(--ink-soft)]">
                  {activeItem.inImageTexts.map((binding, idx) => (
                    <li key={`${binding.text}-${idx}`}>
                      <span className="font-medium text-[var(--ink)]">「{binding.text}」</span>
                      <span className="text-[var(--muted)]"> → {binding.placement}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div>
              <span className="block font-semibold text-[var(--ink)]">
                实际发送给生图模型的指令{artifact.seed ? `（同批次锁定种子 ${artifact.seed}）` : ''}：
              </span>
              <p className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap text-[var(--muted)]">
                {activeItem.compiledPrompt || artifact.compiledPrompt || artifact.promptText}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-[var(--muted)]">
          {artifact.modelLabel} · 本次 {generatedCount} 张 · 剩余 {totalCredits} 次
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSaveTemplate}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
          >
            <BookmarkPlus className="h-3.5 w-3.5 text-[var(--seal)]" aria-hidden="true" />
            <span>保存模板</span>
          </button>
          <button
            type="button"
            onClick={onViewPrompt}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)]"
          >
            <span>查看提示词稿</span>
          </button>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={isGenerating || totalCredits < regenerateCost}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[var(--border)] bg-[var(--paper)] px-3 py-2 text-xs font-medium text-[var(--ink)] hover:border-[var(--ink)] disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              重绘{regenerateCost > 1 ? ` ${regenerateCost} 张` : ''} · 耗{regenerateCost}次
            </span>
          </button>
          <a
            href={activeItem.imageUrl}
            download={`drawnote${suffix}-${Date.now()}.png`}
            className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[4px] bg-[var(--ink)] px-4 py-2 text-xs font-semibold text-[#fbf9f4] transition-colors hover:bg-[var(--seal)]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{items.length > 1 ? `下载第 ${safeIndex + 1} 张` : '下载成片'}</span>
          </a>
        </div>
      </div>
    </div>
  );
}
