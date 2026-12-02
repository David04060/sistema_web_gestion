/** Archivo: Publica login y perfil y limita los intentos de acceso repetidos desde una dirección IP.
 */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { login, me } from './auth.controller.js';
import { requiereAuth, type RequestAutenticada } from '../../middlewares/auth.middleware.js';
import { cerrarSesionAuditada, listarSesiones, paginaAuditoria, registrarRechazo } from './auditoria-accesos.js';
import { validar } from '../../shared/http/validar.js';
export const authRouter = Router();
// Mantiene el límite actual por IP; configurar proxies confiables solo al definir el despliegue.
const limiteLogin = rateLimit({
  passOnStoreError: false,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: async (req, res, next) => {
    try {
      await registrarRechazo(req.body?.identificador);
      res.status(429).json({ error: 'Demasiados intentos. Inténtalo más tarde.' });
    } catch (error) {
      next(error);
    }
  },
});
// No almacenar en caché tokens ni perfiles autenticados.
authRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
authRouter.post('/login', limiteLogin, login);
authRouter.get('/me', requiereAuth, me);
authRouter.post('/logout', requiereAuth, async (req: RequestAutenticada, res) => {
  if (req.sesionId) await cerrarSesionAuditada(req.usuario!.id, req.sesionId);
  res.json({ cerrado: true });
});
authRouter.get('/auditoria-accesos', requiereAuth, async (req: RequestAutenticada, res) => {
  res.json(await listarSesiones(req.usuario!.id, validar(paginaAuditoria, req.query).pagina));
});
