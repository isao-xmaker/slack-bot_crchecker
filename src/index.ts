import { loadEnv } from './config/env.js';
import { createDb } from './db/client.js';
import { SupabaseStore } from './db/repository.js';
import { ingestSlackFiles } from './ingest/slackFiles.js';
import { SupabaseAssetStorage } from './ingest/storage.js';
import { startMaintenance } from './jobs/maintenance.js';
import { ReviewQueue } from './jobs/queue.js';
import { ReviewService } from './jobs/reviewService.js';
import { ReviewEngine } from './review/engine.js';
import { ClaudeLlmClient } from './review/llm.js';
import { createSlackApp } from './slack/app.js';
import { IntakeService } from './slack/intake.js';
import { registerActions } from './slack/listeners/actions.js';
import { registerCommand } from './slack/listeners/command.js';
import { registerMessageListener } from './slack/listeners/message.js';
import { registerViews } from './slack/listeners/views.js';
import { SlackNotifier } from './slack/notifier.js';
import { WebClientPoster } from './slack/poster.js';
import { logger } from './util/logger.js';

async function main() {
  const env = loadEnv();
  const db = createDb(env);
  const store = new SupabaseStore(db);
  const storage = new SupabaseAssetStorage(db, env.SUPABASE_STORAGE_BUCKET);

  const app = createSlackApp(env);
  try {
    await app.init();
  } catch (e) {
    throw new Error(
      `Slack の認証に失敗しました（SLACK_BOT_TOKEN を確認してください）: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const poster = new WebClientPoster(app.client);

  const engine = new ReviewEngine(new ClaudeLlmClient(env.ANTHROPIC_API_KEY), {
    reviewModel: env.CLAUDE_MODEL,
    effort: env.CLAUDE_EFFORT,
  });
  const service = new ReviewService({
    store,
    storage,
    engine,
    notifier: new SlackNotifier(poster, logger),
    maxLawDocuments: env.MAX_LAW_DOCUMENTS,
    logger,
  });
  const queue = new ReviewQueue(store, (id) => service.execute(id), env.REVIEW_CONCURRENCY, logger);

  const intake = new IntakeService({
    store,
    poster,
    queue,
    service,
    ingest: (requestId, files) =>
      ingestSlackFiles(
        { store, storage, botToken: env.SLACK_BOT_TOKEN, maxBytes: env.maxFileSizeBytes, retentionDays: env.ASSET_RETENTION_DAYS },
        requestId,
        files,
      ),
    config: {
      reviewChannelIds: env.SLACK_REVIEW_CHANNEL_IDS,
      triggerKeywords: env.SLACK_TRIGGER_KEYWORDS,
      maxFileBytes: env.maxFileSizeBytes,
      maxFiles: env.MAX_FILES_PER_REQUEST,
      externalAiApproved: env.EXTERNAL_AI_SENDING_APPROVED,
    },
    logger,
  });

  registerMessageListener(app, intake, logger);
  registerCommand(app, store, logger);
  registerViews(app, { store, intake, poster, logger });
  registerActions(app, { store, intake, poster, logger });

  app.error(async (error) => {
    logger.error({ err: error.message, code: error.code }, 'slack app error');
  });

  await app.start();
  logger.info({ model: env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT, socketMode: env.SLACK_SOCKET_MODE, port: env.SLACK_SOCKET_MODE ? undefined : env.PORT }, '⚡️ creative compliance bot started');
  if (!env.EXTERNAL_AI_SENDING_APPROVED) {
    logger.warn('EXTERNAL_AI_SENDING_APPROVED=false のため、審査依頼は受け付けるが AI 審査は実行しません');
  }

  await queue.recover();
  const stopMaintenance = startMaintenance(store, storage, logger);

  const shutdown = async (signal: string) => {
    logger.info({ signal, pendingJobs: queue.pending }, 'shutting down');
    stopMaintenance();
    await app.stop().catch(() => undefined);
    // 実行中のジョブは status=processing のまま残り、次回起動時に recover() で再実行される
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  logger.fatal({ err: e instanceof Error ? e.message : String(e) }, 'failed to start');
  process.exit(1);
});
