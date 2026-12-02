import { z } from 'zod';
import { pool } from '../../config/database.js';
import { operacion } from '../../shared/documental/nucleo.js';
import { HttpError } from '../../shared/http/HttpError.js';
import { buscarPorIdentificador } from './auth.repository.js';

export const paginaAuditoria = z.object({
  pagina: z.coerce.number().int().min(1).max(100000).default(1),
}).strict();

export function paginarAuditoria<T>(filas: T[]) {
  return { eventos: filas.slice(0, 50), hay_mas: filas.length > 50 };
}

export async function registrarIngreso(
  identificador: string | null,
  cuenta?: string,
  sesion?: { id: string; venceEn: Date },
) {
  await pool.query('SELECT public.auditoria_registrar_ingreso($1,$2,$3,$4)', [
    identificador, cuenta ?? null, sesion?.id ?? null, sesion?.venceEn ?? null,
  ]);
}

/** Registra rechazos de validación o del límite HTTP sin leer la contraseña. */
export async function registrarRechazo(entrada: unknown) {
  const identificador = typeof entrada === 'string' ? entrada.trim().slice(0, 254).replaceAll('\0', '') : '';
  const cuenta = identificador ? await buscarPorIdentificador(identificador) : null;
  await registrarIngreso(identificador || null, cuenta?.id);
}

export async function sesionVigente(sesion: string, actor: string) {
  const { rows } = await pool.query<{ vigente: boolean }>(
    'SELECT public.auditoria_sesion_vigente($1,$2) vigente', [sesion, actor],
  );
  return rows[0].vigente;
}

export async function cerrarSesionAuditada(actor: string, sesion: string) {
  await operacion(actor, 'Cierre manual de sesión', (cliente) =>
    cliente.query('SELECT public.auditoria_cerrar_sesion($1)', [sesion]),
  );
}

export function listarSesiones(actor: string, pagina: number) {
  return operacion(actor, 'Consultar auditoría de sesiones', async (cliente, identidad) => {
    if (identidad.rol_id !== 1) throw new HttpError(403, 'Auditoría de accesos restringida');
    const { rows } = await cliente.query('SELECT * FROM public.auditoria_listar_sesiones($1)', [
      (pagina - 1) * 50,
    ]);
    return paginarAuditoria(rows);
  });
}

export async function expirarSesiones() {
  await pool.query('SELECT public.auditoria_expirar_sesiones()');
}

export function iniciarMantenimientoSesiones() {
  const revisar = () => void expirarSesiones().catch(() =>
    console.error('No se pudo registrar el vencimiento de sesiones. Se reintentará.'),
  );
  const timer = setInterval(revisar, 60_000);
  timer.unref();
  revisar();
  return () => clearInterval(timer);
}
