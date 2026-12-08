import { COMMON_PRINCIPLES, REGULATORY_VIEWPOINTS } from './common.js';

export type CheckerName = 'legal' | 'expression' | 'visual' | 'context' | 'evidence';

export interface CheckerSpec {
  name: CheckerName;
  label: string;
  /** 画像を直接見せるか（false の場合は書き起こしテキストで判断） */
  needsImages: boolean;
  /** 登録済みの法令・ガイドライン資料（Files API）を添付するか */
  useLawDocuments: boolean;
  /** 担当観点の指示。共通指示（REVIEW_SYSTEM）とは分けてユーザーメッセージ側に置く */
  focus: string;
}

const FOCUS: Record<CheckerName, string> = {
  legal: `
# あなたの担当: 法令チェッカー
商材区分に応じて適用される法令・告示・通知・行政ガイドラインとの関係を確認する。
- 法令・ガイドラインの資料が添付されている場合は、論点ごとに該当する資料を確認し、資料名（title）と条項・該当箇所を basis に記載する。
- 添付資料で根拠が確認できない論点は、一般知識に基づくことを明示する（layer="general_knowledge"）。
- 商材区分が不明の場合、区分次第で結論が変わる論点は pending にする。
- 個別の言い回しの良し悪し（表現チェッカー担当）より、「どの法令・基準のどの論点に触れるか」に集中する。
`,
  expression: `
# あなたの担当: 表現チェッカー
コピー、見出し、サブコピー、注釈、CTA、価格・特典表記などの文言を一つずつ確認する。
- 効能効果の標ぼう、断定・保証表現、最大級表現、No.1・満足度等の表示、価格・期間限定などの有利性表示、
  打消し表示の有無と表現、体験談・推薦の書き方、ステマに当たり得る書き方を確認する。
- クライアント独自ルール（禁止表現・必須注釈・表記ルール）への適合も確認し、違反は issue_type="client_rule" として法令上の問題と区別する。
- 事前検出ヒント（キーワード一致）が与えられた場合は必ず確認し、文脈上問題がなければ指摘しなくてよい。
- 指摘ごとに、意図を保った具体的な代替表現を suggestions に複数示す。
`,
  visual: `
# あなたの担当: ビジュアルチェッカー
画像そのものを見て、構図・人物・商品の見せ方・図表・グラフ・文字の配置と大きさを確認する。
- ビフォーアフター、身体の変化を想起させる演出、医師・白衣・医療機関を想起させる人物、患部・疾患を想起させるモチーフ、
  効果を誇張するグラフ・図、出典のない数値、小さすぎる・離れすぎた注釈（打消し表示の視認性）を確認する。
- 画像内テキストとビジュアルの組み合わせで生じる印象にも注意する。
- location には「画像1 右下」のように、どの素材のどの位置かを具体的に書く。
`,
  context: `
# あなたの担当: 文脈チェッカー
素材全体（画像・コピー・注釈・CTA・投稿本文・媒体）を組み合わせたときに、一般消費者が受ける印象や誤認可能性を確認する。
- 個々の文言が単体では問題なくても、組み合わせで「治る」「必ず痩せる」「医薬品のような効果がある」等の印象を与えないか。
- 強調表示に対して打消し表示が十分に機能しているか（配置・大きさ・距離・一体性）。
- 媒体の特性（SNSフィードでの一瞬の閲覧、記事LP風の体裁など）による受け取られ方。
- 指摘は原則 scope="overall" とし、consumer_impression を必ず具体的に書く。
`,
  evidence: `
# あなたの担当: エビデンスチェッカー
広告中の主張（効果・数値・ランキング・満足度・比較・成分の働き等）を列挙し、それを裏付ける資料と突き合わせる。
- 登録された商品情報（訴求可能範囲・承認/届出情報）とエビデンス資料の「適用範囲」を確認し、主張が範囲を超えていないか。
- 資料はあるが対象者・条件・成分・数値が一致しない場合は、その差を具体的に指摘する。
- 資料が登録されていない主張は issue_type="insufficient_evidence" とし、必要な資料を missing_info に書く。資料がないことを理由に違法と断定しない。
- 調査会社・調査期間・対象・母数などの注釈の要否も確認する。
`,
};

/**
 * 5チェッカー共通の指示。system に置き、プロンプトキャッシュを全チェッカーで共有する
 * （担当観点ごとに system を変えるとキャッシュが共有されないため、観点は focus としてユーザーメッセージ側に置く）
 */
export const REVIEW_SYSTEM = [COMMON_PRINCIPLES, REGULATORY_VIEWPOINTS].join('\n\n');

export const CHECKERS: CheckerSpec[] = (
  [
    { name: 'legal', label: '法令チェッカー', needsImages: false, useLawDocuments: true },
    { name: 'expression', label: '表現チェッカー', needsImages: false, useLawDocuments: false },
    { name: 'visual', label: 'ビジュアルチェッカー', needsImages: true, useLawDocuments: false },
    { name: 'context', label: '文脈チェッカー', needsImages: true, useLawDocuments: false },
    { name: 'evidence', label: 'エビデンスチェッカー', needsImages: false, useLawDocuments: true },
  ] as const
).map((c) => ({ ...c, focus: FOCUS[c.name].trim() }));

export const MATERIAL_INSTRUCTIONS = `
あなたは広告クリエイティブの書き起こし担当です。判断や評価はせず、事実だけを正確に記録してください。
- 画像内のすべての文字（小さな注釈・価格・バッジ・ロゴ内の文字も含む）を、位置・役割・目立ち度合いとともに書き起こす。
- 読み取れない文字は推測で補わず「（判読不可）」と書く。
- 視覚要素（人物の属性や服装、ビフォーアフター、グラフ、商品、医療を想起させるモチーフ等）を列挙する。
- 投稿本文のコピーも含め、広告一式が何を訴えているか（主張）を列挙する。
- 出力はすべて日本語。
`.trim();
