import Anthropic, { toFile } from '@anthropic-ai/sdk';
import type { FilesApi } from './lawLibrary.js';

/** LawLibrary が使う Files API 操作の本番実装 */
export function anthropicFilesApi(client: Anthropic): FilesApi {
  return {
    async *list() {
      for await (const f of client.files.list({ limit: 1000 })) yield { id: f.id, filename: f.filename };
    },
    async upload(bytes, filename, mimeType) {
      const f = await client.files.upload({ file: await toFile(bytes, filename, { type: mimeType }) });
      return { id: f.id };
    },
    async delete(id) {
      await client.files.delete(id);
    },
  };
}
