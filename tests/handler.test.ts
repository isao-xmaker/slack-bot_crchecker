import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/knowledge/clientConfig.js';
import { Reviewer } from '../src/review/reviewer.js';
import { ReviewHandler, type HandlerConfig } from '../src/slack/handler.js';
import type { SlackFileMeta } from '../src/slack/fileValidation.js';
import { exampleConfigDir, MockLlm, PNG_BYTES, reviewFinding, reviewResult, silentLogger, textOf } from './helpers/fixtures.js';
import { BOT, FakeSlack } from './helpers/fakeSlack.js';

const META_CH = 'C0123456789'; // 設定例: クライアント sample / 商品 ホワイトセラム（医薬部外品）/ 媒体 Meta
const CLIENT_CH = 'C0987654321'; // 設定例: クライアント sample のみ（区分なし）

const image = (name = 'banner.png'): SlackFileMeta => ({
  id: `F_${name}`,
  name,
  mimetype: 'image/png',
  filetype: 'png',
  size: PNG_BYTES.byteLength,
  url_private_download: `https://files.slack.com/files-pri/T1-F1/download/${name}`,
});

const fetchFn = (async (url: string) => {
  const res = new Response(PNG_BYTES);
  Object.defineProperty(res, 'url', { value: url });
  return res;
}) as unknown as typeof fetch;

function setup(o: { config?: Partial<HandlerConfig>; llm?: MockLlm; configDir?: string; loadConfigError?: Error } = {}) {
  const slack = new FakeSlack();
  const llm = o.llm ?? new MockLlm({ review: reviewResult() });
  const dir = o.configDir ?? exampleConfigDir();
  const reviewLog: Record<string, unknown>[] = [];
  const handler = new ReviewHandler({
    slack,
    reviewer: new Reviewer(llm, { model: 'model-x' }),
    loadConfig: () => {
      if (o.loadConfigError) throw o.loadConfigError;
      return loadConfig(dir);
    },
    law: { select: () => [] },
    reviewLog: { append: async (r) => void reviewLog.push(r) },
    config: {
      reviewChannelIds: [META_CH, CLIENT_CH],
      triggerKeywords: ['薬事チェック'],
      externalAiApproved: true,
      botToken: 'xoxb-test',
      maxFileBytes: 1024,
      maxFiles: 5,
      maxLawDocuments: 5,
      concurrency: 1,
      ...o.config,
    },
    logger: silentLogger,
    fetchFn,
  });
  return { slack, llm, handler, reviewLog };
}

async function send(h: ReviewHandler, msg: Parameters<ReviewHandler['handleMessage']>[0]) {
  await h.handleMessage(msg);
  await h.idle();
}

describe('ReviewHandler', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('依頼語のない投稿・対象外チャンネルは無視する', async () => {
    await send(s.handler, s.slack.userMessage({ text: '今日の会議は15時から', files: [image()] }));
    await send(s.handler, s.slack.userMessage({ channelId: 'C_OTHER', text: '薬事チェックお願いします', files: [image()] }));
    expect(s.slack.posts).toEqual([]);
    expect(s.llm.calls).toEqual([]);
  });

  it('チャンネルの既定値で審査し、受付 → 結果 → 完了 をスレッドに出してログを残す', async () => {
    const msg = s.slack.userMessage({ text: '薬事チェックお願いします\n今だけ半額！シミが消える美容液', files: [image()] });
    await send(s.handler, msg);

    expect(s.llm.calls).toHaveLength(1);
    const call = s.llm.calls[0]!;
    expect(call.content.filter((c) => c.type === 'image')).toHaveLength(1);
    const text = textOf(call.content);
    expect(text).toContain('サンプル化粧品株式会社');
    expect(text).toContain('医薬部外品（quasi_drug）');
    expect(text).toContain('今だけ半額！シミが消える美容液');
    expect(text).toContain('Meta広告のビフォーアフター'); // 媒体限定ルール

    expect(s.slack.posts.every((p) => p.threadTs === msg.ts)).toBe(true);
    expect(s.slack.posts[0]!.msg.text).toContain('審査を受け付けました');
    expect(s.slack.posts[1]!.msg.text).toContain('審査結果：高リスク');
    expect(s.slack.updates.at(-1)!.msg.text).toContain('審査が完了しました');
    expect(s.reviewLog[0]).toMatchObject({ client: 'sample', product: 'ホワイトセラム', category: 'quasi_drug', media: 'Meta', revision: 1, overall_risk: 'high' });
  });

  it('同じ投稿を二重に受け付けない（Slack の再送対策）', async () => {
    const msg = s.slack.userMessage({ text: '薬事チェック', files: [image()] });
    await send(s.handler, msg);
    await send(s.handler, msg);
    expect(s.llm.calls).toHaveLength(1);
  });

  it('区分が分からなければ審査せずに尋ね、スレッドで区分を答えると元の素材で審査する', async () => {
    const root = s.slack.userMessage({ channelId: CLIENT_CH, text: '薬事チェックお願いします\nシミが消える', files: [image()] });
    await send(s.handler, root);
    expect(s.llm.calls).toHaveLength(0);
    expect(s.slack.posts[0]!.msg.text).toContain('商材区分が分からない');

    await send(s.handler, s.slack.userMessage({ channelId: CLIENT_CH, threadTs: root.ts, text: '区分：化粧品' }));
    expect(s.llm.calls).toHaveLength(1);
    const text = textOf(s.llm.calls[0]!.content);
    expect(text).toContain('化粧品（cosmetics）');
    expect(text).toContain('シミが消える');
    expect(s.llm.calls[0]!.content.some((c) => c.type === 'image')).toBe(true);
  });

  it('認識できない区分は、その値を示して聞き直す', async () => {
    await send(s.handler, s.slack.userMessage({ text: '薬事チェック\n区分：食べ物', files: [image()] }));
    expect(s.llm.calls).toHaveLength(0);
    expect(s.slack.posts[0]!.msg.text).toContain('「食べ物」');
  });

  it('「区分：不明」なら判定保留つきで審査する', async () => {
    await send(s.handler, s.slack.userMessage({ channelId: CLIENT_CH, text: '薬事チェック\n区分：不明', files: [image()] }));
    expect(s.llm.calls).toHaveLength(1);
    expect(s.reviewLog[0]!.category).toBe('unknown');
  });

  it('結果スレッドに修正版を投稿すると、前回の指摘を渡して再審査する', async () => {
    const root = s.slack.userMessage({ text: '薬事チェック\nシミが消える', files: [image()] });
    await send(s.handler, root);

    await send(s.handler, s.slack.userMessage({ threadTs: root.ts, text: '修正版です', files: [image('v2.png')] }));
    expect(s.llm.calls).toHaveLength(2);
    const text = textOf(s.llm.calls[1]!.content);
    expect(text).toContain('前回の審査結果');
    expect(text).toContain('#1〜#1');
    expect(text).toContain('シミが消える'); // 画像だけ差し替えた場合、コピーは前回のものを使う
    expect(s.reviewLog[1]).toMatchObject({ revision: 2 });
    expect(s.slack.posts.some((p) => p.msg.text.includes('第2版'))).toBe(true);
  });

  it('Bot が関わっていないスレッドの返信は、スレッドを読まずに無視する', async () => {
    const root = s.slack.userMessage({ text: '雑談' });
    await send(s.handler, s.slack.userMessage({ threadTs: root.ts, text: 'いいですね' }));
    expect(s.slack.repliesCalls).toBe(0);
    await send(s.handler, s.slack.userMessage({ threadTs: root.ts, text: '画像です', files: [image()] }));
    expect(s.slack.repliesCalls).toBe(1);
    expect(s.slack.posts).toEqual([]);
  });

  it('外部AI送信が未承認なら、審査せずに理由を返す', async () => {
    const t = setup({ config: { externalAiApproved: false } });
    await send(t.handler, t.slack.userMessage({ text: '薬事チェック', files: [image()] }));
    expect(t.llm.calls).toHaveLength(0);
    expect(t.slack.posts[0]!.msg.text).toContain('EXTERNAL_AI_SENDING_APPROVED');
  });

  it('設定ファイルの誤りは審査せずに知らせる', async () => {
    const { ConfigError } = await import('../src/knowledge/clientConfig.js');
    const t = setup({ loadConfigError: new ConfigError('clients/a.yml: <!channel> 誤り') });
    await send(t.handler, t.slack.userMessage({ text: '薬事チェック', files: [image()] }));
    expect(t.llm.calls).toHaveLength(0);
    expect(t.slack.posts[0]!.msg.text).toContain('設定ファイルに誤り');
    expect(t.slack.posts[0]!.msg.text).not.toContain('<!channel>');
  });

  it('AI の呼び出しに失敗したら、受付メッセージを ❌ に更新する', async () => {
    const t = setup({ llm: new MockLlm({ review: new Error('overloaded') }) });
    await send(t.handler, t.slack.userMessage({ text: '薬事チェック', files: [image()] }));
    expect(t.slack.updates.at(-1)!.msg.text).toContain('❌');
    expect(t.slack.updates.at(-1)!.msg.text).toContain('再審査');
    expect(t.reviewLog).toEqual([]);
  });

  it('登録のない商品を指定したら、その旨を伝えて商品情報なしで審査する', async () => {
    await send(s.handler, s.slack.userMessage({ channelId: CLIENT_CH, text: '薬事チェック\n区分：化粧品\n商品：ない商品', files: [image()] }));
    expect(s.slack.posts[0]!.msg.text).toContain('⚠️ 商品「ない商品」');
    expect(s.slack.posts[0]!.msg.text).not.toContain('取り込めなかった');
    expect(textOf(s.llm.calls[0]!.content)).toContain('商品が特定されていない');
  });

  it('Bot が関わっていないスレッドでメンションされたら、親投稿の画像とコピーで審査する（他の返信は使わない）', async () => {
    const root = s.slack.userMessage({ text: '新しいバナー案です\nシミ対策美容液', files: [image()] });
    s.slack.userMessage({ threadTs: root.ts, text: '雑談：今日は暑いですね' });
    await send(s.handler, s.slack.userMessage({ threadTs: root.ts, text: `<@${BOT.userId}> 薬事チェックお願いします` }));
    expect(s.llm.calls).toHaveLength(1);
    const text = textOf(s.llm.calls[0]!.content);
    expect(text).toContain('シミ対策美容液');
    expect(text).not.toContain('今日は暑い');
    expect(s.llm.calls[0]!.content.some((c) => c.type === 'image')).toBe(true);
  });

  it('メンションで使い方を返す。素材がない依頼にも使い方を返す', async () => {
    await send(s.handler, s.slack.userMessage({ text: `<@${BOT.userId}> 使い方` }));
    expect(s.slack.posts[0]!.msg.text).toContain('使い方');
    await send(s.handler, s.slack.userMessage({ text: `<@${BOT.userId}> 薬事チェックお願いします` }));
    expect(s.slack.posts[1]!.msg.text).toContain('見つかりませんでした');
    expect(s.llm.calls).toHaveLength(0);
  });

  it('画像の取り込みに失敗しても、コピーがあればコピーだけで審査する', async () => {
    await send(s.handler, s.slack.userMessage({ text: '薬事チェック\n今だけ半額', files: [{ ...image(), url_private_download: 'https://evil.example.com/x.png' }] }));
    expect(s.llm.calls).toHaveLength(1);
    expect(s.llm.calls[0]!.content.some((c) => c.type === 'image')).toBe(false);
    expect(s.slack.updates.at(-1)!.msg.text).toContain('取り込めなかったファイル');
  });

  it('審査結果の指摘がクライアントの禁止キーワードを見落としていたら補う', async () => {
    const t = setup({ llm: new MockLlm({ review: reviewResult({ image_texts: [], findings: [reviewFinding({ quoted_text: 'x', reason: 'y' })] }) }) });
    await send(t.handler, t.slack.userMessage({ text: '薬事チェック\n業界最安値', files: [] }));
    expect(JSON.stringify(t.slack.posts)).toContain('最安値');
    expect((t.reviewLog[0]!.findings as unknown[]).length).toBe(2);
  });

  it('停止時に終わらなかった審査（待機中を含む）は、受付メッセージを「中断」に書き換える', async () => {
    const t = setup({ llm: new MockLlm({}) });
    // 終わらない AI 呼び出しを再現する
    (t.llm as unknown as { structured: () => Promise<never> }).structured = () => new Promise<never>(() => undefined);
    await t.handler.handleMessage(t.slack.userMessage({ text: '薬事チェック', files: [image()] }));
    await t.handler.handleMessage(t.slack.userMessage({ text: '薬事チェック', files: [image('b.png')] })); // 同時実行数1なので待機
    await new Promise((r) => setTimeout(r, 20));
    await t.handler.shutdown(10);
    const interrupted = t.slack.updates.filter((u) => u.msg.text.includes('中断'));
    expect(interrupted).toHaveLength(2);
    expect(interrupted[0]!.msg.text).toContain('再審査');
  });
});
