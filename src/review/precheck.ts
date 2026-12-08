import type { ClientRuleRow } from '../db/types.js';
import type { Material } from './schema.js';

/**
 * クライアント独自ルールのキーワードを、コピーと画像内テキストに対して文字列一致で事前検出する。
 * AI の判断を置き換えるものではなく、見落とし防止のヒントとしてチェッカーに渡す。
 */
export function precheckClientRules(rules: ClientRuleRow[], copyText: string | null, material: Material | null): string[] {
  const haystacks: { where: string; text: string }[] = [];
  if (copyText) haystacks.push({ where: '本文コピー', text: copyText });
  for (const a of material?.assets ?? []) {
    for (const t of a.texts) haystacks.push({ where: `${a.label} ${t.position}`, text: t.text });
  }

  const hints: string[] = [];
  for (const rule of rules) {
    for (const kw of rule.keywords) {
      const needle = normalize(kw);
      if (needle.length === 0) continue;
      for (const h of haystacks) {
        if (normalize(h.text).includes(needle)) {
          hints.push(`「${kw}」が ${h.where} に含まれる → ルール「${rule.title}」（${rule.rule_type}）`);
        }
      }
    }
  }
  return [...new Set(hints)];
}

/** 全角英数・半角カナ・大小文字の揺れを吸収する */
export function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}
