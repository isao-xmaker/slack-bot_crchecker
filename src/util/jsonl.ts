import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

/** JSON Lines（1行1レコード）で追記する。審査ログ・フィードバックログに使う */
export class JsonlWriter {
  constructor(private readonly path: string) {}

  async append(record: Record<string, unknown>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
  }
}
