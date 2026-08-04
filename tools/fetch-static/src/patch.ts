/** Pure patch-string resolution helpers (no I/O). */

const PATCH_RE = /^\d+\.\d+(\.\d+)?$/;

/** Contents of data/raw/PATCH -> patch string. */
export function parsePatchFile(content: string): string {
  const patch = content.trim();
  if (!PATCH_RE.test(patch)) {
    throw new Error(`PATCH file does not contain a valid patch: ${JSON.stringify(content.slice(0, 40))}`);
  }
  return patch;
}

/** ddragon versions.json response -> latest patch ([0]). */
export function patchFromVersions(versions: unknown): string {
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new Error('versions.json: expected a non-empty array');
  }
  const first = versions[0];
  if (typeof first !== 'string' || !PATCH_RE.test(first)) {
    throw new Error(`versions.json: unexpected first entry ${JSON.stringify(first)}`);
  }
  return first;
}
