/**
 * Library previews: a part's recipe as OpenSCAD, meshed by the local kernel
 * worker (Manifold), so the browser shows any size before anything is
 * inserted, in local mode too. One request at a time, the open preview
 * first; meshes are cached by item.
 */
import { previewScad, type LibraryPick } from "@graphicad/ai-core/src/library";
import { KernelClient } from "../kernel/client";

export interface PreviewMesh {
  positions: Float32Array;
  indices: Uint32Array;
  bbox: { min: [number, number, number]; max: [number, number, number] };
  volume: number;
}

const cache = new Map<string, Promise<PreviewMesh | null>>();
let client: KernelClient | null = null;
const queue: (() => Promise<void>)[] = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) await queue.shift()!();
  busy = false;
}

export const pickKey = (p: LibraryPick) => `${p.family.id}/${p.variant.key}/${p.item.config}/${JSON.stringify(p.item.vars)}`;

/**
 * The pick's mesh (cached); null when the kernel could not build it. `fn`
 * sets the facets (thumbnails use fewer); `urgent` jumps the queue (the
 * preview being looked at, ahead of thumbnails).
 */
export function previewMesh(p: LibraryPick, fn = 48, urgent = false): Promise<PreviewMesh | null> {
  const key = `${pickKey(p)}@${fn}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const build = async (): Promise<PreviewMesh | null> => {
    client ??= new KernelClient();
    await client.ready;
    const r = await client.evaluate(previewScad(p, fn), {});
    const parts = r.parts.filter((x) => !x.is2d);
    if (!r.ok || !parts.length) return null;
    // One part per recipe; join any pieces into one mesh.
    if (parts.length === 1) return { positions: parts[0].positions, indices: parts[0].indices, bbox: parts[0].bbox, volume: parts[0].volume };
    let n = 0, m = 0;
    for (const q of parts) (n += q.positions.length), (m += q.indices.length);
    const positions = new Float32Array(n), indices = new Uint32Array(m);
    let o = 0, k = 0;
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let volume = 0;
    for (const q of parts) {
      positions.set(q.positions, o);
      for (let i = 0; i < q.indices.length; i++) indices[k + i] = q.indices[i] + o / 3;
      o += q.positions.length;
      k += q.indices.length;
      volume += q.volume;
      for (let a = 0; a < 3; a++) (min[a] = Math.min(min[a], q.bbox.min[a])), (max[a] = Math.max(max[a], q.bbox.max[a]));
    }
    return { positions, indices, bbox: { min, max }, volume };
  };
  // One at a time: the worker keeps only the newest pending request, so overlapping calls would cancel each other.
  const out = new Promise<PreviewMesh | null>((resolve) => {
    const job = () =>
      build().then(
        (m) => {
          if (!m && cache.get(key) === out) cache.delete(key);
          resolve(m);
        },
        () => {
          if (cache.get(key) === out) cache.delete(key);
          resolve(null);
        },
      );
    if (urgent) queue.unshift(job);
    else queue.push(job);
  });
  cache.set(key, out);
  void pump();
  return out;
}
