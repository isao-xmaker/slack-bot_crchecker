import { describe, expect, it } from 'vitest';
import { normalize, precheckClientRules } from '../src/review/precheck.js';
import { escapeMrkdwn, extractCopyText, truncate } from '../src/util/text.js';
import { material } from './helpers/fixtures.js';
import type { ClientRuleRow } from '../src/db/types.js';

describe('extractCopyText', () => {
  it('メンションとトリガー語、依頼の定型句を取り除いてコピーだけを残す', () => {
    expect(extractCopyText('<@U123> 薬事チェックお願いします\n今だけ半額！シミ対策美容液', ['薬事チェック'])).toBe(
      '今だけ半額！シミ対策美容液',
    );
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

describe('precheckClientRules', () => {
  const rule = (keywords: string[]): ClientRuleRow => ({
    id: 'r1',
    client_id: 'c1',
    product_id: null,
    media: null,
    rule_type: 'prohibited_expression',
    title: '禁止表現',
    body: '',
    keywords,
    severity: 'high',
  });

  it('コピーと画像内テキストの両方からキーワードを検出する', () => {
    const hints = precheckClientRules([rule(['最安値', '消える'])], '業界最安値で販売中', material);
    expect(hints.some((h) => h.includes('最安値') && h.includes('本文コピー'))).toBe(true);
    expect(hints.some((h) => h.includes('消える') && h.includes('画像1'))).toBe(true);
  });

  it('全角・半角や大文字小文字の揺れを吸収する', () => {
    expect(normalize('ＮＯ．１ ｶﾞｲﾄﾞ')).toBe(normalize('no.1ガイド'));
    expect(precheckClientRules([rule(['No.1'])], 'ＮＯ．１獲得', null)).toHaveLength(1);
  });
});
