/** Archivo: Identifica la cuenta de una petición protegida o responde que la sesión no es válida.
 */
import type { Request, Response, NextFunction } from 'express';
import { autenticarToken } from '../modules/auth/auth.service.js';
import type { UsuarioAuth } from '../modules/auth/auth.types.js';
export interface RequestAutenticada extends Request {
  usuario?: UsuarioAuth;
  sesionId?: string;
}
/** Exige Bearer y delega la verificación criptográfica y del usuario al servicio de autenticación. */
export async function requiereAuth(
  req: RequestAutenticada,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const autorizacion = req.headers.authorization;
  if (!autorizacion || !/^Bearer \S+$/i.test(autorizacion)) {
    res.status(401).json({
      error: 'Autenticación requerida',
    });
    return;
  }
  try {
    const token = autorizacion.slice(7);
    const { usuario, sesionId } = await autenticarToken(token);
    req.usuario = usuario;
    req.sesionId = sesionId;
    next();
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'JsonWebTokenError' ||
        error.name === 'TokenExpiredError' ||
        error.name === 'NotBeforeError' ||
        error.message === 'TOKEN_NO_VALIDO' ||
        error.message === 'Token inválido')
    ) {
      res.status(401).json({
        error: 'Token inválido o expirado',
      });
      return;
    }
    next(error);
  }
}
