import { describe, expect, it } from 'vitest';
import { isSlackFileUrl, screenSlackFiles, sniffImageType } from '../src/ingest/fileValidation.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF = new TextEncoder().encode('GIF89a....');
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const HTML = new TextEncoder().encode('<!DOCTYPE html><html>');

describe('sniffImageType', () => {
  it('実バイトから画像形式を判定する', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(GIF)).toBe('image/gif');
    expect(sniffImageType(WEBP)).toBe('image/webp');
  });
  it('拡張子を偽装したファイルや、権限不足で返る HTML は拒否する', () => {
    expect(sniffImageType(HTML)).toBeNull();
    expect(sniffImageType(new Uint8Array([0x4d, 0x5a, 0x90, 0]))).toBeNull(); // PE 実行ファイル
  });
});

describe('isSlackFileUrl (SSRF 対策)', () => {
  it('Slack のファイル配信ホストだけを許可する', () => {
    expect(isSlackFileUrl('https://files.slack.com/files-pri/T1-F1/download/a.png')).toBe(true);
  });
  it.each([
    'http://files.slack.com/a.png',
    'https://files.slack.com.evil.example/a.png',
    'https://evil.example/?u=files.slack.com',
    'https://user:pass@files.slack.com/a.png',
    'https://files.slack.com:8443/a.png',
    'https://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
    'not a url',
  ])('拒否: %s', (url) => {
    expect(isSlackFileUrl(url)).toBe(false);
  });
});

describe('screenSlackFiles', () => {
  it('形式・サイズ・枚数で一次判定し、理由を返す', () => {
    const r = screenSlackFiles(
      [
        { id: 'F1', name: 'a.png', mimetype: 'image/png', size: 100 },
        { id: 'F2', name: 'b.pdf', mimetype: 'application/pdf', size: 100 },
        { id: 'F3', name: 'c.jpg', mimetype: 'image/jpeg', size: 10_000 },
        { id: 'F4', name: 'd.png', mimetype: 'image/png', size: 100 },
        { id: 'F5', name: 'e.png', mimetype: 'image/png', size: 100 },
      ],
      { maxBytes: 1000, maxFiles: 2 },
    );
    expect(r.accepted.map((f) => f.id)).toEqual(['F1', 'F4']);
    expect(r.rejected.map((x) => x.file.id)).toEqual(['F2', 'F3', 'F5']);
    expect(r.rejected[0]!.reason).toContain('未対応の形式');
    expect(r.rejected[1]!.reason).toContain('上限');
    expect(r.rejected[2]!.reason).toContain('2 枚まで');
  });
});
