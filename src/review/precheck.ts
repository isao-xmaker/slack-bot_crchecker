import type { RuleConfig } from '../knowledge/clientConfig.js';

export interface KeywordHit {
  rule: RuleConfig;
  keyword: string;
  where: string;
  text: string;
}

/**
 * クライアント独自ルールのキーワードを、コピーと画像内テキストに対して文字列一致で探す。
 * AI の判断を置き換えるものではなく、見落とし防止に使う。
 */
export function findKeywordHits(rules: RuleConfig[], sources: { where: string; text: string }[]): KeywordHit[] {
  const hits: KeywordHit[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    for (const kw of rule.keywords) {
      const needle = normalize(kw);
      if (needle.length === 0) continue;
      for (const s of sources) {
        if (!normalize(s.text).includes(needle)) continue;
        const key = `${rule.title}|${kw}|${s.where}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ rule, keyword: kw, where: s.where, text: s.text });
      }
    }
  }
  return hits;
}

/** 全角英数・半角カナ・大小文字の揺れを吸収する */
export function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}
