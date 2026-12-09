import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface Transcript {
  text: string;
  /** 時刻つきの区切り。モデルが返さない場合は null（全文だけ） */
  segments: TranscriptSegment[] | null;
}

/** 音声の文字起こし（テストではモックに差し替える） */
export interface Transcriber {
  readonly name: string;
  transcribe(audioPath: string): Promise<Transcript>;
}

const ResponseSchema = z.object({
  text: z.string(),
  segments: z
    .array(z.object({ start: z.number(), end: z.number(), text: z.string() }))
    .nullish(),
});

/**
 * OpenAI の文字起こし API（POST /v1/audio/transcriptions）。
 * 時刻つきの区切り（verbose_json）は whisper-1 だけが確実に返すため、それ以外のモデルは全文だけを受け取る。
 */
export class OpenAiTranscriber implements Transcriber {
  readonly name: string;
  constructor(
    private readonly opts: { apiKey: string; model: string; language: string; fetchFn?: typeof fetch; baseUrl?: string },
  ) {
    this.name = `openai:${opts.model}`;
  }

  async transcribe(audioPath: string): Promise<Transcript> {
    const { model, language } = this.opts;
    const bytes = await readFile(audioPath);
    if (bytes.byteLength > 25 * 1024 * 1024) throw new Error('音声が文字起こし API の上限（25MB）を超えています。');

    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'audio/mp4' }), basename(audioPath));
    form.append('model', model);
    // gpt-transcribe は language の代わりに languages[] を使う（両方は送らない）
    if (model.startsWith('gpt-transcribe')) form.append('languages[]', language);
    else form.append('language', language);
    if (model === 'whisper-1') {
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
    } else {
      form.append('response_format', 'json');
    }

    const res = await (this.opts.fetchFn ?? fetch)(`${this.opts.baseUrl ?? 'https://api.openai.com'}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.opts.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`文字起こし API がエラーを返しました（HTTP ${res.status}）: ${body.slice(0, 300)}`);
    }
    const parsed = ResponseSchema.parse(await res.json());
    return {
      text: parsed.text.trim(),
      segments: parsed.segments && parsed.segments.length > 0 ? parsed.segments.map((s) => ({ start: s.start, end: s.end, text: s.text.trim() })) : null,
    };
  }
}
