/** Slack mrkdwn の制御文字をエスケープする（ユーザー入力・AI出力をそのまま埋め込まない） */
export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Block Kit の text 上限（section: 3000）に収める */
export function truncate(s: string, max = 2900): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

/** Slack 投稿本文から Bot メンション・トリガー語を取り除き、審査対象コピーを取り出す */
export function extractCopyText(raw: string, triggerKeywords: string[]): string {
  const POLITE = /(お願い(します|いたします|致します)?|よろしく(お願いします)?)[。！!]*/g;
  // 依頼語を取り除いた後に残る「です」「を」などのつなぎ言葉だけの行は、依頼文の一部として捨てる
  const FILLER = /^[\s、。！!？?：:・]*((です|ます|でした|になります|ください|下さい|します|を|の|で|に|は|が|も)[\s、。！!？?：:・]*)*$/;
  const lines = raw
    .replace(/<@[A-Z0-9]+(\|[^>]+)?>/g, '')
    .split('\n')
    .map((line) => {
      const hasKeyword = triggerKeywords.some((kw) => line.includes(kw));
      let t = line;
      for (const kw of triggerKeywords) t = t.split(kw).join('');
      t = t.replace(POLITE, '');
      return hasKeyword && FILLER.test(t) ? null : t;
    })
    .filter((l): l is string => l !== null);
  return lines.join('\n').trim();
}
