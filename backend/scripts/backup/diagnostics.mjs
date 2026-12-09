import { spawn } from 'node:child_process';

const diagnostics = new WeakMap();
const stages = new Set(['conexion_snapshot', 'pg_dump', 'pg_restore', 'r2', 'preparacion']);
const messages = {
  permisos: 'La operación informó una denegación de permisos.',
  conectividad: 'No se pudo establecer o mantener la conexión.',
  snapshot: 'No se pudo exportar o utilizar el snapshot.',
  archivo_invalido: 'El archivo no superó la comprobación de formato o integridad.',
  otro: 'La operación falló; la salida no coincide con una clasificación conocida.',
};
const safeCodes = new Set(['PG_TOOL_FAILED', 'ENOENT', 'EACCES', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT',
  'EPIPE', '42501', '08001', '08003', '08006', '08000', '22023', 'ERR_OSSL_EVP_BAD_DECRYPT', 'BACKUP_INVALID_ARCHIVE']);

/** Nunca devuelve texto bruto. Clasifica la evidencia y proyecta un mensaje de catálogo cerrado. */
export function diagnosticoSeguro(error, stage, evidence = {}) {
  if (diagnostics.has(error)) return diagnostics.get(error);
  const text = String(evidence.stderr ?? error?.stderr ?? error?.message ?? '').slice(0,65536);
  const code = error?.code;
  const name = error?.name;
  let classification = 'otro', message;
  if (code === '42501' || code === 'EACCES' || name === 'AccessDenied' || /permission denied|insufficient privilege|access denied/i.test(text)) classification = 'permisos';
  else if (['ECONNREFUSED','ECONNRESET','ENOTFOUND','ETIMEDOUT','08000','08001','08003','08006'].includes(code) ||
    /connection (?:refused|timed out|reset)|could not (?:connect|translate host)|connection to server .*failed|server closed the connection|timeout expired|network is unreachable|certificate verify failed/i.test(text)) classification = 'conectividad';
  else if (/invalid snapshot identifier|could not (?:import|export).*snapshot|snapshot.*(?:does not exist|invalid|expired|not valid)/i.test(text)) classification = 'snapshot';
  else if (code === 'BACKUP_INVALID_ARCHIVE' || code === 'ERR_OSSL_EVP_BAD_DECRYPT' ||
    /not.*valid archive|unsupported version.*file header|input file is too short|unexpected end of file|could not read.*(?:archive|input file)|unable to authenticate data/i.test(text)) classification = 'archivo_invalido';
  if (classification === 'otro' && /server version mismatch|aborting because of server version mismatch/i.test(text)) message = 'La herramienta informó incompatibilidad entre versiones de PostgreSQL.';
  if (code === 'ENOENT') message = 'No se encontró la herramienta o el archivo requerido.';
  if (name === 'SignatureDoesNotMatch') message = 'El servicio rechazó la firma de autenticación.';
  const exit = evidence.exitCode ?? error?.exitCode;
  const signal = evidence.signal ?? error?.signal;
  const http = error?.$metadata?.httpStatusCode;
  return Object.freeze({ etapa: stages.has(stage) ? stage : 'preparacion',
    codigo: safeCodes.has(code) ? code : null,
    codigoSalida: Number.isInteger(exit) ? exit : null,
    senal: ['SIGTERM','SIGKILL','SIGINT','SIGABRT','SIGSEGV','SIGPIPE'].includes(signal) ? signal : null,
    estadoHttp: Number.isInteger(http) && http >= 100 && http <= 599 ? http : null,
    clasificacion: classification, mensaje: message ?? messages[classification] });
}
export function errorDiagnostico(stage, error, evidence = {}) {
  if (diagnostics.has(error)) return error;
  const diagnostic = diagnosticoSeguro(error, stage, evidence);
  const safe = Object.assign(new Error(diagnostic.mensaje), { code: diagnostic.codigo, diagnostico: diagnostic });
  diagnostics.set(safe, diagnostic);
  return safe;
}
export async function conEtapa(stage, operation) {
  try { return await operation(); } catch (error) { throw errorDiagnostico(stage,error); }
}

/** No imprime stderr, rutas, argumentos ni entorno; la fábrica permite simular las herramientas. */
export function ejecutarHerramienta(binary, args, env, stage, spawnProcess = spawn) {
  let child;
  try { child = spawnProcess(binary, args, { env, windowsHide: true, stdio: ['pipe','pipe','pipe'] }); }
  catch (error) { throw errorDiagnostico(stage,error); }
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk).slice(0,Math.max(0,65536-stderr.length)); });
  const done = new Promise((resolve,reject) => {
    child.once('error', error => reject(errorDiagnostico(stage,error)));
    child.once('close', (code, signal) => {
      if (code === 0 && !signal) resolve();
      else reject(errorDiagnostico(stage, { code: 'PG_TOOL_FAILED' }, { stderr, exitCode: code, signal }));
    });
  });
  void done.catch(() => {});
  return { child, done };
}
