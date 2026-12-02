/** Archivo: Define los campos y tipos de las respuestas documentales, administrativas y estadísticas.
 */
import { z } from 'zod';

/** Contratos del modelo vigente. IDs bigint como texto; Zod valida las respuestas
 * antes de renderizar. Las capacidades recibidas describen acciones, nunca sustituyen
 * la autorización del servidor. Clasificación, situación persistida y etiqueta por cuenta son distintas. */
export const id = z.string().regex(/^[1-9][0-9]*$/);
export const situacion = z.enum([
  'PENDIENTE_DIRECCION',
  'EN_MESA_DE_PARTES',
  'GUARDADO_DIRECCION',
  'PERSONAL',
  'DELEGADO',
  'ANULADO',
]);
export const situacionCuenta = z.enum([
  ...situacion.options,
  'EN_MI_OFICINA',
  'DELEGADO_POR_MI',
  'DELEGADO_A_MI',
  'RECIBIDOS_DIRECCION',
]);
export const etiquetas: Record<string, string> = {
  PENDIENTE_DIRECCION: 'Pendiente de Dirección',
  EN_MESA_DE_PARTES: 'En Mesa de Partes',
  GUARDADO_DIRECCION: 'Guardado en Dirección',
  PERSONAL: 'Personal',
  DELEGADO: 'Delegado',
  EN_MI_OFICINA: 'En mi oficina',
  DELEGADO_POR_MI: 'Delegado por mí',
  DELEGADO_A_MI: 'Delegado a mí',
  RECIBIDOS_DIRECCION: 'Recibidos',
  ANULADO: 'Anulado',
};
// Datos comunes del registro. La revisión permite detectar cambios hechos desde otra pantalla.
export const documentoSchema = z.object({
  id,
  ambito_id: id,
  tipo_id: id,
  registrado_por: id,
  remitido_a_direccion: z.boolean().nullish(),
  registrado_por_nombre: z.string(),
  delegacion_actual: z.object({ actor: z.string(), destinatario: z.string() }).nullish(),
  delegado_por_nombre: z.string().nullable().optional(),
  registrado_por_oficina: z.string().nullable().optional(),
  tipo_nombre_guardado: z.string(),
  clasificacion: z.enum(['RECIBIDO', 'EMITIDO']),
  asunto: z.string(),
  remitente: z.string().nullable(),
  observaciones: z.string().nullable(),
  codigo_visible: z.string(),
  situacion,
  situacion_cuenta: situacionCuenta.optional(),
  revision: id,
  creado_en: z.string(),
  actualizado_en: z.string(),
  ubicacion_ruta: z.string().nullable().optional(),
});
export const permisosSchema = z.object({
  acciones: z.boolean().default(false),
  recorrido: z.boolean().default(false),
  auditar_accesos: z.boolean().optional(),
  relacionar: z.boolean(),
  corregir: z.boolean(),
  anular: z.boolean(),
  delegar: z.boolean(),
  ubicar: z.boolean(),
  pdf: z.boolean(),
});
// El detalle añade destino, ubicación y relaciones; los permisos indican qué botones se pueden ofrecer.
export const detalleSchema = z.object({
  documento: documentoSchema.extend({
    delegacion: z
      .object({
        nombre_persona_guardado: z.string(),
        observaciones: z.string().nullable(),
        delegado_en: z.string(),
        actor: z.string(),
      })
      .nullable(),
    ubicacion: z
      .object({
        unidad_id: id,
        oficina_nombre_guardado: z.string(),
        ruta_ubicacion_guardada: z.string(),
        partes: z.array(z.object({ id, clase: z.string(), nombre: z.string() })).optional(),
        ruta_catalogo: z.string().nullable().optional(),
        registrado_en: z.string(),
      })
      .nullable(),
    relacionados: z.array(
      z.object({ id, codigo_visible: z.string(), asunto: z.string(), origen_id: id.nullable() }),
    ),
    historico_solo_lectura: z.boolean().optional(),
    grupo: z
      .object({
        primero_id: id.nullable(),
        inicio_visible: z.boolean(),
        documentos: z.array(
          z.object({
            id,
            codigo_visible: z.string(),
            asunto: z.string(),
            origen_id: id.nullable(),
            creado_en: z.string(),
          }),
        ),
      })
      .optional(),
    permisos: permisosSchema,
  }),
});
export type DocumentoActual = z.infer<typeof detalleSchema>['documento'];
export const historialSchema = z.object({
  historial: z.array(
    z.object({
      id,
      accion: z.string(),
      motivo: z.string().nullable(),
      anterior: z.unknown(),
      posterior: z.unknown(),
      fecha: z.string(),
      actor: z.string(),
    }),
  ),
});
// Catálogos disponibles para registrar y administrar, según la cuenta autenticada.
export const opcionesSchema = z.object({
  ambito_id: id,
  oficina_actual_id: id.nullable().default(null),
  tipos: z.array(z.object({ id, nombre: z.string(), prefijo: z.string() })),
  oficinas: z.array(z.object({ id, nombre: z.string() })),
});
export type OpcionesActuales = z.infer<typeof opcionesSchema>;
export const unidadSchema = z.object({
  id,
  propietario_id: id,
  oficina_id: id,
  clase: z.string(),
  nombre: z.string(),
  padre_id: id.nullable(),
  activo: z.boolean(),
});
export const cuentaSchema = z.object({
  id,
  nombre: z.string(),
  apellido: z.string(),
  nombre_usuario: z.string(),
  email: z.string().nullable(),
  telefono: z.string().nullable(),
  activo: z.boolean(),
  rol_id: z.number().int(),
  oficina_id: id.nullable(),
  rol: z.string(),
  oficina: z.string().nullable(),
});
export type Cuenta = z.infer<typeof cuentaSchema>;
export const oficinasSchema = z.object({
  oficinas: z.array(z.object({ id, nombre: z.string(), activa: z.boolean() })),
});
export const rolesSchema = z.object({
  roles: z.array(z.object({ id: z.number().int(), nombre: z.string(), codigo: z.string() })),
});
export const respuestaCambio = z.object({ actualizado: z.boolean() }).or(z.object({ id }));
export const tiposSchema = z.object({
  tipos: z.array(
    z.object({
      id,
      nombre: z.string(),
      prefijo: z.string(),
      activo: z.boolean(),
      editable: z.boolean().default(false),
      en_uso: z.boolean().default(true),
    }),
  ),
});
// Listado por páginas: filas, total y límites recibidos del servidor.
export const listaSchema = z.object({
  documentos: z.array(documentoSchema),
  total: z.number().int(),
  pagina: z.number().int(),
  limite: z.number().int(),
});
const conteoEstadistico = z.object({ etiqueta: z.string(), total: z.number().int().nonnegative() });
const contextoEstadistico = {
  actualizado: z.string().datetime(),
  zona_horaria: z.literal('America/Lima'),
  periodo: z.object({
    desde: z.string().datetime(),
    hasta: z.string().datetime(),
    mes_actual_parcial: z.boolean(),
  }),
};
const administracionEstadistica = z.object({
  cuentas_por_rol: z.array(conteoEstadistico),
  actividad_cuentas: z.array(conteoEstadistico),
  actividad_oficinas: z.array(conteoEstadistico),
});
const grupoEstadistico = z.object({
  clave: z.string(),
  etiqueta: z.string(),
  total: z.number().int().nonnegative(),
  vigentes: z.number().int().nonnegative(),
  anulados: z.number().int().nonnegative(),
  situaciones: z.array(conteoEstadistico),
  tipos: z.array(conteoEstadistico),
  meses: z.array(
    z.object({
      mes: z.string().regex(/^\d{4}-\d{2}$/),
      total: z.number().int().nonnegative(),
      vigentes: z.number().int().nonnegative(),
      anulados: z.number().int().nonnegative(),
    }),
  ),
});
export const estadisticasDocumentalesSchema = z
  .object({
    ...contextoEstadistico,
    grupos_documentales: z.array(grupoEstadistico),
    administracion: administracionEstadistica.optional(),
  })
  .strict();
export const estadisticasAdministrativasSchema = z
  .object({ ...contextoEstadistico, administracion: administracionEstadistica })
  .strict();
export type EstadisticasDashboard =
  | z.infer<typeof estadisticasDocumentalesSchema>
  | z.infer<typeof estadisticasAdministrativasSchema>;
// El campo alcance distingue el resumen administrativo del documental y sus cifras disponibles.
export const dashboardSchema = z.discriminatedUnion('alcance', [
  z
    .object({
      alcance: z.literal('administrativo'),
      usuarios: z.number(),
      oficinas: z.number(),
      estadisticas: estadisticasAdministrativasSchema.optional(),
    })
    .strict(),
  z.object({
    alcance: z.literal('global'),
    usuarios: z.number(),
    oficinas: z.number(),
    documentos: z.array(z.object({ situacion: situacionCuenta, total: z.number() })).optional(),
    estadisticas: estadisticasDocumentalesSchema.optional(),
  }),
  z.object({
    alcance: z.enum(['personal', 'institucional']),
    estados: z.array(z.object({ situacion: situacionCuenta, total: z.number() })),
    recientes: z.array(
      z.object({
        id,
        codigo_visible: z.string(),
        asunto: z.string(),
        situacion: situacionCuenta,
        creado_en: z.string(),
      }),
    ),
    estadisticas: estadisticasDocumentalesSchema.optional(),
  }),
]);
// Historial detallado y búsquedas auxiliares: cada respuesta conserva el alcance del servidor.
export const auditoriaSchema = z.object({
  eventos: z.array(
    z.object({
      id: z.string(),
      accion: z.string(),
      actor: z.string().nullable(),
      fecha: z.string(),
      motivo: z.string().nullable(),
      datos: z.array(
        z.object({
          campo: z.string(),
          anterior: z.string().nullable(),
          posterior: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export const destinatariosSchema = z.object({
  personas: z.array(
    z.object({
      id,
      nombre: z.string(),
      nombre_usuario: z.string(),
      oficina: z.string().nullable(),
    }),
  ),
  hay_mas: z.boolean(),
});
const ubicacionElegibleSchema = z.object({
  id,
  ruta: z.string(),
  clase: z.string().optional(),
  nombre: z.string().optional(),
  padre_id: id.nullable().optional(),
  raiz_id: id.optional(),
});
export type FiltroUbicaciones = { nivel?: 'estantes'; estante_id?: string };
export type UbicacionElegible = z.infer<typeof ubicacionElegibleSchema>;
export const ubicacionesElegiblesSchema = z.object({
  ubicaciones: z.array(ubicacionElegibleSchema),
  hay_mas: z.boolean(),
});
