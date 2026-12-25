/**
 * Transparently gunzips gzip-compressed ArrayBuffers (magic 0x1F 0x8B) using the browser's
 * native C++ DecompressionStream (off-main-thread!) with an automatic fflate fallback for
 * older WebViews/iOS < 16.4. Plain uncompressed buffers pass straight through untouched.
 */
export async function maybeGunzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (buffer.byteLength < 2) return buffer;
  const head = new Uint8Array(buffer, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buffer;

  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([buffer]).stream().pipeThrough(ds);
      return await new Response(stream).arrayBuffer();
    } catch {
      // Fall through to pure-JS fflate fallback
    }
  }

  const { gunzipSync } = await import('fflate');
  const out = gunzipSync(new Uint8Array(buffer));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
