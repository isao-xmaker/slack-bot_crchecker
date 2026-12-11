import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { BetaContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { z } from 'zod';
import { UserFacingError } from '../util/errors.js';

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** モデルに渡す内容。Claude API のブロックに 1 対 1 で変換する */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: ImageMediaType; base64: string }
  /** Files API に登録済みの資料（法令・ガイドライン）。同期は scripts/sync-knowledge.ts */
  | { type: 'document'; fileId: string; title: string; context: string | null };

export interface LlmCall<S extends z.ZodType> {
  model: string;
  /** 全呼び出しで共通の指示（プロンプトキャッシュの対象。呼び出しごとに変えない） */
  system: string;
  content: ContentPart[];
  schema: S;
  /** ログ・テスト用の呼び出し名 */
  schemaName: string;
  effort?: Effort | undefined;
}

export interface Usage {
  input: number;
  output: number;
  total: number;
  cacheRead: number;
  cacheWrite: number;
}

export const emptyUsage = (): Usage => ({ input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 });

export interface LlmResult<T> {
  parsed: T;
  usage: Usage;
  /** 実際に応答したモデル（拒否時のフォールバックで変わることがある） */
  model: string;
}

/** LLM 呼び出しの抽象。テストではモックに差し替える */
export interface LlmClient {
  structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>>;
}

const MAX_TOKENS = 64_000;
const CACHE = { type: 'ephemeral' } as const;

export function toClaudeBlocks(parts: ContentPart[]): BetaContentBlockParam[] {
  const lastDoc = parts.map((p) => p.type).lastIndexOf('document');
  return parts.map((p, i): BetaContentBlockParam => {
    switch (p.type) {
      case 'text':
        return { type: 'text', text: p.text };
      case 'image':
        return { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.base64 } };
      case 'document':
        // 資料群は審査間で共通なので、最後の資料までをキャッシュする
        return {
          type: 'document',
          source: { type: 'file', file_id: p.fileId },
          title: p.title,
          ...(p.context ? { context: p.context } : {}),
          ...(i === lastDoc ? { cache_control: CACHE } : {}),
        };
    }
  });
}

export class ClaudeLlmClient implements LlmClient {
  private readonly client: Anthropic;

  /** apiKey が未指定なら SDK の既定（ANTHROPIC_API_KEY → `ant auth login` のプロファイル）を使う */
  constructor(apiKey?: string | undefined, options: Omit<ClientOptions, 'apiKey'> = {}) {
    this.client = new Anthropic({ maxRetries: 3, ...options, ...(apiKey ? { apiKey } : {}) });
  }

  async structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
    // SDK の自動解析を使うと、拒否や途中終了の応答でも先に JSON 解析が走り原因が分からなくなるため、
    // スキーマだけを送り、stop_reason を確かめてから自分で解析・検証する
    const { parse, ...format } = betaZodOutputFormat(call.schema);
    const stream = this.client.beta.messages.stream({
      model: call.model,
      max_tokens: MAX_TOKENS,
      // 安全分類器による拒否時は、サーバー側で推奨モデルに自動で切り替えて再実行する
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: [{ type: 'text', text: call.system, cache_control: CACHE }],
      messages: [{ role: 'user', content: toClaudeBlocks(call.content) }],
      output_config: {
        format,
        ...(call.effort ? { effort: call.effort } : {}),
      },
    });
    let msg: Awaited<ReturnType<typeof stream.finalMessage>>;
    try {
      msg = await stream.finalMessage();
    } catch (e) {
      throw describeApiError(e);
    }

    if (msg.stop_reason === 'refusal') {
      const d = msg.stop_details;
      throw new UserFacingError(`AIが応答を拒否しました${d?.category ? `（${d.category}）` : ''}。素材の内容を確認し、続く場合は管理者に相談してください。`);
    }
    if (msg.stop_reason === 'max_tokens') {
      throw new UserFacingError('AIの応答が長すぎて途中で終了しました。画像の枚数を減らして再審査してください。');
    }
    const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let parsed: z.infer<S>;
    try {
      parsed = parse(text) as z.infer<S>;
    } catch (e) {
      throw new Error(`AI応答を解析できませんでした（${call.schemaName}）: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`);
    }

    const u = msg.usage;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    const input = u.input_tokens + cacheRead + cacheWrite;
    return {
      parsed,
      usage: { input, output: u.output_tokens, total: input + u.output_tokens, cacheRead, cacheWrite },
      model: msg.model,
    };
  }
}

/**
 * Claude API のエラーを、利用者に見せてよい説明に変える（詳細はログにだけ残す）。
 * 原因がわかれば、利用者が「待てばよい」のか「管理者に連絡すべき」なのかを判断できる。
 */
export function describeApiError(e: unknown): Error {
  if (!(e instanceof Anthropic.APIError)) return e instanceof Error ? e : new Error(String(e));
  const detail = `${e.status ?? 'connection'} ${e.message}`.slice(0, 1000);
  if (e instanceof Anthropic.APIConnectionError) {
    return new UserFacingError('AI（Claude API）に接続できませんでした。時間をおいて、このスレッドに「再審査」と書いて再度お試しください。', detail);
  }
  const s = e.status ?? 0;
  if (s === 401 || s === 403) {
    return new UserFacingError('AI（Claude API）の認証に失敗しました。管理者に連絡してください（管理者向け：ANTHROPIC_API_KEY を確認）。', detail);
  }
  if (s === 402) {
    return new UserFacingError('AI（Claude API）の利用残高・支払い設定を確認してください（管理者向け：Anthropic の Console の Billing）。', detail);
  }
  if (s === 429) {
    return new UserFacingError('AI（Claude API）の利用上限に達しました。時間をおいて、このスレッドに「再審査」と書いて再度お試しください。続く場合は管理者に連絡してください。', detail);
  }
  if (s === 413) {
    return new UserFacingError('素材が大きすぎて AI に送れませんでした。画像・動画の数を減らして再審査してください。', detail);
  }
  if (s >= 500) {
    return new UserFacingError('AI（Claude API）が混み合っているか、一時的に不調です。時間をおいて、このスレッドに「再審査」と書いて再度お試しください。', detail);
  }
  return new UserFacingError(`AI（Claude API）への依頼がエラーになりました（${s}）。管理者に連絡してください。`, detail);
}

