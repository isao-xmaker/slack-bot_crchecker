import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findCategory, isKnownCategory, parseCategorySpec, parseProductSpec, stripSpecs } from '../src/knowledge/categories.js';
import { ConfigError, findProduct, loadConfig, rulesFor } from '../src/knowledge/clientConfig.js';
import { exampleConfigDir } from './helpers/fixtures.js';

describe('商材区分', () => {
  it('コード・名称・別名で探せる（全角半角の揺れも吸収）', () => {
    expect(findCategory('cosmetics')?.code).toBe('cosmetics');
    expect(findCategory('化粧品')?.code).toBe('cosmetics');
    expect(findCategory('トクホ')?.code).toBe('foshu');
    expect(findCategory('ＯＴＣ')?.code).toBe('otc_drug');
    expect(findCategory('食品')).toBeNull();
  });
  it('「不明」は区分として受け付けるが、既知の区分ではない', () => {
    expect(isKnownCategory(findCategory('不明'))).toBe(false);
    expect(isKnownCategory(findCategory('化粧品'))).toBe(true);
  });
  it('依頼文の「区分：」「商品：」を読み、コピーからは取り除く', () => {
    const text = '薬事チェックお願いします\n区分：医薬部外品\n商品：ホワイトセラム\n今だけ半額';
    expect(parseCategorySpec(text)).toMatchObject({ code: 'quasi_drug' });
    expect(parseCategorySpec('商材区分: 化粧品')).toMatchObject({ code: 'cosmetics' });
    expect(parseCategorySpec('区分：食べ物')).toBe('invalid');
    expect(parseCategorySpec('今だけ半額')).toBeNull();
    expect(parseProductSpec(text)).toBe('ホワイトセラム');
    expect(stripSpecs(text)).not.toMatch(/区分|商品/);
  });
});

describe('loadConfig', () => {
  it('設定例（*.example.yml）がそのまま読み込める', () => {
    const cfg = loadConfig(exampleConfigDir());
    const client = cfg.clients.get('sample')!;
    expect(client.name).toBe('サンプル化粧品株式会社');
    const product = findProduct(client, '薬用ホワイトセラムEX')!;
    expect(product.name).toBe('ホワイトセラム');
    expect(product.category).toBe('quasi_drug'); // 日本語名はコードに変換される
    expect(product.verified_at).toBe('2026-11-01'); // YAML の日付は文字列に揃える
    expect(cfg.channels.C0123456789).toMatchObject({ client: 'sample', product: 'ホワイトセラム', media: 'Meta' });
  });

  it('フォルダを作れない置き場所向けに config/client-<id>.yml も読む（Render の Secret Files）', () => {
    const dir = exampleConfigDir();
    writeFileSync(join(dir, 'client-flat.yml'), 'id: flat\nname: フラット社\n');
    writeFileSync(join(dir, 'client-x.example.yml'), 'id: ex\nname: 例\n');
    writeFileSync(join(dir, 'channels.yml'), 'channels:\n  C9:\n    client: flat\n');
    const cfg = loadConfig(dir);
    expect(cfg.clients.get('flat')?.name).toBe('フラット社');
    expect(cfg.clients.has('ex')).toBe(false);
    expect(cfg.clients.has('sample')).toBe(true);
  });

  it('*.example.yml はクライアントとして読み込まない', () => {
    expect(loadConfig('config').clients.size).toBe(0);
  });

  it('設定ファイルがなければ空の設定', () => {
    const cfg = loadConfig(join(exampleConfigDir(), 'none'));
    expect(cfg.clients.size).toBe(0);
    expect(cfg.channels).toEqual({});
  });

  it('媒体限定のルールは、その媒体のときだけ適用する', () => {
    const client = loadConfig(exampleConfigDir()).clients.get('sample')!;
    expect(rulesFor(client, 'Meta').map((r) => r.title)).toContain('Meta広告のビフォーアフター');
    expect(rulesFor(client, 'LINE').map((r) => r.title)).not.toContain('Meta広告のビフォーアフター');
    expect(rulesFor(null, 'Meta')).toEqual([]);
  });

  it('誤りは場所が分かるメッセージで止める', () => {
    const dir = exampleConfigDir();
    writeFileSync(join(dir, 'clients', 'bad.yml'), 'id: bad\nname: B\nproducts:\n  - name: X\n    category: 食べ物\n');
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow(/bad\.yml[\s\S]*products\.0\.category/);
  });

  it('チャンネルが存在しないクライアント・商品を指していたら止める', () => {
    const dir = exampleConfigDir();
    writeFileSync(join(dir, 'channels.yml'), 'channels:\n  C1:\n    client: nobody\n');
    expect(() => loadConfig(dir)).toThrow(/nobody/);
    writeFileSync(join(dir, 'channels.yml'), 'channels:\n  C1:\n    client: sample\n    product: 存在しない商品\n');
    expect(() => loadConfig(dir)).toThrow(/存在しない商品/);
  });

  it('クライアント id の重複を止める', () => {
    const dir = exampleConfigDir();
    mkdirSync(join(dir, 'clients'), { recursive: true });
    writeFileSync(join(dir, 'clients', 'dup.yml'), 'id: sample\nname: 重複\n');
    expect(() => loadConfig(dir)).toThrow(/重複/);
  });
});
