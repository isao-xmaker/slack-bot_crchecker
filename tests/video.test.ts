import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatTime, frameTimes, parseProbe } from '../src/media/ffmpeg.js';
import { OpenAiTranscriber } from '../src/media/transcribe.js';
import { VideoProcessor } from '../src/media/video.js';
import { silentLogger } from './helpers/fixtures.js';

describe('frameTimes', () => {
  it('先頭と末尾を含め、1秒より細かくしない', () => {
    expect(frameTimes(3, 24)).toEqual([0, 1.5, 2.9]);
    expect(frameTimes(0.5, 24)).toEqual([0]);
  });
  it('長い動画は上限の枚数で均等に分ける', () => {
    const t = frameTimes(120, 24);
    expect(t).toHaveLength(24);
    expect(t[0]).toBe(0);
    expect(t.at(-1)).toBe(119.9);
  });
});

describe('parseProbe', () => {
  it('ffmpeg の出力から長さと映像・音声の有無を読む', () => {
    const out = `Input #0, mov,mp4 from 'a.mp4':\n  Duration: 00:01:02.50, start: 0.0, bitrate: 1 kb/s\n  Stream #0:0[0x1](und): Video: h264\n  Stream #0:1[0x2](und): Audio: aac`;
    expect(parseProbe(out)).toEqual({ durationSec: 62.5, hasVideo: true, hasAudio: true });
    expect(parseProbe('Invalid data found when processing input')).toBeNull();
  });
  it('時刻を「分:秒」で表す', () => {
    expect(formatTime(65.9)).toBe('1:05');
  });
});

describe('OpenAiTranscriber', () => {
  function fakeFetch(body: unknown, status = 200) {
    const calls: { url: string; form: FormData; auth: string | null }[] = [];
    const fn = (async (url: string, init: RequestInit) => {
      calls.push({ url, form: init.body as FormData, auth: new Headers(init.headers).get('authorization') });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { fn, calls };
  }
  let dir: string;
  let audio: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'crcheck-test-'));
    audio = join(dir, 'audio.m4a');
    execFileSync('sh', ['-c', `printf 'dummy' > '${audio}'`]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('gpt-transcribe には languages[] を送り、全文だけを受け取る', async () => {
    const { fn, calls } = fakeFetch({ text: ' シミが消える美容液 ' });
    const t = new OpenAiTranscriber({ apiKey: 'sk-test', model: 'gpt-transcribe', language: 'ja', fetchFn: fn });
    expect(await t.transcribe(audio)).toEqual({ text: 'シミが消える美容液', segments: null });
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(calls[0]!.auth).toBe('Bearer sk-test');
    expect(calls[0]!.form.get('languages[]')).toBe('ja');
    expect(calls[0]!.form.get('language')).toBeNull();
    expect(calls[0]!.form.get('response_format')).toBe('json');
  });

  it('whisper-1 では時刻つきの区切りを受け取る', async () => {
    const { fn, calls } = fakeFetch({ text: 'a b', segments: [{ id: 0, start: 0, end: 1.2, text: ' a' }, { id: 1, start: 1.2, end: 3, text: 'b' }] });
    const t = new OpenAiTranscriber({ apiKey: 'sk-test', model: 'whisper-1', language: 'ja', fetchFn: fn });
    const r = await t.transcribe(audio);
    expect(r.segments).toEqual([
      { start: 0, end: 1.2, text: 'a' },
      { start: 1.2, end: 3, text: 'b' },
    ]);
    expect(calls[0]!.form.get('language')).toBe('ja');
    expect(calls[0]!.form.get('response_format')).toBe('verbose_json');
    expect(calls[0]!.form.get('timestamp_granularities[]')).toBe('segment');
  });

  it('API のエラーは例外にする（呼び出し側で「ナレーションは審査していません」と伝える）', async () => {
    const { fn } = fakeFetch({ error: { message: 'bad key' } }, 401);
    const t = new OpenAiTranscriber({ apiKey: 'sk-bad', model: 'gpt-transcribe', language: 'ja', fetchFn: fn });
    await expect(t.transcribe(audio)).rejects.toThrow('HTTP 401');
  });
});

// ffmpeg がある環境では、実際の動画で確かめる（外部サービスには接続しない）
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)('VideoProcessor（ffmpeg を使う）', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'crcheck-video-test-'));
    const ff = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    ff(['-f', 'lavfi', '-i', 'testsrc=size=1080x1920:rate=10:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'with-audio.mp4')]);
    ff(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'silent.mp4')]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const processor = (o: { transcriber?: ConstructorParameters<typeof VideoProcessor>[0]['transcriber']; maxSeconds?: number } = {}) =>
    new VideoProcessor({ ffmpegPath: 'ffmpeg', maxSeconds: o.maxSeconds ?? 60, maxFrames: 24, frameLongEdge: 1280, transcriber: o.transcriber ?? null }, silentLogger);

  it('時刻つきのコマ（縮小した JPEG）と音声の書き起こしに分ける', async () => {
    const seen: string[] = [];
    const { video, notes } = await processor({
      transcriber: { name: 'fake', transcribe: async (p) => (seen.push(p), { text: 'ナレーション', segments: null }) },
    }).process(join(dir, 'with-audio.mp4'), '動画1: a.mp4');
    expect(video.durationSec).toBeCloseTo(4, 0);
    expect(video.frames.map((f) => f.atSec)).toEqual([0, 1.3, 2.6, 3.9]);
    const jpg = Buffer.from(video.frames[0]!.base64, 'base64');
    expect([...jpg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(video.audio).toEqual({ status: 'transcribed', transcript: { text: 'ナレーション', segments: null }, by: 'fake' });
    expect(seen[0]).toMatch(/audio\.m4a$/);
    expect(notes).toEqual([]);
  });

  it('音声がなければ書き起こさない。文字起こしが未設定・失敗ならナレーションを審査していないと伝える', async () => {
    expect((await processor().process(join(dir, 'silent.mp4'), 'v')).video.audio).toEqual({ status: 'no_audio' });

    const unset = await processor().process(join(dir, 'with-audio.mp4'), '動画1: a.mp4');
    expect(unset.video.audio.status).toBe('not_configured');
    expect(unset.notes[0]).toContain('ナレーションは審査していません');

    const failed = await processor({ transcriber: { name: 'x', transcribe: async () => Promise.reject(new Error('down')) } }).process(join(dir, 'with-audio.mp4'), 'v');
    expect(failed.video.audio.status).toBe('failed');
    expect(failed.notes[0]).toContain('文字起こしに失敗');
  });

  it('長すぎる動画・動画でないファイルは理由を返す', async () => {
    await expect(processor({ maxSeconds: 2 }).process(join(dir, 'with-audio.mp4'), '動画1: a.mp4')).rejects.toThrow('長すぎます');
    execFileSync('sh', ['-c', `printf 'not a video' > '${join(dir, 'fake.mp4')}'`]);
    await expect(processor().process(join(dir, 'fake.mp4'), '動画2: fake.mp4')).rejects.toThrow('動画として読み込めません');
  });
});
