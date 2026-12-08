import { describe, expect, it } from 'vitest';
import { escapeMrkdwn, extractCopyText, truncate } from '../src/util/text.js';

describe('extractCopyText', () => {
  it('メンションとトリガー語、依頼の定型句を取り除いてコピーだけを残す', () => {
    expect(extractCopyText('<@U123> 薬事チェックお願いします\n今だけ半額！シミ対策美容液', ['薬事チェック'])).toBe(
      '今だけ半額！シミ対策美容液',
    );
  });
  it('依頼語の行に残る「です」等のつなぎ言葉は捨て、同じ行のコピーは残す', () => {
    expect(extractCopyText('修正版です\nシミを防ぐ', ['修正版'])).toBe('シミを防ぐ');
    expect(extractCopyText('薬事チェックをお願いします！', ['薬事チェック'])).toBe('');
    expect(extractCopyText('薬事チェック：今だけ半額', ['薬事チェック'])).toBe('：今だけ半額');
  });
  it('依頼語を含まない行はそのまま残す', () => {
    expect(extractCopyText('です\nシミを防ぐ', ['薬事チェック'])).toBe('です\nシミを防ぐ');
  });
  it('依頼文だけならコピーは空', () => {
    expect(extractCopyText('薬事チェックお願いします', ['薬事チェック'])).toBe('');
  });
});

describe('escapeMrkdwn / truncate', () => {
  it('Slack の制御文字をエスケープする（<!channel> 等の注入防止）', () => {
    expect(escapeMrkdwn('<!channel> & <@U1>')).toBe('&lt;!channel&gt; &amp; &lt;@U1&gt;');
  });
  it('上限を超えたら切り詰める', () => {
    expect(truncate('a'.repeat(10), 5)).toBe('aaaa…');
  });
});
