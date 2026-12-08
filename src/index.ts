import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from './config/env.js';
import { anthropicFilesApi } from './knowledge/anthropicFiles.js';
import { loadConfig } from './knowledge/clientConfig.js';
import { LawLibrary } from './knowledge/lawLibrary.js';
import { ClaudeLlmClient } from './review/llm.js';
import { Reviewer } from './review/reviewer.js';
import { createSlackApp } from './slack/app.js';
import { ReviewHandler } from './slack/handler.js';
import { registerListeners } from './slack/listeners.js';
import { WebClientSlackApi } from './slack/slackApi.js';
import { JsonlWriter } from './util/jsonl.js';
import { logger } from './util/logger.js';

async function main() {
  const env = loadEnv();

  // 設定ファイルの誤りは起動時に気づけるよう、一度読んでおく（審査のたびにも読み直すので、編集は再起動不要）
  const initial = loadConfig(env.CONFIG_DIR);
  logger.info({ channels: Object.keys(initial.channels).length, clients: initial.clients.size }, 'config loaded');

  const app = createSlackApp(env);
  try {
    await app.init();
  } catch (e) {
    throw new Error(`Slack の認証に失敗しました（SLACK_BOT_TOKEN を確認してください）: ${e instanceof Error ? e.message : String(e)}`);
  }
  const slack = new WebClientSlackApi(app.client);

  // 法令・ガイドライン資料を Files API に揃える。失敗しても起動は続ける（資料なしの指摘は「裏付けなし」と表示される）
  const anthropic = new Anthropic(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {});
  const law = new LawLibrary(env.KNOWLEDGE_DIR, anthropicFilesApi(anthropic), logger);
  await law.sync().catch((e) => logger.error({ err: e instanceof Error ? e.message : String(e) }, '法令資料の同期に失敗しました。資料なしで審査します'));

  const handler = new ReviewHandler({
    slack,
    reviewer: new Reviewer(new ClaudeLlmClient(env.ANTHROPIC_API_KEY), { model: env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT }),
    loadConfig: () => loadConfig(env.CONFIG_DIR),
    law,
    reviewLog: new JsonlWriter(join(env.DATA_DIR, 'reviews.jsonl')),
    config: {
      reviewChannelIds: env.SLACK_REVIEW_CHANNEL_IDS,
      triggerKeywords: env.SLACK_TRIGGER_KEYWORDS,
      externalAiApproved: env.EXTERNAL_AI_SENDING_APPROVED,
      botToken: env.SLACK_BOT_TOKEN,
      maxFileBytes: env.maxFileSizeBytes,
      maxFiles: env.MAX_FILES_PER_REQUEST,
      maxLawDocuments: env.MAX_LAW_DOCUMENTS,
      concurrency: env.REVIEW_CONCURRENCY,
    },
    logger,
  });

  registerListeners(app, { handler, slack, feedbackLog: new JsonlWriter(join(env.DATA_DIR, 'feedback.jsonl')), logger });
  app.error(async (error) => {
    logger.error({ err: error.message, code: error.code }, 'slack app error');
  });

  await app.start();
  logger.info(
    { model: env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT, lawDocuments: law.count, socketMode: env.SLACK_SOCKET_MODE, port: env.SLACK_SOCKET_MODE ? undefined : env.PORT },
    '⚡️ creative compliance bot started',
  );
  if (!env.EXTERNAL_AI_SENDING_APPROVED) {
    logger.warn('EXTERNAL_AI_SENDING_APPROVED=false のため、審査依頼には「実行できません」と返します');
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal, pendingReviews: handler.pending }, 'shutting down');
    await app.stop().catch(() => undefined);
    // 実行中の審査が終わるまで最大 3 分待つ（途中で止まった依頼は、利用者が「再審査」と書けばやり直せる）
    await Promise.race([handler.idle(), new Promise((r) => setTimeout(r, 180_000))]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  logger.fatal({ err: e instanceof Error ? e.message : String(e) }, 'failed to start');
  process.exit(1);
});
