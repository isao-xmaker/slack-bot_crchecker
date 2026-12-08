import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import type { ResponseInputItem, Tool } from 'openai/resources/responses/responses';
import type { z } from 'zod';

export type ContentPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail: 'high' | 'low' | 'auto' };

export interface LlmCall<S extends z.ZodType> {
  model: string;
  instructions: string;
  content: ContentPart[];
  schema: S;
  schemaName: string;
  fileSearch?: { vectorStoreIds: string[]; maxResults?: number } | undefined;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | undefined;
}

export interface RetrievedChunk {
  fileId: string | null;
  filename: string | null;
  score: number | null;
}

export interface Usage {
  input: number;
  output: number;
  total: number;
}

export interface LlmResult<T> {
  parsed: T;
  usage: Usage;
  retrieved: RetrievedChunk[];
}

/** LLM 呼び出しの抽象。テストではモックに差し替える */
export interface LlmClient {
  structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>>;
}

export class OpenAiLlmClient implements LlmClient {
  private readonly client: OpenAI;

  constructor(apiKey: string) {
    this.client = new OpenAI({ apiKey, timeout: 240_000, maxRetries: 2 });
  }

  async structured<S extends z.ZodType>(call: LlmCall<S>): Promise<LlmResult<z.infer<S>>> {
    const tools: Tool[] = [];
    if (call.fileSearch && call.fileSearch.vectorStoreIds.length > 0) {
      tools.push({
        type: 'file_search',
        vector_store_ids: call.fileSearch.vectorStoreIds,
        max_num_results: call.fileSearch.maxResults ?? 8,
        // 改廃済みの資料を誤参照しないよう、現行資料のみに絞る（sync-knowledge で属性を付与）
        filters: { type: 'eq', key: 'status', value: 'active' },
      });
    }

    const input: ResponseInputItem[] = [{ role: 'user', content: call.content }];

    const response = await this.client.responses.parse({
      model: call.model,
      instructions: call.instructions,
      input,
      tools: tools.length > 0 ? tools : undefined,
      include: tools.length > 0 ? ['file_search_call.results'] : undefined,
      text: { format: zodTextFormat(call.schema, call.schemaName) },
      ...(call.reasoningEffort ? { reasoning: { effort: call.reasoningEffort } } : {}),
      // 未公開クリエイティブを扱うため、OpenAI 側に応答を保存させない
      store: false,
    });

    if (response.status === 'incomplete') {
      throw new Error(`AI応答が途中で終了しました: ${response.incomplete_details?.reason ?? 'unknown'}`);
    }
    const parsed = response.output_parsed as z.infer<S> | null;
    if (parsed === null || parsed === undefined) {
      const refusal = response.output
        .flatMap((o) => (o.type === 'message' ? o.content : []))
        .find((c) => c.type === 'refusal');
      throw new Error(refusal && 'refusal' in refusal ? `AIが応答を拒否しました: ${refusal.refusal}` : 'AI応答を解析できませんでした');
    }

    const retrieved: RetrievedChunk[] = [];
    for (const item of response.output) {
      if (item.type === 'file_search_call') {
        for (const r of item.results ?? []) {
          retrieved.push({ fileId: r.file_id ?? null, filename: r.filename ?? null, score: r.score ?? null });
        }
      }
    }

    return {
      parsed,
      usage: {
        input: response.usage?.input_tokens ?? 0,
        output: response.usage?.output_tokens ?? 0,
        total: response.usage?.total_tokens ?? 0,
      },
      retrieved,
    };
  }
}
