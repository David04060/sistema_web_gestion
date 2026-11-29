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
