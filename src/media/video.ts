import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VideoInput } from '../review/reviewer.js';
import { UserFacingError } from '../util/errors.js';
import type { Logger } from '../util/logger.js';
import { extractAudio, extractFrame, frameTimes, probe } from './ffmpeg.js';
import type { Transcriber } from './transcribe.js';

export interface VideoOptions {
  ffmpegPath: string;
  maxSeconds: number;
  maxFrames: number;
  /** コマ画像の長辺（px）。テロップが読める大きさにする */
  frameLongEdge: number;
  /** null なら音声は文字起こししない（ナレーションは審査対象外と明示する） */
  transcriber: Transcriber | null;
}

/** 動画を「時刻つきのコマ画像」と「音声の書き起こし」に分けて、審査に渡せる形にする */
export class VideoProcessor {
  constructor(
    private readonly opts: VideoOptions,
    private readonly logger: Logger,
  ) {}

  async process(file: string, label: string): Promise<{ video: VideoInput; notes: string[] }> {
    const info = await probe(this.opts.ffmpegPath, file);
    if (!info || !info.hasVideo) throw new UserFacingError(`${label}: 動画として読み込めませんでした。`);
    if (info.durationSec > this.opts.maxSeconds) {
      throw new UserFacingError(`${label}: 動画が長すぎます（${Math.round(info.durationSec)}秒）。${this.opts.maxSeconds}秒までの動画に対応しています。`);
    }

    const dir = await mkdtemp(join(tmpdir(), 'crcheck-frames-'));
    const notes: string[] = [];
    try {
      const frames: VideoInput['frames'] = [];
      for (const [i, t] of frameTimes(info.durationSec, this.opts.maxFrames).entries()) {
        const jpg = await extractFrame(this.opts.ffmpegPath, file, t, join(dir, `f${i}.jpg`), this.opts.frameLongEdge);
        frames.push({ atSec: t, mediaType: 'image/jpeg', base64: jpg.toString('base64') });
      }

      let audio: VideoInput['audio'];
      if (!info.hasAudio) {
        audio = { status: 'no_audio' };
      } else if (!this.opts.transcriber) {
        audio = { status: 'not_configured' };
        notes.push(`${label}: 音声の文字起こしが設定されていないため、ナレーションは審査していません（画面のテロップは審査します）。`);
      } else {
        try {
          const audioPath = await extractAudio(this.opts.ffmpegPath, file, dir);
          const transcript = await this.opts.transcriber.transcribe(audioPath);
          audio = { status: 'transcribed', transcript, by: this.opts.transcriber.name };
        } catch (e) {
          this.logger.warn({ err: e instanceof Error ? e.message : String(e) }, 'transcription failed');
          audio = { status: 'failed' };
          notes.push(`${label}: 音声の文字起こしに失敗したため、ナレーションは審査していません（画面のテロップは審査します）。`);
        }
      }
      return { video: { label, durationSec: info.durationSec, frames, audio }, notes };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
