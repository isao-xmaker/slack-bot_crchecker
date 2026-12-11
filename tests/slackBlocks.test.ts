import { describe, expect, it } from 'vitest';
import { buildResultMessages, BLOCK } from '../src/slack/blocks/result.js';
import { recordFeedback } from '../src/slack/feedback.js';
import { analyzeThread, blocksToText, resolveMaterial, type ThreadMessage } from '../src/slack/thread.js';
import type { ReviewOutput } from '../src/review/reviewer.js';
import { reviewFinding, reviewResult } from './helpers/fixtures.js';
import { BOT } from './helpers/fakeSlack.js';

const output = (findings = [reviewFinding()]): ReviewOutput => ({
  result: reviewResult({ findings }),
  usage: { input: 1, output: 1, total: 2, cacheRead: 0, cacheWrite: 0 },
  model: 'm',
  promptVersion: 'v',
  durationMs: 1000,
  lawDocumentKeys: [],
});
const meta = { revisionNo: 1, target: 'クライアント：A' };

describe('buildResultMessages', () => {
  it('指摘が多くても Block Kit の上限（50ブロック・3000文字）を守る', () => {
    const many = Array.from({ length: 40 }, (_, i) => reviewFinding({ location: `箇所${i}`, reason: 'あ'.repeat(5000), suggestions: ['案'] }));
    const msgs = buildResultMessages(output(many), meta);
    expect(msgs.length).toBeGreaterThan(2);
    for (const m of msgs) {
      expect(m.blocks.length).toBeLessThanOrEqual(50);
      for (const b of m.blocks) {
        const t = (b as { text?: { text?: string } }).text?.text;
        if (t) expect(t.length).toBeLessThanOrEqual(3000);
      }
    }
  });

  it('AI の出力に含まれる Slack の制御文字をエスケープする', () => {
    const msgs = buildResultMessages(output([reviewFinding({ quoted_text: '<!channel> 今すぐ', reason: '<@U999> & co' })]), meta);
    const all = JSON.stringify(msgs);
    expect(all).not.toContain('<!channel>');
    expect(all).toContain('&lt;!channel&gt;');
    expect(all).not.toContain('<@U999>');
  });

  it('リスクの程度と対応の分担を表示し、クライアントに判断を委ねる点をまとめる', () => {
    const msgs = buildResultMessages(
      output([
        reviewFinding(),
        reviewFinding({
          risk: 'caution',
          location: '画像1 中央',
          quoted_text: '満足度98%',
          handling: 'client_decision',
          client_decision_point: '調査概要（対象・人数・時期）を注釈で示せるか',
          if_kept: '調査概要がないと優良誤認と受け取られるおそれ',
        }),
        reviewFinding({ risk: 'low', location: '画像1 下部', handling: 'reference' }),
      ]),
      meta,
    );
    const head = blocksToText(msgs[0]!.blocks);
    expect(head).toContain('総合：リスク高');
    expect(head).toContain('✏️修正を推奨 1・🤝クライアント判断 1・📝参考（任意） 1');
    expect(head).toContain('クライアントにご判断いただきたい点');
    expect(head).toContain('#2（リスク中）調査概要');
    expect(msgs[0]!.blocks.some((b) => b.block_id === BLOCK.section('client'))).toBe(true);
    const detail = blocksToText(msgs[1]!.blocks);
    expect(detail).toContain('#2 リスク中｜🤝 クライアント判断｜画像1 中央');
    expect(detail).toContain('このまま使う場合');
    expect(detail).toContain('#3 リスク低｜📝 参考（任意）');
  });

  it('守り・攻めの言い換え（対応後のリスク・条件つき）と全体リライト案を表示する', () => {
    const msgs = buildResultMessages(output([reviewFinding({ suggestions: ['注釈を本文の近くに置く'] })]), meta);
    const head = blocksToText(msgs[0]!.blocks);
    expect(head).toContain('全体リライト案');
    expect(head).toContain('> メラニンの生成を抑え、シミ・そばかすを防ぐ\n> ※個人の感想です');
    const detail = blocksToText(msgs[1]!.blocks);
    expect(detail).toContain('🛡 守り（対応後 リスク低）：メラニンの生成を抑え');
    expect(detail).toContain('⚔️ 攻め（対応後 リスク低）：紫外線によるシミ・そばかすを防ぐ');
    expect(detail).toContain('※医薬部外品の承認効能の範囲内であること');
    expect(detail).toContain('• 注釈を本文の近くに置く');
  });

  it('クライアント判断の指摘がなければ、そのまとめは出さない', () => {
    const msgs = buildResultMessages(output([reviewFinding()]), meta);
    expect(msgs[0]!.blocks.some((b) => b.block_id === BLOCK.section('client'))).toBe(false);
  });

  it('前回結果を読み返すための block_id を付ける', () => {
    const msgs = buildResultMessages(output([reviewFinding(), reviewFinding()]), meta);
    const ids = msgs.flatMap((m) => m.blocks.map((b) => (b as { block_id?: string }).block_id));
    expect(ids).toContain(BLOCK.head);
    expect(ids).toContain(BLOCK.finding(1));
    expect(ids).toContain(BLOCK.finding(2));
  });
});

describe('analyzeThread / resolveMaterial', () => {
  const botMsg = (ts: string, blocks: unknown[]): ThreadMessage => ({ ts, user: BOT.userId, botId: BOT.botId, text: '', files: [], blocks });

  it('Bot の直近の審査結果を前回結果として取り出す（指摘件数は最大の番号）', () => {
    const r1 = buildResultMessages(output([reviewFinding({ location: '旧' })]), meta);
    const r2 = buildResultMessages(output([reviewFinding({ location: '新A' }), reviewFinding({ location: '新B' })]), { revisionNo: 2, target: 'x' });
    const thread: ThreadMessage[] = [
      { ts: '1', user: 'U1', text: '依頼', files: [] },
      ...r1.map((m, i) => botMsg(`2.${i}`, m.blocks)),
      { ts: '3', user: 'U1', text: '修正版', files: [] },
      ...r2.map((m, i) => botMsg(`4.${i}`, m.blocks)),
      // 他の Bot の投稿は無視する
      { ts: '5', user: 'UOTHER', botId: 'BOTHER', text: '', files: [], blocks: r1[0]!.blocks },
    ];
    const s = analyzeThread(thread, BOT);
    expect(s.rounds).toBe(2);
    expect(s.previous!.findingCount).toBe(2);
    expect(s.previous!.text).toContain('新A');
    expect(s.previous!.text).not.toContain('旧');
  });

  it('Bot が受付メッセージしか出していないスレッドは、Bot が関わっているが結果はない', () => {
    const s = analyzeThread([{ ts: '1', user: 'U1', text: 'a', files: [] }, botMsg('2', [{ type: 'section', text: { type: 'mrkdwn', text: '区分を教えて' } }])], BOT);
    expect(s).toEqual({ hasBotActivity: true, rounds: 0, previous: null });
  });

  it('画像・コピー・区分は、それぞれ最後に指定されたものを使う', () => {
    const file = { id: 'F1', name: 'a.png' };
    const m = resolveMaterial(
      [
        { ts: '1', user: 'U1', text: '<@UBOT> 薬事チェックお願いします\n区分：化粧品\nシミが消える', files: [file] },
        { ts: '2', user: 'U1', text: '修正版です\nシミを防ぐ', files: [] },
        { ts: '3', user: 'U1', text: '区分：医薬部外品', files: [] },
      ],
      ['薬事チェック'],
      'UBOT',
    );
    expect(m.files).toEqual([file]);
    expect(m.copy).toBe('シミを防ぐ');
    expect(m.categorySpec).toMatchObject({ code: 'quasi_drug' });
  });

  it('blocksToText は Slack のエスケープを戻す', () => {
    expect(blocksToText([{ type: 'section', text: { type: 'mrkdwn', text: '&lt;a&gt; &amp;' } }])).toBe('<a> &');
  });
});

describe('recordFeedback', () => {
  it('指摘の本文と一緒にフィードバックを記録する', async () => {
    const msgs = buildResultMessages(output([reviewFinding({ quoted_text: '最安値' })]), meta);
    const log: Record<string, unknown>[] = [];
    const reply = await recordFeedback(
      { value: 'over_detection|1', userId: 'U1', channelId: 'C1', messageTs: '2', threadTs: '1', blocks: msgs.flatMap((m) => m.blocks) },
      { append: async (r) => void log.push(r) },
    );
    expect(reply).toContain('過剰判定');
    expect(log[0]).toMatchObject({ verdict: 'over_detection', seq: 1, user: 'U1' });
    expect(String(log[0]!.finding)).toContain('最安値');
  });

  it('不正な値は記録しない', async () => {
    const log: unknown[] = [];
    const sink = { append: async (r: Record<string, unknown>) => void log.push(r) };
    for (const value of ['toString|1', 'valid|0', 'valid|x', 'nothing']) {
      expect(await recordFeedback({ value, userId: 'U1', channelId: null, messageTs: null, threadTs: null, blocks: [] }, sink)).toBeNull();
    }
    expect(log).toEqual([]);
  });
});
