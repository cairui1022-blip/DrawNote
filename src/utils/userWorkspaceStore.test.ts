import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sanitizeWorkspacePayload, UserWorkspaceStore } from './userWorkspaceStore';

test('sanitizeWorkspacePayload strips unsafe URLs and enforces schema bounds', () => {
  const result = sanitizeWorkspacePayload({
    favoriteStyleIds: ['FE-001', 'FE-001', 'GS-studio-ghibli', 123, ''],
    recentStyleIds: ['GS-vaporwave'],
    templates: [
      {
        id: 'tpl-1',
        name: '常用封面',
        format: 'cn_natural',
        pinned: true,
        draft: {
          kind: 'social-card',
          layoutId: 'SC-001',
          styleId: 'FE-001',
          primaryColorId: '',
          accentColorIds: ['C-01', 'C-02'],
          ratio: '3:4',
        },
        createdAt: '2026-05-01 10:00',
        updatedAt: '2026-05-01 10:00',
      },
    ],
    history: [
      {
        id: 'h-1',
        type: 'image',
        createdAt: '2026-05-01 10:00',
        format: 'cn_natural',
        usedAi: true,
        promptText: '测试提示词',
        imageUrl: 'javascript:alert(1)',
        images: [
          { imageUrl: '/api/generated-images/abc.png', variationLabel: '第 1 张' },
          { imageUrl: 'data:image/png;base64,huge', variationLabel: '非法内联' },
        ],
        draft: {
          kind: 'social-card',
          topic: '早安咖啡',
          layoutId: 'SC-001',
          styleId: 'FE-001',
          primaryColorId: '',
          accentColorIds: [],
          ratio: '3:4',
        },
      },
    ],
  });

  assert.deepEqual(result.favoriteStyleIds, ['FE-001', 'GS-studio-ghibli']);
  assert.equal(result.templates.length, 1);
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].imageUrl, undefined);
  assert.equal(result.history[0].images?.length, 1);
  assert.equal(result.history[0].images?.[0].imageUrl, '/api/generated-images/abc.png');
});

test('UserWorkspaceStore isolates workspaces strictly by accountKey', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dn-ws-'));
  try {
    const storePath = path.join(tmpDir, 'workspace.json');
    const store = new UserWorkspaceStore(storePath);

    assert.equal(store.getWorkspace('email:a@example.com'), null);
    store.saveWorkspace('email:a@example.com', {
      favoriteStyleIds: ['FE-001'],
      recentStyleIds: ['FE-002'],
      templates: [],
      history: [],
    });

    const reloaded = new UserWorkspaceStore(storePath);
    assert.deepEqual(reloaded.getWorkspace('email:a@example.com')?.favoriteStyleIds, ['FE-001']);
    assert.equal(reloaded.getWorkspace('email:b@example.com'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
