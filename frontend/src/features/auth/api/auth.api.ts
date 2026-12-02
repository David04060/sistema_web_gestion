/** Archivo: Solicita inicio de sesión y perfil y valida las respuestas antes de mostrarlas.
 */
import { apiRequest } from '../../../api/client';
import { z } from 'zod';
import { loginRespuestaSchema, perfilRespuestaSchema, type LoginInput } from '../schemas/auth.schema';
/** Envía las credenciales y valida la respuesta antes de permitir su uso en React. */
export function iniciarSesion(datos: LoginInput) {
  return apiRequest('/api/auth/login', loginRespuestaSchema, {
    method: 'POST',
    body: JSON.stringify(datos),
  });
}
/** Consulta el perfil con Bearer; el servidor vuelve a comprobar actividad y versión del usuario. */
export function obtenerMiUsuario(token: string) {
  return apiRequest('/api/auth/me', perfilRespuestaSchema, {}, token);
}
export function cerrarMiSesion(token: string) {
  return apiRequest('/api/auth/logout', z.object({ cerrado: z.literal(true) }), {
    method: 'POST',
    keepalive: true,
  }, token);
}
