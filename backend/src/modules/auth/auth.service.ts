/** Archivo: Comprueba contraseñas y vuelve a validar la cuenta al recibir un identificador de sesión.
 */
import { buscarPorIdentificador, buscarPorId } from './auth.repository.js';
import { verificarContrasena } from '../../shared/security/password.js';
import { generarToken, verificarToken, TOKEN_DURACION_SEGUNDOS } from '../../shared/security/jwt.js';
import type { LoginInput } from './auth.schema.js';
import type { LoginRespuesta, UsuarioAuth } from './auth.types.js';
import { usuarioPublico } from './auth.mapper.js';
import { randomUUID } from 'node:crypto';
import { registrarIngreso, sesionVigente } from './auditoria-accesos.js';
/** Verifica credenciales sin distinguir públicamente cuenta ausente, inactiva o contraseña errónea. */
export async function iniciarSesion(datos: LoginInput): Promise<LoginRespuesta | null> {
  const usuario = await buscarPorIdentificador(datos.identificador);
  // Siempre comprobar una contraseña, incluso si la cuenta no existe.
  const hashFicticio = 'scrypt$16384$8$1$' + '00000000000000000000000000000000$' + '0'.repeat(128);
  const contrasenaCorrecta = await verificarContrasena(
    datos.contrasena,
    usuario?.contrasena_hash ?? hashFicticio,
  );
  if (!usuario || !usuario.activo || !contrasenaCorrecta) {
    await registrarIngreso(datos.identificador, usuario?.id);
    return null;
  }
  const token = generarToken(usuario.id, usuario.version_autenticacion, randomUUID());
  await registrarIngreso(datos.identificador, usuario.id, verificarToken(token).sesion);
  return {
    token,
    tipo: 'Bearer',
    expiresIn: TOKEN_DURACION_SEGUNDOS,
    usuario: usuarioPublico(usuario),
  };
}
/** Reconsulta actividad y versión: el JWT por sí solo no concede acceso al usuario. */
export async function autenticarToken(token: string): Promise<{ usuario: UsuarioAuth; sesionId?: string }> {
  const payload = verificarToken(token);
  const usuario = await buscarPorId(payload.sub);
  if (!usuario || !usuario.activo || usuario.version_autenticacion !== payload.version ||
      (payload.sesion && !(await sesionVigente(payload.sesion.id, usuario.id)))) {
    throw new Error('TOKEN_NO_VALIDO');
  }
  return { usuario, sesionId: payload.sesion?.id };
}
