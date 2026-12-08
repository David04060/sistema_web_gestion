import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function policy(category) {
  if (category === 'daily') return { prefix: 'daily/', days: 30, cron: '0 8 * * *' };
  if (category === 'weekly') return { prefix: 'weekly/', days: 90, cron: '0 9 * * 0' };
  throw new Error('Categoría no autorizada');
}
export function assertSeparateBuckets(sourceAccount, sourceBucket, targetAccount, targetBucket) {
  if (!sourceAccount || !sourceBucket || !targetAccount || !targetBucket ||
      (sourceAccount === targetAccount && sourceBucket === targetBucket)) throw new Error('Destino de respaldo no separado');
}
export function encrypt(bytes, key) {
  if (key.length !== 32) throw new Error('Clave inválida');
  const header = Buffer.concat([Buffer.from('DOCBKP01'), randomBytes(12)]);
  const cipher = createCipheriv('aes-256-gcm', key, header.subarray(8));
  cipher.setAAD(header);
  return Buffer.concat([header, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
export function decrypt(bytes, key) {
  if (bytes.length < 36 || !bytes.subarray(0,8).equals(Buffer.from('DOCBKP01'))) throw new Error('Archivo inválido');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(8,20));
  decipher.setAAD(bytes.subarray(0,20)); decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(20,-16)), decipher.final()]);
}
export function assertRecent(marker, category, now = Date.now()) {
  policy(category);
  const age = now - Date.parse(marker?.completedAt);
  const limit = (category === 'daily' ? 30 : 192) * 3600000;
  if (marker?.category !== category || !Number.isFinite(age) || age < 0 || age > limit) throw new Error('Copia ausente o vencida: ' + category);
}
