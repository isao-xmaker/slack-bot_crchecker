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
  mimeType: string;
  dataUrl: string; // data:image/png;base64,...
}

/** 審査に渡すナレッジ（4階層を区別して保持） */
export interface KnowledgeContext {
  category: ProductCategoryRow | null;
  client: ClientRow | null;
  product: ProductRow | null;
  evidence: EvidenceRow[];
  clientRules: ClientRuleRow[];
  cases: CreativeCaseRow[];
  /** OpenAI Vector Store（法令・ガイドライン）。空ならナレッジ検索なし */
  vectorStoreIds: string[];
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
