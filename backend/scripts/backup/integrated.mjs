/** Herramienta operativa: nunca arranca Express, restaura SQL ni escribe en R2 origen. */
import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { getCACertificates } from 'node:tls';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { URL, pathToFileURL } from 'node:url';
import { crearArchivoCifrado, verificarArchivoCifrado } from './encrypted-archive.mjs';
import { policy, sha, encrypt, decrypt, assertRecent } from './policy.mjs';

import { conEtapa, diagnosticoSeguro, errorDiagnostico } from './diagnostics.mjs';

const env = process.env;
function requireEnv(name) { if (!env[name]) throw new Error('Falta configuración: ' + name); return env[name]; }
function client(prefix) {
  const account = requireEnv(prefix + 'ACCOUNT_ID');
  if (!/^[a-f0-9]{32}$/.test(account)) throw new Error('Account ID inválido');
  return new S3Client({ region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: requireEnv(prefix + 'ACCESS_KEY_ID'), secretAccessKey: requireEnv(prefix + 'SECRET_ACCESS_KEY') }, maxAttempts: 3 });
}
async function get(s3, bucket, key, maxBytes = 128*1024*1024) {
  return conEtapa('r2', async () => {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (Number(response.ContentLength) > maxBytes) { response.Body.destroy(); throw new Error('Objeto excede límite'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.Body) {
    size += chunk.length;
    if (size > maxBytes) { response.Body.destroy(); throw new Error('Objeto excede límite'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
  });
}
async function putVerified(s3, bucket, objectKey, bytes) {
  return conEtapa('r2', async () => {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: bytes, IfNoneMatch: '*' }));
  const downloaded = await get(s3, bucket, objectKey);
  if (sha(bytes) !== sha(downloaded)) throw errorDiagnostico('r2', { code: 'BACKUP_INVALID_ARCHIVE' });
  return downloaded;
  });
}
async function backup(category) {
  const p = policy(category), key = Buffer.from(requireEnv('BACKUP_KEY_BASE64'), 'base64');
  if (key.length !== 32) throw new Error('Clave persistente debe tener 32 bytes');
  if (env.R2_PRIVATE_BUCKET_CONFIRMED !== 'true') throw new Error('Falta confirmación del destino privado');
  const target = await conEtapa('r2', async () => client('R2_'));
  const bucket = env.R2_BUCKET;
  // Permisos de lectura/listado del destino se comprueban antes de consultar la base.
  await conEtapa('r2', () => target.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: p.prefix, MaxKeys: 1 })));
  const { abrirProduccionLectura, PRODUCTION_DATABASE_NAME } = await conEtapa('conexion_snapshot', () => import('../production-config.mjs'));
  const session = await conEtapa('conexion_snapshot', () => abrirProduccionLectura({ respaldoCompleto: true }));
  if (session.identidad.base_datos !== PRODUCTION_DATABASE_NAME) {
    await conEtapa('conexion_snapshot', () => session.cerrar()); target.destroy();
    throw errorDiagnostico('conexion_snapshot', new Error('identidad no autorizada'));
  }
  const startedAt = new Date().toISOString();
  const root = p.prefix + startedAt.replaceAll(':','-') + '-' + randomUUID() + '/';
  const dir = resolve('../.private/production/periodic', category);
  await mkdir(dir, { recursive: true });
  try {
    // pg_dump captura únicamente PostgreSQL bajo una transacción de solo lectura.
    const { snapshot, captured_at } = (await conEtapa('conexion_snapshot', () => session.cliente.query('SELECT pg_export_snapshot() snapshot, clock_timestamp()::text captured_at'))).rows[0];
    const manifest = { format: 1, category, retentionDays: p.days, startedAt, capturedAt: captured_at,
      project: session.configuracion.NEON_PROJECT_ID, branch: session.configuracion.NEON_BRANCH_ID,
      database: PRODUCTION_DATABASE_NAME, snapshot, commit: env.GITHUB_SHA ?? null,
      keyId: sha(key).slice(0,16) };
    const url = new URL(session.configuracion.DATABASE_URL);
    const ca = join(dir, 'ca.pem'); await writeFile(ca, getCACertificates('default').join('\n'));
    const pgEnv = { ...env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGDATABASE: PRODUCTION_DATABASE_NAME,
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: ca, PGOPTIONS: '-c default_transaction_read_only=on', PGCONNECT_TIMEOUT: '20' };
    // Directorio por ejecución: no se reutiliza ni se sobrescribe un archivo anterior.
    const runDir = join(dir, randomUUID()); await mkdir(runDir);
    const dumpPath = join(runDir, 'database.dump.enc');
    const pgDump = env.PG_DUMP_PATH || 'pg_dump', pgRestore = env.PG_RESTORE_PATH || 'pg_restore';
    manifest.dump = await crearArchivoCifrado({ pgDump, pgRestore, entorno: pgEnv, destino: dumpPath, key, snapshot });
    const dumpBytes = await conEtapa('pg_dump', () => readFile(dumpPath));
    if (dumpBytes.length > 128*1024*1024) throw errorDiagnostico('pg_dump', new Error('Límite operativo del volcado excedido'));
    manifest.dump.objectKey = root + 'database.dump.enc';
    const remoteDump = await putVerified(target, bucket, manifest.dump.objectKey, dumpBytes);
    const remotePath = join(runDir, 'remote.dump.enc'); await conEtapa('r2', () => writeFile(remotePath, remoteDump, { flag: 'wx', mode: 0o600 }));
    await verificarArchivoCifrado({ archivo: remotePath, key, pgRestore, entorno: pgEnv, plainSha256: manifest.dump.plainSha256 });
    manifest.completedAt = new Date().toISOString();
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const manifestKey = root + 'manifest.json.enc';
    const remoteManifest = await putVerified(target, bucket, manifestKey, encrypt(manifestBytes, key));
    if (sha(await conEtapa('r2', async () => decrypt(remoteManifest,key))) !== sha(manifestBytes)) throw errorDiagnostico('r2', { code: 'BACKUP_INVALID_ARCHIVE' });
    // El marcador se escribe al final y acredita que el respaldo PostgreSQL se verificó en remoto.
    const marker = { format: 1, category, completedAt: manifest.completedAt, startedAt, retentionDays: p.days,
      manifestKey, manifestSha256: sha(remoteManifest), dumpSha256: manifest.dump.sha256,
      keyId: manifest.keyId, encrypted: true, verified: true };
    await putVerified(target, bucket, root + 'COMPLETE.json', Buffer.from(JSON.stringify(marker)));
    console.log(JSON.stringify({ category, completedAt: marker.completedAt, verified: true }));
  } finally { await conEtapa('conexion_snapshot', () => session.cerrar()); target.destroy(); }
}
async function monitor() {
  const s3 = await conEtapa('r2', async () => client('R2_')), bucket = requireEnv('R2_BUCKET');
  try {
    for (const category of ['daily','weekly']) {
      let token, newest = null;
      do {
        const page = await conEtapa('r2', () => s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: policy(category).prefix, ContinuationToken: token })));
        for (const item of page.Contents ?? []) if (item.Key.endsWith('/COMPLETE.json')) {
          const marker = await conEtapa('r2', async () => JSON.parse((await get(s3,bucket,item.Key,65536)).toString('utf8')));
          if (!marker.verified || !marker.encrypted || marker.category !== category) throw errorDiagnostico('r2', { code: 'BACKUP_INVALID_ARCHIVE' });
          const encryptedManifest = await get(s3,bucket,marker.manifestKey);
          if (sha(encryptedManifest) !== marker.manifestSha256) throw errorDiagnostico('r2', { code: 'BACKUP_INVALID_ARCHIVE' });
          if (!newest || marker.completedAt > newest.completedAt) newest = marker;
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
        if (page.IsTruncated && !token) throw new Error('Listado incompleto');
      } while (token);
      assertRecent(newest,category);
      console.log(JSON.stringify({ category, recent: true, completedAt: newest.completedAt }));
    }
  } finally { s3.destroy(); }
}
/** Entrada inyectable para probar el registro sin conexión, credenciales ni procesos reales. */
export async function ejecutarConDiagnostico(action, { ejecutarBackup = backup, ejecutarMonitor = monitor, registrar = console.error } = {}) {
  try {
    if (action === 'monitor') await ejecutarMonitor(); else await ejecutarBackup(action);
    return true;
  } catch (error) {
    registrar(JSON.stringify({ backupFailed: true, action: ['daily','weekly','monitor'].includes(action) ? action : 'desconocida',
      diagnostico: diagnosticoSeguro(error, 'preparacion') }));
    return false;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!(await ejecutarConDiagnostico(process.argv[2]))) process.exitCode = 1;
}
