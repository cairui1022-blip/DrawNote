export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy execCommand fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return Boolean(copied);
  } catch {
    return false;
  }
}

export function inferImageFileExtension(url: string, contentType?: string | null): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('png')) return 'png';
  if (ct.includes('gif')) return 'gif';
  if (url.startsWith('data:image/')) {
    const match = url.match(/^data:image\/([a-z0-9+.-]+);/i);
    const subtype = (match?.[1] || '').toLowerCase();
    if (subtype === 'jpeg' || subtype === 'jpg') return 'jpg';
    if (subtype === 'webp') return 'webp';
    if (subtype === 'png') return 'png';
  }
  const cleanUrl = url.split(/[?#]/)[0].toLowerCase();
  if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'jpg';
  if (cleanUrl.endsWith('.webp')) return 'webp';
  if (cleanUrl.endsWith('.png')) return 'png';
  return 'png';
}

function triggerAnchorDownload(href: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function isSameOriginOrDataUrl(imageUrl: string): boolean {
  if (imageUrl.startsWith('data:') || imageUrl.startsWith('blob:') || imageUrl.startsWith('/')) {
    return true;
  }
  try {
    const parsed = new URL(imageUrl, window.location.href);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Downloads a single generated image with its true file extension (png/jpg/webp).
 * Fetches into a Blob URL first so cross-origin CDN links download cleanly instead of
 * navigating the current page away.
 */
export async function downloadSingleImage(
  imageUrl: string,
  baseFilename: string
): Promise<{ ok: boolean; openedInNewTab?: boolean; error?: string }> {
  if (!imageUrl) {
    return { ok: false, error: '图片地址无效，无法下载。' };
  }
  const cleanBase = baseFilename.replace(/\.(png|jpe?g|webp|gif)$/i, '') || 'drawnote-image';

  // Data URLs can be downloaded directly without fetch overhead
  if (imageUrl.startsWith('data:')) {
    const ext = inferImageFileExtension(imageUrl);
    triggerAnchorDownload(imageUrl, `${cleanBase}.${ext}`);
    return { ok: true };
  }

  try {
    const response = await fetch(imageUrl);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const blob = await response.blob();
    if (blob.size === 0) {
      throw new Error('empty');
    }
    const ext = inferImageFileExtension(imageUrl, blob.type || response.headers.get('content-type'));
    const blobUrl = URL.createObjectURL(blob);
    try {
      triggerAnchorDownload(blobUrl, `${cleanBase}.${ext}`);
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    }
    return { ok: true };
  } catch {
    const ext = inferImageFileExtension(imageUrl);
    if (isSameOriginOrDataUrl(imageUrl)) {
      triggerAnchorDownload(imageUrl, `${cleanBase}.${ext}`);
      return { ok: true };
    }
    // Cross-origin fallback when CORS blocks Blob fetch: avoid navigating current page away
    try {
      const anchor = document.createElement('a');
      anchor.href = imageUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return { ok: true, openedInNewTab: true };
    } catch {
      return { ok: false, error: '当前图片暂无法直接下载，请点击「原图」后右键另存为。' };
    }
  }
}
