import assert from 'node:assert/strict';
import test from 'node:test';
import { permisos, situacionCuentaSQL } from '../src/shared/documental/nucleo.ts';
import { anulacion } from '../src/modules/documentos/documental.schema.ts';

const actor = (rol_id, id = '20') => ({ id, rol_id, oficina_id: '2', ambito_id: '3', activo: true });
const registro = (situacion, cambios = {}) => ({
  id: '1', registrado_por: '20', ambito_id: '3', situacion, revision: '1', ...cambios,
});

test('una delegación visible para terceros se presenta como Delegado', () => {
  assert.match(situacionCuentaSQL, /ELSE 'DELEGADO' END/);
});

test('Superadministrador conserva la consulta sin permiso de borrado', () => {
  const admin = actor(1, '1');
  const activo = permisos(admin, registro('DELEGADO'));
  const anulado = permisos(admin, registro('ANULADO', { historico_solo_lectura: true }));
  assert.equal(activo.recorrido, true);
  assert.equal('eliminar' in activo, false);
  assert.equal('eliminar' in anulado, false);
  assert.equal(activo.anular, false);
  assert.equal(activo.acciones, false);
  assert.equal('eliminar' in permisos(actor(2), registro('ANULADO')), false);
});

test('anulación respeta autoría, decisión de Dirección, alcance y motivo', () => {
  const secretaria = actor(4);
  const direccion = actor(3, '30');
  assert.equal(permisos(secretaria, registro('PENDIENTE_DIRECCION')).anular, true);
  assert.equal(permisos(secretaria, registro('GUARDADO_DIRECCION')).anular, false);
  assert.equal(
    permisos(secretaria, registro('DELEGADO', { delegacion_inicial_por_otro_actor: true })).anular,
    false,
  );
  assert.equal(
    permisos(secretaria, registro('DELEGADO', { delegacion_inicial_por_otro_actor: false })).anular,
    true,
  );
  assert.equal(permisos(secretaria, registro('DELEGADO')).anular, true);
  assert.equal(permisos(direccion, registro('PENDIENTE_DIRECCION')).anular, true);
  assert.equal(permisos(direccion, registro('PENDIENTE_DIRECCION', { ambito_id: '8' })).anular, false);
  assert.equal(permisos(actor(5), registro('DELEGADO')).anular, true);
  assert.equal(permisos(actor(5, '40'), registro('PERSONAL')).anular, false);
  assert.equal(permisos(actor(5), registro('PERSONAL', { historico_solo_lectura: true })).anular, false);
  assert.equal(anulacion.safeParse({ revision: '1', motivo: '  ' }).success, false);
});
