import type { Db } from '../db/client.js';

export interface AssetStorage {
  put(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(path: string): Promise<Uint8Array>;
  remove(paths: string[]): Promise<void>;
}

export class SupabaseAssetStorage implements AssetStorage {
  constructor(
    private readonly db: Db,
    private readonly bucket: string,
  ) {}

  async put(path: string, bytes: Uint8Array, contentType: string) {
    const { error } = await this.db.storage.from(this.bucket).upload(path, bytes, { contentType, upsert: false });
    if (error) throw new Error(`[storage] upload failed: ${error.message}`);
  }

  async get(path: string) {
    const { data, error } = await this.db.storage.from(this.bucket).download(path);
    if (error || !data) throw new Error(`[storage] download failed: ${error?.message ?? 'no data'}`);
    return new Uint8Array(await data.arrayBuffer());
  }

  async remove(paths: string[]) {
    if (paths.length === 0) return;
    const { error } = await this.db.storage.from(this.bucket).remove(paths);
    if (error) throw new Error(`[storage] remove failed: ${error.message}`);
  }
}

export function toDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
}
