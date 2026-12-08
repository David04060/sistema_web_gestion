# Administración y recuperación de respaldos

Fecha de revisión: 7 de diciembre de 2026, Perú. Estado: almacenamiento preparado; activación y validaciones reales pendientes de credenciales. No presentar esta preparación como automatización operativa.

## Estado inicial comprobado

- GitHub Actions tenía 43 ejecuciones del workflow de respaldo; las recientes estaban omitidas. La búsqueda `status:success` devolvió cero resultados.
- GitHub Settings → Secrets and variables → Actions no tenía secretos ni variables. Faltaba `BACKUPS_ENABLED`.
- R2 estaba habilitado, con un único bucket `documentos-pdf`: 35 objetos, 36,86 MB según el panel. No existía destino de respaldo separado.
- La revisión anterior de Neon mostró plan Free, PostgreSQL 18, rama production y PITR de seis horas, más una instantánea manual del 7 de noviembre sin programación. No se cambió Neon.
- Existe evidencia local antigua de un volcado cifrado del 30 de octubre; no acredita continuidad actual ni restauración ensayada.

## Almacenamiento configurado

Se creó `sistema-documental-backups` en la cuenta Cloudflare del proyecto, clase Standard, ubicación ENAM (Norteamérica oriental). URL pública de desarrollo deshabilitada, sin dominios personalizados, sin política CORS. El bucket productivo `documentos-pdf` no se modificó.

Reglas de lifecycle habilitadas y verificadas en el panel:

| Regla | Prefijo | Vencimiento |
|---|---|---|
| respaldos-diarios-30-dias | daily/ | 30 días desde carga |
| respaldos-semanales-90-dias | weekly/ | 90 días desde carga |

La regla diaria no coincide con weekly/. La expiración elimina objetos vencidos; no termina el cron. R2 procesa expiraciones de forma asíncrona, normalmente dentro de 24 horas de su vencimiento. Los objetos de un conjunto se cargan durante la misma ejecución, pero pueden vencer en instantes ligeramente distintos: nunca seleccionar una copia próxima al vencimiento sin verificar primero todos sus objetos. La regla predeterminada de abandono de multipart a siete días permanece. No hay bloqueos WORM configurados.

## Programación preparada

| Categoría | Hora Perú (UTC-5) | Cron UTC | Conservación |
|---|---|---|---|
| daily | Todos los días 03:00 | 0 8 * * * | 30 días |
| weekly | Domingos 04:00 | 0 9 * * 0 | 90 días |
| monitor | Todos los días 10:23 | 23 15 * * * | No crea copias |

No hay fecha final ni contador máximo de ejecuciones. El domingo se hacen dos puntos distintos, a las 03:00 y 04:00. Actions puede retrasar o perder schedules; no ofrece garantía de ejecución exacta. Su cuota, bloqueo de facturación o deshabilitación del workflow pueden interrumpir la continuidad y deben vigilarse externamente.

## Credenciales y activación pendientes

No pegar secretos en el informe, incidencias, logs o chat. Cargarlos en GitHub → repositorio → Settings → Secrets and variables → Actions → Secrets.

| Secretos | Valor o procedencia |
|---|---|
| PRODUCTION_DATABASE_URL | Conexión directa existente del usuario de aplicación, TLS verify-full |
| PRODUCTION_BACKUP_DATABASE_URL | Credencial de mantenimiento existente autorizada para pg_dump completo; nunca cambiar la conexión de Render |
| PRODUCTION_NEON_HOST, PRODUCTION_NEON_BRANCH_ID, PRODUCTION_NEON_PROJECT_ID | Identidad exacta de production en Neon |
| BACKUP_KEY_BASE64 | Clave persistente de 32 bytes, en Base64; conservar copia institucional fuera de GitHub/R2 |
| R2_ACCOUNT_ID, R2_BUCKET | Cuenta existente y sistema-documental-backups |
| R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY | Credencial de objetos limitada al bucket de respaldos, lectura/escritura y listado |
| R2_PDF_ACCOUNT_ID, R2_PDF_BUCKET | Cuenta existente y documentos-pdf |
| R2_PDF_READ_ACCESS_KEY_ID, R2_PDF_READ_SECRET_ACCESS_KEY | Credencial exclusivamente de lectura de objetos del bucket PDF |

No se necesitan usuarios nuevos de PostgreSQL. El adaptador de respaldo nunca envía PUT, COPY ni DELETE al origen; la credencial de lectura añade una barrera independiente. La credencial del destino no debe permitir administrar la cuenta. Las credenciales S3 no se pueden recuperar desde Cloudflare después de su emisión: si no existe una credencial guardada con el alcance necesario, el propietario debe emitirla y guardarla de forma privada. No se verificaron permisos efectivos porque GitHub aún no tiene secretos.

Completar credenciales, revisar el diff de esta tarea y publicar en main; establecer variable BACKUPS_ENABLED=true solo cuando todo esté preparado. Ejecutar workflow_dispatch con daily una vez y weekly una vez, sin repetir si ya existe una ejecución válida. Ejecutar monitor después. Si alguna falla, revisar antes de reintentar; los conjuntos parciales no son recuperables y vencen por su categoría.

## Estructura y verificación

Cada ejecución crea un prefijo independiente daily/FECHA-ID/ o weekly/FECHA-ID/ con database.dump.enc, pdf/HASH-CLAVE.enc, manifest.json.enc y COMPLETE.json. No hay objetos compartidos entre categorías: la expiración diaria no puede retirar archivos necesarios para una semanal.

La transacción REPEATABLE READ READ ONLY exporta un snapshot. El inventario de documentos_pdf y adjuntos de acciones_documento se consulta en esa transacción; pg_dump --snapshot utiliza el mismo estado. Se mantienen las referencias históricas con eliminación confirmada en pdf_objetos_pendientes, sin fingir que el archivo todavía existe. Si falta un PDF requerido, su tamaño no coincide o no se puede analizar, la ejecución falla y no publica COMPLETE.json. Las cargas temporales no confirmadas no son documentos recuperables.

Se cifra todo el contenido sensible con AES-256-GCM antes de almacenarlo. La clave no se sube al bucket. Cada PDF se descarga de origen, se comprueba tamaño/parseo, se cifra, se sube, se vuelve a descargar y se autentica/descifra/compara SHA-256. El manifiesto cifrado conserva claves originales, referencias, tamaños, hashes, identidad PostgreSQL, snapshot y commit. Un mismo objeto referenciado varias veces se copia una vez por punto.

El volcado custom PostgreSQL 18 se cifra por streaming; se autentica y comprueba SHA-256; pg_restore --file=- decodifica todo a un sumidero sin ejecutar SQL. El archivo remoto se descarga y vuelve a pasar la verificación. COMPLETE.json se escribe al final, con hashes y sin contenido documental. La lectura técnica no sustituye un ensayo de restauración: ninguno se ha realizado en este trabajo.

Límites: 128 MiB por dump, 15 MiB por PDF y timeout de 45 minutos. El ejecutor integral no usa el antiguo límite de 1 GiB del cargador histórico, porque 30 diarias más 13 semanales de PDF pueden superarlo. Usa un archivo en memoria por objeto y disco temporal cifrado para el dump. No se garantiza recuperación a un punto PITR de PDF que nunca fue capturado por una copia integral.

## Alertas y revisión manual

El monitor exige una copia completa diaria de como máximo 30 horas y una semanal de como máximo 192 horas (8 días). Valida presencia/hash del manifiesto remoto; no vuelve a descargar todos los PDF. Un fallo de backup o monitor crea o comenta una incidencia operativa de GitHub mediante GITHUB_TOKEN con issues:write. No incluye datos ni secretos. Si el propio workflow está desactivado, omitido por BACKUPS_ENABLED o no se ejecuta, su monitor interno tampoco podrá alertar: se requiere revisión humana y, para mayor garantía, un monitor externo futuro.

La entrega por correo depende de la configuración personal de GitHub: suscribirse a la incidencia y habilitar notificaciones de Actions. No se confirmó entrega de correo ni se envió una alerta de prueba.

Revisión diaria por el administrador técnico y suplente:

1. GitHub → Actions → Respaldo cifrado Neon production: confirmar Success, evento, categoría, commit y log final verified=true. Skipped no significa respaldo exitoso. Revisar también el monitor y la incidencia abierta.
2. GitHub → Code → .github/workflows/backup-production.yml: confirmar ambos crons y monitor. Settings → Secrets and variables: comprobar nombres, sin abrir valores. Confirmar BACKUPS_ENABLED=true y que Actions está habilitado.
3. Cloudflare → R2 → sistema-documental-backups → Objects: comprobar prefijos, objetos y COMPLETE.json. Settings: confirmar privacidad y las dos reglas habilitadas con sus prefijos; nunca aplicar la regla diaria a todo el bucket. Revisar métricas, facturación y crecimiento.
4. Neon → proyecto → production → Backup & Restore: comprobar ventana PITR y primer instante recuperable. Settings/plan deben permanecer sin cambios. PITR no es el catálogo de copias externas ni incluye PDF.

Responsables propuestos: administrador técnico titular opera y revisa; suplente tiene acceso de recuperación separado; autoridad institucional aprueba cortes y reconciliación. Los usuarios documentales no reciben acceso a copias. Los administradores del repositorio y de Cloudflare son de confianza: pueden cambiar automatizaciones o permisos. Guardar claves en bóveda institucional, con MFA y custodia de versiones anteriores mientras existan copias cifradas con ellas.

## Procedimiento de recuperación (solo instrucciones; no ejecutado)

1. Diagnosticar: si solo cae Render/Pages y los datos están sanos, recuperar el servicio sin restaurar PostgreSQL. Si hay corrupción, identificar cuándo comenzó y detener escrituras con un procedimiento autorizado.
2. Preservar el estado actual, logs y evidencia antes de cualquier cambio. Elegir un punto sano anterior al incidente: PITR si está disponible, o un COMPLETE.json diario/semanal válido. Para recuperación integral, escoger un punto que tenga también todos sus PDF.
3. Descargar copia/manifiesto usando credenciales de lectura, localizar la clave por keyId y verificar GCM, hashes, categoría, identidad de origen y todos los objetos. No utilizar conjuntos incompletos ni próximos a expirar sin preservación autorizada.
4. Crear un destino aislado solo con autorización específica de recuperación. Usar PostgreSQL compatible, host, base, credenciales y bucket distintos. Confirmar explícitamente que el destino no es production antes de ejecutar pg_restore. No usar --clean sobre una conexión genérica ni reutilizar DATABASE_URL de producción como destino.
5. Restaurar el dump en el destino aislado, preparando roles existentes, propietarios, extensiones y permisos según el inventario. pg_dump no recrea por sí solo roles globales, secretos de Render o configuración de proveedores. Utilizar la versión de aplicación/migraciones compatible con el punto; no arrancar una API contra un esquema histórico sin revisar compatibilidad.
6. Descifrar y recuperar PDF al bucket aislado, conservando la correspondencia de claves originales o usando una traducción explícita revisada. No copiar nada al bucket productivo para probar. Impedir que la API de validación y su limpieza automática tengan escritura sobre R2 productivo.
7. Validar esquema, restricciones, índices, triggers, funciones, secuencias/correlativos, cuentas/permisos, documentos, delegaciones, auditoría e historial. Para cada PDF no eliminado del manifiesto, exigir tamaño/hash y parseo; contrastar las referencias con la base restaurada. Los archivos que ya estaban eliminados en el punto no deben inventarse ni recuperarse automáticamente.
8. Tratar los datos posteriores: una restauración completa excluye todas las altas/cambios posteriores al snapshot. Recuperarlos selectivamente desde el origen preservado, con revisión de claves, correlativos, relaciones, anulaciones y auditorías. No unir tablas indiscriminadamente ni reproducir SQL de auditoría sin validación. Documentar lo no recuperable.
9. Antes de reconectar, obtener aprobación institucional, definir ventana de corte y reversión, congelar escrituras y comprobar consistencia PostgreSQL/PDF. Ajustar coherentemente DATABASE_URL, NEON_HOST, NEON_BRANCH_ID y base esperada de Render; el backend valida identidad y TLS. Si cambia R2, actualizar su configuración en el mismo corte y comprobar las claves almacenadas.
10. Verificar salud, autenticación, autorizaciones, consultas, descargas PDF y funcionamiento del respaldo del destino nuevo antes de reabrir escrituras. Conservar el origen anterior protegido durante el plazo acordado; evitar dos destinos con escrituras simultáneas. Registrar resultados y tiempo de recuperación. Ningún RTO real está medido todavía.

Pérdida potencial: diario hasta unas 24 horas con ejecuciones puntuales; semanal hasta siete días entre puntos, o más si se elige una copia antigua por corrupción. Fallos/retrasos aumentan esa pérdida. PITR permite un instante más preciso dentro de su ventana, pero todo lo posterior al punto elegido requiere reconciliación. Nunca prometer pérdida cero.

## Costos y límites de servicio

No se contrató un plan ni servicio pago nuevo. R2 existente mostraba USD 0 de uso facturable. Standard incluye 10 GB-mes y franquicias de operaciones compartidas por cuenta; exceso publicado: USD 0,015/GB-mes, USD 4,50/millón clase A y USD 0,36/millón clase B. No hay cargo de egreso. Con 36,86 MB de PDF constantes, 43 juegos serían aproximadamente 1,6 GB solo de PDF, más dumps y crecimiento; es una estimación, no una garantía de costo cero. GitHub Actions privado consume minutos/cuota del plan existente; verificar Billing antes de activar. No se autorizó ampliar cuotas pagas ni planes de Neon/Workers.

Referencias: [R2 precios](https://developers.cloudflare.com/r2/pricing/), [R2 lifecycle](https://developers.cloudflare.com/r2/buckets/object-lifecycles/), [schedules GitHub](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Evidencia y pendientes de esta entrega

Completado: inspección real de GitHub/R2; bucket privado separado y lifecycle diario/semanal. Preparado en código: workflow, captura integral y monitor/alertas. Pruebas locales: política, separación de buckets, GCM, corrupción/clave errónea y antigüedad; no usan bases ni PDF de prueba.

Código publicado en main (commit de implementación 065dac5595165643a24a87bfc44874c6e51a3db7), tras revisar que los siete archivos pertenecen exclusivamente a esta tarea. GitHub reconoce el workflow como active, pero el job permanece omitido porque falta BACKUPS_ENABLED; eso no equivale a respaldos operativos. Pendiente: secretos y permisos efectivos; variable de activación; una ejecución diaria y una semanal exitosas; validación remota de sus copias; monitor y notificación. No se ejecutaron copias reales por faltar secretos. No hubo restauraciones ni cambios funcionales de aplicación.

