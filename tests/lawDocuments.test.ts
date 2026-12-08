import { describe, expect, it } from 'vitest';
import { filterLawDocuments } from '../src/db/repository.js';
import type { KnowledgeDocumentRow } from '../src/db/types.js';

const doc = (over: Partial<KnowledgeDocumentRow>): KnowledgeDocumentRow => ({
  id: over.id ?? 'd',
  doc_key: null,
  doc_type: 'guideline',
  title: over.id ?? 'd',
  issuer: '厚生労働省',
  source_url: null,
  effective_from: null,
  effective_to: null,
  status: 'active',
  applies_to_categories: [],
  anthropic_file_id: 'file_x',
  ...over,
});

const rows = [
  doc({ id: 'common' }),
  doc({ id: 'cosme', applies_to_categories: ['cosmetics'] }),
  doc({ id: 'food', applies_to_categories: ['health_food'] }),
  doc({ id: 'old', status: 'superseded' }),
  doc({ id: 'unsynced', anthropic_file_id: null }),
  doc({ id: 'expired', effective_to: '2000-01-01' }),
];

describe('filterLawDocuments（審査に添付する法令資料の選択）', () => {
  it('現行・登録済み・適用期間内で、商材区分に該当する資料（区分指定なしは共通）だけを返す', () => {
    expect(filterLawDocuments(rows, 'cosmetics', 20).map((d) => d.id)).toEqual(['common', 'cosme']);
  });
  it('商材区分が不明なら、区分を問わず全ての現行資料を候補にする', () => {
    expect(filterLawDocuments(rows, 'unknown', 20).map((d) => d.id)).toEqual(['common', 'cosme', 'food']);
    expect(filterLawDocuments(rows, null, 20).map((d) => d.id)).toEqual(['common', 'cosme', 'food']);
  });
  it('上限件数で打ち切る', () => {
    expect(filterLawDocuments(rows, null, 1)).toHaveLength(1);
  });
});
