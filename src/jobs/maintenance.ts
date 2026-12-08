import type { Store } from '../db/repository.js';
import type { AssetStorage } from '../ingest/storage.js';
import type { Logger } from '../util/logger.js';

/** 保存期間を過ぎた審査素材を Storage から削除する（審査結果・指摘は DB に残す） */
export async function purgeExpiredAssets(store: Store, storage: AssetStorage, logger: Logger): Promise<number> {
  let total = 0;
  for (;;) {
    const expired = await store.listExpiredAssets(100);
    if (expired.length === 0) break;
    const paths = expired.map((a) => a.storage_path).filter((p): p is string => !!p);
    await storage.remove(paths);
    for (const a of expired) await store.markAssetDeleted(a.id);
    await store.audit('system', 'asset.purged', 'review_assets', null, { count: expired.length });
    total += expired.length;
    if (expired.length < 100) break;
  }
  if (total > 0) logger.info({ total }, 'purged expired assets');
  return total;
}

export function startMaintenance(store: Store, storage: AssetStorage, logger: Logger): () => void {
  const tick = async () => {
    try {
      await purgeExpiredAssets(store, storage, logger);
      await store.cleanupDedupe(48);
    } catch (e) {
      logger.error({ err: String(e) }, 'maintenance failed');
    }
  };
  void tick();
  const timer = setInterval(tick, 6 * 3600_000);
  timer.unref();
  return () => clearInterval(timer);
}
