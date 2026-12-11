import type { ReviewOutput } from '../review/reviewer.js';
import type { Handling, ReviewFinding, Rewrite, Risk } from '../review/schema.js';

/**
 * 審査結果のレポート（HTML）。PDF に変換して Slack のスレッドに添付する（pdf.ts）。
 * AI の出力・利用者の入力はすべて escapeHtml を通す。外部のファイル（画像・フォント・スクリプト）は読み込まない。
 */

export interface ReportMeta {
  revisionNo: number;
  /** 例: クライアント：A社｜商品：…｜商材区分：化粧品｜媒体：Meta */
  target: string;
  createdAt: Date;
}

const RISK: Record<Risk, { label: string; cls: string }> = {
  high: { label: 'リスク高', cls: 'high' },
  caution: { label: 'リスク中', cls: 'mid' },
  low: { label: 'リスク低', cls: 'low' },
  pending: { label: '判定保留', cls: 'pending' },
};

const HANDLING: Record<Handling, { label: string; action: string; cls: string }> = {
  revise: { label: '修正を推奨', action: '表現の修正を推奨します。言い換え案（守り／攻め）から選んで差し替えてください。', cls: 'revise' },
  client_decision: { label: 'クライアント判断', action: 'リスクと選択肢をご確認のうえ、採否をご判断ください。', cls: 'client' },
  reference: { label: '参考（任意）', action: '参考情報です。対応は任意です。', cls: 'ref' },
};

const ISSUE: Record<string, string> = {
  legal: '法令上の懸念',
  misleading: '誤認のおそれ',
  insufficient_evidence: '根拠不足',
  client_rule: 'クライアントルール',
  expression: '表現上の懸念',
  operational: '運用上の懸念',
  missing_info: '情報不足',
};

const LAYER: Record<string, string> = {
  law_guideline: '法令・ガイドライン',
  product_info: '商品情報',
  client_rule: 'クライアントルール',
  case: '過去事例',
  general_knowledge: '一般知識（登録資料で未確認）',
};

const RESOLUTION: Record<string, string> = {
  new: '新規',
  unresolved: '未解消',
  partially_resolved: '一部解消',
  resolved: '解消',
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 改行を <br> にする（エスケープ済みの文字列を返す） */
const text = (s: string) => escapeHtml(s).replace(/\r?\n/g, '<br>');

const badge = (label: string, cls: string) => `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
const riskBadge = (r: Risk) => badge(RISK[r].label, `risk-${RISK[r].cls}`);
const handlingBadge = (h: Handling) => badge(HANDLING[h].label, `h-${HANDLING[h].cls}`);

/** 対応後の見込み：守りの言い換えがあればそのリスク、なければ最も低い言い換えのリスク */
export function riskAfter(f: Pick<ReviewFinding, 'rewrites'>): Rewrite['risk_after'] | null {
  const safe = f.rewrites.find((w) => w.style === 'safe');
  if (safe) return safe.risk_after;
  const order = { low: 0, caution: 1, high: 2 } as const;
  return f.rewrites.reduce<Rewrite['risk_after'] | null>((acc, w) => (acc === null || order[w.risk_after] < order[acc] ? w.risk_after : acc), null);
}

/** 一覧の「どうすると下がるか」：守りの言い換え → 攻め → 言い換え以外の対応 → クライアントに確認すること */
function howToLower(f: ReviewFinding): string {
  const safe = f.rewrites.find((w) => w.style === 'safe') ?? f.rewrites[0];
  if (safe) return `${safe.style === 'safe' ? '守り' : '攻め'}：${safe.text}`;
  if (f.suggestions[0]) return f.suggestions[0];
  if (f.handling === 'client_decision' && f.client_decision_point) return f.client_decision_point;
  return '—';
}

export function buildReportHtml(out: ReviewOutput, meta: ReportMeta): string {
  const r = out.result;
  const findings = r.findings.map((f, i) => ({ ...f, seq: i + 1 }));
  const isRereview = meta.revisionNo > 1;
  const countRisk = (k: Risk) => findings.filter((f) => f.risk === k).length;
  const countHandling = (k: Handling) => findings.filter((f) => f.handling === k).length;
  const forClient = findings.filter((f) => f.handling === 'client_decision' && f.client_decision_point);

  const stat = (label: string, value: number, cls = '') => `<div class="stat ${cls}"><div class="stat-label">${escapeHtml(label)}</div><div class="stat-value">${value}</div></div>`;

  const hero = `
<section class="hero">
  <div class="hero-head">
    <h1>薬事チェックレポート${isRereview ? `<span class="rev">再審査 第${meta.revisionNo}版</span>` : ''}</h1>
    <div class="overall risk-${RISK[r.overall_risk].cls}">総合：${escapeHtml(RISK[r.overall_risk].label)}</div>
  </div>
  <div class="meta">${escapeHtml(meta.target)}</div>
  <div class="meta">作成：${escapeHtml(formatJst(meta.createdAt))}｜人による確認：${r.requires_human_review ? '<strong>必要</strong>' : '任意'}</div>
  <div class="summary">${text(r.summary)}</div>
  <div class="stats">
    ${stat('リスク高', countRisk('high'), 'risk-high')}
    ${stat('リスク中', countRisk('caution'), 'risk-mid')}
    ${stat('リスク低', countRisk('low'), 'risk-low')}
    ${countRisk('pending') > 0 ? stat('判定保留', countRisk('pending'), 'risk-pending') : ''}
  </div>
  <div class="stats">
    ${stat('修正を推奨', countHandling('revise'), 'h-revise')}
    ${stat('クライアント判断', countHandling('client_decision'), 'h-client')}
    ${stat('参考（任意）', countHandling('reference'), 'h-ref')}
  </div>
</section>`;

  const list =
    findings.length === 0
      ? `<section class="section"><h2>指摘一覧</h2><p>指摘事項はありませんでした。</p></section>`
      : `
<section class="section">
  <h2>指摘一覧</h2>
  <table class="list">
    <thead><tr>
      <th style="width:4%">No</th><th style="width:12%">場所</th><th style="width:20%">対象表現</th><th style="width:9%">リスク</th>
      <th style="width:14%">対応</th><th style="width:9%">対応後</th><th style="width:32%">どうすると下がるか</th>
    </tr></thead>
    <tbody>
${findings
  .map((f) => {
    const after = riskAfter(f);
    return `      <tr>
        <td>${f.seq}</td>
        <td>${text(f.location)}</td>
        <td>${f.quoted_text ? text(f.quoted_text) : '<span class="muted">（ビジュアル・全体）</span>'}</td>
        <td>${riskBadge(f.risk)}</td>
        <td>${handlingBadge(f.handling)}</td>
        <td>${after ? riskBadge(after) : '<span class="muted">—</span>'}</td>
        <td>${text(howToLower(f))}</td>
      </tr>`;
  })
  .join('\n')}
    </tbody>
  </table>
</section>`;

  const clientSection =
    forClient.length === 0
      ? ''
      : `
<section class="section client">
  <h2>クライアントにご判断いただきたい点</h2>
  <ol class="plain">
${forClient.map((f) => `    <li><span class="no">#${f.seq}</span>${riskBadge(f.risk)}${text(f.client_decision_point!)}</li>`).join('\n')}
  </ol>
</section>`;

  const revision = !isRereview
    ? ''
    : `
<section class="section">
  <h2>前回指摘の解消状況</h2>
  ${r.revision_summary ? `<p>${text(r.revision_summary)}</p>` : ''}
  ${
    r.previous_findings_status.length === 0
      ? '<p class="muted">前回の指摘はありませんでした。</p>'
      : `<table class="compact"><thead><tr><th style="width:12%">前回</th><th style="width:14%">状況</th><th>内容</th></tr></thead><tbody>
${r.previous_findings_status.map((p) => `<tr><td>${escapeHtml(p.ref)}</td><td>${escapeHtml(RESOLUTION[p.status] ?? p.status)}</td><td>${text(p.note)}</td></tr>`).join('\n')}
</tbody></table>`
  }
</section>`;

  const rewrite = r.overall_rewrite?.trim()
    ? `
<section class="section">
  <h2>全体リライト案</h2>
  <p class="muted">指摘を反映して、守り寄りに書き直した案です。</p>
  <div class="rewrite">${text(r.overall_rewrite.trim())}</div>
</section>`
    : '';

  const details =
    findings.length === 0
      ? ''
      : `
<section class="section">
  <h2>各指摘の詳細</h2>
${findings.map((f) => findingHtml(f, f.seq, isRereview)).join('\n')}
</section>`;

  const notes = [
    `<div class="box"><div class="box-label">広告全体から受ける印象</div><div>${text(r.overall_impression)}</div></div>`,
    r.missing_info.length > 0
      ? `<div class="box"><div class="box-label">判断に必要な不足情報</div><ul>${r.missing_info.map((m) => `<li>${text(m)}</li>`).join('')}</ul></div>`
      : '',
  ].join('\n');

  const transcript =
    r.image_texts.length === 0
      ? ''
      : `
<section class="section appendix">
  <h2>付録：画像内の文字（AI による読み取り）</h2>
  <p class="muted">読み違いがないか確認してください。指摘はこの読み取りをもとにしています。</p>
  <table class="compact"><thead><tr><th style="width:24%">場所</th><th>文字</th><th style="width:12%">大きさ</th></tr></thead><tbody>
${r.image_texts
  .slice(0, 300)
  .map((t) => `<tr><td>${text(t.location)}</td><td>${text(t.text)}</td><td>${escapeHtml(PROMINENCE[t.prominence] ?? t.prominence)}</td></tr>`)
  .join('\n')}
  </tbody></table>
</section>`;

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>薬事チェックレポート</title>
<style>${CSS}</style>
</head>
<body>
<div class="container">
${hero}
${clientSection}
${list}
${revision}
${rewrite}
${details}
<section class="section">
  <h2>補足</h2>
  <div class="grid">
${notes}
  </div>
</section>
${transcript}
<footer>
  <p>AI による一次審査（判断補助）です。「リスク低」は適法性を保証するものではありません。出稿の最終判断は、クライアント（広告主）と権限を持つ担当者が行ってください。</p>
  <p>${escapeHtml(out.model)}｜${escapeHtml(out.promptVersion)}</p>
</footer>
</div>
</body>
</html>
`;
}

const PROMINENCE: Record<string, string> = { large: '大', medium: '中', small: '小', tiny: 'ごく小' };

function findingHtml(f: ReviewFinding, seq: number, isRereview: boolean): string {
  const tags = [
    ISSUE[f.issue_type] ?? f.issue_type,
    f.legal_or_operational === 'legal' ? '法的論点' : '表現・運用上の論点',
    f.scope === 'overall' ? '全体印象' : '個別表現',
    isRereview ? `${RESOLUTION[f.resolution_status] ?? f.resolution_status}${f.previous_ref ? `（前回${f.previous_ref}）` : ''}` : null,
  ].filter((t): t is string => !!t);

  const box = (label: string, body: string, cls = '') => `<div class="box ${cls}"><div class="box-label">${escapeHtml(label)}</div><div>${body}</div></div>`;
  const boxes: string[] = [box('判断理由', text(f.reason), 'wide')];
  if (f.consumer_impression) boxes.push(box('消費者の受け取り方', text(f.consumer_impression), 'wide'));
  for (const w of f.rewrites) {
    boxes.push(
      box(
        w.style === 'safe' ? '守りの表現' : '攻めの表現',
        `${text(w.text)}<div class="meta">対応後：${escapeHtml(RISK[w.risk_after].label)}${w.note ? `｜※${text(w.note)}` : ''}</div>`,
        `${w.style === 'safe' ? 'safe' : 'bold'}${f.rewrites.length === 1 ? ' wide' : ''}`,
      ),
    );
  }
  if (f.suggestions.length > 0) boxes.push(box('そのほかの対応', `<ul>${f.suggestions.map((s) => `<li>${text(s)}</li>`).join('')}</ul>`, 'wide'));
  if (f.if_kept) boxes.push(box('このまま使う場合', text(f.if_kept), 'wide'));
  if (f.handling === 'client_decision' && f.client_decision_point) boxes.push(box('クライアントにご判断いただきたいこと', text(f.client_decision_point), 'wide client'));
  if (f.basis.length > 0) {
    boxes.push(
      box(
        '根拠',
        `<ul>${f.basis.map((b) => `<li>${text(b.source)}${b.citation ? ` ${text(b.citation)}` : ''}<span class="muted">（${escapeHtml(LAYER[b.layer] ?? b.layer)}）</span></li>`).join('')}</ul>`,
        'wide',
      ),
    );
  }
  if (f.missing_info.length > 0) boxes.push(box('不足情報', `<ul>${f.missing_info.map((m) => `<li>${text(m)}</li>`).join('')}</ul>`, 'wide'));

  return `  <article class="finding">
    <h3><span class="no">#${seq}</span>${text(f.location)}</h3>
    <div class="badges">${riskBadge(f.risk)}${handlingBadge(f.handling)}<span class="tags">${tags.map(escapeHtml).join(' ／ ')}</span></div>
    ${f.quoted_text ? `<blockquote>${text(f.quoted_text)}</blockquote>` : ''}
    <div class="todo h-${HANDLING[f.handling].cls}"><strong>何をするか：</strong>${escapeHtml(HANDLING[f.handling].action)}${
      f.requires_human_review ? `<span class="who">確認が必要な担当：${escapeHtml(f.human_reviewer_roles.join('・') || '担当者')}</span>` : ''
    }</div>
    <div class="grid">
${boxes.map((b) => `      ${b}`).join('\n')}
    </div>
  </article>`;
}

/** 日本時間で表示する（Render のサーバーは UTC で動くため） */
export function formatJst(d: Date): string {
  const p = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${get('year')}/${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`;
}

const CSS = `
:root {
  --bg: #f6f7fb; --card: #fff; --text: #172033; --muted: #667085; --line: #d9dee8;
  --high: #b42318; --high-soft: #fef3f2; --mid: #b54708; --mid-soft: #fffaeb;
  --low: #067647; --low-soft: #ecfdf3; --pending: #475467; --pending-soft: #f2f4f7;
  --accent: #155eef; --accent-soft: #eff4ff;
}
* { box-sizing: border-box; }
@page { size: A4; margin: 12mm 10mm; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  margin: 0; padding: 0; background: var(--bg); color: var(--text);
  font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans CJK JP", "Noto Sans JP", "Yu Gothic", "IPAPGothic", "IPAGothic", sans-serif;
  font-size: 12px; line-height: 1.65;
}
.container { max-width: 1100px; margin: 0 auto; padding: 4px; }
.hero, .section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 18px; margin-bottom: 12px; }
.hero { background: linear-gradient(135deg, #ffffff 0%, #f7fbff 100%); }
.hero-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
h1, h2, h3 { margin: 0 0 8px; line-height: 1.35; }
h1 { font-size: 20px; }
h1 .rev { font-size: 13px; font-weight: 600; color: var(--muted); margin-left: 10px; }
h2 { font-size: 15px; border-left: 4px solid var(--accent); padding-left: 8px; }
h3 { font-size: 13px; }
.overall { font-size: 15px; font-weight: 700; border-radius: 999px; padding: 4px 14px; white-space: nowrap; }
.meta, .muted { color: var(--muted); font-size: 11px; }
.summary { margin-top: 10px; font-size: 12.5px; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 10px; }
.stat { border: 1px solid var(--line); border-radius: 10px; padding: 6px 10px; background: #fff; }
.stat-label { font-size: 11px; color: var(--muted); }
.stat-value { font-size: 18px; font-weight: 700; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { border-bottom: 1px solid var(--line); padding: 6px 6px; vertical-align: top; text-align: left; word-break: break-word; }
th { background: #f8fafc; font-size: 11px; }
tr, .box, blockquote, li, .todo { break-inside: avoid; }
h1, h2, h3 { break-after: avoid; }
.badge { display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 10.5px; font-weight: 700; margin: 0 6px 2px 0; white-space: nowrap; }
.risk-high { background: var(--high-soft); color: var(--high); }
.risk-mid { background: var(--mid-soft); color: var(--mid); }
.risk-low { background: var(--low-soft); color: var(--low); }
.risk-pending { background: var(--pending-soft); color: var(--pending); }
.h-revise { background: var(--high-soft); color: var(--high); border: 1px solid #fecdca; }
.h-client { background: var(--accent-soft); color: var(--accent); border: 1px solid #c7d7fe; }
.h-ref { background: var(--pending-soft); color: var(--pending); border: 1px solid #e4e7ec; }
.stat.risk-high .stat-value, .stat.h-revise .stat-value { color: var(--high); }
.stat.risk-mid .stat-value { color: var(--mid); }
.stat.risk-low .stat-value { color: var(--low); }
.stat.h-client .stat-value { color: var(--accent); }
.client { border-color: #c7d7fe; background: #fbfcff; }
ol.plain { margin: 4px 0 0 0; padding: 0; list-style: none; }
ol.plain li { padding: 4px 0; border-bottom: 1px dashed var(--line); }
.no { font-weight: 700; margin-right: 8px; color: var(--accent); }
.finding { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; margin: 10px 0; background: #fff; }
.badges { margin-bottom: 6px; }
.tags { color: var(--muted); font-size: 11px; }
blockquote { margin: 6px 0; padding: 6px 10px; border-left: 3px solid var(--line); background: #f9fafb; font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-top: 8px; }
.box { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: #fff; }
.box.wide { grid-column: 1 / -1; }
.box.safe { border-color: #abefc6; background: #f6fef9; }
.box.bold { border-color: #fedf89; background: #fffcf5; }
.box.client { border-color: #c7d7fe; background: #f5f8ff; }
.todo { border-radius: 8px; padding: 6px 10px; margin-top: 6px; font-size: 11.5px; }
.todo .who { display: block; font-size: 10.5px; opacity: .85; }
.box-label { color: var(--muted); font-size: 11px; font-weight: 700; margin-bottom: 2px; }
.rewrite { white-space: normal; border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; background: #f9fafb; font-size: 12.5px; }
ul { margin: 2px 0 0 16px; padding: 0; }
.appendix td, .appendix th { font-size: 10.5px; }
footer { color: var(--muted); font-size: 10.5px; padding: 4px 6px 12px; }
footer p { margin: 2px 0; }
@media print { body { background: #fff; } .container { max-width: none; padding: 0; } }
`;
