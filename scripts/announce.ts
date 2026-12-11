/**
 * release-notes/ のお知らせを、Bot が参加しているチャンネルに投稿する。
 * Bot も起動時に同じことを行うので、普段は実行しなくてよい。投稿先と内容の確認に使う。
 *
 *   npm run announce -- --dry-run   # 投稿先と内容を表示するだけ（投稿しない）
 *   npm run announce                # 投稿する（投稿済みのチャンネルには投稿しない）
 */
import { WebClient } from '@slack/web-api';
import { announce } from '../src/announce/announcer.js';
import { announcementMessage, loadReleaseNotes, USAGE_URL } from '../src/announce/releaseNotes.js';
import { loadEnv } from '../src/config/env.js';
import { chromiumAvailable, ffmpegAvailable } from '../src/features.js';
import { loadConfig } from '../src/knowledge/clientConfig.js';
import { WebClientSlackApi } from '../src/slack/slackApi.js';
import { logger } from '../src/util/logger.js';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const env = loadEnv();
  const notes = loadReleaseNotes(env.RELEASE_NOTES_DIR);
  const video = env.MAX_VIDEOS_PER_REQUEST > 0 && (await ffmpegAvailable(env.FFMPEG_PATH));
  const chromiumOk = env.MAX_LP_URLS > 0 || env.REPORT_PDF ? (await chromiumAvailable(env.CHROMIUM_PATH)).ok : false;
  const lp = env.MAX_LP_URLS > 0 && chromiumOk;
  const report = env.REPORT_PDF && chromiumOk;
  const client = new WebClient(env.SLACK_BOT_TOKEN);
  const channels = loadConfig(env.CONFIG_DIR).channels;

  const r = await announce(
    new WebClientSlackApi(client),
    {
      notes,
      features: { review: env.EXTERNAL_AI_SENDING_APPROVED, video, lp, transcription: video && env.TRANSCRIBE_PROVIDER !== 'none', report },
      maxAgeDays: env.ANNOUNCE_MAX_AGE_DAYS,
      fallbackChannels: [...env.SLACK_REVIEW_CHANNEL_IDS, ...Object.keys(channels)],
      usageUrl: USAGE_URL,
      dryRun,
    },
    logger,
  );

  console.log(dryRun ? '【dry-run：投稿していません】' : '');
  console.log(`投稿先のチャンネル（${r.listedMembership ? 'Bot が参加しているチャンネル' : '権限がないため SLACK_REVIEW_CHANNEL_IDS と channels.yml'}）: ${r.channels.join(', ') || 'なし'}`);
  for (const s of r.skipped) console.log(`投稿しない: ${s.note}（${s.reason}）`);
  for (const p of r.posted) console.log(`${dryRun ? '投稿予定' : '投稿'}: ${p.note} → ${p.channel}`);
  for (const p of r.alreadyPosted) console.log(`投稿済み: ${p.note} → ${p.channel}`);
  for (const f of r.failed) console.log(`失敗: ${f.note} → ${f.channel}（${f.error}${f.error === 'not_in_channel' ? '：Bot がチャンネルに参加していません' : ''}）`);
  if (dryRun) {
    for (const id of new Set(r.posted.map((p) => p.note))) {
      const note = notes.find((n) => n.id === id)!;
      console.log(`\n--- ${id} ---\n${announcementMessage(note, USAGE_URL).text}\n${note.body}`);
    }
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
