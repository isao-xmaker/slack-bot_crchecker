import { normalize } from '../review/precheck.js';

/** 商材区分。区分によって適用される法令・基準が変わる */
export interface Category {
  code: string;
  name: string;
  /** 依頼文の「区分：○○」で受け付ける別名 */
  aliases: string[];
  /** 主に確認する法令・制度（AI へのヒント） */
  applicableRules: string[];
}

export const CATEGORIES: readonly Category[] = [
  {
    code: 'health_food',
    name: '健康食品（いわゆる健康食品）',
    aliases: ['健康食品', 'いわゆる健康食品', 'サプリ', 'サプリメント'],
    applicableRules: ['医薬品医療機器等法（医薬品的な効能効果の標ぼう）', '景品表示法', '健康増進法（虚偽誇大表示）', '食品表示法'],
  },
  {
    code: 'fnfc',
    name: '機能性表示食品',
    aliases: ['機能性表示食品', '機能性'],
    applicableRules: ['食品表示法・食品表示基準', '景品表示法', '健康増進法', '医薬品医療機器等法'],
  },
  {
    code: 'foshu',
    name: '特定保健用食品（トクホ）',
    aliases: ['特定保健用食品', 'トクホ', '特保'],
    applicableRules: ['健康増進法', '景品表示法', '医薬品医療機器等法'],
  },
  {
    code: 'fnfc_nutrient',
    name: '栄養機能食品',
    aliases: ['栄養機能食品'],
    applicableRules: ['食品表示基準', '景品表示法', '健康増進法', '医薬品医療機器等法'],
  },
  {
    code: 'cosmetics',
    name: '化粧品',
    aliases: ['化粧品', 'コスメ'],
    applicableRules: ['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'],
  },
  {
    code: 'quasi_drug',
    name: '医薬部外品',
    aliases: ['医薬部外品', '部外品', '薬用化粧品'],
    applicableRules: ['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'],
  },
  {
    code: 'otc_drug',
    name: '一般用医薬品',
    aliases: ['一般用医薬品', 'OTC', '医薬品'],
    applicableRules: ['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'],
  },
  {
    code: 'medical_device',
    name: '医療機器',
    aliases: ['医療機器'],
    applicableRules: ['医薬品医療機器等法', '医薬品等適正広告基準', '景品表示法'],
  },
  {
    code: 'medical_service',
    name: '医療機関・医療サービス',
    aliases: ['医療機関', '医療サービス', 'クリニック', '美容医療'],
    applicableRules: ['医療法（医療広告ガイドライン）', '景品表示法'],
  },
  { code: 'general', name: 'その他一般商材', aliases: ['その他', '一般', 'その他一般'], applicableRules: ['景品表示法'] },
  { code: 'unknown', name: '不明', aliases: ['不明', 'わからない', '分からない'], applicableRules: [] },
];

/** コード・名称・別名のいずれかで区分を探す */
export function findCategory(value: string | null | undefined): Category | null {
  if (!value) return null;
  const v = normalize(value);
  return (
    CATEGORIES.find((c) => normalize(c.code) === v) ??
    CATEGORIES.find((c) => normalize(c.name) === v || c.aliases.some((a) => normalize(a) === v)) ??
    null
  );
}

export function isKnownCategory(c: Category | null): c is Category {
  return !!c && c.code !== 'unknown';
}

const SPEC = /(?:商材)?区分\s*[:：]\s*([^\s、,，。\n]+)/;
const PRODUCT_SPEC = /商品\s*[:：]\s*([^\n、,，。]+)/;

/** 依頼文中の「区分：化粧品」を読む。書かれていなければ null、読めない値なら 'invalid' */
export function parseCategorySpec(text: string): Category | 'invalid' | null {
  const m = SPEC.exec(text);
  if (!m) return null;
  return findCategory(m[1]) ?? 'invalid';
}

/** 依頼文中の「商品：○○」を読む */
export function parseProductSpec(text: string): string | null {
  const m = PRODUCT_SPEC.exec(text);
  return m ? m[1]!.trim() : null;
}

/** 依頼文から指定部分（区分・商品）を取り除く（残りを広告コピーとして扱うため） */
export function stripSpecs(text: string): string {
  return text.replace(new RegExp(SPEC.source, 'g'), '').replace(new RegExp(PRODUCT_SPEC.source, 'g'), '');
}

export const CATEGORY_EXAMPLES = '健康食品／機能性表示食品／トクホ／栄養機能食品／化粧品／医薬部外品／一般用医薬品／医療機器／医療機関／その他';
