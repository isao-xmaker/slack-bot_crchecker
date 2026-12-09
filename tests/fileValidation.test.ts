import { describe, expect, it } from 'vitest';
import { isSlackFileUrl, screenSlackFiles, sniffImageType, sniffVideoType } from '../src/slack/fileValidation.js';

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
      { image: { maxBytes: 1000, maxCount: 2 }, video: null },
    );
    expect(r.accepted.map((f) => f.file.id)).toEqual(['F1', 'F4']);
    expect(r.rejected.map((x) => x.file.id)).toEqual(['F2', 'F3', 'F5']);
    expect(r.rejected[0]!.reason).toContain('未対応の形式');
    expect(r.rejected[1]!.reason).toContain('上限');
    expect(r.rejected[2]!.reason).toContain('2 枚まで');
  });
});

describe('動画の受け付け', () => {
  const MP4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
  const MOV = new Uint8Array([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0]);
  const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);

  it('実バイトから動画形式を判定する', () => {
    expect(sniffVideoType(MP4)).toBe('video/mp4');
    expect(sniffVideoType(MOV)).toBe('video/quicktime');
    expect(sniffVideoType(WEBM)).toBe('video/webm');
    expect(sniffVideoType(PNG)).toBeNull();
    expect(sniffVideoType(HTML)).toBeNull();
  });

  it('画像と動画をそれぞれの上限で判定する', () => {
    const r = screenSlackFiles(
      [
        { id: 'V1', name: 'a.mp4', mimetype: 'video/mp4', size: 5000 },
        { id: 'V2', name: 'b.mov', mimetype: 'video/quicktime', size: 50_000 },
        { id: 'I1', name: 'c.png', mimetype: 'image/png', size: 100 },
        { id: 'V3', name: 'd.webm', mimetype: 'video/webm', size: 100 },
      ],
      { image: { maxBytes: 1000, maxCount: 5 }, video: { maxBytes: 10_000, maxCount: 1 } },
    );
    expect(r.accepted.map((a) => [a.file.id, a.kind])).toEqual([
      ['V1', 'video'],
      ['I1', 'image'],
    ]);
    expect(r.rejected[0]!.reason).toContain('動画のファイルサイズが上限');
    expect(r.rejected[1]!.reason).toContain('1 本まで');
  });

  it('動画が無効な設定では、動画を未対応の形式として断る', () => {
    const r = screenSlackFiles([{ id: 'V1', name: 'a.mp4', mimetype: 'video/mp4', size: 10 }], { image: { maxBytes: 1000, maxCount: 5 }, video: null });
    expect(r.rejected[0]!.reason).toContain('未対応の形式');
    expect(r.rejected[0]!.reason).not.toContain('MP4');
  });
});
