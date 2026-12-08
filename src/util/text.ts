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
  let text = raw.replace(/<@[A-Z0-9]+(\|[^>]+)?>/g, '');
  for (const kw of triggerKeywords) {
    text = text.split(kw).join('');
  }
  return text
    .replace(/(お願い(します|いたします)?|よろしく(お願いします)?)[。！!]*/g, '')
    .trim();
}
