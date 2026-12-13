import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Buffer } from 'node:buffer';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { diagnosticoSeguro, conEtapa, ejecutarHerramienta } from '../scripts/backup/diagnostics.mjs';
import { crearArchivoCifrado, verificarArchivoCifrado } from '../scripts/backup/encrypted-archive.mjs';
import { ejecutarConDiagnostico } from '../scripts/backup/integrated.mjs';

// Herramientas en memoria: no ejecutan procesos, SQL ni red.
function herramienta({ stderr = '', code = 0, output = 'contenido local', signal = null, spawnError } = {}) {
  return () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; };
    Promise.resolve().then(() => {
      if (spawnError) { child.emit('error', spawnError); return; }
      child.stderr.end(stderr); child.stdout.end(output);
      child.emit('close', code, signal);
    });
    return child;
  };
}

test('clasifica solo evidencia y publica campos controlados sin secretos ni SQL', () => {
  const privateText = 'postgresql://persona:clave@host.privado/base password=clave SELECT dato_secreto FROM tabla_privada';
  const cases = [
    ['pg_dump', 'permission denied for table tabla_privada', 'permisos'],
    ['pg_dump', 'connection to server failed: Connection refused', 'conectividad'],
    ['pg_dump', 'invalid snapshot identifier: secreto-snapshot', 'snapshot'],
    ['pg_restore', 'input file does not appear to be a valid archive', 'archivo_invalido'],
    ['pg_restore', 'unsupported version (1.16) in file header', 'archivo_invalido'],
    ['pg_dump', 'server version mismatch', 'otro'],
    ['pg_dump', '', 'otro'],
  ];
  for (const [stage, stderr, classification] of cases) {
    const result = diagnosticoSeguro(Object.assign(new Error(stderr + ' ' + privateText), { stderr, exitCode: 1 }), stage);
    assert.equal(result.etapa, stage); assert.equal(result.clasificacion, classification); assert.equal(result.codigoSalida, 1);
    const logged = JSON.stringify(result);
    for (const word of ['postgresql:', 'persona', 'clave', 'host.privado', 'dato_secreto', 'tabla_privada', 'SELECT', 'secreto-snapshot']) assert.ok(!logged.includes(word), word);
  }
  assert.equal(diagnosticoSeguro(new Error(privateText), 'pg_dump').clasificacion, 'otro');
});

test('el registro final conserva la etapa interna y nunca serializa salida, stack o secretos', async () => {
  const captured = [];
  const secret = 'https://usuario:password@host-privado/neondb?token=token-privado SELECT datos_personales';
  for (const [stage, classification, raw] of [
    ['conexion_snapshot','conectividad','connection refused'],
    ['conexion_snapshot','snapshot','could not export snapshot'],
    ['pg_dump','otro','server version mismatch'],
    ['pg_restore','archivo_invalido','input file is too short'],
    ['r2','otro','SignatureDoesNotMatch'],
  ]) {
    const operation = () => conEtapa(stage, async () => { throw new Error(raw + ' ' + secret); });
    assert.equal(await ejecutarConDiagnostico('daily', { ejecutarBackup: operation, registrar: line => captured.push(line) }), false);
    const log = JSON.parse(captured.at(-1));
    assert.equal(log.diagnostico.etapa,stage); assert.equal(log.diagnostico.clasificacion,classification);
    for (const word of ['https://','usuario','password','host-privado','token-privado','SELECT','datos_personales','stack','stderr']) assert.ok(!captured.at(-1).includes(word),word);
  }
  assert.equal(await ejecutarConDiagnostico(secret, { ejecutarBackup: async () => { throw new Error(secret); }, registrar: line => captured.push(line) }),false);
  assert.equal(JSON.parse(captured.at(-1)).action,'desconocida');
  assert.equal(await ejecutarConDiagnostico('monitor', { ejecutarMonitor: async () => {}, registrar: () => assert.fail('No debe registrar fallos') }),true);
});

test('spawn síncrono y errores no reconocidos no se atribuyen a permisos', () => {
  assert.throws(() => ejecutarHerramienta('privado', [], {}, 'pg_dump', () => { throw Object.assign(new Error('privado'), { code: 'ENOENT' }); }), e => {
    assert.equal(e.diagnostico.etapa,'pg_dump'); assert.equal(e.diagnostico.codigoSalida,null); assert.equal(e.diagnostico.clasificacion,'otro'); return true;
  });
  const result = diagnosticoSeguro(Object.assign(new Error('detalle privado'), { name: 'Error', code: 'PG_TOOL_FAILED' }), 'pg_dump');
  assert.equal(result.clasificacion,'otro'); assert.equal(result.codigoSalida,null);
});

test('conexión/snapshot y R2 conservan etapa sin serializar errores o cabeceras', async () => {
  const secretError = Object.assign(new Error('password secreto host usuario URL'), { code: '42501', detail: 'dato institucional' });
  await assert.rejects(conEtapa('conexion_snapshot', async () => { throw secretError; }), e => {
    assert.equal(e.diagnostico.etapa, 'conexion_snapshot'); assert.equal(e.diagnostico.clasificacion, 'permisos');
    assert.equal(e.diagnostico.codigoSalida, null); assert.ok(!JSON.stringify(e).includes('institucional')); return true;
  });
  const denied = Object.assign(new Error('Authorization=secreto'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
  await assert.rejects(conEtapa('r2', async () => { throw denied; }), e => {
    assert.equal(e.diagnostico.etapa, 'r2'); assert.equal(e.diagnostico.estadoHttp, 403); assert.equal(e.diagnostico.clasificacion, 'permisos'); return true;
  });
  assert.equal(diagnosticoSeguro(Object.assign(new Error('secreto'), { name: 'SignatureDoesNotMatch' }), 'r2').clasificacion, 'otro');
});

test('herramientas simuladas distinguen pg_dump/pg_restore, exit code, señal y fallo de arranque', async () => {
  for (const stage of ['pg_dump', 'pg_restore']) {
    const run = ejecutarHerramienta('ruta-privada', [], {}, stage, herramienta({ code: 7, stderr: 'permission denied for table secreto' }));
    run.child.stdin.end(); await assert.rejects(run.done, e => {
      assert.equal(e.diagnostico.etapa, stage); assert.equal(e.diagnostico.codigoSalida, 7); assert.equal(e.diagnostico.clasificacion, 'permisos'); return true;
    });
  }
  const signalled = ejecutarHerramienta('x', [], {}, 'pg_dump', herramienta({ code: null, signal: 'SIGTERM' }));
  await assert.rejects(signalled.done, e => { assert.equal(e.diagnostico.senal, 'SIGTERM'); assert.equal(e.diagnostico.codigoSalida, null); return true; });
  const absent = ejecutarHerramienta('secreto', [], {}, 'pg_dump', herramienta({ spawnError: Object.assign(new Error('secreto'), { code: 'ENOENT' }) }));
  await assert.rejects(absent.done, e => { assert.equal(e.diagnostico.codigo, 'ENOENT'); assert.ok(!JSON.stringify(e).includes('secreto')); return true; });
});

test('flujo cifrado: fallo real simulado de dump y restore conserva etapa original', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backup-diagnostics-'));
  const key = Buffer.alloc(32, 7);
  try {
    await assert.rejects(crearArchivoCifrado({ pgDump: 'dump', pgRestore: 'restore', entorno: {}, destino: join(dir,'dump-fail.enc'), key,
      spawnProcess: herramienta({ code: 2, stderr: 'invalid snapshot identifier: secreto' }) }), e => {
      assert.equal(e.diagnostico.etapa, 'pg_dump'); assert.equal(e.diagnostico.clasificacion, 'snapshot'); return true;
    });
    let count = 0;
    await assert.rejects(crearArchivoCifrado({ pgDump: 'dump', pgRestore: 'restore', entorno: {}, destino: join(dir,'restore-fail.enc'), key,
      spawnProcess: (...args) => (++count === 1 ? herramienta({}) : herramienta({ code: 1, stderr: 'input file does not appear to be a valid archive' }))(...args) }), e => {
      assert.equal(e.diagnostico.etapa, 'pg_restore'); assert.equal(e.diagnostico.codigoSalida, 1); return true;
    });
    // Cambiar el archivo cifrado debe fallar antes de lanzar pg_restore.
    const path = join(dir,'restore-fail.enc'); const bytes = await readFile(path); bytes[22] ^= 1; await writeFile(path, bytes);
    await assert.rejects(verificarArchivoCifrado({ archivo: path, key, pgRestore: 'restore', entorno: {}, plainSha256: createHash('sha256').update('contenido local').digest('hex'),
      spawnProcess: () => { throw new Error('No debe ejecutarse'); } }), e => {
      assert.equal(e.diagnostico.etapa, 'pg_restore'); assert.equal(e.diagnostico.clasificacion, 'archivo_invalido'); assert.equal(e.diagnostico.codigoSalida, null); return true;
    });
    const result = await crearArchivoCifrado({ pgDump: 'dump', pgRestore: 'restore', entorno: {}, destino: join(dir,'ok.enc'), key,
      spawnProcess: herramienta({}) });
    assert.equal(result.integridadGcm,true); assert.equal(result.legible,true); assert.equal(result.pgRestoreSoloDecodificacion,true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
