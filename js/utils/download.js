// ============================================================================
// Cross-Platform File Download / Share Helper
// Uses native Capacitor Filesystem + Share on Android/iOS (where WebView blob
// <a download> links are unsupported) and standard anchor download on web/PC.
// ============================================================================

export async function downloadBlob(blob, filename) {
  if (window.veloforgeMobile?.saveOrShareFile) {
    try {
      const handled = await window.veloforgeMobile.saveOrShareFile(blob, filename);
      if (handled) return true;
    } catch (err) {
      // If the user dismissed Android's share sheet, don't trigger a broken blob download
      if (/cancel/i.test(err?.message || '')) return false;
      console.warn('[Download] Native share fallback:', err);
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
  return true;
}
