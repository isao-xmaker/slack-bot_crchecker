import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { findCategory } from './categories.js';

/*
 * クライアント・商品・独自ルール・事例・チャンネルの既定値を YAML で管理する。
 *   config/channels.yml       … チャンネル → クライアント・商品・商材区分・媒体
 *   config/clients/<id>.yml   … クライアントごとの商品・ルール・事例
 *   config/client-<id>.yml    … 同上（フォルダを作れない置き場所、例: Render の Secret Files 用）
 * クライアント情報を含むため、*.example.yml 以外はコミットしない（.gitignore 済み）。
 * 審査のたびに読み直すので、編集は再起動なしで反映される。
 */

const categoryCode = z
  .string()
  .refine((v) => !!findCategory(v), { message: '商材区分のコード・名称として認識できません（README の区分一覧を参照）' })
  .transform((v) => findCategory(v)!.code);

const str = z.string().trim().min(1);
const strList = z.array(str).default([]);

const EvidenceSchema = z.object({
  title: str,
  /** 誰に・どの条件で・何を・どの数値で裏付けた資料か */
  scope: str,
  summary: z.string().nullish(),
  valid_to: z.string().nullish(),
});

const ProductSchema = z.object({
  name: str,
  official_name: z.string().nullish(),
  category: categoryCode,
  /** 承認・届出・許可などの制度上の情報（自由記述） */
  regulatory_info: z.record(z.string(), z.unknown()).default({}),
  /** 訴求してよい範囲（承認・届出の範囲や、クライアントと確認済みのもの） */
  approved_claims: strList,
  prohibited_claims: strList,
  evidence: z.array(EvidenceSchema).default([]),
  notes: z.string().nullish(),
  verified_by: z.string().nullish(),
  verified_at: z.union([z.string(), z.date()]).nullish().transform((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null)),
});

export const RULE_TYPES = {
  prohibited_expression: '禁止表現',
  recommended_expression: '推奨表現',
  required_annotation: '必須注釈',
  notation: '表記ルール',
  media_rule: '媒体ルール',
  agreed_decision: '合意済みの運用判断',
  other: 'その他',
} as const;

const RuleSchema = z.object({
  title: str,
  body: str,
  type: z.enum(Object.keys(RULE_TYPES) as [keyof typeof RULE_TYPES, ...(keyof typeof RULE_TYPES)[]]).default('other'),
  /** 文字列一致での事前検出用（任意） */
  keywords: strList,
  severity: z.enum(['high', 'caution', 'info']).default('caution'),
  /** 特定の媒体だけのルールなら媒体名 */
  media: z.string().nullish(),
});

const CaseSchema = z.object({
  outcome: z.enum(['approved', 'rejected', 'revised']),
  before: z.string().nullish(),
  after: z.string().nullish(),
  reason: z.string().nullish(),
  media: z.string().nullish(),
  decided_at: z.union([z.string(), z.date()]).nullish().transform((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ?? null)),
});

const ClientSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/i, 'id は英数字・ハイフン・アンダースコアのみ'),
  name: str,
  products: z.array(ProductSchema).default([]),
  rules: z.array(RuleSchema).default([]),
  cases: z.array(CaseSchema).default([]),
});

const ChannelSchema = z.object({
  client: z.string().nullish(),
  product: z.string().nullish(),
  category: categoryCode.nullish(),
  media: z.string().nullish(),
  label: z.string().nullish(),
});

const ChannelsFileSchema = z.object({ channels: z.record(z.string(), ChannelSchema).default({}) });

export type ClientConfig = z.infer<typeof ClientSchema>;
export type ProductConfig = z.infer<typeof ProductSchema>;
export type RuleConfig = z.infer<typeof RuleSchema>;
export type CaseConfig = z.infer<typeof CaseSchema>;
export type ChannelConfig = z.infer<typeof ChannelSchema>;

export interface LoadedConfig {
  channels: Record<string, ChannelConfig>;
  clients: Map<string, ClientConfig>;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function readYaml<S extends z.ZodType>(path: string, schema: S): z.infer<S> {
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, 'utf8')) ?? {};
  } catch (e) {
    throw new ConfigError(`${path}: YAML として読めません（${e instanceof Error ? e.message.split('\n')[0] : String(e)}）`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `  - ${i.path.join('.') || '(全体)'}: ${i.message}`).join('\n');
    throw new ConfigError(`${path} の内容に誤りがあります:\n${issues}`);
  }
  return r.data;
}

/** config/ を読み込む。ファイルがなければ空の設定（チャンネル既定値なし・クライアント情報なし）として扱う */
export function loadConfig(dir: string): LoadedConfig {
  const channelsPath = join(dir, 'channels.yml');
  const channels = existsSync(channelsPath) ? readYaml(channelsPath, ChannelsFileSchema).channels : {};

  const clients = new Map<string, ClientConfig>();
  const isYaml = (f: string) => /\.ya?ml$/.test(f) && !/\.example\.ya?ml$/.test(f);
  const files: string[] = [];
  const clientsDir = join(dir, 'clients');
  if (existsSync(clientsDir)) files.push(...readdirSync(clientsDir).filter(isYaml).sort().map((f) => join(clientsDir, f)));
  // フォルダを作れない置き場所（Render の Secret Files など）向けに、config/client-<id>.yml も読む
  if (existsSync(dir)) files.push(...readdirSync(dir).filter((f) => f.startsWith('client-') && isYaml(f)).sort().map((f) => join(dir, f)));
  for (const path of files) {
    const c = readYaml(path, ClientSchema);
    if (clients.has(c.id)) throw new ConfigError(`クライアント id「${c.id}」が重複しています（${path}）`);
    clients.set(c.id, c);
  }

  for (const [id, ch] of Object.entries(channels)) {
    if (ch.client && !clients.has(ch.client)) throw new ConfigError(`channels.yml: ${id} のクライアント「${ch.client}」が config/clients/（または config/client-<id>.yml）にありません`);
    if (ch.product && ch.client && !findProduct(clients.get(ch.client)!, ch.product)) {
      throw new ConfigError(`channels.yml: ${id} の商品「${ch.product}」がクライアント「${ch.client}」に登録されていません`);
    }
  }
  return { channels, clients };
}

export function findProduct(client: ClientConfig, name: string): ProductConfig | null {
  const n = name.trim();
  return client.products.find((p) => p.name === n || p.official_name === n) ?? null;
}

/** 媒体が一致するルールと、媒体を限定しない共通ルールを返す */
export function rulesFor(client: ClientConfig | null, media: string | null): RuleConfig[] {
  return (client?.rules ?? []).filter((r) => !r.media || r.media === media);
}
