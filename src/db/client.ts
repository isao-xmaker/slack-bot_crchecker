import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../config/env.js';

export type Db = SupabaseClient;

export function createDb(env: Env): Db {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Supabase のレスポンスからエラーを投げつつデータを取り出す */
export function unwrap<T>(res: { data: T | null; error: { message: string } | null }, context: string): T {
  if (res.error) throw new Error(`[db] ${context}: ${res.error.message}`);
  if (res.data === null) throw new Error(`[db] ${context}: no data`);
  return res.data;
}

export function unwrapMaybe<T>(res: { data: T | null; error: { message: string } | null }, context: string): T | null {
  if (res.error) throw new Error(`[db] ${context}: ${res.error.message}`);
  return res.data;
}
