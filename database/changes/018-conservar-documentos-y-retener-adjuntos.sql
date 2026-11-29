-- Aplicar después de la 016. La 017 de trabajo local queda superada.
-- Conserva el documento y su historial, y retiene sus PDF durante 336 horas.
BEGIN;

-- Revierte exclusivamente las claves retiradas o convertidas a CASCADE por la 017 local.
DO $$
DECLARE
  fk record;
  accion "char";
BEGIN
  FOR fk IN SELECT * FROM (VALUES
    ('acciones_documento', 'acciones_documento_documento_id_fkey', 'documento_id', 'documentos'),
    ('acciones_pdf_cargas', 'acciones_pdf_cargas_accion_id_fkey', 'accion_id', 'acciones_documento'),
    ('acciones_pdf_cargas', 'acciones_pdf_cargas_documento_id_fkey', 'documento_id', 'documentos'),
    ('auditoria_documental', 'auditoria_documental_documento_id_fkey', 'documento_id', 'documentos'),
    ('delegaciones_documento', 'delegaciones_documento_documento_id_fkey', 'documento_id', 'documentos'),
    ('documentos_oficina', 'documentos_oficina_documento_id_fkey', 'documento_id', 'documentos'),
    ('documentos_pdf', 'documentos_pdf_documento_id_fkey', 'documento_id', 'documentos'),
    ('documentos_relaciones', 'documentos_relaciones_documento_id_fkey', 'documento_id', 'documentos'),
    ('documentos_relaciones', 'documentos_relaciones_origen_id_fkey', 'origen_id', 'documentos'),
    ('pdf_cargas', 'pdf_cargas_documento_id_fkey', 'documento_id', 'documentos'),
    ('pdf_eventos', 'pdf_eventos_documento_id_fkey', 'documento_id', 'documentos'),
    ('pdf_objetos_pendientes', 'pdf_objetos_pendientes_documento_id_fkey', 'documento_id', 'documentos'),
    ('pdf_retenciones_anulacion', 'pdf_retenciones_anulacion_documento_id_fkey', 'documento_id', 'documentos'),
    ('ubicaciones_documento', 'ubicaciones_documento_documento_id_fkey', 'documento_id', 'documentos')
  ) AS f(tabla, nombre, columna, destino)
  LOOP
    SELECT confdeltype INTO accion FROM pg_constraint
    WHERE conrelid = format('public.%I', fk.tabla)::regclass AND conname = fk.nombre;
    IF accion = 'c' THEN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', fk.tabla, fk.nombre);
    END IF;
    IF accion IS NULL OR accion = 'c' THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id)',
        fk.tabla, fk.nombre, fk.columna, fk.destino);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sistema_web_app') THEN
    REVOKE DELETE ON public.documentos FROM sistema_web_app;
  END IF;
  REVOKE DELETE ON public.documentos FROM PUBLIC;
END
$$;

CREATE OR REPLACE FUNCTION public.auditar_pdf()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE actor bigint; accion text; doc bigint;
BEGIN
  IF TG_OP='DELETE' THEN
    IF public.es_finalizacion_retencion(OLD.documento_id,OLD.revision,OLD.clave_r2) THEN RETURN NULL; END IF;
  END IF;
  actor:=nullif(current_setting('app.actor_id',true),'')::bigint;
  doc:=CASE WHEN TG_OP='DELETE' THEN OLD.documento_id ELSE NEW.documento_id END;
  accion:=CASE TG_OP WHEN 'INSERT' THEN 'CARGA' WHEN 'UPDATE' THEN 'REEMPLAZO' ELSE 'ELIMINACION' END;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    INSERT INTO pdf_objetos_pendientes(clave_r2,documento_id,limpiar_desde)
      VALUES (OLD.clave_r2,doc,clock_timestamp()) ON CONFLICT(clave_r2) DO UPDATE SET limpiar_desde=least(pdf_objetos_pendientes.limpiar_desde,EXCLUDED.limpiar_desde),eliminado_en=NULL;
  END IF;
  INSERT INTO pdf_eventos(documento_id,actor_id,accion,revision)
    VALUES (doc,actor,accion,CASE WHEN TG_OP='DELETE' THEN OLD.revision ELSE NEW.revision END);
  INSERT INTO auditoria_documental(documento_id,actor_id,accion,anterior,posterior)
    VALUES (doc,actor,'PDF_'||accion,
      CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD)-'clave_r2' END,
      CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW)-'clave_r2' END);
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.impedir_borrado_documento()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN RAISE EXCEPTION 'Documento inmutable; usar anulaciÃ³n lÃ³gica'; END $function$;

CREATE OR REPLACE FUNCTION public.impedir_cambio_historico()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN RAISE EXCEPTION 'Registro histÃ³rico inmutable'; END $function$;

CREATE OR REPLACE FUNCTION public.proteger_documento_historico()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE doc bigint;
BEGIN
 IF TG_TABLE_NAME='documentos' THEN doc:=OLD.id;
 ELSIF TG_OP='DELETE' THEN doc:=OLD.documento_id; ELSE
  IF TG_OP='UPDATE' THEN
   IF public.documento_periodo_cerrado(OLD.documento_id) THEN RAISE EXCEPTION 'Documento histÃ³rico: solo lectura' USING ERRCODE='42501'; END IF;
  END IF;
  doc:=NEW.documento_id;
 END IF;
 IF EXISTS(SELECT 1 FROM public.usuarios WHERE id=nullif(current_setting('app.actor_id',true),'')::bigint AND rol_id IN(3,4) AND oficina_id IS NULL) THEN
  RAISE EXCEPTION 'Cuenta institucional sin asignaciÃ³n' USING ERRCODE='42501';
 END IF;
 IF public.documento_periodo_cerrado(doc) THEN
  IF TG_TABLE_NAME='documentos_pdf' AND TG_OP='DELETE' THEN
   IF public.es_finalizacion_retencion(OLD.documento_id,OLD.revision,OLD.clave_r2) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'Documento de un periodo anterior: solo lectura' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.validar_pdf_permiso()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$

DECLARE doc bigint; actor bigint; rol smallint; d documentos%ROWTYPE; amb text;

BEGIN
  IF TG_OP='DELETE' THEN
    IF public.es_finalizacion_retencion(OLD.documento_id,OLD.revision,OLD.clave_r2) THEN RETURN OLD; END IF;
  END IF;

  doc:=CASE WHEN TG_OP='DELETE' THEN OLD.documento_id ELSE NEW.documento_id END;

  actor:=nullif(current_setting('app.actor_id',true),'')::bigint;

  SELECT rol_id INTO rol FROM usuarios WHERE id=actor AND activo;

  SELECT * INTO d FROM documentos WHERE id=doc FOR UPDATE;

  SELECT clase INTO amb FROM ambitos_registro WHERE id=d.ambito_id;

  IF d.id IS NULL OR d.situacion='ANULADO' OR

     ((amb='COMPARTIDO_DIRECCION' AND rol IN (3,4)) OR

      (actor=d.registrado_por AND rol IN (3,4,5) AND TG_OP<>'DELETE') OR

      (amb='PERSONAL' AND rol=5 AND actor=d.registrado_por AND d.situacion<>'DELEGADO'))

       IS DISTINCT FROM TRUE THEN

    RAISE EXCEPTION 'OperaciÃ³n PDF no autorizada';

  END IF;

  IF TG_OP<>'DELETE' AND NEW.actualizado_por IS DISTINCT FROM actor THEN

    RAISE EXCEPTION 'Actor PDF incompatible';

  END IF;

  IF TG_OP='UPDATE' AND NEW.documento_id<>OLD.documento_id THEN

    RAISE EXCEPTION 'Documento PDF inmutable';

  END IF;

  IF TG_OP='DELETE' THEN RETURN OLD; END IF;

  RETURN NEW;

END $function$;

CREATE OR REPLACE FUNCTION public.validar_documento_actualizacion ()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO pg_catalog, public
  AS $$
DECLARE
  actor bigint;
  rol smallint;
  motivo text;
  cambio_contenido boolean;
BEGIN
  IF (NEW.id,
    NEW.ambito_id,
    NEW.tipo_id,
    NEW.registrado_por,
    NEW.anio,
    NEW.correlativo,
    NEW.codigo_visible,
    NEW.prefijo_guardado,
    NEW.tipo_nombre_guardado,
    NEW.clasificacion) IS DISTINCT FROM (OLD.id,
  OLD.ambito_id,
  OLD.tipo_id,
  OLD.registrado_por,
  OLD.anio,
  OLD.correlativo,
  OLD.codigo_visible,
  OLD.prefijo_guardado,
  OLD.tipo_nombre_guardado,
  OLD.clasificacion) THEN
    RAISE EXCEPTION 'Identidad, autoría, clasificación y código inmutables';
  END IF;
  IF NEW.situacion IS DISTINCT FROM OLD.situacion AND NOT ((OLD.situacion = 'PENDIENTE_DIRECCION' AND NEW.situacion
    IN ('GUARDADO_DIRECCION', 'DELEGADO', 'ANULADO')) OR (OLD.situacion = 'EN_MESA_DE_PARTES' AND NEW.situacion
    IN ('DELEGADO', 'ANULADO')) OR (OLD.situacion = 'DELEGADO' AND NEW.situacion = 'ANULADO') OR (OLD.situacion = 'PERSONAL' AND NEW.situacion IN
    ('DELEGADO', 'ANULADO')) OR (OLD.situacion = 'GUARDADO_DIRECCION' AND (NEW.situacion =
    'ANULADO' OR (NEW.situacion = 'DELEGADO' AND EXISTS (
SELECT
  1
FROM
  delegaciones_documento e
WHERE
  e.documento_id = NEW.id))))) THEN
    RAISE EXCEPTION 'Transición documental inválida';
  END IF;
  IF OLD.situacion = 'ANULADO' THEN
    RAISE EXCEPTION 'Registro anulado inmutable';
  END IF;
  cambio_contenido := (NEW.asunto,
    NEW.remitente,
    NEW.observaciones) IS DISTINCT FROM (OLD.asunto,
    OLD.remitente,
    OLD.observaciones);
  IF cambio_contenido OR NEW.situacion = 'ANULADO' THEN
    actor := nullif (current_setting('app.actor_id', true), '')::bigint;
    motivo := current_setting('app.motivo', true);
    SELECT
      rol_id
    INTO
      rol
    FROM
      usuarios
    WHERE
      id = actor
      AND activo;
    IF actor IS NULL OR length(btrim(coalesce(motivo, ''))) = 0 THEN
      RAISE EXCEPTION 'Actor y motivo obligatorios';
    END IF;
    IF cambio_contenido AND (actor <> OLD.registrado_por OR (rol = 5 AND OLD.situacion = 'DELEGADO')) THEN
      RAISE EXCEPTION 'Corrección no autorizada';
    END IF;
    IF NEW.situacion = 'ANULADO' AND (
      rol IN (3, 4, 5)
      AND (actor = OLD.registrado_por OR (
        OLD.situacion = 'PENDIENTE_DIRECCION' AND rol = 3 AND EXISTS (
          SELECT 1 FROM public.miembros_ambito m
          JOIN public.ambitos_registro a ON a.id = m.ambito_id
          WHERE m.usuario_id = actor AND a.id = OLD.ambito_id AND a.clase = 'COMPARTIDO_DIRECCION'
        )
      ))
    ) IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Anulación no autorizada';
    END IF;
  END IF;
  IF NEW.situacion = 'ANULADO' THEN
    IF NEW.situacion_antes_anulacion IS DISTINCT FROM OLD.situacion THEN
      RAISE EXCEPTION 'Debe conservarse situación anterior';
    END IF;
  ELSIF NEW.situacion_antes_anulacion IS NOT NULL THEN
    RAISE EXCEPTION 'Situación anterior solo corresponde a anulación';
  END IF;
  NEW.revision := OLD.revision + 1;
  NEW.actualizado_en := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.proteger_anulacion_decidida_por_direccion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.usuarios
    WHERE id = nullif(current_setting('app.actor_id', true), '')::bigint AND activo AND rol_id = 4
  ) AND (OLD.situacion = 'GUARDADO_DIRECCION' OR (
    OLD.situacion = 'DELEGADO' AND (
      SELECT e.delegado_por <> OLD.registrado_por
      FROM public.delegaciones_documento e
      WHERE e.documento_id = OLD.id
      ORDER BY e.delegado_en, e.id LIMIT 1
    )
  )) THEN
    RAISE EXCEPTION 'Secretaría no puede anular después de la decisión de Dirección'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

-- La cola conserva el plazo original aunque se reprograme un intento.
ALTER TABLE public.pdf_objetos_pendientes ADD COLUMN retener_hasta timestamptz,
  ADD CONSTRAINT pdf_objetos_plazo_retencion CHECK (limpiar_desde >= retener_hasta);

CREATE FUNCTION public.programar_retencion_adjuntos_anulados()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO pg_catalog, public
AS $$
DECLARE
  limite timestamptz;
BEGIN
  SELECT h.fecha + interval '336 hours' INTO STRICT limite
  FROM public.auditoria_documental h
  WHERE h.documento_id = NEW.id AND h.accion = 'ANULACION'
  ORDER BY h.id DESC LIMIT 1;

  INSERT INTO public.pdf_objetos_pendientes (clave_r2, documento_id, limpiar_desde, retener_hasta)
  SELECT a.pdf_clave, NEW.id, limite, limite
  FROM public.acciones_documento a
  WHERE a.documento_id = NEW.id AND a.pdf_clave IS NOT NULL
  ON CONFLICT (clave_r2) DO UPDATE SET
    limpiar_desde = EXCLUDED.limpiar_desde,
    retener_hasta = EXCLUDED.retener_hasta;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.programar_retencion_adjuntos_anulados() FROM PUBLIC;

CREATE TRIGGER z_programar_retencion_adjuntos
  AFTER UPDATE OF situacion ON public.documentos FOR EACH ROW
  WHEN (OLD.situacion IS DISTINCT FROM NEW.situacion AND NEW.situacion = 'ANULADO')
  EXECUTE FUNCTION public.programar_retencion_adjuntos_anulados();

-- Programa los adjuntos existentes desde la fecha histórica de anulación.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.acciones_documento a JOIN public.documentos d ON d.id = a.documento_id
    WHERE d.situacion = 'ANULADO' AND a.pdf_clave IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.auditoria_documental h WHERE h.documento_id = d.id AND h.accion = 'ANULACION')
  ) THEN
    RAISE EXCEPTION 'Adjunto de documento anulado sin fecha de auditoría';
  END IF;
END
$$;
INSERT INTO public.pdf_objetos_pendientes (clave_r2, documento_id, limpiar_desde, retener_hasta)
SELECT a.pdf_clave, a.documento_id, fecha.limite, fecha.limite
FROM public.acciones_documento a
JOIN public.documentos d ON d.id = a.documento_id
JOIN LATERAL (
  SELECT h.fecha FROM public.auditoria_documental h
  WHERE h.documento_id = d.id AND h.accion = 'ANULACION'
  ORDER BY h.id DESC LIMIT 1
) h ON true
CROSS JOIN LATERAL (SELECT h.fecha + interval '336 hours' AS limite) fecha
WHERE d.situacion = 'ANULADO' AND a.pdf_clave IS NOT NULL
ON CONFLICT (clave_r2) DO UPDATE SET
  limpiar_desde = EXCLUDED.limpiar_desde,
  retener_hasta = EXCLUDED.retener_hasta;

COMMIT;
