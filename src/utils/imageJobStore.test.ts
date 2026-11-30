import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageJobStore } from './imageJobStore';

test('ImageJobStore tracks lifecycle from preparing -> director -> generating -> completed with ownership isolation', () => {
  const store = new ImageJobStore({ ttlMs: 60_000 });
  const created = store.createJob({
    accountKey: 'username:alice',
    totalCount: 2,
    modelLabel: '通义千问 Qwen 生图',
    ratio: '3:4',
    textMode: 'ai-title',
    nowMs: 1000,
  });

  assert.equal(created.status, 'running');
  assert.equal(created.stage, 'preparing');
  assert.equal(created.completedCount, 0);
  assert.equal(created.totalCount, 2);

  // Cross-account access must be denied
  assert.equal(store.getJob(created.jobId, 'username:bob', 1500), null);
  assert.ok(store.getJob(created.jobId, 'username:alice', 1500));

  store.updateProgress(
    created.jobId,
    { stage: 'director', stageText: 'AI 视觉导演正在规划分镜…' },
    2000
  );
  store.updateProgress(
    created.jobId,
    { stage: 'generating', stageText: '正在绘制第 1/2 张…', completedCount: 1 },
    3000
  );
  const running = store.getJob(created.jobId, 'username:alice', 3500)!;
  assert.equal(running.stage, 'generating');
  assert.equal(running.completedCount, 1);

  store.completeJob(
    created.jobId,
    { imageUrl: '/api/generated-images/sample.png', count: 2 },
    undefined,
    4000
  );
  const done = store.getJob(created.jobId, 'username:alice', 4500)!;
  assert.equal(done.status, 'completed');
  assert.equal(done.completedCount, 2);
  assert.equal(done.result?.imageUrl, '/api/generated-images/sample.png');
});

test('ImageJobStore records failures with refund metadata and prunes expired jobs', () => {
  const store = new ImageJobStore({ ttlMs: 5_000 });
  const created = store.createJob({
    accountKey: 'username:alice',
    totalCount: 1,
    modelLabel: '通义千问 Qwen 生图',
    ratio: '1:1',
    textMode: 'no-text',
    nowMs: 10_000,
  });

  store.failJob(
    created.jobId,
    {
      error: '生图失败（已自动退回 1 次额度）：上游超时',
      errorCode: 'IMAGE_GENERATION_FAILED',
      refunded: true,
    },
    11_000
  );
  const failed = store.getJob(created.jobId, 'username:alice', 12_000)!;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.refunded, true);
  assert.ok(failed.error?.includes('已自动退回 1 次额度'));

  // Expired after ttlMs
  assert.equal(store.getJob(created.jobId, 'username:alice', 20_000), null);
});

test('ImageJobStore cancelJob enforces ownership and prevents cancelled jobs from completing', () => {
  const store = new ImageJobStore({ ttlMs: 60_000 });
  const created = store.createJob({
    accountKey: 'email:alice@example.com',
    totalCount: 4,
    modelLabel: '通义千问 Qwen 生图',
    ratio: '3:4',
    textMode: 'ai-title',
    nowMs: 1_000,
  });

  // Wrong account cannot cancel
  assert.equal(store.cancelJob(created.jobId, 'email:bob@example.com', 1_500), null);
  assert.equal(store.isCancelled(created.jobId), false);

  // Owner cancels cleanly
  const cancelled = store.cancelJob(created.jobId, 'email:alice@example.com', 2_000);
  assert.ok(cancelled);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(store.isCancelled(created.jobId), true);

  // Subsequent progress/complete updates are ignored
  assert.equal(
    store.updateProgress(created.jobId, { stage: 'generating', stageText: 'late' }, 2_500),
    null
  );
  assert.equal(store.completeJob(created.jobId, { count: 4 }, undefined, 3_000), null);
});
