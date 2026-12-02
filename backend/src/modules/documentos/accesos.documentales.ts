import type { PoolClient } from 'pg';
import { operacion, documento, permisos } from '../../shared/documental/nucleo.js';
import { HttpError } from '../../shared/http/HttpError.js';
import { paginarAuditoria } from '../auth/auditoria-accesos.js';

type Acceso = { tipo: 'DETALLE' } |
  { tipo: 'PDF_ENLACE' | 'PDF_CONTENIDO'; archivo: string; accion?: string };

export async function registrarAccesoDocumental(cliente: PoolClient, id: string, acceso: Acceso) {
  await cliente.query('SELECT public.auditoria_registrar_apertura($1,$2,$3,$4)', [
    id, acceso.tipo, 'accion' in acceso ? acceso.accion : null, 'archivo' in acceso ? acceso.archivo : null,
  ]);
}

export function listarAccesosDocumentales(actor: string, id: string | null, pagina: number) {
  return operacion(actor, 'Consultar auditoría de accesos documentales', async (cliente, identidad) => {
    const permitido = id === null
      ? identidad.rol_id === 1
      : permisos(identidad, await documento(cliente, identidad, id)).auditar_accesos;
    if (!permitido) throw new HttpError(403, 'Auditoría de accesos documentales restringida');
    const { rows } = await cliente.query('SELECT * FROM public.auditoria_listar_aperturas($1,$2)', [
      id, (pagina - 1) * 50,
    ]);
    return paginarAuditoria(rows);
  });
}
