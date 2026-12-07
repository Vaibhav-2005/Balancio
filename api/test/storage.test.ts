import { describe, expect, it } from 'vitest';
import { validateAttachment } from '../src/storage';

const input = (name: string, mime: string, bytes: Buffer) => ({ originalname: name, mimetype: mime, buffer: bytes, size: bytes.length });
describe('attachment validation', () => {
  it('accepts a PNG and normalizes the file name', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    expect(validateAttachment(input('folder\\photo.png', 'image/png', png))).toMatchObject({ fileName: 'photo.png', contentType: 'image/png' });
  });
  it('rejects executable and spoofed files', () => {
    expect(() => validateAttachment(input('run.exe', 'application/octet-stream', Buffer.from('test')))).toThrow('Unsupported file type');
    expect(() => validateAttachment(input('fake.png', 'image/png', Buffer.from('not a png')))).toThrow('File content does not match');
  });
  it('rejects empty and oversized files', () => {
    expect(() => validateAttachment(input('a.txt', 'text/plain', Buffer.alloc(0)))).toThrow('between 1 byte and 10 MB');
    expect(() => validateAttachment(input('a.txt', 'text/plain', Buffer.alloc(10 * 1024 * 1024 + 1, 65)))).toThrow('between 1 byte and 10 MB');
  });
});
