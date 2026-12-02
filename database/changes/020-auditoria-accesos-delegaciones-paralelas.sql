BEGIN;

-- La remisión explícita se registra a partir de esta migración.
ALTER TABLE public.documentos ADD COLUMN remitido_a_direccion boolean;

-- Las asignaciones históricas conservan sus filas e identificadores.
ALTER TABLE public.delegaciones_documento ADD COLUMN operacion_id uuid;
CREATE UNIQUE INDEX delegaciones_operacion_usuario
  ON public.delegaciones_documento(operacion_id, usuario_indicado_id)
  WHERE operacion_id IS NOT NULL AND usuario_indicado_id IS NOT NULL;

CREATE TABLE public.auditoria_sesiones (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  identificador varchar(254),
  usuario_id bigint,
  usuario text,
  rol text,
  fecha timestamptz NOT NULL DEFAULT clock_timestamp(),
  sesion_id uuid UNIQUE,
  vence_en timestamptz,
  cierre_en timestamptz,
  cierre_tipo text CHECK (cierre_tipo IN ('MANUAL', 'EXPIRACION')),
  cierre_rol text,
  CHECK ((sesion_id IS NULL) = (vence_en IS NULL)),
  CHECK (sesion_id IS NULL OR (usuario_id IS NOT NULL AND usuario IS NOT NULL AND rol IS NOT NULL)),
  CHECK ((cierre_tipo IS NULL) = (cierre_en IS NULL)),
  CHECK (cierre_tipo IS NULL OR sesion_id IS NOT NULL),
  CHECK (cierre_tipo <> 'EXPIRACION' OR cierre_en = vence_en)
);
CREATE INDEX auditoria_sesiones_vencimientos ON public.auditoria_sesiones(vence_en)
  WHERE sesion_id IS NOT NULL AND cierre_en IS NULL;
CREATE INDEX auditoria_sesiones_ingresos ON public.auditoria_sesiones(fecha DESC, id DESC);
CREATE INDEX auditoria_sesiones_cierres ON public.auditoria_sesiones(cierre_en DESC, id DESC)
  WHERE cierre_en IS NOT NULL;

CREATE FUNCTION public.auditoria_nombre_rol(codigo text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog, public AS $$
  SELECT CASE codigo
    WHEN 'SUPERADMINISTRADOR' THEN 'Superadministrador'
    WHEN 'ADMINISTRADOR' THEN 'Administrador'
    WHEN 'DIRECTOR' THEN 'Director(a)'
    WHEN 'SECRETARIA_DIRECCION' THEN 'Secretaria de Dirección'
    WHEN 'USUARIO' THEN 'Usuario'
  END
$$;

CREATE FUNCTION public.auditoria_registrar_ingreso(ingresado text, cuenta bigint, sesion uuid, vence timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  INSERT INTO public.auditoria_sesiones(identificador,usuario_id,usuario,rol,sesion_id,vence_en)
  SELECT ingresado,u.id,u.nombre_usuario,public.auditoria_nombre_rol(r.codigo),sesion,vence
  FROM (VALUES (cuenta)) AS v(id)
  LEFT JOIN public.usuarios u ON u.id=v.id
  LEFT JOIN public.roles r ON r.id=u.rol_id
$$;

CREATE FUNCTION public.auditoria_sesion_vigente(sesion uuid, cuenta bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  SELECT EXISTS(SELECT 1 FROM public.auditoria_sesiones
    WHERE sesion_id=sesion AND usuario_id=cuenta AND cierre_en IS NULL AND vence_en>statement_timestamp())
$$;

CREATE FUNCTION public.auditoria_cerrar_sesion(sesion uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  UPDATE public.auditoria_sesiones s
  SET cierre_en=statement_timestamp(), cierre_tipo='MANUAL', cierre_rol=public.auditoria_nombre_rol(r.codigo)
  FROM public.usuarios u JOIN public.roles r ON r.id=u.rol_id
  WHERE u.id=nullif(current_setting('app.actor_id',true),'')::bigint AND u.activo
    AND s.sesion_id=sesion AND s.usuario_id=u.id AND s.cierre_en IS NULL
    AND s.vence_en>statement_timestamp()
$$;

CREATE FUNCTION public.auditoria_expirar_sesiones()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
  UPDATE public.auditoria_sesiones
  SET cierre_en=vence_en,cierre_tipo='EXPIRACION',cierre_rol=rol
  WHERE sesion_id IS NOT NULL AND cierre_en IS NULL AND vence_en<=statement_timestamp()
$$;

CREATE FUNCTION public.auditoria_listar_sesiones(desplazamiento integer)
RETURNS TABLE(id text, usuario text, identificador text, usuario_id text, rol text,
              tipo text, resultado text, cierre text, fecha timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.usuarios u WHERE u.activo AND u.rol_id=1
      AND u.id=nullif(current_setting('app.actor_id',true),'')::bigint) THEN
    RAISE insufficient_privilege USING MESSAGE='Auditoría de accesos restringida';
  END IF;
  PERFORM public.auditoria_expirar_sesiones();
  RETURN QUERY
    SELECT e.id,e.usuario,e.identificador,e.usuario_id,e.rol,e.tipo,e.resultado,e.cierre,e.fecha
    FROM (
      SELECT s.id::text||':inicio' id,s.usuario,s.identificador::text,s.usuario_id::text,s.rol,
        'INICIO'::text tipo,CASE WHEN s.sesion_id IS NULL THEN 'FALLIDO' ELSE 'EXITOSO' END resultado,
        NULL::text cierre,s.fecha,s.id orden
      FROM public.auditoria_sesiones s
      UNION ALL
      SELECT s.id::text||':cierre',s.usuario,NULL,s.usuario_id::text,s.cierre_rol,
        'CIERRE','EXITOSO',s.cierre_tipo,s.cierre_en,s.id
      FROM public.auditoria_sesiones s WHERE s.cierre_en IS NOT NULL
    ) e ORDER BY e.fecha DESC,e.orden DESC,e.tipo LIMIT 51 OFFSET desplazamiento;
END
$$;

CREATE TABLE public.auditoria_aperturas_documentales (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  documento_id bigint NOT NULL REFERENCES public.documentos(id),
  usuario_id bigint NOT NULL,
  usuario text NOT NULL,
  rol text NOT NULL,
  tipo text NOT NULL CHECK(tipo IN ('DETALLE','PDF_ENLACE','PDF_CONTENIDO')),
  accion_id bigint REFERENCES public.acciones_documento(id),
  archivo text,
  fecha timestamptz NOT NULL DEFAULT clock_timestamp(),
  delegaciones bigint[] NOT NULL,
  CHECK ((tipo='DETALLE')=(archivo IS NULL)),
  CHECK (accion_id IS NULL OR tipo='PDF_CONTENIDO')
);
CREATE INDEX auditoria_aperturas_documento_fecha
  ON public.auditoria_aperturas_documentales(documento_id,fecha DESC,id DESC);
CREATE INDEX auditoria_aperturas_fecha
  ON public.auditoria_aperturas_documentales(fecha DESC,id DESC);

CREATE FUNCTION public.auditoria_registrar_apertura(doc bigint, evento text, accion bigint, nombre_archivo text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE
  actor bigint := nullif(current_setting('app.actor_id',true),'')::bigint;
BEGIN
  IF public.documento_consultable_con_delegacion(actor,doc) IS DISTINCT FROM TRUE OR NOT EXISTS (
    SELECT 1 FROM public.usuarios u WHERE u.id=actor AND u.activo
  ) THEN
    RAISE insufficient_privilege USING MESSAGE='Consulta documental restringida';
  END IF;
  IF accion IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.acciones_documento a WHERE a.id=accion AND a.documento_id=doc
  ) THEN
    RAISE foreign_key_violation USING MESSAGE='Acción y documento incompatibles';
  END IF;
  INSERT INTO public.auditoria_aperturas_documentales(documento_id,usuario_id,usuario,rol,
    tipo,accion_id,archivo,delegaciones)
  SELECT doc,u.id,u.nombre_usuario,public.auditoria_nombre_rol(r.codigo),evento,accion,nombre_archivo,
    ARRAY(SELECT e.id FROM public.delegaciones_documento e
          WHERE e.documento_id=doc AND e.usuario_indicado_id=actor ORDER BY e.id)
  FROM public.usuarios u JOIN public.roles r ON r.id=u.rol_id WHERE u.id=actor;
END
$$;

CREATE FUNCTION public.auditoria_listar_aperturas(doc bigint, desplazamiento integer)
RETURNS TABLE(id text, documento_id text, codigo text, usuario text, rol text,
  tipo text, accion_id text, archivo text, fecha timestamptz, delegaciones text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, public AS $$
DECLARE
  actor bigint := nullif(current_setting('app.actor_id',true),'')::bigint;
  perfil smallint;
  institucional boolean;
BEGIN
  SELECT u.rol_id INTO perfil FROM public.usuarios u WHERE u.id=actor AND u.activo;
  institucional := perfil=1 OR (perfil=3 AND doc IS NOT NULL AND public.documento_consultable(actor,doc));
  IF institucional IS DISTINCT FROM TRUE AND (
    doc IS NULL OR perfil IS NULL OR
    public.documento_consultable_con_delegacion(actor,doc) IS DISTINCT FROM TRUE OR NOT EXISTS (
      SELECT 1 FROM public.delegaciones_documento e WHERE e.documento_id=doc AND e.delegado_por=actor
    )
  ) THEN
    RAISE insufficient_privilege USING MESSAGE='Auditoría documental restringida';
  END IF;
  RETURN QUERY
    SELECT a.id::text,a.documento_id::text,d.codigo_visible::text,a.usuario,a.rol,a.tipo,
      a.accion_id::text,a.archivo,a.fecha,v.ids
    FROM public.auditoria_aperturas_documentales a JOIN public.documentos d ON d.id=a.documento_id
    CROSS JOIN LATERAL (SELECT ARRAY(
      SELECT e.id::text FROM public.delegaciones_documento e
      WHERE e.documento_id=a.documento_id AND e.id=ANY(a.delegaciones)
        AND (institucional OR e.delegado_por=actor) ORDER BY e.id
    ) ids) v
    WHERE (doc IS NULL OR a.documento_id=doc) AND (institucional OR cardinality(v.ids)>0)
    ORDER BY a.fecha DESC,a.id DESC LIMIT 51 OFFSET desplazamiento;
END
$$;

REVOKE ALL ON public.auditoria_sesiones, public.auditoria_aperturas_documentales FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auditoria_nombre_rol(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auditoria_registrar_ingreso(text,bigint,uuid,timestamptz),
  public.auditoria_sesion_vigente(uuid,bigint), public.auditoria_cerrar_sesion(uuid),
  public.auditoria_expirar_sesiones(), public.auditoria_listar_sesiones(integer),
  public.auditoria_registrar_apertura(bigint,text,bigint,text),
  public.auditoria_listar_aperturas(bigint,integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='sistema_web_app') THEN
    REVOKE ALL ON public.auditoria_sesiones, public.auditoria_aperturas_documentales FROM sistema_web_app;
    GRANT EXECUTE ON FUNCTION public.auditoria_registrar_ingreso(text,bigint,uuid,timestamptz),
      public.auditoria_sesion_vigente(uuid,bigint), public.auditoria_cerrar_sesion(uuid),
      public.auditoria_expirar_sesiones(), public.auditoria_listar_sesiones(integer),
      public.auditoria_registrar_apertura(bigint,text,bigint,text),
      public.auditoria_listar_aperturas(bigint,integer) TO sistema_web_app;
  END IF;
END
$$;

COMMIT;
