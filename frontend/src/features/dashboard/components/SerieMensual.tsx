/** Archivo: Compara los registros por mes y conserva su selector de periodo y tabla de datos.
 */
import { useId, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { EstadisticasDashboard } from '../../../api/documental';
import { numero, tooltipStyle, Panel } from './GraficosDistribucion';
import styles from './GraficosDashboard.module.css';

type Grupo = Extract<EstadisticasDashboard, { grupos_documentales: unknown }>['grupos_documentales'][number];
const mes = (valor: string) =>
  new Intl.DateTimeFormat('es-PE', {
    month: 'short',
    year: 'numeric',
    timeZone: 'America/Lima',
  }).format(new Date(valor + '-15T12:00:00Z'));
const mesCorto = new Intl.DateTimeFormat('es-PE', { month: 'short', timeZone: 'America/Lima' });

/** Recibe meses autorizados; alterna el periodo visible y conserva todos los meses en la tabla. */
export function SerieMensual({ grupo }: { grupo: Grupo }) {
  const [completo, setCompleto] = useState(false),
    id = useId();
  const datos = grupo.meses,
    activos = datos.filter((m) => m.total > 0),
    registros = datos.reduce((n, m) => n + m.total, 0),
    sinRegistros = datos.length - activos.length;
  const inicio = datos.findIndex((m) => m.total > 0),
    fin = datos.findLastIndex((m) => m.total > 0);
  const visibles = completo ? datos : datos.slice(inicio, fin + 1);
  const anulados = datos.some((m) => m.anulados > 0);
  return (
    <Panel
      amplio
      titulo="Registros por mes"
      detalle={
        datos.length
          ? `${mes(datos[0].mes)} – ${mes(datos[datos.length - 1].mes)} · ${numero(registros)} registros`
          : 'Sin periodo disponible'
      }
    >
      {registros === 0 ? (
        <div className={styles.vacio}>
          <strong>Sin registros en estos meses</strong>
          <p>La distribución de documentos conserva el historial anterior.</p>
        </div>
      ) : (
        <>
          <div className={styles.filaPeriodo}>
            {activos.length === 1 && <span>Actividad concentrada en un mes</span>}
            <label htmlFor={id}>
              Periodo
              <select
                id={id}
                value={completo ? 'completo' : 'actividad'}
                onChange={(e) => setCompleto(e.target.value === 'completo')}
              >
                <option value="actividad">Tramo con actividad</option>
                <option value="completo">Todos los meses</option>
              </select>
            </label>
          </div>
          <div className={styles.graficoTemporal}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                aria-label="Registros por mes"
                data={visibles}
                accessibilityLayer
                margin={{ top: 16, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid vertical={false} stroke="var(--borde)" strokeDasharray="3 4" />
                <XAxis
                  dataKey="mes"
                  tickFormatter={(valor: string) => mesCorto.format(new Date(valor + '-15T12:00:00Z'))}
                  tick={{ fill: 'var(--texto-secundario)', fontSize: 12 }}
                  axisLine={{ stroke: 'var(--borde-control)' }}
                  tickLine={false}
                  minTickGap={9}
                />
                <YAxis
                  width="auto"
                  allowDecimals={false}
                  tick={{ fill: 'var(--texto-secundario)', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  itemStyle={{ color: 'var(--texto)' }}
                  labelFormatter={(valor) => (typeof valor === 'string' ? mes(valor) : valor)}
                  formatter={(valor) => numero(Number(valor))}
                  cursor={{ fill: 'var(--superficie-secundaria)' }}
                />
                <Legend iconType="square" wrapperStyle={{ fontSize: 13, paddingTop: 8 }} />
                <Bar
                  dataKey="vigentes"
                  name="Vigentes"
                  stackId="registros"
                  fill="var(--grafico-azul)"
                  maxBarSize={72}
                  radius={anulados ? 0 : [4, 4, 0, 0]}
                  isAnimationActive={false}
                >
                  {!anulados && visibles.length <= 6 && (
                    <LabelList
                      dataKey="vigentes"
                      position="top"
                      offset={3}
                      fill="var(--texto)"
                      fontSize={12}
                    />
                  )}
                </Bar>
                {anulados && (
                  <Bar
                    dataKey="anulados"
                    name="Anulados"
                    stackId="registros"
                    fill="var(--grafico-anulado)"
                    maxBarSize={72}
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
      {sinRegistros > 0 && (
        <p className={styles.nota}>
          {sinRegistros} {sinRegistros === 1 ? 'mes sin registros' : 'meses sin registros'} · disponibles en
          la tabla{!completo && inicio >= 0 ? ' y en «Todos los meses»' : ''}.
        </p>
      )}
      <details className={styles.tablaDatos}>
        <summary>Ver tabla mensual completa</summary>
        <table>
          <caption>Documentos por fecha de registro · situación actual</caption>
          <thead>
            <tr>
              <th scope="col">Mes</th>
              <th scope="col">Vigentes</th>
              {anulados && <th scope="col">Anulados</th>}
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {datos.map((m) => (
              <tr key={m.mes}>
                <th scope="row">
                  <time dateTime={m.mes}>{mes(m.mes)}</time>
                </th>
                <td>{numero(m.vigentes)}</td>
                {anulados && <td>{numero(m.anulados)}</td>}
                <td>{numero(m.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </Panel>
  );
}
