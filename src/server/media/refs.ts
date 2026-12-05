/**
 * Reference-safe storage deletion. Since "이전 자료 불러오기" (src/server/listings/import.ts) several media rows — of
 * different listings — may point at the SAME stored objects (storageKey / thumbKey; no file copy). A stored object is
 * deleted only when no media row (any owner) references it as storageKey or thumbKey and no live raw asset
 * (status ≠ discarded / archived) uses it as its original. An archived raw row (원본 보관, src/server/raw/archive.ts) keeps
 * its storageKey for the record, but its file has been handed to the operator's PC and may be removed.
 *
 * Call AFTER the transaction that removed / changed the referencing rows has committed. Imports lock the source rows
 * (SELECT … FOR SHARE) while creating the copies, so a concurrent delete either waits for the copies (and then sees
 * them here) or finishes first (and the import skips the vanished rows). Two concurrent deletes of the last two
 * references can at worst both keep the object (an orphan file, never a missing one).
 */
import { getDb, type Tx } from "../db";
import { getStorage, type StorageAdapter } from "../storage";

export async function referencedKeys(db: Pick<Tx, "media" | "rawAsset">, keys: readonly string[]): Promise<Set<string>> {
  const uniq = [...new Set(keys.filter(Boolean))];
  if (!uniq.length) return new Set();
  // sequential: `db` is usually an interactive transaction (one pg client — concurrent queries are deprecated in pg)
  const media = await db.media.findMany({ where: { OR: [{ storageKey: { in: uniq } }, { thumbKey: { in: uniq } }] }, select: { storageKey: true, thumbKey: true } });
  const raw = await db.rawAsset.findMany({ where: { storageKey: { in: uniq }, status: { notIn: ["discarded", "archived"] } }, select: { storageKey: true } });
  const used = new Set<string>();
  for (const m of media) {
    used.add(m.storageKey);
    if (m.thumbKey) used.add(m.thumbKey);
  }
  for (const r of raw) used.add(r.storageKey);
  return used;
}

/** Deletes the keys nobody references any more. Returns what was deleted / kept (shared). Storage errors are ignored. */
export async function deleteUnreferencedKeys(
  keys: readonly string[],
  opts: { db?: Pick<Tx, "media" | "rawAsset">; storage?: StorageAdapter } = {},
): Promise<{ deleted: string[]; kept: string[] }> {
  const uniq = [...new Set(keys.filter(Boolean))];
  if (!uniq.length) return { deleted: [], kept: [] };
  const used = await referencedKeys(opts.db ?? getDb(), uniq);
  const storage = opts.storage ?? getStorage();
  const deleted: string[] = [];
  const kept: string[] = [];
  for (const k of uniq) {
    if (used.has(k)) {
      kept.push(k);
      continue;
    }
    await storage.delete(k).catch(() => {});
    deleted.push(k);
  }
  return { deleted, kept };
}
