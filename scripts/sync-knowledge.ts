/**
 * 法令・行政ガイドライン（knowledge/documents.json）を Claude の Files API に同期する。
 * Bot も起動時に同じ同期を行うので、普段は実行しなくてよい。内容の確認や、古いファイルの削除に使う。
 *
 *   npm run knowledge:sync               # 差分をアップロード
 *   npm run knowledge:sync -- --dry-run  # 何をするかだけ表示
 *   npm run knowledge:sync -- --prune    # 現行でなくなった・内容が変わった旧ファイルを削除
 *
 * - status=active の資料だけをアップロードする。ファイル名に内容のハッシュを含めるので、内容を変えると新しい版になる
 * - 対応形式: PDF（.pdf）、テキスト（.txt / .md）
 */
import Anthropic from '@anthropic-ai/sdk';
import { anthropicFilesApi } from '../src/knowledge/anthropicFiles.js';
import { LawLibrary } from '../src/knowledge/lawLibrary.js';
import { logger } from '../src/util/logger.js';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const prune = process.argv.includes('--prune');
  const dir = process.env.KNOWLEDGE_DIR ?? 'knowledge';
  // ANTHROPIC_API_KEY が未設定なら `ant auth login` のプロファイルを使う
  const lib = new LawLibrary(dir, anthropicFilesApi(new Anthropic()), logger);
  const r = await lib.sync({ dryRun, prune });

  const show = (label: string, items: string[]) => console.log(`${label}: ${items.length}${items.length ? `\n  ${items.join('\n  ')}` : ''}`);
  console.log(dryRun ? '【dry-run：変更していません】' : '');
  show(dryRun ? 'アップロード予定' : 'アップロード', r.uploaded);
  show('変更なし', r.unchanged);
  show('不要になった旧ファイル', r.stale);
  if (prune) show(dryRun ? '削除予定' : '削除', dryRun ? r.stale : r.deleted);
  else if (r.stale.length > 0) console.log('（旧ファイルを削除するには --prune を付けて実行してください）');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
