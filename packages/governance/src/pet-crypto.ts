import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * Derives a dedicated 32-byte AES-256-GCM key for user-registered external
 * balance-query API keys so apps/api never touches the model-gateway master key.
 */
function derivePetSecretKey(sessionSecret: string): Buffer {
  return createHmac('sha256', sessionSecret)
    .update('dofwd-company:pet-balance:v1')
    .digest();
}

export function encryptPetSecret(plaintext: string, sessionSecret: string): string {
  const key = derivePetSecretKey(sessionSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPetSecret(envelope: string, sessionSecret: string): string {
  const parts = envelope.split(':');
  if (parts.length !== 3) {
    throw new Error('宠物余额密钥密文格式非法');
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('宠物余额密钥密文字段缺失');
  }
  const key = derivePetSecretKey(sessionSecret);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

export function maskPetSecretHint(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
