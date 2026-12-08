/** Herramienta operativa: nunca arranca Express, restaura SQL ni escribe en R2 origen. */
import { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { getCACertificates } from 'node:tls';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { abrirProduccionLectura } from '../production-config.mjs';
import { crearArchivoCifrado, verificarArchivoCifrado } from './encrypted-archive.mjs';
import { policy, assertSeparateBuckets, sha, encrypt, decrypt, assertRecent } from './policy.mjs';

const env = process.env;
function requireEnv(name) { if (!env[name]) throw new Error('Falta configuración: ' + name); return env[name]; }
function client(prefix) {
  const account = requireEnv(prefix + 'ACCOUNT_ID');
  if (!/^[a-f0-9]{32}$/.test(account)) throw new Error('Account ID inválido');
  return new S3Client({ region: 'auto', endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: requireEnv(prefix + 'ACCESS_KEY_ID'), secretAccessKey: requireEnv(prefix + 'SECRET_ACCESS_KEY') }, maxAttempts: 3 });
}
async function get(s3, bucket, key, maxBytes = 128*1024*1024) {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (Number(response.ContentLength) > maxBytes) { response.Body.destroy(); throw new Error('Objeto excede límite'); }
  const chunks = []; let size = 0;
  for await (const chunk of response.Body) {
    size += chunk.length;
    if (size > maxBytes) { response.Body.destroy(); throw new Error('Objeto excede límite'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function putVerified(s3, bucket, objectKey, bytes) {
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: bytes, IfNoneMatch: '*' }));
  const downloaded = await get(s3, bucket, objectKey);
  if (sha(bytes) !== sha(downloaded)) throw new Error('Hash remoto incorrecto');
  return downloaded;
}
async function validatePdf(bytes) {
  if (!bytes.subarray(0,8).toString('ascii').match(/^%PDF-[12]\.[0-9]/)) throw new Error('Cabecera PDF inválida');
  const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  if (!pdf.getPageCount()) throw new Error('PDF sin páginas');
}
async function backup(category) {
  const p = policy(category), key = Buffer.from(requireEnv('BACKUP_KEY_BASE64'), 'base64');
  if (key.length !== 32) throw new Error('Clave persistente debe tener 32 bytes');
  assertSeparateBuckets(requireEnv('R2_PDF_ACCOUNT_ID'), requireEnv('R2_PDF_BUCKET'), requireEnv('R2_ACCOUNT_ID'), requireEnv('R2_BUCKET'));
  if (env.R2_PRIVATE_BUCKET_CONFIRMED !== 'true') throw new Error('Falta confirmación del destino privado');
  const source = client('R2_PDF_'), target = client('R2_');
  const bucket = env.R2_BUCKET;
  // Permisos de lectura/listado del destino se comprueban antes de consultar la base.
  await target.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: p.prefix, MaxKeys: 1 }));
  const session = await abrirProduccionLectura({ respaldoCompleto: true });
  const startedAt = new Date().toISOString();
  const root = p.prefix + startedAt.replaceAll(':','-') + '-' + randomUUID() + '/';
  const dir = resolve('../.private/production/periodic', category);
  await mkdir(dir, { recursive: true });
  try {
    // Exportación y referencias comparten la transacción REPEATABLE READ READ ONLY.
    const { snapshot, captured_at } = (await session.cliente.query('SELECT pg_export_snapshot() snapshot, clock_timestamp()::text captured_at')).rows[0];
    const refs = (await session.cliente.query(`
      SELECT 'documentos_pdf' origen, documento_id::text documento_id, revision::text revision,
        clave_r2 clave, tamano_bytes tamano, false eliminado
      FROM public.documentos_pdf
      UNION ALL
      SELECT 'acciones_documento', a.documento_id::text, a.id::text, a.pdf_clave, a.pdf_tamano,
        EXISTS (SELECT 1 FROM public.pdf_objetos_pendientes o WHERE o.clave_r2=a.pdf_clave AND o.eliminado_en IS NOT NULL)
      FROM public.acciones_documento a WHERE a.pdf_clave IS NOT NULL
      ORDER BY clave, origen, revision`)).rows;
    const manifest = { format: 1, category, retentionDays: p.days, startedAt, capturedAt: captured_at,
      project: session.configuracion.NEON_PROJECT_ID, branch: session.configuracion.NEON_BRANCH_ID,
      database: 'neondb', snapshot, commit: env.GITHUB_SHA ?? null, sourcePdfBucket: env.R2_PDF_BUCKET,
      keyId: sha(key).slice(0,16), references: refs, objects: [] };
    const copied = new Map();
    for (const ref of refs) {
      if (ref.eliminado) continue; // Borrado histórico confirmado en el MISMO snapshot.
      if (copied.has(ref.clave)) {
        if (copied.get(ref.clave).bytes !== ref.tamano) throw new Error('Referencias PDF incompatibles');
        continue;
      }
      // El cliente de origen solo recibe GetObjectCommand. Nunca PUT, COPY ni DELETE.
      const bytes = await get(source, env.R2_PDF_BUCKET, ref.clave, 15728640);
      if (bytes.length !== ref.tamano) throw new Error('Tamaño PDF no corresponde al snapshot');
      await validatePdf(bytes);
      const objectKey = root + 'pdf/' + sha(ref.clave) + '.enc';
      const encrypted = encrypt(bytes, key);
      const remote = await putVerified(target, bucket, objectKey, encrypted);
      const plain = decrypt(remote, key);
      if (sha(plain) !== sha(bytes)) throw new Error('PDF remoto ilegible');
      await validatePdf(plain);
      const item = { sourceKey: ref.clave, objectKey, bytes: bytes.length, plainSha256: sha(bytes), sha256: sha(encrypted) };
      copied.set(ref.clave, item); manifest.objects.push(item);
    }
    const url = new URL(session.configuracion.DATABASE_URL);
    const ca = join(dir, 'ca.pem'); await writeFile(ca, getCACertificates('default').join('\n'));
    const pgEnv = { ...env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGDATABASE: 'neondb',
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: ca, PGOPTIONS: '-c default_transaction_read_only=on', PGCONNECT_TIMEOUT: '20' };
    // Directorio por ejecución: no se reutiliza ni se sobrescribe un archivo anterior.
    const runDir = join(dir, randomUUID()); await mkdir(runDir);
    const dumpPath = join(runDir, 'database.dump.enc');
    const pgDump = env.PG_DUMP_PATH || 'pg_dump', pgRestore = env.PG_RESTORE_PATH || 'pg_restore';
    manifest.dump = await crearArchivoCifrado({ pgDump, pgRestore, entorno: pgEnv, destino: dumpPath, key, snapshot });
    const dumpBytes = await readFile(dumpPath);
    if (dumpBytes.length > 128*1024*1024) throw new Error('Dump excede 128 MiB; revisar límite antes de ampliar');
    manifest.dump.objectKey = root + 'database.dump.enc';
    const remoteDump = await putVerified(target, bucket, manifest.dump.objectKey, dumpBytes);
    const remotePath = join(runDir, 'remote.dump.enc'); await writeFile(remotePath, remoteDump, { flag: 'wx', mode: 0o600 });
    await verificarArchivoCifrado({ archivo: remotePath, key, pgRestore, entorno: pgEnv, plainSha256: manifest.dump.plainSha256 });
    manifest.completedAt = new Date().toISOString();
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const manifestKey = root + 'manifest.json.enc';
    const remoteManifest = await putVerified(target, bucket, manifestKey, encrypt(manifestBytes, key));
    if (sha(decrypt(remoteManifest,key)) !== sha(manifestBytes)) throw new Error('Manifiesto remoto inválido');
    // Último objeto: solo su presencia acredita un conjunto completo. Sin claves de PDF ni datos personales.
    const marker = { format: 1, category, completedAt: manifest.completedAt, startedAt, retentionDays: p.days,
      manifestKey, manifestSha256: sha(remoteManifest), pdfCount: manifest.objects.length, dumpSha256: manifest.dump.sha256,
      keyId: manifest.keyId, encrypted: true, verified: true };
    await putVerified(target, bucket, root + 'COMPLETE.json', Buffer.from(JSON.stringify(marker)));
    console.log(JSON.stringify({ category, completedAt: marker.completedAt, pdfCount: marker.pdfCount, verified: true }));
  } finally { await session.cerrar(); source.destroy(); target.destroy(); }
}
async function monitor() {
  const s3 = client('R2_'), bucket = requireEnv('R2_BUCKET');
  try {
    for (const category of ['daily','weekly']) {
      let token, newest = null;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: policy(category).prefix, ContinuationToken: token }));
        for (const item of page.Contents ?? []) if (item.Key.endsWith('/COMPLETE.json')) {
          const marker = JSON.parse((await get(s3,bucket,item.Key,65536)).toString('utf8'));
          if (!marker.verified || !marker.encrypted || marker.category !== category) throw new Error('Marcador inválido');
          const encryptedManifest = await get(s3,bucket,marker.manifestKey);
          if (sha(encryptedManifest) !== marker.manifestSha256) throw new Error('Manifiesto ausente o alterado');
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
const action = process.argv[2];
try {
  if (action === 'monitor') await monitor(); else await backup(action);
} catch (error) {
  // No publicar mensajes SDK/SQL: pueden contener host, claves de objeto o metadatos privados.
  console.error(JSON.stringify({ backupFailed: true, action, type: error.name, code: error.code ?? error.$metadata?.httpStatusCode ?? null }));
  process.exitCode = 1;
}
