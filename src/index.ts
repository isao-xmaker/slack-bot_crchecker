import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from './config/env.js';
import { anthropicFilesApi } from './knowledge/anthropicFiles.js';
import { loadConfig } from './knowledge/clientConfig.js';
import { LawLibrary } from './knowledge/lawLibrary.js';
import { PlaywrightLpCapturer } from './lp/capture.js';
import { ChromiumPdfRenderer } from './report/pdf.js';
import { announce } from './announce/announcer.js';
import { loadReleaseNotes, USAGE_URL } from './announce/releaseNotes.js';
import { chromiumAvailable, ffmpegAvailable } from './features.js';
import { OpenAiTranscriber } from './media/transcribe.js';
import { VideoProcessor } from './media/video.js';
import { ClaudeLlmClient } from './review/llm.js';
import { Reviewer } from './review/reviewer.js';
import { WebClient } from '@slack/web-api';
import { createSlackApp } from './slack/app.js';
import { AppTokenManager } from './slack/appToken.js';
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

  // App-Level Token が 12時間で失効する種類なら、起動時に更新し、以後も失効前に自動で更新する
  let appToken: AppTokenManager | undefined;
  if (env.SLACK_SOCKET_MODE && env.SLACK_APP_TOKEN) {
    const oauth = new WebClient();
    appToken = new AppTokenManager({
      initialToken: env.SLACK_APP_TOKEN,
      refreshToken: env.SLACK_APP_REFRESH_TOKEN,
      storePath: join(env.DATA_DIR, 'slack-app-token.json'),
      refresh: (refreshToken) =>
        oauth.oauth.v2.access({
          client_id: env.SLACK_CLIENT_ID!,
          client_secret: env.SLACK_CLIENT_SECRET!,
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      logger,
    });
    try {
      await appToken.start();
    } catch (e) {
      throw new Error(
        `Slack の App-Level Token を更新できませんでした（SLACK_APP_REFRESH_TOKEN・SLACK_CLIENT_ID・SLACK_CLIENT_SECRET を確認してください。Refresh Token は一度使うと無効になるため、作り直しが必要な場合があります）: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  const app = createSlackApp(env, appToken);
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

  // 動画：ffmpeg が使えるときだけ有効にする（使えなければ画像・コピー・LP だけで動く）
  let video: VideoProcessor | null = null;
  if (env.MAX_VIDEOS_PER_REQUEST > 0) {
    if (await ffmpegAvailable(env.FFMPEG_PATH)) {
      const transcriber =
        env.TRANSCRIBE_PROVIDER === 'openai'
          ? new OpenAiTranscriber({ apiKey: env.OPENAI_API_KEY!, model: env.TRANSCRIBE_MODEL, language: 'ja' })
          : null;
      video = new VideoProcessor(
        { ffmpegPath: env.FFMPEG_PATH, maxSeconds: env.VIDEO_MAX_SECONDS, maxFrames: env.VIDEO_MAX_FRAMES, frameLongEdge: 1280, transcriber },
        logger,
      );
      if (!transcriber) logger.warn('TRANSCRIBE_PROVIDER=none のため、動画のナレーション（音声）は審査しません');
    } else {
      logger.warn({ ffmpeg: env.FFMPEG_PATH }, 'ffmpeg が見つからないため、動画は受け付けません（ffmpeg をインストールするか FFMPEG_PATH を設定してください）');
    }
  }

  // LP とレポート（PDF）：ヘッドレスブラウザ（Chromium）が起動できるときだけ有効にする
  const chromium = env.MAX_LP_URLS > 0 || env.REPORT_PDF ? await chromiumAvailable(env.CHROMIUM_PATH) : null;
  let lp: PlaywrightLpCapturer | null = null;
  if (env.MAX_LP_URLS > 0 && chromium) {
    if (chromium.ok) {
      lp = new PlaywrightLpCapturer(
        { viewport: env.LP_VIEWPORT, maxScreenshots: env.LP_MAX_SCREENSHOTS, maxTextChars: env.LP_MAX_TEXT_CHARS, chromiumPath: env.CHROMIUM_PATH },
        logger,
      );
    } else {
      logger.warn(
        { err: chromium.reason },
        'Chromium を起動できないため、LP は受け付けません（npx playwright install chromium を実行するか CHROMIUM_PATH を設定してください）',
      );
    }
  }

  let report: ChromiumPdfRenderer | null = null;
  if (env.REPORT_PDF && chromium) {
    if (chromium.ok) report = new ChromiumPdfRenderer({ chromiumPath: env.CHROMIUM_PATH }, logger);
    else logger.warn({ err: chromium.reason }, 'Chromium を起動できないため、審査レポート（PDF）は添付しません');
  }

  const handler = new ReviewHandler({
    slack,
    reviewer: new Reviewer(new ClaudeLlmClient(env.ANTHROPIC_API_KEY), { model: env.CLAUDE_MODEL, effort: env.CLAUDE_EFFORT }),
    loadConfig: () => loadConfig(env.CONFIG_DIR),
    law,
    reviewLog: new JsonlWriter(join(env.DATA_DIR, 'reviews.jsonl')),
    video,
    lp,
    report,
    config: {
      reviewChannelIds: env.SLACK_REVIEW_CHANNEL_IDS,
      triggerKeywords: env.SLACK_TRIGGER_KEYWORDS,
      externalAiApproved: env.EXTERNAL_AI_SENDING_APPROVED,
      botToken: env.SLACK_BOT_TOKEN,
      image: { maxBytes: env.maxFileSizeBytes, maxCount: env.MAX_FILES_PER_REQUEST },
      video: video ? { maxBytes: Math.floor(env.VIDEO_MAX_SIZE_MB * 1024 * 1024), maxCount: env.MAX_VIDEOS_PER_REQUEST } : null,
      maxLpUrls: lp ? env.MAX_LP_URLS : 0,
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
    {
      model: env.CLAUDE_MODEL,
      effort: env.CLAUDE_EFFORT,
      lawDocuments: law.count,
      video: video ? (env.TRANSCRIBE_PROVIDER === 'openai' ? `on（音声: ${env.TRANSCRIBE_MODEL}）` : 'on（音声なし）') : 'off',
      lp: lp ? `on（${env.LP_VIEWPORT}）` : 'off',
      report: report ? 'on（PDF）' : 'off',
      socketMode: env.SLACK_SOCKET_MODE, port: env.SLACK_SOCKET_MODE ? undefined : env.PORT },
    '⚡️ creative compliance bot started',
  );
  if (!env.EXTERNAL_AI_SENDING_APPROVED) {
    logger.warn('EXTERNAL_AI_SENDING_APPROVED=false のため、審査依頼には「実行できません」と返します');
  }

  // release-notes/ の新しいお知らせを、Bot が参加しているチャンネルに投稿する（各チャンネル 1 回だけ。失敗しても動作は続ける）
  if (env.ANNOUNCE_UPDATES) {
    void (async () => {
      const r = await announce(
        slack,
        {
          notes: loadReleaseNotes(env.RELEASE_NOTES_DIR),
          features: { review: env.EXTERNAL_AI_SENDING_APPROVED, video: !!video, lp: !!lp, transcription: !!video && env.TRANSCRIBE_PROVIDER !== 'none', report: !!report },
          maxAgeDays: env.ANNOUNCE_MAX_AGE_DAYS,
          fallbackChannels: [...env.SLACK_REVIEW_CHANNEL_IDS, ...Object.keys(initial.channels)],
          usageUrl: USAGE_URL,
        },
        logger,
      );
      if (r.posted.length + r.failed.length + r.skipped.length > 0) {
        logger.info({ posted: r.posted, failed: r.failed, skipped: r.skipped }, 'announcements');
      }
    })().catch((e) => logger.error({ err: e instanceof Error ? e.message : String(e) }, 'お知らせの投稿に失敗しました'));
  }

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal, pendingReviews: handler.pending }, 'shutting down');
    appToken?.stop();
    await app.stop().catch(() => undefined);
    // 実行中の審査を SHUTDOWN_GRACE_SECONDS まで待ち、終わらなかったものは「中断」と知らせてから終了する
    await handler.shutdown(env.SHUTDOWN_GRACE_SECONDS * 1000);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  logger.fatal({ err: e instanceof Error ? e.message : String(e) }, 'failed to start');
  process.exit(1);
});
