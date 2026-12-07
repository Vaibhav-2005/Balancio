import { DeleteObjectCommand, PutObjectCommand, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ACCEPTED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES } from '@balancio/shared';
import { extname, basename } from 'node:path';

export interface AttachmentStorage {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  signedReadUrl(key: string, fileName: string, contentType: string): Promise<string>;
  remove(key: string): Promise<void>;
}

export const DEFAULT_ATTACHMENT_BUCKET = 'balancio-attachments';
const extensions: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.pdf': 'application/pdf', '.txt': 'text/plain', '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

export function validateAttachment(file: { originalname: string; mimetype: string; size: number; buffer: Buffer }) {
  const fileName = basename(file.originalname.replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 255);
  const expected = extensions[extname(fileName).toLowerCase()];
  if (!fileName || !expected || !ACCEPTED_ATTACHMENT_TYPES.includes(expected as typeof ACCEPTED_ATTACHMENT_TYPES[number])) throw new Error('Unsupported file type');
  if (file.mimetype !== expected && file.mimetype !== 'application/octet-stream' && !(expected === 'text/csv' && file.mimetype === 'text/plain')) throw new Error('File type does not match its extension');
  if (file.size < 1 || file.size > MAX_ATTACHMENT_BYTES) throw new Error('File must be between 1 byte and 10 MB');
  const bytes = file.buffer;
  const header = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  const valid = expected === 'image/jpeg' ? header(0xff, 0xd8, 0xff)
    : expected === 'image/png' ? header(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    : expected === 'image/gif' ? bytes.subarray(0, 6).toString() === 'GIF87a' || bytes.subarray(0, 6).toString() === 'GIF89a'
    : expected === 'image/webp' ? bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
    : expected === 'application/pdf' ? bytes.subarray(0, 5).toString() === '%PDF-'
    : expected.includes('openxmlformats') ? header(0x50, 0x4b, 0x03, 0x04)
    : isText(bytes);
  if (!valid) throw new Error('File content does not match its type');
  return { fileName, contentType: expected, sizeBytes: file.size };
}

function isText(bytes: Buffer) {
  if (bytes.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
}

export function createAttachmentStorage(): AttachmentStorage {
  const attachmentBucket = process.env.ATTACHMENTS_BUCKET || DEFAULT_ATTACHMENT_BUCKET;
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const region = process.env.AWS_REGION;
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!endpoint || !region || !accessKeyId || !secretAccessKey) throw new Error('Neon object storage AWS_* environment variables are required');
  const s3 = new S3Client({ endpoint, region, credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true });
  return {
    async put(key, bytes, contentType) {
      await s3.send(new PutObjectCommand({ Bucket: attachmentBucket, Key: key, Body: bytes, ContentType: contentType }));
    },
    async signedReadUrl(key, fileName, contentType) {
      const disposition = `${contentType.startsWith('image/') || contentType === 'application/pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`;
      return getSignedUrl(s3, new GetObjectCommand({ Bucket: attachmentBucket, Key: key, ResponseContentDisposition: disposition }), { expiresIn: 60 });
    },
    async remove(key) { await s3.send(new DeleteObjectCommand({ Bucket: attachmentBucket, Key: key })); }
  };
}
