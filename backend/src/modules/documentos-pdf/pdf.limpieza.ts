/** Archivo: Retira de R2 los archivos sin vínculo vigente o con retención vencida y conserva una tarea para reintentar los fallos.
 */
import { pool } from '../../config/database.js';
import { prefijoPdf, type AlmacenPdf } from './pdf.storage.js';
import { perfilNeon } from '../../config/env.js';
import { HttpError } from '../../shared/http/HttpError.js';

const objetoElegible = `o.eliminado_en IS NULL
  AND o.limpiar_desde <= clock_timestamp()
  AND ($3::text IS NULL OR starts_with(o.clave_r2, $3) OR starts_with(o.clave_r2, 'tmp/' || $3))
  AND NOT EXISTS (SELECT 1 FROM documentos_pdf p WHERE p.clave_r2 = o.clave_r2)
  AND (
    (o.retener_hasta IS NULL AND NOT EXISTS (
      SELECT 1 FROM acciones_documento a WHERE a.pdf_clave = o.clave_r2))
    OR (d.situacion = 'ANULADO' AND o.retener_hasta <= clock_timestamp() AND EXISTS (
      SELECT 1 FROM acciones_documento a WHERE a.documento_id = d.id AND a.pdf_clave = o.clave_r2))
  )`;

/**
 * Recolecta claves sin vínculo vigente y adjuntos de anulados con retención vencida. Deja reintento
 * durable ante fallos de R2.
 */
export async function limpiarObjetosPdf(almacen: () => AlmacenPdf, limite = 20, id?: string) {
  // Producción nunca recoge objetos del prefijo QA heredado ni de otros entornos.
  const prefijo = perfilNeon ? prefijoPdf() : null;
  if (perfilNeon && (!prefijo || prefijo.startsWith('qa/') || prefijo.startsWith('tmp/')))
    throw new HttpError(503, 'Prefijo PDF productivo no configurado');
  const cliente = await pool.connect();
  let eliminados = 0,
    pendientes = 0;
  try {
    await cliente.query('BEGIN');
    const tamanoLote = Math.max(1, Math.min(limite, 100));
    const candidatos = (
      await cliente.query<{ documento_id: string }>(
        `SELECT o.documento_id::text FROM pdf_objetos_pendientes o
        JOIN documentos d ON d.id = o.documento_id
        WHERE ($1::bigint IS NULL OR o.documento_id = $1) AND ${objetoElegible}
        GROUP BY o.documento_id ORDER BY min(o.limpiar_desde), o.documento_id LIMIT $2`,
        [id ?? null, tamanoLote, prefijo],
      )
    ).rows;
    for (const doc of candidatos) {
      const bloqueo = await cliente.query('SELECT id FROM documentos WHERE id=$1 FOR UPDATE SKIP LOCKED', [
        doc.documento_id,
      ]);
      if (!bloqueo.rowCount) continue;
      const objetos = (
        await cliente.query<{ clave_r2: string }>(
          `SELECT o.clave_r2 FROM pdf_objetos_pendientes o
          JOIN documentos d ON d.id = o.documento_id
          WHERE o.documento_id = $1 AND ${objetoElegible}
          ORDER BY o.limpiar_desde, o.clave_r2 LIMIT $2 FOR UPDATE OF o SKIP LOCKED`,
          [doc.documento_id, tamanoLote, prefijo],
        )
      ).rows;
      for (const objeto of objetos) {
        let fallo = false;
        try {
          await almacen().eliminar(objeto.clave_r2);
        } catch {
          fallo = true;
        }
        if (fallo) {
          await cliente.query(
            `UPDATE
  pdf_objetos_pendientes
SET
  intentos = intentos + 1,
  limpiar_desde = clock_timestamp() + CASE WHEN retener_hasta IS NULL THEN interval '1 minute' ELSE interval '5 minutes' END
WHERE
  clave_r2 = $1`,
            [objeto.clave_r2],
          );
          pendientes++;
        } else {
          await cliente.query(
            'UPDATE pdf_objetos_pendientes SET eliminado_en=clock_timestamp(),intentos=intentos+1 WHERE clave_r2=$1',
            [objeto.clave_r2],
          );
          eliminados++;
        }
        const accion = fallo ? 'LIMPIEZA_PENDIENTE' : 'LIMPIEZA_COMPLETADA';
        await cliente.query('INSERT INTO pdf_eventos(documento_id,accion) VALUES($1,$2)', [
          doc.documento_id,
          accion,
        ]);
      }
    }
    await cliente.query('COMMIT');
    return { eliminados, pendientes };
  } catch (e) {
    await cliente.query('ROLLBACK');
    throw e;
  } finally {
    cliente.release();
  }
}
