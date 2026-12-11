/**
 * Returns the image URL for the given display context. Vercel Blob, Sanity and
 * partner CDNs are served as-is (no URL transforms); `size` is kept for callers.
 *
 * @param {string} url  - The original image URL.
 * @param {"thumb"|"small"|"medium"|"large"|"hero"|"original"} [_size] - Display context.
 */
export function getImageUrl(url, _size = "original") {
  if (!url || typeof url !== "string") return "";
  return url;
}
