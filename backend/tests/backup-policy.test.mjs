import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { policy, assertSeparateBuckets, encrypt, decrypt, sha, assertRecent } from '../scripts/backup/policy.mjs';

test('horarios y retenciones independientes, sin fin de programación', () => {
  assert.deepEqual(policy('daily'), { prefix: 'daily/', days: 30, cron: '0 8 * * *' });
  assert.deepEqual(policy('weekly'), { prefix: 'weekly/', days: 90, cron: '0 9 * * 0' });
  assert.throws(() => policy('production'));
});
test('rechaza origen y destino iguales aunque cambie el prefijo', () => {
  assert.throws(() => assertSeparateBuckets('a', 'pdf', 'a', 'pdf'));
  assert.doesNotThrow(() => assertSeparateBuckets('a', 'pdf', 'a', 'backup'));
});
test('cifrado autenticado: lectura y rechazo de manipulación y clave equivocada', () => {
  const key = Buffer.alloc(32, 7), bytes = Buffer.from('backup policy');
  const encrypted = encrypt(bytes, key);
  assert.deepEqual(decrypt(encrypted, key), bytes);
  assert.notDeepEqual(encrypt(bytes, key), encrypted);
  assert.equal(sha(decrypt(encrypted, key)), sha(bytes));
  const corrupt = Buffer.from(encrypted); corrupt[22] ^= 1;
  assert.throws(() => decrypt(corrupt, key));
  assert.throws(() => decrypt(encrypted, Buffer.alloc(32, 8)));
  assert.throws(() => decrypt(encrypted.subarray(0, 20), key));
});
test('monitor alerta por copia ausente, futura, inválida o antigua por categoría', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  assert.throws(() => assertRecent(null, 'daily', now));
  assert.throws(() => assertRecent({ completedAt: 'invalid', category: 'daily' }, 'daily', now));
  assert.throws(() => assertRecent({ completedAt: new Date(now + 1).toISOString(), category: 'daily' }, 'daily', now));
  assert.throws(() => assertRecent({ completedAt: new Date(now - 31*3600000).toISOString(), category: 'daily' }, 'daily', now));
  assert.doesNotThrow(() => assertRecent({ completedAt: new Date(now - 24*3600000).toISOString(), category: 'daily' }, 'daily', now));
  assert.throws(() => assertRecent({ completedAt: new Date(now).toISOString(), category: 'daily' }, 'weekly', now));
});
