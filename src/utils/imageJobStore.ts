import crypto from 'crypto';
import type { ImageTextMode, ServerUserQuota } from '../types';

export type ImageJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export type ImageJobStage =
  | 'preparing'
  | 'director'
  | 'generating'
  | 'downloading'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ImageJobRecord {
  jobId: string;
  accountKey: string;
  status: ImageJobStatus;
  stage: ImageJobStage;
  stageText: string;
  completedCount: number;
  totalCount: number;
  modelLabel: string;
  ratio: string;
  textMode: ImageTextMode;
  createdAtMs: number;
  updatedAtMs: number;
  result?: Record<string, unknown>;
  error?: string;
  errorCode?: string;
  refunded?: boolean;
  quota?: ServerUserQuota;
}

export interface CreateImageJobInput {
  accountKey: string;
  totalCount: number;
  modelLabel: string;
  ratio: string;
  textMode: ImageTextMode;
  quota?: ServerUserQuota;
  nowMs?: number;
}

export class ImageJobStore {
  private readonly jobs = new Map<string, ImageJobRecord>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options?: { ttlMs?: number; maxEntries?: number }) {
    this.ttlMs = options?.ttlMs ?? 30 * 60 * 1000;
    this.maxEntries = options?.maxEntries ?? 200;
  }

  prune(nowMs = Date.now()): void {
    for (const [id, job] of this.jobs.entries()) {
      if (nowMs - job.updatedAtMs > this.ttlMs) {
        this.jobs.delete(id);
      }
    }
    if (this.jobs.size > this.maxEntries) {
      const sorted = Array.from(this.jobs.values()).sort(
        (a, b) => a.updatedAtMs - b.updatedAtMs
      );
      const excess = this.jobs.size - this.maxEntries;
      for (let i = 0; i < excess; i += 1) {
        this.jobs.delete(sorted[i].jobId);
      }
    }
  }

  createJob(input: CreateImageJobInput): ImageJobRecord {
    const now = input.nowMs ?? Date.now();
    this.prune(now);
    const jobId = `job_${now}_${crypto.randomBytes(6).toString('hex')}`;
    const record: ImageJobRecord = {
      jobId,
      accountKey: input.accountKey,
      status: 'running',
      stage: 'preparing',
      stageText: '已提交生图任务，正在准备构图参数…',
      completedCount: 0,
      totalCount: Math.max(1, input.totalCount),
      modelLabel: input.modelLabel,
      ratio: input.ratio,
      textMode: input.textMode,
      createdAtMs: now,
      updatedAtMs: now,
      quota: input.quota,
    };
    this.jobs.set(jobId, record);
    return { ...record };
  }

  updateProgress(
    jobId: string,
    patch: {
      stage: Exclude<ImageJobStage, 'completed' | 'failed' | 'cancelled'>;
      stageText: string;
      completedCount?: number;
    },
    nowMs = Date.now()
  ): ImageJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'running') return null;
    job.stage = patch.stage;
    job.stageText = patch.stageText;
    if (typeof patch.completedCount === 'number') {
      job.completedCount = Math.max(0, Math.min(job.totalCount, patch.completedCount));
    }
    job.updatedAtMs = nowMs;
    return { ...job };
  }

  cancelJob(
    jobId: string,
    accountKey: string,
    nowMs = Date.now()
  ): ImageJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.accountKey !== accountKey) return null;
    if (job.status !== 'running') return { ...job };
    job.status = 'cancelled';
    job.stage = 'cancelled';
    job.stageText = '任务已中止，正在退回未完成额度…';
    job.error = '已手动中止生图任务';
    job.errorCode = 'JOB_CANCELLED';
    job.updatedAtMs = nowMs;
    return { ...job };
  }

  isCancelled(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    return Boolean(job && job.status === 'cancelled');
  }

  completeJob(
    jobId: string,
    result: Record<string, unknown>,
    quota?: ServerUserQuota,
    nowMs = Date.now()
  ): ImageJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'cancelled') return null;
    const count =
      typeof result.count === 'number' && result.count > 0 ? result.count : job.totalCount;
    job.status = 'completed';
    job.stage = 'completed';
    job.stageText = `已完成 ${count} 张成片绘制`;
    job.completedCount = count;
    job.result = result;
    if (quota) {
      job.quota = quota;
    }
    job.updatedAtMs = nowMs;
    return { ...job };
  }

  failJob(
    jobId: string,
    payload: {
      error: string;
      errorCode?: string;
      refunded?: boolean;
      quota?: ServerUserQuota;
    },
    nowMs = Date.now()
  ): ImageJobRecord | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status !== 'cancelled') {
      job.status = 'failed';
      job.stage = 'failed';
    }
    job.stageText = payload.error;
    job.error = payload.error;
    job.errorCode = payload.errorCode;
    job.refunded = Boolean(payload.refunded);
    if (payload.quota) {
      job.quota = payload.quota;
    }
    job.updatedAtMs = nowMs;
    return { ...job };
  }

  getJob(jobId: string, accountKey: string, nowMs = Date.now()): ImageJobRecord | null {
    this.prune(nowMs);
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.accountKey !== accountKey) return null;
    return { ...job };
  }
}
