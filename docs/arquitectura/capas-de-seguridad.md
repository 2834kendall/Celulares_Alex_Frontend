<!-- sgrh-presentation:start -->
<p align="center">Contenido en español · <a href="../../README.md" lang="en">English overview</a></p>

<p align="center">
  <a href="../../README.es.md"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/nav-home-es-dark.svg"><img src="../assets/readme/nav-home-es-light.svg" alt="Inicio"></picture></a>
  <a href="../../srgh-app/README.md"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/nav-start-es-dark.svg"><img src="../assets/readme/nav-start-es-light.svg" alt="Instalación"></picture></a>
  <a href="../README.md"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/nav-docs-es-dark.svg"><img src="../assets/readme/nav-docs-es-light.svg" alt="Documentación"></picture></a>
  <a href="vision-general.md"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/nav-architecture-es-dark.svg"><img src="../assets/readme/nav-architecture-es-light.svg" alt="Arquitectura"></picture></a>
  <a href="../guias/testing.md"><picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/nav-tests-es-dark.svg"><img src="../assets/readme/nav-tests-es-light.svg" alt="Pruebas"></picture></a>
</p>

<picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/header-security-es-dark.svg"><img src="../assets/readme/header-security-es-light.svg" width="100%" alt="Documentación del SGRH"></picture>

<!-- sgrh-presentation:end -->

# Capas de seguridad

<!-- sgrh-visual:start -->

<picture><source media="(prefers-color-scheme: dark)" srcset="../assets/readme/diagram-security-es-dark.svg"><img src="../assets/readme/diagram-security-es-light.svg" width="100%" alt="Autenticación, autorización y aislamiento; usePermisos controla la interfaz y no reemplaza la seguridad."></picture>
<!-- sgrh-visual:end -->

El frontend nunca es la única línea de defensa: es defensa en profundidad.

| capa            | responsabilidad                                                                                                                                                                           | dónde vive                                                                | qué NO hace                                       |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| **Proxy**       | autenticación y vigencia de sesión (`sgrh_sesion_vigente()`): visitantes sin sesión van a `/login`; sesiones vencidas o revocadas limpian cookies y van a `/unauthorized?motivo=expirada` | `src/proxy.ts` + `lib/supabase/proxy.ts`                                  | no valida permisos ni roles                       |
| **Layout**      | valida claims y estado vivo de sesión en paralelo (`getSessionState()`)                                                                                                                   | `app/(dashboard)/layout.tsx`                                              | no reemplaza la autorización granular por permiso |
| **Guard**       | autorización por permiso y sesión activa (`getActiveSessionClaims()`), antes de renderizar o escribir                                                                                     | `lib/auth/require-permission.ts`, en cada `page.tsx` y cada Server Action | no oculta botones: eso es UI                      |
| **RLS**         | la última línea: protege filas aunque alguien rodee la UI                                                                                                                                 | Postgres                                                                  | no da feedback de UX, solo bloquea                |
| `usePermisos()` | muestra u oculta elementos dentro de una página ya autorizada                                                                                                                             | `hooks/usePermisos.ts`                                                    | **no es seguridad**, es UX                        |

**Regla mental:** el proxy decide si entrás al edificio, el guard si entrás a esa oficina, la
RLS qué archivos podés tocar adentro, y `usePermisos()` qué botones ves en el escritorio.

Los strings de permiso salen **solo** de `lib/permissions/catalog.ts`: ningún módulo escribe
uno a mano. Ver [permisos y roles](permisos-y-roles.md).

## Patrón de una Server Action

1. `schema.safeParse(input)`: si falla, error genérico **antes** de tocar permisos o la base.
2. `requirePermission(PERMISOS.X)`: lee el JWT y corta si no cumple.
3. `empresaId` sale **siempre** del JWT (`app_metadata`), nunca de un parámetro del cliente.
4. Toda validación entre empresas (sucursal, empleado, vínculo) se verifica **antes** de
   escribir: nunca confiar en que el cliente mandó el id correcto.
5. Operación con el cliente de sesión (RLS activa). El cliente admin (`createAdminClient`) se
   salta la RLS: solo para lo que el JWT ya autorizó, como la API de Auth.
6. `return { ok: true, … } | { ok: false, error: string }`.

## RLS: principios de todas las policies

- **Aislamiento por empresa obligatorio**: toda policy operativa filtra por
  `get_empresa_id()`. Por sucursal, con `sucursal_visible()` (ver
  [RLS y alcance](../../srgh-app/supabase/docs/rls-y-alcance.md)).
- **INSERT / UPDATE / DELETE separados** en tablas de autoservicio o transaccionales: un
  `FOR ALL` daría UPDATE y DELETE a quien solo debe insertar sus propios registros.
- **`WITH CHECK` en toda policy de UPDATE**: sin él, un usuario podría mover una fila a otra
  empresa o a otro empleado al actualizarla.
- **Los helpers van envueltos en `(SELECT …)`** para que Postgres los evalúe una vez por
  consulta y no una vez por fila.
- **Una escritura que la RLS filtra no da error**: afecta 0 filas. Un test que no lo considere
  concluye que "no hubo validación".

Las policies están en `20260101000600_rls_policies.sql` y en las migraciones posteriores de
cada tabla. Habilitar RLS y recrear policies es idempotente (`DROP POLICY IF EXISTS` +
`CREATE POLICY`).

## Decisiones de seguridad de la base

| decisión                                                           | por qué                                                                           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `SET search_path = public` en todas las funciones                  | previene ataques de search_path injection                                         |
| `REVOKE EXECUTE … FROM PUBLIC` (no solo de `anon`/`authenticated`) | los dos heredan de `PUBLIC`; revocar solo de ellos no alcanza                     |
| `GRANT EXECUTE … TO authenticated` en los helpers de policy        | las policies corren como `authenticated` y necesitan ejecutarlos                  |
| `SECURITY DEFINER` solo en triggers, hooks y RPC que lo requieren  | y entonces la función re-verifica permisos y empresa por dentro: es la única capa |
| Helpers de JWT como `SECURITY INVOKER`                             | no leen tablas, solo el token                                                     |
| Funciones administrativas en `sgrh_private`                        | PostgREST no las publica como `/rest/v1/rpc/…`                                    |
| `ON DELETE SET NULL` en `usr_auth_id`                              | dar de baja un usuario de Auth conserva su historial laboral y su nómina          |
| Permisos por tabla, no nombres de rol en las policies              | agregar un rol no exige tocar policies                                            |

Las trampas concretas de grants, `EXECUTE` y esquemas ya pisadas están en
[RLS y alcance](../../srgh-app/supabase/docs/rls-y-alcance.md).
