import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { apiRequest } from '../../../api/client';
import { useConsulta } from '../../../hooks/useConsulta';
import { EstadoCarga } from '../../../components/ui/EstadoCarga';
import styles from '../../../components/ui/Admin.module.css';
import { useAuth } from '../hooks/useAuth';

const base = z.object({ id: z.string(), usuario: z.string().nullable(), rol: z.string().nullable(), fecha: z.string() });
const sesiones = z.object({
  eventos: z.array(base.extend({
    identificador: z.string().nullable(),
    tipo: z.enum(['INICIO', 'CIERRE']),
    resultado: z.enum(['EXITOSO', 'FALLIDO']),
    cierre: z.enum(['MANUAL', 'EXPIRACION']).nullable(),
  })),
  hay_mas: z.boolean(),
});
const documentos = z.object({
  eventos: z.array(base.extend({
    codigo: z.string(),
    documento_id: z.string(),
    tipo: z.enum(['DETALLE', 'PDF_ENLACE', 'PDF_CONTENIDO']),
    archivo: z.string().nullable(),
    accion_id: z.string().nullable(),
    delegaciones: z.array(z.string()),
  })),
  hay_mas: z.boolean(),
});
const tipoDocumental = {
  DETALLE: 'Consulta del detalle',
  PDF_ENLACE: 'Enlace de acceso al PDF emitido',
  PDF_CONTENIDO: 'Contenido del PDF preparado para entrega',
};
const fechaPeru = new Intl.DateTimeFormat('es-PE', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Lima',
});
const fechaCelda = (fecha: string) => <time dateTime={fecha}>{fechaPeru.format(new Date(fecha))}</time>;

function TablaAuditoria({
  nombre, columnas, filas, pagina, cambiar, hayMas, cargando,
}: {
  nombre: string; columnas: string[]; filas: { id: string; celdas: ReactNode[] }[];
  pagina: number; cambiar: (pagina: number) => void; hayMas: boolean; cargando: boolean;
}) {
  return (
    <>
      {filas.length === 0 ? <p>No hay eventos en esta página.</p> : (
        <div className={styles.tabla}>
          <table aria-label={nombre}>
            <thead><tr>{columnas.map((columna) => <th key={columna} scope="col">{columna}</th>)}</tr></thead>
            <tbody>
              {filas.map(({ id, celdas }) => (
                <tr key={id}>
                  {celdas.map((celda, i) => <td key={columnas[i]} data-label={columnas[i]}>{celda ?? '—'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className={styles.paginacion} aria-label={`Paginación de ${nombre.toLowerCase()}`}>
        <button className={styles.secundario} onClick={() => cambiar(pagina - 1)} disabled={pagina === 1 || cargando}>
          Anterior
        </button>
        <span aria-live="polite">Página {pagina}</span>
        <button className={styles.secundario} onClick={() => cambiar(pagina + 1)} disabled={!hayMas || cargando}>
          Siguiente
        </button>
      </nav>
    </>
  );
}

function Sesiones({ token }: { token: string }) {
  const [pagina, cambiar] = useState(1);
  const consulta = useConsulta(useCallback(() =>
    apiRequest('/api/auth/auditoria-accesos?pagina=' + pagina, sesiones, {}, token),
  [token, pagina]), { restringida: true });
  return (
    <section className={styles.tarjeta}>
      <h2>Inicios y cierres de sesión</h2>
      <EstadoCarga {...consulta} reintentar={consulta.recargar} />
      {consulta.datos && <TablaAuditoria
        nombre="Inicios y cierres de sesión"
        columnas={['Usuario', 'Rol', 'Evento', 'Resultado', 'Fecha y hora (Perú)']}
        filas={consulta.datos.eventos.map((e) => ({
          id: e.id,
          celdas: [
            e.usuario && e.identificador && e.usuario !== e.identificador
              ? <>{e.usuario}<br /><small>Ingresado: {e.identificador}</small></>
              : e.usuario ?? e.identificador,
            e.rol,
            e.tipo === 'INICIO' ? 'Inicio de sesión' :
              e.cierre === 'MANUAL' ? 'Cierre manual' : 'Expiración de sesión',
            e.resultado === 'EXITOSO' ? 'Exitoso' : 'Fallido',
            fechaCelda(e.fecha),
          ],
        }))}
        pagina={pagina} cambiar={cambiar} hayMas={consulta.datos.hay_mas} cargando={consulta.actualizando}
      />}
    </section>
  );
}

export function AccesosDocumentales({ token, id }: { token: string; id?: string }) {
  const [abierto, setAbierto] = useState(!id);
  const [pagina, cambiar] = useState(1);
  const consulta = useConsulta(useCallback(() => apiRequest(
    '/api/documentos' + (id ? '/' + id : '') + '/auditoria-accesos?pagina=' + pagina,
    documentos, {}, token,
  ), [token, id, pagina]), { habilitada: abierto, restringida: true });
  const tabla = abierto && (
    <>
      <EstadoCarga {...consulta} reintentar={consulta.recargar} />
      {consulta.datos && <>
        <button type="button" className={styles.secundario} onClick={consulta.recargar}>Actualizar accesos</button>
        <TablaAuditoria nombre="Accesos a documentos y PDF"
          columnas={['Documento', 'Usuario', 'Rol', 'Evento', 'Archivo', 'Delegaciones', 'Fecha y hora (Perú)']}
          filas={consulta.datos.eventos.map((e) => ({
            id: e.id,
            celdas: [
              id ? e.codigo : <Link to={'/documentos/' + e.documento_id}>{e.codigo}</Link>,
              e.usuario, e.rol, tipoDocumental[e.tipo],
              e.accion_id ? <>{e.archivo}<br /><small>Acción {e.accion_id}</small></> : e.archivo,
              e.delegaciones.length ? e.delegaciones.map((d) => id
                ? <a key={d} href={'#encargo-' + d}>{d} </a>
                : <Link key={d} to={'/documentos/' + e.documento_id + '#encargo-' + d}>{d} </Link>) : null,
              fechaCelda(e.fecha),
            ],
          }))}
          pagina={pagina} cambiar={cambiar} hayMas={consulta.datos.hay_mas} cargando={consulta.actualizando}
        />
      </>}
    </>
  );
  return id ? (
    <details className={styles.tarjeta} onToggle={(e) => setAbierto(e.currentTarget.open)}>
      <summary>Auditoría de accesos al documento</summary>
      {tabla}
    </details>
  ) : (
    <section className={styles.tarjeta}>
      <h2>Accesos a documentos y PDF</h2>
      {tabla}
    </section>
  );
}

export function AuditoriaAccesosPage() {
  const { token } = useAuth().sesion!;
  return (
    <main className={styles.pagina}>
      <h1>Auditoría de accesos</h1>
      <Sesiones token={token} />
      <AccesosDocumentales token={token} />
    </main>
  );
}
