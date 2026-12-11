import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/knowledge/clientConfig.js';
import { Reviewer } from '../src/review/reviewer.js';
import { ReviewHandler, type HandlerConfig } from '../src/slack/handler.js';
import { UserFacingError } from '../src/util/errors.js';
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

function setup(
  o: {
    config?: Partial<HandlerConfig>;
    llm?: MockLlm;
    configDir?: string;
    loadConfigError?: Error;
    lp?: ConstructorParameters<typeof ReviewHandler>[0]['lp'];
    video?: ConstructorParameters<typeof ReviewHandler>[0]['video'];
    report?: ConstructorParameters<typeof ReviewHandler>[0]['report'];
    fetchFn?: typeof fetch;
  } = {},
) {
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
      image: { maxBytes: 1024, maxCount: 5 },
      video: null,
      maxLpUrls: 0,
      maxLawDocuments: 5,
      concurrency: 1,
      ...o.config,
    },
    logger: silentLogger,
    fetchFn: o.fetchFn ?? fetchFn,
    lp: o.lp ?? null,
    video: o.video ?? null,
    report: o.report ?? null,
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
    expect(s.slack.posts[1]!.msg.text).toContain('審査結果：リスク高');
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

  describe('LP', () => {
    const fakeLp = (fail?: Error) => {
      const urls: string[] = [];
      return {
        urls,
        capturer: {
          capture: async (url: string, label: string) => {
            urls.push(url);
            if (fail) throw fail;
            return {
              lp: { label, url, finalUrl: url, title: 'LP', viewport: 'mobile' as const, pageHeight: 800, screenshots: [{ fromY: 0, toY: 780, mediaType: 'image/jpeg' as const, base64: 'S' }], text: 'LP本文', textTruncated: false },
              notes: ['LP1: ページが長いため…'],
            };
          },
        },
      };
    };

    it('本文の URL を LP として取得し、画像・コピーと一緒に審査する', async () => {
      const lp = fakeLp();
      const t = setup({ lp: lp.capturer, config: { maxLpUrls: 2 } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェック <https://lp.example.com/a|LP>\n今だけ半額', files: [image()] }));
      expect(lp.urls).toEqual(['https://lp.example.com/a']);
      const text = textOf(t.llm.calls[0]!.content);
      expect(text).toContain('LP本文');
      expect(text).toContain('今だけ半額');
      expect(text).not.toContain('https://lp.example.com/a|LP');
      expect(t.slack.posts[0]!.msg.text).toContain('LP 1件');
      expect(t.slack.updates.at(-1)!.msg.text).toContain('ページが長いため');
      expect(t.reviewLog[0]).toMatchObject({ lps: 1 });
    });

    it('LP だけの依頼も受け付ける。取得できなければ理由を出す', async () => {
      const t = setup({ lp: fakeLp(new UserFacingError('LP1: LP を開けませんでした（HTTP 404）。')).capturer, config: { maxLpUrls: 2 } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェック <https://lp.example.com/404>', files: [] }));
      expect(t.llm.calls).toHaveLength(0);
      const last = t.slack.updates.at(-1)!.msg.text;
      expect(last).toContain('HTTP 404');
      expect(last).toContain('審査できる素材がありません');
    });

    it('LP の取得が無効なら、URL は審査していないと伝える', async () => {
      await send(s.handler, s.slack.userMessage({ text: '薬事チェック <https://lp.example.com/a>\n今だけ半額', files: [] }));
      expect(s.llm.calls).toHaveLength(1);
      expect(s.slack.updates.at(-1)!.msg.text).toContain('LP の取得が設定されていない');
    });
  });

  describe('動画', () => {
    const MP4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 1, 2, 3]);
    const videoFile: SlackFileMeta = { id: 'FV', name: 'ad.mp4', mimetype: 'video/mp4', size: MP4.byteLength, url_private_download: 'https://files.slack.com/files-pri/T1-FV/download/ad.mp4' };
    const fetchByType = (async (url: string) => {
      const res = new Response(url.endsWith('.mp4') ? MP4 : PNG_BYTES);
      Object.defineProperty(res, 'url', { value: url });
      return res;
    }) as unknown as typeof fetch;

    it('添付の動画をコマと書き起こしにして審査に渡す', async () => {
      const processed: { label: string; head: string }[] = [];
      const video = {
        process: async (path: string, label: string) => {
          const { readFile } = await import('node:fs/promises');
          processed.push({ label, head: (await readFile(path)).subarray(4, 8).toString() });
          return {
            video: { label, durationSec: 5, frames: [{ atSec: 0, mediaType: 'image/jpeg' as const, base64: 'F' }], audio: { status: 'not_configured' as const } },
            notes: [`${label}: 音声の文字起こしが設定されていないため、ナレーションは審査していません`],
          };
        },
      };
      const t = setup({ video, fetchFn: fetchByType, config: { video: { maxBytes: 1000, maxCount: 2 } } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェック', files: [videoFile, image()] }));
      expect(processed).toEqual([{ label: '動画1: ad.mp4', head: 'ftyp' }]);
      const content = t.llm.calls[0]!.content;
      expect(content.filter((c) => c.type === 'image')).toHaveLength(2);
      expect(textOf(content)).toContain('【動画1: ad.mp4 0:00 のコマ】');
      expect(t.slack.posts[0]!.msg.text).toContain('画像 1枚｜動画 1本');
      expect(t.slack.updates.at(-1)!.msg.text).toContain('ナレーションは審査していません');
      expect(t.reviewLog[0]).toMatchObject({ videos: [{ seconds: 5, frames: 1, audio: 'not_configured' }] });
    });

    it('動画の拡張子でも中身が動画でなければ取り込まない', async () => {
      const fake = (async (url: string) => {
        const res = new Response('<html>login</html>');
        Object.defineProperty(res, 'url', { value: url });
        return res;
      }) as unknown as typeof fetch;
      const t = setup({ video: { process: async () => Promise.reject(new Error('should not be called')) }, fetchFn: fake, config: { video: { maxBytes: 1000, maxCount: 2 } } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェック\n今だけ半額', files: [videoFile] }));
      expect(t.slack.updates.at(-1)!.msg.text).toContain('動画ファイルとして認識できませんでした');
      expect(t.llm.calls).toHaveLength(1); // コピーだけで審査は続ける
    });
  });

  describe('審査レポート（PDF）', () => {
    const renderer = () => {
      const htmls: string[] = [];
      return { htmls, render: async (html: string) => (htmls.push(html), Buffer.from('%PDF-1.7 fake')) };
    };

    it('結果のあとに、レポートを同じスレッドへ添付してログに残す', async () => {
      const r = renderer();
      const t = setup({ report: r });
      const msg = t.slack.userMessage({ text: '薬事チェックお願いします\nシミが消える美容液', files: [image()] });
      await send(t.handler, msg);

      expect(t.slack.uploads).toHaveLength(1);
      const up = t.slack.uploads[0]!;
      expect(up.threadTs).toBe(msg.ts);
      expect(up.file.filename).toMatch(/^yakuji-report_\d{8}-\d{4}\.pdf$/);
      expect(up.file.title).toBe('薬事チェックレポート（リスク高）');
      expect(up.file.bytes.toString()).toContain('%PDF');
      expect(r.htmls[0]).toContain('サンプル化粧品株式会社'); // 審査対象（クライアント名）
      expect(r.htmls[0]).toContain('守りの表現');
      expect(t.reviewLog[0]).toMatchObject({ report: 'attached' });
      expect(t.slack.updates.at(-1)!.msg.text).toContain('審査が完了しました');
    });

    it('files:write がなければ、結果は返したうえで受付メッセージに理由を出す', async () => {
      const t = setup({ report: renderer() });
      t.slack.uploadError = Object.assign(new Error('An API error occurred: missing_scope'), { data: { error: 'missing_scope' } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェックお願いします\nシミが消える美容液', files: [image()] }));

      expect(t.slack.posts[1]!.msg.text).toContain('審査結果');
      const ack = JSON.stringify(t.slack.updates.at(-1)!.msg.blocks);
      expect(ack).toContain('files:write');
      expect(ack).toContain('審査が完了しました');
      expect(t.reviewLog[0]).toMatchObject({ report: 'no_permission' });
    });

    it('PDF の作成に失敗しても、審査は完了扱いにする', async () => {
      const t = setup({ report: { render: async () => Promise.reject(new Error('chromium crashed')) } });
      await send(t.handler, t.slack.userMessage({ text: '薬事チェックお願いします\nシミが消える美容液', files: [image()] }));
      expect(t.slack.uploads).toEqual([]);
      expect(JSON.stringify(t.slack.updates.at(-1)!.msg.blocks)).toContain('レポート（PDF）を作成できませんでした');
      expect(t.reviewLog[0]).toMatchObject({ report: 'failed' });
    });

    it('結果を返したら完了にし、レポートの作成中に停止しても「中断」にしない', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const t = setup({ report: { render: async () => (await gate, Buffer.from('%PDF-1.7')) } });
      await t.handler.handleMessage(t.slack.userMessage({ text: '薬事チェックお願いします\nシミが消える美容液', files: [image()] }));
      // 結果の投稿と「完了」の更新が済むまで待つ（レポートは gate で止まっている）
      for (let i = 0; i < 100 && !t.slack.updates.some((u) => u.msg.text.includes('審査が完了しました')); i++) await new Promise((r) => setTimeout(r, 5));
      expect(t.slack.posts.some((p) => p.msg.text.includes('審査結果'))).toBe(true);
      await t.handler.shutdown(10);
      expect(JSON.stringify(t.slack.updates.at(-1)!.msg)).not.toContain('中断');
      release();
      await t.handler.idle();
      expect(t.slack.uploads).toHaveLength(1);
    });

    it('レポートを使わない設定なら添付しない', async () => {
      await send(s.handler, s.slack.userMessage({ text: '薬事チェックお願いします\nシミが消える美容液', files: [image()] }));
      expect(s.slack.uploads).toEqual([]);
      expect(s.reviewLog[0]).toMatchObject({ report: 'off' });
    });

    it('Bot 自身の投稿（PDF の添付など）には反応しない', async () => {
      const msg = s.slack.userMessage({ text: '薬事チェックお願いします', files: [image('report.pdf')], userId: BOT.userId });
      await send(s.handler, msg);
      expect(s.slack.posts).toEqual([]);
      expect(s.llm.calls).toEqual([]);
    });
  });
});
