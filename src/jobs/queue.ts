import pLimit from 'p-limit';
import type { Store } from '../db/repository.js';
import type { Logger } from '../util/logger.js';

/**
 * 審査ジョブの非同期実行キュー。
 * Slack には即座に ack を返し、重い処理はここで同時実行数を絞って実行する。
 * 状態は review_requests.status に持つため、プロセス再起動時は recover() で再投入できる。
 * （複数インスタンス運用に移行する場合は、DB ロックや外部キューに置き換える）
 */
export class ReviewQueue {
  private readonly limit: ReturnType<typeof pLimit>;
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly run: (requestId: string) => Promise<void>,
    concurrency: number,
    private readonly logger: Logger,
  ) {
    this.limit = pLimit(concurrency);
  }

  async enqueue(requestId: string): Promise<void> {
    if (this.inFlight.has(requestId)) return;
    this.inFlight.add(requestId);
    await this.store.updateRequest(requestId, { status: 'queued', queued_at: new Date().toISOString() });
    void this.limit(async () => {
      try {
        await this.run(requestId);
      } catch (e) {
        this.logger.error({ requestId, err: String(e) }, 'job crashed');
      } finally {
        this.inFlight.delete(requestId);
      }
    });
  }

  get pending(): number {
    return this.limit.pendingCount + this.limit.activeCount;
  }

  /** 起動時：前回プロセスで実行待ち・実行中のまま止まった依頼を再投入する */
  async recover(): Promise<number> {
    const stuck = await this.store.listRequestsByStatus(['queued', 'processing'], 100);
    for (const r of stuck) await this.enqueue(r.id);
    if (stuck.length > 0) this.logger.info({ count: stuck.length }, 'recovered review jobs');
    return stuck.length;
  }
}
