import { runFfmpeg } from './media/ffmpeg.js';

/** ffmpeg が使えるか（動画の審査に必要） */
export async function ffmpegAvailable(ffmpegPath: string): Promise<boolean> {
  return runFfmpeg(ffmpegPath, ['-version'], 10_000)
    .then((r) => r.code === 0)
    .catch(() => false);
}

/** Chromium を起動できるか（LP の審査に必要）。できなければ理由を返す */
export async function chromiumAvailable(chromiumPath: string | undefined): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const { chromium } = await import('playwright');
    const b = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {});
    await b.close();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message.split('\n')[0]! : String(e) };
  }
}
