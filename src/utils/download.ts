/**
 * Save a blob as a file. The link goes into the document and the object URL is
 * revoked a little later: revoking it straight after click() cancelled the
 * download in some browsers, and Firefox ignores clicks on detached links.
 */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
