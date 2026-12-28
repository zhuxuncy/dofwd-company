import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Derives a dedicated 32-byte AES-256-GCM key for creator channel secrets
 * from sessionSecret so apps/api never touches the isolated model-gateway master key.
 */
export function deriveChannelEncryptionKey(secret: string): Buffer {
  return createHmac('sha256', secret)
    .update('dofwd-company:creator-channels:v1')
    .digest();
}

export function encryptChannelSecret(plaintext: string, secret: string): string {
  const key = deriveChannelEncryptionKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptChannelSecret(envelope: string, secret: string): string {
  const parts = envelope.split(':');
  if (parts.length !== 3) {
    throw new Error('渠道密文信封格式非法');
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('渠道密文信封字段缺失');
  }
  const key = deriveChannelEncryptionKey(secret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

export function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyWebhookToken(token: string, expectedHashHex: string): boolean {
  const actualHex = hashWebhookToken(token.trim());
  const actual = Buffer.from(actualHex, 'hex');
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (actual.length !== expected.length || actual.length === 0) return false;
  return timingSafeEqual(actual, expected);
}

export function computeWebhookSignature(rawBody: Buffer | string, webhookSecret: string): string {
  return createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
}

export function verifyWebhookSignature(
  rawBody: Buffer | string,
  webhookSecret: string,
  providedSig: string,
): boolean {
  const cleaned = providedSig.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleaned)) return false;
  const expectedHex = computeWebhookSignature(rawBody, webhookSecret);
  const actual = Buffer.from(cleaned, 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function maskChannelSecretHint(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
