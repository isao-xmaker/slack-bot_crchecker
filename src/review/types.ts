import type { ImageMediaType } from './llm.js';
import type {
  ClientRow,
  ClientRuleRow,
  CreativeCaseRow,
  EvidenceRow,
  ProductCategoryRow,
  ProductRow,
  ReviewFindingRow,
} from '../db/types.js';

export interface ImageInput {
  assetId: string;
  label: string; // 素材ラベル（例: 「画像1: banner_A.png」）
  mimeType: ImageMediaType;
  base64: string;
}

/** 審査に添付する法令・ガイドライン資料（ナレッジ 8.1。Files API に登録済みの現行資料のみ） */
export interface LawDocument {
  id: string;
  fileId: string;
  title: string;
  issuer: string;
  docType: string;
  effectiveFrom: string | null;
  sourceUrl: string | null;
}

/** 審査に渡すナレッジ（4階層を区別して保持） */
export interface KnowledgeContext {
  category: ProductCategoryRow | null;
  client: ClientRow | null;
  product: ProductRow | null;
  evidence: EvidenceRow[];
  clientRules: ClientRuleRow[];
  cases: CreativeCaseRow[];
  /** 法令・ガイドライン。空なら法令上の根拠は一般知識として扱う */
  lawDocuments: LawDocument[];
}

export interface ReviewInput {
  requestId: string;
  media: string | null;
  targets: string[];
  copyText: string | null;
  extraContext: string | null;
  images: ImageInput[];
  knowledge: KnowledgeContext;
  /** 再審査時：前回の指摘 */
  previousFindings: ReviewFindingRow[];
}
