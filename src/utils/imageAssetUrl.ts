export type CatalogImageSize = 'thumb' | 'full';

/**
 * Resolves a catalog artwork URL to its lightweight WebP thumbnail (480px)
 * when rendering grid cards or compact pickers, while keeping full-size URLs
 * for detail lightboxes and leaving external / dynamic API URLs untouched.
 */
export function resolveCatalogImageUrl(
  rawUrl: string | undefined | null,
  size: CatalogImageSize = 'thumb'
): string {
  const src = (rawUrl ?? '').trim();
  if (!src || size === 'full') return src;

  const cleanNoQuery = src.split('?')[0];
  if (cleanNoQuery.startsWith('/assets/thumbs/') || cleanNoQuery.includes('..')) return src;

  const aistudioMatch = cleanNoQuery.match(/^\/assets\/aistudio\/(.+)\.(jpe?g|png|webp)$/i);
  if (aistudioMatch) {
    return `/assets/thumbs/aistudio/${aistudioMatch[1]}.webp`;
  }

  const srcImagesMatch = cleanNoQuery.match(/^\/src\/assets\/images\/(.+)\.(jpe?g|png|webp)$/i);
  if (srcImagesMatch) {
    return `/assets/thumbs/images/${srcImagesMatch[1]}.webp`;
  }

  return src;
}
