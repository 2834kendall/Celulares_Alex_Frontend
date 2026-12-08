-- =====================================================================
-- SGRH-127 — Expiración de sesión por inactividad configurable por rol
-- =====================================================================
-- 1. Agrega `rol_inactividad_min` a `public.sgrh_cat_roles` con doble
--    CHECK (rango 15..1440 o NULL; NULL prohibido en roles de empresa)
--    y backfill inicial por permisos (sin comparar `rol_codigo`).
-- 2. Actualiza `sgrh_private.instanciar_roles_empresa` para heredar
--    `rol_inactividad_min` desde cada plantilla.
-- 3. Crea `sgrh_private.sesion_actividad` con RLS habilitado y PK en
--    `session_id`.
-- 4. Extiende `sgrh_private.sesion_activa()` para exigir vigencia por
--    inactividad usando `coalesce(sa.ultima_actividad, s.created_at)`.
-- 5. Crea `public.sgrh_registrar_actividad()` con throttle de 30 s y
--    sin revivir sesiones ya vencidas.
-- 6. Actualiza `public.sgrh_save_role` para aceptar, validar y guardar
--    `p_inactividad_min` (`15..1440`), eliminando la firma vieja de 6
--    parámetros.
-- 7. Actualiza `sgrh_private.revoke_auth_sessions` y agrega
--    `sgrh_private.limpiar_sesiones_inactivas()` para limpieza nocturna
--    en `pg_cron`.
-- =====================================================================
BEGIN;

CREATE SCHEMA IF NOT EXISTS sgrh_private;
GRANT USAGE ON SCHEMA sgrh_private TO authenticated, service_role;

-- ─── 1. Columna `rol_inactividad_min` + backfill por permisos ────────────────
-- Se agrega primero sin DEFAULT para que las filas existentes arranquen en NULL
-- y reciban el backfill exacto por permisos; el DEFAULT 120 se fija después.
ALTER TABLE public.sgrh_cat_roles
  ADD COLUMN IF NOT EXISTS rol_inactividad_min integer NULL;

-- Backfill inicial por permisos exactos (sin comparar rol_codigo):
--   - ASISTENCIA_KIOSCO -> NULL (dispositivo permanente de tablet)
--   - Al menos uno de los 13 permisos sensibles/administrativos/planilla -> 45 min
--   - Resto de roles -> 120 min
-- Re-ejecutable: respeta valores ya configurados en roles no-kiosco y garantiza
-- NULL únicamente en roles con ASISTENCIA_KIOSCO.
UPDATE public.sgrh_cat_roles r
SET rol_inactividad_min = CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.sgrh_rol_permisos rp
    JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
    WHERE rp.rpe_rol_id = r.rol_id
      AND p.per_codigo = 'ASISTENCIA_KIOSCO'
  ) THEN NULL
  WHEN EXISTS (
    SELECT 1
    FROM public.sgrh_rol_permisos rp
    JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
    WHERE rp.rpe_rol_id = r.rol_id
      AND p.per_codigo IN (
        'ROLES_WRITE',
        'USUARIOS_WRITE',
        'EMPRESAS_WRITE',
        'CATALOGOS_WRITE',
        'NOMINA_READ',
        'NOMINA_WRITE',
        'NOMINA_APPROVE',
        'COMPROBANTES_READ',
        'EMPLEADOS_WRITE',
        'HISTORIAL_WRITE',
        'DOCUMENTOS_READ',
        'DOCUMENTOS_WRITE',
        'BIOMETRIA_WRITE'
      )
  ) THEN 45
  ELSE 120
END
WHERE r.rol_inactividad_min IS NULL
   OR EXISTS (
     SELECT 1
     FROM public.sgrh_rol_permisos rp
     JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
     WHERE rp.rpe_rol_id = r.rol_id
       AND p.per_codigo = 'ASISTENCIA_KIOSCO'
   );

ALTER TABLE public.sgrh_cat_roles
  ALTER COLUMN rol_inactividad_min SET DEFAULT 120;

ALTER TABLE public.sgrh_cat_roles
  DROP CONSTRAINT IF EXISTS sgrh_cat_roles_inactividad_rango;
ALTER TABLE public.sgrh_cat_roles
  ADD CONSTRAINT sgrh_cat_roles_inactividad_rango
  CHECK (rol_inactividad_min IS NULL OR rol_inactividad_min BETWEEN 15 AND 1440);

ALTER TABLE public.sgrh_cat_roles
  DROP CONSTRAINT IF EXISTS sgrh_cat_roles_inactividad_empresa_not_null;
ALTER TABLE public.sgrh_cat_roles
  ADD CONSTRAINT sgrh_cat_roles_inactividad_empresa_not_null
  CHECK (rol_empresa_id IS NULL OR rol_inactividad_min IS NOT NULL);

COMMENT ON COLUMN public.sgrh_cat_roles.rol_inactividad_min IS
  'Minutos máximos de inactividad permitidos antes de vencer la sesión (15..1440). NULL = sin vencimiento por inactividad, reservado únicamente a roles con permiso ASISTENCIA_KIOSCO; los roles propios de empresa nunca pueden quedar en NULL.';

-- ─── 2. Instanciación de roles por empresa (hereda rol_inactividad_min) ──────
CREATE OR REPLACE FUNCTION sgrh_private.instanciar_roles_empresa(p_empresa int)
RETURNS int LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_plantilla public.sgrh_cat_roles; v_codigo text; v_nombre text; v_id int; v_creados int := 0;
BEGIN
  FOR v_plantilla IN
    SELECT r.* FROM public.sgrh_cat_roles r
    WHERE r.rol_empresa_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.sgrh_rol_permisos rp
        JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
        WHERE rp.rpe_rol_id = r.rol_id AND p.per_codigo = 'ASISTENCIA_KIOSCO')
      AND (r.rol_activo
        OR EXISTS (SELECT 1 FROM public.sgrh_usuarios_empresa_rol a
                   WHERE a.uer_rol_id = r.rol_id AND a.uer_empresa_id = p_empresa))
    ORDER BY r.rol_id
  LOOP
    v_codigo := 'EMPRESA_' || p_empresa || '_' || v_plantilla.rol_codigo;
    SELECT rol_id INTO v_id FROM public.sgrh_cat_roles WHERE rol_codigo = v_codigo;
    IF NOT FOUND THEN
      v_nombre := v_plantilla.rol_nombre;
      IF EXISTS (
        SELECT 1 FROM public.sgrh_cat_roles
        WHERE rol_empresa_id = p_empresa AND rol_activo
          AND lower(trim(rol_nombre)) = lower(trim(v_nombre))
      ) THEN
        v_nombre := left(v_plantilla.rol_nombre, 49) || ' (original)';
      END IF;

      INSERT INTO public.sgrh_cat_roles (
        rol_codigo, rol_nombre, rol_descripcion, rol_activo,
        rol_empresa_id, rol_inactividad_min, rol_updated_at
      )
      VALUES (
        v_codigo, v_nombre, v_plantilla.rol_descripcion, true,
        p_empresa, coalesce(v_plantilla.rol_inactividad_min, 120), now()
      )
      RETURNING rol_id INTO v_id;

      INSERT INTO public.sgrh_rol_permisos (rpe_rol_id, rpe_permiso_id)
      SELECT DISTINCT v_id, rp.rpe_permiso_id
      FROM public.sgrh_rol_permisos rp
      WHERE rp.rpe_rol_id = v_plantilla.rol_id;

      v_creados := v_creados + 1;
    END IF;

    UPDATE public.sgrh_usuarios_empresa_rol SET uer_rol_id = v_id
    WHERE uer_empresa_id = p_empresa AND uer_rol_id = v_plantilla.rol_id;
  END LOOP;
  RETURN v_creados;
END $$;

REVOKE ALL ON FUNCTION sgrh_private.instanciar_roles_empresa(int) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION sgrh_private.instanciar_roles_empresa(int) IS
  'Copia a la empresa las plantillas que necesita (las activas y las que ya usa), heredando permisos y rol_inactividad_min, y le pasa sus asignaciones. Re-ejecutable.';

-- ─── 3. Tabla de actividad por sesión ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sgrh_private.sesion_actividad (
  session_id uuid PRIMARY KEY,
  ultima_actividad timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sgrh_private.sesion_actividad ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE sgrh_private.sesion_actividad FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE sgrh_private.sesion_actividad IS
  'Última actividad interactiva registrada por auth.sessions.id. Sin políticas para anon/authenticated; solo se accede vía funciones SECURITY DEFINER.';
COMMENT ON COLUMN sgrh_private.sesion_actividad.session_id IS
  'Identificador de sesión (auth.sessions.id / claim session_id del JWT).';
COMMENT ON COLUMN sgrh_private.sesion_actividad.ultima_actividad IS
  'Marca temporal de la última actividad interactiva confirmada por sgrh_registrar_actividad().';

-- ─── 4. Extensión de sgrh_private.sesion_activa() + sgrh_estado_sesion() ────
CREATE OR REPLACE FUNCTION sgrh_private.sesion_activa()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid           uuid;
  v_jwt           jsonb;
  v_session_raw   text;
  v_session_id    uuid;
  v_empresa_raw   text;
  v_empresa_id    int;
  v_usr_id        int;
  v_last_activity timestamptz;
  v_has_active    boolean := false;
  v_is_permanent  boolean := false;
  v_min_timeout   int;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  v_jwt := auth.jwt();
  IF v_jwt IS NULL THEN
    RETURN false;
  END IF;

  v_session_raw := nullif(trim(v_jwt ->> 'session_id'), '');
  IF v_session_raw IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_session_id := v_session_raw::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  v_empresa_raw := nullif(trim(v_jwt -> 'app_metadata' ->> 'empresa_id'), '');
  IF v_empresa_raw IS NOT NULL THEN
    BEGIN
      v_empresa_id := v_empresa_raw::int;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RETURN false;
    END;
  END IF;

  SELECT u.usr_id, coalesce(sa.ultima_actividad, s.created_at)
  INTO v_usr_id, v_last_activity
  FROM auth.sessions s
  JOIN auth.users au ON au.id = s.user_id
  JOIN public.sgrh_usuarios u ON u.usr_auth_id = au.id
  LEFT JOIN sgrh_private.sesion_actividad sa ON sa.session_id = s.id
  WHERE s.id = v_session_id
    AND s.user_id = v_uid
    AND (s.not_after IS NULL OR s.not_after > now())
    AND (au.banned_until IS NULL OR au.banned_until <= now())
    AND u.usr_activo = true;

  IF NOT FOUND OR v_last_activity IS NULL THEN
    RETURN false;
  END IF;

  IF v_empresa_id IS NULL THEN
    RETURN v_last_activity >= now() - interval '120 minutes';
  END IF;

  -- Solo es permanente (NULL) si todos los roles activos del usuario en esta
  -- empresa tienen rol_inactividad_min IS NULL Y poseen el permiso
  -- ASISTENCIA_KIOSCO. Si coexistieran múltiples roles activos en la empresa,
  -- prevalece el timeout más estricto (MIN).
  SELECT
    count(*) > 0,
    bool_and(
      r.rol_inactividad_min IS NULL
      AND EXISTS (
        SELECT 1
        FROM public.sgrh_rol_permisos rp
        JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
        WHERE rp.rpe_rol_id = r.rol_id
          AND p.per_codigo = 'ASISTENCIA_KIOSCO'
      )
    ),
    min(
      CASE
        WHEN r.rol_inactividad_min IS NOT NULL THEN r.rol_inactividad_min
        WHEN EXISTS (
          SELECT 1
          FROM public.sgrh_rol_permisos rp
          JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
          WHERE rp.rpe_rol_id = r.rol_id
            AND p.per_codigo = 'ASISTENCIA_KIOSCO'
        ) THEN NULL
        ELSE 120
      END
    )
  INTO v_has_active, v_is_permanent, v_min_timeout
  FROM public.sgrh_usuarios_empresa_rol uer
  JOIN public.sgrh_cat_roles r ON r.rol_id = uer.uer_rol_id
  WHERE uer.uer_usuario_id = v_usr_id
    AND uer.uer_empresa_id = v_empresa_id
    AND uer.uer_activo = true
    AND (r.rol_activo = true OR r.rol_codigo = 'KIOSCO');

  IF NOT v_has_active THEN
    RETURN false;
  END IF;

  IF v_is_permanent THEN
    RETURN true;
  END IF;

  RETURN v_last_activity >= now() - make_interval(mins => coalesce(v_min_timeout, 120));
EXCEPTION WHEN invalid_text_representation THEN
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION sgrh_private.sesion_activa() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION sgrh_private.sesion_activa() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sgrh_estado_sesion()
RETURNS TABLE (
  vigente boolean,
  inactividad_min int,
  restante_seg int
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid           uuid;
  v_jwt           jsonb;
  v_session_raw   text;
  v_session_id    uuid;
  v_empresa_raw   text;
  v_empresa_id    int;
  v_usr_id        int;
  v_last_activity timestamptz;
  v_has_active    boolean := false;
  v_is_permanent  boolean := false;
  v_min_timeout   int;
  v_rem_sec       int;
BEGIN
  v_uid := auth.uid();
  v_jwt := auth.jwt();
  IF v_uid IS NULL OR v_jwt IS NULL THEN
    RETURN QUERY SELECT false, NULL::int, NULL::int;
    RETURN;
  END IF;

  v_session_raw := nullif(trim(v_jwt ->> 'session_id'), '');
  IF v_session_raw IS NULL THEN
    RETURN QUERY SELECT false, NULL::int, NULL::int;
    RETURN;
  END IF;

  BEGIN
    v_session_id := v_session_raw::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN QUERY SELECT false, NULL::int, NULL::int;
    RETURN;
  END;

  v_empresa_raw := nullif(trim(v_jwt -> 'app_metadata' ->> 'empresa_id'), '');
  IF v_empresa_raw IS NOT NULL THEN
    BEGIN
      v_empresa_id := v_empresa_raw::int;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RETURN QUERY SELECT false, NULL::int, NULL::int;
      RETURN;
    END;
  END IF;

  SELECT u.usr_id, coalesce(sa.ultima_actividad, s.created_at)
  INTO v_usr_id, v_last_activity
  FROM auth.sessions s
  JOIN auth.users au ON au.id = s.user_id
  JOIN public.sgrh_usuarios u ON u.usr_auth_id = au.id
  LEFT JOIN sgrh_private.sesion_actividad sa ON sa.session_id = s.id
  WHERE s.id = v_session_id
    AND s.user_id = v_uid
    AND (s.not_after IS NULL OR s.not_after > now())
    AND (au.banned_until IS NULL OR au.banned_until <= now())
    AND u.usr_activo = true;

  IF NOT FOUND OR v_last_activity IS NULL THEN
    RETURN QUERY SELECT false, NULL::int, NULL::int;
    RETURN;
  END IF;

  IF v_empresa_id IS NULL THEN
    v_min_timeout := 120;
  ELSE
    SELECT
      count(*) > 0,
      bool_and(
        r.rol_inactividad_min IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.sgrh_rol_permisos rp
          JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
          WHERE rp.rpe_rol_id = r.rol_id
            AND p.per_codigo = 'ASISTENCIA_KIOSCO'
        )
      ),
      min(
        CASE
          WHEN r.rol_inactividad_min IS NOT NULL THEN r.rol_inactividad_min
          WHEN EXISTS (
            SELECT 1
            FROM public.sgrh_rol_permisos rp
            JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
            WHERE rp.rpe_rol_id = r.rol_id
              AND p.per_codigo = 'ASISTENCIA_KIOSCO'
          ) THEN NULL
          ELSE 120
        END
      )
    INTO v_has_active, v_is_permanent, v_min_timeout
    FROM public.sgrh_usuarios_empresa_rol uer
    JOIN public.sgrh_cat_roles r ON r.rol_id = uer.uer_rol_id
    WHERE uer.uer_usuario_id = v_usr_id
      AND uer.uer_empresa_id = v_empresa_id
      AND uer.uer_activo = true
      AND (r.rol_activo = true OR r.rol_codigo = 'KIOSCO');

    IF NOT v_has_active THEN
      RETURN QUERY SELECT false, NULL::int, NULL::int;
      RETURN;
    END IF;

    IF v_is_permanent THEN
      RETURN QUERY SELECT true, NULL::int, NULL::int;
      RETURN;
    END IF;

    v_min_timeout := coalesce(v_min_timeout, 120);
  END IF;

  v_rem_sec := floor(
    extract(epoch FROM (v_last_activity + make_interval(mins => v_min_timeout) - now()))
  )::int;

  IF v_rem_sec < 0 THEN
    RETURN QUERY SELECT false, v_min_timeout, 0;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, v_min_timeout, v_rem_sec;
END;
$$;

REVOKE ALL ON FUNCTION public.sgrh_estado_sesion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sgrh_estado_sesion() TO authenticated;

COMMENT ON FUNCTION public.sgrh_estado_sesion() IS
  'Devuelve vigencia en vivo de la sesión, tiempo máximo de inactividad efectivo del rol activo en BD (NULL si es kiosco permanente) y segundos restantes respecto al reloj de Postgres.';

-- ─── 5. RPC public.sgrh_registrar_actividad() (throttle 30 s, sin revivir) ───
CREATE OR REPLACE FUNCTION public.sgrh_registrar_actividad()
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session_id uuid;
BEGIN
  IF NOT sgrh_private.sesion_activa() THEN
    RETURN false;
  END IF;

  v_session_id := (auth.jwt() ->> 'session_id')::uuid;

  INSERT INTO sgrh_private.sesion_actividad (session_id, ultima_actividad)
  VALUES (v_session_id, now())
  ON CONFLICT (session_id) DO UPDATE
    SET ultima_actividad = EXCLUDED.ultima_actividad
    WHERE sgrh_private.sesion_actividad.ultima_actividad <= now() - interval '30 seconds';

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.sgrh_registrar_actividad() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sgrh_registrar_actividad() TO authenticated;

COMMENT ON FUNCTION public.sgrh_registrar_actividad() IS
  'Registra actividad interactiva de la sesión vigente con throttle de 30 s. Si la sesión ya venció o fue revocada devuelve false sin revivirla.';

-- ─── 6. RPC public.sgrh_save_role con p_inactividad_min ──────────────────────
DROP FUNCTION IF EXISTS public.sgrh_save_role(uuid, int, int, text, text, text[]);
CREATE OR REPLACE FUNCTION public.sgrh_save_role(
  p_actor uuid,
  p_empresa int,
  p_id int,
  p_nombre text,
  p_descripcion text,
  p_permisos text[],
  p_inactividad_min int DEFAULT 120
) RETURNS int LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_usr int; v_rol_actor int; v_perms_actor text[];
  v_id int; v_previos text[] := '{}';
  v_nombre text; v_desc text; v_permisos text[]; v_faltan text;
BEGIN
  SELECT x.usr_id, x.rol_id, x.permisos INTO v_usr, v_rol_actor, v_perms_actor
  FROM sgrh_private.permisos_actor(p_actor, p_empresa) x;
  IF v_usr IS NULL OR NOT ('ROLES_WRITE' = ANY (v_perms_actor)) THEN
    RAISE EXCEPTION 'No tenés permiso para administrar roles.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('sgrh_rol'), p_empresa);

  v_nombre := trim(coalesce(p_nombre, ''));
  IF length(v_nombre) NOT BETWEEN 2 AND 60 THEN
    RAISE EXCEPTION 'El nombre del rol debe tener entre 2 y 60 caracteres.' USING ERRCODE = '23514';
  END IF;
  v_desc := nullif(trim(coalesce(p_descripcion, '')), '');
  IF length(v_desc) > 200 THEN
    RAISE EXCEPTION 'La descripción no puede pasar de 200 caracteres.' USING ERRCODE = '23514';
  END IF;
  IF p_inactividad_min IS NULL OR p_inactividad_min NOT BETWEEN 15 AND 1440 THEN
    RAISE EXCEPTION 'El tiempo de inactividad debe estar entre 15 y 1440 minutos.' USING ERRCODE = '23514';
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT rol_id INTO v_id
    FROM public.sgrh_cat_roles
    WHERE rol_id = p_id AND rol_empresa_id = p_empresa AND rol_activo
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rol no encontrado.' USING ERRCODE = '42501';
    END IF;
    SELECT coalesce(array_agg(p.per_codigo), '{}') INTO v_previos
    FROM public.sgrh_rol_permisos rp JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
    WHERE rp.rpe_rol_id = v_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.sgrh_cat_roles
    WHERE lower(trim(rol_nombre)) = lower(v_nombre)
      AND rol_id IS DISTINCT FROM p_id
      AND rol_empresa_id = p_empresa AND rol_activo
  ) THEN
    RAISE EXCEPTION 'Ya existe un rol con ese nombre.' USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(array_agg(DISTINCT c), '{}') INTO v_permisos
  FROM unnest(coalesce(p_permisos, '{}')) c;

  SELECT string_agg(c, ', ') INTO v_faltan FROM unnest(v_permisos) c
  WHERE NOT EXISTS (SELECT 1 FROM public.sgrh_cat_permisos WHERE per_codigo = c);
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'Permisos desconocidos: %.', v_faltan USING ERRCODE = '23514';
  END IF;

  IF 'ASISTENCIA_KIOSCO' = ANY (v_permisos) THEN
    RAISE EXCEPTION 'El permiso del kiosco no se asigna a otros roles.' USING ERRCODE = '23514';
  END IF;

  SELECT string_agg(DISTINCT r.permiso || ' requiere ' || r.requiere, '; ') INTO v_faltan
  FROM sgrh_private.permiso_requisitos() r
  WHERE r.permiso = ANY (v_permisos) AND NOT (r.requiere = ANY (v_permisos));
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'Faltan permisos requeridos: %.', v_faltan USING ERRCODE = '23514';
  END IF;

  SELECT string_agg(c, ', ') INTO v_faltan FROM unnest(v_permisos) c
  WHERE c <> 'MI_HORARIO_READ' AND NOT (c = ANY (v_perms_actor)) AND NOT (c = ANY (v_previos));
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'No podés otorgar permisos que tu propio rol no tiene: %.', v_faltan USING ERRCODE = '42501';
  END IF;

  IF p_id IS NOT NULL AND p_id = v_rol_actor AND NOT ('ROLES_WRITE' = ANY (v_permisos)) THEN
    RAISE EXCEPTION 'No podés quitarle «Administrar roles y permisos» a tu propio rol.' USING ERRCODE = '23514';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.sgrh_cat_roles (
      rol_codigo, rol_nombre, rol_descripcion, rol_activo,
      rol_empresa_id, rol_inactividad_min, rol_updated_at
    )
    VALUES (
      'EMPRESA_' || p_empresa || '_' || md5(random()::text || clock_timestamp()::text),
      v_nombre, v_desc, true, p_empresa, p_inactividad_min, now()
    )
    RETURNING rol_id INTO v_id;
    UPDATE public.sgrh_cat_roles
    SET rol_codigo = 'EMPRESA_' || p_empresa || '_' || v_id
    WHERE rol_id = v_id;
  ELSE
    UPDATE public.sgrh_cat_roles
    SET rol_nombre = v_nombre,
        rol_descripcion = v_desc,
        rol_inactividad_min = p_inactividad_min,
        rol_updated_at = now()
    WHERE rol_id = v_id;
  END IF;

  DELETE FROM public.sgrh_rol_permisos WHERE rpe_rol_id = v_id;
  INSERT INTO public.sgrh_rol_permisos (rpe_rol_id, rpe_permiso_id)
  SELECT v_id, p.per_id FROM public.sgrh_cat_permisos p WHERE p.per_codigo = ANY (v_permisos);

  INSERT INTO public.sgrh_config_auditoria (aud_empresa_id, aud_usuario_id, aud_entidad, aud_referencia, aud_accion)
  VALUES (p_empresa, v_usr, 'rol', v_id::text, CASE WHEN p_id IS NULL THEN 'crear' ELSE 'actualizar' END);
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION public.sgrh_save_role(uuid, int, int, text, text, text[], int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sgrh_save_role(uuid, int, int, text, text, text[], int) TO service_role;

COMMENT ON FUNCTION public.sgrh_save_role(uuid, int, int, text, text, text[], int) IS
  'Crea (p_id NULL) o edita un rol de la empresa, sus permisos y su tiempo de inactividad (15..1440 min). Revalida ROLES_WRITE en vivo, dependencias, que el actor no agregue lo que no tiene y que no se quite ROLES_WRITE a sí mismo.';

-- ─── 7. Revocación y limpieza nocturna de sesiones vencidas ──────────────────
CREATE OR REPLACE FUNCTION sgrh_private.revoke_auth_sessions(p_auth uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM sgrh_private.sesion_actividad
  WHERE session_id IN (SELECT id FROM auth.sessions WHERE user_id = p_auth);
  DELETE FROM auth.refresh_tokens WHERE user_id = p_auth::text;
  DELETE FROM auth.sessions WHERE user_id = p_auth;
END $$;

REVOKE ALL ON FUNCTION sgrh_private.revoke_auth_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION sgrh_private.revoke_auth_sessions(uuid) TO service_role;

CREATE OR REPLACE FUNCTION sgrh_private.limpiar_sesiones_inactivas()
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vencidas uuid[];
  v_borradas int := 0;
BEGIN
  SELECT coalesce(array_agg(s.id), '{}')
  INTO v_vencidas
  FROM auth.sessions s
  LEFT JOIN auth.users au ON au.id = s.user_id
  LEFT JOIN public.sgrh_usuarios u ON u.usr_auth_id = au.id
  LEFT JOIN sgrh_private.sesion_actividad sa ON sa.session_id = s.id
  WHERE (s.not_after IS NOT NULL AND s.not_after <= now())
     OR au.id IS NULL
     OR (au.banned_until IS NOT NULL AND au.banned_until > now())
     OR u.usr_id IS NULL
     OR u.usr_activo = false
     OR (
       NOT EXISTS (
         SELECT 1
         FROM public.sgrh_usuarios_empresa_rol uer
         JOIN public.sgrh_cat_roles r ON r.rol_id = uer.uer_rol_id
         WHERE uer.uer_usuario_id = u.usr_id
           AND uer.uer_activo = true
           AND (r.rol_activo = true OR r.rol_codigo = 'KIOSCO')
           AND r.rol_inactividad_min IS NULL
           AND EXISTS (
             SELECT 1
             FROM public.sgrh_rol_permisos rp
             JOIN public.sgrh_cat_permisos p ON p.per_id = rp.rpe_permiso_id
             WHERE rp.rpe_rol_id = r.rol_id
               AND p.per_codigo = 'ASISTENCIA_KIOSCO'
           )
       )
       AND coalesce(sa.ultima_actividad, s.created_at) < now() - make_interval(
         mins => coalesce(
           (
             SELECT max(coalesce(r.rol_inactividad_min, 120))
             FROM public.sgrh_usuarios_empresa_rol uer
             JOIN public.sgrh_cat_roles r ON r.rol_id = uer.uer_rol_id
             WHERE uer.uer_usuario_id = u.usr_id
               AND uer.uer_activo = true
               AND (r.rol_activo = true OR r.rol_codigo = 'KIOSCO')
           ),
           120
         )
       )
     );

  -- Mismo orden secuencial de DELETE que revoke_auth_sessions para evitar deadlocks:
  -- sesion_actividad -> auth.refresh_tokens -> auth.sessions.
  IF cardinality(v_vencidas) > 0 THEN
    DELETE FROM sgrh_private.sesion_actividad WHERE session_id = ANY (v_vencidas);
    DELETE FROM auth.refresh_tokens WHERE session_id = ANY (v_vencidas);
    DELETE FROM auth.sessions WHERE id = ANY (v_vencidas);
    GET DIAGNOSTICS v_borradas = ROW_COUNT;
  END IF;

  -- Limpia filas huérfanas de sesion_actividad cuya sesión ya no existe en
  -- auth.sessions (p. ej. tras logout). Nunca borra filas de sesiones vivas.
  DELETE FROM sgrh_private.sesion_actividad sa
  WHERE NOT EXISTS (
    SELECT 1 FROM auth.sessions s WHERE s.id = sa.session_id
  );

  RETURN v_borradas;
END;
$$;

REVOKE ALL ON FUNCTION sgrh_private.limpiar_sesiones_inactivas() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION sgrh_private.limpiar_sesiones_inactivas() IS
  'Elimina sesiones vencidas por inactividad (o revocadas/inactivas) en auth.sessions junto con sus refresh_tokens y filas de sesion_actividad. Invocada por pg_cron; nunca elimina sesiones vivas ni de kiosco.';

COMMIT;
