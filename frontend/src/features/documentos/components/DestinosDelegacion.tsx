import type { OpcionesActuales } from '../../../api/documental';
import styles from '../../../components/ui/Admin.module.css';
import { DestinoDocumental, destinoVacio, datosDestino, type Destino } from './DestinoDocumental';

interface FilaDestino {
  fila: number;
  destino: Destino;
}

export const destinosIniciales = [{ fila: 1, destino: destinoVacio }];

export function datosDestinos(filas: FilaDestino[]) {
  const destinos = filas.map(({ destino }) => datosDestino(destino));
  const usuarios = destinos.flatMap(({ usuario_id }) => usuario_id ? [usuario_id] : []);
  if (new Set(usuarios).size !== usuarios.length)
    throw Error('Selecciona cada usuario una sola vez por operación.');
  return destinos;
}

export function DestinosDelegacion({ token, opciones, filas, cambiar, deshabilitado }: {
  token: string;
  opciones: OpcionesActuales;
  filas: FilaDestino[];
  cambiar: (filas: FilaDestino[]) => void;
  deshabilitado?: boolean;
}) {
  return (
    <>
      {filas.map(({ fila, destino }, indice) => (
        <fieldset key={fila} className={styles.grupoDestino} disabled={deshabilitado}>
          <legend>Destinatario {indice + 1}</legend>
          <DestinoDocumental token={token} valor={destino} opciones={opciones}
            cambiar={(nuevo) => cambiar(filas.map((f) => f.fila === fila ? { fila, destino: nuevo } : f))}
          />
          {filas.length > 1 && (
            <button type="button" className={styles.secundario}
              aria-label={'Quitar destinatario ' + (indice + 1)}
              onClick={() => cambiar(filas.filter((f) => f.fila !== fila))}>
              Quitar destinatario
            </button>
          )}
        </fieldset>
      ))}
      {filas.length < 20 && (
        <button type="button" className={styles.secundario} disabled={deshabilitado}
          onClick={() => cambiar([...filas, { fila: filas[filas.length - 1].fila + 1, destino: destinoVacio }])}>
          Añadir destinatario
        </button>
      )}
    </>
  );
}
