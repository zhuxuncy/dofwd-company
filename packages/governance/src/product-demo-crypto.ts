import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * Derives a dedicated 32-byte AES-256-GCM key for product demo account credentials
 * and saved Playwright session storage states, domain-separated from session tokens
 * and model-gateway master keys.
 */
function deriveProductDemoKey(sessionSecret: string): Buffer {
  return createHmac('sha256', sessionSecret)
    .update('dofwd-company:product-demo:v1')
    .digest();
}

export function encryptProductDemoSecret(plaintext: string, sessionSecret: string): string {
  const key = deriveProductDemoKey(sessionSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptProductDemoSecret(envelope: string, sessionSecret: string): string {
  const parts = envelope.split(':');
  if (parts.length !== 3) {
    throw new Error('产品体验账号密文格式非法');
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('产品体验账号密文字段缺失');
  }
  const key = deriveProductDemoKey(sessionSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
}

export function maskProductDemoUsername(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '••••';
  const atIdx = trimmed.indexOf('@');
  if (atIdx > 0) {
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx);
    const prefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
    return `${prefix}***${domain}`;
  }
  if (trimmed.length <= 4) {
    return `${trimmed.slice(0, 1)}***`;
  }
  return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
}
