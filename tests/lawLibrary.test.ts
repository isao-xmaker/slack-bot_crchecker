import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FILE_PREFIX, LawLibrary, readDocuments, type FilesApi } from '../src/knowledge/lawLibrary.js';
import { silentLogger } from './helpers/fixtures.js';

class FakeFiles implements FilesApi {
  files = new Map<string, string>(); // id -> filename
  uploads: string[] = [];
  deletes: string[] = [];
  private seq = 0;
  async *list() {
    for (const [id, filename] of this.files) yield { id, filename };
  }
  async upload(_bytes: Uint8Array, filename: string) {
    const id = `file_${++this.seq}`;
    this.files.set(id, filename);
    this.uploads.push(filename);
    return { id };
  }
  async delete(id: string) {
    this.files.delete(id);
    this.deletes.push(id);
  }
}

function knowledgeDir(docs: object[], files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crcheck-law-'));
  mkdirSync(join(dir, 'files'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'files', name), body);
  writeFileSync(join(dir, 'documents.json'), JSON.stringify(docs));
  return dir;
}

const doc = (o: object) => ({ doc_type: 'guideline', issuer: '消費者庁', status: 'active', applies_to_categories: [], ...o });

describe('LawLibrary', () => {
  const docs = [
    doc({ key: 'all', path: 'files/all.md', title: '全商材向け' }),
    doc({ key: 'cos', path: 'files/cos.md', title: '化粧品向け', applies_to_categories: ['cosmetics'] }),
    doc({ key: 'old', path: 'files/old.md', title: '旧版', status: 'superseded' }),
    doc({ key: 'ended', path: 'files/ended.md', title: '適用終了', effective_to: '2020-01-01' }),
  ];
  const files = { 'all.md': 'A', 'cos.md': 'C', 'old.md': 'O', 'ended.md': 'E' };

  it('現行資料だけをアップロードし、2回目は内容が同じなら何もしない', async () => {
    const dir = knowledgeDir(docs, files);
    const api = new FakeFiles();
    const lib = new LawLibrary(dir, api, silentLogger);
    const r1 = await lib.sync();
    expect(r1.uploaded.sort()).toEqual(['all', 'cos', 'ended']);
    expect(api.uploads.every((f) => f.startsWith(FILE_PREFIX))).toBe(true);

    const r2 = await new LawLibrary(dir, api, silentLogger).sync();
    expect(r2.uploaded).toEqual([]);
    expect(r2.unchanged.sort()).toEqual(['all', 'cos', 'ended']);
  });

  it('内容が変わると新しい版をアップロードし、旧ファイルは --prune のときだけ削除する', async () => {
    const dir = knowledgeDir(docs, files);
    const api = new FakeFiles();
    await new LawLibrary(dir, api, silentLogger).sync();
    writeFileSync(join(dir, 'files', 'all.md'), 'A2');

    const r = await new LawLibrary(dir, api, silentLogger).sync();
    expect(r.uploaded).toEqual(['all']);
    expect(r.stale).toHaveLength(1);
    expect(api.deletes).toEqual([]);

    const pruned = await new LawLibrary(dir, api, silentLogger).sync({ prune: true });
    expect(pruned.deleted).toHaveLength(1);
    expect(api.files.size).toBe(3);
  });

  it('このアプリ以外のファイル（接頭辞なし）には触れない', async () => {
    const dir = knowledgeDir(docs, files);
    const api = new FakeFiles();
    api.files.set('file_other', 'someone-else.pdf');
    const r = await new LawLibrary(dir, api, silentLogger).sync({ prune: true });
    expect(r.stale).toEqual([]);
    expect(api.files.has('file_other')).toBe(true);
  });

  it('dry-run ではアップロードも削除もしない', async () => {
    const api = new FakeFiles();
    const r = await new LawLibrary(knowledgeDir(docs, files), api, silentLogger).sync({ dryRun: true, prune: true });
    expect(r.uploaded).toHaveLength(3);
    expect(api.uploads).toEqual([]);
  });

  it('商材区分に合う資料と全商材向け資料を選び、適用終了したものは除く', async () => {
    const lib = new LawLibrary(knowledgeDir(docs, files), new FakeFiles(), silentLogger);
    await lib.sync();
    expect(lib.select('cosmetics', 10, '2026-12-08').map((d) => d.key)).toEqual(['all', 'cos']);
    expect(lib.select('health_food', 10, '2026-12-08').map((d) => d.key)).toEqual(['all']);
    // 区分不明なら全資料（判定保留の判断材料として）
    expect(lib.select(null, 10, '2026-12-08').map((d) => d.key)).toEqual(['all', 'cos']);
    expect(lib.select('cosmetics', 1, '2026-12-08')).toHaveLength(1);
  });

  it('documents.json がなければ資料なし。誤りは止める', () => {
    expect(readDocuments(mkdtempSync(join(tmpdir(), 'crcheck-empty-')))).toEqual([]);
    expect(() => readDocuments(knowledgeDir([doc({ key: 'a', path: 'x', title: 'X' }), doc({ key: 'a', path: 'y', title: 'Y' })], {}))).toThrow(/重複/);
  });

  it('リポジトリの documents.example.json は形式として正しい', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crcheck-ex-'));
    copyFileSync('knowledge/documents.example.json', join(dir, 'documents.json'));
    expect(readDocuments(dir).length).toBeGreaterThan(0);
  });
});
