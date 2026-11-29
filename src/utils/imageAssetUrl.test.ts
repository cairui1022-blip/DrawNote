import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCatalogImageUrl } from './imageAssetUrl';

test('resolveCatalogImageUrl maps local aistudio and src/assets images to WebP thumbs in thumb mode', () => {
  assert.equal(
    resolveCatalogImageUrl('/assets/aistudio/GS-vaporwave_1200x896_abc.jpg', 'thumb'),
    '/assets/thumbs/aistudio/GS-vaporwave_1200x896_abc.webp'
  );
  assert.equal(
    resolveCatalogImageUrl('/src/assets/images/style_risograph_print_1795337534636.jpg'),
    '/assets/thumbs/images/style_risograph_print_1795337534636.webp'
  );
  assert.equal(
    resolveCatalogImageUrl('/src/assets/images/layouts/comic-storyboards/SB-033.jpg', 'thumb'),
    '/assets/thumbs/images/layouts/comic-storyboards/SB-033.webp'
  );
});

test('resolveCatalogImageUrl preserves original URL in full mode or for external/API/data URLs', () => {
  const aistudio = '/assets/aistudio/GS-vaporwave_1200x896_abc.jpg';
  assert.equal(resolveCatalogImageUrl(aistudio, 'full'), aistudio);
  assert.equal(
    resolveCatalogImageUrl('https://cdn.example.com/pic.jpg', 'thumb'),
    'https://cdn.example.com/pic.jpg'
  );
  assert.equal(
    resolveCatalogImageUrl('/api/generated-images/img_123.png', 'thumb'),
    '/api/generated-images/img_123.png'
  );
  assert.equal(
    resolveCatalogImageUrl('data:image/png;base64,AAA', 'thumb'),
    'data:image/png;base64,AAA'
  );
  assert.equal(resolveCatalogImageUrl('', 'thumb'), '');
});
