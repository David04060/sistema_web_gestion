import { abrirProduccionLectura, PRODUCTION_DATABASE_NAME } from '../production-config.mjs';

let session;
try {
  session = await abrirProduccionLectura({ respaldoCompleto: true });
  const readOnly = (await session.cliente.query('SHOW transaction_read_only')).rows[0].transaction_read_only;
  if (readOnly !== 'on' || session.identidad.base_datos !== PRODUCTION_DATABASE_NAME) {
    throw new Error('La sesión no coincide con la base productiva de solo lectura.');
  }

  const schemas = (await session.cliente.query(`
    SELECT n.nspname AS esquema
    FROM pg_namespace n
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT has_schema_privilege(current_user, n.oid, 'USAGE')
    ORDER BY n.nspname
  `)).rows;

  const relations = (await session.cliente.query(`
    SELECT n.nspname AS esquema, c.relname AS objeto,
      CASE c.relkind WHEN 'r' THEN 'tabla' WHEN 'p' THEN 'tabla_particionada'
        WHEN 'v' THEN 'vista' WHEN 'm' THEN 'vista_materializada' WHEN 'f' THEN 'tabla_externa' END AS tipo,
      has_schema_privilege(current_user, n.oid, 'USAGE') AS esquema_usage,
      has_table_privilege(current_user, c.oid, 'SELECT') AS select_relacion,
      NOT EXISTS (
        SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          AND NOT has_column_privilege(current_user, c.oid, a.attnum, 'SELECT')
      ) AS select_todas_columnas,
      c.relrowsecurity AS rls_habilitado,
      c.relforcerowsecurity AS rls_forzado
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r','p','v','m','f')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
      AND (
        NOT has_schema_privilege(current_user, n.oid, 'USAGE')
        OR (
          NOT has_table_privilege(current_user, c.oid, 'SELECT')
          AND EXISTS (
            SELECT 1 FROM pg_attribute a
            WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
          )
          AND EXISTS (
            SELECT 1 FROM pg_attribute a
            WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              AND NOT has_column_privilege(current_user, c.oid, a.attnum, 'SELECT')
          )
        )
      )
    ORDER BY n.nspname, c.relname
  `)).rows;

  const sequences = (await session.cliente.query(`
    SELECT n.nspname AS esquema, c.relname AS objeto,
      has_schema_privilege(current_user, n.oid, 'USAGE') AS esquema_usage,
      has_sequence_privilege(current_user, c.oid, 'SELECT') AS select_valor,
      has_sequence_privilege(current_user, c.oid, 'USAGE') AS usage_secuencia
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'S'
      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
      AND (
        NOT has_schema_privilege(current_user, n.oid, 'USAGE')
        OR NOT has_sequence_privilege(current_user, c.oid, 'SELECT')
      )
    ORDER BY n.nspname, c.relname
  `)).rows;

  const rowSecurity = (await session.cliente.query(`
    SELECT n.nspname AS esquema, c.relname AS objeto,
      c.relforcerowsecurity AS rls_forzado
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE c.relkind IN ('r','p')
      AND c.relrowsecurity
      AND NOT (r.rolsuper OR r.rolbypassrls)
      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
    ORDER BY n.nspname, c.relname
  `)).rows;

  const largeObjects = (await session.cliente.query(`
    WITH rol AS (
      SELECT oid, rolsuper FROM pg_roles WHERE rolname = current_user
    ), permisos AS (
      SELECT lo.oid,
        r.rolsuper OR lo.lomowner = r.oid OR EXISTS (
          SELECT 1
          FROM aclexplode(COALESCE(lo.lomacl, acldefault('L', lo.lomowner))) acl
          WHERE acl.privilege_type = 'SELECT'
            AND (
              acl.grantee = 0 OR acl.grantee = r.oid
              OR (acl.grantee <> 0 AND pg_has_role(r.oid, acl.grantee, 'USAGE'))
            )
        ) AS puede_leer
      FROM pg_largeobject_metadata lo CROSS JOIN rol r
    )
    SELECT oid AS objeto_oid FROM permisos WHERE NOT puede_leer ORDER BY oid
  `)).rows;

  const dbCheck = (await session.cliente.query(`
    SELECT has_database_privilege(current_user, current_database(), 'CONNECT') AS connect_database,
      current_setting('transaction_read_only') = 'on' AS solo_lectura,
      r.rolsuper AS superusuario, r.rolbypassrls AS omite_rls
    FROM pg_roles r WHERE r.rolname = current_user
  `)).rows[0];

  console.log(JSON.stringify({
    ok: true,
    baseValidada: PRODUCTION_DATABASE_NAME,
    identidadValidadaPorConfiguracion: true,
    comprobaciones: dbCheck,
    esquemasSinUsage: schemas,
    relacionesSinSelectEfectivo: relations,
    secuenciasSinSelect: sequences,
    tablasConRlsSinBypass: rowSecurity,
    objetosGrandesSinLectura: largeObjects,
  }));
} catch (error) {
  const safeCodes = new Set(['42501','3D000','28000','08000','08001','08003','08006','ECONNREFUSED','ECONNRESET','ENOTFOUND','ETIMEDOUT']);
  console.error(JSON.stringify({
    ok: false,
    codigo: safeCodes.has(error?.code) ? error.code : null,
    tipo: ['Error','TypeError','AssertionError'].includes(error?.name) ? error.name : 'Error',
    clasificacion: error?.code === '42501' ? 'denegacion_postgres'
      : ['08000','08001','08003','08006','ECONNREFUSED','ECONNRESET','ENOTFOUND','ETIMEDOUT'].includes(error?.code)
        ? 'conectividad' : 'configuracion_o_consulta',
  }));
  process.exitCode = 1;
} finally {
  if (session) await session.cerrar().catch(() => {});
}
