/**
 * Slack の投稿本文から LP の URL を取り出す。
 * Slack は本文中の URL を `<https://example.com>` や `<https://example.com|表示名>` の形で送ってくる。
 * 素材の置き場所（Slack・Google Drive など）へのリンクは LP ではないので除く。
 */
const NOT_LP_HOSTS = [/(^|\.)slack\.com$/, /(^|\.)slack-edge\.com$/, /^drive\.google\.com$/, /^docs\.google\.com$/, /(^|\.)dropbox\.com$/, /(^|\.)box\.com$/];

export function extractLpUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/<(https?:\/\/[^|>\s]+)(?:\|[^>]*)?>/g)) {
    const raw = m[1]!.replace(/&amp;/g, '&');
    let host: string;
    try {
      host = new URL(raw).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (NOT_LP_HOSTS.some((re) => re.test(host))) continue;
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

/** 本文からリンク表記（<...>）を取り除く（URL をコピーとして審査しない） */
export function stripLinks(text: string): string {
  return text.replace(/<https?:\/\/[^>]*>/g, '');
}
