import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** ffmpeg を実行する。シェルを経由せず引数を配列で渡す（ファイル名による注入を防ぐ） */
export function runFfmpeg(ffmpegPath: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => {
      // 進捗出力で肥大化しないよう末尾だけ残す
      stderr = (stderr + d).slice(-20_000);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(
        (e as NodeJS.ErrnoException).code === 'ENOENT'
          ? new Error(`ffmpeg が見つかりません（${ffmpegPath}）。ffmpeg をインストールするか FFMPEG_PATH を設定してください。`)
          : e,
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

export interface ProbeResult {
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

/** ffmpeg -i の出力から長さと、映像・音声の有無を読む（ffprobe を別に用意しなくて済むように） */
export function parseProbe(stderr: string): ProbeResult | null {
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (!m) return null;
  const durationSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return { durationSec, hasVideo: /Stream #.*Video:/.test(stderr), hasAudio: /Stream #.*Audio:/.test(stderr) };
}

export async function probe(ffmpegPath: string, file: string): Promise<ProbeResult | null> {
  // 出力先を指定しないため ffmpeg は終了コード 1 で終わるが、入力情報は stderr に出る
  const { stderr } = await runFfmpeg(ffmpegPath, ['-i', file], 30_000);
  return parseProbe(stderr);
}

/**
 * コマを切り出す時刻（秒）。先頭（ファーストビュー）と末尾（注釈・CTA が出やすい）を必ず含め、
 * その間を均等に分ける。1秒より細かくはしない。
 */
export function frameTimes(durationSec: number, maxFrames: number): number[] {
  if (!(durationSec > 0) || maxFrames < 1) return [0];
  const last = Math.max(0, durationSec - 0.1);
  const count = Math.max(1, Math.min(maxFrames, Math.floor(last) + 1));
  if (count === 1) return [0];
  const step = last / (count - 1);
  return Array.from({ length: count }, (_, i) => Math.round(i * step * 10) / 10);
}

/** 指定時刻のコマを JPEG で取り出す。長辺は longEdge px まで縮小する（拡大はしない） */
export async function extractFrame(ffmpegPath: string, file: string, atSec: number, outPath: string, longEdge: number): Promise<Buffer> {
  const scale = `scale='min(${longEdge},iw)':'min(${longEdge},ih)':force_original_aspect_ratio=decrease`;
  const { code, stderr } = await runFfmpeg(ffmpegPath, ['-y', '-ss', atSec.toFixed(2), '-i', file, '-frames:v', '1', '-vf', scale, '-q:v', '4', outPath], 60_000);
  if (code !== 0) throw new Error(`コマを切り出せませんでした（${atSec}秒）: ${stderr.slice(-300)}`);
  return readFile(outPath);
}

/** 文字起こし用に音声だけを取り出す（モノラル 16kHz の AAC。3分で約 1MB） */
export async function extractAudio(ffmpegPath: string, file: string, dir: string): Promise<string> {
  const out = join(dir, 'audio.m4a');
  const { code, stderr } = await runFfmpeg(ffmpegPath, ['-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '48k', out], 120_000);
  if (code !== 0) throw new Error(`音声を取り出せませんでした: ${stderr.slice(-300)}`);
  return out;
}

export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
